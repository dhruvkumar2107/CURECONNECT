import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { Color } from './types';
import { useSession } from './session';

export interface Pin { id: string; lat: number; lng: number; color: Color | 'me'; text?: string; title: string }
interface Props {
  pins: Pin[]; selectedId?: string | null; onSelect?: (id: string) => void; onMapClick?: (p: { lat: number; lng: number }) => void;
  circle?: { lat: number; lng: number; radiusKm: number } | null; line?: [number, number][] | null;
  fitKey?: string | number; height?: 'sm' | 'md' | 'lg'; hint?: string; label: string; initialCenter?: [number, number];
}
const DEFAULT_CENTER: [number, number] = [12.9716, 77.5946];

const icon = (p: Pin, selected: boolean) =>
  L.divIcon({
    className: `pin pin-${p.color}${selected ? ' sel' : ''}`,
    html: `<span><b>${p.text ? String(p.text).replace(/[<>&]/g, '') : ''}</b></span>`,
    iconSize: p.color === 'me' ? [18, 18] : [30, 30],
    iconAnchor: p.color === 'me' ? [9, 9] : [15, 33],
  });

/** Leaflet map on OpenStreetMap tiles. Markers use CSS classes (no inline styles) to satisfy the page CSP. */
export function MapView({ pins, selectedId, onSelect, onMapClick, circle, line, fitKey, height = 'lg', hint, label, initialCenter }: Props) {
  const { tileUrl } = useSession();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const extras = useRef<L.LayerGroup | null>(null);
  const clickRef = useRef(onMapClick);
  const selectRef = useRef(onSelect);
  clickRef.current = onMapClick;
  selectRef.current = onSelect;

  useEffect(() => {
    if (!el.current || map.current) return undefined;
    const m = L.map(el.current, { center: initialCenter ?? DEFAULT_CENTER, zoom: 12, zoomControl: true, attributionControl: true, scrollWheelZoom: true });
    L.tileLayer(tileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'origin', attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    extras.current = L.layerGroup().addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => clickRef.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tileUrl]);

  useEffect(() => {
    const g = layer.current;
    if (!g) return;
    g.clearLayers();
    for (const p of pins) {
      const mk = L.marker([p.lat, p.lng], { icon: icon(p, p.id === selectedId), title: p.title, keyboard: true, zIndexOffset: p.id === selectedId ? 1000 : 0 });
      if (p.color !== 'me') mk.on('click', () => selectRef.current?.(p.id));
      mk.addTo(g);
    }
  }, [pins, selectedId]);

  useEffect(() => {
    const g = extras.current;
    if (!g) return;
    g.clearLayers();
    if (circle) L.circle([circle.lat, circle.lng], { radius: circle.radiusKm * 1000, color: '#1b66d1', weight: 1.5, fillOpacity: 0.05, interactive: false }).addTo(g);
    if (line && line.length > 1) L.polyline(line, { color: '#0b8a7f', weight: 3, dashArray: '6 8', interactive: false }).addTo(g);
  }, [circle, line]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const pts: L.LatLngExpression[] = pins.map((p) => [p.lat, p.lng]);
    if (circle) {
      const b = L.circle([circle.lat, circle.lng], { radius: circle.radiusKm * 1000 }).getBounds();
      pts.push(b.getSouthWest(), b.getNorthEast());
    }
    if (pts.length === 1) m.setView(pts[0], 14);
    else if (pts.length > 1) m.fitBounds(L.latLngBounds(pts), { padding: [34, 34], maxZoom: 15 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  return (
    <div className="map-box">
      <div ref={el} className={`map-h-${height}`} role="application" aria-label={label} />
      {hint && <div className="map-hint">{hint}</div>}
    </div>
  );
}
