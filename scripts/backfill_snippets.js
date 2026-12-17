// One-off: fill email_event.snippet (Gmail's body preview) for each company's latest
// inbound reply, so the side panel can show what the founder said last. New replies get
// a snippet from sync_replies.js. Report-only by default; --apply writes.
// About one Gmail metadata read per company, paced at ~3 a second (the robot shares the quota).
const { connect } = require('./db');
const { req, token } = require('./gmail_req');
const APPLY = process.argv.includes('--apply');

(async () => {
  const c = await connect();
  const rows = (await c.query(
    `select distinct on (company_id) id, company_id, message_id, sent_at
       from email_event
      where direction = 'in' and snippet is null and message_id ~ '^[0-9a-f]{12,20}$'
      order by company_id, sent_at desc`)).rows;
  console.log(`latest replies without a preview: ${rows.length}`);
  if (!APPLY) { console.log('(report only - pass --apply to fetch and write)'); await c.end(); return; }
  const t = await token();
  let ok = 0, miss = 0;
  for (const r of rows) {
    const m = await req({ hostname: 'gmail.googleapis.com', method: 'GET',
      path: `/gmail/v1/users/me/messages/${r.message_id}?format=metadata&metadataHeaders=Subject`,
      headers: { Authorization: 'Bearer ' + t } });
    if (m.s === 200 && JSON.parse(m.b).snippet) {
      await c.query('update email_event set snippet = $1 where id = $2', [String(JSON.parse(m.b).snippet).slice(0, 400), r.id]);
      ok++;
    } else miss++;
    await new Promise((res) => setTimeout(res, 330));
  }
  console.log(`previews written: ${ok}   not found in Gmail: ${miss}`);
  await c.end();
})().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });
