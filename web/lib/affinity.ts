import 'server-only';
import { unstable_cache } from 'next/cache';

/**
 * Affinity reads for the side panel (v1 REST, API key as basic-auth password).
 * Cached for an hour per domain, shorter than Harmonic because TPStatus and
 * list membership change when Calvin acts. Never touches list 15360 (1MasterDB).
 */
const API = 'https://api.affinity.co';
export const CG_COMPANIES = 333624;
export const FIELD_TPSTATUS = 142503;
export const FIELD_TPOWNER = 146557;
const HOUR = 3600;

export type AffinityCompany = {
  id: number; name: string; url: string;
  inCG: boolean;
  tpStatus?: string;
  tpOwners: string[];
  lastInteraction?: string;   // ISO
  lastEmail?: string;
  lastMeeting?: string;
  nextMeeting?: string;
  within90: boolean;
  lastNote?: { id: number; at: string; text: string; full: string; by?: string };
  duplicates: number;          // other Affinity orgs on the same domain
  orgIds: number[];            // every org on this domain, active first (history can be split across them)
};

/**
 * A failed call throws instead of returning null. "Not in Affinity" and
 * "Affinity is down" must never look the same: the first shows Add, and Add on
 * an outage would create a duplicate org. Throws are not cached, so the panel
 * retries on the next render. 404 is a real "no such record".
 */
async function aget(path: string) {
  const key = process.env.AFFINITY_API_KEY;
  if (!key) throw new Error('AFFINITY_API_KEY is not set');
  const r = await fetch(API + path, {
    headers: { Authorization: 'Basic ' + Buffer.from(':' + key).toString('base64') },
    cache: 'no-store',
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Affinity ${r.status}`);
  return r.json();
}

const stripHtml = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

async function fetchCompany(domain: string): Promise<AffinityCompany | null> {
  const found = await aget(`/organizations?term=${encodeURIComponent(domain)}&page_size=10`);
  const orgs: any[] = (found?.organizations ?? []).filter((o: any) =>
    [o.domain, ...(o.domains ?? [])].filter(Boolean).some((d: string) => d.toLowerCase() === domain));
  if (!orgs.length) return null;

  // Duplicates happen. Pick the one with the most list entries (the "active"
  // record), flag the rest, never merge.
  const full = await Promise.all(orgs.map((o) => aget(`/organizations/${o.id}?with_interaction_dates=true`)));
  const recs = full.filter(Boolean).sort((a: any, b: any) =>
    (b.list_entries?.length ?? 0) - (a.list_entries?.length ?? 0));
  const org = recs[0];
  if (!org) return null;

  const [values, notes] = await Promise.all([
    aget(`/field-values?organization_id=${org.id}`),
    aget(`/notes?organization_id=${org.id}&page_size=50`),
  ]);
  const vals: any[] = Array.isArray(values) ? values : [];
  const status = vals.find((v) => v.field_id === FIELD_TPSTATUS)?.value;
  const owners = vals.filter((v) => v.field_id === FIELD_TPOWNER).map((v) => String(v.value?.text ?? v.value));
  const noteList: any[] = notes?.notes ?? [];
  const last = noteList.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];

  const dates = org.interaction_dates ?? {};
  const lastInteraction = dates.last_interaction_date ?? undefined;

  return {
    id: org.id,
    name: org.name,
    url: `https://telescopepartners.affinity.co/companies/${org.id}`,
    orgIds: recs.map((r: any) => r.id),
    inCG: (org.list_entries ?? []).some((e: any) => e.list_id === CG_COMPANIES),
    tpStatus: typeof status === 'object' ? status?.text : status ?? undefined,
    tpOwners: [...new Set(owners)],
    lastInteraction,
    lastEmail: dates.last_email_date ?? undefined,
    lastMeeting: dates.last_event_date ?? undefined,
    nextMeeting: dates.next_event_date ?? undefined,
    within90: !!lastInteraction && Date.now() - Date.parse(lastInteraction) < 90 * 864e5,
    lastNote: last ? {
      id: last.id, at: last.created_at,
      text: stripHtml(String(last.content ?? '')).slice(0, 280),
      full: stripHtml(String(last.content ?? '')).slice(0, 12000),
    } : undefined,
    duplicates: recs.length - 1,
  };
}

export const affinityCompany = (domain: string) =>
  unstable_cache(() => fetchCompany(domain), ['affinity-company-v3', domain], { revalidate: HOUR, tags: ['affinity:' + domain] })();

// ---------------------------------------------------------------- team history

/**
 * Every email and meeting between the company and anyone at Telescope, from
 * Affinity's interaction log, across all of the company's org records. Affinity
 * caps one query at a year, so this walks back YEARS one year at a time.
 * Internal people (type 1) are Telescope; everyone else is the company side.
 */
const YEARS = 3;

export type Person = { name: string; email?: string; internal: boolean };
export type TeamEmail = { id: number; at: string; subject: string; inbound: boolean; from: Person; to: Person[] };
export type TeamMeeting = { id: number; at: string; title: string; telescope: Person[]; company: Person[]; notes: number };
export type TeamHistory = { emails: TeamEmail[]; meetings: TeamMeeting[] };

const person = (p: any): Person => ({
  name: [p?.first_name, p?.last_name].filter(Boolean).join(' ') || p?.primary_email || 'Unknown',
  email: p?.primary_email ?? undefined,
  internal: p?.type === 1,
});

async function interactions(orgId: number, type: 0 | 3): Promise<any[]> {
  const out: any[] = [];
  const now = Date.now(), DAY = 864e5, iso = (t: number) => new Date(t).toISOString();
  // Each window must be at most a year. Meetings also get the next 120 days, for booked calls.
  const windows: [number, number][] = Array.from({ length: YEARS }, (_, y) => [now - (y + 1) * 365 * DAY, now - y * 365 * DAY]);
  if (type === 0) windows.unshift([now, now + 120 * DAY]);
  for (const [from, to] of windows) {
    const start = iso(from), end = iso(to);
    // Affinity caps page_size at 100. At most 10 pages a year keeps very busy companies fast.
    let token = '', pages = 0;
    do {
      const r = await aget(`/interactions?organization_id=${orgId}&type=${type}&start_time=${start}&end_time=${end}&page_size=100${token ? '&page_token=' + token : ''}`);
      out.push(...(r?.emails ?? r?.events ?? []));
      token = r?.next_page_token ?? '';
    } while (token && ++pages < 10);
  }
  return out;
}

async function fetchHistory(orgIds: number[]): Promise<TeamHistory> {
  const [mail, meets] = await Promise.all([
    Promise.all(orgIds.map((id) => interactions(id, 3))).then((x) => x.flat()),
    Promise.all(orgIds.map((id) => interactions(id, 0))).then((x) => x.flat()),
  ]);
  const uniq = <T extends { id: number }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()];
  const emails = uniq(mail.map((e: any) => ({
    id: e.id, at: e.date, subject: String(e.subject ?? '(no subject)'),
    inbound: e.direction === 1 || e.from?.type !== 1,
    from: person(e.from), to: [...(e.to ?? []), ...(e.cc ?? [])].map(person),
  }))).sort((a, b) => b.at.localeCompare(a.at));
  const meetings = uniq(meets.map((m: any) => {
    const ps: Person[] = (m.persons ?? []).map(person);
    return {
      id: m.id, at: m.start_time ?? m.date, title: String(m.title ?? 'Meeting'),
      telescope: ps.filter((p) => p.internal), company: ps.filter((p) => !p.internal),
      notes: (m.notes ?? []).length,
    };
  })).sort((a, b) => b.at.localeCompare(a.at));
  return { emails, meetings };
}

export const affinityHistory = (domain: string, orgIds: number[]) =>
  unstable_cache(() => fetchHistory(orgIds), ['affinity-history', domain, orgIds.join(',')], { revalidate: HOUR, tags: ['affinity:' + domain] })();
