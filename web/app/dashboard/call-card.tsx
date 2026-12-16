/**
 * One call prep card, plus the link row every dashboard section uses. No server
 * imports, so client components (the side panel's Calls tab) can render a brief
 * in exactly the dashboard's shape.
 */
const AFFINITY = 'https://telescopepartners.affinity.co/companies/';

export type Links = {
  website?: string; affinity?: string | number; linkedin?: string; harmonic?: string;
  granola?: string; calendar?: string; gmail?: string; meet?: string;
};

export type CallItem = {
  key: string; time: string; name: string; type: string; who?: string;
  what?: string; where_it_sits?: string; last_time?: string; focus?: string[];
  starts_at?: string; links?: Links;
};

export const host = (u?: string) => (u ?? '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
export const href = (u: string) => (/^https?:\/\//.test(u) ? u : `https://${u}`);


export function LinkRow({ l, domain, gmail = true }: { l?: Links; domain?: string; gmail?: boolean }) {
  const d = host(domain ?? l?.website);
  const out: { label: string; url: string }[] = [];
  if (l?.meet) out.push({ label: 'Join', url: l.meet });
  if (d) out.push({ label: d, url: href(l?.website ?? d) });
  if (l?.affinity) out.push({
    label: 'Affinity',
    url: String(l.affinity).startsWith('http') ? String(l.affinity) : AFFINITY + l.affinity,
  });
  if (l?.harmonic) out.push({ label: 'Harmonic', url: l.harmonic });
  if (l?.linkedin) out.push({ label: 'LinkedIn', url: l.linkedin });
  if (l?.granola) out.push({ label: 'Last notes', url: l.granola });
  if (gmail && (l?.gmail || d)) out.push({
    label: 'Gmail',
    url: l?.gmail ?? `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(d)}`,
  });
  if (l?.calendar) out.push({ label: 'Event', url: l.calendar });
  if (!out.length) return null;
  return (
    <div className="flinks">
      {out.map((x) => (
        <a key={x.label + x.url} href={x.url} target="_blank" rel="noopener noreferrer">{x.label}</a>
      ))}
    </div>
  );
}

export function CallCard({ c, past, next }: { c: CallItem; past?: boolean; next?: boolean }) {
  return (
    <article className={`call t-${c.type}${past ? ' is-past' : ''}${next ? ' is-next' : ''}`}>
      <div className="call-time mono">
        <b>{c.time}</b>
        <span className="lab">{c.type}</span>
        {next && <span className="next">next</span>}
      </div>
      <div className="call-body">
        <div className="call-name">
          {c.name}
          {c.who && <em>{c.who}</em>}
        </div>
        {c.what && <p className="call-what">{c.what}</p>}
        <dl>
          {c.where_it_sits && <><dt>Sits</dt><dd>{c.where_it_sits}</dd></>}
          <dt>Last time</dt><dd>{c.last_time || 'First meeting'}</dd>
        </dl>
        {c.focus && c.focus.length > 0 && (
          <ul className="focus-list">
            {c.focus.map((f, j) => <li key={j}>{f}</li>)}
          </ul>
        )}
        <LinkRow l={c.links} />
      </div>
    </article>
  );
}
