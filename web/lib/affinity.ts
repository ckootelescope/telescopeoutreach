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
  lastNote?: { at: string; text: string };
  duplicates: number;          // other Affinity orgs on the same domain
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
    inCG: (org.list_entries ?? []).some((e: any) => e.list_id === CG_COMPANIES),
    tpStatus: typeof status === 'object' ? status?.text : status ?? undefined,
    tpOwners: [...new Set(owners)],
    lastInteraction,
    lastEmail: dates.last_email_date ?? undefined,
    lastMeeting: dates.last_event_date ?? undefined,
    nextMeeting: dates.next_event_date ?? undefined,
    within90: !!lastInteraction && Date.now() - Date.parse(lastInteraction) < 90 * 864e5,
    lastNote: last ? { at: last.created_at, text: stripHtml(String(last.content ?? '')).slice(0, 280) } : undefined,
    duplicates: recs.length - 1,
  };
}

export const affinityCompany = (domain: string) =>
  unstable_cache(() => fetchCompany(domain), ['affinity-company', domain], { revalidate: HOUR, tags: ['affinity:' + domain] })();
