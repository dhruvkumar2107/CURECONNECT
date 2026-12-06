import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BadgeCheck, ChevronDown, ChevronUp, ListChecks, LineChart, Map as MapIcon, Pill, Search, ShieldAlert, Siren, Sparkles, Users } from 'lucide-react';
import { api, qs } from '../api';
import { LocationBar, useLocation } from '../location';
import type { Medicine, RadarResult } from '../types';
import { Empty, ErrorState, Skeletons, StatusBadge, VerifiedAt, km, rupees, useAsync } from '../ui';

function Nearby({ medicine }: { medicine: Medicine }) {
  const { loc, open } = useLocation();
  const { data, error, loading, reload } = useAsync(
    () => api.get<RadarResult>(`/radar${qs({ medicineId: medicine.id, lat: loc?.lat, lng: loc?.lng, radiusKm: 10 })}`),
    [medicine.id, loc?.lat, loc?.lng],
  );
  if (loading) return <Skeletons n={2} h={44} />;
  if (error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!data) return null;
  const top = data.results.slice(0, 3);
  return (
    <div className="stack-sm" style={{ marginTop: 12 }}>
      <div className="row small">
        <span className="badge green">{data.counts.green} confirmed</span>
        <span className="badge yellow">{data.counts.yellow} need confirmation</span>
        <span className="badge red">{data.counts.red} unavailable</span>
        <span className="muted">within 10 km{loc ? '' : ' of the map centre'}</span>
      </div>
      {!loc && <p className="small muted"><button className="btn btn-ghost btn-sm" onClick={open}>Set your location</button> to see real distances.</p>}
      {top.length === 0 && <p className="small muted">No pharmacy within 10 km has reported this medicine yet. Try the radar with a wider range, or post a Medicine SOS.</p>}
      {top.map((r) => (
        <div key={r.pharmacy.id} className="row between card-flat" style={{ padding: '9px 12px' }}>
          <div className="grow"><b>{r.pharmacy.name}</b> <span className="muted small">{km(r.pharmacy.distanceKm)}</span><br /><VerifiedAt iso={r.lastVerifiedAt} /></div>
          <StatusBadge color={r.color} label={r.label} />
        </div>
      ))}
      <Link className="small" to={`/radar?medicineId=${medicine.id}`}>Open on the map →</Link>
    </div>
  );
}

function Result({ m }: { m: Medicine }) {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  return (
    <article className="card">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div className="grow">
          <h3><Pill size={16} style={{ verticalAlign: '-2px', marginRight: 6, color: '#0b8a7f' }} />{m.name}</h3>
          <p className="muted small">{m.genericName} · {m.category}</p>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {m.requiresPrescription && <span className="badge blue" title="A valid prescription is required">Prescription</span>}
          {m.isCritical && <span className="badge red">Time-critical</span>}
          {m.catalogPrice != null && <span className="badge">{rupees(m.catalogPrice)} <span className="tiny">catalogue</span></span>}
        </div>
      </div>
      {m.description && <p className="small" style={{ marginTop: 8 }}>{m.description}</p>}
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn btn-primary btn-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? <ChevronUp size={15} /> : <ChevronDown size={15} />} Nearby availability</button>
        <Link className="btn btn-outline btn-sm" to={`/radar?medicineId=${m.id}`}><MapIcon size={15} /> Map</Link>
        <Link className="btn btn-outline btn-sm" to={`/passport/${m.id}`}><BadgeCheck size={15} /> Trust passport</Link>
        <button className="btn btn-outline btn-sm" onClick={() => nav(`/mission?add=${m.id}`)}><ListChecks size={15} /> Add to mission</button>
        <Link className="btn btn-ghost btn-sm" to={`/sos?medicineId=${m.id}`}><Siren size={15} /> SOS</Link>
      </div>
      {open && <Nearby medicine={m} />}
    </article>
  );
}

const TILES = [
  { to: '/sos', icon: Siren, cls: 'red', title: 'Medicine SOS', text: 'Can’t find it? Ask verified pharmacies nearby and get replies with price and pickup time.' },
  { to: '/radar', icon: MapIcon, cls: '', title: 'Availability Radar', text: 'See which pharmacies near you have a medicine, and exactly when they last checked.' },
  { to: '/mission', icon: ListChecks, cls: 'teal', title: 'Medicine Mission', text: 'Need several medicines? Get a practical plan with the fewest pharmacy visits.' },
  { to: '/family', icon: Users, cls: 'teal', title: 'Family Centre', text: 'Manage medicines, prescriptions and refills for everyone you care for.' },
  { to: '/insights', icon: LineChart, cls: 'amber', title: 'Shortage Insights', text: 'Spot medicines whose reported availability is falling — with honest uncertainty.' },
  { to: '/passport', icon: BadgeCheck, cls: '', title: 'Trust Passport', text: 'See what a pharmacy told us about a medicine, and what has been independently checked.' },
];

export function FindPage() {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => { const t = window.setTimeout(() => setTerm(q.trim()), 250); return () => window.clearTimeout(t); }, [q]);

  const results = useAsync(() => api.get<{ medicines: Medicine[] }>(`/medicines?q=${encodeURIComponent(term)}&limit=24`), [term], { enabled: term.length >= 2 });
  const catalogue = useAsync(() => api.get<{ medicines: Medicine[] }>('/medicines?q=&limit=60'), []);
  const categories = useMemo(() => {
    const c = new Map<string, number>();
    for (const m of catalogue.data?.medicines ?? []) c.set(m.category, (c.get(m.category) ?? 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k]) => k);
  }, [catalogue.data]);

  return (
    <div className="stack" style={{ gap: 22 }}>
      <section className="hero-card">
        <div><h1>Find your medicine, and know how fresh the stock information is.</h1>
          <p style={{ marginTop: 8 }}>Search nearby pharmacies. Green means a verified pharmacy confirmed stock recently; yellow means call first. We never show unconfirmed stock as available.</p></div>
        <form className="search-box" role="search" onSubmit={(e) => e.preventDefault()}>
          <Search size={20} aria-hidden="true" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by brand, generic name or category — e.g. Dolo 650, metformin" aria-label="Search medicines" autoFocus />
        </form>
        {categories.length > 0 && (
          <div className="row" aria-label="Browse by category">
            {categories.map((c) => <button key={c} className="chip" onClick={() => setQ(c)}>{c}</button>)}
          </div>
        )}
      </section>

      <LocationBar />

      {term.length >= 2 ? (
        <section className="stack" aria-live="polite">
          {results.loading && <Skeletons n={3} h={110} />}
          {results.error && <ErrorState message={results.error} onRetry={() => void results.reload()} />}
          {results.data && results.data.medicines.length === 0 && (
            <div className="card"><Empty icon={<Search size={24} />} title={`No medicine found for “${term}”`} action={<Link className="btn btn-primary" to={`/sos?name=${encodeURIComponent(term)}`}><Siren size={16} /> Ask nearby pharmacies (Medicine SOS)</Link>}>
              It isn’t in the CureConnect catalogue. Check the spelling, or post a Medicine SOS and verified pharmacies near you can reply with availability and price.</Empty></div>
          )}
          {results.data?.medicines.map((m) => <Result key={m.id} m={m} />)}
          {results.data && results.data.medicines.length > 0 && (
            <div className="callout"><Siren size={18} /><div>Can’t find the right one? <Link to={`/sos?name=${encodeURIComponent(term)}`}>Send a Medicine SOS</Link> and nearby verified pharmacies will respond.</div></div>
          )}
        </section>
      ) : (
        <>
          <section>
            <h2 style={{ marginBottom: 12 }}>Everything for getting the right medicine</h2>
            <div className="grid grid-3">
              {TILES.map((t) => (
                <Link key={t.to} to={t.to} className={`feature-tile ${t.cls}`}>
                  <span className="ico"><t.icon size={20} /></span><b>{t.title}</b><span>{t.text}</span>
                </Link>
              ))}
              <Link to="/assistant" className="feature-tile">
                <span className="ico"><Sparkles size={20} /></span><b>AI Assistant</b><span>Understand reports and prescriptions, or prepare for a doctor visit. Educational only.</span>
              </Link>
            </div>
          </section>
          <div className="callout warn"><ShieldAlert size={18} /><div><b>How to read availability.</b> “Recently verified available” means a CureConnect-verified pharmacy confirmed that stock within the last 24 hours. Everything else needs a quick call. CureConnect is not a pharmacy and cannot guarantee stock or authenticity.</div></div>
        </>
      )}
    </div>
  );
}
