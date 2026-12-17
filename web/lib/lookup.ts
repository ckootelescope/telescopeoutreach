import 'server-only';
import { unstable_cache } from 'next/cache';
import { db } from '@/lib/supabase';

/**
 * Side panel lookup (phase 5).
 *  - resolveRef: a LinkedIn, Crunchbase, Harmonic or Affinity page URL -> the
 *    company's website domain, so those tabs show the company instead of Home.
 *  - searchCompanies: free text (company or person name) -> candidate companies
 *    from the tracker, Affinity and Harmonic, merged by domain.
 * Read-only. Each source fails on its own: one being down never hides the others.
 */
const HARMONIC = 'https://api.harmonic.ai';
const AFFINITY = 'https://api.affinity.co';
const DAY = 86400;

// Email domains that say nothing about where a person works.
const FREEMAIL = /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|me|aol|proton|protonmail|msn)\./i;

async function hreq(method: string, path: string) {
  const key = process.env.HARMONIC_API_KEY;
  if (!key) throw new Error('HARMONIC_API_KEY is not set');
  const r = await fetch(HARMONIC + path, { method, headers: { apikey: key }, cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Harmonic ${r.status}`);
  return r.json();
}

async function areq(path: string) {
  const key = process.env.AFFINITY_API_KEY;
  if (!key) throw new Error('AFFINITY_API_KEY is not set');
  const r = await fetch(AFFINITY + path, {
    headers: { Authorization: 'Basic ' + Buffer.from(':' + key).toString('base64') }, cache: 'no-store',
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Affinity ${r.status}`);
  return r.json();
}

/** SEED -> Seed, SERIES_A -> Series A; unknown stages say nothing. */
const stageLabel = (v?: string) => !v || /UNKNOWN/i.test(v) ? '' :
  v.toLowerCase().split('_').map((w, i) => (i === 0 || w.length > 1 ? w[0].toUpperCase() + w.slice(1) : w.toUpperCase())).join(' ');

const domainOf = (c: any): string | undefined =>
  (c?.website?.domain || c?.domain || '').toLowerCase().replace(/^www\./, '') || undefined;

/** A person's current company: founder roles first, then the most recent start. */
async function currentCompanyDomain(person: any): Promise<string | undefined> {
  const exp: any[] = (person?.experience ?? []).filter((e: any) => e.is_current_position && e.company);
  exp.sort((x, y) => (y.role_type === 'FOUNDER' ? 1 : 0) - (x.role_type === 'FOUNDER' ? 1 : 0)
    || String(y.start_date ?? '').localeCompare(String(x.start_date ?? '')));
  for (const e of exp) {
    const d = domainOf(await hreq('GET', `/companies?urns=${encodeURIComponent(e.company)}`).then((r) => (Array.isArray(r) ? r[0] : r?.results?.[0])));
    if (d) return d;
  }
  return undefined;
}

export type RefResult = { domain?: string; label: string };

async function resolve(url: string): Promise<RefResult> {
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, '');
  const p = u.pathname;
  let m: RegExpMatchArray | null;

  if (/(^|\.)linkedin\.com$/.test(host) && (m = p.match(/^\/company\/([^/]+)/))) {
    const c = await hreq('POST', `/companies?linkedin_url=${encodeURIComponent(`https://www.linkedin.com/company/${m[1]}`)}`);
    return { domain: domainOf(c), label: 'LinkedIn company page' };
  }
  if (/(^|\.)linkedin\.com$/.test(host) && (m = p.match(/^\/in\/([^/]+)/))) {
    const person = await hreq('POST', `/persons?linkedin_url=${encodeURIComponent(`https://www.linkedin.com/in/${m[1]}`)}`);
    return { domain: await currentCompanyDomain(person), label: `${person?.full_name ?? 'This person'}'s current company` };
  }
  if (/(^|\.)crunchbase\.com$/.test(host) && (m = p.match(/^\/organization\/([^/]+)/))) {
    const c = await hreq('POST', `/companies?crunchbase_url=${encodeURIComponent(`https://www.crunchbase.com/organization/${m[1]}`)}`);
    return { domain: domainOf(c), label: 'Crunchbase page' };
  }
  if (/(^|\.)harmonic\.ai$/.test(host) && (m = p.match(/\/company\/(\d+)/))) {
    return { domain: domainOf(await hreq('GET', `/companies/${m[1]}`)), label: 'Harmonic company' };
  }
  if (/(^|\.)harmonic\.ai$/.test(host) && (m = p.match(/\/person\/(\d+)/))) {
    const person = await hreq('GET', `/persons/${m[1]}`);
    return { domain: await currentCompanyDomain(person), label: `${person?.full_name ?? 'This person'}'s current company` };
  }
  if (/(^|\.)affinity\.co$/.test(host) && (m = p.match(/\/companies\/(\d+)/))) {
    return { domain: domainOf(await areq(`/organizations/${m[1]}`)), label: 'Affinity company' };
  }
  if (/(^|\.)affinity\.co$/.test(host) && (m = p.match(/\/persons\/(\d+)/))) {
    const person = await areq(`/persons/${m[1]}`);
    const fromEmail = [person?.primary_email, ...(person?.emails ?? [])].filter(Boolean)
      .map((e: string) => e.split('@')[1]?.toLowerCase()).find((d: string) => d && !FREEMAIL.test(d));
    let domain = fromEmail;
    if (!domain && person?.organization_ids?.length) domain = domainOf(await areq(`/organizations/${person.organization_ids[0]}`));
    return { domain, label: `${[person?.first_name, person?.last_name].filter(Boolean).join(' ') || 'This person'}'s company` };
  }
  return { label: 'this page' };
}

/** Cached a day per URL. A failure throws (not cached) so the next open retries. */
export const resolveRef = (url: string) =>
  unstable_cache(() => resolve(url), ['panel-ref', url], { revalidate: DAY })();

export type Hit = { domain: string; name: string; sources: string[]; detail?: string };

export async function searchCompanies(q: string): Promise<{ hits: Hit[]; down: string[] }> {
  const term = q.trim().slice(0, 100);
  const down: string[] = [];
  const guard = <T,>(name: string, p: Promise<T>) => p.catch(() => { down.push(name); return [] as unknown as T; });
  const like = `%${term.replace(/[%_]/g, '')}%`;

  const tracker = guard('Tracker', (async () => {
    const { data, error } = await db().from('company').select('name, primary_domain, status')
      .or(`name.ilike.${like},primary_domain.ilike.${like}`).limit(6);
    if (error) throw error;
    return (data ?? []).filter((c: any) => c.primary_domain).map((c: any) => ({
      domain: c.primary_domain.toLowerCase(), name: c.name, source: 'Tracker', detail: c.status ?? undefined,
    }));
  })());

  const affOrgs = guard('Affinity', areq(`/organizations?term=${encodeURIComponent(term)}&page_size=6`).then((r) =>
    (r?.organizations ?? []).filter((o: any) => o.domain).map((o: any) => ({
      domain: String(o.domain).toLowerCase(), name: o.name, source: 'Affinity',
    }))));

  const affPeople = guard('Affinity', areq(`/persons?term=${encodeURIComponent(term)}&page_size=4`).then((r) =>
    (r?.persons ?? []).map((p: any) => {
      const d = [p.primary_email, ...(p.emails ?? [])].filter(Boolean)
        .map((e: string) => e.split('@')[1]?.toLowerCase()).find((x: string) => x && !FREEMAIL.test(x));
      return d ? { domain: d, name: d, source: 'Affinity person', detail: [p.first_name, p.last_name].filter(Boolean).join(' ') } : null;
    }).filter(Boolean)));

  const harmonic = guard('Harmonic', (async () => {
    const t = await hreq('GET', `/search/typeahead?query=${encodeURIComponent(term)}&search_type=COMPANY`);
    const top: any[] = (t?.results ?? []).slice(0, 5);
    if (!top.length) return [];
    const r = await hreq('GET', '/companies?' + top.map((x) => 'urns=' + encodeURIComponent(x.entity_urn)).join('&'));
    const arr: any[] = Array.isArray(r) ? r : r?.results ?? [];
    return arr.filter((c) => domainOf(c)).map((c) => ({
      domain: domainOf(c)!, name: c.name, source: 'Harmonic',
      detail: [stageLabel(c.stage ?? c.funding?.funding_stage), c.headcount ? `~${c.headcount} people` : ''].filter(Boolean).join(', ') || undefined,
    }));
  })());

  const all = (await Promise.all([tracker, affOrgs, affPeople, harmonic])).flat() as
    { domain: string; name: string; source: string; detail?: string }[];
  const byDomain = new Map<string, Hit>();
  for (const x of all) {
    const hit = byDomain.get(x.domain);
    if (hit) {
      if (!hit.sources.includes(x.source)) hit.sources.push(x.source);
      if (hit.name === hit.domain && x.name !== x.domain) hit.name = x.name;
      hit.detail ??= x.detail;
    } else byDomain.set(x.domain, { domain: x.domain, name: x.name, sources: [x.source], detail: x.detail });
  }
  // Exact name matches first, then whatever more sources agree on.
  const exact = (h: Hit) => (h.name.toLowerCase() === term.toLowerCase() ? 1 : 0);
  const hits = [...byDomain.values()].sort((a, b) => exact(b) - exact(a) || b.sources.length - a.sources.length).slice(0, 10);
  return { hits, down: [...new Set(down)] };
}
