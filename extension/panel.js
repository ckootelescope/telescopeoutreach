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

// Messages from the /panel iframe (phase 3 wires actions through here).
window.addEventListener("message", async (e) => {
  if (e.origin !== new URL(await baseUrl()).origin) return;
  console.debug("[telescope-os] message from panel", e.data);
});
