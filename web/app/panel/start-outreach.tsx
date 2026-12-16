'use client';

import { useEffect, useState } from 'react';

/**
 * Start outreach. The web tier never runs Claude or touches the mailbox: this
 * posts to the extension shell (panel.js), which hands the job to the native
 * host on Calvin's machine (extension/host/os_host.py). Progress comes back the
 * same way. Outside the extension (a normal tab) the button explains that.
 */
type Summary = {
  status?: 'drafted' | 'stopped'; reason?: string; company?: string; founder?: string;
  email?: string; subject?: string; block2?: string; how_i_got_there?: string[]; flags?: string[];
};
type Job = {
  state?: 'queued' | 'running' | 'done' | 'failed'; step?: string | null; error?: string | null;
  summary?: Summary | null; usage?: { cost_usd?: number; minutes?: number } | null; writes_on?: boolean;
};

export function StartOutreach({ domain, extensionId, warn }: { domain: string; extensionId: string; warn?: string }) {
  const parentOrigin = `chrome-extension://${extensionId}`;
  const [inPanel, setInPanel] = useState<boolean | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    const framed = window.parent !== window;
    setInPanel(framed);
    if (!framed) return;
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== parentOrigin) return;
      const m = e.data || {};
      if (m.source === 'telescope-os-ext' && m.type === 'job' && m.domain === domain) setJob(m.job);
    };
    window.addEventListener('message', onMsg);
    window.parent.postMessage({ source: 'telescope-os', type: 'job_status', domain }, parentOrigin);
    return () => window.removeEventListener('message', onMsg);
  }, [domain, parentOrigin]);

  const post = (type: string) => window.parent.postMessage({ source: 'telescope-os', type, domain }, parentOrigin);
  const busy = job?.state === 'queued' || job?.state === 'running';
  const s = job?.summary;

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
          <button type="button" className="pbtn" onClick={() => { setConfirm(false); setJob({ state: 'queued', step: 'Queued' }); post('start_outreach'); }}>Run it</button>
          <button type="button" className="pbtn ghost" onClick={() => setConfirm(false)}>No</button>
        </div>
      )}

      {busy && (
        <div className="prun">
          <span className="pspin" aria-hidden />
          <span className="mono">{job?.step || 'Working'}</span>
          <button type="button" className="pbtn ghost" onClick={() => post('cancel_run')}>Stop</button>
        </div>
      )}
      {busy && <p className="pnote">Usually 5 to 15 minutes. You can switch tabs or close the panel; it keeps running.</p>}

      {job?.state === 'failed' && <p className="pflash err">{job.error || 'The run failed.'}</p>}

      {job?.state === 'done' && s?.status === 'stopped' && (
        <p className="pflash test">Stopped before drafting: {s.reason}</p>
      )}

      {job?.state === 'done' && s?.status === 'drafted' && (
        <div className="presult">
          <p className="pflash">
            Draft created for {s.founder || 'the founder'}{s.email ? ` (${s.email})` : ''}. Review it in Superhuman and send when ready.
            {job.writes_on === false && ' Test mode: other writes were skipped and logged.'}
          </p>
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
      {job?.usage?.minutes != null && !busy && (
        <p className="pnote">{job.usage.minutes} min{job.usage.cost_usd != null ? ` · $${job.usage.cost_usd.toFixed(2)}` : ''}</p>
      )}
    </div>
  );
}
