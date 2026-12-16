import './panel.css';
import Link from 'next/link';
import { db } from '@/lib/supabase';
import {
  loadDashboard, longDate, callState, breakInOpen, htcOpen, host,
  CallPrepSection, BreakInSection, EscalateSection, LinkRow,
} from '../dashboard/sections';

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
 * Read-only for now (phase 1). Reads go through v_panel_company (db/panel.sql).
 * Harmonic and Affinity arrive once their API keys are set in Vercel.
 */

type Step = {
  step_no: number; due_date: string; status: string;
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
};

const TABS = ['overview', 'outreach', 'calls'] as const;
type Tab = (typeof TABS)[number];

/** "https://www.Acme.com/pricing" -> "acme.com" */
const normDomain = (raw?: string) =>
  host(String(raw ?? '').trim().toLowerCase()).split('/')[0].split('?')[0];

/** M/D in Pacific, for a date column ('2026-12-09') or a timestamp. */
function md(v: string | null | undefined) {
  if (!v) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + 'T12:00:00Z') : new Date(v);
  return d.toLocaleDateString('en-US', {
    month: 'numeric', day: 'numeric',
    timeZone: /^\d{4}-\d{2}-\d{2}$/.test(v) ? 'UTC' : 'America/Los_Angeles',
  });
}

function stepLabel(s: Step) {
  switch (s.status) {
    case 'sent': return `E${s.step_no} sent ${md(s.sent_at ?? s.due_date)}`;
    case 'drafted': return `E${s.step_no} drafted`;
    case 'planned': return `E${s.step_no} due ${md(s.due_date)}`;
    default: return `E${s.step_no} ${s.status}`;
  }
}

/** The mono "why" line: "E1 sent 12/09, E2 drafted, E3 due 12/16, no reply". */
function whyLine(c: PanelCompany) {
  const live = c.steps.filter((s) => s.status !== 'cancelled' && s.status !== 'skipped');
  const parts = live.map(stepLabel);
  parts.push(c.replied ? 'replied' : 'no reply');
  return parts.join(', ');
}

function seqHeadline(c: PanelCompany) {
  if (!c.sequence_id) return 'No outreach on record';
  const s = c.sequence_status;
  const round = c.kind === 'restart' ? `Round ${c.round} (restart)` : `Round ${c.round}`;
  if (s === 'active') return `${round} live`;
  if (s === 'replied') return `${round}: founder replied`;
  if (s === 'completed') return `${round} finished, no reply`;
  if (s === 'bounced') return `${round} bounced`;
  if (s === 'cancelled') return `${round} cancelled`;
  return `${round}: ${s}`;
}

const gmailThread = (id: string) => `https://mail.google.com/mail/u/0/#all/${id}`;

// ---------------------------------------------------------------- icons

const Ic = {
  home: <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2.5 7.5 8 3l5.5 4.5V13a.5.5 0 0 1-.5.5H9.5V10h-3v3.5H3a.5.5 0 0 1-.5-.5z"/></svg>,
  open: <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M9 2.5h4.5V7M13.5 2.5 7 9M11.5 9.5v3.5a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V5a.5.5 0 0 1 .5-.5h3.5"/></svg>,
};

function Bar({ domain, home }: { domain?: string; home: boolean }) {
  return (
    <header className="pbar">
      <Link className="brand" href="/panel">Telescope OS</Link>
      <form action="/panel" method="get" role="search">
        <input type="search" name="domain" placeholder="company.com" defaultValue={domain ?? ''}
          aria-label="Look up a company by domain" />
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

function Overview({ c, domain }: { c: PanelCompany | null; domain: string }) {
  return (
    <>
      <p className="pnote">Firmographics, Affinity status and funding appear here once Harmonic and Affinity are connected.</p>

      <details className="psec" open>
        <summary>Outreach<span className="count">{c ? seqHeadline(c) : 'none'}</span></summary>
        <div className="psec-body">
          {c?.sequence_id ? (
            <>
              <p className="mono dim">{whyLine(c)}</p>
              <dl className="pkv">
                <dt>Subject</dt><dd>{c.subject}</dd>
                <dt>Started</dt><dd>{md(c.started_on)}{c.ended_on ? `, ended ${md(c.ended_on)}` : ''}</dd>
                {c.sequences > 1 && <><dt>Cadences</dt><dd>{c.sequences} on record</dd></>}
              </dl>
            </>
          ) : (
            <p className="dim">Never contacted from the tracker. {c ? '' : `${domain} is not in the tracker.`}</p>
          )}
        </div>
      </details>

      <details className="psec" open>
        <summary>Founders<span className="count">{c?.founder ? 1 : 0}</span></summary>
        <div className="psec-body">
          {c?.founder_email ? (
            <div className="pfounder">
              <div>
                <b>{c.founder || c.founder_email}</b>
                <div className="mono dim">{c.founder_email}</div>
              </div>
              <div className="flinks">
                {c.founder_linkedin && <a href={c.founder_linkedin} target="_blank" rel="noopener noreferrer">LinkedIn</a>}
                <a href={`mailto:${c.founder_email}`}>Email</a>
              </div>
            </div>
          ) : <p className="dim">No founder on record.</p>}
        </div>
      </details>

      <details className="psec" open>
        <summary>Telescope history</summary>
        <div className="psec-body">
          <dl className="pkv">
            <dt>Prior check</dt>
            <dd>
              {c?.prior_verdict
                ? <><span className={`pill ${c.prior_verdict === 'clear' ? 'ok' : 'stop'}`}>{c.prior_verdict}</span>{' '}
                    <span className="dim">{c.prior_source} {md(c.prior_checked_on)}</span>
                    {c.prior_detail && <div className="dim">{c.prior_detail}</div>}</>
                : <span className="dim">Not checked</span>}
            </dd>
            <dt>Last out</dt><dd>{c?.last_out ? md(c.last_out) : <span className="dim">none</span>}</dd>
            <dt>Last in</dt>
            <dd>{c?.last_in ? <b className="ok-txt">{md(c.last_in)}</b> : <span className="dim">never replied</span>}</dd>
          </dl>
          <LinkRow domain={domain} />
        </div>
      </details>
    </>
  );
}

function Outreach({ c }: { c: PanelCompany | null }) {
  if (!c?.sequence_id) {
    return <div className="panel"><div className="empty">No outreach on record for this company.</div></div>;
  }
  return (
    <section>
      <h2>{seqHeadline(c)}<span className="count">{c.replied ? 'replied' : 'no reply'}</span></h2>
      <div className="panel rows">
        {c.steps.map((s) => (
          <div key={s.step_no} className={`row prow st-${s.status}`}>
            <div className="slot"><b>E{s.step_no}</b><u>{md(s.due_date)}</u></div>
            <div className="body">
              <div className="head"><b>{s.status}</b>
                <em>{s.status === 'sent' ? `on ${md(s.sent_at)}` : s.status === 'planned' ? `due ${md(s.due_date)}` : ''}</em>
              </div>
              <div className="why">{stepLabel(s)}</div>
            </div>
            <div className="flinks">
              {s.thread_id && <a href={gmailThread(s.thread_id)} target="_blank" rel="noopener noreferrer">Thread</a>}
            </div>
          </div>
        ))}
      </div>
      <p className="note">{whyLine(c)}</p>
    </section>
  );
}

function Calls() {
  return <div className="panel"><div className="empty">Call prep and call logging arrive in phase 4.</div></div>;
}

async function Company({ domain, tab }: { domain: string; tab: Tab }) {
  const { data } = await db().from('v_panel_company').select('*').eq('domain', domain).maybeSingle();
  const c = data as PanelCompany | null;
  const name = c?.company ?? domain;
  const q = (t: Tab) => `/panel?domain=${encodeURIComponent(domain)}${t === 'overview' ? '' : `&tab=${t}`}`;

  return (
    <div className="pwrap">
      <Bar domain={domain} home={false} />
      <div className="pco">
        <div className="ptile" aria-hidden>{name.slice(0, 1).toUpperCase()}</div>
        <div>
          <div className="nm">{name}</div>
          <div className="dm"><a href={`https://${domain}`} target="_blank" rel="noopener noreferrer">{domain}</a></div>
        </div>
        <div className="pstatus">
          {c?.sequence_status === 'active' && <span className="pill r1">cadence live</span>}
          {c?.replied && <span className="pill ok">replied</span>}
          {c && !c.sequence_id && <span className="pill">in tracker, no cadence</span>}
          {!c && <span className="pill">not in tracker</span>}
        </div>
      </div>

      <nav className="ptabs">
        {TABS.map((t) => (
          <Link key={t} href={q(t)} aria-current={tab === t ? 'page' : undefined}>{t}</Link>
        ))}
      </nav>

      {tab === 'overview' && <Overview c={c} domain={domain} />}
      {tab === 'outreach' && <Outreach c={c} />}
      {tab === 'calls' && <Calls />}
    </div>
  );
}

export default async function Panel({
  searchParams,
}: {
  searchParams: Promise<{ domain?: string; tab?: string }>;
}) {
  const sp = await searchParams;
  const domain = normDomain(sp.domain);
  const tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? (sp.tab as Tab) : 'overview';
  return domain ? <Company domain={domain} tab={tab} /> : <Home />;
}
