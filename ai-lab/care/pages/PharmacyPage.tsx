import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BarChart3, Boxes, CheckCircle2, ClipboardCheck, Clock, Download, FileUp, Inbox, MapPin, PackageCheck, PackageX, Plus, Send, ShieldAlert, ShieldCheck, Siren, Store, Trash2 } from 'lucide-react';
import { api } from '../api';
import { StackedDaily } from '../charts';
import { LocationPicker } from '../location';
import { MedicineSearch } from '../MedicineSearch';
import { RequireAuth } from '../session';
import type { LatLng, Medicine, PharmacyAnalytics, PharmacyProfile, SosInboxItem, StockRecord } from '../types';
import { Callout, ConfirmModal, Empty, ErrorState, Field, Modal, PageHead, Skeletons, StatusBadge, VerifiedAt, dateOnly, dateTime, km, rupees, timeAgo, today, useAction, useAsync, useToast } from '../ui';

const TABS = [
  { id: 'overview', label: 'Overview', icon: Store }, { id: 'sos', label: 'SOS requests', icon: Siren }, { id: 'inventory', label: 'Inventory', icon: Boxes },
  { id: 'analytics', label: 'Trends', icon: BarChart3 }, { id: 'profile', label: 'Profile & verification', icon: ShieldCheck },
] as const;
type TabId = (typeof TABS)[number]['id'];

// ── Verification banner ───────────────────────────────────────────────────
function VerificationBanner({ p, onSubmit, busy }: { p: PharmacyProfile; onSubmit: () => void; busy: boolean }) {
  const steps = [
    { ok: !!p.licenseNumber, label: 'Enter your drug licence number' }, { ok: p.documents.some((d) => d.kind === 'license'), label: 'Upload a photo or PDF of your licence' }, { ok: p.locationConfirmed, label: 'Set your pharmacy’s location on the map' },
  ];
  if (p.verificationStatus === 'verified') return <Callout kind="ok" icon={<ShieldCheck size={18} />}><b>Your pharmacy is verified</b>{p.verifiedAt && ` (${dateOnly(p.verifiedAt)})`}. Your stock can show as confirmed and you can answer Medicine SOS requests.</Callout>;
  if (p.verificationStatus === 'pending') return <Callout kind="warn" icon={<Clock size={18} />}><b>Under review.</b> A CureConnect administrator is checking your documents. You’ll be notified here. Until then you can update stock, but it shows as “needs confirmation”.</Callout>;
  if (p.verificationStatus === 'suspended') return <Callout kind="danger"><b>Your pharmacy is suspended.</b> {p.reviewNote}</Callout>;
  return (
    <div className="card stack" style={{ borderColor: '#f1d58a' }}>
      <div className="row"><ShieldAlert size={20} color="#8a5a00" /><div><h2>Get verified to unlock Medicine SOS</h2><p className="muted small">Until you’re verified, customers see your stock as “needs confirmation” and you can’t answer SOS requests.</p></div></div>
      {p.verificationStatus === 'rejected' && <Callout kind="danger"><b>Changes needed:</b> {p.reviewNote}</Callout>}
      <ul className="plain stack-sm">{steps.map((s) => <li key={s.label} className="row">{s.ok ? <CheckCircle2 size={18} color="#0f7a55" /> : <span className="dot" style={{ color: '#b9c6d4', width: 14, height: 14 }} />}<span style={{ textDecoration: s.ok ? 'line-through' : undefined, color: s.ok ? '#5d7186' : undefined }}>{s.label}</span></li>)}</ul>
      <div className="row"><Link className="btn btn-outline" to="/pharmacy/profile">Open profile</Link><button className="btn btn-primary" disabled={!p.canSubmit || busy} onClick={onSubmit}><Send size={15} /> Submit for review</button></div>
    </div>
  );
}

// ── Overview ──────────────────────────────────────────────────────────────
function Overview({ profile, reloadProfile }: { profile: PharmacyProfile; reloadProfile: () => void }) {
  const inbox = useAsync(() => api.get<{ requests: SosInboxItem[] }>('/pharmacy/sos'), []);
  const inv = useAsync(() => api.get<{ items: StockRecord[]; legacyUnverified: unknown[] }>('/pharmacy/inventory'), []);
  const { busy, run } = useAction();
  const waiting = inbox.data?.requests.filter((r) => r.status === 'open' && !r.myResponse) ?? [];
  const items = inv.data?.items ?? [];
  const stale = items.filter((i) => Date.now() - Date.parse(i.lastVerifiedAt) > 24 * 3600e3).length;
  return (
    <div className="stack">
      <VerificationBanner p={profile} busy={busy} onSubmit={() => void run(async () => { await api.post('/pharmacy/submit'); reloadProfile(); }, 'Submitted for review.')} />
      <div className="grid grid-4">
        <Link to="/pharmacy/sos" className="card stat" style={{ color: 'inherit', textDecoration: 'none' }}><b style={{ color: waiting.length ? '#b0261c' : undefined }}>{waiting.length}</b><span>SOS requests waiting for you</span></Link>
        <Link to="/pharmacy/inventory" className="card stat" style={{ color: 'inherit', textDecoration: 'none' }}><b>{items.length}</b><span>medicines you track</span></Link>
        <div className="card stat"><b style={{ color: stale ? '#8a5a00' : undefined }}>{stale}</b><span>need re-checking (older than 24 h)</span></div>
        <div className="card stat"><b>{items.filter((i) => i.status === 'unavailable').length}</b><span>currently marked unavailable</span></div>
      </div>
      <div className="card stack">
        <h2>Quick actions</h2>
        <div className="row">
          <button className="btn btn-primary btn-lg" disabled={busy || items.length === 0} onClick={() => void run(async () => { const r = await api.post<{ confirmed: number }>('/pharmacy/inventory/confirm', {}); inv.reload(true); return r; }, 'Stock confirmed — customers will see it as freshly verified.')}><ClipboardCheck size={18} /> I checked my shelves — confirm all stock</button>
          <Link className="btn btn-outline btn-lg" to="/pharmacy/inventory"><Plus size={18} /> Add or update stock</Link>
        </div>
        <p className="small muted">Customers only see green “recently verified” when you’ve confirmed stock within 24 hours. A quick daily confirmation keeps you at the top.</p>
      </div>
      {inbox.error && <ErrorState message={inbox.error} />}
    </div>
  );
}

// ── SOS inbox ─────────────────────────────────────────────────────────────
function RespondModal({ req, profile, onClose, onSaved }: { req: SosInboxItem; profile: PharmacyProfile; onClose: () => void; onSaved: () => void }) {
  const { busy, run } = useAction();
  const prev = req.myResponse;
  const [f, setF] = useState({ availability: prev?.availability ?? 'available', price: prev?.price ?? ('' as number | ''), qty: prev?.quantityAvailable ?? req.quantity, fulfilment: prev?.fulfilment ?? 'collection', eta: prev?.etaMinutes ?? 30, note: prev?.note ?? '' });
  const no = f.availability === 'unavailable';
  return (
    <Modal title={`Reply: ${req.medicineName}`} onClose={onClose} wide>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        const body = no ? { availability: 'unavailable', note: f.note || undefined } : { availability: f.availability, price: f.price === '' ? undefined : f.price, quantityAvailable: f.qty, fulfilment: f.fulfilment, etaMinutes: f.eta, note: f.note || undefined };
        const r = await run(() => api.post(`/pharmacy/sos/${req.id}/respond`, body), prev ? 'Reply updated.' : 'Reply sent to the customer.');
        if (r) { onSaved(); onClose(); }
      }}>
        <div className="callout"><Siren size={18} /><div><b>{req.medicineName}</b> × {req.quantity}{req.dosage && ` · ${req.dosage}`} · {req.requesterName} is {req.distanceKm != null ? km(req.distanceKm) : 'nearby'} away{req.needsPrescription && ' · has a prescription'}.{req.notes && <> Note: “{req.notes}”</>}</div></div>
        <fieldset className="row" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Do you have it?</legend>
          {([['available', 'Yes, I have it'], ['partial', 'Only some'], ['unavailable', 'No, sorry']] as const).map(([v, l]) => (
            <label key={v} className="chip" aria-pressed={f.availability === v} style={{ cursor: 'pointer' }}><input type="radio" name="avail" checked={f.availability === v} onChange={() => setF({ ...f, availability: v })} /> {l}</label>))}
        </fieldset>
        {!no && (
          <div className="form-grid">
            <Field label="Price per unit (₹)"><input type="number" min={0} step="0.01" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value === '' ? '' : Number(e.target.value) })} /></Field>
            <Field label="How many can you give?"><input type="number" min={1} required value={f.qty} onChange={(e) => setF({ ...f, qty: Number(e.target.value) })} /></Field>
            <Field label="How will they get it?"><select value={f.fulfilment} onChange={(e) => setF({ ...f, fulfilment: e.target.value as typeof f.fulfilment })}>
              <option value="collection">Collect from my store</option><option value="delivery" disabled={!profile.delivery.offered}>Home delivery{profile.delivery.offered ? '' : ' (turn on in profile)'}</option><option value="both" disabled={!profile.delivery.offered}>Either</option></select></Field>
            <Field label="Ready in"><select value={f.eta} onChange={(e) => setF({ ...f, eta: Number(e.target.value) })}>{[[0, 'Right now'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [1440, 'Tomorrow']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          </div>
        )}
        <Field label="Message (optional)"><input type="text" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Please bring the prescription" /></Field>
        <div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button><button className="btn btn-primary btn-lg" disabled={busy}>{prev ? 'Update reply' : 'Send reply'}</button></div>
      </form>
    </Modal>
  );
}

function SosInbox({ profile }: { profile: PharmacyProfile }) {
  const inbox = useAsync(() => api.get<{ requests: SosInboxItem[] }>('/pharmacy/sos'), []);
  const [reply, setReply] = useState<SosInboxItem | null>(null);
  const reload = inbox.reload;
  useEffect(() => { const h = () => void reload(true); window.addEventListener('care:notification', h); return () => window.removeEventListener('care:notification', h); }, [reload]);
  const verified = profile.verificationStatus === 'verified';
  const open = inbox.data?.requests.filter((r) => r.status === 'open') ?? [];
  const closed = inbox.data?.requests.filter((r) => r.status !== 'open') ?? [];
  const Card = ({ r }: { r: SosInboxItem }) => (
    <article className="card stack-sm">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div><h3>{r.medicineName} <span className="muted" style={{ fontWeight: 500 }}>× {r.quantity}</span></h3><p className="muted small">{[r.dosage, r.distanceKm != null && `${km(r.distanceKm)} away`, r.areaLabel, `posted ${timeAgo(r.createdAt)}`].filter(Boolean).join(' · ')}</p></div>
        <span className={`badge ${r.status === 'open' ? 'blue' : r.status === 'fulfilled' ? 'green' : ''}`}>{r.status === 'open' ? 'Open' : r.status[0].toUpperCase() + r.status.slice(1)}</span>
      </div>
      {r.notes && <p className="small">Customer note: “{r.notes}”</p>}
      {r.needsPrescription && <span className="badge blue" style={{ alignSelf: 'flex-start' }}>Customer has a prescription</span>}
      {r.myResponse && <p className="small"><b>Your reply:</b> {r.myResponse.availability === 'unavailable' ? 'Not available' : `${r.myResponse.availability === 'partial' ? 'Partly available' : 'Available'}${r.myResponse.price != null ? ` at ${rupees(r.myResponse.price)} each` : ''}`} ({timeAgo(r.myResponse.updatedAt)})</p>}
      {r.status === 'open' && <div className="row"><button className="btn btn-primary" disabled={!verified} onClick={() => setReply(r)}>{r.myResponse ? 'Update my reply' : 'Reply to customer'}</button>{!verified && <span className="small muted">Verification required to reply.</span>}<span className="small muted right">Expires {timeAgo(r.expiresAt).replace(' ago', ' (past)')}</span></div>}
    </article>
  );
  return (
    <div className="stack">
      {!verified && <Callout kind="warn">You can see requests near you, but only verified pharmacies can reply. <Link to="/pharmacy/profile">Finish verification</Link></Callout>}
      {inbox.loading && !inbox.data && <Skeletons n={2} h={110} />}
      {inbox.error && <ErrorState message={inbox.error} onRetry={() => void inbox.reload()} />}
      {inbox.data && open.length === 0 && <div className="card"><Empty icon={<Inbox size={24} />} title="No open requests right now">When a customer near you can’t find a medicine, the request appears here instantly and you’ll get a notification.</Empty></div>}
      {open.map((r) => <Card key={r.id} r={r} />)}
      {closed.length > 0 && <details className="stack"><summary style={{ cursor: 'pointer', fontWeight: 650 }}>Past requests ({closed.length})</summary><div className="stack" style={{ marginTop: 12 }}>{closed.map((r) => <Card key={r.id} r={r} />)}</div></details>}
      {reply && <RespondModal req={reply} profile={profile} onClose={() => setReply(null)} onSaved={() => void reload(true)} />}
    </div>
  );
}

// ── Inventory ─────────────────────────────────────────────────────────────
interface StockDraft { medicineId: string; name: string; status: 'available' | 'low' | 'unavailable'; quantity: number | ''; price: number | ''; batchNumber: string; manufacturer: string; expiryDate: string }
const draftFrom = (r: StockRecord): StockDraft => ({ medicineId: r.medicineId, name: r.medicineName, status: r.status, quantity: r.quantity ?? '', price: r.price ?? '', batchNumber: r.batchNumber ?? '', manufacturer: r.manufacturer ?? '', expiryDate: r.expiryDate ?? '' });

function StockModal({ d: initial, onClose, onSaved }: { d: StockDraft; onClose: () => void; onSaved: () => void }) {
  const { busy, run } = useAction();
  const [d, setD] = useState(initial);
  const out = d.status === 'unavailable';
  return (
    <Modal title={`Update ${d.name}`} wide onClose={onClose}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        const body = { status: d.status, quantity: out ? 0 : d.quantity === '' ? undefined : d.quantity, price: out || d.price === '' ? undefined : d.price, batchNumber: out ? undefined : d.batchNumber || undefined, manufacturer: out ? undefined : d.manufacturer || undefined, expiryDate: out ? undefined : d.expiryDate || undefined };
        const r = await run(() => api.put(`/pharmacy/inventory/${d.medicineId}`, body), 'Stock saved and verified just now.');
        if (r) { onSaved(); onClose(); }
      }}>
        <fieldset className="row" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small" style={{ fontWeight: 600, marginBottom: 6 }}>What is the stock right now?</legend>
          {([['available', 'In stock', PackageCheck], ['low', 'Running low', PackageCheck], ['unavailable', 'Out of stock', PackageX]] as const).map(([v, l, I]) => (
            <label key={v} className="chip" aria-pressed={d.status === v} style={{ cursor: 'pointer', padding: '10px 16px' }}><input type="radio" name="status" checked={d.status === v} onChange={() => setD({ ...d, status: v })} /> <I size={15} /> {l}</label>))}
        </fieldset>
        {!out && (
          <>
            <div className="form-grid">
              <Field label="Quantity in stock"><input type="number" min={1} value={d.quantity} onChange={(e) => setD({ ...d, quantity: e.target.value === '' ? '' : Number(e.target.value) })} /></Field>
              <Field label="Your price (₹ per unit)"><input type="number" min={0} step="0.01" value={d.price} onChange={(e) => setD({ ...d, price: e.target.value === '' ? '' : Number(e.target.value) })} /></Field>
            </div>
            <div className="form-grid">
              <Field label="Batch number" hint="Shown to customers as supplied by you."><input type="text" maxLength={60} value={d.batchNumber} onChange={(e) => setD({ ...d, batchNumber: e.target.value })} /></Field>
              <Field label="Expiry date"><input type="date" min={today()} value={d.expiryDate} onChange={(e) => setD({ ...d, expiryDate: e.target.value })} /></Field>
              <Field label="Manufacturer"><input type="text" maxLength={120} value={d.manufacturer} onChange={(e) => setD({ ...d, manufacturer: e.target.value })} /></Field>
            </div>
          </>
        )}
        <p className="tiny muted">Saving marks this stock as verified now. Batch, expiry and manufacturer are shown to customers as information provided by you.</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button><button className="btn btn-primary btn-lg" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function Inventory() {
  const inv = useAsync(() => api.get<{ items: StockRecord[]; legacyUnverified: { medicineId: string; medicineName: string; quantity: number; price: number | null; expiryDate: string | null }[] }>('/pharmacy/inventory'), []);
  const { busy, run } = useAction();
  const [edit, setEdit] = useState<StockDraft | null>(null);
  const [filter, setFilter] = useState('');
  const [confirmAll, setConfirmAll] = useState(false);
  const [remove, setRemove] = useState<StockRecord | null>(null);
  const items = useMemo(() => (inv.data?.items ?? []).filter((i) => i.medicineName.toLowerCase().includes(filter.toLowerCase())), [inv.data, filter]);
  const blank = (m: Medicine): StockDraft => ({ medicineId: m.id, name: m.name, status: 'available', quantity: '', price: m.catalogPrice ?? '', batchNumber: '', manufacturer: '', expiryDate: '' });
  return (
    <div className="stack">
      <div className="card stack">
        <div className="row between">
          <div className="grow" style={{ minWidth: 260, maxWidth: 460 }}><MedicineSearch large={false} clearOnPick onPick={(m) => setEdit(blank(m))} placeholder="Add a medicine to your stock list…" /></div>
          <button className="btn btn-primary" disabled={!inv.data?.items.length} onClick={() => setConfirmAll(true)}><ClipboardCheck size={16} /> Confirm all stock</button>
        </div>
        <p className="small muted">Every change is saved with the time you made it. Customers see how recently you verified each item — never confirm stock you haven’t checked.</p>
      </div>

      {inv.loading && !inv.data && <Skeletons n={4} h={50} />}
      {inv.error && <ErrorState message={inv.error} onRetry={() => void inv.reload()} />}
      {inv.data && inv.data.items.length === 0 && <div className="card"><Empty icon={<Boxes size={24} />} title="Your stock list is empty">Search for a medicine above and tell us whether it’s in stock. Customers nearby will see it on the radar.</Empty></div>}

      {inv.data && inv.data.items.length > 0 && (
        <div className="card stack">
          <input type="search" placeholder="Filter your stock…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter your stock" style={{ maxWidth: 320 }} />
          <div className="table-wrap"><table>
            <thead><tr><th>Medicine</th><th>Status</th><th>Qty</th><th>Price</th><th>Batch / expiry</th><th>Last verified</th><th /></tr></thead>
            <tbody>{items.map((r) => (
              <tr key={r.medicineId}>
                <td><b>{r.medicineName}</b><div className="tiny muted">{r.genericName}</div></td>
                <td><StatusBadge color={r.classification.color} label={r.classification.color === 'green' ? (r.status === 'low' ? 'Low stock' : 'In stock') : r.classification.color === 'red' ? 'Out of stock' : 'Re-check needed'} /></td>
                <td>{r.quantity ?? '—'}</td><td>{rupees(r.price)}</td>
                <td className="small">{r.batchNumber ?? '—'}{r.expiryDate && <div className="muted">exp. {dateOnly(r.expiryDate)}</div>}</td>
                <td><VerifiedAt iso={r.lastVerifiedAt} /></td>
                <td><div className="row" style={{ flexWrap: 'nowrap' }}>
                  {r.status !== 'unavailable' ? <button className="btn btn-outline btn-sm nowrap" disabled={busy} onClick={() => void run(async () => { await api.put(`/pharmacy/inventory/${r.medicineId}`, { status: 'unavailable', quantity: 0 }); inv.reload(true); }, `${r.medicineName} marked out of stock.`)}>Out of stock</button>
                    : <button className="btn btn-outline btn-sm nowrap" onClick={() => setEdit(draftFrom({ ...r, status: 'available' }))}>Back in stock</button>}
                  <button className="btn btn-primary btn-sm" onClick={() => setEdit(draftFrom(r))}>Update</button>
                  <button className="icon-btn" aria-label={`Remove ${r.medicineName}`} onClick={() => setRemove(r)}><Trash2 size={15} /></button></div></td>
              </tr>))}</tbody></table></div>
        </div>
      )}

      {inv.data && inv.data.legacyUnverified.length > 0 && (
        <div className="card stack">
          <h2>From your older catalogue listing</h2>
          <p className="muted small">These entries were imported earlier and have <b>never been verified</b>, so customers see them as “needs confirmation”. Check your shelf and verify each one.</p>
          <div className="table-wrap"><table><thead><tr><th>Medicine</th><th>Listed qty</th><th /></tr></thead><tbody>
            {inv.data.legacyUnverified.slice(0, 30).map((l) => <tr key={l.medicineId}><td><b>{l.medicineName}</b></td><td>{l.quantity}</td>
              <td><button className="btn btn-outline btn-sm" onClick={() => setEdit({ medicineId: l.medicineId, name: l.medicineName, status: l.quantity > 0 ? 'available' : 'unavailable', quantity: l.quantity > 0 ? l.quantity : '', price: l.price ?? '', batchNumber: '', manufacturer: '', expiryDate: l.expiryDate && l.expiryDate >= today() ? l.expiryDate : '' })}>Verify now</button></td></tr>)}
          </tbody></table></div>
        </div>
      )}

      {edit && <StockModal d={edit} onClose={() => setEdit(null)} onSaved={() => void inv.reload(true)} />}
      {confirmAll && <ConfirmModal title="Confirm all stock?" confirmLabel="Yes, I checked" busy={busy} onClose={() => setConfirmAll(false)}
        onConfirm={() => void run(async () => { await api.post('/pharmacy/inventory/confirm', {}); setConfirmAll(false); inv.reload(true); }, 'All stock confirmed just now.')}>
        This tells customers that every item on this list is still as you recorded it, as of right now. Only confirm if you’ve checked.</ConfirmModal>}
      {remove && <ConfirmModal title={`Remove ${remove.medicineName}?`} confirmLabel="Remove" danger busy={busy} onClose={() => setRemove(null)}
        onConfirm={() => void run(async () => { await api.del(`/pharmacy/inventory/${remove.medicineId}`); setRemove(null); inv.reload(true); }, 'Removed from your stock list.')}>It will stop showing for this medicine. Your history is kept for trend analysis.</ConfirmModal>}
    </div>
  );
}

// ── Trends ────────────────────────────────────────────────────────────────
function Analytics() {
  const a = useAsync(() => api.get<{ analytics: PharmacyAnalytics }>('/pharmacy/analytics'), []);
  const x = a.data?.analytics;
  if (a.loading && !x) return <Skeletons n={3} h={100} />;
  if (a.error) return <ErrorState message={a.error} onRetry={() => void a.reload()} />;
  if (!x) return null;
  if (!x.hasHistory) return <div className="card"><Empty icon={<BarChart3 size={24} />} title="No history yet">Trends are built from your stock updates. Update your inventory for a few days and they’ll appear here.</Empty></div>;
  return (
    <div className="stack">
      <div className="grid grid-4">
        <div className="card stat"><b>{x.totals.tracked}</b><span>medicines tracked</span></div><div className="card stat"><b>{x.totals.available}</b><span>in stock</span></div>
        <div className="card stat"><b>{x.totals.unavailable}</b><span>unavailable</span></div><div className="card stat"><b>{x.totals.needingReverification}</b><span>need re-verification</span></div>
      </div>
      <div className="card stack-sm"><h2>Your stock over the last 30 days</h2>
        <StackedDaily data={x.daily} label="Daily count of your medicines in stock versus unavailable" />
        <div className="map-legend"><span><i className="g" /> In stock</span><span><i className="r" /> Unavailable</span><span className="muted">{x.reportsLast30Days} updates in 30 days. Days without updates show nothing.</span></div></div>
      <div className="card stack-sm"><h2>Medicines that run out most</h2>
        <div className="table-wrap"><table><thead><tr><th>Medicine</th><th>Updates</th><th>Availability</th><th>Stock-outs</th><th /></tr></thead><tbody>
          {x.perMedicine.map((m) => <tr key={m.id}><td><b>{m.name}</b></td><td>{m.reports}</td><td>{m.availabilityRate != null ? `${m.availabilityRate}%` : '—'}</td><td>{m.outages}</td><td>{m.currentlyOut && <span className="badge red">Out now</span>}</td></tr>)}</tbody></table></div></div>
    </div>
  );
}

// ── Profile & verification ────────────────────────────────────────────────
function Profile({ profile, reload }: { profile: PharmacyProfile; reload: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction();
  const [f, setF] = useState({ name: profile.name, address: profile.address, phone: profile.phone, hours: profile.hours, licenseNumber: profile.licenseNumber, delivery: profile.delivery.offered, radius: profile.delivery.radiusKm || 3 });
  const [loc, setLoc] = useState<LatLng | null>(profile.location);
  const [kind, setKind] = useState('license');
  const [del, setDel] = useState<string | null>(null);
  const [confirmLoc, setConfirmLoc] = useState(false);
  const wasVerified = profile.verificationStatus === 'verified' || profile.verificationStatus === 'pending';
  const locChanged = !!loc && (!profile.location || Math.abs(profile.location.lat - loc.lat) > 1e-4 || Math.abs(profile.location.lng - loc.lng) > 1e-4);
  const licChanged = !!profile.licenseNumber && f.licenseNumber !== profile.licenseNumber;

  const save = async () => {
    const body = { name: f.name, address: f.address, phone: f.phone, hours: f.hours, licenseNumber: f.licenseNumber || undefined, delivery: { offered: f.delivery, radiusKm: f.radius }, ...(loc && locChanged ? { location: loc } : {}) };
    const r = await run(() => api.put('/pharmacy/profile', body), 'Profile saved.');
    if (r) reload();
  };
  return (
    <div className="stack">
      <VerificationBanner p={profile} busy={busy} onSubmit={() => void run(async () => { await api.post('/pharmacy/submit'); reload(); }, 'Submitted for review.')} />
      <div className="card stack">
        <h2>Pharmacy details</h2>
        <div className="form-grid">
          <Field label="Pharmacy name"><input type="text" value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Phone number"><input type="tel" value={f.phone} maxLength={24} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Address" className="full"><input type="text" value={f.address} maxLength={240} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
          <Field label="Opening hours"><input type="text" value={f.hours} maxLength={120} onChange={(e) => setF({ ...f, hours: e.target.value })} placeholder="e.g. 8am – 10pm daily" /></Field>
          <Field label="Drug licence number"><input type="text" value={f.licenseNumber} maxLength={60} onChange={(e) => setF({ ...f, licenseNumber: e.target.value })} /></Field>
        </div>
        <div className="row"><label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={f.delivery} onChange={(e) => setF({ ...f, delivery: e.target.checked })} /> I offer home delivery</label>
          {f.delivery && <label className="row small" style={{ gap: 8 }}>within <input type="number" min={0.5} max={50} step={0.5} value={f.radius} onChange={(e) => setF({ ...f, radius: Number(e.target.value) })} style={{ width: 90 }} /> km</label>}</div>

        <div className="stack-sm"><h3><MapPin size={16} style={{ verticalAlign: '-2px' }} /> Where is your pharmacy?</h3>
          <p className="small muted">{profile.locationConfirmed ? 'Your location is set. Move the pin if it’s wrong.' : 'Customers near you can only find you once you set this. Search for your street or tap your shop on the map.'}</p>
          <LocationPicker value={loc} onChange={setLoc} height="md" /></div>

        {wasVerified && (locChanged || licChanged) && <Callout kind="warn">Changing your {[locChanged && 'map location', licChanged && 'licence number'].filter(Boolean).join(' or ')} sends your pharmacy back to <b>review</b>. You won’t be able to reply to SOS requests until it’s approved again.</Callout>}
        <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn btn-primary btn-lg" disabled={busy} onClick={() => (wasVerified && (locChanged || licChanged) ? setConfirmLoc(true) : void save())}>Save changes</button></div>
      </div>

      <div className="card stack">
        <div><h2>Verification documents</h2><p className="muted small">Upload your drug licence (and any registration certificate). Documents are encrypted, only you and CureConnect reviewers can open them, and each opening is logged.</p></div>
        {profile.documents.length === 0 && <p className="small muted">No documents uploaded yet.</p>}
        {profile.documents.map((d) => (
          <div key={d.id} className="row between card-flat"><div><b>{d.name}</b> <span className="badge">{d.kind === 'license' ? 'Licence' : d.kind === 'registration' ? 'Registration' : 'Other'}</span><div className="tiny muted">{(d.size / 1024).toFixed(0)} KB · uploaded {dateTime(d.uploadedAt)}</div></div>
            <div className="row"><button className="btn btn-outline btn-sm" onClick={() => void run(() => api.download(`/pharmacy/documents/${d.id}`, d.name))}><Download size={14} /> Open</button><button className="btn btn-ghost btn-sm" aria-label={`Delete ${d.name}`} onClick={() => setDel(d.id)}><Trash2 size={14} /></button></div></div>))}
        <div className="row">
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Document type" style={{ width: 'auto' }}><option value="license">Drug licence</option><option value="registration">Registration certificate</option><option value="other">Other</option></select>
          <label className="btn btn-outline" style={{ cursor: busy ? 'wait' : 'pointer' }}><FileUp size={16} /> Upload document
            <input type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp" disabled={busy} onChange={async (e) => {
              const file = e.target.files?.[0]; e.target.value = '';
              if (!file) return;
              if (wasVerified && !window.confirm('Changing your documents sends your pharmacy back to review. Continue?')) return;
              const r = await run(() => api.upload('/pharmacy/documents', file, { 'x-doc-kind': kind }), 'Document uploaded securely.');
              if (r) reload();
            }} /></label>
        </div>
        <p className="tiny muted">PDF, JPG, PNG or WebP, up to 8 MB.</p>
      </div>
      {confirmLoc && <ConfirmModal title="Save and send for re-review?" confirmLabel="Save changes" busy={busy} onClose={() => setConfirmLoc(false)} onConfirm={() => { setConfirmLoc(false); void save(); }}>Your pharmacy will need to be approved again before you can reply to SOS requests or show confirmed stock.</ConfirmModal>}
      {del && <ConfirmModal title="Delete this document?" confirmLabel="Delete" danger busy={busy} onClose={() => setDel(null)} onConfirm={() => void run(async () => { await api.del(`/pharmacy/documents/${del}`); setDel(null); reload(); toast.push('Document deleted.', 'ok'); })}>{wasVerified ? 'Deleting a document sends your pharmacy back to review.' : 'The file will be permanently deleted.'}</ConfirmModal>}
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────
function Body() {
  const { tab } = useParams();
  const nav = useNavigate();
  const profile = useAsync(() => api.get<{ profile: PharmacyProfile }>('/pharmacy/profile'), []);
  const current = (TABS.find((t) => t.id === tab)?.id ?? 'overview') as TabId;
  const p = profile.data?.profile;
  return (
    <div className="stack">
      <div className="tabs" role="tablist" aria-label="Pharmacy dashboard">
        {TABS.map((t) => <button key={t.id} role="tab" aria-selected={current === t.id} onClick={() => nav(t.id === 'overview' ? '/pharmacy' : `/pharmacy/${t.id}`)}><t.icon size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />{t.label}</button>)}
      </div>
      {profile.loading && !p && <Skeletons n={3} h={100} />}
      {profile.error && <ErrorState message={profile.error} onRetry={() => void profile.reload()} />}
      {p && (
        <>
          {current === 'overview' && <Overview profile={p} reloadProfile={() => void profile.reload(true)} />}
          {current === 'sos' && <SosInbox profile={p} />}
          {current === 'inventory' && <Inventory />}
          {current === 'analytics' && <Analytics />}
          {current === 'profile' && <Profile key={p.verificationStatus + (p.location?.lat ?? '')} profile={p} reload={() => void profile.reload(true)} />}
        </>
      )}
    </div>
  );
}

export function PharmacyPage() {
  return (
    <div className="stack">
      <PageHead title="My Pharmacy">Keep your stock current, answer nearby customers’ Medicine SOS requests, and see how your inventory trends.</PageHead>
      <RequireAuth role="partner" reason="Sign in with your pharmacy account, or register your pharmacy."><Body /></RequireAuth>
    </div>
  );
}
