import React from 'react';

/** Availability over time. `null` values are gaps (no data), never zero. */
export function LineChart({ data, height = 190, unit = '%', label }: { data: { x: string; y: number | null }[]; height?: number; unit?: string; label: string }) {
  const W = 640;
  const H = height;
  const pad = { l: 36, r: 12, t: 12, b: 24 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const x = (i: number) => pad.l + (data.length <= 1 ? iw / 2 : (i / (data.length - 1)) * iw);
  const y = (v: number) => pad.t + ih - (v / 100) * ih;
  const segs: { i: number; v: number }[][] = [];
  let cur: { i: number; v: number }[] = [];
  data.forEach((d, i) => {
    if (d.y == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push({ i, v: d.y });
  });
  if (cur.length) segs.push(cur);
  const ticks = [0, 25, 50, 75, 100];
  const labelIdx = data.length > 1 ? [0, Math.floor(data.length / 2), data.length - 1] : [0];
  const known = data.filter((d) => d.y != null).length;
  return (
    <figure style={{ margin: 0 }}>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}. ${known} of ${data.length} days have data.`}>
        {ticks.map((t) => (<g key={t}><line className="grid-line" x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} /><text x={pad.l - 6} y={y(t) + 4} textAnchor="end">{t}{unit}</text></g>))}
        {segs.map((s, k) => (
          <g key={k}>
            {s.length > 1 && <path className="area" d={`M${x(s[0].i)},${y(0)} ${s.map((p) => `L${x(p.i)},${y(p.v)}`).join(' ')} L${x(s[s.length - 1].i)},${y(0)} Z`} />}
            {s.length > 1 && <path className="line" d={s.map((p, j) => `${j ? 'L' : 'M'}${x(p.i)},${y(p.v)}`).join(' ')} />}
            {s.map((p) => (<circle key={p.i} className="pt" cx={x(p.i)} cy={y(p.v)} r={s.length > 20 ? 2 : 3.5}><title>{`${data[p.i].x}: ${p.v}${unit}`}</title></circle>))}
          </g>
        ))}
        {labelIdx.map((i) => (<text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'}>{data[i]?.x.slice(5)}</text>))}
      </svg>
      <figcaption className="tiny muted">Gaps mean no stock reports were available for that day — they are not zeros.</figcaption>
    </figure>
  );
}

export function BarRow({ label, value, max = 100, text, tone }: { label: React.ReactNode; value: number; max?: number; text?: string; tone?: 'warn' | 'bad' }) {
  return (
    <div className="bar-row">
      <span className="truncate">{label}</span>
      <div className="bar-track" role="presentation"><div className={`bar-fill ${tone ?? ''}`} style={{ width: `${Math.max(2, Math.min(100, (value / max) * 100))}%` }} /></div>
      <b style={{ textAlign: 'right' }}>{text ?? `${value}%`}</b>
    </div>
  );
}

export function Progress({ pct, tone }: { pct: number; tone?: 'warn' | 'bad' }) {
  return <div className={`progress ${tone ?? ''}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} /></div>;
}

/** Stacked daily counts: in stock vs unavailable. */
export function StackedDaily({ data, label }: { data: { date: string; inStock: number; unavailable: number }[]; label: string }) {
  const W = 640, H = 170, pad = { l: 30, r: 8, t: 8, b: 22 };
  const max = Math.max(1, ...data.map((d) => d.inStock + d.unavailable));
  const bw = (W - pad.l - pad.r) / data.length;
  const ih = H - pad.t - pad.b;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {[0, 0.5, 1].map((t) => <g key={t}><line className="grid-line" x1={pad.l} x2={W - pad.r} y1={pad.t + ih * (1 - t)} y2={pad.t + ih * (1 - t)} /><text x={pad.l - 5} y={pad.t + ih * (1 - t) + 4} textAnchor="end">{Math.round(max * t)}</text></g>)}
      {data.map((d, i) => {
        const hIn = (d.inStock / max) * ih, hOut = (d.unavailable / max) * ih;
        const x = pad.l + i * bw + bw * 0.15;
        return (<g key={d.date}><title>{`${d.date}: ${d.inStock} in stock, ${d.unavailable} unavailable`}</title>
          <rect x={x} y={pad.t + ih - hIn} width={bw * 0.7} height={hIn} fill="#0b8a7f" rx="2" />
          <rect x={x} y={pad.t + ih - hIn - hOut} width={bw * 0.7} height={hOut} fill="#d93a2c" rx="2" /></g>);
      })}
      <text x={pad.l} y={H - 6}>{data[0]?.date.slice(5)}</text><text x={W - pad.r} y={H - 6} textAnchor="end">{data[data.length - 1]?.date.slice(5)}</text>
    </svg>
  );
}
