'use client';

import { CallCard, type CallItem } from '../dashboard/call-card';
import { useHostJob, JobProgress, JobCost } from './host-job';

/**
 * Calls tab: Prep brief. A read-only host job (os_host.py kills a run that tries
 * to create, update or write anything). Call notes reach Affinity through
 * Granola's own integration, so the panel does not log calls.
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
        <button type="button" className={`pbtn${hasToday && !b ? ' ghost' : ''}`} onClick={() => run()}>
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
