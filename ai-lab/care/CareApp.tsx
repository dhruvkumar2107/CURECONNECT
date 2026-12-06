import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation as useRouterLocation } from 'react-router-dom';
import { Activity, BadgeCheck, Bell, Building2, ChevronDown, LineChart, ListChecks, LogOut, Map as MapIcon, Search, ShieldCheck, Siren, Sparkles, UserRound, Users } from 'lucide-react';
import { AiLabApp } from '../AiLabApp';
import { logout as gateLogout } from '../api';
import { useSession } from './session';
import { timeAgo } from './ui';
import { FindPage } from './pages/FindPage';
import { SosPage } from './pages/SosPage';
import { RadarPage } from './pages/RadarPage';
import { MissionPage } from './pages/MissionPage';
import { FamilyPage } from './pages/FamilyPage';
import { InsightsPage } from './pages/InsightsPage';
import { PassportPage } from './pages/PassportPage';
import { PharmacyPage } from './pages/PharmacyPage';
import { AdminPage } from './pages/AdminPage';
import { AccountPage } from './pages/AccountPage';
import './care.css';

const NAV = [
  { to: '/', label: 'Find Medicines', icon: Search, end: true },
  { to: '/sos', label: 'Medicine SOS', icon: Siren },
  { to: '/radar', label: 'Availability Radar', icon: MapIcon },
  { to: '/mission', label: 'Medicine Mission', icon: ListChecks },
  { to: '/family', label: 'Family Centre', icon: Users },
  { to: '/insights', label: 'Shortage Insights', icon: LineChart },
  { to: '/passport', label: 'Trust Passport', icon: BadgeCheck },
];

function Bell_() {
  const { notifications, unread, markAllRead } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, []);
  const linkFor = (l: string | null) => (l ? `#${l}` : undefined);
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button className="icon-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Bell size={19} />{unread > 0 && <span className="bell-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="pop" role="dialog" aria-label="Notifications">
          <div className="pop-head"><b>Notifications</b><button className="btn btn-ghost btn-sm" onClick={() => void markAllRead()} disabled={!unread}>Mark all read</button></div>
          <div className="pop-list">
            {notifications.length === 0 && <p className="muted small" style={{ padding: 18, textAlign: 'center' }}>Nothing yet. Pharmacy replies and refill reminders show up here.</p>}
            {notifications.map((n) => (
              <a key={n.id} href={linkFor(n.link)} className={`pop-item ${n.readAt ? '' : 'unread'}`} onClick={() => setOpen(false)}>
                <b>{n.title}</b><span className="small muted">{n.body}</span><span className="tiny muted" style={{ display: 'block' }}>{timeAgo(n.createdAt)}</span>
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AccountMenu() {
  const { user, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, []);
  if (!user) return <Link className="btn btn-primary btn-sm" to="/account">Sign in</Link>;
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button className="btn btn-outline btn-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {user.role === 'partner' ? <Building2 size={15} /> : user.role === 'admin' ? <ShieldCheck size={15} /> : <UserRound size={15} />}
        <span className="truncate" style={{ maxWidth: 120 }}>{user.name.split(' ')[0]}</span><ChevronDown size={14} />
      </button>
      {open && (
        <div className="pop" style={{ width: 240 }}>
          <div className="pop-head" style={{ display: 'block' }}><b>{user.name}</b><div className="small muted truncate">{user.email}</div><span className="badge teal" style={{ marginTop: 6 }}>{user.role === 'partner' ? 'Pharmacy account' : user.role === 'admin' ? 'Administrator' : 'Customer account'}</span></div>
          <div style={{ padding: 8 }} className="stack-sm">
            <Link to="/account" className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start' }} onClick={() => setOpen(false)}><UserRound size={15} /> Account &amp; activity log</Link>
            <button className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpen(false); void signOut(); }}><LogOut size={15} /> Sign out of account</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function CareApp() {
  const { user } = useSession();
  const route = useRouterLocation();
  useEffect(() => { window.scrollTo({ top: 0 }); }, [route.pathname]);

  if (route.pathname === '/assistant') {
    return <AiLabApp />;
  }

  const extra = [
    ...(user?.role === 'partner' ? [{ to: '/pharmacy', label: 'My Pharmacy', icon: Building2 }] : []),
    ...(user?.role === 'admin' ? [{ to: '/admin', label: 'Admin', icon: ShieldCheck }] : []),
  ];
  return (
    <div className="care">
      <a href="#main" className="sr-only" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
      <header className="care-header">
        <div className="care-header-inner">
          <Link to="/" className="care-brand" aria-label="CureConnect home">
            <span className="mark"><Activity size={19} /></span>
            <span>CureConnect<small>Medicine discovery &amp; pharmacy network</small></span>
          </Link>
          <div className="right row" style={{ gap: 6 }}>
            {user && <Bell_ />}
            <AccountMenu />
          </div>
        </div>
        <div className="care-nav-wrap">
          <nav className="care-nav" aria-label="Main">
            {NAV.map((n) => (<NavLink key={n.to} to={n.to} end={n.end}><n.icon size={16} aria-hidden="true" />{n.label}</NavLink>))}
            <span className="nav-sep" aria-hidden="true" />
            <NavLink to="/assistant"><Sparkles size={16} aria-hidden="true" />AI Assistant</NavLink>
            {extra.map((n) => (<NavLink key={n.to} to={n.to}><n.icon size={16} aria-hidden="true" />{n.label}</NavLink>))}
          </nav>
        </div>
      </header>
      <main className="care-main" id="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<FindPage />} />
          <Route path="/sos" element={<SosPage />} />
          <Route path="/radar" element={<RadarPage />} />
          <Route path="/mission" element={<MissionPage />} />
          <Route path="/family" element={<FamilyPage />} />
          <Route path="/family/:memberId" element={<FamilyPage />} />
          <Route path="/insights" element={<InsightsPage />} />
          <Route path="/passport" element={<PassportPage />} />
          <Route path="/passport/:medicineId" element={<PassportPage />} />
          <Route path="/pharmacy" element={<PharmacyPage />} />
          <Route path="/pharmacy/:tab" element={<PharmacyPage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="*" element={<FindPage />} />
        </Routes>
      </main>
      <footer className="care-footer">
        <p>
          CureConnect shows what pharmacies report; it does not guarantee stock or authenticity. For emergencies call <b>112</b>.{' '}
          Map tiles by OpenStreetMap contributors. <a href="https://docs.google.com/forms/d/e/1FAIpQLScaiqspbICUd5uRcLbRfz4q_tLuJA0qyLdlamIjuPmSqPZr-Q/viewform" target="_blank" rel="noopener noreferrer">Share your feedback (1 min)</a>{' · '}<a href="/ai-lab/" onClick={async (e) => { e.preventDefault(); await gateLogout(); window.location.reload(); }}>Leave the AI Lab</a>
        </p>
      </footer>
    </div>
  );
}
