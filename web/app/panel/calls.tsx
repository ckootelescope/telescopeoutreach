'use client';

import { useEffect, useState, useTransition } from 'react';
import { CallCard, type CallItem } from '../dashboard/call-card';
import { saveCallLog, type CallLogInput } from './actions';
import { useHostJob, JobProgress, JobCost } from './host-job';

/**
 * Calls tab actions. Both host jobs are read-only (os_host.py kills a run that
 * tries to create, update or write anything). The only write is saveCallLog,
 * which Calvin triggers after reading the note, behind the log_call switch.
 */

const OUTSIDE = <p className="pnote">This runs from the Chrome side panel, where it can reach Claude on your machine.</p>;

type Brief = CallItem & { questions?: { topic: string; items: string[] }[] };

export function PrepBrief({ domain, extensionId, hasToday }: { domain: string; extensionId: string; hasToday: boolean }) {
  const { inPanel, job, busy, run, stop } = useHostJob<{ status?: string; brief?: Brief }>('call_prep', domain, extensionId);
  const b = job?.state === 'done' ? job.summary?.brief : null;
  if (inPanel === false) return OUTSIDE;
  return (
    <div className="pstart">
      {!busy && (
        <button type="button" className={`pbtn${hasToday && !b ? ' ghost' : ''}`} onClick={run}>
          {b ? 'Refresh brief' : hasToday ? 'Deeper brief' : 'Prep brief'}
        </button>
      )}
      {busy && <JobProgress step={job?.step} onStop={stop} note="Usually 3 to 8 minutes. Reads only: calendar, Affinity, Granola, Harmonic, the web." />}
      {job?.state === 'failed' && <p className="pflash err">{job.error || 'The run failed.'}</p>}
      {job?.state === 'done' && !b && <p className="pflash test">The run finished without a brief. Try again.</p>}
      {b && (
        <div className="calls pbrief">
          <CallCard c={b} next />
          {b.questions && b.questions.length > 0 && (
            <details className="psec" open>
              <summary>Questions for the call</summary>
              <div className="psec-body">
                {b.questions.map((q, i) => (
                  <div key={i} className="pq">
                    <b>{q.topic}</b>
                    <ul className="pul">{q.items.map((x, j) => <li key={j}>{x}</li>)}</ul>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
      <JobCost job={job} />
    </div>
  );
}

type Draft = {
  status?: 'drafted' | 'not_found'; reason?: string; meeting_title?: string; meeting_at?: string;
  granola_url?: string; attendees?: string[]; note?: string; next_steps?: string[];
  suggested_outcome?: CallLogInput['outcome']; outcome_why?: string; flags?: string[];
};

const OUTCOME_LABEL: Record<CallLogInput['outcome'], string> = {
  next_meeting: 'Next meeting', keep_tracking: 'Keep tracking', pass: 'Pass',
};

export function LogCall({ domain, extensionId }: { domain: string; extensionId: string }) {
  const { inPanel, job, busy, run, stop } = useHostJob<Draft>('log_call', domain, extensionId);
  const d = job?.state === 'done' ? job.summary : null;
  const [note, setNote] = useState('');
  const [outcome, setOutcome] = useState<CallLogInput['outcome'] | ''>('');
  const [result, setResult] = useState<{ ok: boolean; test?: boolean; message: string } | null>(null);
  const [saving, startSave] = useTransition();

  // A new draft replaces whatever was in the editor.
  useEffect(() => {
    if (d?.status === 'drafted') { setNote(d.note ?? ''); setOutcome(d.suggested_outcome ?? ''); setResult(null); }
  }, [d?.note, d?.status, d?.suggested_outcome]);

  if (inPanel === false) return OUTSIDE;
  const save = () => startSave(async () => {
    if (!outcome) { setResult({ ok: false, message: 'Pick an outcome first.' }); return; }
    setResult(await saveCallLog({
      domain, note, outcome, meeting_title: d?.meeting_title, meeting_at: d?.meeting_at,
      granola_url: d?.granola_url, next_steps: d?.next_steps,
    }));
  });

  return (
    <div className="pstart">
      {!busy && (
        <button type="button" className={`pbtn${d?.status === 'drafted' ? ' ghost' : ''}`} onClick={run}>
          {d?.status === 'drafted' ? 'Redraft from Granola' : 'Log a call'}
        </button>
      )}
      {busy && <JobProgress step={job?.step} onStop={stop} note="Finds your latest Granola call with them and drafts the Affinity note. Writes nothing." />}
      {job?.state === 'failed' && <p className="pflash err">{job.error || 'The run failed.'}</p>}
      {d?.status === 'not_found' && <p className="pflash test">No recent Granola call found. {d.reason}</p>}
      {d?.status === 'drafted' && (
        <div className="presult">
          <div className="mono dim">
            {d.meeting_title}{d.meeting_at ? ` · ${new Date(d.meeting_at).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', timeZone: 'America/Los_Angeles' })}` : ''}
            {d.granola_url && <> · <a href={d.granola_url} target="_blank" rel="noopener noreferrer">Granola</a></>}
          </div>
          <textarea className="pnote-edit" value={note} onChange={(e) => { setNote(e.target.value); setResult(null); }} rows={16} />
          {d.next_steps && d.next_steps.length > 0 && (
            <details className="psec" open>
              <summary>Your next steps (not saved in the note)</summary>
              <div className="psec-body"><ul className="pul">{d.next_steps.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
            </details>
          )}
          {d.flags && d.flags.length > 0 && <ul className="pul warn-txt">{d.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>}
          <div className="poutcome" role="radiogroup" aria-label="Outcome">
            {(Object.keys(OUTCOME_LABEL) as CallLogInput['outcome'][]).map((o) => (
              <button key={o} type="button" role="radio" aria-checked={outcome === o}
                className={`pbtn ghost${outcome === o ? ' on' : ''}`} onClick={() => { setOutcome(o); setResult(null); }}>
                {OUTCOME_LABEL[o]}
              </button>
            ))}
          </div>
          {d.outcome_why && <p className="pnote">Suggested {d.suggested_outcome ? OUTCOME_LABEL[d.suggested_outcome].toLowerCase() : ''}: {d.outcome_why}</p>}
          <button type="button" className="pbtn" disabled={saving || !note.trim()} onClick={save}>
            {saving ? 'Saving' : 'Save to Affinity'}
          </button>
          {result && <p className={`pflash${result.ok ? (result.test ? ' test' : '') : ' err'}`}>{result.message}</p>}
        </div>
      )}
      <JobCost job={job} />
    </div>
  );
}
