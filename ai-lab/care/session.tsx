import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, LogIn, ShieldCheck, UserPlus } from 'lucide-react';
import { api, errorText } from './api';
import type { CareUser, Features, Notification, Role } from './types';
import { Callout, Field, Loading, useToast } from './ui';

interface Session {
  user: CareUser | null; features: Features | null; tileUrl: string; loading: boolean; error: string | null;
  refresh: () => Promise<void>; signOut: () => Promise<void>;
  notifications: Notification[]; unread: number; markAllRead: () => Promise<void>; reloadNotifications: () => Promise<void>;
}
const Ctx = createContext<Session | null>(null);
export const useSession = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('SessionProvider missing');
  return v;
};

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const toast = useToast();
  const [user, setUser] = useState<CareUser | null>(null);
  const [features, setFeatures] = useState<Features | null>(null);
  const [tileUrl, setTileUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const seen = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ user: CareUser | null; features: Features; map: { tileUrl: string } }>('/me');
      setUser(r.user); setFeatures(r.features); setTileUrl(r.map.tileUrl); setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const reloadNotifications = useCallback(async () => {
    if (!user) return;
    try {
      const r = await api.get<{ items: Notification[]; unread: number }>('/notifications');
      r.items.forEach((n) => seen.current.add(n.id));
      setNotifications(r.items); setUnread(r.unread);
    } catch { /* the bell simply keeps its last state */ }
  }, [user]);

  // Live notifications (server-sent events) with a slow poll as a fallback.
  useEffect(() => {
    if (!user) { setNotifications([]); setUnread(0); return undefined; }
    void reloadNotifications();
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/ai-lab/care/events', { withCredentials: true });
      es.addEventListener('notification', (ev) => {
        const { notification } = JSON.parse((ev as MessageEvent).data) as { notification: Notification };
        if (seen.current.has(notification.id)) return;
        seen.current.add(notification.id);
        setNotifications((l) => [notification, ...l].slice(0, 50));
        setUnread((n) => n + 1);
        toast.push(`${notification.title}${notification.body ? ` — ${notification.body}` : ''}`, 'info');
        window.dispatchEvent(new CustomEvent('care:notification', { detail: notification }));
      });
    } catch { /* EventSource unavailable: polling covers it */ }
    const poll = window.setInterval(() => {
      void api.get<{ items: Notification[]; unread: number }>('/notifications').then((r) => {
        const fresh = r.items.filter((n) => !seen.current.has(n.id));
        fresh.forEach((n) => seen.current.add(n.id));
        setNotifications(r.items); setUnread(r.unread);
        if (fresh.length) window.dispatchEvent(new CustomEvent('care:notification', { detail: fresh[0] }));
      }).catch(() => undefined);
    }, 45000);
    return () => { es?.close(); window.clearInterval(poll); };
  }, [user, reloadNotifications, toast]);

  const signOut = useCallback(async () => {
    await api.post('/auth/logout').catch(() => undefined);
    setUser(null);
    toast.push('You have been signed out.', 'ok');
  }, [toast]);

  const markAllRead = useCallback(async () => {
    await api.post('/notifications/read', {}).catch(() => undefined);
    setNotifications((l) => l.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
    setUnread(0);
  }, []);

  const value = useMemo(() => ({ user, features, tileUrl, loading, error, refresh, signOut, notifications, unread, markAllRead, reloadNotifications }),
    [user, features, tileUrl, loading, error, refresh, signOut, notifications, unread, markAllRead, reloadNotifications]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// ── Sign-in / sign-up ────────────────────────────────────────────────────────
export function AuthPanel({ reason, initial = 'login' }: { reason?: string; initial?: 'login' | 'register' | 'partner' }) {
  const { refresh, features } = useSession();
  const toast = useToast();
  const [mode, setMode] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [f, setF] = useState({ name: '', email: '', password: '', pharmacyName: '', address: '', phone: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (mode === 'login') await api.post('/auth/login', { email: f.email, password: f.password });
      else if (mode === 'register') await api.post('/auth/register', { name: f.name, email: f.email, password: f.password });
      else await api.post('/auth/register-partner', { pharmacyName: f.pharmacyName, address: f.address, phone: f.phone, email: f.email, password: f.password });
      await refresh();
      toast.push(mode === 'login' ? 'Welcome back!' : 'Your account is ready.', 'ok');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (features && !features.accounts) {
    return <Callout kind="warn">Sign-in is not configured on this server yet. The site owner needs to set <code>FIREBASE_WEB_API_KEY</code> (see AI_LAB.md).</Callout>;
  }
  return (
    <div className="card" style={{ maxWidth: 520, margin: '0 auto' }}>
      <div className="stack">
        <div>
          <h2>{mode === 'login' ? 'Sign in to CureConnect' : mode === 'register' ? 'Create your account' : 'Register your pharmacy'}</h2>
          <p className="muted small" style={{ marginTop: 4 }}>{reason ?? 'Use your existing CureConnect account — the same email and password as the main site.'}</p>
        </div>
        <div className="seg" role="group" aria-label="Account type">
          <button type="button" aria-pressed={mode === 'login'} onClick={() => setMode('login')}><LogIn size={15} /> Sign in</button>
          <button type="button" aria-pressed={mode === 'register'} onClick={() => setMode('register')}><UserPlus size={15} /> New customer</button>
          <button type="button" aria-pressed={mode === 'partner'} onClick={() => setMode('partner')}><Building2 size={15} /> Pharmacy</button>
        </div>
        <form className="stack" onSubmit={submit}>
          {mode === 'register' && <Field label="Your name"><input type="text" required autoComplete="name" value={f.name} onChange={set('name')} maxLength={80} /></Field>}
          {mode === 'partner' && (
            <>
              <Field label="Pharmacy name"><input type="text" required value={f.pharmacyName} onChange={set('pharmacyName')} maxLength={120} /></Field>
              <Field label="Address"><input type="text" required autoComplete="street-address" value={f.address} onChange={set('address')} maxLength={240} /></Field>
              <Field label="Phone number" hint="Shown to customers who need to reach you."><input type="tel" required autoComplete="tel" value={f.phone} onChange={set('phone')} maxLength={24} /></Field>
            </>
          )}
          <Field label="Email"><input type="email" required autoComplete="email" value={f.email} onChange={set('email')} /></Field>
          <Field label="Password" hint={mode === 'login' ? undefined : 'At least 8 characters.'}>
            <input type="password" required minLength={8} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={f.password} onChange={set('password')} />
          </Field>
          {error && <Callout kind="danger">{error}</Callout>}
          <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Create pharmacy account'}</button>
        </form>
        {mode === 'partner' && <p className="muted small"><ShieldCheck size={14} style={{ verticalAlign: '-2px' }} /> After signing up you add your licence and map location. Your stock only shows as <b>confirmed</b>, and you can only answer Medicine SOS requests, after CureConnect verifies your pharmacy.</p>}
      </div>
    </div>
  );
}

/** Wraps a page that needs a signed-in account (optionally of a particular role). */
export function RequireAuth({ role, reason, children }: { role?: Role; reason?: string; children: React.ReactNode }) {
  const { user, loading, error } = useSession();
  if (loading) return <Loading />;
  if (error && !user) return <Callout kind="danger">{error}</Callout>;
  if (!user) return <AuthPanel reason={reason} />;
  if (role && user.role !== role) {
    const msg = role === 'user' ? 'This area is for customer accounts.' : role === 'partner' ? 'This area is for pharmacy accounts.' : 'This area is for administrators.';
    return (
      <div className="card"><Callout kind="warn">{msg} You are signed in as <b>{user.name}</b> ({user.role === 'partner' ? 'pharmacy' : user.role}).{' '}
        {user.role === 'partner' && <Link to="/pharmacy">Go to your pharmacy dashboard</Link>}</Callout></div>
    );
  }
  return <>{children}</>;
}
