import 'server-only';
import { unstable_cache } from 'next/cache';

/**
 * Harmonic firmographics for the side panel, by website domain. Cached a day
 * per domain: the panel re-renders on every tab switch and Harmonic data moves
 * slowly. Returns null when the key is missing or Harmonic has no match, so the
 * panel degrades to tracker data only.
 */
const API = 'https://api.harmonic.ai';
const DAY = 86400;

// Calvin's schools (CLAUDE.md "School Connections"). A match goes in the opener.
const SCHOOLS = /claremont|pomona|harvey mudd|scripps|pitzer|harvard[- ]westlake/i;

export type HarmonicFounder = {
  name: string; title: string; linkedin?: string; schools: string[]; schoolMatch?: string;
};

export type HarmonicCompany = {
  name: string; logo?: string; oneLiner?: string; description?: string;
  location?: string; stage?: string; raised?: number; founded?: number; headcount?: number;
  lastRoundAt?: string; lastRoundAmount?: number; investors: string[];
  linkedin?: string; url: string; founders: HarmonicFounder[];
  headcountSeries: { t: string; v: number }[];        // oldest first
  growth: { label: string; pct: number; from: number }[]; // vs 30/90/180/365 days ago
  departments: { name: string; n: number }[];          // largest first
  markets: string[];                                   // Harmonic market tags
};

const DEPT = (k: string) => k.replace('headcount_', '').replace('_', ' ').replace(/^\w/, (x) => x.toUpperCase());

function headcountOf(t: any) {
  const hc = t?.headcount ?? {};
  const headcountSeries = (hc.metrics ?? [])
    .filter((m: any) => m.timestamp && Number.isFinite(m.metric_value))
    .map((m: any) => ({ t: m.timestamp, v: m.metric_value }))
    .sort((a: any, b: any) => a.t.localeCompare(b.t));
  const growth = [['30d_ago', '30d'], ['90d_ago', '90d'], ['180d_ago', '6mo'], ['365d_ago', '1yr']]
    .filter(([k]) => hc[k] && Number.isFinite(hc[k].percent_change) && hc[k].value > 0)
    .map(([k, label]) => ({ label, pct: hc[k].percent_change, from: hc[k].value }));
  const departments = Object.keys(t ?? {})
    .filter((k) => k.startsWith('headcount_') && t[k]?.latest_metric_value > 0)
    .map((k) => ({ name: DEPT(k), n: t[k].latest_metric_value }))
    .sort((a, b) => b.n - a.n);
  return { headcountSeries, growth, departments };
}

/** Throws on failure (not cached) so the panel can say Harmonic is unreachable; 404 means no match. */
async function hget(path: string, init?: RequestInit) {
  const key = process.env.HARMONIC_API_KEY;
  if (!key) throw new Error('HARMONIC_API_KEY is not set');
  const r = await fetch(API + path, { ...init, headers: { apikey: key }, cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Harmonic ${r.status}`);
  return r.json();
}

async function fetchCompany(domain: string): Promise<HarmonicCompany | null> {
  const c = await hget(`/companies?website_domain=${encodeURIComponent(domain)}`, { method: 'POST' });
  if (!c?.name) return null;

  // Founders: current people whose title says founder or CEO, at most four.
  // Harmonic lists a person once per role (Founder, then CEO), so merge by person:
  // one entry each, with their roles joined.
  const leaders = (c.people ?? []).filter((p: any) =>
    p.person && p.is_current_position !== false && /founder|\bceo\b|chief executive/i.test(p.title ?? ''));
  const titles = new Map<string, string>();
  for (const p of leaders) {
    const t = titles.get(p.person);
    if (!t) titles.set(p.person, p.title ?? '');
    else if (p.title && !t.toLowerCase().includes(String(p.title).toLowerCase())) titles.set(p.person, `${t}, ${p.title}`);
  }
  const urns = [...titles.keys()].slice(0, 4);
  let founders: HarmonicFounder[] = [];
  if (urns.length) {
    const ps = await hget('/persons?' + urns.map((u) => 'urns=' + encodeURIComponent(u)).join('&'));
    const arr: any[] = Array.isArray(ps) ? ps : ps?.results ?? [];
    const seen = new Set<string>();
    founders = arr.filter((p) => {
      // Same person twice: by record id, or by name (Harmonic sometimes holds a second,
      // stale profile for one person, e.g. two LinkedIn URLs). Keep the first.
      const keys = [p.entity_urn, String(p.full_name ?? '').trim().toLowerCase()].filter(Boolean);
      if (!keys.length || keys.some((k) => seen.has(k))) return false;
      keys.forEach((k) => seen.add(k));
      return true;
    }).map((p) => {
      const schools = [...new Set<string>((p.education ?? []).map((e: any) => e.school?.name).filter(Boolean))];
      return {
        name: p.full_name,
        title: titles.get(p.entity_urn) ?? '',
        linkedin: p.socials?.LINKEDIN?.url ?? p.linkedin_url ?? undefined,
        schools,
        schoolMatch: schools.find((s) => SCHOOLS.test(s)),
      };
    });
  }

  const loc = c.location ?? {};
  const year = c.founding_date?.date ? new Date(c.founding_date.date).getUTCFullYear() + (
    // Harmonic stores year-granularity dates as Dec 31 of the prior year in UTC-5
    c.founding_date.granularity === 'YEAR' && new Date(c.founding_date.date).getUTCMonth() === 11 ? 1 : 0) : undefined;

  return {
    name: c.name,
    logo: c.logo_url ?? undefined,
    oneLiner: c.short_description || c.external_description || undefined,
    description: c.description ?? undefined,
    location: [loc.city, loc.state && loc.country === 'United States' ? loc.state : loc.country].filter(Boolean).join(', ') || c.headquarters || undefined,
    stage: c.stage ?? c.funding?.funding_stage ?? undefined,
    raised: c.funding?.funding_total ?? undefined,
    founded: year,
    headcount: c.corrected_headcount ?? c.headcount ?? undefined,
    lastRoundAt: c.funding?.last_funding_at ?? undefined,
    lastRoundAmount: c.funding?.last_funding_total ?? undefined,
    investors: (c.funding?.investors ?? []).map((i: any) => i.name).filter(Boolean),
    linkedin: c.socials?.LINKEDIN?.url ?? undefined,
    url: `https://console.harmonic.ai/dashboard/company/${c.id}`,
    founders,
    markets: (c.tags_v2 ?? []).filter((t: any) => /MARKET/.test(t.type ?? '')).map((t: any) => t.display_value).filter(Boolean),
    ...headcountOf(c.traction_metrics),
  };
}

export const harmonicCompany = (domain: string) =>
  unstable_cache(() => fetchCompany(domain), ['harmonic-company-v5', domain], { revalidate: DAY, tags: ['harmonic:' + domain] })();
