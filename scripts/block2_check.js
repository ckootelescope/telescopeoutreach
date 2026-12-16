/**
 * Block 2 checker for Round 1 Email 1. Read-only.
 *
 *   node scripts/block2_check.js "<draft paragraph>"   rule check + last 5 Block 2s
 *   node scripts/block2_check.js --recent 10           just print the last N Block 2s
 *
 * Rules come from the Block 2 section of CLAUDE.md. This catches the mechanical failures.
 * The judgment checks (swap test, homepage test) still need a human or the model.
 */
const { connect } = require('./db');

/** Opener HTML comes from Superhuman with classes, <br/> and &#39;, so convert it here. */
const toText = html => String(html || '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/div>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const BANNED = [
  [/i spen[dt] most (of )?(my )?time/i, 'stock opener "I spend most of my time"'],
  [/thematic (work|investors?)/i, '"thematic work / thematic investors"'],
  [/pattern we keep seeing/i, '"the pattern we keep seeing"'],
  [/the ones that stall/i, '"the ones that stall"'],
  [/is interesting though/i, '"is interesting though"'],
  [/what (i|we) (really )?like about/i, '"What I like about"'],
  [/one thing (i|we)('ve| have)? ?(noticed|seen|learned)|keep thinking about/i, '"one thing I\'ve noticed / keep thinking about"'],
  [/system of (record|action)|operating layer/i, 'platform / system-of-record claim'],
  [/rather than (just )?another|not just another|than another (tool|dashboard)/i, '"rather than just another X"'],
  [/huge opportunity|game ?changer|table stakes|the fact that|especially compelling/i, 'inflated phrase'],
  [/help (lead|drive) our|alongside my principal/i, 'credential lead-in'],
  // 2026-12-15: vision shapes Calvin rejected in every December original. They name the company
  // winning, not what changes for the customer.
  [/\bthe default way\b|\bthe fastest way to\b|\bthe standard every\b|\b(copilot|front office|operating system|platform|layer|engineer) every\b|\bevery \w+( \w+)? (runs on|relies on|works in|runs through)\b/i, 'rejected vision shape ("the default way", "the X every Y runs on", "the standard every")'],
  [/\b(still )?lacks\b|\bthere'?s no (tool|software|platform|system)\b/i, 'market-gap claim ("industry lacks X"). Fact-check it against the incumbents first (Layer 9)'],
];

/**
 * Voice checks, added 2026-10-12. The model's own voice reaches for a clever closing line
 * ("shifts who keeps the margin", "keeps what it already paid to learn"). None of Calvin's
 * replied-to openers do that. They are plain and concrete. Since 2026-12-15 Block 2 follows the December structure in CLAUDE.md (Block 2).
 */
const VOICE = [
  [/\b(margin|leverage|moat|flywheel|unlock(s|ed)?|tailwinds?|paradigm|intelligence layer|control plane)\b/i, 'abstract payoff noun'],
  [/\b(quietly|finally|fundamentally|essentially|truly)\b/i, 'narrator adverb'],
  [/\bwho (keeps|owns|captures|wins)\b|\bshifts? (who|where|the)\b/i, 'clever "who keeps / shifts who" payoff'],
  [/\b(paid|pays) to (learn|know)\b|\bbuys? (it|that \w+) back\b/i, 'aphorism'],
  [/\b(isn't|is not) (the|really the) \w+,? (it's|it is)\b|\bdisguised as\b|\bwearing .{0,30} clothes\b/i, '"it\'s not X, it\'s Y" reframe (disguised-problem openers had the lowest Email 1 reply rate, 16%)'],
  [/\bnobody in the chain\b|\beveryone in the chain\b/i, 'abstract system narration'],
];

function voice(p) {
  const out = [];
  for (const [re, label] of VOICE) if (re.test(p)) out.push('voice: ' + label);
  const sentences = p.split(/(?<=[.?!])\s+/).filter(s => s.trim());
  const last = sentences[sentences.length - 1] || '';
  // 2026-12-15: December structure. Came across / pain point / (what changes) / bigger vision / fit line.
  const s0 = (sentences[0] || '').trim(), s01 = s0 + ' ' + (sentences[1] || '');
  if (!/came across|read some of your|had a chance to read/i.test(s0)) out.push('template: sentence 1 should say why we came across the company ("We\'ve been spending a ton of time across [market] and came across [Company] as part of that work.")');
  if (!/addressing a very real pain point|the bet you guys are making/i.test(s01)) out.push('template: the pain sentence should open "I think you guys are addressing a very real pain point" (or "I think the bet you guys are making is that")');
  if (!/bigger (vision|value prop|opportunity)|what i find interesting|what'?s interesting is/i.test(p)) out.push('template: missing the bigger-vision sentence ("Ultimately, I see the bigger vision here being...")');
  if (!/^I think we'd be a great fit given your stage and our focus in the space\.?$/i.test(last.trim())) out.push('template: last sentence should be "I think we\'d be a great fit given your stage and our focus in the space."');
  if (/bigger (vision|value prop) here becoming/i.test(p)) out.push('warn: "bigger vision here becoming [X]" is how most rejected December originals ended. Check X is something the customer can now do, not a description of the product');
  if (/as we'?ve heard/i.test(p)) out.push('warn: "as we\'ve heard" needs a real source (Granola, Affinity or Calvin). If there is none, use "my read is" or "what stood out to me"');
  // 2026-11-11: lowercase retired. Flag drafts that are still all lowercase or start a sentence lowercase.
  if (!/[A-Z]/.test(p)) out.push('casing: write in normal sentence case, not all lowercase (2026-11-11)');
  else if (sentences.some(s => /^[a-z]/.test(s.trim()))) out.push('casing: every sentence should start with a capital letter (2026-11-11)');
  if (/(^|[\s(])i(?=[\s'’])/.test(p)) out.push('casing: capitalize "I"');
  return out;
}

/** Long shared phrases with the company's own site text means it fails the homepage test. */
function homepage(p, siteText) {
  const words = s => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  const site = ' ' + words(siteText).join(' ') + ' ';
  const w = words(p), hits = new Set();
  for (let i = 0; i + 5 <= w.length; i++) {
    const g = w.slice(i, i + 5).join(' ');
    if (site.includes(' ' + g + ' ')) hits.add(g);
  }
  return [...hits].map(g => 'homepage: shares "' + g + '" with the company site');
}

function check(p) {
  const out = [];
  if (/—|–|--| - /.test(p)) out.push('dash (em, en, double hyphen or spaced hyphen)');
  if (/:/.test(p)) out.push('colon');
  if (/;/.test(p)) out.push('semicolon');
  const sentences = p.split(/(?<=[.?!])\s+/).filter(s => s.trim());
  if (sentences.length < 4 || sentences.length > 5) out.push(`${sentences.length} sentences (want 4 to 5)`);
  const words = p.split(/\s+/).filter(Boolean).length;
  if (words < 65 || words > 140) out.push(`${words} words (want 65 to 140)`);
  if (/\$\d|\d+%|\d+x\b|\braised\b|\bseed round\b/i.test(p)) out.push('metric or funding used in Block 2');
  for (const [re, label] of BANNED) if (re.test(p)) out.push('banned: ' + label);
  return out;
}

/** Block 2 is the paragraph after the Telescope intro and before the close. */
function block2(html) {
  const paras = toText(html).split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  const intro = paras.findIndex(s => /Series A fund|Mickey|Sequoia/i.test(s));
  const close = paras.findIndex(s => /^I'd love to chat/i.test(s));
  if (intro >= 0 && close > intro) return paras.slice(intro + 1, close).join('\n\n');
  return paras.length >= 3 ? paras.slice(1, -1).join('\n\n') : '';
}

async function recent(n) {
  const c = await connect();
  try {
    const r = await c.query(
      `select co.name, coalesce(st.sent_at, st.drafted_at)::date d, st.body_html
         from step st join sequence s on s.id = st.sequence_id join company co on co.id = s.company_id
        where st.step_no = 1 and s.kind = 'first' and st.body_html is not null
        order by coalesce(st.sent_at, st.drafted_at, s.created_at) desc nulls last limit $1`, [n * 2]);
    return r.rows.map(x => ({ name: x.name, d: x.d, b2: block2(x.body_html) })).filter(x => x.b2).slice(0, n);
  } finally { await c.end(); }
}

module.exports = { check, block2, voice, homepage, BANNED };

if (require.main === module) (async () => {
  const args = process.argv.slice(2);
  const ri = args.indexOf('--recent');
  const n = ri >= 0 ? parseInt(args[ri + 1] || '5', 10) : 5;
  const si = args.indexOf('--site');
  const sitePath = si >= 0 ? args[si + 1] : null;
  const skip = new Set();
  if (ri >= 0) { skip.add(ri); skip.add(ri + 1); }
  if (si >= 0) { skip.add(si); skip.add(si + 1); }
  const draft = args.filter((a, i) => !skip.has(i)).join(' ').trim();
  if (draft) {
    const p = check(draft);
    const v = voice(draft);
    const h = sitePath ? homepage(draft, require('fs').readFileSync(sitePath, 'utf8')) : [];
    const hard = [...p, ...v.filter(x => !x.startsWith('warn')), ...h];
    console.log(hard.length ? 'FAIL\n  ' + hard.join('\n  ') : 'PASS mechanical and voice checks');
    v.filter(x => x.startsWith('warn')).forEach(x => console.log('  ' + x));
    if (!sitePath) console.log('  note: pass --site <file with the company homepage text> to run the homepage test');
  }
  try {
    const rows = await recent(n);
    console.log(`\nLast ${rows.length} Block 2s. Reject the draft if it repeats an opener, rhythm, pivot or closing move.`);
    rows.forEach(r => console.log(`\n[${r.d ? r.d.toISOString().slice(0, 10) : '?'}] ${r.name}\n${r.b2}`));
  } catch (e) {
    console.log('\nCould not reach the database (' + e.message + '). Pull recent step 1 bodies through the Supabase MCP instead.');
  }
})();
