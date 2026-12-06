import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, ArrowDownRight, ArrowUpRight, Clock, Database, Minus, Search, TrendingDown } from 'lucide-react';
import { api } from '../api';
import { BarRow, LineChart } from '../charts';
import { MedicineSearch } from '../MedicineSearch';
import type { DemandStats, ShortageDetail, ShortageOverview, ShortageRow } from '../types';
import { Callout, Drawer, Empty, ErrorState, PageHead, Skeletons, dateTime, timeAgo, useAsync } from '../ui';

const TREND = {
  declining: { icon: ArrowDownRight, label: 'Declining', cls: 'red' }, improving: { icon: ArrowUpRight, label: 'Improving', cls: 'green' },
  stable: { icon: Minus, label: 'Stable', cls: '' }, unknown: { icon: Minus, label: 'Not enough data', cls: '' },
} as const;

function TrendBadge({ t, delta }: { t: ShortageRow['trend']; delta: number | null }) {
  const m = TREND[t];
  return <span className={`badge ${m.cls}`}><m.icon size={13} /> {m.label}{delta != null && t !== 'stable' ? ` (${delta > 0 ? '+' : ''}${delta} pts)` : ''}</span>;
}

function DemandBlock({ d }: { d: DemandStats }) {
  if (!d.sufficient) return <p className="small muted">Not enough searches or requests yet to show a demand trend (needs at least 5 in two weeks).</p>;
  return (
    <div className="stack-sm">
      <div className="row"><b>{d.last7Days}</b> <span className="muted small">searches, SOS requests and missions in the last 7 days</span>
        {d.changePercent != null ? <span className={`badge ${d.changePercent > 0 ? 'yellow' : 'green'}`}>{d.changePercent > 0 ? '+' : ''}{d.changePercent}% vs the 7 days before</span> : <span className="badge">No comparison yet</span>}</div>
      <p className="tiny muted">{d.breakdownLast7Days.searches} searches · {d.breakdownLast7Days.sos} SOS · {d.breakdownLast7Days.missions} missions</p>
    </div>
  );
}

function Detail({ id, days, onClose }: { id: string; days: 30 | 90; onClose: () => void }) {
  const d = useAsync(() => api.get<{ ok: true } & ShortageDetail>(`/shortage/${id}?days=${days}`), [id, days]);
  const x = d.data;
  return (
    <Drawer onClose={onClose} label="Medicine availability trend">
      <div className="stack">
        <div className="row between" style={{ alignItems: 'flex-start' }}><div><h2>{x?.medicine.name ?? 'Loading…'}</h2><p className="muted small">{x?.medicine.genericName}</p></div><button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button></div>
        {d.loading && <Skeletons n={3} h={80} />}
        {d.error && <ErrorState message={d.error} onRetry={() => void d.reload()} />}
        {x && (
          <>
            {!x.sufficient ? (
              <Callout kind="warn" icon={<Database size={18} />}><b>More data is needed.</b> A trend is only shown once there are enough real stock reports: still needed — {x.needMore.join(', ')}. So far: {x.events} report{x.events === 1 ? '' : 's'} from {x.observedPharmacies} pharmac{x.observedPharmacies === 1 ? 'y' : 'ies'}.</Callout>
            ) : (
              <>
                <div className="grid grid-2">
                  <div className="card-flat stat"><b>{x.availabilityRate}%</b><span>of reported time available (last {x.windowDays} days)</span></div>
                  <div className="card-flat stat"><b>{x.recentRate ?? '—'}%</b><span>in the last 7 days</span></div>
                </div>
                <div className="row"><TrendBadge t={x.trend} delta={x.trendDeltaPoints} />{x.alert && <span className={`badge ${x.alert === 'shortage' ? 'red' : 'yellow'}`}><AlertTriangle size={13} /> {x.alert === 'shortage' ? 'Shortage signal' : 'Watch'}</span>}
                  <span className="badge">{x.currentlyUnavailable} of {x.currentlyUnavailable + x.currentlyAvailable} reporting pharmacies currently out</span></div>
                <div><h3 style={{ marginBottom: 6 }}>Reported availability per day</h3><LineChart label={`Daily reported availability of ${x.medicine.name}`} data={x.series.map((s) => ({ x: s.date, y: s.availabilityRate }))} /></div>
              </>
            )}
            <div className="card soft stack-sm">
              <h3><Clock size={16} style={{ verticalAlign: '-3px' }} /> Restock estimate</h3>
              {x.restock.available ? (
                <>
                  {x.restock.window ? <p>Based on {x.restock.basedOnOutages} past outages, restocking may take place between <b>{dateTime(x.restock.window.from)}</b> and <b>{dateTime(x.restock.window.to)}</b>.</p> : <p>{x.restock.message}</p>}
                  {x.restock.typicalOutageHours && <p className="small muted">Past outages lasted a typical {x.restock.typicalOutageHours.median} h (middle half: {x.restock.typicalOutageHours.p25}–{x.restock.typicalOutageHours.p75} h).</p>}
                </>
              ) : <p className="small">{x.restock.message}</p>}
              <p className="tiny muted"><b>Estimate only.</b> This is derived from how long earlier outages lasted. It is not a promise from any pharmacy or supplier.</p>
            </div>
            {x.currentOutages.length > 0 && <div><h3 style={{ marginBottom: 6 }}>Currently reported unavailable</h3><ul className="plain list">{x.currentOutages.map((o) => <li key={o.pharmacy + o.since} className="list-item between"><span>{o.pharmacy}</span><span className="muted small">since {timeAgo(o.since)}</span></li>)}</ul></div>}
            <div><h3 style={{ marginBottom: 6 }}>Demand</h3><DemandBlock d={x.demand} /></div>
            <div className="row"><Link className="btn btn-primary" to={`/radar?medicineId=${id}`}>See it on the radar</Link><Link className="btn btn-outline" to={`/sos?medicineId=${id}`}>Medicine SOS</Link></div>
          </>
        )}
      </div>
    </Drawer>
  );
}

export function InsightsPage() {
  const [days, setDays] = useState<30 | 90>(90);
  const [open, setOpen] = useState<string | null>(null);
  const o = useAsync(() => api.get<{ ok: true } & ShortageOverview>(`/shortage?days=${days}`), [days]);
  const x = o.data;
  const th = x?.data.thresholds;
  return (
    <div className="stack">
      <PageHead title="Medicine Shortage Insights" actions={
        <div className="seg" role="group" aria-label="Time window"><button aria-pressed={days === 30} onClick={() => setDays(30)}>30 days</button><button aria-pressed={days === 90} onClick={() => setDays(90)}>90 days</button></div>}>
        Where reported availability is falling, which medicines are often unavailable, and how demand is moving. Built only from real stock reports by participating pharmacies — nothing is simulated.
      </PageHead>
      <Callout><b>How to read this.</b> Insights are statistical signals from pharmacy reports, not guarantees about supply. Restock windows are estimates. Where there isn’t enough history, we say so instead of guessing.</Callout>

      {o.loading && !x && <Skeletons n={3} h={110} />}
      {o.error && <ErrorState message={o.error} onRetry={() => void o.reload()} />}

      {x && (
        <>
          <div className="grid grid-4">
            <div className="card stat"><b>{x.data.stockReports}</b><span>stock reports recorded</span></div>
            <div className="card stat"><b>{x.data.pharmaciesReporting}</b><span>pharmacies reporting</span></div>
            <div className="card stat"><b>{x.data.medicinesTracked}</b><span>medicines tracked</span></div>
            <div className="card stat"><b>{x.data.historySpanDays}</b><span>days of history</span></div>
          </div>

          {x.data.stockReports === 0 ? (
            <div className="card"><Empty icon={<Database size={24} />} title="More data is required">No pharmacy has reported stock yet, so there is nothing to analyse. Insights appear once verified pharmacies start updating their inventory — at least {th?.minReports} reports from {th?.minPharmacies} pharmacies over {th?.minDays} days for a medicine.</Empty></div>
          ) : (
            <>
              <div className="card stack">
                <h2><TrendingDown size={18} style={{ verticalAlign: '-3px' }} /> Shortage alerts</h2>
                {x.alerts.length === 0 ? <p className="muted">No medicine currently shows a shortage signal in the data we have. {x.medicines.filter((m) => !m.sufficient).length > 0 && `${x.medicines.filter((m) => !m.sufficient).length} medicine(s) don’t have enough history to judge yet.`}</p> : (
                  <ul className="plain list">{x.alerts.map((a) => (
                    <li key={a.id} className="list-item between" style={{ alignItems: 'center' }}>
                      <div className="grow"><b>{a.name}</b> <span className="muted small">{a.genericName}</span><div className="small muted">Reported available {a.recentRate}% of the time in the last 7 days · {a.currentlyUnavailable} pharmac{a.currentlyUnavailable === 1 ? 'y' : 'ies'} currently out</div></div>
                      <div className="row"><TrendBadge t={a.trend} delta={a.trendDeltaPoints} /><span className={`badge ${a.alert === 'shortage' ? 'red' : 'yellow'}`}>{a.alert === 'shortage' ? 'Shortage signal' : 'Watch'}</span><button className="btn btn-outline btn-sm" onClick={() => setOpen(a.id)}>Details</button></div>
                    </li>))}</ul>
                )}
              </div>

              <div className="grid grid-2">
                <div className="card stack">
                  <h2>Frequently unavailable</h2>
                  {x.frequentlyUnavailable.length === 0 ? <p className="muted small">Not enough history yet to rank medicines.</p> : x.frequentlyUnavailable.map((m) => (
                    <button key={m.id} className="btn btn-ghost" style={{ display: 'block', textAlign: 'left', padding: '4px 0', minHeight: 0 }} onClick={() => setOpen(m.id)}>
                      <BarRow label={m.name} value={100 - (m.availabilityRate ?? 100)} text={`${100 - (m.availabilityRate ?? 100)}%`} tone={(m.availabilityRate ?? 100) < 50 ? 'bad' : 'warn'} /></button>))}
                  {x.frequentlyUnavailable.length > 0 && <p className="tiny muted">Share of reported time a medicine was unavailable.</p>}
                </div>
                <div className="card stack">
                  <h2><Activity size={18} style={{ verticalAlign: '-3px' }} /> Demand trends</h2>
                  {x.demandTrends.length === 0 ? <p className="muted small">Demand trends appear once there are at least 5 searches, SOS requests or missions for a medicine over two weeks.</p> : x.demandTrends.map((d) => (
                    <div key={d.id} className="row between"><b>{d.name}</b><span className="small">{d.last7Days} this week {d.changePercent != null ? <span className={`badge ${d.changePercent > 0 ? 'yellow' : 'green'}`}>{d.changePercent > 0 ? '+' : ''}{d.changePercent}%</span> : <span className="muted">(no comparison yet)</span>}</span></div>))}
                </div>
              </div>

              <div className="card stack">
                <div className="row between"><h2>All tracked medicines</h2><div style={{ minWidth: 260, flex: '0 1 340px' }}><MedicineSearch large={false} onPick={(m) => setOpen(m.id)} placeholder="Look up any medicine…" /></div></div>
                <div className="table-wrap"><table>
                  <thead><tr><th>Medicine</th><th>Reports</th><th>Pharmacies</th><th>Availability ({days} d)</th><th>Trend</th><th /></tr></thead>
                  <tbody>{x.medicines.map((m) => (
                    <tr key={m.id}>
                      <td><b>{m.name}</b><div className="tiny muted">{m.category}</div></td><td>{m.events}</td><td>{m.observedPharmacies}</td>
                      <td>{m.sufficient ? `${m.availabilityRate}%` : <span className="badge">More data needed</span>}</td>
                      <td>{m.sufficient ? <TrendBadge t={m.trend} delta={m.trendDeltaPoints} /> : <span className="muted small">—</span>}</td>
                      <td><button className="btn btn-outline btn-sm" onClick={() => setOpen(m.id)}><Search size={13} /> Details</button></td>
                    </tr>))}</tbody></table></div>
                <p className="tiny muted">A medicine needs ≥ {th?.minReports} reports from ≥ {th?.minPharmacies} pharmacies over ≥ {th?.minDays} days before a rate or trend is shown. Updated {timeAgo(x.generatedAt)}.</p>
              </div>
            </>
          )}
          <p className="small muted">{x.disclaimer}</p>
        </>
      )}
      {open && <Detail id={open} days={days} onClose={() => setOpen(null)} />}
    </div>
  );
}
