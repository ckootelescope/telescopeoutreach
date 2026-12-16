'use client';

import { useEffect, useState } from 'react';

/**
 * Talk to the native host through the extension shell. The web tier never runs
 * Claude: it posts to panel.js (the iframe's parent), which hands the job to
 * background.js and the host on Calvin's machine. Job state comes back keyed by
 * kind and domain, so a company can have a prep brief, a call log and an
 * outreach run without them overwriting each other.
 */
export type HostKind = 'start_outreach' | 'call_prep' | 'log_call';

export type HostJob<S = any> = {
  state?: 'queued' | 'running' | 'done' | 'failed'; step?: string | null; error?: string | null;
  summary?: S | null; usage?: { cost_usd?: number; minutes?: number } | null; writes_on?: boolean;
};

export function useHostJob<S = any>(kind: HostKind, domain: string, extensionId: string) {
  const origin = `chrome-extension://${extensionId}`;
  const [inPanel, setInPanel] = useState<boolean | null>(null);
  const [job, setJob] = useState<HostJob<S> | null>(null);

  useEffect(() => {
    const framed = window.parent !== window;
    setInPanel(framed);
    if (!framed) return;
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== origin) return;
      const m = e.data || {};
      if (m.source !== 'telescope-os-ext' || m.type !== 'job' || m.domain !== domain) return;
      if ((m.kind || 'start_outreach') === kind) setJob(m.job);
    };
    window.addEventListener('message', onMsg);
    window.parent.postMessage({ source: 'telescope-os', type: 'job_status', kind, domain }, origin);
    return () => window.removeEventListener('message', onMsg);
  }, [kind, domain, origin]);

  const post = (type: 'run_job' | 'cancel_run') =>
    window.parent.postMessage({ source: 'telescope-os', type, kind, domain }, origin);

  return {
    inPanel, job,
    busy: job?.state === 'queued' || job?.state === 'running',
    run: () => { setJob({ state: 'queued', step: 'Queued' }); post('run_job'); },
    stop: () => post('cancel_run'),
  };
}

export function JobProgress({ step, onStop, note }: { step?: string | null; onStop: () => void; note: string }) {
  return (
    <>
      <div className="prun">
        <span className="pspin" aria-hidden />
        <span className="mono">{step || 'Working'}</span>
        <button type="button" className="pbtn ghost" onClick={onStop}>Stop</button>
      </div>
      <p className="pnote">{note}</p>
    </>
  );
}

export function JobCost({ job }: { job: HostJob | null }) {
  if (job?.usage?.minutes == null || job.state === 'running' || job.state === 'queued') return null;
  return <p className="pnote">{job.usage.minutes} min{job.usage.cost_usd != null ? ` · $${job.usage.cost_usd.toFixed(2)}` : ''}</p>;
}
