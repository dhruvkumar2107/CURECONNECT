import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BellRing, CheckCircle2, Clock, MapPin, Phone, Radio, ShieldCheck, Siren, Truck, XCircle } from 'lucide-react';
import { api } from '../api';
import { LocationPicker, useLocation } from '../location';
import { MedicineSearch } from '../MedicineSearch';
import { RequireAuth } from '../session';
import type { Medicine, Sos, SosResponse } from '../types';
import { Callout, ConfirmModal, Empty, ErrorState, Field, Modal, PageHead, Skeletons, dateTime, km, rupees, timeAgo, useAction, useAsync } from '../ui';

const AVAIL = {
  available: { label: 'Available', cls: 'green' }, partial: { label: 'Partly available', cls: 'yellow' }, unavailable: { label: 'Not available', cls: 'red' },
} as const;
const STATUS = { open: ['Open — waiting for replies', 'blue'], fulfilled: ['Fulfilled', 'green'], cancelled: ['Cancelled', ''], expired: ['Expired', 'yellow'] } as const;

function timeLeft(iso: string, now: number) {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'expired';
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min left` : `${Math.floor(m / 60)} h ${m % 60} min left`;
}

function ResponseCard({ r, sos, onChoose, busy }: { r: SosResponse; sos: Sos; onChoose: (pharmacyId: string) => void; busy: boolean }) {
  const a = AVAIL[r.availability];
  return (
    <div className="card-flat stack-sm" style={{ borderColor: r.availability === 'available' ? '#bfe6d4' : undefined }}>
      <div className="row between">
        <div><b>{r.pharmacy?.name ?? r.pharmacyName}</b> {r.pharmacy?.verified && <span className="badge teal"><ShieldCheck size={12} /> Verified</span>}
          <div className="muted small">{r.pharmacy?.address}{r.distanceKm != null && ` · ${km(r.distanceKm)} away`}</div></div>
        <span className={`badge ${a.cls}`}>{a.label}</span>
      </div>
      {r.availability !== 'unavailable' && (
        <div className="row small" style={{ gap: 14 }}>
          <span><b>{rupees(r.price)}</b>{r.price != null && ' each'}</span>
          <span>Qty available: <b>{r.quantityAvailable}</b>{r.quantityAvailable < sos.quantity && <span className="muted"> (you asked for {sos.quantity})</span>}</span>
          {r.fulfilment && <span>{r.fulfilment === 'collection' ? 'Collect in store' : r.fulfilment === 'delivery' ? <><Truck size={13} /> Delivery</> : <>Collect or <Truck size={13} /> delivery</>}</span>}
          {r.etaMinutes != null && <span><Clock size={13} style={{ verticalAlign: '-2px' }} /> Ready in about {r.etaMinutes < 60 ? `${r.etaMinutes} min` : `${Math.round(r.etaMinutes / 60)} h`}</span>}
        </div>
      )}
      {r.note && <p className="small">“{r.note}”</p>}
      <div className="row between"><span className="tiny muted">Replied {timeAgo(r.updatedAt)}. Price and stock are the pharmacy’s statement — confirm when you call.</span>
        {r.availability !== 'unavailable' && sos.status === 'open' && (
          <div className="row">
            {r.pharmacy?.phone && <a className="btn btn-outline btn-sm" href={`tel:${r.pharmacy.phone.replace(/[^+\d]/g, '')}`}><Phone size={14} /> Call</a>}
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => onChoose(r.pharmacyId)}><CheckCircle2 size={14} /> Choose this pharmacy</button>
          </div>)}
      </div>
    </div>
  );
}

function SosCard({ sos, onChange, now }: { sos: Sos; onChange: () => void; now: number }) {
  const { busy, run } = useAction();
  const [confirm, setConfirm] = useState<'cancel' | 'fulfil' | null>(null);
  const [widen, setWiden] = useState(false);
  const [radius, setRadius] = useState(Math.min(50, sos.radiusKm + 5));
  const [st, tone] = STATUS[sos.status];
  const open = sos.status === 'open';
  const responders = sos.responses.filter((r) => r.availability !== 'unavailable').length;
  return (
    <article className="card stack" aria-label={`Request for ${sos.medicineName}`}>
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div>
          <h3>{sos.medicineName} <span className="muted" style={{ fontWeight: 500 }}>× {sos.quantity}</span></h3>
          <p className="muted small">{sos.dosage && `${sos.dosage} · `}Posted {timeAgo(sos.createdAt)} · {sos.location.label ?? 'chosen location'}</p>
        </div>
        <div className="stack-sm" style={{ alignItems: 'flex-end', gap: 4 }}>
          <span className={`badge ${tone}`}>{open && <Radio size={12} />} {st}</span>
          {open && <span className="small muted"><Clock size={12} style={{ verticalAlign: '-1px' }} /> {timeLeft(sos.expiresAt, now)}</span>}
        </div>
      </div>
      <p className="small muted">{sos.notifiedCount > 0 ? <>Sent to <b>{sos.notifiedCount}</b> verified pharmacy{sos.notifiedCount === 1 ? '' : 's'} within {sos.radiusKm} km.</> : <>No verified pharmacy was within {sos.radiusKm} km when you posted.</>}{sos.notes && <> Your note: “{sos.notes}”</>}</p>

      {sos.responses.length === 0 && open && (
        <Callout icon={<BellRing size={18} />}>{sos.notifiedCount > 0 ? 'Waiting for replies. Pharmacies were notified instantly — you’ll get a notification here as soon as one answers.' : 'Nobody has been notified yet. Widen the search to reach more verified pharmacies.'}</Callout>
      )}
      {sos.responses.length > 0 && <div className="stack-sm"><b className="small">{responders} offer{responders === 1 ? '' : 's'} · {sos.responses.length} repl{sos.responses.length === 1 ? 'y' : 'ies'}</b>
        {sos.responses.map((r) => <ResponseCard key={r.id} r={r} sos={sos} busy={busy} onChoose={(pid) => void run(async () => { await api.post(`/sos/${sos.id}/fulfil`, { pharmacyId: pid }); onChange(); }, 'Great — we told the pharmacy to keep it ready.')} />)}</div>}

      {open && (
        <div className="row">
          <button className="btn btn-outline btn-sm" onClick={() => setConfirm('fulfil')}><CheckCircle2 size={15} /> I found it elsewhere</button>
          {sos.radiusKm < 50 && <button className="btn btn-outline btn-sm" onClick={() => setWiden(true)}><MapPin size={15} /> Widen search</button>}
          <button className="btn btn-danger btn-sm" onClick={() => setConfirm('cancel')}><XCircle size={15} /> Cancel request</button>
        </div>
      )}
      {!open && sos.closedAt && <p className="tiny muted">Closed {dateTime(sos.closedAt)}.</p>}

      {confirm === 'cancel' && <ConfirmModal title="Cancel this request?" confirmLabel="Cancel request" danger busy={busy} onClose={() => setConfirm(null)}
        onConfirm={() => void run(async () => { await api.post(`/sos/${sos.id}/cancel`); setConfirm(null); onChange(); }, 'Request cancelled.')}>Pharmacies will be told you no longer need it.</ConfirmModal>}
      {confirm === 'fulfil' && <ConfirmModal title="Close this request?" confirmLabel="Yes, I found it" busy={busy} onClose={() => setConfirm(null)}
        onConfirm={() => void run(async () => { await api.post(`/sos/${sos.id}/fulfil`, {}); setConfirm(null); onChange(); }, 'Glad you found it!')}>We’ll mark the request fulfilled.</ConfirmModal>}
      {widen && (
        <Modal title="Widen your search" onClose={() => setWiden(false)} footer={<><button className="btn btn-outline" onClick={() => setWiden(false)}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || radius <= sos.radiusKm} onClick={() => void run(async () => { await api.post(`/sos/${sos.id}/widen`, { radiusKm: radius }); setWiden(false); onChange(); }, 'More pharmacies were notified.')}>Notify pharmacies within {radius} km</button></>}>
          <label className="field"><span>Radius: <b>{radius} km</b> (currently {sos.radiusKm} km)</span><input type="range" min={sos.radiusKm + 1} max={50} value={radius} onChange={(e) => setRadius(Number(e.target.value))} /></label>
        </Modal>
      )}
    </article>
  );
}

function Composer({ onCreated }: { onCreated: () => void }) {
  const [params] = useSearchParams();
  const { loc, setLoc } = useLocation();
  const { busy, run } = useAction();
  const [med, setMed] = useState<Medicine | null>(null);
  const [name, setName] = useState(params.get('name') ?? '');
  const [freeText, setFreeText] = useState(!!params.get('name'));
  const [dosage, setDosage] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [radius, setRadius] = useState(10);
  const [hours, setHours] = useState(24);
  const [notes, setNotes] = useState('');
  const [rx, setRx] = useState(false);
  const [pickLoc, setPickLoc] = useState(!loc);

  const preset = params.get('medicineId');
  useEffect(() => {
    if (!preset) return;
    void api.get<{ medicines: Medicine[] }>(`/medicines?ids=${encodeURIComponent(preset)}`).then((r) => { if (r.medicines[0]) { setMed(r.medicines[0]); setRx(r.medicines[0].requiresPrescription); } }).catch(() => undefined);
  }, [preset]);

  const ready = (med || (freeText && name.trim().length >= 2)) && loc && quantity >= 1;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || !loc) return;
    const r = await run(() => api.post('/sos', {
      medicineId: med?.id, medicineName: med?.name ?? name.trim(), dosage: dosage || undefined, quantity, location: loc, radiusKm: radius, expiresInHours: hours, notes: notes || undefined, needsPrescription: rx,
    }), 'Medicine SOS sent to nearby verified pharmacies.');
    if (r) { setMed(null); setName(''); setDosage(''); setNotes(''); setQuantity(1); onCreated(); }
  };

  return (
    <form className="card stack" onSubmit={submit} aria-label="New Medicine SOS">
      <div><h2><Siren size={18} style={{ verticalAlign: '-3px', color: '#b0261c' }} /> Post a Medicine SOS</h2>
        <p className="muted small">Verified pharmacies within your chosen distance are alerted immediately and can reply with availability, price and pickup time.</p></div>

      {!freeText ? (
        <div className="stack-sm">
          <span className="small" style={{ fontWeight: 600 }}>Medicine</span>
          {med ? (
            <div className="card-flat row between"><div><b>{med.name}</b> <span className="muted small">{med.genericName}</span></div><button type="button" className="btn btn-ghost btn-sm" onClick={() => setMed(null)}>Change</button></div>
          ) : <MedicineSearch large={false} onPick={(m) => { setMed(m); setRx(m.requiresPrescription); }} placeholder="Search the catalogue…" />}
          <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => { setFreeText(true); setMed(null); }}>My medicine isn’t in the list</button>
        </div>
      ) : (
        <Field label="Medicine name" hint="Type the name exactly as on the pack or prescription."><input type="text" required minLength={2} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      )}
      {freeText && <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setFreeText(false)}>Search the catalogue instead</button>}

      <div className="form-grid">
        <Field label="Dosage / strength"><input type="text" maxLength={80} value={dosage} onChange={(e) => setDosage(e.target.value)} placeholder="e.g. 500 mg tablets" /></Field>
        <Field label="Quantity needed"><input type="number" min={1} max={9999} required value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} /></Field>
        <Field label="How far should we ask?"><select value={radius} onChange={(e) => setRadius(Number(e.target.value))}>{[3, 5, 10, 20, 30, 50].map((r) => <option key={r} value={r}>Within {r} km</option>)}</select></Field>
        <Field label="Keep request open for"><select value={hours} onChange={(e) => setHours(Number(e.target.value))}>{[3, 6, 12, 24, 48, 72].map((h) => <option key={h} value={h}>{h} hours</option>)}</select></Field>
        <Field label="Note for pharmacies (optional)" className="full"><input type="text" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Brand doesn’t matter, generic is fine" /></Field>
      </div>
      <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={rx} onChange={(e) => setRx(e.target.checked)} /> I have a valid prescription for this medicine</label>

      <div className="stack-sm">
        <span className="small" style={{ fontWeight: 600 }}>Your location</span>
        {loc && !pickLoc ? (
          <div className="card-flat row between"><span><MapPin size={14} style={{ verticalAlign: '-2px' }} /> {loc.label ?? `${loc.lat}, ${loc.lng}`}</span><button type="button" className="btn btn-ghost btn-sm" onClick={() => setPickLoc(true)}>Change</button></div>
        ) : <LocationPicker value={loc} onChange={(l) => { setLoc(l); setPickLoc(false); }} height="sm" />}
        <p className="tiny muted">Pharmacies see only your first name and how far away you are — never your exact position or contact details. You contact them.</p>
      </div>
      <button className="btn btn-primary btn-lg" disabled={!ready || busy}>{busy ? 'Sending…' : 'Send to nearby pharmacies'}</button>
      <p className="tiny muted">If this is a medical emergency, call <b>112</b> instead of waiting for replies.</p>
    </form>
  );
}

function SosBody() {
  const list = useAsync(() => api.get<{ requests: Sos[] }>('/sos'), []);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30000); return () => window.clearInterval(t); }, []);
  const reload = list.reload;
  useEffect(() => {
    const h = () => void reload(true);
    window.addEventListener('care:notification', h);
    return () => window.removeEventListener('care:notification', h);
  }, [reload]);
  const anyOpen = list.data?.requests.some((r) => r.status === 'open');
  useEffect(() => {
    if (!anyOpen) return undefined;
    const t = window.setInterval(() => void reload(true), 30000);
    return () => window.clearInterval(t);
  }, [anyOpen, reload]);

  const open = useMemo(() => list.data?.requests.filter((r) => r.status === 'open') ?? [], [list.data]);
  const past = useMemo(() => list.data?.requests.filter((r) => r.status !== 'open') ?? [], [list.data]);
  return (
    <div className="split">
      <div className="stack">
        <h2>Your requests</h2>
        {list.loading && !list.data && <Skeletons n={2} h={130} />}
        {list.error && <ErrorState message={list.error} onRetry={() => void list.reload()} />}
        {list.data && open.length === 0 && <div className="card"><Empty icon={<Siren size={24} />} title="No open requests">When you can’t find a medicine, post a request and verified pharmacies nearby will reply here.</Empty></div>}
        {open.map((s) => <SosCard key={s.id} sos={s} now={now} onChange={() => void reload(true)} />)}
        {past.length > 0 && (
          <details className="stack"><summary style={{ cursor: 'pointer', fontWeight: 650 }}>Request history ({past.length})</summary>
            <div className="stack" style={{ marginTop: 12 }}>{past.map((s) => <SosCard key={s.id} sos={s} now={now} onChange={() => void reload(true)} />)}</div></details>
        )}
      </div>
      <div className="sticky-col"><Composer onCreated={() => void reload(true)} /></div>
    </div>
  );
}

export function SosPage() {
  return (
    <div className="stack">
      <PageHead title="Medicine SOS">Can’t find a medicine? Broadcast one request to verified pharmacies near you and compare their answers.</PageHead>
      <RequireAuth role="user" reason="Sign in so pharmacies can reply to you and you can track your requests.">
        <SosBody />
      </RequireAuth>
    </div>
  );
}
