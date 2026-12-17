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

// Pages that are ABOUT a company or person on another site. The web app resolves
// them to the company's domain (web/lib/lookup.ts), so these tabs show the
// company instead of Home. Feeds, searches and messages stay Home.
const REF_PAGES = [
  /^https:\/\/(www\.)?linkedin\.com\/(company|in)\/[^/?#]+/i,
  /^https:\/\/(www\.)?crunchbase\.com\/organization\/[^/?#]+/i,
  /^https:\/\/console\.harmonic\.ai\/dashboard\/(company|person)\/\d+/i,
  /^https:\/\/[\w-]+\.affinity\.co\/(companies|persons)\/\d+/i,
];
function refKey(url) {
  for (const re of REF_PAGES) { const m = String(url || "").match(re); if (m) return m[0]; }
  return "";
}

// What the panel should show for a tab: a ref page, a company domain, or Home.
function panelPath(url) {
  const ref = refKey(url);
  if (ref) return "/panel?ref=" + encodeURIComponent(ref);
  const d = siteKey(url);
  return d ? "/panel?domain=" + encodeURIComponent(d) : "/panel";
}
