import './panel.css';
import Link from 'next/link';
import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { resolveRef, searchCompanies } from '@/lib/lookup';
import { db } from '@/lib/supabase';
import { harmonicCompany, type HarmonicCompany } from '@/lib/harmonic';
import { affinityCompany, affinityHistory, type AffinityCompany, type TeamHistory } from '@/lib/affinity';
import {
  loadDashboard, longDate, callState, breakInOpen, htcOpen, host, todayPT,
  CallPrepSection, BreakInSection, EscalateSection, LinkRow,
} from '../dashboard/sections';
import { addToCG, cancelSequence, refreshNews } from './actions';
import { companyNews, marketTerms, NEWS_LABEL, type NewsFeed } from '@/lib/news';
import { DigNews } from './news';
import { noteGist } from '@/lib/note-gist';
import { StartOutreach } from './start-outreach';
import { PrepBrief } from './calls';
import { SectionMemory } from './section-memory';
import { Headcount } from './headcount';
import { CallCard, type CallItem } from '../dashboard/call-card';
import { PANEL_EXTENSION_ID } from '@/lib/session';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * The Chrome side panel's only UI. The extension is a thin shell that iframes
 * this route with ?domain=<the tab's company domain>, so the panel and the web
 * app share one codebase and one look.
 *
 *   /panel                  Home: the dashboard's three sections
 *   /panel?domain=x.com     that company, tabs Overview | Outreach | Calls
 *
 * Reads: v_panel_company (db/panel.sql) for the tracker, lib/harmonic and
 * lib/affinity for firmographics and CRM state (cached). Writes: ./actions,
 * each behind a panel_write_switch that starts off.
 */

type Step = {
  step_no: number; due_date: string; status: string; body?: string | null;
  sent_at: string | null; drafted_at: string | null; thread_id: string | null; draft_id: string | null;
};

type PanelCompany = {
  domain: string; company_id: number; company: string; primary_domain: string;
  company_status: string; sequences: number;
  sequence_id: number | null; round: number | null; kind: string | null; subject: string | null;
  sequence_status: string | null; started_on: string | null; ended_on: string | null;
  founder: string | null; founder_email: string | null; founder_linkedin: string | null;
  steps: Step[]; replied: boolean; last_in: string | null; last_out: string | null;
  prior_verdict: string | null; prior_source: string | null; prior_detail: string | null;
  prior_checked_on: string | null;
  last_reply_at: string | null; last_reply_from: string | null;
  last_reply_subject: string | null; last_reply_snippet: string | null;
};

const TABS = ['overview', 'outreach', 'calls', 'news'] as const;
type Tab = (typeof TABS)[number];

const SUPERHUMAN = 'https://mail.superhuman.com/calvin@telescopepartners.com/thread/';

/** "https://www.Acme.com/pricing" -> "acme.com" */
const normDomain = (raw?: string) =>
  host(String(raw ?? '').trim().toLowerCase()).split('/')[0].split('?')[0];

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** M/D in Pacific, for a date column ('2026-12-09') or a timestamp. */
function md(v: string | null | undefined) {
  if (!v) return '';
  return (isDate(v) ? new Date(v + 'T12:00:00Z') : new Date(v)).toLocaleDateString('en-US', {
    month: 'numeric', day: 'numeric', timeZone: isDate(v) ? 'UTC' : 'America/Los_Angeles',
  });
}

/** M/D/YY, for anything that may be from another year. */
function mdy(v: string | null | undefined) {
  if (!v) return '';
  return (isDate(v) ? new Date(v + 'T12:00:00Z') : new Date(v)).toLocaleDateString('en-US', {
    month: 'numeric', day: 'numeric', year: '2-digit', timeZone: isDate(v) ? 'UTC' : 'America/Los_Angeles',
  });
}

const firstName = (n: string) => n.split(' ')[0];
const daysAgo = (v?: string | null) => (v ? Math.floor((Date.now() - Date.parse(v)) / 864e5) : null);

function money(n?: number) {
  if (n == null) return '';
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${n}`;
}

const stageLabel = (s?: string) =>
  s ? s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()).replace('Venture Unknown', 'Unknown') : '';

/** Every email Calvin actually sent them through the tracker, oldest first. */
const sentEmails = (c: PanelCompany) => c.steps.filter((s) => s.status === 'sent')
  .sort((x, y) => String(x.sent_at ?? x.due_date).localeCompare(String(y.sent_at ?? y.due_date)));

/** Email 1 is the intro, Email 3 asks about the next raise, the rest are nudges. */
const EMAIL_KIND: Record<number, string> = { 1: 'Intro', 2: 'Follow-up', 3: 'Raise check-in', 4: 'Follow-up' };

/** Plain text of a sent email, paragraph per line, without the greeting. */
function emailText(html?: string | null) {
  if (!html) return '';
  return unEntity(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p)>/gi, '\n').replace(/<[^>]+>/g, ''))
    .split('\n').map((l) => l.trim()).filter(Boolean)
    .join('\n').replace(/^Hey [^-–,]+[-–,]\s*/i, '');
}

/** The part of an email that says something: the intro's middle paragraph, a nudge's first sentence. */
function emailGist(step: Step) {
  const paras = emailText(step.body).split('\n');
  if (!paras[0]) return '';
  if (step.step_no === 1 && paras.length >= 3) return paras[1];
  const first = paras[0].split(/(?<=[.?!])\s/)[0];
  return first.length > 160 ? first.slice(0, 157) + '...' : first;
}

/** "3 emails, last 12/16" or "replied 12/3". */
function outreachShort(c: PanelCompany) {
  if (c.replied && c.last_reply_at) return `replied ${md(c.last_reply_at)}`;
  const sent = sentEmails(c);
  if (!sent.length) return 'nothing sent';
  const last = sent[sent.length - 1];
  return `${sent.length} email${sent.length > 1 ? 's' : ''}, last ${md(last.sent_at ?? last.due_date)}`;
}

/** Gmail snippets arrive HTML-escaped ("I&#39;ve"). */
const unEntity = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const replyName = (c: PanelCompany) => {
  const from = c.last_reply_from ?? '';
  if (c.founder && c.founder_email && from.toLowerCase() === c.founder_email.toLowerCase()) return firstName(c.founder);
  return from || 'them';
};

/** Calvin's emails, in plain words: their last reply if they wrote back, otherwise what he sent and when. */
function MyEmails({ c, a, full }: { c: PanelCompany; a: AffinityCompany | null; full?: boolean }) {
  const sent = sentEmails(c);
  const metAfter = c.last_reply_at && a?.lastMeeting && a.lastMeeting.slice(0, 10) >= c.last_reply_at.slice(0, 10);
  return (
    <div className="pmine">
      {c.replied && (
        <>
          <p className="phead"><b className="ok-txt">{replyName(c)} replied {mdy(c.last_reply_at)}</b></p>
          {c.last_reply_snippet
            ? <blockquote className="pquote">{unEntity(c.last_reply_snippet)}{c.last_reply_snippet.length >= 190 ? '...' : ''}</blockquote>
            : <p className="dim">{c.last_reply_subject ? `"${c.last_reply_subject}". ` : ''}No preview of what they said is stored.</p>}
          {(metAfter || a?.nextMeeting) && (
            <p className="dim">
              {metAfter && <>Met {mdy(a!.lastMeeting)}. </>}
              {a?.nextMeeting && <b>Next meeting {mdy(a.nextMeeting)}.</b>}
            </p>
          )}
        </>
      )}
      {sent.length > 0 && (!c.replied || full) && (
        <>
          <p className={c.replied ? 'dim' : 'phead'}>
            {c.replied ? 'Before that you sent ' : <b>You've sent </b>}
            {c.replied ? `${sent.length} email${sent.length > 1 ? 's' : ''}` : <b>{sent.length} email{sent.length > 1 ? 's' : ''}</b>}
            {!c.replied && <>, no reply yet</>}
          </p>
          <ul className="psent">
            {sent.map((st) => {
              const gist = emailGist(st);
              return (
                <li key={st.step_no}>
                  <span className="mono d">{md(st.sent_at ?? st.due_date)}</span>
                  <b>{EMAIL_KIND[st.step_no] ?? 'Follow-up'}</b>
                  {gist && (full
                    ? <details><summary>{gist}</summary><p className="pbody">{emailText(st.body)}</p></details>
                    : <span className="dim">{gist}</span>)}
                  {full && st.thread_id && <a href={SUPERHUMAN + st.thread_id} target="_blank" rel="noopener noreferrer">Thread</a>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/** Why a Start outreach run will likely stop (CLAUDE.md guards), shown before it runs. */
function startWarning(a: AffinityCompany | null, affinityDown?: boolean) {
  if (affinityDown) return 'Affinity is not answering, so the 90-day check could not be shown here. The run checks it again and stops if it cannot.';
  if (a?.within90) return 'Affinity shows contact in the last 90 days, so the run will stop and report.';
  const others = (a?.tpOwners ?? []).filter((o) => o !== 'Calvin');
  if (others.length && !a?.tpOwners.includes('Calvin')) return `Owner is ${others.join(', ')}, not Calvin. The run will check the pipeline sheet and may stop.`;
  return undefined;
}

const hasOpenSteps = (c: PanelCompany | null) =>
  !!c && c.steps.some((s) => s.status === 'planned' || s.status === 'drafted');

// ---------------------------------------------------------------- icons

const Ic = {
  home: <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2.5 7.5 8 3l5.5 4.5V13a.5.5 0 0 1-.5.5H9.5V10h-3v3.5H3a.5.5 0 0 1-.5-.5z"/></svg>,
  open: <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M9 2.5h4.5V7M13.5 2.5 7 9M11.5 9.5v3.5a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V5a.5.5 0 0 1 .5-.5h3.5"/></svg>,
};

function Bar({ domain, home, q }: { domain?: string; home: boolean; q?: string }) {
  return (
    <header className="pbar">
      <Link className="brand" href="/panel">Telescope OS</Link>
      <form action="/panel" method="get" role="search">
        <input type="search" name="q" placeholder="Company, person or domain" defaultValue={q ?? domain ?? ''}
          aria-label="Look up a company, person or domain" />
      </form>
      <Link className="picon" href="/panel" title="Home" aria-current={home ? 'page' : undefined}>{Ic.home}</Link>
      <a className="picon" href="/dashboard" target="_blank" rel="noopener noreferrer" title="Open Telescope OS">{Ic.open}</a>
    </header>
  );
}

// ---------------------------------------------------------------- home

async function Home() {
  const d = await loadDashboard();
  const calls = callState(d);
  const htc = htcOpen(d);
  return (
    <div className="pwrap phome">
      <Bar home />
      <div className="cc-head">
        <div className="cc-date">{longDate(d.today)}</div>
        <div className="cc-sum mono">
          <span><b>{calls.today ? calls.items.length : 0}</b> calls</span>
          <span><b>{breakInOpen(d)}</b> to break in</span>
          <span className={htc ? 'warn-txt' : ''}><b>{htc}</b> to escalate</span>
        </div>
      </div>
      <CallPrepSection d={d} />
      <BreakInSection d={d} />
      <EscalateSection d={d} />
    </div>
  );
}

// ---------------------------------------------------------------- company

type Ctx = { c: PanelCompany | null; h: HarmonicCompany | null; a: AffinityCompany | null; domain: string; tab: Tab; affinityDown?: boolean };

function Overview({ c, h, a, domain, affinityDown }: Ctx) {
  const founders = h?.founders ?? [];
  const trackerFounderListed = c?.founder &&
    founders.some((f) => f.name.split(' ')[0].toLowerCase() === c.founder!.split(' ')[0].toLowerCase());
  const lastTouch = [a?.lastInteraction, c?.last_out, c?.last_in].filter(Boolean).sort().pop();
  const touchDays = daysAgo(lastTouch);

  return (
    <>
      {h?.oneLiner && <p className="pone">{h.oneLiner}</p>}
      <Suspense fallback={null}><NewsHighlights {...{ c, h, a, domain, tab: 'overview' }} /></Suspense>
      <div className="pchips">
        {h?.location && <span className="pill">{h.location}</span>}
        {a && a.duplicates > 0 && <span className="pill stop">{a.duplicates + 1} Affinity records</span>}
      </div>

      {h ? (
        <div className="kpis pstats">
          <div className="kpi"><span className="k">Stage</span><span className="v">{stageLabel(h.stage) || '–'}</span></div>
          <div className="kpi"><span className="k">Raised</span><span className="v">{money(h.raised) || '–'}</span></div>
          <div className="kpi"><span className="k">Founded</span><span className="v">{h.founded ?? '–'}</span></div>
          <div className="kpi"><span className="k">Headcount</span><span className="v">{h.headcount ?? '–'}</span></div>
        </div>
      ) : (
        <p className="pnote">Harmonic has no record for {domain}.</p>
      )}

      {h && (h.headcountSeries.length > 1 || h.departments.length > 0) && (
        <details className="psec" data-mem="headcount" open>
          <summary>
            Headcount
            <span className="count">
              {(() => { const y = h.growth.find((g) => g.label === '1yr') ?? h.growth[h.growth.length - 1];
                return y ? <b className={y.pct > 0 ? 'ok-txt' : y.pct < 0 ? 'stop-txt' : ''}>{`${y.pct > 0 ? '+' : ''}${Math.round(y.pct)}% ${y.label}`}</b> : h.headcount ?? ''; })()}
            </span>
          </summary>
          <div className="psec-body">
            <Headcount series={h.headcountSeries} growth={h.growth} departments={h.departments} now={h.headcount} />
          </div>
        </details>
      )}

      <details className="psec" data-mem="outreach" open>
        <summary>Your outreach<span className="count">{c?.sequence_id || c?.replied ? outreachShort(c) : 'none'}</span></summary>
        <div className="psec-body">
          {c?.sequence_id || c?.replied ? (
            <>
              <MyEmails c={c} a={a} />
              {c.replied && !c.sequence_id && <p className="dim">They have written back before. Never cold-email a responder.</p>}
            </>
          ) : (
            <>
              <p className="dim">You haven't emailed them.</p>
              <StartOutreach domain={domain} extensionId={PANEL_EXTENSION_ID} warn={startWarning(a, affinityDown)} />
            </>
          )}
        </div>
      </details>

      <details className="psec" data-mem="founders" open>
        <summary>Founders<span className="count">{founders.length || (c?.founder ? 1 : 0)}</span></summary>
        <div className="psec-body">
          {founders.map((f) => (
            <div className="pfounder" key={f.linkedin ?? f.name}>
              <div>
                <b>{f.name}</b> <span className="dim">{f.title}</span>
                {f.schoolMatch && <div><span className="pill ok">{f.schoolMatch}</span></div>}
              </div>
              <div className="flinks">
                {f.linkedin && <a href={f.linkedin} target="_blank" rel="noopener noreferrer">LinkedIn</a>}
                {c?.founder_email && c.founder &&
                  f.name.split(' ')[0].toLowerCase() === c.founder.split(' ')[0].toLowerCase() &&
                  <a href={`mailto:${c.founder_email}`}>Email</a>}
              </div>
            </div>
          ))}
          {c?.founder_email && !trackerFounderListed && (
            <div className="pfounder">
              <div><b>{c.founder || c.founder_email}</b> <span className="dim">emailed</span>
                <div className="mono dim">{c.founder_email}</div></div>
              <div className="flinks">
                {c.founder_linkedin && <a href={c.founder_linkedin} target="_blank" rel="noopener noreferrer">LinkedIn</a>}
                <a href={`mailto:${c.founder_email}`}>Email</a>
              </div>
            </div>
          )}
          {!founders.length && !c?.founder_email && <p className="dim">No founders found.</p>}
        </div>
      </details>

      <details className="psec" data-mem="history" open>
        <summary>Telescope history
          <span className="count">
            {touchDays == null ? 'no contact' : touchDays < 90
              ? <b className="warn-txt">touched {touchDays}d ago</b> : `last ${touchDays}d ago`}
          </span>
        </summary>
        <div className="psec-body">
          {a?.within90 && (
            <p className="pnote warn-txt">
              Affinity shows an interaction in the last 90 days. Per CLAUDE.md, stop and check before new outreach.
            </p>
          )}
          <dl className="pkv">
            <dt>Affinity</dt>
            <dd>{a ? <>{a.lastInteraction ? `last interaction ${mdy(a.lastInteraction)}` : 'no interactions'}
              {a.lastMeeting && <>, met {mdy(a.lastMeeting)}</>}
              {a.nextMeeting && <>, <b>next meeting {mdy(a.nextMeeting)}</b></>}</>
              : <span className="dim">not in Affinity</span>}</dd>
            {a?.lastNote && <><dt>Last note</dt><dd>
              <Suspense fallback={<span className="dim">{mdy(a.lastNote.at)}</span>}><NoteLine note={a.lastNote} /></Suspense>
            </dd></>}
          </dl>
        </div>
      </details>

      {h && <Suspense fallback={null}><Funding {...{ c, h, a, domain, tab: 'overview' }} /></Suspense>}

      <div className="flinks plinks">
        <a href={`https://${domain}`} target="_blank" rel="noopener noreferrer">{domain}</a>
        {a && <a href={a.url} target="_blank" rel="noopener noreferrer">Affinity</a>}
        {h && <a href={h.url} target="_blank" rel="noopener noreferrer">Harmonic</a>}
        {h?.linkedin && <a href={h.linkedin} target="_blank" rel="noopener noreferrer">LinkedIn</a>}
        <a href={`https://mail.google.com/mail/u/0/#search/${encodeURIComponent(domain)}`} target="_blank" rel="noopener noreferrer">Gmail</a>
      </div>
    </>
  );
}

/** Last Affinity note as one line of what happened, with its date and a link. */
async function NoteLine({ note }: { note: NonNullable<AffinityCompany['lastNote']> }) {
  const g = await noteGist(note.id, note.full);
  return g.line
    ? <><span className="dim">{mdy(note.at)}</span> {g.line}</>
    : <><span className="dim">{mdy(note.at)}.</span> <span className="warn-txt">Could not summarize the note ({g.error}).</span></>;
}

/** "Seed Funding Led by Inovia Capital, With US Venture Partners Participating" -> Inovia Capital. */
function leadFromHeadline(title: string) {
  const m = title.match(/\b[Ll]ed [Bb]y ([A-Z][\w&.'’ -]+?)(?=,|\s+with\b|\s+and\b|\s+to\b|\s+as\b|\s+for\b|\s*$)/);
  return m?.[1]?.trim();
}
const sameFirm = (a: string, b: string) => {
  const k = (x: string) => x.toLowerCase().replace(/\b(capital|ventures?|partners|vc|fund|management|llc|lp|the)\b|[^a-z0-9]/g, '');
  return !!k(a) && (k(a).includes(k(b)) || k(b).includes(k(a)));
};

/**
 * Funding: last round (amount, stage, date), its lead, then everyone else. Harmonic's API
 * lists investors without saying who led (round data needs their Deal Data plan), so the
 * lead comes from the raise's press headline when there is one.
 */
async function Funding(props: Ctx) {
  const h = props.h!;
  const feed = await newsFor(props);
  const near = (d: string) => !h.lastRoundAt || Math.abs(Date.parse(d) - Date.parse(h.lastRoundAt)) < 120 * 864e5;
  const lead = (feed?.raises ?? []).filter((x) => near(x.date)).map((x) => leadFromHeadline(x.title)).find(Boolean);
  const leadName = lead ? h.investors.find((i) => sameFirm(i, lead)) ?? lead : undefined;
  const others = h.investors.filter((i) => !leadName || !sameFirm(i, leadName));
  return (
    <details className="psec" data-mem="funding" open>
      <summary>Funding<span className="count">{h.raised ? `${money(h.raised)} raised` : 'amount not public'}</span></summary>
      <div className="psec-body">
        {h.lastRoundAt || h.lastRoundAmount ? (
          <div className="pround">
            <div className="pround-top">
              <b>{h.lastRoundAmount ? money(h.lastRoundAmount) : 'Amount not public'}</b>
              <span>{stageLabel(h.stage) || 'Last round'}</span>
              {h.lastRoundAt && <span className="dim">{mdy(h.lastRoundAt.slice(0, 10))}</span>}
            </div>
            <dl className="pkv">
              <dt>Lead</dt>
              <dd>{leadName ? <><b>{leadName}</b> <span className="dim">(from the press)</span></> : <span className="dim">not public</span>}</dd>
              {others.length > 0 && <><dt>{leadName ? 'Others' : 'Investors'}</dt><dd>{others.join(', ')}</dd></>}
            </dl>
          </div>
        ) : h.investors.length > 0 ? (
          <dl className="pkv"><dt>Investors</dt><dd>{h.investors.join(', ')}</dd></dl>
        ) : (
          <p className="dim">No public funding.</p>
        )}
        {!!h.raised && !!h.lastRoundAmount && h.raised > h.lastRoundAmount * 1.05 &&
          <p className="dim">{money(h.raised)} raised in total across rounds.</p>}
      </div>
    </details>
  );
}

/**
 * Header line, on every tab: TPStatus and TPOwner whoever set them, then the last
 * teammate who emailed or met the company. Highlighted when that is not Calvin, so a
 * colleague's prior outreach is visible before he starts his own.
 */
function AffinityLine({ a, domain }: { a: AffinityCompany | null; domain: string }) {
  if (!a) return <div className="paff dim">Not in Affinity</div>;
  const others = a.tpOwners.filter((o) => !/^calvin\b/i.test(o));
  return (
    <div className="paff">
      <span><span className="k">TPStatus</span> {a.tpStatus || '–'}</span>
      <span className={others.length ? 'warn-txt' : undefined}><span className="k">TPOwner</span> {a.tpOwners.join(', ') || '–'}</span>
      <Suspense fallback={null}><LastTeamTouch a={a} domain={domain} /></Suspense>
    </div>
  );
}

async function LastTeamTouch({ a, domain }: { a: AffinityCompany; domain: string }) {
  const hist = await teamHistory({ a, domain } as Ctx);
  if (!hist) return null;
  const email = hist.emails[0];
  const meeting = hist.meetings.find((m) => m.at <= new Date().toISOString() && m.telescope.length);
  type Touch = { at: string; who: string; how: string };
  const touches: Touch[] = [];
  if (email) {
    const ours = email.from.internal ? [email.from] : email.to.filter((p) => p.internal);
    if (ours.length) touches.push({ at: email.at, who: ours.map((p) => p.name).join(', '), how: email.from.internal ? 'emailed' : 'got an email' });
  }
  if (meeting) touches.push({ at: meeting.at, who: meeting.telescope.map((p) => p.name).join(', '), how: 'met them' });
  const last = touches.sort((x, y) => y.at.localeCompare(x.at))[0];
  if (!last) return <span className="dim">No team emails or meetings logged</span>;
  const colleague = !/^calvin\b/i.test(last.who) || last.who.includes(',');
  return (
    <span className={colleague ? 'warn-txt' : undefined}>
      <span className="k">Last contact</span> {last.who} {last.how} {mdy(last.at)}
    </span>
  );
}

/** Everything Affinity logged between the company and Telescope. null = Affinity down. */
async function teamHistory({ a, domain }: Ctx): Promise<TeamHistory | null> {
  if (!a) return { emails: [], meetings: [] };
  try { return await affinityHistory(domain, a.orgIds); } catch { return null; }
}


async function Outreach(props: Ctx & { confirm: boolean }) {
  const { a, affinityDown } = props;
  const hist = affinityDown ? null : await teamHistory(props);
  const out = hist?.emails.filter((e) => !e.inbound) ?? [];
  const inb = hist?.emails.filter((e) => e.inbound) ?? [];
  // Outbound grouped by the Telescope person who sent it.
  const bySender = new Map<string, { name: string; n: number; first: string; last: string; subject: string }>();
  for (const e of [...out].reverse()) {
    const g = bySender.get(e.from.name);
    if (g) { g.n++; g.last = e.at; g.subject = e.subject; }
    else bySender.set(e.from.name, { name: e.from.name, n: 1, first: e.at, last: e.at, subject: e.subject });
  }
  const senders = [...bySender.values()].sort((x, y) => y.last.localeCompare(x.last));

  return (
    <>
      <section className="psec-flat">
        <h3>Your emails</h3>
        <YourCadence {...props} />
      </section>

      <section className="psec-flat">
        <h3>Telescope outreach<span className="count">{hist ? `${out.length} sent · ${inb.length} replies` : ''}</span></h3>
        {!hist ? (
          <p className="pflash err">Affinity is not answering, so team email history is unavailable. Reload to retry.</p>
        ) : !a ? (
          <p className="dim">Not in Affinity, so there is no team email history.</p>
        ) : senders.length === 0 && inb.length === 0 ? (
          <p className="dim">Nobody at Telescope has emailed them, as far as Affinity knows (last {3} years).</p>
        ) : (
          <div className="panel rows">
            {senders.map((g) => (
              <div key={g.name} className="row prow">
                <div className="slot"><b>{g.n}</b><u>sent</u></div>
                <div className="body">
                  <div className="head"><b>{g.name}</b><em>{g.n > 1 ? `${md(g.first)} to ${md(g.last)}` : md(g.last)}</em></div>
                  <div className="why">Last: {g.subject}</div>
                </div>
              </div>
            ))}
            {inb.length > 0 && (
              <div className="row prow st-sent">
                <div className="slot"><b>{inb.length}</b><u>in</u></div>
                <div className="body">
                  <div className="head"><b>Replies and inbound</b><em>last {md(inb[0].at)}</em></div>
                  <div className="why">
                    From {[...new Set(inb.map((e) => e.from.name))].slice(0, 3).join(', ')}
                    {' '}to {[...new Set(inb.flatMap((e) => e.to.filter((p) => p.internal).map((p) => firstName(p.name))))].slice(0, 4).join(', ') || 'Telescope'}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {hist && hist.emails.length > 0 && (
        <section className="psec-flat">
          <h3>Recent emails</h3>
          <ul className="pmail">
            {hist.emails.slice(0, 12).map((e) => (
              <li key={e.id} className={e.inbound ? 'in' : 'out'}>
                <span className="mono d">{md(e.at)}</span>
                <span className="dir" aria-label={e.inbound ? 'from the company' : 'from Telescope'}>{e.inbound ? '←' : '→'}</span>
                <span className="who">{firstName(e.from.name)}{e.inbound ? '' : ` to ${firstName(e.to.find((p) => !p.internal)?.name ?? 'them')}`}</span>
                <span className="sub">{e.subject}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function YourCadence({ c, a, domain, confirm }: Ctx & { confirm: boolean }) {
  if (!c?.sequence_id) {
    return c?.replied ? <MyEmails c={c} a={a} full /> : <p className="dim">You haven't emailed them.</p>;
  }
  const open = hasOpenSteps(c);
  const draft = c.steps.find((s) => s.status === 'drafted' && s.thread_id);
  return (
    <div>
      <MyEmails c={c} a={a} full />

      <div className="pacts">
        {draft && (
          <a className="pbtn" href={SUPERHUMAN + draft.thread_id} target="_blank" rel="noopener noreferrer">
            Open draft (email {draft.step_no})
          </a>
        )}
        {open && !confirm && (
          <Link className="pbtn ghost" href={`/panel?domain=${encodeURIComponent(domain)}&tab=outreach&confirm=cancel`}>
            Stop the follow-ups
          </Link>
        )}
        {open && confirm && (
          <form action={cancelSequence} className="pconfirm">
            <input type="hidden" name="domain" value={domain} />
            <input type="hidden" name="tab" value="outreach" />
            <span>Stop the remaining follow-up emails to {c.company}?</span>
            <button type="submit" className="pbtn stop">Yes, stop them</button>
            <Link className="pbtn ghost" href={`/panel?domain=${encodeURIComponent(domain)}&tab=outreach`}>No</Link>
          </form>
        )}
      </div>
    </div>
  );
}

/**
 * Calls tab. Today's brief comes free from the daily Call Prep task (the same
 * card the dashboard shows); Prep brief is a read-only host job. Team meetings
 * come from Affinity. Call notes reach Affinity through Granola on their own.
 */
async function Calls(props: Ctx) {
  const { a, domain, affinityDown } = props;
  const [{ data: feed }, hist] = await Promise.all([
    db().from('os_daily_feed').select('for_date, items').eq('kind', 'call_prep')
      .order('for_date', { ascending: false }).limit(1).maybeSingle(),
    affinityDown ? Promise.resolve(null) : teamHistory(props),
  ]);
  const nowIso = new Date().toISOString();
  const upcoming = (hist?.meetings ?? []).filter((m) => m.at >= nowIso).reverse();
  const past = (hist?.meetings ?? []).filter((m) => m.at < nowIso);
  const today = feed && String(feed.for_date).slice(0, 10) === todayPT()
    ? ((feed.items ?? []) as CallItem[]).find((x) => host(x.links?.website) === domain) : undefined;

  return (
    <>
      <section className="psec-flat">
        <h3>Next call</h3>
        <p className="dim">
          {a?.nextMeeting ? <>Next meeting on Affinity: <b>{mdy(a.nextMeeting)}</b></> : 'No upcoming meeting on Affinity.'}
          {a?.lastMeeting && <> Last met {mdy(a.lastMeeting)}.</>}
        </p>
        {today && (
          <>
            <p className="pnote">On today's call prep:</p>
            <div className="calls"><CallCard c={today} next /></div>
          </>
        )}
        <PrepBrief domain={domain} extensionId={PANEL_EXTENSION_ID} hasToday={!!today} />
      </section>

      <section className="psec-flat">
        <h3>Telescope meetings<span className="count">{hist ? `${past.length} past${upcoming.length ? ` · ${upcoming.length} booked` : ''}` : ''}</span></h3>
        {!hist ? (
          <p className="pflash err">Affinity is not answering, so the team's meeting history is unavailable. Reload to retry.</p>
        ) : !a ? (
          <p className="dim">Not in Affinity, so there is no meeting history.</p>
        ) : hist.meetings.length === 0 ? (
          <p className="dim">No meetings with them on Affinity (last 3 years).</p>
        ) : (
          <div className="panel rows">
            {[...upcoming, ...past.slice(0, 10)].map((m) => (
              <div key={m.id} className={`row prow${m.at >= nowIso ? ' st-planned' : ' st-sent'}`}>
                <div className="slot"><b>{md(m.at)}</b><u>{m.at >= nowIso ? 'booked' : new Date(m.at).getFullYear()}</u></div>
                <div className="body">
                  <div className="head"><b>{m.title}</b>{m.notes > 0 && <em>{m.notes} note{m.notes > 1 ? 's' : ''}</em>}</div>
                  <div className="why">
                    {m.telescope.map((p) => firstName(p.name)).join(', ') || 'Telescope'}
                    {m.company.length > 0 && <> with {m.company.map((p) => p.name).join(', ')}</>}
                  </div>
                </div>
              </div>
            ))}
            {past.length > 10 && <p className="note">{past.length - 10} older meetings on Affinity.</p>}
          </div>
        )}
      </section>

    </>
  );
}

/** Google News for this company. Null when Google did not answer (not cached; next load retries). */
async function newsFor({ c, h, domain }: Ctx): Promise<NewsFeed | null> {
  const name = h?.name ?? c?.company ?? domain.split('.')[0];
  try {
    return await companyNews(name, domain, (h?.founders ?? []).map((f) => f.name), marketTerms(h?.markets ?? []));
  } catch {
    return null;
  }
}

const HIGHLIGHT = new Set(['funding', 'm&a', 'hire', 'partnership', 'customer']);

/** Overview: up to two big recent items (last 90 days) so a raise or a hire shows at a glance. */
async function NewsHighlights(props: Ctx) {
  const feed = await newsFor(props);
  const cut = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
  const hits = (feed?.items ?? []).filter((x) => HIGHLIGHT.has(x.kind) && x.date >= cut).slice(0, 2);
  if (!hits.length) return null;
  return (
    <div className="phl">
      {hits.map((x) => (
        <div key={x.url} className="pnews-meta">
          <span className={`pnews-kind k-${x.kind.replace(/\W/g, '')}`}>{NEWS_LABEL[x.kind]}</span>
          <span>{md(x.date)}</span>
          <a href={x.url} target="_blank" rel="noopener noreferrer">{x.title}</a>
        </div>
      ))}
    </div>
  );
}

/** News tab: the free Google News feed (a day's cache), then Dig deeper (host job). */
async function News(props: Ctx) {
  const { domain } = props;
  const feed = await newsFor(props);
  return (
    <>
      <section className="psec-flat">
        <h3>In the news<span className="count">{feed ? `${feed.items.length} in the last year` : ''}</span></h3>
        {!feed ? (
          <p className="pflash err">Google News is not answering right now. Check again in a minute.</p>
        ) : feed.items.length === 0 ? (
          <p className="dim">Nothing in the news in the last year. Usual for an early company; Dig deeper checks LinkedIn and Affinity notes.</p>
        ) : (
          <ul className="pnews">
            {feed.items.map((x) => (
              <li key={x.url}>
                <div className="pnews-meta">
                  <span className={`pnews-kind k-${x.kind.replace(/\W/g, '')}`}>{NEWS_LABEL[x.kind]}</span>
                  <span>{[mdy(x.date), x.source].filter(Boolean).join(' · ')}</span>
                </div>
                <a href={x.url} target="_blank" rel="noopener noreferrer">{x.title}</a>
              </li>
            ))}
          </ul>
        )}
        <form action={refreshNews} className="pnews-foot">
          <span>Google News, free{feed ? ` · checked ${mdy(feed.checked)}` : ''}</span>
          <input type="hidden" name="domain" value={domain} />
          <button type="submit" className="pbtn ghost">Check again</button>
        </form>
      </section>

      <section className="psec-flat">
        <h3>Dig deeper</h3>
        <DigNews domain={domain} extensionId={PANEL_EXTENSION_ID} seenTitles={(feed?.items ?? []).map((x) => x.title)} />
      </section>
    </>
  );
}

async function Company({ domain, tab, note, confirm }: { domain: string; tab: Tab; note?: string; confirm: boolean }) {
  // A down service is not the same as "no record": say so, and hide Add.
  const settle = <T,>(p: Promise<T>) => p.then((v) => ({ v, down: false }), () => ({ v: null as T | null, down: true }));
  const [{ data }, hr, ar] = await Promise.all([
    db().from('v_panel_company').select('*').eq('domain', domain).maybeSingle(),
    settle(harmonicCompany(domain)),
    settle(affinityCompany(domain)),
  ]);
  const c = data as PanelCompany | null;
  const h = hr.v, a = ar.v;
  const down = [ar.down && 'Affinity', hr.down && 'Harmonic'].filter(Boolean) as string[];
  const name = c?.company ?? h?.name ?? a?.name ?? domain;
  const q = (t: Tab) => `/panel?domain=${encodeURIComponent(domain)}${t === 'overview' ? '' : `&tab=${t}`}`;
  const ctx: Ctx = { c, h, a, domain, tab, affinityDown: ar.down };

  return (
    <div className="pwrap">
      <Bar domain={domain} home={false} />
      <div className="pco">
        <div className="ptile" aria-hidden>
          {h?.logo ? <img src={h.logo} alt="" /> : name.slice(0, 1).toUpperCase()}
        </div>
        <div>
          <div className="nm">{name}</div>
          <div className="dm">
            <a href={`https://${domain}`} target="_blank" rel="noopener noreferrer">{domain}</a>
            {a?.url && <a className="plink-aff" href={a.url} target="_blank" rel="noopener noreferrer" title="Open in Affinity">Affinity ↗</a>}
            {h?.url && <a className="plink-aff" href={h.url} target="_blank" rel="noopener noreferrer" title="Open in Harmonic">Harmonic ↗</a>}
            {h?.linkedin ? (
              <a className="plink-aff" href={h.linkedin} target="_blank" rel="noopener noreferrer" title="Open the company's LinkedIn page">LinkedIn ↗</a>
            ) : (
              <a className="plink-aff" href={`https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(name)}`} target="_blank" rel="noopener noreferrer" title="Harmonic has no LinkedIn page for this company. Search LinkedIn by name">LinkedIn search ↗</a>
            )}
          </div>
          {!ar.down && <AffinityLine a={a} domain={domain} />}
        </div>
        <div className="pstatus">
          {ar.down ? null : a?.inCG ? (
            <span className="pbtn in">In CG Companies</span>
          ) : (
            <form action={addToCG}>
              <input type="hidden" name="domain" value={domain} />
              <input type="hidden" name="tab" value={tab} />
              <input type="hidden" name="name" value={name} />
              <button type="submit" className="pbtn">Add to CG Companies</button>
            </form>
          )}
          {c?.sequence_status === 'active' && <span className="pill r1">emailing now</span>}
          {c?.replied && <span className="pill ok">replied</span>}
          {!c && <span className="pill">not in tracker</span>}
        </div>
      </div>

      {down.length > 0 && (
        <p className="pflash err">
          {down.join(' and ')} not answering right now.
          {ar.down && ' CG status, owner and the 90-day check are unknown, so Add is hidden.'} Reload to retry.
        </p>
      )}
      {note && <p className={`pflash${/^Test mode/.test(note) ? ' test' : ''}`}>{note}</p>}

      <nav className="ptabs">
        {TABS.map((t) => (
          <Link key={t} href={q(t)} aria-current={tab === t ? 'page' : undefined}>{t}</Link>
        ))}
      </nav>

      {tab === 'overview' && <><Overview {...ctx} /><SectionMemory /></>}
      {tab === 'outreach' && <Outreach {...ctx} confirm={confirm} />}
      {tab === 'calls' && <Calls {...ctx} />}
      {tab === 'news' && <News {...ctx} />}
    </div>
  );
}

// ---------------------------------------------------------------- lookup

/** Free-text search across the tracker, Affinity and Harmonic. */
async function Search({ q, note }: { q: string; note?: string }) {
  const { hits, down } = q ? await searchCompanies(q) : { hits: [], down: [] as string[] };
  return (
    <div className="pwrap">
      <Bar home={false} q={q} />
      {note && <p className="pflash test">{note}</p>}
      {down.length > 0 && <p className="pflash err">{down.join(' and ')} not answering, so results may be incomplete.</p>}
      {q && hits.length === 0 && <div className="panel"><div className="empty">No company found for “{q}”. Try the website domain.</div></div>}
      {hits.length > 0 && (
        <ul className="phits">
          {hits.map((x) => (
            <li key={x.domain}>
              <Link href={`/panel?domain=${encodeURIComponent(x.domain)}`}>
                <span className="nm">{x.name}</span>
                <span className="dm mono">{x.domain}</span>
                {x.detail && <span className="dt">{x.detail}</span>}
                <span className="src">{x.sources.join(' · ')}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A domain-shaped query goes straight to the company; anything else is a search. */
const looksLikeDomain = (q: string) => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(q.trim()) && !/\s/.test(q.trim());

export default async function Panel({
  searchParams,
}: {
  searchParams: Promise<{ domain?: string; tab?: string; note?: string; confirm?: string; q?: string; ref?: string }>;
}) {
  const sp = await searchParams;
  const q = String(sp.q ?? '').trim();
  if (q && looksLikeDomain(q)) redirect(`/panel?domain=${encodeURIComponent(normDomain(q))}`);
  if (q) return <Search q={q} />;
  if (sp.ref) {
    let r: { domain?: string; label: string } | null = null;
    try { r = await resolveRef(sp.ref); } catch { /* Harmonic or Affinity down: fall through to search */ }
    if (r?.domain) redirect(`/panel?domain=${encodeURIComponent(r.domain)}`);
    return <Search q="" note={r ? `Could not find a company for ${r.label}. Search by name instead.` : 'Could not look this page up right now (Harmonic or Affinity not answering). Search by name instead.'} />;
  }
  const domain = normDomain(sp.domain);
  const tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? (sp.tab as Tab) : 'overview';
  return domain
    ? <Company domain={domain} tab={tab} note={sp.note} confirm={sp.confirm === 'cancel'} />
    : <Home />;
}
