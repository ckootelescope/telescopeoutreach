// Self-test for the research ingest door (db/research_ingest.sql). Everything runs in
// one transaction that is rolled back at the end, so nothing it writes survives.
//   node scripts/research_selftest.js
const { connect } = require('./db');

let fails = 0;
const ok = (cond, what, extra) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + what + (cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) fails++;
};

(async () => {
  const c = await connect();
  await c.query('begin');
  try {
    await c.query(`insert into research.theme (slug, name) values ('test-warehouse', 'Test: warehouse automation'), ('test-grid', 'Test: grid')`);
    const key = (await c.query(`select research.issue_key('selftest') k`)).rows[0].k;
    const submit = async (p, k = key) => (await c.query('select public.research_submit($1, $2::jsonb) r', [k, JSON.stringify(p)])).rows[0].r;
    const lookup = async (p) => (await c.query('select public.research_lookup($1, $2::jsonb) r', [key, JSON.stringify(p)])).rows[0].r;
    const count = async (t) => Number((await c.query(`select count(*) n from research.${t}`)).rows[0].n);

    // themes registered through the door
    let rt = await (async () => (await c.query('select public.research_submit($1, $2::jsonb) r', [key, JSON.stringify({ type: 'theme', themes: [{ slug: 'test-ports', name: 'Test: ports', description: 'x' }] })])).rows[0].r)();
    ok(rt.status === 'accepted' && rt.result.active.includes('test-ports'), 'theme registered through the door', rt);

    // wrong key: refused before anything is stored
    let err = '';
    const inboxBefore = await count('inbox');
    await c.query('savepoint s1');
    try { await submit({ type: 'run' }, 'rk_wrong'); } catch (e) { err = e.message; }
    await c.query('rollback to savepoint s1');
    ok(/invalid or revoked/.test(err), 'wrong key is refused');
    ok((await count('inbox')) === inboxBefore, 'a refused key leaves no inbox row');

    // start a run
    let r = await submit({ type: 'run', run_key: 'selftest-run-1', platform: 'alphasense', theme: 'test-warehouse', query: 'warehouse robotics adoption',
      items: [{ external_id: 'T1', title: 'Former VP Ops', outcome: 'outstanding' }, { external_id: 'T9', title: 'Old', outcome: 'skipped_irrelevant' }] });
    ok(r.status === 'accepted' && r.result.items === 2, 'run start accepted', r);

    const t1 = {
      type: 'transcript', run_key: 'selftest-run-1',
      source: { platform: 'alphasense', external_id: 'T1', url: 'https://research.alpha-sense.com/doc/T1', title: 'Former VP Ops at a 3PL on robotics',
        published_on: '2026-11-20', themes: ['test-warehouse'],
        expert: { title: 'Former VP Operations', current_company: 'Big 3PL', background: '20 years running DCs' },
        summary: 'A former 3PL ops leader on why robot pilots stall.' },
      companies: [{ ref: 'c1', name: 'Acme Robotics, Inc.', domain: 'https://www.acmerobotics.com/' }, { ref: 'c2', name: 'Locus Robotics', domain: 'locusrobotics.com' }],
      evidence: [
        { company: 'c1', kind: 'customer_feedback', company_role: 'vendor', claim: 'Pilots at two DCs hit the throughput target but stalled on IT integration with the WMS.', sentiment: 'mixed', quality: 'A', speaker_role: 'customer' },
        { company: 'c2', kind: 'competitive_position', claim: 'Seen as the default choice for goods-to-person picking in mid-size DCs.', sentiment: 'positive', quality: 'B' },
        { kind: 'pain_point', theme: 'test-warehouse', claim: 'Every new robot vendor needs its own WMS integration, which takes months.', sentiment: 'negative', quality: 'A' },
      ],
      insights: [{ kind: 'pain_point', statement: 'WMS integration, not robot performance, is what stalls warehouse robot rollouts.', evidence: [0, 2] }],
      experts: [{ full_name: 'Jane Doe', title: 'VP Automation', current_company: 'Big 3PL', linkedin_url: 'https://www.linkedin.com/in/janedoe/?trk=x',
        relevance: 'Ran the Acme pilot', companies: ['c1'], themes: ['test-warehouse'] }],
    };
    r = await submit(t1);
    ok(r.status === 'accepted' && r.result.evidence_added === 3, 'transcript accepted with 3 evidence', r);
    ok((await c.query(`select domain from research.company where name_key = 'acme robotics'`)).rows[0]?.domain === 'acmerobotics.com', 'domain normalized (scheme, www, slash)');
    ok((await c.query(`select outcome from research.run_item where external_id = 'T1'`)).rows[0]?.outcome === 'reviewed', 'run item flipped to reviewed');

    // exact resend: nothing new
    const before = await count('evidence');
    r = await submit(t1);
    ok(r.status === 'already_received' && (await count('evidence')) === before, 'identical resend is a no-op', r);

    // same transcript, one more finding and a re-worded duplicate: only the new one lands
    const t1b = JSON.parse(JSON.stringify(t1));
    t1b.evidence.push({ company: 'c1', kind: 'adoption_signal', claim: 'Expanding to a third DC next quarter after the integration was fixed.', sentiment: 'positive', quality: 'B' });
    t1b.evidence[0].claim = 'Pilots at two DCs hit the throughput target, but stalled on IT integration with the WMS!';
    r = await submit(t1b);
    ok(r.status === 'accepted' && r.result.evidence_added === 1 && r.result.evidence_already_known === 3, 'changed resend adds only the new finding', r);
    ok((await count('source_doc')) === 1 && (await c.query(`select count(*) n from research.company where domain = 'acmerobotics.com'`)).rows[0].n === '1', 'no duplicate transcript or company');
    ok((await c.query(`select count(*) n from research.expert where linkedin_key = 'linkedin.com/in/janedoe'`)).rows[0].n === '1', 'expert de-duplicated by LinkedIn');

    // bad payload: rejected, inbox keeps the reason, nothing partial is written
    const docs = await count('source_doc'), comps = await count('company');
    r = await submit({ type: 'transcript', source: { platform: 'alphasense', external_id: 'T2', url: 'https://x.com/T2', title: 'Bad one', themes: ['test-warehouse'] },
      companies: [{ ref: 'c1', name: 'Halfway Co', domain: 'halfway.com' }],
      evidence: [{ company: 'c1', kind: 'made_up_kind', claim: 'This kind does not exist so the whole payload must roll back.', quality: 'A' }] });
    ok(r.status === 'rejected' && /kind/.test(r.error), 'invalid kind rejected with a reason', r);
    ok((await count('source_doc')) === docs && (await count('company')) === comps, 'rejected payload wrote nothing (no Halfway Co, no T2)');
    r = await submit({ type: 'transcript', source: { platform: 'alphasense', external_id: 'T3', url: 'https://x.com/T3', title: 'Unknown theme', themes: ['nope'] } });
    ok(r.status === 'rejected' && /unknown theme/.test(r.error), 'unknown theme rejected and lists the valid ones', r);
    r = await submit({ type: 'transcript', source: { platform: 'alphasense', external_id: 'T4', url: 'https://x.com/T4', title: 'Has text', themes: ['test-warehouse'], text: 'verbatim...' } });
    ok(r.status === 'rejected' && /transcript text/.test(r.error), 'transcript text refused');
    r = await submit({ type: 'transcript', source: { platform: 'alphasense', external_id: 'T5', url: 'http://x.com/T5', title: 'Not https', themes: ['test-warehouse'] } });
    ok(r.status === 'rejected', 'non-https link refused');

    // look-alike company without a domain -> flagged, not merged
    r = await submit({ type: 'transcript', source: { platform: 'alphasights', external_id: 'S1', url: 'https://alphasights.com/S1', title: 'Grid call', themes: ['test-grid'] },
      companies: [{ ref: 'a', name: 'Acme Robotic' }],
      evidence: [{ company: 'a', kind: 'other', claim: 'Mentioned in passing as a possible vendor for substations.', quality: 'C' }] });
    ok(r.status === 'accepted' && r.result.companies_needing_review.includes('Acme Robotic'), 'look-alike flagged for review', r);
    ok(Number((await c.query(`select count(*) n from research.company_dup_candidate`)).rows[0].n) >= 1, 'duplicate candidate recorded');

    // three independent transcripts behind an insight -> supported
    for (const id of ['T6', 'T7']) {
      r = await submit({ type: 'transcript', source: { platform: 'alphasense', external_id: id, url: 'https://x.com/' + id, title: 'Call ' + id, themes: ['test-warehouse'] },
        evidence: [{ kind: 'pain_point', claim: 'WMS integration work is what delays robot rollouts at our sites (' + id + ').', quality: 'B' }],
        insights: [{ kind: 'pain_point', statement: 'WMS integration, not robot performance, is what stalls warehouse robot rollouts.', evidence: [0] }] });
    }
    ok((await c.query(`select status from research.insight where statement_key like 'wms integration%'`)).rows[0]?.status === 'supported', 'insight promoted to supported after 3 transcripts');

    // lookups
    const L = await lookup({ platform: 'alphasense', seen: ['T1', 'T404'], theme: 'test-warehouse' });
    ok(L.seen.length === 1 && L.seen[0].external_id === 'T1', 'lookup.seen reports only reviewed transcripts', L.seen);
    ok(L.themes.some((t) => t.slug === 'test-grid'), 'lookup lists themes');
    ok(L.my_rejected.length >= 3, 'lookup returns my rejected submissions with errors');
    ok(L.known_companies.some((x) => x.domain === 'acmerobotics.com'), 'lookup lists known companies in a theme');
    ok(L.outstanding.every((x) => x.external_id !== 'T1'), 'reviewed transcript is not outstanding');

    // guards
    await c.query('savepoint s2');
    err = '';
    try { await c.query(`delete from research.evidence`); } catch (e) { err = e.message; }
    await c.query('rollback to savepoint s2');
    ok(/archived, not deleted/.test(err), 'hard delete blocked');
    ok(Number((await c.query(`select count(*) n from research.audit_log where actor = 'key:selftest'`)).rows[0].n) > 10, 'audit log records changes with the key as actor');
    const grants = (await c.query(`select has_function_privilege('anon', 'public.research_submit(text, jsonb)', 'execute') a,
                                          has_function_privilege('authenticated', 'public.research_submit(text, jsonb)', 'execute') u,
                                          has_function_privilege('service_role', 'public.research_submit(text, jsonb)', 'execute') s,
                                          has_schema_privilege('anon', 'research', 'usage') su`)).rows[0];
    ok(!grants.a && !grants.u && grants.s && !grants.su, 'only service_role can call the door; anon has no schema access', grants);
    ok(Number((await c.query(`select count(*) n from public.company where primary_domain in ('acmerobotics.com','locusrobotics.com')`)).rows[0].n) === 0, 'outreach tracker untouched');
  } finally {
    await c.query('rollback');
    await c.end();
  }
  console.log(fails ? `\n${fails} FAILED (all test writes rolled back)` : '\nall passed (all test writes rolled back)');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });
