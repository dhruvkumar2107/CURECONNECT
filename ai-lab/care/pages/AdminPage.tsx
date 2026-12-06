import React, { useState } from 'react';
import { Download, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../api';
import { MedicineSearch } from '../MedicineSearch';
import { RequireAuth } from '../session';
import type { AdminPharmacy, Medicine } from '../types';
import { Callout, ConfirmModal, Empty, ErrorState, Field, Modal, PageHead, Skeletons, dateOnly, dateTime, today, useAction, useAsync } from '../ui';

interface Notice { id: string; medicineId: string | null; title: string; body: string; severity: string; sourceName: string; sourceUrl: string | null; publishedOn: string }

function Decide({ p, decision, onClose, onDone }: { p: AdminPharmacy; decision: 'verify' | 'reject' | 'suspend'; onClose: () => void; onDone: () => void }) {
  const { busy, run } = useAction();
  const [note, setNote] = useState('');
  const need = decision !== 'verify';
  return (
    <Modal title={`${decision === 'verify' ? 'Verify' : decision === 'reject' ? 'Request changes for' : 'Suspend'} ${p.name}`} onClose={onClose}
      footer={<><button className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button className={`btn ${decision === 'verify' ? 'btn-primary' : 'btn-danger'}`} disabled={busy || (decision === 'reject' && !note.trim())}
          onClick={() => void run(async () => { await api.post(`/admin/pharmacies/${p.id}/decision`, { decision, note: note.trim() || undefined }); onDone(); onClose(); }, 'Decision recorded.')}>Confirm</button></>}>
      <Field label={need ? 'Reason (shown to the pharmacy)' : 'Note (optional)'}><textarea maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {decision === 'verify' && <p className="small muted" style={{ marginTop: 8 }}>Verify only after opening the licence document and checking it matches the licence number. This confirms the pharmacy’s paperwork, not individual products.</p>}
    </Modal>
  );
}

function Queue() {
  const q = useAsync(() => api.get<{ pharmacies: AdminPharmacy[] }>('/admin/pharmacies'), []);
  const { run } = useAction();
  const [d, setD] = useState<{ p: AdminPharmacy; decision: 'verify' | 'reject' | 'suspend' } | null>(null);
  if (q.loading && !q.data) return <Skeletons n={3} h={110} />;
  if (q.error) return <ErrorState message={q.error} onRetry={() => void q.reload()} />;
  const list = q.data?.pharmacies ?? [];
  if (!list.length) return <div className="card"><Empty icon={<ShieldCheck size={24} />} title="Nothing to review">Pharmacies appear here once they submit for verification.</Empty></div>;
  return (
    <div className="stack">
      {list.map((p) => (
        <article key={p.id} className="card stack-sm">
          <div className="row between"><div><h3>{p.name}</h3><p className="muted small">{p.address}</p></div><span className={`badge ${p.verificationStatus === 'verified' ? 'green' : p.verificationStatus === 'pending' ? 'yellow' : 'red'}`}>{p.verificationStatus}</span></div>
          <dl className="kv" style={{ margin: 0 }}>
            <dt>Licence number</dt><dd>{p.licenseNumber || '—'}</dd>
            <dt>Location</dt><dd>{p.locationConfirmed && p.location ? `${p.location.lat.toFixed(4)}, ${p.location.lng.toFixed(4)}` : 'Not confirmed'}</dd>
            <dt>Submitted</dt><dd>{p.submittedAt ? dateTime(p.submittedAt) : '—'}</dd>
            {p.reviewNote && <><dt>Last note</dt><dd>{p.reviewNote}</dd></>}
          </dl>
          <div className="row">{p.documents.map((doc) => <button key={doc.id} className="btn btn-outline btn-sm" onClick={() => void run(() => api.download(`/admin/pharmacies/${p.id}/documents/${doc.id}`, doc.name))}><Download size={14} /> {doc.name}</button>)}
            {p.documents.length === 0 && <span className="small muted">No documents.</span>}</div>
          <div className="row">
            {p.verificationStatus !== 'verified' && <button className="btn btn-primary btn-sm" onClick={() => setD({ p, decision: 'verify' })}>Verify</button>}
            {p.verificationStatus !== 'rejected' && <button className="btn btn-outline btn-sm" onClick={() => setD({ p, decision: 'reject' })}>Request changes</button>}
            {p.verificationStatus !== 'suspended' && <button className="btn btn-danger btn-sm" onClick={() => setD({ p, decision: 'suspend' })}>Suspend</button>}
          </div>
        </article>
      ))}
      {d && <Decide p={d.p} decision={d.decision} onClose={() => setD(null)} onDone={() => void q.reload(true)} />}
    </div>
  );
}

function Notices() {
  const n = useAsync(() => api.get<{ notices: Notice[] }>('/admin/notices'), []);
  const { busy, run } = useAction();
  const [med, setMed] = useState<Medicine | null>(null);
  const [f, setF] = useState({ title: '', body: '', severity: 'info', sourceName: '', sourceUrl: '', publishedOn: today() });
  const [del, setDel] = useState<Notice | null>(null);
  return (
    <div className="stack">
      <form className="card stack" onSubmit={async (e) => {
        e.preventDefault();
        const r = await run(() => api.post('/admin/notices', { ...f, sourceUrl: f.sourceUrl || undefined, medicineId: med?.id }), 'Notice published.');
        if (r) { setF({ ...f, title: '', body: '', sourceName: '', sourceUrl: '' }); setMed(null); void n.reload(true); }
      }}>
        <h2>Add a safety notice</h2>
        <p className="small muted">Only publish notices that come from a named, citable source (for example a regulator’s alert). The source is shown to users.</p>
        <div className="stack-sm"><span className="small" style={{ fontWeight: 600 }}>Medicine {med ? `— ${med.name}` : '(leave empty for a general notice)'}</span>
          <MedicineSearch large={false} clearOnPick onPick={setMed} placeholder="Search a medicine…" /></div>
        <div className="form-grid">
          <Field label="Title"><input type="text" required maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Severity"><select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}><option value="info">Information</option><option value="caution">Caution</option><option value="warning">Warning</option></select></Field>
          <Field label="Notice text" className="full"><textarea required maxLength={800} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
          <Field label="Source name"><input type="text" required maxLength={120} value={f.sourceName} onChange={(e) => setF({ ...f, sourceName: e.target.value })} /></Field>
          <Field label="Source link (optional)"><input type="url" maxLength={300} value={f.sourceUrl} onChange={(e) => setF({ ...f, sourceUrl: e.target.value })} placeholder="https://…" /></Field>
          <Field label="Published on"><input type="date" required max={today()} value={f.publishedOn} onChange={(e) => setF({ ...f, publishedOn: e.target.value })} /></Field>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn btn-primary" disabled={busy}>Publish notice</button></div>
      </form>
      {n.error && <ErrorState message={n.error} onRetry={() => void n.reload()} />}
      {n.data?.notices.map((x) => (
        <div key={x.id} className="card row between"><div><b>{x.title}</b> <span className="badge">{x.severity}</span><div className="small">{x.body}</div><div className="tiny muted">{x.sourceName} · {dateOnly(x.publishedOn)}{x.medicineId ? '' : ' · general'}</div></div>
          <button className="icon-btn" aria-label={`Delete ${x.title}`} onClick={() => setDel(x)}><Trash2 size={16} /></button></div>))}
      {del && <ConfirmModal title="Delete this notice?" confirmLabel="Delete" danger busy={busy} onClose={() => setDel(null)} onConfirm={() => void run(async () => { await api.del(`/admin/notices/${del.id}`); setDel(null); void n.reload(true); }, 'Notice deleted.')}>It will no longer appear on passports.</ConfirmModal>}
    </div>
  );
}

function Checks() {
  const { busy, run } = useAction();
  const [med, setMed] = useState<Medicine | null>(null);
  const [pharmacies, setPharmacies] = useState<{ id: string; name: string }[] | null>(null);
  const q = useAsync(() => api.get<{ pharmacies: AdminPharmacy[] }>('/admin/pharmacies'), []);
  const [f, setF] = useState({ pharmacyId: '', batchNumber: '', source: '', reference: '', result: 'matched', note: '', checkedOn: today() });
  void pharmacies; void setPharmacies;
  return (
    <form className="card stack" onSubmit={async (e) => {
      e.preventDefault();
      if (!med) return;
      const r = await run(() => api.post('/admin/checks', { ...f, medicineId: med.id, batchNumber: f.batchNumber || undefined, note: f.note || undefined }), 'Independent check recorded.');
      if (r) { setF({ ...f, batchNumber: '', reference: '', note: '' }); }
    }}>
      <h2>Record an independent check</h2>
      <Callout>Record only checks actually carried out, with the source and reference. The passport shows this as an independent check and never as a guarantee of authenticity.</Callout>
      <div className="stack-sm"><span className="small" style={{ fontWeight: 600 }}>Medicine {med ? `— ${med.name}` : ''}</span><MedicineSearch large={false} onPick={setMed} placeholder="Search a medicine…" /></div>
      <div className="form-grid">
        <Field label="Pharmacy"><select required value={f.pharmacyId} onChange={(e) => setF({ ...f, pharmacyId: e.target.value })}><option value="">Choose…</option>{q.data?.pharmacies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Batch number (optional)"><input type="text" maxLength={60} value={f.batchNumber} onChange={(e) => setF({ ...f, batchNumber: e.target.value })} /></Field>
        <Field label="Source of the check"><input type="text" required maxLength={160} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
        <Field label="Reference"><input type="text" required maxLength={200} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="Result"><select value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}><option value="matched">Matched</option><option value="not_matched">Did not match</option></select></Field>
        <Field label="Checked on"><input type="date" required max={today()} value={f.checkedOn} onChange={(e) => setF({ ...f, checkedOn: e.target.value })} /></Field>
        <Field label="Note (optional)" className="full"><input type="text" maxLength={400} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn btn-primary" disabled={busy || !med || !f.pharmacyId}>Record check</button></div>
    </form>
  );
}

export function AdminPage() {
  const [tab, setTab] = useState<'queue' | 'notices' | 'checks'>('queue');
  return (
    <div className="stack">
      <PageHead title="Administration">Review pharmacy verification requests and maintain sourced safety information for the Trust Passport.</PageHead>
      <RequireAuth role="admin" reason="Administrator sign-in required.">
        <div className="tabs" role="tablist">{([['queue', 'Verification queue'], ['notices', 'Safety notices'], ['checks', 'Independent checks']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
        {tab === 'queue' && <Queue />}{tab === 'notices' && <Notices />}{tab === 'checks' && <Checks />}
      </RequireAuth>
    </div>
  );
}
