import React, { useEffect, useId, useRef, useState } from 'react';
import { Pill, Search } from 'lucide-react';
import { api } from './api';
import type { Medicine } from './types';

/** Type-ahead over the medicine catalogue (keyboard accessible combobox). */
export function MedicineSearch({ onPick, placeholder = 'Search a medicine, e.g. Dolo 650 or paracetamol', autoFocus, clearOnPick, large = true, initial = '' }: {
  onPick: (m: Medicine) => void; placeholder?: string; autoFocus?: boolean; clearOnPick?: boolean; large?: boolean; initial?: string;
}) {
  const [q, setQ] = useState(initial);
  const [items, setItems] = useState<Medicine[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const skip = useRef(false);

  useEffect(() => {
    if (skip.current) { skip.current = false; return undefined; }
    const term = q.trim();
    if (term.length < 2) { setItems([]); return undefined; }
    setLoading(true);
    const t = window.setTimeout(() => {
      api.get<{ medicines: Medicine[] }>(`/medicines?q=${encodeURIComponent(term)}&limit=8`)
        .then((r) => { setItems(r.medicines); setActive(0); setOpen(true); })
        .catch(() => setItems([]))
        .finally(() => setLoading(false));
    }, 220);
    return () => window.clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, []);

  const pick = (m: Medicine) => {
    skip.current = true;
    setQ(clearOnPick ? '' : m.name);
    setOpen(false);
    setItems([]);
    onPick(m);
  };

  return (
    <div className="search-box" ref={box}>
      <Search size={18} aria-hidden="true" />
      <input
        type="search" role="combobox" aria-expanded={open && items.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list" autoComplete="off" autoFocus={autoFocus}
        value={q} placeholder={placeholder} aria-label="Search medicines"
        style={large ? undefined : { minHeight: 40, fontSize: 15 }}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => items.length && setOpen(true)}
        onKeyDown={(e) => {
          if (!open || !items.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % items.length); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + items.length) % items.length); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(items[active]); }
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && (items.length > 0 || (!loading && q.trim().length >= 2)) && (
        <div className="suggest" role="listbox" id={`${id}-list`}>
          {items.map((m, i) => (
            <button type="button" role="option" key={m.id} aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => pick(m)}>
              <span><Pill size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} /><b>{m.name}</b> <span className="muted small">{m.genericName}</span></span>
              {m.requiresPrescription && <span className="badge blue">Rx</span>}
            </button>
          ))}
          {!items.length && <div className="muted small" style={{ padding: 12 }}>No medicine found in the catalogue. Try Medicine SOS to ask nearby pharmacies.</div>}
        </div>
      )}
    </div>
  );
}
