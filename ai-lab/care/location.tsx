import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { LocateFixed, MapPin, Search } from 'lucide-react';
import { api, errorText } from './api';
import type { LatLng } from './types';
import { MapView } from './MapView';
import { Callout, Modal } from './ui';

const KEY = 'care.location';
interface Ctx { loc: LatLng | null; setLoc: (l: LatLng | null) => void; open: () => void }
const LocationCtx = createContext<Ctx | null>(null);
export const useLocation = () => {
  const v = useContext(LocationCtx);
  if (!v) throw new Error('LocationProvider missing');
  return v;
};

const load = (): LatLng | null => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return v && Number.isFinite(v.lat) && Number.isFinite(v.lng) ? v : null;
  } catch { return null; }
};

export function LocationProvider({ children }: { children: React.ReactNode }) {
  const [loc, setLocState] = useState<LatLng | null>(load);
  const [picking, setPicking] = useState(false);
  const setLoc = useCallback((l: LatLng | null) => {
    setLocState(l);
    if (l) localStorage.setItem(KEY, JSON.stringify(l)); else localStorage.removeItem(KEY);
  }, []);
  const value = useMemo(() => ({ loc, setLoc, open: () => setPicking(true) }), [loc, setLoc]);
  return (
    <LocationCtx.Provider value={value}>
      {children}
      {picking && (
        <Modal title="Where are you searching?" wide onClose={() => setPicking(false)}>
          <LocationPicker value={loc} onChange={(l) => { setLoc(l); setPicking(false); }} />
        </Modal>
      )}
    </LocationCtx.Provider>
  );
}

/** Compact "Searching near …" control shown at the top of location-aware pages. */
export function LocationBar() {
  const { loc, open } = useLocation();
  return (
    <div className="card-flat row" style={{ marginBottom: 16 }}>
      <MapPin size={18} color="#1b66d1" aria-hidden="true" />
      <div className="grow">
        {loc ? <><b>Searching near</b> <span>{loc.label ?? `${loc.lat.toFixed(3)}, ${loc.lng.toFixed(3)}`}</span></> : <b>Set your location to see distances and nearby pharmacies</b>}
      </div>
      <button className="btn btn-outline btn-sm" onClick={open}>{loc ? 'Change' : 'Set location'}</button>
    </div>
  );
}

/** Pick a place by GPS, by searching, or by tapping the map. `onChange` fires on every explicit choice. */
export function LocationPicker({ value, onChange, height = 'md', allowConfirm = false }: { value: LatLng | null; onChange: (l: LatLng) => void; height?: 'sm' | 'md' | 'lg'; allowConfirm?: boolean }) {
  const [q, setQ] = useState('');
  const [places, setPlaces] = useState<LatLng[]>([]);
  const [busy, setBusy] = useState<'gps' | 'search' | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<LatLng | null>(value);

  const choose = (l: LatLng) => {
    setDraft(l); setPlaces([]);
    if (!allowConfirm) onChange(l);
  };
  const gps = () => {
    if (!('geolocation' in navigator)) return setError('Your browser cannot share its location. Search for a place or tap the map instead.');
    setBusy('gps'); setError('');
    navigator.geolocation.getCurrentPosition(
      (p) => { setBusy(null); choose({ lat: +p.coords.latitude.toFixed(5), lng: +p.coords.longitude.toFixed(5), label: 'My current location' }); },
      (e) => { setBusy(null); setError(e.code === 1 ? 'Location permission was denied. Search for a place or tap the map instead.' : 'Could not detect your location. Search for a place or tap the map instead.'); },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  };
  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (q.trim().length < 3) return;
    setBusy('search'); setError('');
    try {
      const r = await api.get<{ places: { label: string; lat: number; lng: number }[] }>(`/geocode?q=${encodeURIComponent(q.trim())}`);
      setPlaces(r.places);
      if (!r.places.length) setError('No places found. Try a nearby landmark or tap the map.');
    } catch (err) { setError(errorText(err)); } finally { setBusy(null); }
  };

  return (
    <div className="stack">
      <div className="row">
        <button type="button" className="btn btn-outline" onClick={gps} disabled={busy === 'gps'}><LocateFixed size={16} /> {busy === 'gps' ? 'Locating…' : 'Use my location'}</button>
        <form className="row grow" onSubmit={search} style={{ flexWrap: 'nowrap' }}>
          <div className="search-box grow">
            <Search size={16} />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a place or area, e.g. Koramangala" aria-label="Search for a place" style={{ minHeight: 40, fontSize: 15 }} />
          </div>
          <button className="btn btn-primary" disabled={busy === 'search' || q.trim().length < 3}>Search</button>
        </form>
      </div>
      {error && <Callout kind="warn">{error}</Callout>}
      {places.length > 0 && (
        <ul className="plain card-flat" aria-label="Search results">
          {places.map((p, i) => (
            <li key={`${p.lat},${p.lng},${i}`}><button type="button" className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', textAlign: 'left' }} onClick={() => choose({ lat: +p.lat.toFixed(5), lng: +p.lng.toFixed(5), label: (p.label ?? '').split(',').slice(0, 3).join(',') })}>
              <MapPin size={15} /> {p.label}</button></li>
          ))}
        </ul>
      )}
      <MapView
        label="Map. Tap anywhere to choose a location."
        height={height}
        pins={draft ? [{ id: 'me', lat: draft.lat, lng: draft.lng, color: 'me', title: draft.label ?? 'Chosen location' }] : []}
        fitKey={draft ? `${draft.lat},${draft.lng}` : 'none'}
        onMapClick={(p) => choose({ lat: +p.lat.toFixed(5), lng: +p.lng.toFixed(5), label: 'Pinned on map' })}
        hint="Tap the map to drop a pin"
      />
      <div className="row between">
        <span className="small muted">{draft ? <>Chosen: <b>{draft.label ?? `${draft.lat}, ${draft.lng}`}</b></> : 'No location chosen yet.'}</span>
        {allowConfirm && <button type="button" className="btn btn-primary" disabled={!draft} onClick={() => draft && onChange(draft)}>Use this location</button>}
      </div>
    </div>
  );
}
