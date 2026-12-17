'use client';

import { useState } from 'react';
import { useHostJob, JobProgress, JobCost } from './host-job';

/**
 * Start outreach. The web tier never runs Claude or touches the mailbox: this
 * posts to the extension shell (panel.js), which hands the job to the native
 * host on Calvin's machine (extension/host/os_host.py). Progress comes back the
 * same way. Outside the extension (a normal tab) the button explains that.
 */
type Summary = {
  status?: 'drafted' | 'stopped'; kind?: 'round1' | 'reengagement'; reason?: string; options?: string[]; company?: string; founder?: string;
  email?: string; subject?: string; block2?: string; how_i_got_there?: string[]; flags?: string[];
  sheet?: { status?: 'added' | 'already_listed' | 'failed'; row?: number; reason?: string };
};
const PHYSICAL_ECONOMY = 'https://docs.google.com/spreadsheets/d/1-cjKaFsrXyUjUmZbKcEKr4g9u8ATjVeY0kb8v23CvQk/edit#gid=752057437';
function sheetLine(sh: Summary['sheet']) {
  if (!sh?.status) return { text: 'Physical Economy sheet: no result reported. Check the tab.', warn: true };
  if (sh.status === 'added') return { text: `Added to the Physical Economy sheet${sh.row ? `, row ${sh.row}` : ''}.`, warn: false };
  if (sh.status === 'already_listed') return { text: `Already on the Physical Economy sheet${sh.row ? ` (row ${sh.row})` : ''}, not added again.`, warn: false };
  return { text: `Physical Economy sheet not updated: ${sh.reason || 'the write failed'}.`, warn: true };
}
export function StartOutreach({ domain, extensionId, warn }: { domain: string; extensionId: string; warn?: string }) {
  const { inPanel, job, busy, run, stop } = useHostJob<Summary>('start_outreach', domain, extensionId);
  const [confirm, setConfirm] = useState(false);
  const [answer, setAnswer] = useState('');
  const s = job?.summary;
  const reply = (text: string) => { setAnswer(''); run(text); };

  if (inPanel === false) {
    return <p className="pnote">Start outreach runs from the Chrome side panel, where it can reach Claude on your machine.</p>;
  }

  return (
    <div className="pstart">
      {!busy && !confirm && (
        <button type="button" className="pbtn" onClick={() => setConfirm(true)}>
          {job?.state === 'done' || job?.state === 'failed' ? 'Run outreach again' : 'Start outreach'}
        </button>
      )}
      {!busy && confirm && (
        <div className="pconfirm go">
          <span>
            Research {domain} and create the Email 1 draft in Superhuman? Nothing sends.
            {warn && <><br /><b className="warn-txt">{warn}</b></>}
          </span>
          <button type="button" className="pbtn" onClick={() => { setConfirm(false); run(); }}>Run it</button>
          <button type="button" className="pbtn ghost" onClick={() => setConfirm(false)}>No</button>
        </div>
      )}

      {busy && <JobProgress step={job?.step} onStop={stop} note="Usually 5 to 15 minutes. You can switch tabs or close the panel; it keeps running." />}

      {job?.state === 'failed' && <p className="pflash err">{job.error || 'The run failed.'}</p>}

      {busy && job?.guidance && <p className="pnote">Running with your answer: {job.guidance}</p>}

      {job?.state === 'done' && s?.status === 'stopped' && (
        <div className="presult">
          <p className="pflash test">Stopped before drafting: {s.reason}</p>
          {job.guidance && <p className="pnote">Your last answer: {job.guidance}</p>}
          {s.options && s.options.length > 0 && (
            <div className="poptions">
              {s.options.map((o) => (
                <button key={o} type="button" className="pbtn ghost" onClick={() => reply(`Go with: ${o}`)}>{o}</button>
              ))}
            </div>
          )}
          <form className="panswer" onSubmit={(e) => { e.preventDefault(); if (answer.trim()) reply(answer.trim()); }}>
            <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={2} maxLength={600}
              placeholder={s.options?.length ? 'Or tell Claude what to do' : 'Tell Claude how to handle this, e.g. "Chris said go ahead"'} />
            <button type="submit" className="pbtn" disabled={!answer.trim()}>Run again with this</button>
          </form>
        </div>
      )}

      {job?.state === 'done' && s?.status === 'drafted' && (
        <div className="presult">
          <p className="pflash">
            {s.kind === 'reengagement' ? 'Re-engagement draft' : 'Draft'} created for {s.founder || 'the founder'}{s.email ? ` (${s.email})` : ''}. Review it in Superhuman and send when ready.
            {job.writes_on === false && ' Test mode: other writes were skipped and logged.'}
          </p>
          {(() => {
            const line = sheetLine(s.sheet);
            return (
              <p className={line.warn ? 'pnote warn-txt' : 'pnote'}>
                {line.text} <a href={PHYSICAL_ECONOMY} target="_blank" rel="noopener noreferrer">Open the tab</a>
              </p>
            );
          })()}
          {s.subject && <div className="mono dim">{s.subject}</div>}
          {s.block2 && <blockquote className="esc-draft">{s.block2}</blockquote>}
          {s.how_i_got_there && s.how_i_got_there.length > 0 && (
            <details className="psec" open>
              <summary>How I got there</summary>
              <div className="psec-body"><ul className="pul">{s.how_i_got_there.map((l, i) => <li key={i}>{l}</li>)}</ul></div>
            </details>
          )}
          {s.flags && s.flags.length > 0 && (
            <ul className="pul warn-txt">{s.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>
          )}
          <a className="pbtn" href="https://mail.superhuman.com" target="_blank" rel="noopener noreferrer">Open Superhuman</a>
        </div>
      )}
      {job?.state === 'done' && !s && <p className="pflash test">The run finished but did not return a summary. Check Superhuman drafts.</p>}
      <JobCost job={job} />
    </div>
  );
}
