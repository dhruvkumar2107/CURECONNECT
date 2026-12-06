import React from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, BadgeCheck, Building2, Check, ExternalLink, Info, Minus, Pill, ShieldCheck, ShieldQuestion } from 'lucide-react';
import { api } from '../api';
import { MedicineSearch } from '../MedicineSearch';
import type { Passport, PassportListing } from '../types';
import { Callout, Empty, ErrorState, PageHead, Skeletons, SourceTag, StatusBadge, VerifiedAt, dateOnly, dateTime, rupees, useAsync } from '../ui';

const LEVEL = { info: 'ok', caution: 'warn', warning: 'danger' } as const;

function Listing({ l, medicineId, only }: { l: PassportListing; medicineId: string; only: boolean }) {
  const p = l.pharmacyProvided;
  const independent = l.independentChecks;
  return (
    <section className="card stack" aria-label={`Listing at ${l.pharmacy.name}`}>
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div><h3><Building2 size={16} style={{ verticalAlign: '-2px', marginRight: 6 }} />{l.pharmacy.name}</h3><p className="muted small">{l.pharmacy.address}</p></div>
        <div className="row">
          {l.pharmacy.verified ? <span className="badge teal"><ShieldCheck size={13} /> Pharmacy verified{l.pharmacy.verifiedAt ? ` ${dateOnly(l.pharmacy.verifiedAt)}` : ''}</span> : <span className="badge yellow"><ShieldQuestion size={13} /> Pharmacy not verified</span>}
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card soft stack-sm">
          <div className="row between"><b>Stock</b><SourceTag kind="pharmacy_provided" /></div>
          <StatusBadge color={l.stock.color} label={l.stock.label} />
          <p className="small">{l.stock.reason}</p>
          <VerifiedAt iso={l.stock.lastVerifiedAt} verbose />
        </div>
        <div className="card soft stack-sm">
          <div className="row between"><b>Product details</b><SourceTag kind="pharmacy_provided" /></div>
          <dl className="kv" style={{ margin: 0 }}>
            <dt>Manufacturer</dt><dd>{p.manufacturer ?? <span className="muted">Not supplied</span>}</dd>
            <dt>Batch number</dt><dd>{p.batchNumber ?? <span className="muted">Not supplied</span>}</dd>
            <dt>Expiry date</dt><dd>{p.expiryDate ? dateOnly(p.expiryDate) : <span className="muted">Not supplied</span>}</dd>
            <dt>Listed price</dt><dd>{p.price != null ? rupees(p.price) : <span className="muted">Not supplied</span>}</dd>
          </dl>
          <p className="tiny muted">Typed in by the pharmacy. Always compare it with the pack you receive.</p>
        </div>
      </div>

      {l.notices.map((n) => <Callout key={n.title} kind={LEVEL[n.level as keyof typeof LEVEL] ?? 'info'}><b>{n.title}.</b> {n.body}</Callout>)}

      <div>
        <h3 style={{ marginBottom: 4 }}>What has been checked</h3>
        {l.checklist.map((c) => (
          <div key={c.key} className="check-row">
            <span className={`check-icon ${c.state}`} aria-hidden="true">{c.state === 'yes' ? <Check size={14} /> : <Minus size={14} />}</span>
            <div><span style={{ fontWeight: 600 }}>{c.label}</span> <span className="visually-hidden sr-only">{c.state === 'yes' ? '— yes' : '— no'}</span><div className="small muted">{c.detail}</div></div>
            {c.source && <SourceTag kind={c.source === 'independent' ? 'independent' : 'pharmacy_provided'} />}
          </div>
        ))}
      </div>

      {independent.length > 0 && (
        <div className="card soft stack-sm">
          <div className="row between"><b>Independent checks</b><SourceTag kind="independent" /></div>
          {independent.map((c) => (
            <div key={c.reference} className="small"><b>{c.result === 'matched' ? 'Matched' : 'Did not match'}</b>{c.batchNumber && ` · batch ${c.batchNumber}`} — {c.source} (ref. {c.reference}), checked {dateOnly(c.checkedOn)}.{c.note && <> {c.note}</>}</div>
          ))}
        </div>
      )}
      <div className="row"><Link className="btn btn-outline btn-sm" to={`/radar?medicineId=${medicineId}`}>See on the radar</Link>{l.pharmacy.phone && <a className="btn btn-outline btn-sm" href={`tel:${l.pharmacy.phone.replace(/[^+\d]/g, '')}`}>Call {l.pharmacy.phone}</a>}
        {!only && <Link className="btn btn-ghost btn-sm" to={`/passport/${medicineId}?pharmacyId=${l.pharmacy.id}`}>Only this listing</Link>}</div>
    </section>
  );
}

export function PassportPage() {
  const { medicineId } = useParams();
  const [params] = useSearchParams();
  const pharmacyId = params.get('pharmacyId') ?? undefined;
  const nav = useNavigate();
  const q = pharmacyId ? `?pharmacyId=${encodeURIComponent(pharmacyId)}` : '';
  const d = useAsync(() => api.get<{ ok: true } & Passport>(`/passport/${medicineId}${q}`), [medicineId, q], { enabled: !!medicineId });
  const x = d.data;

  return (
    <div className="stack">
      <PageHead title="Medicine Trust Passport">A transparent record of what is known about a medicine listing — and exactly who said it. We separate catalogue facts, details typed in by the pharmacy, and anything independently checked.</PageHead>
      <MedicineSearch initial={x?.medicine.name ?? ''} onPick={(m) => nav(`/passport/${m.id}`)} placeholder="Search a medicine to open its passport…" autoFocus={!medicineId} />

      <div className="grid grid-3" aria-label="How to read the source tags">
        <div className="card-flat stack-sm"><SourceTag kind="catalogue" /><span className="small muted">Product information from the CureConnect catalogue.</span></div>
        <div className="card-flat stack-sm"><SourceTag kind="pharmacy_provided" /><span className="small muted">Batch, expiry, manufacturer and stock — typed in by the pharmacy. <b>Not</b> independently verified.</span></div>
        <div className="card-flat stack-sm"><SourceTag kind="independent" /><span className="small muted">A check recorded by a CureConnect administrator with a named source and reference.</span></div>
      </div>

      {!medicineId && <div className="card"><Empty icon={<BadgeCheck size={24} />} title="Choose a medicine">Search above, or open a passport from the radar or any medicine page.</Empty></div>}
      {d.loading && medicineId && !x && <Skeletons n={3} h={140} />}
      {d.error && <ErrorState message={d.error} onRetry={() => void d.reload()} />}

      {x && (
        <article className="passport">
          <div className="passport-top">
            <Pill size={30} />
            <div className="grow"><h2>{x.medicine.name}</h2><div className="sub">{x.medicine.genericName} · {x.medicine.category}</div></div>
            <div className="row">{x.medicine.requiresPrescription && <span className="badge" style={{ background: 'rgba(255,255,255,.2)', color: '#fff' }}>Prescription only</span>}</div>
          </div>
          <div className="passport-body">
            <section className="stack-sm">
              <div className="row between"><h3>Product information</h3><SourceTag kind="catalogue" /></div>
              <p>{x.medicine.description || 'No description in the catalogue.'}</p>
              <dl className="kv" style={{ margin: 0 }}>
                <dt>Category</dt><dd>{x.medicine.category}</dd>
                <dt>Prescription</dt><dd>{x.medicine.requiresPrescription ? 'Required — valid prescription from a registered doctor' : 'Not listed as prescription-only'}</dd>
                <dt>Catalogue price</dt><dd>{rupees(x.medicine.catalogPrice)} <span className="muted small">(reference only — pharmacies set their own price)</span></dd>
              </dl>
            </section>

            {x.notices.length > 0 && (
              <section className="stack-sm"><h3>Safety notices</h3>
                {x.notices.map((n) => (
                  <Callout key={n.title + n.body} kind={LEVEL[n.level as keyof typeof LEVEL] ?? 'info'}>
                    <b>{n.title}.</b> {n.body}
                    {n.source && <div className="small" style={{ marginTop: 4 }}>Source: {n.source.url ? <a href={n.source.url} target="_blank" rel="noopener noreferrer">{n.source.name} <ExternalLink size={12} /></a> : n.source.name}, published {dateOnly(n.source.publishedOn)}.</div>}
                  </Callout>))}
              </section>
            )}

            <section className="stack">
              <div className="row between"><h3>Pharmacy listings ({x.listings.length})</h3>{pharmacyId && <Link className="btn btn-ghost btn-sm" to={`/passport/${x.medicine.id}`}>Show all listings</Link>}</div>
              {x.listings.length === 0 ? (
                <Empty icon={<Building2 size={24} />} title="No pharmacy has listed this medicine yet">When a pharmacy reports stock, its listing — with whatever batch and expiry details it provides — appears here.</Empty>
              ) : x.listings.map((l) => <Listing key={l.pharmacy.id} l={l} medicineId={x.medicine.id} only={!!pharmacyId} />)}
            </section>

            <section className="stack-sm">
              <h3>Before you buy or take it</h3>
              <ul style={{ margin: 0, paddingLeft: 20 }} className="small">{x.guidance.map((g) => <li key={g}>{g}</li>)}</ul>
            </section>

            <Callout icon={<Info size={18} />}>{x.statement}</Callout>
            <p className="tiny muted">Generated {dateTime(x.generatedAt)}. <AlertTriangle size={11} style={{ verticalAlign: '-1px' }} /> Information can change; always confirm with the pharmacist.</p>
          </div>
        </article>
      )}
    </div>
  );
}
