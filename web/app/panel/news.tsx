'use client';

import { useHostJob, JobProgress, JobCost } from './host-job';

/**
 * News tab: Dig deeper. A read-only host job (prompts/news.md) for what the free
 * Google News feed misses: LinkedIn posts, Affinity notes on other records that
 * mention the company, and awards, customers, partnerships and hires. Items the
 * free feed already shows are dropped here.
 */
type Item = { date?: string; kind?: string; title?: string; source?: string; url?: string; why?: string };
type Post = { date?: string; author?: string; summary?: string; url?: string };
type Note = { date?: string; entity?: string; with?: string; why?: string };
type Dig = { status?: string; items?: Item[]; linkedin_posts?: Post[]; related_notes?: Note[]; flags?: string[] };

const LABEL: Record<string, string> = {
  funding: 'Funding', 'm&a': 'M&A', partnership: 'Partnership', customer: 'Customer',
  award: 'Award', hire: 'Hire', launch: 'Launch', news: 'News',
};
const norm = (s = '') => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function DigNews({ domain, extensionId, seenTitles }: { domain: string; extensionId: string; seenTitles: string[] }) {
  const { inPanel, job, busy, run, stop } = useHostJob<Dig>('news', domain, extensionId);
  const d = job?.state === 'done' ? job.summary : null;
  if (inPanel === false) return <p className="pnote">Dig deeper runs from the Chrome side panel, where it can reach Claude on your machine.</p>;

  const seen = new Set(seenTitles.map(norm));
  const items = (d?.items ?? []).filter((x) => x.title && !seen.has(norm(x.title)));
  const posts = d?.linkedin_posts ?? [];
  const notes = d?.related_notes ?? [];

  return (
    <div className="pstart">
      {!busy && (
        <button type="button" className="pbtn ghost" onClick={() => run()}>{d ? 'Dig again' : 'Dig deeper'}</button>
      )}
      {!busy && !d && <p className="pnote">LinkedIn posts, Affinity notes that mention them, and news the feed missed. A few minutes, a few cents.</p>}
      {busy && <JobProgress step={job?.step} onStop={stop} note="Usually 2 to 5 minutes. Reads only: the web, LinkedIn search results, Affinity notes." />}
      {job?.state === 'failed' && <p className="pflash err">{job.error || 'The run failed.'}</p>}
      {d && (
        <div className="pdig">
          {items.length > 0 && (
            <>
              <h4>More news</h4>
              <ul className="pnews">
                {items.map((x, i) => (
                  <li key={i}>
                    <div className="pnews-meta">
                      <span className={`pnews-kind k-${(x.kind || 'news').replace(/\W/g, '')}`}>{LABEL[x.kind ?? ''] ?? 'News'}</span>
                      <span>{[x.date, x.source].filter(Boolean).join(' · ')}</span>
                    </div>
                    {x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer">{x.title}</a> : <span>{x.title}</span>}
                    {x.why && <p className="dim">{x.why}</p>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {posts.length > 0 && (
            <>
              <h4>On LinkedIn</h4>
              <ul className="pnews">
                {posts.map((p, i) => (
                  <li key={i}>
                    <div className="pnews-meta"><span>{[p.date, p.author].filter(Boolean).join(' · ')}</span></div>
                    {p.url ? <a href={p.url} target="_blank" rel="noopener noreferrer">{p.summary}</a> : <span>{p.summary}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {notes.length > 0 && (
            <>
              <h4>In Affinity notes</h4>
              <ul className="pnews">
                {notes.map((n, i) => (
                  <li key={i}>
                    <div className="pnews-meta"><span>{[n.date, n.entity].filter(Boolean).join(' · ')}</span></div>
                    <span>{n.with}</span>
                    {n.why && <p className="dim">{n.why}</p>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {!items.length && !posts.length && !notes.length && <p className="dim">Nothing beyond the feed above.</p>}
          {d.flags && d.flags.length > 0 && <ul className="pul warn-txt">{d.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>}
        </div>
      )}
      <JobCost job={job} />
    </div>
  );
}
