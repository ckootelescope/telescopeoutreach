// Read-only tracker lookup for one company, for outreach Step 0 (net-new check).
// Prints every cadence, its steps, and whether the company ever wrote back.
// Writes nothing, so the side panel's headless runs may call it.
//
//   node scripts/tracker_lookup.js <domain>
const { connect } = require('./db');

async function main() {
  const domain = String(process.argv[2] || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) { console.error('usage: tracker_lookup.js <domain>'); process.exit(1); }
  const c = await connect();
  try {
    const r = await c.query(
      `select company, company_status, sequences, round, kind, sequence_status, started_on, ended_on,
              founder, founder_email, replied, last_in, last_out, steps
         from v_panel_company where domain = $1`, [domain]);
    if (!r.rows.length) {
      console.log(JSON.stringify({ domain, in_tracker: false, verdict: 'net new: no record in the tracker' }, null, 1));
      return;
    }
    const x = r.rows[0];
    const verdict = x.replied ? 'STOP: founder has replied before, never re-cold-email'
      : x.sequence_status === 'active' || x.sequence_status === 'needs_scheduling' ? 'STOP: cadence live right now'
      : x.sequence_status ? 'STOP: prior cadence finished, not net new (no Round 2)'
      : 'net new: company on record but no cadence';
    console.log(JSON.stringify({ domain, in_tracker: true, verdict, ...x }, null, 1));
  } finally {
    await c.end();
  }
}
main().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });
