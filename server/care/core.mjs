// Shared building blocks used by every Care feature: audit log, notifications (persisted + live),
// the medicine catalogue, the pharmacy directory, and the stock-freshness rules.

import { HOUR, haversineKm, isoNow, toLatLng } from './util.mjs';
import { newId } from './store.mjs';

// The main site's partner sign-up writes this placeholder for every new pharmacy. It is not a real position.
const PLACEHOLDER_LOCATION = { lat: 12.9716, lng: 77.5946 };
const isPlaceholder = (l) => l && Math.abs(l.lat - PLACEHOLDER_LOCATION.lat) < 1e-6 && Math.abs(l.lng - PLACEHOLDER_LOCATION.lng) < 1e-6;

export const stockKey = (pharmacyId, medicineId) => `${pharmacyId}__${medicineId}`;

export function createCore({ store, config, now = () => Date.now() }) {
  const care = config.care;
  const freshMs = care.freshStockHours * HOUR;

  // ── Live notification hub (single instance; clients also poll as a fallback) ──
  const streams = new Map();
  const hub = {
    subscribe(uid, res) {
      if (!streams.has(uid)) streams.set(uid, new Set());
      streams.get(uid).add(res);
      return () => {
        streams.get(uid)?.delete(res);
        if (!streams.get(uid)?.size) streams.delete(uid);
      };
    },
    publish(uid, event) {
      for (const res of streams.get(uid) ?? []) {
        try {
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        } catch {
          /* closed connection is cleaned up by its own close handler */
        }
      }
    },
    connections: () => [...streams.values()].reduce((n, s) => n + s.size, 0),
  };

  const notifications = {
    /** `key` makes a notification idempotent (e.g. one refill reminder per medicine per run-out date). */
    async send(uid, { type, title, body, link, key }) {
      const id = key ? `${uid}__${key}`.slice(0, 200).replace(/\//g, '_') : newId();
      if (key && (await store.get('ailab_notifications', id))) return null;
      const doc = { userId: uid, type, title, body, link: link ?? null, createdAt: isoNow(now), readAt: null };
      await store.set('ailab_notifications', id, doc);
      hub.publish(uid, { type: 'notification', notification: { ...doc, id } });
      return id;
    },
    async list(uid, { limit = 50 } = {}) {
      const all = await store.list('ailab_notifications', { eq: { userId: uid } });
      all.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return { items: all.slice(0, limit), unread: all.filter((n) => !n.readAt).length };
    },
    async markRead(uid, ids) {
      const all = await store.list('ailab_notifications', { eq: { userId: uid } });
      const target = all.filter((n) => !n.readAt && (!ids || ids.includes(n.id)));
      await store.batch(target.map((n) => ({ op: 'merge', col: 'ailab_notifications', id: n.id, data: { readAt: isoNow(now) } })));
      return target.length;
    },
  };

  // ── Audit log ────────────────────────────────────────────────────────────
  const audit = {
    /**
     * @param actor    the signed-in user (or { id: 'system' })
     * @param action   dotted verb, e.g. "stock.update"
     * @param target   { type, id }
     * @param scope    uids who may see this entry in addition to the actor, e.g. { ownerUid, pharmacyId }
     */
    async log(actor, action, target, scope = {}, meta = {}) {
      await store.add('ailab_audit', {
        at: isoNow(now), actorId: actor.id, actorRole: actor.role ?? 'system', action,
        targetType: target.type, targetId: target.id, ownerUid: scope.ownerUid ?? null, pharmacyId: scope.pharmacyId ?? null, meta,
      });
    },
    async listFor(user, { limit = 100 } = {}) {
      const sets = [await store.list('ailab_audit', { eq: { actorId: user.id } }), await store.list('ailab_audit', { eq: { ownerUid: user.id } })];
      if (user.role === 'partner') sets.push(await store.list('ailab_audit', { eq: { pharmacyId: user.id } }));
      const seen = new Map();
      for (const s of sets) for (const e of s) seen.set(e.id, e);
      return [...seen.values()].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, limit);
    },
  };

  // ── Cached reads of shared data ──────────────────────────────────────────
  const cache = new Map();
  const cached = async (key, loader, ttl = 20000) => {
    const hit = cache.get(key);
    if (hit && hit.exp > now()) return hit.value;
    const value = await loader();
    cache.set(key, { value, exp: now() + ttl });
    return value;
  };
  const invalidate = (prefix) => {
    for (const k of cache.keys()) if (!prefix || k.startsWith(prefix)) cache.delete(k);
  };

  const catalog = {
    async all() {
      return cached('medicines', async () => (await store.list('medicines')).filter((m) => m.name));
    },
    async get(id) {
      return (await catalog.all()).find((m) => m.id === id) ?? null;
    },
    async search(q, { limit = 30 } = {}) {
      const needle = String(q || '').trim().toLowerCase();
      const meds = await catalog.all();
      if (!needle) return meds.slice(0, limit);
      const score = (m) => {
        const n = m.name.toLowerCase();
        const g = (m.genericName || '').toLowerCase();
        const c = (m.category || '').toLowerCase();
        if (n === needle) return 0;
        if (n.startsWith(needle)) return 1;
        if (n.includes(needle)) return 2;
        if (g.startsWith(needle)) return 3;
        if (g.includes(needle)) return 4;
        if (c.includes(needle)) return 5;
        return 99;
      };
      return meds
        .map((m) => [score(m), m])
        .filter(([s]) => s < 99)
        .sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name))
        .slice(0, limit)
        .map(([, m]) => m);
    },
  };

  const directory = {
    /** All pharmacies, merged with their Care verification profile. */
    async all() {
      return cached('pharmacies', async () => {
        const [docs, profiles] = await Promise.all([store.list('pharmacies'), store.list('ailab_pharmacy_profiles')]);
        const byId = new Map(profiles.map((p) => [p.id, p]));
        return docs.filter((d) => d.name).map((d) => directory.view(d, byId.get(d.id)));
      });
    },
    view(doc, profile) {
      const base = toLatLng(doc.location);
      const own = profile?.locationConfirmed ? toLatLng(profile.location) : null;
      let loc = own ?? base;
      let locationNote = null;
      if (!own && isPlaceholder(base)) {
        loc = null; // sign-up placeholder, not a real position
        locationNote = 'This pharmacy has not set its map location yet.';
      }
      return {
        id: doc.id,
        name: profile?.name || doc.name,
        address: profile?.address || doc.address || '',
        phone: profile?.phone || doc.phone || '',
        type: doc.type || 'Local Store',
        rating: doc.rating ?? 0,
        location: loc,
        locationNote,
        hours: profile?.hours ?? null,
        delivery: profile?.delivery ?? null,
        legacyInventory: Array.isArray(doc.inventory) ? doc.inventory : [],
        verification: {
          status: profile?.verificationStatus ?? 'unverified',
          verifiedAt: profile?.verifiedAt ?? null,
          licenseNumber: profile?.verificationStatus === 'verified' ? profile?.licenseNumber ?? null : undefined,
        },
        isVerified: profile?.verificationStatus === 'verified',
      };
    },
    async get(id) {
      return (await directory.all()).find((p) => p.id === id) ?? null;
    },
    async verified() {
      return (await directory.all()).filter((p) => p.isVerified && p.location);
    },
    /** Public shape: never exposes legacy inventory arrays or internal fields. */
    publicView(p, from) {
      const { legacyInventory, ...rest } = p;
      const distanceKm = from && p.location ? Math.round(haversineKm(from, p.location) * 10) / 10 : null;
      return { ...rest, distanceKm };
    },
  };

  // ── Stock freshness rules ────────────────────────────────────────────────
  // Green only when a VERIFIED pharmacy attested the stock within the freshness window.
  // Anything older, unverified or inherited from the legacy catalogue listing is yellow.
  const stock = {
    /** @returns {{ color: 'green'|'yellow'|'red'|'grey', label: string, reason: string, status: string|null, lastVerifiedAt: string|null, source: string }} */
    classify(record, pharmacy, legacyEntry) {
      const t = now();
      if (record) {
        const verifiedMs = Date.parse(record.lastVerifiedAt);
        const age = Number.isFinite(verifiedMs) ? t - verifiedMs : Infinity;
        const fresh = age <= freshMs;
        const base = { status: record.status, lastVerifiedAt: record.lastVerifiedAt, source: 'pharmacy_attested' };
        if (record.status === 'unavailable') {
          return fresh
            ? { ...base, color: 'red', label: 'Currently unavailable', reason: 'The pharmacy reported this as unavailable recently.' }
            : { ...base, color: 'yellow', label: 'Needs confirmation', reason: 'Last reported unavailable a while ago, so it may have been restocked. Call to confirm.' };
        }
        if (fresh && pharmacy?.isVerified) {
          return { ...base, color: 'green', label: record.status === 'low' ? 'Available (low stock)' : 'Recently verified available', reason: 'Verified by the pharmacy within the last ' + care.freshStockHours + ' hours.' };
        }
        return {
          ...base, color: 'yellow', label: 'Needs confirmation',
          reason: !pharmacy?.isVerified
            ? 'This pharmacy has not completed CureConnect verification, so its stock is not treated as confirmed.'
            : 'Stock was last verified more than ' + care.freshStockHours + ' hours ago. Call to confirm.',
        };
      }
      if (legacyEntry) {
        return {
          color: 'yellow', label: 'Needs confirmation', status: null, lastVerifiedAt: null, source: 'legacy_listing',
          reason: 'Listed in the CureConnect catalogue, but this pharmacy has never verified its stock here.',
        };
      }
      return { color: 'grey', label: 'No stock information', reason: 'This pharmacy has not reported this medicine.', status: null, lastVerifiedAt: null, source: 'none' };
    },
    async forMedicine(medicineId) {
      return store.list('ailab_stock', { eq: { medicineId } });
    },
    async forPharmacy(pharmacyId) {
      return store.list('ailab_stock', { eq: { pharmacyId } });
    },
    /** Radar rows for one medicine: every pharmacy that has any information, classified. */
    async availability(medicineId, { includeGrey = false } = {}) {
      const [pharmacies, records] = await Promise.all([directory.all(), stock.forMedicine(medicineId)]);
      const recById = new Map(records.map((r) => [r.pharmacyId, r]));
      const rows = [];
      for (const p of pharmacies) {
        const record = recById.get(p.id) ?? null;
        const legacy = p.legacyInventory.find((i) => i.medicineId === medicineId) ?? null;
        const c = stock.classify(record, p, legacy);
        if (c.color === 'grey' && !includeGrey) continue;
        rows.push({
          pharmacy: p,
          ...c,
          quantity: record?.quantity ?? null,
          price: record?.price ?? null,
          batchNumber: record?.batchNumber ?? null,
          expiryDate: record?.expiryDate ?? null,
          manufacturer: record?.manufacturer ?? null,
        });
      }
      return rows;
    },
  };

  const demand = {
    async log(medicineId, kind) {
      if (!medicineId) return;
      await store.add('ailab_demand_events', { medicineId, kind, at: isoNow(now) });
    },
  };

  return { store, config, now, hub, notifications, audit, catalog, directory, stock, demand, invalidate, freshMs };
}
