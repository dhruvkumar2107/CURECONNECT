import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CalendarClock, Download, Eye, FilePlus2, History, KeyRound, Pencil, Pill, Plus, RefreshCw, Share2, Trash2, UserPlus, Users } from 'lucide-react';
import { api } from '../api';
import { Progress } from '../charts';
import { useLocation } from '../location';
import { MedicineSearch } from '../MedicineSearch';
import { RequireAuth, useSession } from '../session';
import type { Grants, HistoryEvent, Member, MemberMedicine, OverviewPerson, Prescription, Refill } from '../types';
import { Callout, ConfirmModal, Empty, ErrorState, Field, Modal, PageHead, Skeletons, StatusBadge, dateOnly, dateTime, initials, km, today, useAction, useAsync, useToast } from '../ui';

const REL = ['self', 'spouse', 'parent', 'child', 'sibling', 'grandparent', 'other'];
const relLabel = (r: string) => (r === 'self' ? 'Me' : r[0].toUpperCase() + r.slice(1));

function RefillBadge({ r }: { r: Refill }) {
  if (r.state === 'overdue') return <span className="badge red">Supply used up</span>;
  if (r.state === 'refill_soon') return <span className="badge yellow">Refill soon · {r.daysLeft} day{r.daysLeft === 1 ? '' : 's'} left</span>;
  if (r.state === 'ok') return <span className="badge green">{r.daysLeft} days left</span>;
  if (r.state === 'as_needed') return <span className="badge">As needed</span>;
  return <span className="badge">Stopped</span>;
}

// ── Modals ────────────────────────────────────────────────────────────────
function MemberModal({ member, onClose, onSaved }: { member?: Member; onClose: () => void; onSaved: () => void }) {
  const { busy, run } = useAction();
  const [f, setF] = useState({ name: member?.name ?? '', relationship: member?.relationship ?? 'other', dateOfBirth: member?.dateOfBirth ?? '', notes: member?.notes ?? '' });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { ...f, dateOfBirth: f.dateOfBirth || undefined, notes: f.notes || undefined };
    const r = await run(() => (member ? api.put(`/family/members/${member.id}`, body) : api.post('/family/members', body)), member ? 'Profile updated.' : 'Person added.');
    if (r) { onSaved(); onClose(); }
  };
  return (
    <Modal title={member ? `Edit ${member.name}` : 'Add a family member'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Name"><input type="text" required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="form-grid">
          <Field label="Relationship to you"><select value={f.relationship} onChange={(e) => setF({ ...f, relationship: e.target.value })}>{REL.map((r) => <option key={r} value={r}>{relLabel(r)}</option>)}</select></Field>
          <Field label="Date of birth (optional)"><input type="date" max={today()} value={f.dateOfBirth} onChange={(e) => setF({ ...f, dateOfBirth: e.target.value })} /></Field>
        </div>
        <Field label="Notes (optional)" hint="Anything caregivers should know. Visible to people you share this profile with."><textarea maxLength={500} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>{member ? 'Save' : 'Add person'}</button></div>
      </form>
    </Modal>
  );
}

function MedicineModal({ memberId, med, onClose, onSaved }: { memberId: string; med?: MemberMedicine; onClose: () => void; onSaved: () => void }) {
  const { busy, run } = useAction();
  const [f, setF] = useState({
    name: med?.name ?? '', medicineId: med?.medicineId ?? (null as string | null), dosage: med?.dosage ?? '', instructions: med?.instructions ?? '', asNeeded: med ? med.dosesPerDay === 0 : false,
    unitsPerDose: med?.unitsPerDose ?? 1, dosesPerDay: med && med.dosesPerDay > 0 ? med.dosesPerDay : 1, supplyUnits: med?.supplyUnits ?? 30, supplyAsOf: med?.supplyAsOf ?? today(),
    refillQuantity: med?.refillQuantity ?? ('' as number | ''), refillLeadDays: med?.refillLeadDays ?? 5, recurring: med?.recurring ?? false,
  });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { ...f, dosage: f.dosage || undefined, instructions: f.instructions || undefined, refillQuantity: f.refillQuantity === '' ? undefined : f.refillQuantity, medicineId: f.medicineId ?? undefined };
    const r = await run(() => (med ? api.put(`/family/members/${memberId}/medicines/${med.id}`, body) : api.post(`/family/members/${memberId}/medicines`, body)), med ? 'Medicine updated.' : 'Medicine added.');
    if (r) { onSaved(); onClose(); }
  };
  const num = (k: 'unitsPerDose' | 'dosesPerDay' | 'supplyUnits' | 'refillLeadDays') => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: Number(e.target.value) });
  return (
    <Modal title={med ? `Edit ${med.name}` : 'Add a medicine'} wide onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {!med && (
          <div className="stack-sm"><span className="small" style={{ fontWeight: 600 }}>Find in catalogue (optional — lets us check availability)</span>
            <MedicineSearch large={false} onPick={(m) => setF({ ...f, name: m.name, medicineId: m.id, dosage: f.dosage || m.genericName })} placeholder="Search the catalogue…" /></div>
        )}
        <div className="form-grid">
          <Field label="Medicine name" className="full"><input type="text" required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />{f.medicineId && <span className="hint">Linked to the catalogue ✓</span>}</Field>
          <Field label="Dosage / strength"><input type="text" maxLength={80} value={f.dosage} onChange={(e) => setF({ ...f, dosage: e.target.value })} placeholder="e.g. 500 mg" /></Field>
          <Field label="Instructions (optional)"><input type="text" maxLength={200} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder="e.g. after food" /></Field>
        </div>
        <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={f.asNeeded} onChange={(e) => setF({ ...f, asNeeded: e.target.checked })} /> Taken only when needed (no refill prediction)</label>
        {!f.asNeeded && (
          <div className="form-grid">
            <Field label="Units per dose" hint="Tablets, ml, puffs…"><input type="number" min={0.25} max={20} step={0.25} required value={f.unitsPerDose} onChange={num('unitsPerDose')} /></Field>
            <Field label="Doses per day"><input type="number" min={0.25} max={12} step={0.25} required value={f.dosesPerDay} onChange={num('dosesPerDay')} /></Field>
          </div>
        )}
        <div className="form-grid">
          <Field label="Units on hand" hint="How many you have as of the date below."><input type="number" min={0} step={1} required value={f.supplyUnits} onChange={num('supplyUnits')} /></Field>
          <Field label="…counted on"><input type="date" required max={today()} value={f.supplyAsOf} onChange={(e) => setF({ ...f, supplyAsOf: e.target.value })} /></Field>
          <Field label="Usual refill size (units)"><input type="number" min={1} value={f.refillQuantity} onChange={(e) => setF({ ...f, refillQuantity: e.target.value === '' ? '' : Number(e.target.value) })} /></Field>
          <Field label="Remind me this many days before it runs out"><input type="number" min={0} max={60} value={f.refillLeadDays} onChange={num('refillLeadDays')} /></Field>
        </div>
        <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={f.recurring} onChange={(e) => setF({ ...f, recurring: e.target.checked })} /> This is a recurring requirement (long-term medicine)</label>
        <div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>{med ? 'Save changes' : 'Add medicine'}</button></div>
      </form>
    </Modal>
  );
}

function RefillModal({ memberId, med, onClose, onSaved }: { memberId: string; med: MemberMedicine; onClose: () => void; onSaved: () => void }) {
  const { busy, run } = useAction();
  const [units, setUnits] = useState<number>(med.refillQuantity ?? 30);
  return (
    <Modal title={`Record a refill of ${med.name}`} onClose={onClose} footer={<>
      <button className="btn btn-outline" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || units < 1} onClick={() => void run(async () => { await api.post(`/family/members/${memberId}/medicines/${med.id}/refill`, { units }); onSaved(); onClose(); }, 'Refill recorded.')}>Save refill</button></>}>
      <Field label="Units received" hint={`About ${med.refill.remainingUnits ?? 0} units are left by your numbers; they carry over.`}><input type="number" min={1} value={units} onChange={(e) => setUnits(Number(e.target.value))} /></Field>
    </Modal>
  );
}

function PrescriptionModal({ memberId, onClose, onSaved }: { memberId: string; onClose: () => void; onSaved: () => void }) {
  const { features } = useSession();
  const { busy, run } = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [f, setF] = useState({ title: '', doctor: '', issued: '', valid: '' });
  return (
    <Modal title="Add a prescription" onClose={onClose}>
      {!features?.documents ? <Callout kind="warn">Prescription storage is not enabled on this server yet (it needs a storage bucket and encryption key — see AI_LAB.md).</Callout> : (
        <form className="stack" onSubmit={async (e) => {
          e.preventDefault();
          if (!file) return;
          const r = await run(() => api.upload(`/family/members/${memberId}/prescriptions`, file, { 'x-rx-title': f.title || undefined, 'x-rx-doctor': f.doctor || undefined, 'x-rx-issued': f.issued || undefined, 'x-rx-valid-until': f.valid || undefined }), 'Prescription saved securely.');
          if (r) { onSaved(); onClose(); }
        }}>
          <Field label="File (PDF, JPG, PNG or WebP, up to 8 MB)"><input type="file" required accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
          <div className="form-grid">
            <Field label="Title"><input type="text" maxLength={100} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Diabetes review" /></Field>
            <Field label="Doctor"><input type="text" maxLength={80} value={f.doctor} onChange={(e) => setF({ ...f, doctor: e.target.value })} /></Field>
            <Field label="Issued on"><input type="date" max={today()} value={f.issued} onChange={(e) => setF({ ...f, issued: e.target.value })} /></Field>
            <Field label="Valid until"><input type="date" value={f.valid} onChange={(e) => setF({ ...f, valid: e.target.value })} /></Field>
          </div>
          <p className="tiny muted">Files are encrypted before they are stored. Only you and people you share this profile with can open them, and every opening is logged.</p>
          <div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !file}>{busy ? 'Uploading…' : 'Save prescription'}</button></div>
        </form>
      )}
    </Modal>
  );
}

function ShareModal({ members, onClose, onSaved }: { members: Member[]; onClose: () => void; onSaved: () => void }) {
  const { busy, run } = useAction();
  const mine = members.filter((m) => m.access === 'owner');
  const [ids, setIds] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  const [permission, setPermission] = useState<'view' | 'manage'>('view');
  const [result, setResult] = useState<{ code: string; expiresAt: string; permission: string } | null>(null);
  return (
    <Modal title="Share access with a caregiver" onClose={onClose}>
      {result ? (
        <div className="stack">
          <p>Give this one-time code to your caregiver. They enter it under <b>Family Centre → Join with a code</b> after signing in. It expires {dateTime(result.expiresAt)}.</p>
          <div className="code-box" aria-label="Invitation code">{result.code}</div>
          <Callout kind="warn">Whoever uses this code first gets {result.permission === 'manage' ? 'edit' : 'view-only'} access. Share it privately, not in a group chat. You can revoke access at any time.</Callout>
          <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn btn-primary" onClick={() => { onSaved(); onClose(); }}>Done</button></div>
        </div>
      ) : (
        <form className="stack" onSubmit={async (e) => { e.preventDefault(); const r = await run(() => api.post<{ code: string; expiresAt: string; permission: string }>('/family/invites', { memberIds: all ? '*' : ids, permission })); if (r) setResult(r); }}>
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}><legend className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Who can they see?</legend>
            <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Everyone in my family (including people I add later)</label>
            {!all && mine.map((m) => <label key={m.id} className="row small" style={{ gap: 8 }}><input type="checkbox" checked={ids.includes(m.id)} onChange={(e) => setIds((l) => (e.target.checked ? [...l, m.id] : l.filter((x) => x !== m.id)))} /> {m.name} <span className="muted">({relLabel(m.relationship)})</span></label>)}
          </fieldset>
          <Field label="What can they do?"><select value={permission} onChange={(e) => setPermission(e.target.value as 'view' | 'manage')}>
            <option value="view">View only — see medicines, refills and prescriptions</option>
            <option value="manage">Manage — also edit medicines, record refills and add prescriptions</option></select></Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || (!all && ids.length === 0)}>Create invitation code</button></div>
        </form>
      )}
    </Modal>
  );
}

function JoinModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { busy, run } = useAction();
  const [code, setCode] = useState('');
  return (
    <Modal title="Join with a code" onClose={onClose}>
      <form className="stack" onSubmit={async (e) => { e.preventDefault(); const r = await run(() => api.post('/family/invites/redeem', { code }), 'Access added. You can now see the shared profile.'); if (r) { onSaved(); onClose(); } }}>
        <Field label="Invitation code" hint="Ask the account owner for their one-time code."><input type="text" required autoFocus maxLength={20} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} style={{ letterSpacing: '.15em', fontWeight: 700 }} /></Field>
        <div className="row" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || code.length < 6}>Join</button></div>
      </form>
    </Modal>
  );
}

// ── Member detail ─────────────────────────────────────────────────────────
type ModalState = null | { kind: 'med'; med?: MemberMedicine } | { kind: 'refill'; med: MemberMedicine } | { kind: 'rx' } | { kind: 'edit' } | { kind: 'delMember' } | { kind: 'delMed'; med: MemberMedicine } | { kind: 'delRx'; rx: Prescription };

function MemberDetail({ memberId }: { memberId: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const { busy, run } = useAction();
  const d = useAsync(() => api.get<{ member: Member; medicines: MemberMedicine[]; prescriptions: Prescription[]; history: HistoryEvent[] }>(`/family/members/${memberId}`), [memberId]);
  const [tab, setTab] = useState<'meds' | 'rx' | 'history'>('meds');
  const [modal, setModal] = useState<ModalState>(null);
  if (d.loading && !d.data) return <Skeletons n={3} h={90} />;
  if (d.error) return <div className="stack"><Link to="/family" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }}><ArrowLeft size={15} /> Back</Link><ErrorState message={d.error} onRetry={() => void d.reload()} /></div>;
  if (!d.data) return null;
  const { member, medicines, prescriptions, history } = d.data;
  const canEdit = member.access === 'owner' || member.access === 'manage';
  const refresh = () => void d.reload(true);
  const active = medicines.filter((m) => m.status === 'active');
  return (
    <div className="stack">
      <Link to="/family" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }}><ArrowLeft size={15} /> All family members</Link>
      <div className="card row between">
        <div className="row"><span className="avatar" style={{ width: 56, height: 56, fontSize: 20 }}>{initials(member.name)}</span>
          <div><h1 style={{ fontSize: '1.4rem' }}>{member.name}</h1>
            <p className="muted small">{relLabel(member.relationship)}{member.dateOfBirth && ` · born ${dateOnly(member.dateOfBirth)}`}{member.access !== 'owner' && ` · shared with you (${member.access === 'manage' ? 'you can edit' : 'view only'})`}</p>
            {member.notes && <p className="small" style={{ marginTop: 4 }}>{member.notes}</p>}</div></div>
        {member.access === 'owner' && <div className="row"><button className="btn btn-outline btn-sm" onClick={() => setModal({ kind: 'edit' })}><Pencil size={14} /> Edit</button><button className="btn btn-danger btn-sm" onClick={() => setModal({ kind: 'delMember' })}><Trash2 size={14} /> Remove</button></div>}
      </div>
      {member.access === 'view' && <Callout icon={<Eye size={18} />}>You have view-only access to this profile.</Callout>}

      <div className="tabs" role="tablist">
        {([['meds', `Medicines (${active.length})`], ['rx', `Prescriptions (${prescriptions.length})`], ['history', 'History']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'meds' && (
        <div className="stack">
          {canEdit && <div className="row"><button className="btn btn-primary" onClick={() => setModal({ kind: 'med' })}><Plus size={16} /> Add medicine</button></div>}
          {medicines.length === 0 && <div className="card"><Empty icon={<Pill size={24} />} title="No medicines yet">Add the medicines {member.name} takes. We’ll track how long the supply lasts and remind you before it runs out.</Empty></div>}
          {medicines.map((m) => {
            const pct = m.refill.daysLeft != null ? Math.min(100, (m.refill.daysLeft / Math.max(30, m.refillLeadDays * 3)) * 100) : 0;
            return (
              <article key={m.id} className="card stack-sm" style={{ opacity: m.status === 'stopped' ? 0.7 : 1 }}>
                <div className="row between" style={{ alignItems: 'flex-start' }}>
                  <div><h3>{m.name}{m.recurring && <span className="badge teal" style={{ marginLeft: 8 }}><RefreshCw size={11} /> Recurring</span>}</h3>
                    <p className="muted small">{[m.dosage, m.dosesPerDay > 0 ? `${m.unitsPerDose} × ${m.dosesPerDay}/day` : 'when needed', m.instructions].filter(Boolean).join(' · ')}</p></div>
                  <RefillBadge r={m.refill} />
                </div>
                {m.refill.runOutDate && (
                  <>
                    <Progress pct={pct} tone={m.refill.state === 'overdue' ? 'bad' : m.refill.state === 'refill_soon' ? 'warn' : undefined} />
                    <p className="small muted">About {m.refill.remainingUnits} units left — runs out around <b>{dateOnly(m.refill.runOutDate)}</b>; refill by <b>{dateOnly(m.refill.refillByDate)}</b>. This is an estimate from the numbers you entered.</p>
                  </>
                )}
                <div className="row">
                  {m.medicineId && <Link className="btn btn-outline btn-sm" to={`/radar?medicineId=${m.medicineId}`}>Find nearby</Link>}
                  {canEdit && m.status === 'active' && <button className="btn btn-primary btn-sm" onClick={() => setModal({ kind: 'refill', med: m })}><RefreshCw size={14} /> Record refill</button>}
                  {canEdit && <button className="btn btn-outline btn-sm" onClick={() => setModal({ kind: 'med', med: m })}><Pencil size={14} /> Edit</button>}
                  {canEdit && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void run(async () => { await api.put(`/family/members/${memberId}/medicines/${m.id}`, { status: m.status === 'active' ? 'stopped' : 'active' }); refresh(); }, m.status === 'active' ? 'Marked as stopped.' : 'Resumed.')}>{m.status === 'active' ? 'Stop' : 'Resume'}</button>}
                  {canEdit && <button className="btn btn-ghost btn-sm" aria-label={`Delete ${m.name}`} onClick={() => setModal({ kind: 'delMed', med: m })}><Trash2 size={14} /></button>}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {tab === 'rx' && (
        <div className="stack">
          {canEdit && <div className="row"><button className="btn btn-primary" onClick={() => setModal({ kind: 'rx' })}><FilePlus2 size={16} /> Add prescription</button></div>}
          {prescriptions.length === 0 && <div className="card"><Empty icon={<FilePlus2 size={24} />} title="No prescriptions stored">Keep prescriptions here, encrypted, so they’re at hand when you plan a medicine mission.</Empty></div>}
          {prescriptions.map((p) => (
            <article key={p.id} className="card row between">
              <div><b>{p.title}</b>
                <div className="muted small">{[p.doctorName && `Dr. ${p.doctorName.replace(/^Dr\.?\s*/i, '')}`, p.issuedOn && `issued ${dateOnly(p.issuedOn)}`, p.validUntil && `valid until ${dateOnly(p.validUntil)}`].filter(Boolean).join(' · ') || 'No details added'}</div>
                <div className="tiny muted">{p.fileName} · {(p.size / 1024).toFixed(0)} KB · added {dateTime(p.uploadedAt)}</div></div>
              <div className="row"><button className="btn btn-outline btn-sm" onClick={() => void run(() => api.download(`/family/prescriptions/${p.id}/file`, p.fileName))}><Download size={14} /> Open</button>
                {canEdit && <button className="btn btn-ghost btn-sm" aria-label={`Delete ${p.title}`} onClick={() => setModal({ kind: 'delRx', rx: p })}><Trash2 size={14} /></button>}</div>
            </article>
          ))}
        </div>
      )}

      {tab === 'history' && (
        <div className="card">
          {history.length === 0 ? <Empty icon={<History size={24} />} title="No history yet">Changes to medicines — added, refilled, stopped — appear here.</Empty> : (
            <ul className="timeline plain" style={{ margin: 0, padding: '0 0 0 22px' }}>
              {history.map((h) => <li key={h.id}><b>{h.medName}</b> — {h.kind}{h.kind === 'refilled' && h.details.added ? ` (+${String(h.details.added)} units)` : ''}<div className="tiny muted">{dateTime(h.at)} · {h.byName}</div></li>)}
            </ul>
          )}
        </div>
      )}

      {modal?.kind === 'med' && <MedicineModal memberId={memberId} med={modal.med} onClose={() => setModal(null)} onSaved={refresh} />}
      {modal?.kind === 'refill' && <RefillModal memberId={memberId} med={modal.med} onClose={() => setModal(null)} onSaved={refresh} />}
      {modal?.kind === 'rx' && <PrescriptionModal memberId={memberId} onClose={() => setModal(null)} onSaved={refresh} />}
      {modal?.kind === 'edit' && <MemberModal member={member} onClose={() => setModal(null)} onSaved={refresh} />}
      {modal?.kind === 'delMember' && (
        <ConfirmModal title={`Remove ${member.name}?`} confirmLabel="Remove permanently" danger busy={busy} onClose={() => setModal(null)}
          onConfirm={() => void run(async () => { await api.del(`/family/members/${memberId}`); toast.push('Removed along with their medicines and prescription files.', 'ok'); nav('/family'); })}>
          This permanently deletes {member.name}’s profile, medicine list, history and stored prescription files. It cannot be undone.</ConfirmModal>
      )}
      {modal?.kind === 'delMed' && (
        <ConfirmModal title={`Delete ${modal.med.name}?`} confirmLabel="Delete" danger busy={busy} onClose={() => setModal(null)}
          onConfirm={() => void run(async () => { await api.del(`/family/members/${memberId}/medicines/${modal.med.id}`); setModal(null); refresh(); }, 'Medicine deleted.')}>
          Use “Stop” instead if you only want to pause it — Stop keeps the history.</ConfirmModal>
      )}
      {modal?.kind === 'delRx' && (
        <ConfirmModal title="Delete this prescription?" confirmLabel="Delete" danger busy={busy} onClose={() => setModal(null)}
          onConfirm={() => void run(async () => { await api.del(`/family/prescriptions/${modal.rx.id}`); setModal(null); refresh(); }, 'Prescription deleted.')}>
          “{modal.rx.title}” and its file will be permanently deleted.</ConfirmModal>
      )}
    </div>
  );
}

// ── Family home ───────────────────────────────────────────────────────────
function MemberCard({ m }: { m: Member }) {
  return (
    <Link to={`/family/${m.id}`} className="feature-tile teal" style={{ gap: 10 }}>
      <div className="row"><span className="avatar">{initials(m.name)}</span><div className="grow"><b style={{ fontSize: '1.05rem' }}>{m.name}</b><div className="muted small">{relLabel(m.relationship)}{m.access !== 'owner' && ` · ${m.ownerName}`}</div></div></div>
      <div className="row"><span className="badge"><Pill size={12} /> {m.activeMedicines ?? 0} medicine{m.activeMedicines === 1 ? '' : 's'}</span>
        {!!m.refillsDue && <span className="badge yellow">{m.refillsDue} refill{m.refillsDue === 1 ? '' : 's'} due</span>}
        {m.access !== 'owner' && <span className="badge blue">{m.access === 'manage' ? 'Can edit' : 'View only'}</span>}</div>
    </Link>
  );
}

function FamilyHome() {
  const { loc, open } = useLocation();
  const members = useAsync(() => api.get<{ members: Member[] }>('/family/members'), []);
  const refills = useAsync(() => api.get<{ refills: { memberId: string; memberName: string; medicineId: string; name: string; state: Refill['state']; daysLeft: number; runOutDate: string }[] }>('/family/refills'), []);
  const grants = useAsync(() => api.get<Grants>('/family/sharing'), []);
  const [overview, setOverview] = useState<OverviewPerson[] | null>(null);
  const { busy, run } = useAction();
  const [modal, setModal] = useState<'add' | 'share' | 'join' | null>(null);
  const [revoke, setRevoke] = useState<{ id: string; label: string } | null>(null);
  const reloadAll = () => { void members.reload(true); void refills.reload(true); void grants.reload(true); setOverview(null); };

  const due = refills.data?.refills.filter((r) => r.state === 'refill_soon' || r.state === 'overdue') ?? [];
  const mem = members.data?.members ?? [];
  const mine = mem.filter((m) => m.access === 'owner');
  const shared = mem.filter((m) => m.access !== 'owner');
  return (
    <div className="stack">
      <div className="row">
        <button className="btn btn-primary" onClick={() => setModal('add')}><UserPlus size={16} /> Add a person</button>
        <button className="btn btn-outline" onClick={() => setModal('share')} disabled={mine.length === 0}><Share2 size={16} /> Share with a caregiver</button>
        <button className="btn btn-outline" onClick={() => setModal('join')}><KeyRound size={16} /> Join with a code</button>
      </div>

      {due.length > 0 && (
        <div className="card stack-sm" style={{ borderColor: '#f1d58a' }}>
          <h2><CalendarClock size={18} style={{ verticalAlign: '-3px' }} /> Refills needed soon</h2>
          <ul className="plain list">{due.map((r) => (
            <li key={r.medicineId} className="list-item between" style={{ alignItems: 'center' }}>
              <div><b>{r.name}</b> <span className="muted small">for {r.memberName}</span></div>
              <div className="row"><span className={`badge ${r.state === 'overdue' ? 'red' : 'yellow'}`}>{r.state === 'overdue' ? 'Supply used up' : `${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'} left`}</span><Link className="btn btn-outline btn-sm" to={`/family/${r.memberId}`}>Open</Link></div>
            </li>))}</ul>
        </div>
      )}

      {members.loading && !members.data && <Skeletons n={2} h={96} />}
      {members.error && <ErrorState message={members.error} onRetry={() => void members.reload()} />}
      {members.data && mem.length === 0 && (
        <div className="card"><Empty icon={<Users size={24} />} title="Start with the people you look after" action={<button className="btn btn-primary" onClick={() => setModal('add')}><UserPlus size={16} /> Add yourself or a family member</button>}>
          Each person gets their own medicine list, prescriptions and refill reminders. Their health information is private to you and anyone you choose to share with.</Empty></div>
      )}
      {mine.length > 0 && <div className="grid grid-3">{mine.map((m) => <MemberCard key={m.id} m={m} />)}</div>}
      {shared.length > 0 && (<><h2>Shared with you</h2><div className="grid grid-3">{shared.map((m) => <MemberCard key={m.id} m={m} />)}</div></>)}

      {mem.length > 0 && (
        <div className="card stack">
          <div className="row between"><div><h2>Family availability overview</h2><p className="muted small">What your family’s medicines look like at pharmacies near you right now.</p></div>
            <button className="btn btn-primary" disabled={busy} onClick={() => { if (!loc) { open(); return; } void run(async () => { const r = await api.get<{ people: OverviewPerson[] }>(`/family/overview?lat=${loc.lat}&lng=${loc.lng}&radiusKm=10`); setOverview(r.people); }); }}>{loc ? (busy ? 'Checking…' : 'Check near me') : 'Set location to check'}</button></div>
          {overview?.map((p) => (
            <div key={p.memberId} className="stack-sm"><b>{p.name}</b>
              {p.medicines.length === 0 && <span className="muted small">No active medicines.</span>}
              {p.medicines.map((m) => (
                <div key={m.id} className="row between card-flat" style={{ padding: '8px 12px' }}>
                  <span>{m.name}</span>
                  {!m.checked ? <span className="muted small">Not in catalogue — can’t check</span> : m.best ? <span className="row"><span className="small muted">{m.best.pharmacy} · {km(m.best.distanceKm)}</span><StatusBadge color={m.best.color} label={m.best.label} /></span> : <span className="badge">No nearby report</span>}
                </div>))}
            </div>
          ))}
        </div>
      )}

      {grants.data && (grants.data.given.length > 0 || grants.data.received.length > 0) && (
        <div className="card stack-sm">
          <h2>Caregiver access</h2>
          {grants.data.given.map((g) => (
            <div key={g.id} className="row between card-flat"><div><b>{g.caregiverName}</b> <span className="muted small">{g.caregiverEmail}</span><div className="small">{g.permission === 'manage' ? 'Can edit' : 'View only'} · {g.memberIds.includes('*') ? 'everyone' : `${g.memberIds.length} person${g.memberIds.length === 1 ? '' : 's'}`}</div></div>
              <button className="btn btn-danger btn-sm" onClick={() => setRevoke({ id: g.id, label: `Stop sharing with ${g.caregiverName}?` })}>Revoke</button></div>
          ))}
          {grants.data.received.map((g) => (
            <div key={g.id} className="row between card-flat"><div>Access to <b>{g.ownerName}</b>’s family <span className="badge">{g.permission === 'manage' ? 'Can edit' : 'View only'}</span></div>
              <button className="btn btn-outline btn-sm" onClick={() => setRevoke({ id: g.id, label: `Leave ${g.ownerName}’s family?` })}>Leave</button></div>
          ))}
        </div>
      )}

      {modal === 'add' && <MemberModal onClose={() => setModal(null)} onSaved={reloadAll} />}
      {modal === 'share' && <ShareModal members={mem} onClose={() => setModal(null)} onSaved={reloadAll} />}
      {modal === 'join' && <JoinModal onClose={() => setModal(null)} onSaved={reloadAll} />}
      {revoke && (
        <ConfirmModal title={revoke.label} confirmLabel="Confirm" danger busy={busy} onClose={() => setRevoke(null)}
          onConfirm={() => void run(async () => { await api.del(`/family/sharing/${revoke.id}`); setRevoke(null); reloadAll(); }, 'Access updated.')}>Access ends immediately.</ConfirmModal>
      )}
    </div>
  );
}

export function FamilyPage() {
  const { memberId } = useParams();
  return (
    <div className="stack">
      {!memberId && <PageHead title="Family Medicine Centre">One account for everyone you care for: separate medicine lists, prescriptions, refill planning and caregiver access.</PageHead>}
      <RequireAuth role="user" reason="Sign in to manage your family’s medicines. Their information stays private to you.">
        {memberId ? <MemberDetail memberId={memberId} /> : <FamilyHome />}
      </RequireAuth>
    </div>
  );
}
