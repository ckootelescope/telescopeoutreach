// Service worker. Opens the side panel from the toolbar icon, and handles the
// "look this up" search (right-click menu and Alt+Shift+S). All UI lives in
// the web app's /panel route, which panel.html iframes.
importScripts("shared.js");

// Toolbar icon opens a side panel, which stays open across tabs (a popup would not).
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

function setupMenu() {
  chrome.contextMenus?.removeAll(() =>
    chrome.contextMenus.create({ id: "os-lookup", title: "Look up “%s” in Telescope OS", contexts: ["selection"] }));
}
chrome.runtime.onInstalled.addListener(setupMenu);
chrome.runtime.onStartup?.addListener(setupMenu);

// Open the panel inside the user gesture (Chrome only allows it there), then hand the text over.
function lookup(text, tab) {
  if (tab?.windowId != null) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  const q = String(text || "").replace(/\s+/g, " ").trim().slice(0, 200);
  chrome.storage.session.set({ lookup: { q, at: Date.now() } });
}

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "os-lookup") lookup(info.selectionText, tab);
});

chrome.commands?.onCommand.addListener((cmd, tab) => {
  if (cmd !== "search-selection" || !tab?.id) return;
  if (tab.windowId != null) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => String(getSelection() || "") })
    .then(([r]) => lookup(r?.result, null))
    .catch(() => lookup("", null)); // chrome:// and the Web Store block scripts: just open search
});

// ---- Native host: Claude-powered jobs (Start outreach, Prep brief, Log a call) -
// The port lives here, not in the panel page, so a run survives closing the
// panel. An open native port also keeps this service worker alive.
// Job state goes in chrome.storage.local.jobs keyed "<kind>:<domain>", which
// panel.js forwards to the /panel iframe. Local (not session) storage, so a
// finished run's result is still there after Chrome restarts. Kept 7 days.
const HOST = "com.telescope.os_panel";
const KINDS = ["start_outreach", "call_prep", "news"];
const keyOf = (kind, domain) => `${kind || "start_outreach"}:${domain}`;
let port = null;

async function setJob(kind, domain, patch) {
  if (!domain) return;
  const key = keyOf(kind, domain);
  const { jobs = {} } = await chrome.storage.local.get("jobs");
  jobs[key] = { ...(jobs[key] || {}), ...patch, at: Date.now() };
  for (const [k, j] of Object.entries(jobs)) if (Date.now() - (j.at || 0) > 7 * 864e5) delete jobs[k];
  await chrome.storage.local.set({ jobs });
}

/** Runs that were in flight when the helper or Chrome went away cannot finish. */
async function failStale(error) {
  const { jobs = {} } = await chrome.storage.local.get("jobs");
  let changed = false;
  for (const [k, j] of Object.entries(jobs)) {
    if (j.state === "running" || j.state === "queued") { jobs[k] = { ...j, state: "failed", error }; changed = true; }
  }
  if (changed) await chrome.storage.local.set({ jobs });
}
// Chrome restarted: nothing can still be running (the helper exits with Chrome).
chrome.runtime.onStartup?.addListener(() => failStale("Chrome was closed while this was running. Run it again."));

function hostPort() {
  if (port) return port;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (e) {
    port = null;
    return null;
  }
  port.onMessage.addListener((m) => {
    if (m.type === "job_start") setJob(m.kind, m.domain, { state: "running", step: "Starting", writes_on: m.writes_on, error: null, summary: null });
    else if (m.type === "progress") setJob(m.kind, m.domain, { state: "running", step: m.step });
    else if (m.type === "job_done") setJob(m.kind, m.domain, {
      state: m.ok ? "done" : "failed", step: null, summary: m.summary || null,
      error: m.error || null, usage: m.usage || null, log: m.log || null, writes_on: m.writes_on,
    });
    else if (m.type === "pong") chrome.storage.session.set({ host: { ok: true, ...m, at: Date.now() } });
  });
  port.onDisconnect.addListener(async () => {
    const err = chrome.runtime.lastError?.message || "disconnected";
    port = null;
    chrome.storage.session.set({ host: { ok: false, error: err, at: Date.now() } });
    // anything still running is lost with the host
    failStale("Helper stopped: " + err);
  });
  return port;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  // "start_outreach" is the pre-phase-4 message; "run_job" carries any kind.
  const kind = msg?.type === "start_outreach" ? "start_outreach" : msg?.kind;
  if ((msg?.type === "start_outreach" || msg?.type === "run_job") && msg.domain && KINDS.includes(kind)) {
    const p = hostPort();
    if (!p) { setJob(kind, msg.domain, { state: "failed", error: "Helper not installed. Run extension/host/install.ps1." }); reply({ ok: false }); return; }
    const guidance = typeof msg.guidance === "string" && msg.guidance.trim() ? msg.guidance.trim().slice(0, 600) : null;
    setJob(kind, msg.domain, { state: "queued", step: "Queued", error: null, summary: null, guidance });
    p.postMessage({ type: "run", job: { kind, domain: msg.domain, ...(guidance ? { guidance } : {}) } });
    reply({ ok: true });
  } else if (msg?.type === "host_ping") {
    const p = hostPort();
    if (p) p.postMessage({ type: "ping" });
    reply({ ok: !!p });
  } else if (msg?.type === "cancel_run") {
    port?.postMessage(msg.domain ? { type: "cancel", job: { kind: msg.kind || "start_outreach", domain: msg.domain } } : { type: "cancel" });
    reply({ ok: true });
  }
});
