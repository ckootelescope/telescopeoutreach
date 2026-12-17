'use server';

import { redirect } from 'next/navigation';
import { revalidatePath, revalidateTag } from 'next/cache';
import { db } from '@/lib/supabase';
import {
  affinityCompany, CG_COMPANIES, FIELD_TPOWNER, FIELD_TPSTATUS,
} from '@/lib/affinity';

/**
 * Side panel writes. Each one checks panel_write_switch first: while an action
 * is off (the default) it only records the exact write it would make in
 * panel_would_write, and the panel says "would write". See db/panel_writes.sql.
 *
 * Add to CG Companies goes straight to Affinity (no mailbox involved). Cancel
 * touches followups.json, which only the robot pushes, so it queues for it.
 */

// Owners whose companies Calvin leaves alone when adding (plan section 6).
const KEEP_OWNERS = ['Zack', 'Claire', 'Bhargav', 'Nicole'];
const OPT_PIPELINE_SQL = 331931;     // TPStatus "Pipeline: SQL"

const back = (domain: string, tab: string, note: string) =>
  `/panel?domain=${encodeURIComponent(domain)}${tab && tab !== 'overview' ? `&tab=${tab}` : ''}&note=${encodeURIComponent(note)}`;

async function writesOn(action: string) {
  const { data } = await db().from('panel_write_switch').select('writes_on').eq('action', action).maybeSingle();
  return !!data?.writes_on;
}

async function log(action: string, domain: string, payload: object, live: boolean, result?: object) {
  await db().from('panel_would_write').insert({ action, domain, payload, live, result: result ?? null });
}

async function affinityWrite(path: string, body: object) {
  const r = await fetch('https://api.affinity.co' + path, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(':' + process.env.AFFINITY_API_KEY).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Affinity ${path} ${r.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text || '{}');
}

export async function addToCG(formData: FormData) {
  const domain = String(formData.get('domain') || '');
  const tab = String(formData.get('tab') || '');
  const name = String(formData.get('name') || domain);
  if (!domain) return;

  // Affinity unreachable must stop here: treating it as "not in Affinity" would create a duplicate org.
  let a: Awaited<ReturnType<typeof affinityCompany>>;
  try { a = await affinityCompany(domain); } catch {
    redirect(back(domain, tab, 'Affinity is not answering right now, so nothing was added. Try again in a minute.'));
  }
  if (a?.inCG) redirect(back(domain, tab, 'Already in CG Companies.'));

  const ownerOk = a?.tpOwners.some((o) => KEEP_OWNERS.includes(o)) ?? false;
  const plan = {
    org: a ? { id: a.id, name: a.name } : { create: { name, domain } },
    add_to_list: CG_COMPANIES,
    set_tpowner: ownerOk ? null : 'Calvin',
    set_tpstatus: ownerOk ? null : 'Pipeline: SQL',
    reason: ownerOk ? `owner already ${a!.tpOwners.join(', ')}` : 'owner empty or not Zack/Claire/Bhargav/Nicole',
  };

  if (!(await writesOn('add_cg'))) {
    await log('add_cg', domain, plan, false);
    const what = [`add ${a?.name ?? name} to CG Companies`, plan.set_tpowner && 'set TPOwner Calvin',
      plan.set_tpstatus && 'set TPStatus Pipeline: SQL'].filter(Boolean).join(', ');
    redirect(back(domain, tab, `Test mode. Would ${what}.`));
  }

  let orgId = a?.id;
  try {
    if (!orgId) orgId = (await affinityWrite('/organizations', { name, domain })).id;
    const entry = await affinityWrite(`/lists/${CG_COMPANIES}/list-entries`, { entity_id: orgId });
    if (plan.set_tpowner) {
      await affinityWrite('/field-values', { field_id: FIELD_TPOWNER, entity_id: orgId, value: 'Calvin' });
    }
    if (plan.set_tpstatus) {
      await affinityWrite('/field-values', { field_id: FIELD_TPSTATUS, entity_id: orgId, value: OPT_PIPELINE_SQL });
    }
    await log('add_cg', domain, plan, true, { org_id: orgId, list_entry_id: entry.id });
  } catch (e: any) {
    await log('add_cg', domain, plan, true, { error: String(e.message ?? e) });
    redirect(back(domain, tab, `Affinity refused: ${String(e.message ?? e).slice(0, 140)}`));
  }
  revalidateTag('affinity:' + domain);
  redirect(back(domain, tab, 'Added to CG Companies.'));
}

export async function cancelSequence(formData: FormData) {
  const domain = String(formData.get('domain') || '');
  const tab = String(formData.get('tab') || 'outreach');
  if (!domain) return;
  const payload = { domain, reason: 'cancelled from the side panel' };

  if (!(await writesOn('cancel_sequence'))) {
    await log('cancel_sequence', domain, payload, false);
    redirect(back(domain, tab, 'Test mode. Would queue cancel_sequence.js for the robot (cancels open steps, pushes followups.json).'));
  }

  await db().from('action_queue').insert({ kind: 'cancel_sequence', payload, requested_by: 'panel' });
  await log('cancel_sequence', domain, payload, true, { queued: true });
  revalidatePath('/panel');
  redirect(back(domain, tab, 'Cancel queued. The robot runs it on its next tick (within 15 minutes, weekdays).'));
}

/** News tab "Check again": drop the day's cached Google News pull for this company. */
export async function refreshNews(form: FormData) {
  const domain = String(form.get('domain') ?? '').toLowerCase().trim();
  if (!domain) return;
  revalidateTag('news:' + domain);
  redirect(`/panel?domain=${encodeURIComponent(domain)}&tab=news`);
}
