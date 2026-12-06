// Medicine SOS: a user broadcasts a request for a medicine they cannot find; verified pharmacies
// within range see it in their inbox and answer with availability, price and collection/delivery info.

import { HOUR, addMs, bad, conflict, forbidden, haversineKm, isoNow, location, notFound, num, oneOf, round, str } from './util.mjs';

const AVAILABILITY = ['available', 'partial', 'unavailable'];
const FULFILMENT = ['collection', 'delivery', 'both'];

export function createSosService({ core }) {
  const { store, now } = core;

  /** Expiry is applied lazily whenever a request is read, and by the periodic sweep. */
  async function settle(sos) {
    if (sos.status === 'open' && Date.parse(sos.expiresAt) <= now()) {
      sos = { ...sos, status: 'expired', closedAt: sos.expiresAt };
      await store.merge('ailab_sos', sos.id, { status: 'expired', closedAt: sos.expiresAt });
      await core.notifications.send(sos.userId, {
        type: 'sos.expired', title: 'Your Medicine SOS expired',
        body: `Your request for ${sos.medicineName} has expired. You can post it again.`, link: '/sos', key: `sosexp:${sos.id}`,
      });
    }
    return sos;
  }

  const nearbyVerified = async (loc, radiusKm) =>
    (await core.directory.verified())
      .map((p) => ({ p, d: haversineKm(loc, p.location) }))
      .filter(({ d }) => d <= radiusKm)
      .sort((a, b) => a.d - b.d);

  const userView = async (sos, responses) => {
    const dir = await core.directory.all();
    const items = responses
      .filter((r) => r.sosId === sos.id)
      .map((r) => {
        const p = dir.find((d) => d.id === r.pharmacyId);
        return {
          ...r,
          pharmacy: p ? { id: p.id, name: p.name, address: p.address, phone: p.phone, location: p.location, verified: p.isVerified } : null,
          distanceKm: p?.location ? round(haversineKm(sos.location, p.location), 1) : null,
        };
      })
      .sort((a, b) => AVAILABILITY.indexOf(a.availability) - AVAILABILITY.indexOf(b.availability) || (a.price ?? Infinity) - (b.price ?? Infinity));
    return { ...sos, targetPharmacyIds: undefined, notifiedCount: sos.targetPharmacyIds.length, responses: items };
  };

  const svc = {
    async create(user, body) {
      if (user.role === 'partner') throw forbidden('Pharmacy accounts respond to requests. Sign in as a customer to post one.');
      const open = (await store.list('ailab_sos', { eq: { userId: user.id } })).filter((s) => s.status === 'open' && Date.parse(s.expiresAt) > now());
      if (open.length >= core.config.care.sosMaxOpenPerUser) throw conflict(`You already have ${open.length} open requests. Cancel or close one before posting another.`);

      const medicineId = str(body?.medicineId, 'medicine', { max: 80, optional: true });
      let medicineName = str(body?.medicineName, 'medicine name', { min: 2, max: 120, optional: !!medicineId });
      if (medicineId) {
        const m = await core.catalog.get(medicineId);
        if (!m) throw bad('That medicine is not in the catalogue. Type its name instead.');
        medicineName = medicineName ?? m.name;
      }
      const loc = location(body?.location);
      const radiusKm = num(body?.radiusKm ?? 10, 'search radius', { min: 1, max: 50 });
      const hours = num(body?.expiresInHours ?? core.config.care.sosDefaultExpiryHours, 'expiry', { min: 1, max: 72 });
      const targets = await nearbyVerified(loc, radiusKm);
      const sos = {
        userId: user.id, requesterName: user.name.split(' ')[0].slice(0, 30),
        medicineId: medicineId ?? null, medicineName,
        dosage: str(body?.dosage, 'dosage', { max: 80, optional: true }) ?? null,
        quantity: num(body?.quantity, 'quantity', { min: 1, max: 9999, int: true }),
        notes: str(body?.notes, 'notes', { max: 300, optional: true }) ?? null,
        needsPrescription: !!body?.needsPrescription,
        location: loc, radiusKm, status: 'open', createdAt: isoNow(now), expiresAt: addMs(now, hours * HOUR),
        targetPharmacyIds: targets.map(({ p }) => p.id),
      };
      const id = await store.add('ailab_sos', sos);
      await core.demand.log(medicineId, 'sos');
      await core.audit.log(user, 'sos.create', { type: 'sos', id }, { ownerUid: user.id }, { notified: targets.length, radiusKm });
      await Promise.all(targets.map(({ p, d }) => core.notifications.send(p.id, {
        type: 'sos.new', title: `Medicine SOS: ${sos.medicineName}`,
        body: `${sos.quantity} needed · ${round(d, 1)} km away${sos.dosage ? ` · ${sos.dosage}` : ''}`, link: '/pharmacy/sos',
      })));
      return svc.get(user, id);
    },

    async list(user) {
      if (user.role === 'partner') return svc.inbox(user);
      const mine = await Promise.all((await store.list('ailab_sos', { eq: { userId: user.id } })).map(settle));
      const responses = await Promise.all(mine.map((s) => store.list('ailab_sos_responses', { eq: { sosId: s.id } }))).then((x) => x.flat());
      const views = await Promise.all(mine.map((s) => userView(s, responses)));
      return views.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    },

    async get(user, id) {
      const sos = await store.get('ailab_sos', id);
      if (!sos) throw notFound('Request not found.');
      if (sos.userId !== user.id) throw forbidden();
      const settled = await settle(sos);
      return userView(settled, await store.list('ailab_sos_responses', { eq: { sosId: id } }));
    },

    async cancel(user, id) {
      const sos = await settle((await store.get('ailab_sos', id)) ?? (() => { throw notFound('Request not found.'); })());
      if (sos.userId !== user.id) throw forbidden();
      if (sos.status !== 'open') throw conflict(`This request is already ${sos.status}.`);
      await store.merge('ailab_sos', id, { status: 'cancelled', closedAt: isoNow(now) });
      await core.audit.log(user, 'sos.cancel', { type: 'sos', id }, { ownerUid: user.id });
      await Promise.all(sos.targetPharmacyIds.map((pid) => core.notifications.send(pid, {
        type: 'sos.closed', title: 'A Medicine SOS was cancelled', body: `${sos.medicineName} is no longer needed.`, link: '/pharmacy/sos',
      })));
      return svc.get(user, id);
    },

    /** The requester found the medicine. Optionally records which pharmacy helped. */
    async fulfil(user, id, body) {
      const sos = await settle((await store.get('ailab_sos', id)) ?? (() => { throw notFound('Request not found.'); })());
      if (sos.userId !== user.id) throw forbidden();
      if (sos.status !== 'open') throw conflict(`This request is already ${sos.status}.`);
      const pharmacyId = str(body?.pharmacyId, 'pharmacy', { max: 80, optional: true });
      if (pharmacyId && !sos.targetPharmacyIds.includes(pharmacyId)) throw bad('That pharmacy was not part of this request.');
      await store.merge('ailab_sos', id, { status: 'fulfilled', closedAt: isoNow(now), fulfilledBy: pharmacyId ?? null });
      await core.audit.log(user, 'sos.fulfil', { type: 'sos', id }, { ownerUid: user.id }, { pharmacyId: pharmacyId ?? null });
      if (pharmacyId) {
        await core.notifications.send(pharmacyId, { type: 'sos.chosen', title: 'A customer chose your offer', body: `${sos.medicineName} — please keep it ready.`, link: '/pharmacy/sos' });
      }
      return svc.get(user, id);
    },

    /** Widens the radius and alerts the additional verified pharmacies. */
    async widen(user, id, body) {
      const sos = await settle((await store.get('ailab_sos', id)) ?? (() => { throw notFound('Request not found.'); })());
      if (sos.userId !== user.id) throw forbidden();
      if (sos.status !== 'open') throw conflict(`This request is already ${sos.status}.`);
      const radiusKm = num(body?.radiusKm, 'search radius', { min: sos.radiusKm + 1, max: 50 });
      const targets = await nearbyVerified(sos.location, radiusKm);
      const fresh = targets.filter(({ p }) => !sos.targetPharmacyIds.includes(p.id));
      await store.merge('ailab_sos', id, { radiusKm, targetPharmacyIds: targets.map(({ p }) => p.id) });
      await core.audit.log(user, 'sos.widen', { type: 'sos', id }, { ownerUid: user.id }, { radiusKm, added: fresh.length });
      await Promise.all(fresh.map(({ p, d }) => core.notifications.send(p.id, {
        type: 'sos.new', title: `Medicine SOS: ${sos.medicineName}`, body: `${sos.quantity} needed · ${round(d, 1)} km away`, link: '/pharmacy/sos',
      })));
      return svc.get(user, id);
    },

    // ── Pharmacy side ──────────────────────────────────────────────────────
    async inbox(user) {
      if (user.role !== 'partner') throw forbidden();
      const pharmacy = await core.directory.get(user.id);
      const all = await Promise.all((await store.list('ailab_sos', { contains: { targetPharmacyIds: user.id } })).map(settle));
      const mineResponses = await store.list('ailab_sos_responses', { eq: { pharmacyId: user.id } });
      const byId = new Map(mineResponses.map((r) => [r.sosId, r]));
      return all
        .map((s) => ({
          id: s.id, medicineName: s.medicineName, medicineId: s.medicineId, dosage: s.dosage, quantity: s.quantity, notes: s.notes,
          needsPrescription: s.needsPrescription, requesterName: s.requesterName, areaLabel: s.location.label ?? null,
          distanceKm: pharmacy?.location ? round(haversineKm(s.location, pharmacy.location), 1) : null,
          status: s.status, createdAt: s.createdAt, expiresAt: s.expiresAt, myResponse: byId.get(s.id) ?? null,
        }))
        .sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || (a.createdAt < b.createdAt ? 1 : -1));
    },

    async respond(user, id, body) {
      if (user.role !== 'partner') throw forbidden();
      const pharmacy = await core.directory.get(user.id);
      if (!pharmacy?.isVerified) throw forbidden('Only verified pharmacies can respond to Medicine SOS requests. Complete verification first.');
      const found = await store.get('ailab_sos', id);
      if (!found || !found.targetPharmacyIds.includes(user.id)) throw notFound('Request not found.');
      const sos = await settle(found);
      if (sos.status !== 'open') throw conflict(`This request is ${sos.status}, so it can no longer be answered.`);

      const availability = oneOf(body?.availability, 'availability', AVAILABILITY);
      const unavailable = availability === 'unavailable';
      const response = {
        sosId: id, pharmacyId: user.id, pharmacyName: pharmacy.name, availability,
        price: unavailable ? null : num(body?.price, 'price per unit', { min: 0, max: 1000000, optional: true }) ?? null,
        quantityAvailable: unavailable ? 0 : num(body?.quantityAvailable ?? sos.quantity, 'quantity available', { min: 1, max: 100000, int: true }),
        fulfilment: unavailable ? null : oneOf(body?.fulfilment, 'collection or delivery', FULFILMENT, { fallback: 'collection' }),
        etaMinutes: unavailable ? null : num(body?.etaMinutes, 'ready-in minutes', { min: 0, max: 7 * 24 * 60, int: true, optional: true }) ?? null,
        note: str(body?.note, 'note', { max: 300, optional: true }) ?? null,
      };
      if (response.fulfilment && response.fulfilment !== 'collection' && !pharmacy.delivery?.offered) {
        throw bad('Your profile says you do not offer delivery. Choose collection, or enable delivery in your pharmacy profile.');
      }
      const key = `${id}__${user.id}`;
      const prev = await store.get('ailab_sos_responses', key);
      await store.set('ailab_sos_responses', key, { ...response, createdAt: prev?.createdAt ?? isoNow(now), updatedAt: isoNow(now) });
      await core.audit.log(user, prev ? 'sos.respond_update' : 'sos.respond', { type: 'sos', id }, { pharmacyId: user.id, ownerUid: sos.userId }, { availability });
      if (!prev || prev.availability !== availability || prev.price !== response.price) {
        await core.notifications.send(sos.userId, {
          type: 'sos.response',
          title: unavailable ? `${pharmacy.name} does not have ${sos.medicineName}` : `${pharmacy.name} can help with ${sos.medicineName}`,
          body: unavailable ? 'They checked and it is not available.' : `${availability === 'partial' ? 'Partially available' : 'Available'}${response.price != null ? ` · ₹${response.price} each` : ''}`,
          link: '/sos',
        });
      }
      return { ...response, id: key };
    },

    /** Marks overdue requests as expired (also runs lazily on read). */
    async sweepExpired() {
      const open = await store.list('ailab_sos', { eq: { status: 'open' } });
      let n = 0;
      for (const s of open) if ((await settle(s)).status === 'expired') n += 1;
      return n;
    },
  };
  return svc;
}
