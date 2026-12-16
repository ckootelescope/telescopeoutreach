// Side panel shell: keep the iframe pointed at /panel?domain=<the active tab's company>.
const frame = document.getElementById("app");
const down = document.getElementById("down");
let current = null; // the domain (or "" for Home) the iframe is showing
let myWindow = null;

async function show(domain) {
  if (domain === current) return;
  current = domain;
  const base = await baseUrl();
  const url = base + "/panel" + (domain ? "?domain=" + encodeURIComponent(domain) : "");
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
  show(tab ? siteKey(tab.url || "") : "");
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

// Right-click "Look up" / Alt+Shift+S: show that domain until the tab changes.
chrome.storage.session.onChanged.addListener((c) => {
  if (!c.lookup?.newValue) return;
  current = null;
  show(c.lookup.newValue.q || "");
});

// Options page switched local <-> production: reload.
chrome.storage.local.onChanged.addListener((c) => {
  if (c.base) { current = null; followActiveTab(); }
});

// ---- Bridge between the /panel iframe and the native host (via background.js)
// iframe -> here:  {source:"telescope-os", type:"start_outreach"|"job_status"|"cancel_run", domain}
// here -> iframe:  {source:"telescope-os-ext", type:"job", domain, job}
async function toFrame(msg) {
  const origin = new URL(await baseUrl()).origin;
  frame.contentWindow?.postMessage({ source: "telescope-os-ext", ...msg }, origin);
}

async function sendJob(domain) {
  const { jobs = {} } = await chrome.storage.session.get("jobs");
  toFrame({ type: "job", domain, job: jobs[domain] || null });
}

window.addEventListener("message", async (e) => {
  if (e.origin !== new URL(await baseUrl()).origin) return;
  const m = e.data || {};
  if (m.source !== "telescope-os" || !m.domain) return;
  if (m.type === "start_outreach") chrome.runtime.sendMessage({ type: "start_outreach", domain: m.domain });
  else if (m.type === "cancel_run") chrome.runtime.sendMessage({ type: "cancel_run" });
  else if (m.type === "job_status") sendJob(m.domain);
});

chrome.storage.session.onChanged.addListener((c) => {
  if (!c.jobs?.newValue) return;
  for (const [domain, job] of Object.entries(c.jobs.newValue)) {
    if (JSON.stringify(job) !== JSON.stringify(c.jobs.oldValue?.[domain])) toFrame({ type: "job", domain, job });
  }
});
