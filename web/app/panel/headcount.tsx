'use client';

import { useMemo, useRef, useState } from 'react';

/**
 * Headcount over time from Harmonic (one series, so no legend), with growth
 * figures above it and the team breakdown below. Hover or tap anywhere on the
 * plot for the count on that date. Colors: --chart (validated for light and
 * dark surfaces with the dataviz palette validator).
 */
type Pt = { t: string; v: number };
type Props = {
  series: Pt[]; growth: { label: string; pct: number; from: number }[];
  departments: { name: string; n: number }[]; now?: number;
};

const W = 340, H = 120, PL = 30, PR = 8, PT = 10, PB = 20;
const mon = (t: string) => new Date(t).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const day = (t: string) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const pct = (p: number) => `${p > 0 ? '+' : ''}${Math.round(p)}%`;

/** Round the top of the axis to a readable number. */
function niceMax(v: number) {
  if (v <= 5) return 5;
  const step = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / (step / 2)) * (step / 2);
}

export function Headcount({ series, growth, departments, now }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  const g = useMemo(() => {
    if (series.length < 2) return null;
    const t0 = Date.parse(series[0].t), t1 = Date.parse(series[series.length - 1].t);
    const max = niceMax(Math.max(...series.map((p) => p.v)));
    const x = (t: string) => PL + ((Date.parse(t) - t0) / Math.max(1, t1 - t0)) * (W - PL - PR);
    const y = (v: number) => PT + (1 - v / max) * (H - PT - PB);
    const pts = series.map((p) => [x(p.t), y(p.v)] as const);
    const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
    const area = `${line}L${pts[pts.length - 1][0].toFixed(1)},${y(0)}L${pts[0][0].toFixed(1)},${y(0)}Z`;
    return { max, pts, line, area, y };
  }, [series]);

  const onMove = (e: React.PointerEvent) => {
    if (!g || !svg.current) return;
    const r = svg.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    g.pts.forEach(([x], i) => { if (Math.abs(x - px) < Math.abs(g.pts[best][0] - px)) best = i; });
    setHover(best);
  };

  const latest = series[series.length - 1]?.v ?? now;
  const h = hover != null && g ? { p: series[hover], xy: g.pts[hover] } : null;
  const topDept = departments.slice(0, 6);
  const deptMax = Math.max(1, ...topDept.map((d) => d.n));

  return (
    <div className="phc">
      <div className="phc-head">
        <span className="phc-now"><b>{latest ?? '?'}</b> people</span>
        <span className="phc-growth">
          {growth.map((x) => (
            <span key={x.label} className={x.pct > 0 ? 'up' : x.pct < 0 ? 'down' : ''} title={`${x.from} people ${x.label} ago`}>
              <span className="gl">{x.label}</span> {pct(x.pct)}
            </span>
          ))}
        </span>
      </div>

      {g ? (
        <div className="phc-plot">
          <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img"
            aria-label={`Headcount from ${series[0].v} on ${day(series[0].t)} to ${latest} on ${day(series[series.length - 1].t)}`}
            onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)}>
            {[0, g.max / 2, g.max].map((v) => (
              <g key={v}>
                <line x1={PL} x2={W - PR} y1={g.y(v)} y2={g.y(v)} className="grid" />
                <text x={PL - 6} y={g.y(v) + 3} className="tick" textAnchor="end">{v}</text>
              </g>
            ))}
            <path d={g.area} className="fill" />
            <path d={g.line} className="line" />
            <text x={PL} y={H - 4} className="tick">{mon(series[0].t)}</text>
            <text x={W - PR} y={H - 4} className="tick" textAnchor="end">{mon(series[series.length - 1].t)}</text>
            {h && (
              <g>
                <line x1={h.xy[0]} x2={h.xy[0]} y1={PT} y2={H - PB} className="cross" />
                <circle cx={h.xy[0]} cy={h.xy[1]} r={4} className="dot" />
              </g>
            )}
            {/* hit area bigger than the line */}
            <rect x={PL} y={0} width={W - PL - PR} height={H} fill="transparent" />
          </svg>
          {h && (
            <div className="phc-tip" style={{ left: `${(h.xy[0] / W) * 100}%` }}>
              <b>{h.p.v}</b> people <span>{day(h.p.t)}</span>
            </div>
          )}
        </div>
      ) : (
        <p className="pnote">Harmonic has no headcount history for this company yet.</p>
      )}

      {topDept.length > 0 && (
        <div className="phc-dept" aria-label="Headcount by team">
          {topDept.map((d) => (
            <div key={d.name} className="drow">
              <span className="nm">{d.name}</span>
              <span className="bar"><span style={{ width: `${(d.n / deptMax) * 100}%` }} /></span>
              <span className="n mono">{d.n}</span>
            </div>
          ))}
        </div>
      )}

      {series.length > 1 && (
        <details className="phc-table">
          <summary>Show the numbers</summary>
          <table>
            <thead><tr><th>Date</th><th>People</th></tr></thead>
            <tbody>
              {[...series].reverse().map((p) => <tr key={p.t}><td>{day(p.t)}</td><td className="mono">{p.v}</td></tr>)}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
