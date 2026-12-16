// Reconcile step status from Gmail. A step is 'sent' when the message actually
// left the mailbox, not when a draft was created, so the mailbox decides.
//
// Matching rule: within a sequence's thread, the Nth outbound message from
// Calvin is step N. That holds for both engines because a restart opens its own
// thread, and it survives Calvin sending by hand instead of from a draft.
//
//   node scripts/mark_sent.js            report only
//   node scripts/mark_sent.js --apply    write the changes
const fs = require('fs');
const path = require('path');
const https = require('https');
const { connect } = require('./db');
const { req, token, httpFails, quotaHits } = require('./gmail_req');

const ROOT = path.join(__dirname, '..');
const ME = 'calvin@telescopepartners.com';
const APPLY = process.argv.includes('--apply');
const HISTORY = process.argv.includes('--history');

// Gmail HTTP lives in gmail_req: 403-quota retry with a global gate.
const addrs = s => (String(s || '').match(/[\w.+-]+@[\w.-]+/g) || []).map(x => x.toLowerCase());

// Calvin's outbound on a thread, up to the point the founder first wrote back.
// Everything after a reply is conversation, not cadence, and counting it marks
// steps sent that were never written.
function cadenceSends(thread) {
  const msgs = (thread.messages || []).map(m => {
    const h = {}; (m.payload?.headers || []).forEach(x => h[x.name.toLowerCase()] = x.value);
    return { id: m.id, ts: Number(m.internalDate), subject: h.subject || null,
             from: addrs(h.from)[0] || '' };
  }).sort((a, b) => a.ts - b.ts);
  const reply = msgs.find(m => m.from && !/@telescopepartners\.com$/i.test(m.from) &&
    !/mailer-daemon|postmaster|reminder@superhuman|calendar-notification/i.test(m.from));
  const cutoff = reply ? reply.ts : Infinity;
  return msgs.filter(m => m.from === ME && m.ts < cutoff);
}

async function main() {
  const t = await token();
  const c = await connect();

  // Every step that the database still believes has not gone out, on any
  // sequence that is not already finished by a reply or a bounce.
  const open = await c.query(`
    select q.id seq_id, co.name company, co.id company_id, ct.id contact_id, ct.email,
           s.id step_id, s.step_no, s.status, s.due_date::text due,
           coalesce(s.thread_id, (select s2.thread_id from step s2
              where s2.sequence_id = q.id and s2.thread_id is not null
              order by s2.step_no limit 1)) thread_id
      from step s
      join sequence q on q.id = s.sequence_id
      join company co on co.id = q.company_id
      join contact ct on ct.id = q.contact_id
     where s.status in ('planned','drafted')
       and q.status in ('active','needs_scheduling','completed')
       -- pt_today(), not current_date: the server runs UTC, so after 5pm Pacific
       -- current_date is tomorrow and this pulls in steps that are not due yet.
       and s.due_date <= pt_today()
     order by co.name, s.step_no`);

  // One Gmail fetch per thread, not per step, and several at once. Serial
  // fetches left the database connection idle for minutes, which the pooler
  // eventually closed underneath the run.
  const out = new Map();
  async function fetchThreads(ids) {
    const todo = ids.filter(th => !out.has(th));
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => {
      while (i < todo.length) {
        const th = todo[i++];
        const r = await req({ hostname: 'gmail.googleapis.com',
          path: `/gmail/v1/users/me/threads/${th}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`,
          method: 'GET', headers: { Authorization: 'Bearer ' + t } });
        out.set(th, r.s === 200 ? cadenceSends(JSON.parse(r.b)) : null);
      }
    }));
  }
  await fetchThreads([...new Set(open.rows.map(r => r.thread_id).filter(Boolean))]);

  // The reverse direction. A backfill can mark a step sent that never left the
  // mailbox, and that error is worse than the forward one: it silently skips an
  // email and advances the cadence. Same rule, run backwards.
  const claimed = await c.query(`
    select q.id seq_id, co.name company, q.status seq_status, s.id step_id, s.step_no,
           s.sent_at::date::text sent_on,
           coalesce(s.thread_id, (select s2.thread_id from step s2
              where s2.sequence_id = q.id and s2.thread_id is not null
              order by s2.step_no limit 1)) thread_id
      from step s
      join sequence q on q.id = s.sequence_id
      join company co on co.id = q.company_id
     where s.status = 'sent'
       and q.status in ('active','needs_scheduling','replied','completed')
     order by co.name, s.step_no`);

  await fetchThreads([...new Set(claimed.rows.map(r => r.thread_id).filter(Boolean))]);

  const phantom = claimed.rows.filter(r => {
    const mine = r.thread_id ? out.get(r.thread_id) : null;
    return mine && mine.length < r.step_no;   // null means the fetch failed, so leave it alone
  });

  const hits = [], missing = [];
  for (const r of open.rows) {
    const mine = r.thread_id ? out.get(r.thread_id) : null;
    if (!mine || mine.length < r.step_no) { missing.push(r); continue; }
    hits.push({ ...r, msg: mine[r.step_no - 1] });
  }

  if (httpFails()) {
    console.log("WARNING: " + httpFails() + " gmail requests failed after retries.");
    console.log("This sweep is INCOMPLETE - sends may be missing. Not writing.");
    if (APPLY) { await c.end(); process.exit(2); }
  }
  console.log('open steps due on or before today: ' + open.rows.length);
  console.log('confirmed sent in gmail: ' + hits.length);
  hits.forEach(h => console.log('  SENT    ' + new Date(h.msg.ts - 7 * 3600e3).toISOString().slice(0, 10) +
    ' | E' + h.step_no + ' ' + h.company));
  console.log('still genuinely unsent: ' + missing.length);
  missing.forEach(m => console.log('  UNSENT  due ' + m.due + ' | E' + m.step_no + ' ' + m.company +
    (m.status === 'drafted' ? ' (draft waiting)' : '')));
  // A phantom on a live cadence should resume. A phantom on a cadence that has
  // already ended should NOT: resetting it to planned would resurrect a dead
  // sequence into the due queue. Those are corrected to 'cancelled' instead, and
  // only when explicitly asked for, since it rewrites history.
  const live = phantom.filter(p => ['active', 'needs_scheduling'].includes(p.seq_status));
  const ended = phantom.filter(p => !['active', 'needs_scheduling'].includes(p.seq_status));
  console.log('marked sent but never left the mailbox, live cadence: ' + live.length);
  live.forEach(p => console.log('  PHANTOM claimed ' + p.sent_on + ' | E' + p.step_no + ' ' + p.company));
  console.log('same, on cadences that already ended: ' + ended.length +
    (HISTORY ? ' (correcting to cancelled)' : ' (reported only, pass --history to correct)'));
  ended.forEach(p => console.log('  HISTORY claimed ' + p.sent_on + ' | E' + p.step_no + ' ' + p.company));

  if (!APPLY) { console.log('\n(report only - pass --apply to write)'); await c.end(); return; }

  if (HISTORY) {
    for (const p of ended) {
      await c.query(`update step set status='cancelled', sent_at=null where id=$1`, [p.step_id]);
    }
  }

  // Reset the phantoms to planned and give them a due date from the real last
  // send, so the cadence resumes where the mailbox actually left it.
  for (const p of live) {
    const mine = out.get(p.thread_id);
    const last = mine[mine.length - 1];
    const kind = (await c.query(`select kind from sequence where id=$1`, [p.seq_id])).rows[0].kind;
    const GAPS = { first: { 2: 2, 3: 5, 4: 5 }, restart: { 2: 2, 3: 3, 4: 5 } };
    const base = last ? new Date(last.ts).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    const due = new Date(Date.parse(base + 'T12:00:00Z') + (GAPS[kind][p.step_no] || 2) * 864e5)
      .toISOString().slice(0, 10);
    await c.query(`update step set status='planned', sent_at=null, due_date=$2 where id=$1`,
      [p.step_id, due < new Date().toISOString().slice(0, 10) ? new Date().toISOString().slice(0, 10) : due]);
  }

  let ev = 0;
  for (const h of hits) {
    await c.query(`update step set status='sent', sent_at=$2, thread_id=coalesce(thread_id,$3)
                    where id=$1`, [h.step_id, new Date(h.msg.ts).toISOString(), h.thread_id]);
    const e = await c.query(
      `insert into email_event (contact_id, company_id, direction, sender_email, peer_email,
                               thread_id, message_id, subject, sent_at, source)
       values ($1,$2,'out',$3,$4,$5,$6,$7,$8,'gmail') on conflict (message_id) do nothing returning id`,
      [h.contact_id, h.company_id, ME, h.email, h.thread_id, h.msg.id, h.msg.subject,
       new Date(h.msg.ts).toISOString()]);
    if (e.rows.length) ev++;
  }

  // A step that just went out drags its successors with it. Without this the
  // next email carries a due date that is already in the past and fires the
  // same day, which collapses the cadence.
  const GAP = { first: { 2: 2, 3: 5, 4: 5 }, restart: { 2: 2, 3: 3, 4: 5 } };
  // ...and it drags EVERY successor, not just the next one. Moving only E3 left
  // E4 sitting on its original date, so a cadence whose E2 went out late ended
  // up with E3 and E4 due the same day and two follow-ups landing on one thread.
  // Walk the rest of the cadence, accumulating gaps off the real send date.
  const moved = [];
  for (const h of hits) {
    const kind = (await c.query(`select kind from sequence where id=$1`, [h.seq_id])).rows[0].kind;
    let anchor = new Date(h.msg.ts).toISOString().slice(0, 10);
    for (let n = h.step_no + 1; n <= 4; n++) {
      const gap = GAP[kind][n];
      if (!gap) break;
      anchor = new Date(Date.parse(anchor + 'T12:00:00Z') + gap * 864e5).toISOString().slice(0, 10);
      // Only ever push a step later. Pulling one earlier would fire it ahead of
      // schedule, and a step already correctly spaced needs no help.
      const r = await c.query(
        `update step set due_date=$3 where sequence_id=$1 and step_no=$2
           and status='planned' and due_date < $3 returning id`,
        [h.seq_id, n, anchor]);
      if (r.rows.length) moved.push(`${h.company} E${n} -> ${anchor}`);
    }
  }
  if (moved.length) { console.log('re-anchored:'); moved.forEach(m => console.log('  ' + m)); }

  // a sequence with nothing left to send is done. Round 1 has three emails since 2026-12-15
  // (Email 4 removed), so this no longer requires four sent steps.
  const done = await c.query(`
    update sequence q set status='completed', ended_on=(select max(s.sent_at)::date from step s where s.sequence_id=q.id)
     where q.status='active'
       and not exists (select 1 from step s where s.sequence_id=q.id and s.status in ('planned','drafted'))
       and (select count(*) from step s where s.sequence_id=q.id and s.status='sent') >= 3
     returning q.id`);

  // keep the file the scheduler reads in step with the database
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'followups.json'), 'utf8'));
  const key = new Set(hits.map(h => String(h.email).toLowerCase() + '#' + h.step_no));
  let closed = 0;
  cfg.pending.forEach(e => {
    if (e.status === 'pending' && key.has(String(e.email).toLowerCase() + '#' + e.emailNumber)) {
      e.status = 'sent'; e.processedAt = new Date().toISOString(); closed++;
    }
  });
  fs.writeFileSync(path.join(ROOT, 'followups.json'), JSON.stringify(cfg, null, 2));

  console.log(JSON.stringify({ steps_marked_sent: hits.length, outbound_events_inserted: ev,
    sequences_completed: done.rows.length, followups_entries_closed: closed }, null, 1));
  await c.end();
}
main().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
