import 'server-only';
import { unstable_cache } from 'next/cache';

/**
 * Free company news from Google News RSS (no key), ported from Bhargav's panel kit
 * (bm-sequence/seq.py news_feed). The query pairs the company name with things only
 * the real company co-occurs with (its domain, founders, market words), so namesakes
 * drop out. Headlines must carry the name; the company's own site is skipped (that's
 * product marketing); syndicated copies of one release collapse to one.
 * Cached a day per domain. A failure throws, so it is never cached.
 */
export type NewsKind = 'funding' | 'm&a' | 'partnership' | 'customer' | 'award' | 'hire' | 'launch' | 'news';
export type NewsItem = { date: string; title: string; source: string; url: string; kind: NewsKind };
/** raises: every funding headline seen, before duplicates collapse (the lead is often only in one). */
export type NewsFeed = { checked: string; terms: string[]; items: NewsItem[]; raises: { date: string; title: string }[] };

export const NEWS_LABEL: Record<NewsKind, string> = {
  funding: 'Funding', 'm&a': 'M&A', partnership: 'Partnership', customer: 'Customer',
  award: 'Award', hire: 'Hire', launch: 'Launch', news: 'News',
};

// Order matters: first match wins.
const KINDS: [NewsKind, RegExp][] = [
  ['funding', /\braises?\b|\braised\b|\bfunding\b|\bseed\b|\bseries [a-f]\b|\bround\b|\bbacked\b|\binvest(s|ment)\b|\bvaluation\b/],
  ['m&a', /\bacquir|\bacquisition\b|\bmerg(er|es|ed)\b|\bbuys\b/],
  ['partnership', /\bpartner(s|ship)?\b|\bteams up\b|\bintegrat(es|ion)\b|\bcollaborat/],
  ['customer', /\bselects?\b|\bdeploys?\b|\badopts?\b|\bchooses\b|\bcustomer\b|\bcontract\b|\bwins\b/],
  ['award', /\bwins? .*\b(grant|award|prize|competition|challenge)\b|\bgrant\b|\baward|\bnamed (to|a|one)\b|\blist\b|\branked\b|\bwinner\b|\brecogni[sz]/],
  ['hire', /\bappoints?\b|\bhires?\b|\bjoins\b|\bnames .*\b(ceo|cto|cfo|coo|chief|head|president)\b/],
  ['launch', /\blaunch|\bunveil|\bintroduc|\bexpands?\b|\bdebuts?\b/],
];

const STOP = new Set(['a', 'an', 'as', 'the', 'of', 'to', 'and', 'its', 'for', 'in', 'with', 'on', 'at']);
const GENERIC = new Set(['fintech', 'software', 'other', 'ai', 'technology', 'services', 'tools', 'platform']);

const decode = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&').trim();
const tag = (xml: string, t: string) => decode(xml.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1] ?? '');
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

/** "Bayesline Limited" is "Bayesline" in a headline. */
export const shortName = (name: string) =>
  name.trim().replace(/[,.]?\s+(inc|llc|ltd|limited|corp|corporation|co|gmbh|technologies|hq)\.?$/i, '');

/** Market words of at most 4 words from Harmonic's market tags ("Data Infrastructure & Cloud Services"). */
export function marketTerms(tags: string[]) {
  const out: string[] = [];
  for (const t of tags) for (const part of t.split(/,|;|\/|&| and | for /)) {
    const p = part.trim();
    if (p && p.split(/\s+/).length <= 4 && !GENERIC.has(p.toLowerCase()) && !out.includes(p)) out.push(p);
  }
  return out.slice(0, 5);
}

/** A name that is not an ordinary word ("AlphaSights", "Physicl.ai", "Layer 9"), so a bare search finds only them. */
const distinctive = (n: string) => /[a-z][A-Z]|\d/.test(n.trim());

const escRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, (m) => '\\' + m);

// Title-case headlines ("AI Startup Adam Raises $4M") put capitals around a real company name too.
const BEFORE_OK = /^(ai|startup|company|platform|firm|unicorn|tech|robotics|saas|fintech|insurtech|proptech|the|by|from|with|and|for|at|on|to|of|in|how|why)$/i;
const AFTER_OK = /^(raises|raised|secures|lands|lands|announces|launches|unveils|introduces|debuts|expands|partners|acquires|acquired|closes|hires|appoints|names|named|wins|adds|opens|releases|ships|rolls|signs|selected|selects|is|has|and|to|for|with|in|at|on|ai|inc|labs|technologies|says|powers|helps|brings|gets|builds|makes|takes|teams|receives|earns|awarded|tapped|chosen|integrates|automates|uses|offers|delivers|enables|transforms|aims|plans|reaches|hits|surpasses|crosses|doubles|grows|brings|now|will|named|joins forces|unlocks|cuts|saves|streamlines|modernizes|modernises|scales|serves|wants|goes|bets|backs|nabs|snags|bags|scores|clinches|inks)$/i;

/** For an ordinary-word name ("Adam", "Verdant"), a headline where the name runs into a
 *  capitalised word that reads as a person or another brand ("Adam Leyland joins",
 *  "Adam Audio launches", "The Grocer's Adam Leyland") is a namesake. */
function namesake(title: string, n: string) {
  const m = title.match(new RegExp(`(\\S+)?\\s*\\b${escRx(n)}\\b\\s*(\\S+)?`, 'i'));
  if (!m) return false;
  const [, before = '', after = ''] = m;
  const capBefore = /^[A-Z]/.test(before) && !/[:|\-–—]$/.test(before) && !BEFORE_OK.test(before.replace(/\W+$/, ''));
  const capAfter = /^[A-Z]/.test(after) && !AFTER_OK.test(after.replace(/\W+$/, ''));
  return capBefore || capAfter;
}

async function pull(q: string) {
  const url = 'https://news.google.com/rss/search?' + new URLSearchParams({ q, hl: 'en-US', gl: 'US', ceid: 'US:en' });
  let xml = '';
  for (const ms of [12000, 25000]) { // Google News is sometimes slow: one patient retry
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(ms), cache: 'no-store' });
      if (!r.ok) throw new Error(`Google News ${r.status}`);
      xml = await r.text();
      break;
    } catch (e) {
      if (ms === 25000) throw e;
    }
  }
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
}

async function fetchNews(name: string, domain: string, people: string[], terms: string[]): Promise<NewsFeed> {
  const n = shortName(name);
  const plain = !distinctive(n);
  // One-word market terms ("Logistics") match any namesake's article; keep the specific ones.
  const ors = [...people.slice(0, 2), ...terms.filter((t) => !plain || t.includes(' ')), domain]
    .filter(Boolean).map((t) => `"${t}"`);
  // The name with the company's own domain is the most precise search there is: its hits skip
  // the namesake filter. It runs on its own so a broad query's noise can't crowd it out.
  // Only when the domain says more than the name: Google reads "adam.new" as "adam new", which
  // matches every Adam, but "hollygov.com" only matches Holly the company.
  const flat = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  const exact = domain && flat(domain.split('.')[0]) !== flat(n) ? await pull(`"${n}" "${domain}" when:365d`) : [];
  const stem = domain.split('.')[0];
  // The domain's own word ("hollygov") finds stories that print the site name but not the domain.
  if (domain && flat(stem) !== flat(n) && /^[a-z0-9]{6,}$/i.test(stem)) exact.push(...await pull(`"${stem}" when:365d`));
  const exactSet = new Set(exact);
  const raws = [...exact, ...await pull(`"${n}" (${ors.join(' OR ')}) when:365d`)];
  // The narrow query misses established companies whose articles name no founder or
  // market word. A distinctive name is safe to search on its own.
  if (raws.length < 3 && distinctive(n)) raws.push(...await pull(`"${n}" when:365d`));

  const seen: Set<string>[] = [];
  const items: NewsItem[] = [];
  const events: { kind: NewsKind; t: number }[] = [];
  const raises: { date: string; title: string }[] = [];
  for (const raw of raws) {
    let title = tag(raw, 'title');
    const source = tag(raw, 'source');
    const srcUrl = raw.match(/<source[^>]*url="([^"]*)"/)?.[1] ?? '';
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    // An ordinary-word name must appear capitalised ("Civic", not "civic bodies").
    if (!new RegExp(`\\b${escRx(n)}\\b`, plain ? '' : 'i').test(title)) continue;
    if (plain && !exactSet.has(raw) && namesake(title, n)) continue;
    if (stem && hostOf(srcUrl).includes(stem.toLowerCase())) continue; // the company's own blog or press page
    // The same release syndicated with small edits: mostly the same words.
    const words = new Set((title.toLowerCase().match(/[a-z0-9$]+/g) ?? []).filter((w) => !STOP.has(w)));
    if (seen.some((o) => {
      const inter = [...words].filter((w) => o.has(w)).length;
      return inter >= 0.75 * Math.max(new Set([...words, ...o]).size, 1);
    })) continue;
    seen.push(words);
    const d = Date.parse(tag(raw, 'pubDate'));
    const low = title.toLowerCase();
    const kind = KINDS.find(([, rx]) => rx.test(low))?.[0] ?? 'news';
    if (kind === 'funding') raises.push({ date: Number.isFinite(d) ? new Date(d).toISOString().slice(0, 10) : '', title });
    // One raise or acquisition gets rewritten by every outlet: keep the first (best-ranked) within two weeks.
    if ((kind === 'funding' || kind === 'm&a') && Number.isFinite(d) &&
      events.some((e) => e.kind === kind && Math.abs(e.t - d) < 14 * 864e5)) continue;
    if (Number.isFinite(d)) events.push({ kind, t: d });
    items.push({
      date: Number.isFinite(d) ? new Date(d).toISOString().slice(0, 10) : '',
      title, source, url: tag(raw, 'link'),
      kind,
    });
  }
  items.sort((a, b) => b.date.localeCompare(a.date));
  return { checked: new Date().toISOString(), terms: ors, items: items.slice(0, 12), raises };
}

export const companyNews = (name: string, domain: string, people: string[], terms: string[]) =>
  unstable_cache(() => fetchNews(name, domain, people, terms), ['news-v8', domain, name], { revalidate: 86400, tags: ['news:' + domain] })();
