// Side panel shell: keep the iframe pointed at /panel?domain=<the active tab's company>.
const frame = document.getElementById("app");
const down = document.getElementById("down");
let current = null; // the /panel path the iframe is showing
let myWindow = null;

async function show(path) {
  if (path === current) return;
  current = path;
  const base = await baseUrl();
  const url = base + path;
  // A HEAD-ish probe first, so a stopped dev server shows a clear message, not Chrome's error page.
  try {
    await fetch(base + "/api/health", { cache: "no-store" });
    down.style.display = "none";
    frame.style.display = "block";
    frame.src = url;
  } catch {
    frame.style.display = "none";
    down.style.display = "block";
    document.getElementById("downmsg").textContent = "Could not reach " + base + ".";
    current = null; // retry on the next tab change
  }
}

async function followActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, windowId: myWindow ?? chrome.windows.WINDOW_ID_CURRENT });
  show(tab ? panelPath(tab.url || "") : "/panel");
}

chrome.windows.getCurrent().then((w) => { myWindow = w.id; followActiveTab(); });

chrome.tabs.onActivated.addListener((info) => {
  if (myWindow == null || info.windowId === myWindow) followActiveTab();
});
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (!tab.active || (myWindow != null && tab.windowId !== myWindow)) return;
  if (change.url || change.status === "complete") followActiveTab();
});
chrome.windows.onFocusChanged.addListener(() => followActiveTab());

// Right-click "Look up" / Alt+Shift+S: search that text (a name, person or domain)
// until the tab changes. Empty selection opens an empty search.
chrome.storage.session.onChanged.addListener((c) => {
  if (!c.lookup?.newValue) return;
  current = null;
  show("/panel?q=" + encodeURIComponent(c.lookup.newValue.q || ""));
});

// Options page switched local <-> production: reload.
chrome.storage.local.onChanged.addListener((c) => {
  if (c.base) { current = null; followActiveTab(); }
});

// ---- Bridge between the /panel iframe and the native host (via background.js)
// iframe -> here:  {source:"telescope-os", type:"run_job"|"job_status"|"cancel_run", kind, domain}
// here -> iframe:  {source:"telescope-os-ext", type:"job", kind, domain, job}
// Jobs are keyed "<kind>:<domain>"; a message without kind means start_outreach.
async function toFrame(msg) {
  const origin = new URL(await baseUrl()).origin;
  frame.contentWindow?.postMessage({ source: "telescope-os-ext", ...msg }, origin);
}

async function sendJob(kind, domain) {
  const { jobs = {} } = await chrome.storage.local.get("jobs");
  toFrame({ type: "job", kind, domain, job: jobs[`${kind}:${domain}`] || null });
}

window.addEventListener("message", async (e) => {
  if (e.origin !== new URL(await baseUrl()).origin) return;
  const m = e.data || {};
  if (m.source !== "telescope-os" || !m.domain) return;
  const kind = m.kind || "start_outreach";
  const guidance = typeof m.guidance === "string" ? m.guidance.slice(0, 600) : undefined;
  if (m.type === "start_outreach" || m.type === "run_job") chrome.runtime.sendMessage({ type: "run_job", kind, domain: m.domain, guidance });
  else if (m.type === "cancel_run") chrome.runtime.sendMessage({ type: "cancel_run", kind, domain: m.domain });
  else if (m.type === "job_status") sendJob(kind, m.domain);
});

chrome.storage.local.onChanged.addListener((c) => {
  if (!c.jobs?.newValue) return;
  for (const [key, job] of Object.entries(c.jobs.newValue)) {
    if (JSON.stringify(job) === JSON.stringify(c.jobs.oldValue?.[key])) continue;
    const i = key.indexOf(":");
    toFrame({ type: "job", kind: key.slice(0, i), domain: key.slice(i + 1), job });
  }
});
