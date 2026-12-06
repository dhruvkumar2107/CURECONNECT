import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, CheckCircle2, ClipboardList, FileText, Plus, Route as RouteIcon, Save, Search, Siren, Trash2 } from 'lucide-react';
import { api } from '../api';
import { LocationBar, useLocation } from '../location';
import { MapView, type Pin } from '../MapView';
import { MedicineSearch } from '../MedicineSearch';
import { RequireAuth } from '../session';
import type { Medicine, MissionDraft, MissionItemDraft, MissionPlan, Plan, Prescription, SavedMission } from '../types';
import { Callout, ConfirmModal, Empty, ErrorState, Field, PageHead, Skeletons, StatusBadge, VerifiedAt, km, rupees, timeAgo, useAction, useAsync, useToast } from '../ui';

const blank = (): MissionDraft => ({ title: 'My medicine mission', location: null, radiusKm: 10, items: [] });
const toItem = (m: Medicine): MissionItemDraft => ({ medicineId: m.id, name: m.name, genericName: m.genericName, dosage: '', quantity: 1, requiresPrescription: m.requiresPrescription, prescriptionId: null });

function PlanView({ plan, from }: { plan: MissionPlan; from: { lat: number; lng: number } | null }) {
  const [sel, setSel] = useState(plan.plans[0]?.id ?? '');
  useEffect(() => { setSel(plan.plans[0]?.id ?? ''); }, [plan]);
  const current: Plan | undefined = plan.plans.find((p) => p.id === sel) ?? plan.plans[0];
  const pins: Pin[] = useMemo(() => {
    if (!current) return [];
    const out: Pin[] = current.stops.map((s) => ({ id: s.pharmacy.id, lat: s.pharmacy.location.lat, lng: s.pharmacy.location.lng, color: s.items.every((i) => i.color === 'green') ? 'green' : 'yellow', text: String(s.order), title: `${s.order}. ${s.pharmacy.name}` }));
    if (from) out.push({ id: 'me', lat: from.lat, lng: from.lng, color: 'me', title: 'You' });
    return out;
  }, [current, from]);
  const line = useMemo<[number, number][] | null>(() => (current && from ? [[from.lat, from.lng], ...current.stops.map((s) => [s.pharmacy.location.lat, s.pharmacy.location.lng] as [number, number]), [from.lat, from.lng]] : null), [current, from]);

  return (
    <div className="stack" aria-live="polite">
      <div className="grid grid-4">
        <div className="card stat"><b>{plan.summary.medicines}</b><span>medicines requested</span></div>
        <div className="card stat"><b style={{ color: '#0f7a55' }}>{plan.summary.coverable}</b><span>can be found nearby</span></div>
        <div className="card stat"><b style={{ color: plan.summary.unavailable ? '#b0261c' : undefined }}>{plan.summary.unavailable}</b><span>not available / not listed</span></div>
        <div className="card stat"><b>{plan.summary.pharmaciesConsidered}</b><span>pharmacies compared within {plan.summary.searchRadiusKm} km</span></div>
      </div>

      {plan.plans.length === 0 ? (
        <div className="card"><Empty icon={<RouteIcon size={24} />} title="No pharmacy near you has these medicines listed">Widen your search distance, or post a Medicine SOS for the medicines below.</Empty></div>
      ) : (
        <>
          <div className="seg" role="tablist" aria-label="Collection plans" style={{ alignSelf: 'flex-start', flexWrap: 'wrap' }}>
            {plan.plans.map((p) => <button key={p.id} role="tab" aria-selected={p.id === current?.id} aria-pressed={p.id === current?.id} onClick={() => setSel(p.id)}>{p.name}</button>)}
          </div>
          {current && (
            <div className="split">
              <div className="stack">
                <div className="card stack">
                  <div className="row between"><div><h2>{current.name}</h2><p className="muted small">{current.description}{current.alsoBest.length > 0 && ` Also the best result for: ${current.alsoBest.join(', ')}.`}</p></div></div>
                  <div className="row" style={{ gap: 18 }}>
                    <span><b>{current.totals.visits}</b> <span className="muted small">pharmacy visit{current.totals.visits === 1 ? '' : 's'}</span></span>
                    <span><b>{current.totals.medicinesCovered}/{plan.summary.medicines}</b> <span className="muted small">medicines covered</span></span>
                    <span><b>≈ {current.totals.straightLineRoundTripKm} km</b> <span className="muted small">straight-line round trip</span></span>
                    <span><b>{rupees(current.totals.estimatedCost)}</b> <span className="muted small">estimated{current.totals.itemsWithoutPrice ? ` (+${current.totals.itemsWithoutPrice} unpriced)` : ''}</span></span>
                  </div>
                  {current.totals.needsConfirmationCount > 0 && <Callout kind="warn"><b>{current.totals.needsConfirmationCount}</b> of these items are not confirmed in stock. Call those pharmacies before you travel.</Callout>}
                </div>
                <ol className="plain stack">
                  {current.stops.map((s) => (
                    <li key={s.pharmacy.id} className="card stack-sm">
                      <div className="row between"><div className="row"><span className="ph-num green" style={{ background: '#1b66d1' }}>{s.order}</span><div><b>{s.pharmacy.name}</b> {s.pharmacy.verified && <span className="badge teal">Verified</span>}<div className="muted small">{s.pharmacy.address} · {km(s.distanceFromYouKm)} from you</div></div></div>
                        <div className="row">{s.pharmacy.phone && <a className="btn btn-outline btn-sm" href={`tel:${s.pharmacy.phone.replace(/[^+\d]/g, '')}`}>Call</a>}</div></div>
                      <ul className="plain list">
                        {s.items.map((i) => (
                          <li key={i.key} className="list-item between" style={{ alignItems: 'center' }}>
                            <div className="grow"><b>{i.name}</b> × {i.quantity}<br /><VerifiedAt iso={i.lastVerifiedAt} /></div>
                            <div style={{ textAlign: 'right' }}><StatusBadge color={i.color} label={i.label} /><div className="small">{rupees(i.unitPrice)}{i.unitPrice != null && <span className="muted tiny"> {i.priceSource === 'pharmacy' ? 'pharmacy price' : 'catalogue price'}</span>}</div></div>
                          </li>
                        ))}
                      </ul>
                      <div className="row between small"><span className="muted">Subtotal at this stop</span><b>{rupees(s.subtotal)}</b></div>
                    </li>
                  ))}
                </ol>
              </div>
              <div className="sticky-col stack">
                <MapView label="Map of your collection plan" pins={pins} line={line} fitKey={`${current.id}|${plan.computedAt}`} height="md" hint="Dashed line is a straight-line sketch, not a road route" />
                <p className="tiny muted">Stops are ordered to keep the straight-line distance short. This is a practical suggestion, not a road route or a guaranteed optimum.</p>
              </div>
            </div>
          )}
        </>
      )}

      {plan.unavailable.length > 0 && (
        <div className="card stack-sm">
          <h2>Not available nearby</h2>
          <ul className="plain list">{plan.unavailable.map((u) => (
            <li key={u.key} className="list-item between" style={{ alignItems: 'center' }}><div><b>{u.name}</b><div className="muted small">{u.reason}</div></div>
              <Link className="btn btn-outline btn-sm" to={`/sos?name=${encodeURIComponent(u.name)}`}><Siren size={14} /> Medicine SOS</Link></li>
          ))}</ul>
        </div>
      )}

      {plan.comparison.length > 0 && (
        <div className="card stack-sm">
          <h2>Pharmacy comparison</h2>
          <div className="table-wrap"><table>
            <thead><tr><th>Pharmacy</th><th>Distance</th><th>Covers</th><th>Confirmed</th><th>Price for what it has</th><th>Missing</th></tr></thead>
            <tbody>{plan.comparison.map((c) => (
              <tr key={c.pharmacy.id}><td><b>{c.pharmacy.name}</b> {c.pharmacy.verified && <span className="badge teal">Verified</span>}</td><td>{km(c.distanceKm)}</td><td>{c.covers}/{c.of}</td><td>{c.confirmed}</td><td>{rupees(c.total)}</td><td className="small muted">{c.missing.join(', ') || '—'}</td></tr>
            ))}</tbody></table></div>
        </div>
      )}

      {plan.prescriptionsNeeded.length > 0 && (
        <div className="card stack-sm">
          <h2><FileText size={17} style={{ verticalAlign: '-3px' }} /> Prescriptions to bring</h2>
          <ul className="plain list">{plan.prescriptionsNeeded.map((p) => (
            <li key={p.name} className="list-item between" style={{ alignItems: 'center' }}><b>{p.name}</b>{p.status === 'attached' ? <span className="badge green"><Check size={12} /> Prescription attached</span> : <span className="badge yellow">Bring your prescription</span>}</li>))}</ul>
        </div>
      )}
      <ul className="small muted" style={{ paddingLeft: 18, margin: 0 }}>{plan.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </div>
  );
}

function Body() {
  const toast = useToast();
  const { loc } = useLocation();
  const { busy, run } = useAction();
  const [params, setParams] = useSearchParams();
  const [draft, setDraft] = useState<MissionDraft>(blank);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [plan, setPlan] = useState<MissionPlan | null>(null);
  const [planFor, setPlanFor] = useState<string>('');
  const [custom, setCustom] = useState('');
  const [del, setDel] = useState<SavedMission | null>(null);
  const saved = useAsync(() => api.get<{ missions: SavedMission[] }>('/missions'), []);
  const rxs = useAsync(() => api.get<{ prescriptions: Prescription[] }>('/family/prescriptions'), []);

  const payload = (d: MissionDraft) => ({
    title: d.title, radiusKm: d.radiusKm, location: d.location ?? loc,
    items: d.items.map((i) => ({ medicineId: i.medicineId ?? undefined, name: i.medicineId ? undefined : i.name, dosage: i.dosage || undefined, quantity: i.quantity, requiresPrescription: i.requiresPrescription, prescriptionId: i.prescriptionId ?? undefined })),
  });
  const sig = JSON.stringify(payload(draft));
  const stale = !!plan && planFor !== sig;

  // Add a medicine handed over from another page (?add=<id>).
  const add = params.get('add');
  useEffect(() => {
    if (!add) return;
    void api.get<{ medicines: Medicine[] }>(`/medicines?ids=${encodeURIComponent(add)}`).then((r) => {
      if (r.medicines[0]) setDraft((d) => (d.items.some((i) => i.medicineId === add) ? d : { ...d, items: [...d.items, toItem(r.medicines[0])] }));
    }).catch(() => undefined);
    setParams({}, { replace: true });
  }, [add, setParams]);

  const setItem = (idx: number, patch: Partial<MissionItemDraft>) => { setDraft((d) => ({ ...d, items: d.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)) })); };
  const addMed = (m: Medicine) => setDraft((d) => (d.items.some((i) => i.medicineId === m.id) ? (toast.push(`${m.name} is already in the mission — change its quantity instead.`), d) : { ...d, items: [...d.items, toItem(m)] }));
  const addCustom = () => {
    const name = custom.trim();
    if (name.length < 2) return;
    setDraft((d) => ({ ...d, items: [...d.items, { medicineId: null, name, dosage: '', quantity: 1, requiresPrescription: false, prescriptionId: null }] }));
    setCustom('');
  };

  const compute = async () => {
    const location = draft.location ?? loc;
    if (!location) return toast.push('Set your location first so we can find nearby pharmacies.', 'err');
    const r = await run(() => api.post<{ plan: MissionPlan }>('/missions/preview', payload(draft)));
    if (r) { setPlan(r.plan); setPlanFor(sig); }
  };
  const save = async () => {
    const body = payload(draft);
    const r = await run(() => (savedId ? api.put<{ mission: SavedMission }>(`/missions/${savedId}`, body) : api.post<{ mission: SavedMission }>('/missions', body)), 'Mission saved.');
    if (r) { setSavedId(r.mission.id); void saved.reload(true); }
  };
  const open = async (id: string) => {
    const r = await run(() => api.get<{ mission: SavedMission; plan: MissionPlan }>(`/missions/${id}`));
    if (!r) return;
    const m = r.mission;
    const meds = await api.get<{ medicines: Medicine[] }>(`/medicines?ids=${encodeURIComponent(m.items.filter((i) => i.medicineId).map((i) => i.medicineId).join(','))}`).catch(() => ({ medicines: [] as Medicine[] }));
    const byId = new Map(meds.medicines.map((x) => [x.id, x]));
    const d: MissionDraft = {
      title: m.title, location: m.location, radiusKm: m.radiusKm,
      items: m.items.map((i) => ({ medicineId: i.medicineId, name: byId.get(i.medicineId ?? '')?.name ?? i.name ?? 'Medicine', genericName: byId.get(i.medicineId ?? '')?.genericName, dosage: i.dosage ?? '', quantity: i.quantity, requiresPrescription: i.requiresPrescription, prescriptionId: i.prescriptionId })),
    };
    setDraft(d); setSavedId(m.id); setPlan(r.plan); setPlanFor(JSON.stringify(payload(d)));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const reset = () => { setDraft(blank()); setSavedId(null); setPlan(null); };

  const from = (draft.location ?? loc) ?? null;
  return (
    <div className="stack">
      <LocationBar />
      <div className="split">
        <div className="stack">
          <div className="card stack">
            <div className="row between"><h2><ClipboardList size={18} style={{ verticalAlign: '-3px' }} /> {savedId ? 'Editing mission' : 'New mission'}</h2>{(draft.items.length > 0 || savedId) && <button className="btn btn-ghost btn-sm" onClick={reset}>Start over</button>}</div>
            <div className="form-grid">
              <Field label="Mission name"><input type="text" maxLength={80} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
              <Field label={`Search distance: ${draft.radiusKm} km`}><input type="range" min={1} max={50} value={draft.radiusKm} onChange={(e) => setDraft({ ...draft, radiusKm: Number(e.target.value) })} /></Field>
            </div>
            <div className="stack-sm"><span className="small" style={{ fontWeight: 600 }}>Add medicines ({draft.items.length}/15)</span>
              <MedicineSearch large={false} clearOnPick onPick={addMed} placeholder="Search and add a medicine…" />
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <input type="text" placeholder="Or type a medicine that isn’t in the catalogue" value={custom} maxLength={120} onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } }} aria-label="Medicine name not in catalogue" />
                <button className="btn btn-outline" type="button" onClick={addCustom} disabled={custom.trim().length < 2}><Plus size={15} /> Add</button></div></div>

            {draft.items.length === 0 ? (
              <Empty icon={<ClipboardList size={24} />} title="Add the medicines you need">Add everything you need in one go. We’ll find the pharmacies that together cover the most medicines with the fewest visits.</Empty>
            ) : (
              <ul className="plain stack-sm">
                {draft.items.map((it, idx) => (
                  <li key={`${it.medicineId ?? it.name}-${idx}`} className="card-flat stack-sm">
                    <div className="row between"><div><b>{it.name}</b> {it.genericName && <span className="muted small">{it.genericName}</span>} {!it.medicineId && <span className="badge yellow">Not in catalogue</span>}</div>
                      <button className="icon-btn" aria-label={`Remove ${it.name}`} onClick={() => setDraft((d) => ({ ...d, items: d.items.filter((_, i) => i !== idx) }))}><Trash2 size={16} /></button></div>
                    <div className="form-grid">
                      <Field label="Dosage / strength"><input type="text" maxLength={80} value={it.dosage} onChange={(e) => setItem(idx, { dosage: e.target.value })} placeholder="e.g. 500 mg" /></Field>
                      <Field label="Quantity"><input type="number" min={1} max={9999} value={it.quantity} onChange={(e) => setItem(idx, { quantity: Math.max(1, Number(e.target.value) || 1) })} /></Field>
                      {it.requiresPrescription && (
                        <Field label="Prescription" className="full" hint="Required for this medicine. Attach one you’ve stored in the Family Centre, or bring the paper copy.">
                          <select value={it.prescriptionId ?? ''} onChange={(e) => setItem(idx, { prescriptionId: e.target.value || null })}>
                            <option value="">I’ll bring a paper prescription</option>
                            {rxs.data?.prescriptions.map((p) => <option key={p.id} value={p.id}>{p.title} — {p.memberName}{p.issuedOn ? ` (${p.issuedOn})` : ''}</option>)}
                          </select>
                        </Field>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="row">
              <button className="btn btn-primary btn-lg" onClick={() => void compute()} disabled={busy || draft.items.length === 0}><Search size={17} /> {busy ? 'Working…' : 'Find best plan'}</button>
              <button className="btn btn-outline btn-lg" onClick={() => void save()} disabled={busy || draft.items.length === 0 || !from}><Save size={17} /> {savedId ? 'Save changes' : 'Save mission'}</button>
            </div>
          </div>
        </div>

        <aside className="stack-sm sticky-col" aria-label="Saved missions">
          <h2>Saved missions</h2>
          {saved.loading && <Skeletons n={2} h={60} />}
          {saved.error && <ErrorState message={saved.error} onRetry={() => void saved.reload()} />}
          {saved.data?.missions.length === 0 && <div className="card-flat muted small">Saved missions appear here so you can re-check availability later.</div>}
          {saved.data?.missions.map((m) => (
            <div key={m.id} className="card-flat row between" style={{ borderColor: savedId === m.id ? '#1b66d1' : undefined }}>
              <button className="btn btn-ghost grow" style={{ justifyContent: 'flex-start', textAlign: 'left' }} onClick={() => void open(m.id)}>
                <span><b>{m.title}</b><br /><span className="muted small">{m.items.length} medicine{m.items.length === 1 ? '' : 's'} · {timeAgo(m.updatedAt)}{m.status === 'completed' && ' · completed'}</span></span></button>
              <button className="icon-btn" aria-label={`Delete ${m.title}`} onClick={() => setDel(m)}><Trash2 size={16} /></button>
            </div>
          ))}
          {savedId && <button className="btn btn-outline btn-sm" onClick={() => void run(async () => { await api.post(`/missions/${savedId}/status`, { status: 'completed' }); void saved.reload(true); }, 'Marked as completed.')}><CheckCircle2 size={15} /> Mark this mission completed</button>}
        </aside>
      </div>

      {stale && <Callout kind="warn">You changed the mission since this plan was made. <button className="btn btn-outline btn-sm" onClick={() => void compute()}>Update plan</button></Callout>}
      {busy && !plan && <Skeletons n={2} h={120} />}
      {plan && <PlanView plan={plan} from={from} />}
      {del && <ConfirmModal title="Delete this mission?" confirmLabel="Delete" danger busy={busy} onClose={() => setDel(null)} onConfirm={() => void run(async () => { await api.del(`/missions/${del.id}`); if (savedId === del.id) reset(); setDel(null); void saved.reload(true); }, 'Mission deleted.')}>“{del.title}” will be removed. Your medicines and prescriptions are not affected.</ConfirmModal>}
    </div>
  );
}

export function MissionPage() {
  return (
    <div className="stack">
      <PageHead title="Smart Medicine Mission">Need several medicines? Build one mission and get a practical plan: which pharmacies together cover your list, with the fewest visits, shortest travel, or lowest price.</PageHead>
      <RequireAuth role="user" reason="Sign in to build and save medicine missions."><Body /></RequireAuth>
    </div>
  );
}
