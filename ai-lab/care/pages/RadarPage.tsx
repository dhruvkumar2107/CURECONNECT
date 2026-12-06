import React, { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BadgeCheck, Building2, ListChecks, List, Map as MapIcon, MapPin, Navigation, Phone, ShieldCheck, Siren } from 'lucide-react';
import { api, qs } from '../api';
import { MapView, type Pin } from '../MapView';
import { MedicineSearch } from '../MedicineSearch';
import { LocationBar, useLocation } from '../location';
import type { Color, RadarResult, RadarRow } from '../types';
import { Callout, Drawer, Empty, ErrorState, PageHead, Skeletons, SourceTag, StatusBadge, VerifiedAt, dateOnly, dateTime, km, rupees, timeAgo, useAsync } from '../ui';

const COLORS: { id: Color; label: string }[] = [
  { id: 'green', label: 'Recently verified' }, { id: 'yellow', label: 'Needs confirmation' }, { id: 'red', label: 'Unavailable' },
];

function Details({ row, medicineName, medicineId, onClose }: { row: RadarRow; medicineName: string; medicineId: string; onClose: () => void }) {
  const p = row.pharmacy;
  const dir = p.location ? `https://www.openstreetmap.org/?mlat=${p.location.lat}&mlon=${p.location.lng}#map=17/${p.location.lat}/${p.location.lng}` : null;
  return (
    <Drawer onClose={onClose} label={`Details for ${p.name}`}>
      <div className="stack">
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div><h2>{p.name}</h2><p className="muted small">{p.address}</p></div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button>
        </div>
        <div className="row">
          {p.isVerified ? <span className="badge green"><ShieldCheck size={13} /> Verified pharmacy</span> : <span className="badge yellow">Not yet verified by CureConnect</span>}
          {p.distanceKm != null && <span className="badge">{km(p.distanceKm)} away</span>}
          {p.delivery?.offered && <span className="badge teal">Delivers within {p.delivery.radiusKm} km</span>}
        </div>

        <div className="card soft stack-sm">
          <b>{medicineName}</b>
          <StatusBadge color={row.color} label={row.label} />
          <p className="small">{row.reason}</p>
          <p className="small"><b>Stock last verified:</b> {row.lastVerifiedAt ? <>{dateTime(row.lastVerifiedAt)} <span className="muted">({timeAgo(row.lastVerifiedAt)})</span></> : <span>never — {row.source === 'legacy_listing' ? 'this entry comes from the older catalogue listing' : 'no report yet'}</span>}</p>
          {row.quantity != null && <p className="small"><b>Reported quantity:</b> {row.quantity}</p>}
          {row.price != null && <p className="small"><b>Price reported by pharmacy:</b> {rupees(row.price)}</p>}
        </div>

        {(row.manufacturer || row.batchNumber || row.expiryDate) && (
          <div className="card soft stack-sm">
            <div className="row between"><b>Product details</b><SourceTag kind="pharmacy_provided" /></div>
            <dl className="kv" style={{ margin: 0 }}>
              {row.manufacturer && (<><dt>Manufacturer</dt><dd>{row.manufacturer}</dd></>)}
              {row.batchNumber && (<><dt>Batch</dt><dd>{row.batchNumber}</dd></>)}
              {row.expiryDate && (<><dt>Expiry</dt><dd>{dateOnly(row.expiryDate)}</dd></>)}
            </dl>
          </div>
        )}

        <div className="stack-sm">
          {p.phone && <a className="btn btn-primary btn-block" href={`tel:${p.phone.replace(/[^+\d]/g, '')}`}><Phone size={16} /> Call {p.phone}</a>}
          {dir && <a className="btn btn-outline btn-block" href={dir} target="_blank" rel="noopener noreferrer"><Navigation size={16} /> Open in OpenStreetMap</a>}
          <Link className="btn btn-outline btn-block" to={`/passport/${medicineId}?pharmacyId=${p.id}`}><BadgeCheck size={16} /> Trust passport for this listing</Link>
        </div>
        {p.hours && <p className="small muted">Hours: {p.hours}</p>}
        {row.color !== 'green' && <Callout kind="warn">Please call before travelling — this stock is not confirmed.</Callout>}
      </div>
    </Drawer>
  );
}

export function RadarPage() {
  const [params, setParams] = useSearchParams();
  const medicineId = params.get('medicineId') ?? '';
  const { loc } = useLocation();
  const [radius, setRadius] = useState(10);
  const [colors, setColors] = useState<Set<Color>>(new Set(['green', 'yellow', 'red']));
  const [noInfo, setNoInfo] = useState(false);
  const [view, setView] = useState<'map' | 'list'>('map');
  const [selected, setSelected] = useState<string | null>(null);

  const { data, error, loading, reload } = useAsync(
    () => api.get<RadarResult>(`/radar${qs({ medicineId, lat: loc?.lat, lng: loc?.lng, radiusKm: radius, colors: [...colors, ...(noInfo ? ['grey'] : [])].join(','), includeNoInfo: noInfo ? 1 : undefined })}`),
    [medicineId, loc?.lat, loc?.lng, radius, [...colors].sort().join(), noInfo],
    { enabled: !!medicineId },
  );

  const rows = data?.results ?? [];
  const pins: Pin[] = useMemo(() => {
    const out: Pin[] = rows.filter((r) => r.pharmacy.location).map((r, i) => ({ id: r.pharmacy.id, lat: r.pharmacy.location!.lat, lng: r.pharmacy.location!.lng, color: r.color, text: String(i + 1), title: `${r.pharmacy.name} — ${r.label}` }));
    if (loc) out.push({ id: 'me', lat: loc.lat, lng: loc.lng, color: 'me', title: 'Your location' });
    return out;
  }, [rows, loc]);
  const selectedRow = rows.find((r) => r.pharmacy.id === selected) ?? null;

  const toggle = (c: Color) => setColors((s) => { const n = new Set(s); if (n.has(c)) n.delete(c); else n.add(c); return n; });

  return (
    <div className="stack">
      <PageHead title="Medicine Availability Radar">See which pharmacies near you have a medicine and how recently they confirmed it. Colour is only ever a hint — always read the label and the verification time.</PageHead>
      <MedicineSearch initial={data?.medicine.name ?? ''} onPick={(m) => { setParams({ medicineId: m.id }); setSelected(null); }} placeholder="Search the medicine to look up…" autoFocus={!medicineId} />
      <LocationBar />

      {!medicineId && (
        <div className="card"><Empty icon={<MapIcon size={24} />} title="Choose a medicine to see the radar">Search above, or open this page from any medicine in <Link to="/">Find Medicines</Link>.</Empty></div>
      )}

      {medicineId && (
        <>
          <div className="card stack">
            <div className="row between">
              <div className="row" role="group" aria-label="Filter by availability">
                {COLORS.map((c) => (
                  <button key={c.id} className="chip" aria-pressed={colors.has(c.id)} onClick={() => toggle(c.id)}>
                    <span className={`dot`} style={{ color: c.id === 'green' ? '#12a06e' : c.id === 'yellow' ? '#e8a30c' : '#d93a2c' }} />
                    {c.label}{data ? ` (${data.counts[c.id]})` : ''}
                  </button>
                ))}
                <label className="chip" style={{ cursor: 'pointer' }}><input type="checkbox" checked={noInfo} onChange={(e) => setNoInfo(e.target.checked)} /> Include pharmacies with no stock information</label>
              </div>
              <div className="seg" role="group" aria-label="View">
                <button aria-pressed={view === 'map'} onClick={() => setView('map')}><MapIcon size={15} /> Map</button>
                <button aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={15} /> List</button>
              </div>
            </div>
            <label className="field" style={{ maxWidth: 420 }}>
              <span>Distance: within <b>{radius} km</b>{loc ? '' : ' (set your location to apply)'}</span>
              <input type="range" min={1} max={50} value={radius} onChange={(e) => setRadius(Number(e.target.value))} aria-label="Search radius in kilometres" />
            </label>
          </div>

          {error && <ErrorState message={error} onRetry={() => void reload()} />}
          {loading && !data && <Skeletons n={3} h={90} />}

          {data && (
            <div className={view === 'map' ? 'split' : ''}>
              <div className="stack">
                {view === 'map' && (
                  <>
                    <MapView label={`Map of pharmacies for ${data.medicine.name}`} pins={pins} selectedId={selected} onSelect={setSelected}
                      circle={loc ? { lat: loc.lat, lng: loc.lng, radiusKm: radius } : null} fitKey={`${data.medicine.id}|${rows.length}|${loc?.lat}|${radius}`} />
                    <div className="map-legend" aria-label="Legend">
                      <span><i className="g" /> Recently verified available (within {data.freshStockHours} h)</span><span><i className="y" /> Needs confirmation — call first</span><span><i className="r" /> Reported unavailable</span>
                    </div>
                  </>
                )}
                {data.hiddenWithoutLocation > 0 && <p className="small muted">{data.hiddenWithoutLocation} pharmacy listing(s) are not shown on the map because they have not set their location.</p>}
                {view === 'list' && <ResultList rows={rows} selected={selected} onSelect={setSelected} data={data} />}
              </div>
              {view === 'map' && (
                <aside className="stack-sm" aria-label="Pharmacy list">
                  <h2>{rows.length} pharmac{rows.length === 1 ? 'y' : 'ies'}</h2>
                  <ResultList rows={rows} selected={selected} onSelect={setSelected} data={data} compact />
                </aside>
              )}
            </div>
          )}

          {data && (
            <div className="card row between">
              <div><b>Still not found?</b> <span className="muted">Ask every verified pharmacy near you at once.</span></div>
              <div className="row">
                <Link className="btn btn-primary" to={`/sos?medicineId=${data.medicine.id}`}><Siren size={16} /> Post a Medicine SOS</Link>
                <Link className="btn btn-outline" to={`/mission?add=${data.medicine.id}`}><ListChecks size={16} /> Add to a mission</Link>
                <Link className="btn btn-outline" to={`/passport/${data.medicine.id}`}><BadgeCheck size={16} /> Trust passport</Link>
              </div>
            </div>
          )}
        </>
      )}
      {selectedRow && data && <Details row={selectedRow} medicineName={data.medicine.name} medicineId={data.medicine.id} onClose={() => setSelected(null)} />}
    </div>
  );
}

function ResultList({ rows, selected, onSelect, data, compact }: { rows: RadarRow[]; selected: string | null; onSelect: (id: string) => void; data: RadarResult; compact?: boolean }) {
  if (rows.length === 0) {
    return (
      <div className="card"><Empty icon={<Building2 size={24} />} title="No pharmacies match these filters">
        No pharmacy in range has reported <b>{data.medicine.name}</b> yet, or your filters hide them. Widen the distance, include all statuses, or post a Medicine SOS.</Empty></div>
    );
  }
  return (
    <ul className="plain stack-sm" style={{ maxHeight: compact ? 560 : undefined, overflow: compact ? 'auto' : undefined }}>
      {rows.map((r, i) => (
        <li key={r.pharmacy.id}>
          <button className="ph-row" aria-current={selected === r.pharmacy.id} onClick={() => onSelect(r.pharmacy.id)}>
            <span className={`ph-num ${r.color}`} aria-hidden="true">{i + 1}</span>
            <span className="grow stack-sm" style={{ gap: 4 }}>
              <span className="row between" style={{ gap: 6 }}><b>{r.pharmacy.name}</b><span className="muted small nowrap">{km(r.pharmacy.distanceKm)}</span></span>
              <span className="row" style={{ gap: 6 }}><StatusBadge color={r.color} label={r.label} />{r.pharmacy.isVerified && <span className="badge teal"><ShieldCheck size={12} /> Verified</span>}</span>
              <VerifiedAt iso={r.lastVerifiedAt} />
              {!compact && <span className="small muted"><MapPin size={12} style={{ verticalAlign: '-1px' }} /> {r.pharmacy.address}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
