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
