// Shared by background.js (importScripts) and panel.js (<script>).

// Where the web app lives. Options page switches between the two.
const BASES = {
  local: "http://localhost:3123",
  prod: "https://telescopeoutreach-tau.vercel.app",
};
const DEFAULT_BASE = "local";

async function baseUrl() {
  try {
    const { base = DEFAULT_BASE } = await chrome.storage.local.get("base");
    return BASES[base] || BASES[DEFAULT_BASE];
  } catch { return BASES[DEFAULT_BASE]; }
}

// Sites that are never "the company on screen". Ported from Bhargav's kit
// (PREFETCH_SKIP), plus vercel for the console itself.
const SITE_SKIP = /(^|\.)(google|gmail|youtube|superhuman|affinity|harmonic|linkedin|crunchbase|pitchbook|slack|zoom|notion|figma|github|microsoft|office|live|outlook|apple|icloud|amazon|facebook|instagram|twitter|x|reddit|wikipedia|chatgpt|openai|claude|anthropic|fathom|granola|calendly|docusign|dropbox|box|telescopepartners|vercel|localhost)\.|^localhost$|^\d+\.\d+\.\d+\.\d+$/;

// Tab URL -> company domain, or "" for anything that is not a company site.
function siteKey(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return "";
    const d = u.hostname.replace(/^www\./, "").toLowerCase();
    return d.includes(".") && !SITE_SKIP.test(d) ? d : "";
  } catch { return ""; }
}
