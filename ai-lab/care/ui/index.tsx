import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleHelp, Info, Loader2, X, XCircle } from 'lucide-react';
import type { Color } from '../types';
import { errorText } from '../api';

// ── Formatting ──────────────────────────────────────────────────────────────
export const rupees = (n: number | null | undefined) => (n == null ? '—' : `₹${Number.isInteger(n) ? n : n.toFixed(2)}`);
export const km = (n: number | null | undefined) => (n == null ? '' : `${n < 10 ? n.toFixed(1) : Math.round(n)} km`);

export function timeAgo(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return 'never';
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
export const dateOnly = (iso: string | null | undefined) =>
  iso ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';
export const today = () => new Date().toISOString().slice(0, 10);

// ── Toasts ──────────────────────────────────────────────────────────────────
type Toast = { id: number; kind: 'info' | 'ok' | 'err'; text: string };
const ToastCtx = createContext<{ push: (text: string, kind?: Toast['kind']) => void }>({ push: () => undefined });
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setList((l) => [...l.slice(-3), { id, kind, text }]);
    window.setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), kind === 'err' ? 7000 : 4500);
  }, []);
  const value = useMemo(() => ({ push }), [push]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {list.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.kind === 'ok' ? <CheckCircle2 size={18} /> : t.kind === 'err' ? <XCircle size={18} /> : <Info size={18} />}
            <span>{t.text}</span>
            <button aria-label="Dismiss" onClick={() => setList((l) => l.filter((x) => x.id !== t.id))}><X size={15} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ── Async data ──────────────────────────────────────────────────────────────
export function useAsync<T>(loader: () => Promise<T>, deps: React.DependencyList, { enabled = true }: { enabled?: boolean } = {}) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: enabled });
  const seq = useRef(0);
  const run = useCallback(async (silent = false) => {
    const id = ++seq.current;
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await loader();
      if (id === seq.current) setState({ data, error: null, loading: false });
    } catch (e) {
      if (id === seq.current) setState((s) => ({ data: silent ? s.data : null, error: errorText(e), loading: false }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    if (enabled) void run();
    else setState({ data: null, error: null, loading: false });
    return () => { seq.current++; };
  }, [run, enabled]);
  return { ...state, reload: run, setData: (d: T | null) => setState((s) => ({ ...s, data: d })) };
}

/** Runs an async action with a busy flag, success/error toasts. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      if (success) toast.push(success, 'ok');
      return r;
    } catch (e) {
      toast.push(errorText(e), 'err');
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { busy, run };
}

// ── Building blocks ─────────────────────────────────────────────────────────
export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <div className="loading-row" role="status"><span className="spinner" /> {label}</div>;
}
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="callout danger" role="alert">
      <XCircle size={18} />
      <div className="grow"><b>Couldn’t load this.</b> {message}</div>
      {onRetry && <button className="btn btn-outline btn-sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}
export function Empty({ icon, title, children, action }: { icon: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="empty">
      <div className="art" aria-hidden="true">{icon}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div style={{ marginTop: 14 }}>{action}</div>}
    </div>
  );
}
export function Callout({ kind = 'info', children, icon }: { kind?: 'info' | 'warn' | 'danger' | 'ok'; children: React.ReactNode; icon?: React.ReactNode }) {
  const I = kind === 'warn' ? AlertTriangle : kind === 'danger' ? XCircle : kind === 'ok' ? CheckCircle2 : Info;
  return <div className={`callout ${kind === 'info' ? '' : kind}`} role={kind === 'danger' ? 'alert' : undefined}>{icon ?? <I size={18} />}<div className="grow">{children}</div></div>;
}
export function Skeletons({ n = 3, h = 70 }: { n?: number; h?: number }) {
  return <div className="stack-sm" aria-hidden="true">{Array.from({ length: n }, (_, i) => <div key={i} className="skeleton" style={{ height: h }} />)}</div>;
}
export function PageHead({ title, children, actions }: { title: string; children?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="page-head row between" style={{ alignItems: 'flex-end' }}>
      <div className="grow"><h1>{title}</h1>{children && <p>{children}</p>}</div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

const STATUS_ICON = { green: CheckCircle2, yellow: AlertTriangle, red: XCircle, grey: CircleHelp } as const;
/** Status is always conveyed by text + icon as well as colour. */
export function StatusBadge({ color, label }: { color: Color; label: string }) {
  const I = STATUS_ICON[color];
  return <span className={`status ${color}`}><I size={14} aria-hidden="true" />{label}</span>;
}

export function VerifiedAt({ iso, verbose = false }: { iso: string | null; verbose?: boolean }) {
  if (!iso) return <span className="muted small">Stock never verified</span>;
  return (
    <time className="muted small" dateTime={iso} title={dateTime(iso)}>
      {verbose ? `Stock last verified ${timeAgo(iso)} (${dateTime(iso)})` : `Verified ${timeAgo(iso)}`}
    </time>
  );
}

export function SourceTag({ kind }: { kind: 'catalogue' | 'pharmacy_provided' | 'independent' }) {
  const m = { catalogue: ['catalogue', 'CureConnect catalogue'], pharmacy_provided: ['pharmacy', 'Provided by pharmacy · not independently verified'], independent: ['independent', 'Independently checked'] } as const;
  return <span className={`src ${m[kind][0]}`}>{m[kind][1]}</span>;
}

export function Modal({ title, children, footer, onClose, wide, labelledBy }: { title: string; children: React.ReactNode; footer?: React.ReactNode; onClose: () => void; wide?: boolean; labelledBy?: string }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input,select,textarea,button:not([data-close])')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')];
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="care-modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`care-modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy ?? id} ref={ref}>
        <header><h2 id={labelledBy ?? id}>{title}</h2><button className="icon-btn" data-close aria-label="Close" onClick={onClose}><X size={18} /></button></header>
        {children}
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

export function ConfirmModal({ title, children, confirmLabel, danger, busy, onConfirm, onClose }: { title: string; children: React.ReactNode; confirmLabel: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button className="btn btn-outline" onClick={onClose}>Cancel</button>
      <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>{busy && <Loader2 size={15} className="spin" />}{confirmLabel}</button>
    </>}>
      <div className="small">{children}</div>
    </Modal>
  );
}

export function Drawer({ onClose, children, label }: { onClose: () => void; children: React.ReactNode; label: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="drawer-back" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={label}>{children}</aside>
    </>
  );
}

export function Field({ label, hint, children, className = '' }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return <label className={`field ${className}`}><span>{label}</span>{children}{hint && <span className="hint">{hint}</span>}</label>;
}
