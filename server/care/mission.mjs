// Smart Medicine Mission Planner: one mission, many medicines → a practical set of pharmacies to visit.
//
// What this is: an exhaustive search over the best-placed nearby pharmacies (up to 4 stops) that picks plans by
// coverage, number of visits, straight-line travel and price. What it is NOT: a road-routing or globally optimal
// solver. Distances are straight-line (haversine) estimates and are labelled that way in every response.

import { array, bad, forbidden, haversineKm, isoNow, location, notFound, num, round, str } from './util.mjs';

const MAX_ITEMS = 15;
const MAX_STOPS = 4;
const CANDIDATES = 12;

function* combinations(list, k, start = 0, picked = []) {
  if (picked.length === k) {
    yield picked;
    return;
  }
  for (let i = start; i < list.length; i++) yield* combinations(list, k, i + 1, [...picked, list[i]]);
}

function* permutations(list) {
  if (list.length <= 1) {
    yield list;
    return;
  }
  for (let i = 0; i < list.length; i++) {
    const rest = [...list.slice(0, i), ...list.slice(i + 1)];
    for (const p of permutations(rest)) yield [list[i], ...p];
  }
}

/** Shortest straight-line round trip (start → every stop → start) over all stop orders; stops ≤ 4. */
export function bestStopOrder(start, stops) {
  let best = null;
  for (const order of permutations(stops)) {
    let d = 0;
    let at = start;
    for (const s of order) {
      d += haversineKm(at, s.location);
      at = s.location;
    }
    d += haversineKm(at, start);
    if (!best || d < best.km) best = { order, km: d };
  }
  return best ?? { order: [], km: 0 };
}

export function createMissionService({ core, family }) {
  const { store, now } = core;

  async function cleanDraft(user, body) {
    const items = array(body?.items, 'medicines', { min: 1, max: MAX_ITEMS }).map((raw, i) => {
      const medicineId = str(raw?.medicineId, 'medicine', { max: 80, optional: true }) ?? null;
      return {
        key: String(i),
        medicineId,
        name: str(raw?.name, 'medicine name', { min: 2, max: 120, optional: !!medicineId }) ?? null,
        dosage: str(raw?.dosage, 'dosage', { max: 80, optional: true }) ?? null,
        quantity: num(raw?.quantity ?? 1, 'quantity', { min: 1, max: 9999, int: true }),
        requiresPrescription: !!raw?.requiresPrescription,
        prescriptionId: str(raw?.prescriptionId, 'prescription', { max: 80, optional: true }) ?? null,
      };
    });
    const dupes = new Set();
    for (const it of items) {
      if (!it.medicineId) continue;
      if (dupes.has(it.medicineId)) throw bad('Each medicine can only be added once. Change the quantity instead.');
      dupes.add(it.medicineId);
    }
    for (const it of items) {
      if (!it.prescriptionId) continue;
      await family.prescriptionFor(user, it.prescriptionId, { audit: false }); // 404 unless the caller may see it
    }
    return { title: str(body?.title, 'title', { max: 80, optional: true }) ?? 'My medicine mission', items, location: location(body?.location), radiusKm: num(body?.radiusKm ?? 10, 'search radius', { min: 1, max: 50 }) };
  }

  /** Builds the plan from live availability. Pure with respect to the draft; reads stock only. */
  async function plan(draft) {
    const from = { lat: draft.location.lat, lng: draft.location.lng };
    const meds = new Map((await core.catalog.all()).map((m) => [m.id, m]));
    const itemInfo = [];
    const coverage = new Map(); // pharmacyId -> { pharmacy, distance, items: Map(key -> cover) }

    for (const it of draft.items) {
      const med = it.medicineId ? meds.get(it.medicineId) : null;
      const info = {
        key: it.key, medicineId: it.medicineId, name: med?.name ?? it.name, genericName: med?.genericName ?? null, dosage: it.dosage, quantity: it.quantity,
        requiresPrescription: it.requiresPrescription || !!med?.requiresPrescription,
        prescription: null, catalogPrice: med?.price ?? null, inCatalogue: !!med, notes: [],
      };
      info.prescription = !info.requiresPrescription ? 'not_required' : it.prescriptionId ? 'attached' : 'not_attached';
      if (!med) {
        info.notes.push('Not in the CureConnect catalogue, so pharmacy availability cannot be checked. Try Medicine SOS.');
      } else {
        const rows = await core.stock.availability(med.id);
        for (const r of rows) {
          const loc = r.pharmacy.location;
          if (!loc) continue;
          const d = haversineKm(from, loc);
          if (d > draft.radiusKm) continue;
          if (r.color === 'red') continue;
          if (r.quantity != null && r.quantity < it.quantity) {
            info.notes.push(`${r.pharmacy.name} reports only ${r.quantity} in stock.`);
            continue;
          }
          const entry = coverage.get(r.pharmacy.id) ?? { pharmacy: r.pharmacy, distance: d, items: new Map() };
          const price = r.price ?? med.price ?? null;
          entry.items.set(it.key, { color: r.color, label: r.label, lastVerifiedAt: r.lastVerifiedAt, unitPrice: price, priceSource: r.price != null ? 'pharmacy' : price != null ? 'catalogue' : 'unknown' });
          coverage.set(r.pharmacy.id, entry);
        }
      }
      itemInfo.push(info);
    }

    const coverable = new Set([...coverage.values()].flatMap((e) => [...e.items.keys()]));
    const candidates = [...coverage.values()]
      .sort((a, b) => b.items.size - a.items.size || a.distance - b.distance)
      .slice(0, CANDIDATES);
    const itemByKey = new Map(itemInfo.map((i) => [i.key, i]));

    const evaluate = (combo) => {
      const assignment = new Map();
      for (const key of coverable) {
        let pick = null;
        for (const c of combo) {
          const cov = c.items.get(key);
          if (!cov) continue;
          const rank = (x) => [x.cov.color === 'green' ? 0 : 1, x.cov.unitPrice ?? Infinity, x.c.distance];
          const cand = { c, cov };
          if (!pick) pick = cand;
          else {
            const a = rank(cand);
            const b = rank(pick);
            if (a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))) pick = cand;
          }
        }
        if (pick) assignment.set(key, pick);
      }
      const used = combo.filter((c) => [...assignment.values()].some((a) => a.c === c));
      const route = bestStopOrder(from, used.map((c) => ({ id: c.pharmacy.id, location: c.pharmacy.location })));
      let cost = 0;
      let unpriced = 0;
      for (const [key, a] of assignment) {
        if (a.cov.unitPrice == null) unpriced += 1;
        else cost += a.cov.unitPrice * itemByKey.get(key).quantity;
      }
      return {
        covered: assignment.size, confirmed: [...assignment.values()].filter((a) => a.cov.color === 'green').length,
        stops: used.length, km: route.km, order: route.order.map((o) => o.id), cost, unpriced, used, assignment,
      };
    };

    const evaluated = [];
    for (let k = 1; k <= Math.min(MAX_STOPS, candidates.length); k++) {
      for (const combo of combinations(candidates, k)) evaluated.push(evaluate(combo));
    }
    const maxCovered = evaluated.reduce((m, e) => Math.max(m, e.covered), 0);
    const best = evaluated.filter((e) => e.covered === maxCovered && e.stops > 0);
    const by = (...fns) => (a, b) => { for (const f of fns) { const d = f(a) - f(b); if (d) return d; } return 0; };
    const flavours = [
      ['fewest_visits', 'Fewest visits', 'Covers the most medicines with the fewest stops.', by((e) => e.stops, (e) => -e.confirmed, (e) => e.km, (e) => e.cost)],
      ['nearest', 'Shortest travel', 'Covers the most medicines with the least straight-line travel.', by((e) => e.km, (e) => e.stops, (e) => -e.confirmed)],
      ['lowest_cost', 'Lowest price', 'Covers the most medicines at the lowest listed price.', by((e) => e.cost + e.unpriced * 1e6, (e) => e.stops, (e) => e.km)],
    ];
    const plans = [];
    const seen = new Set();
    for (const [id, name, description, cmp] of flavours) {
      const e = [...best].sort(cmp)[0];
      if (!e) continue;
      const sig = [...e.assignment].map(([k, a]) => `${k}:${a.c.pharmacy.id}`).sort().join('|');
      if (seen.has(sig)) {
        plans.find((p) => p.sig === sig).alsoBest.push(name);
        continue;
      }
      seen.add(sig);
      plans.push({
        id, sig, name, description, alsoBest: [],
        stops: e.order.map((pid, idx) => {
          const c = candidates.find((x) => x.pharmacy.id === pid);
          const mine = [...e.assignment].filter(([, a]) => a.c === c);
          return {
            order: idx + 1, pharmacy: { id: c.pharmacy.id, name: c.pharmacy.name, address: c.pharmacy.address, phone: c.pharmacy.phone, location: c.pharmacy.location, verified: c.pharmacy.isVerified },
            distanceFromYouKm: round(c.distance, 1),
            items: mine.map(([key, a]) => ({ key, name: itemByKey.get(key).name, quantity: itemByKey.get(key).quantity, ...a.cov })),
            subtotal: round(mine.reduce((s, [key, a]) => s + (a.cov.unitPrice ?? 0) * itemByKey.get(key).quantity, 0), 2),
          };
        }),
        totals: { medicinesCovered: e.covered, confirmedCount: e.confirmed, needsConfirmationCount: e.covered - e.confirmed, visits: e.stops, straightLineRoundTripKm: round(e.km, 1), estimatedCost: round(e.cost, 2), itemsWithoutPrice: e.unpriced },
      });
    }
    plans.forEach((p) => delete p.sig);

    const unavailable = itemInfo.filter((i) => !coverable.has(i.key)).map((i) => ({ key: i.key, name: i.name, reason: i.inCatalogue ? 'No pharmacy within your search area currently shows it as available.' : 'Not in the CureConnect catalogue.', canPostSos: true }));
    const comparison = candidates.map((c) => ({
      pharmacy: { id: c.pharmacy.id, name: c.pharmacy.name, verified: c.pharmacy.isVerified, phone: c.pharmacy.phone },
      distanceKm: round(c.distance, 1), covers: c.items.size, of: coverable.size,
      confirmed: [...c.items.values()].filter((x) => x.color === 'green').length,
      total: round([...c.items].reduce((s, [key, cov]) => s + (cov.unitPrice ?? 0) * itemByKey.get(key).quantity, 0), 2),
      missing: itemInfo.filter((i) => coverable.has(i.key) && !c.items.has(i.key)).map((i) => i.name),
    })).sort((a, b) => b.covers - a.covers || a.distanceKm - b.distanceKm);

    return {
      items: itemInfo,
      plans,
      unavailable,
      comparison,
      prescriptionsNeeded: itemInfo.filter((i) => i.prescription !== 'not_required').map((i) => ({ name: i.name, status: i.prescription })),
      summary: {
        medicines: itemInfo.length, coverable: coverable.size, unavailable: unavailable.length,
        pharmaciesConsidered: candidates.length, searchRadiusKm: draft.radiusKm,
      },
      notes: [
        'Distances are straight-line estimates from your chosen location, not road routes. The stop order shown is the shortest straight-line order for the stops in that plan.',
        'Plans are the best of an exhaustive search over the nearest well-stocked pharmacies (up to ' + MAX_STOPS + ' stops); they are practical suggestions, not a guaranteed global optimum.',
        'Items marked “needs confirmation” are not verified as in stock. Call the pharmacy before travelling.',
        'Prices come from the pharmacy when it has entered one, otherwise from the CureConnect catalogue, and may differ at the counter.',
      ],
      computedAt: isoNow(now),
    };
  }

  const guard = (user) => {
    if (user.role !== 'user') throw forbidden('Medicine missions are available to customer accounts.');
  };

  return {
    async preview(user, body) {
      guard(user);
      return plan(await cleanDraft(user, body));
    },
    async create(user, body) {
      guard(user);
      const draft = await cleanDraft(user, body);
      const mission = { ...draft, userId: user.id, status: 'active', createdAt: isoNow(now), updatedAt: isoNow(now) };
      const id = await store.add('ailab_missions', mission);
      await Promise.all(draft.items.map((i) => core.demand.log(i.medicineId, 'mission')));
      return { ...mission, id };
    },
    async list(user) {
      guard(user);
      return (await store.list('ailab_missions', { eq: { userId: user.id } })).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    },
    async get(user, id, { withPlan = true } = {}) {
      guard(user);
      const m = await store.get('ailab_missions', id);
      if (!m || m.userId !== user.id) throw notFound('Mission not found.');
      return withPlan ? { mission: m, plan: await plan(m) } : { mission: m };
    },
    async update(user, id, body) {
      guard(user);
      const m = await store.get('ailab_missions', id);
      if (!m || m.userId !== user.id) throw notFound('Mission not found.');
      const draft = await cleanDraft(user, body);
      const next = { ...m, ...draft, updatedAt: isoNow(now) };
      const { id: _i, ...data } = next;
      await store.set('ailab_missions', id, data);
      return next;
    },
    async setStatus(user, id, status) {
      guard(user);
      const m = await store.get('ailab_missions', id);
      if (!m || m.userId !== user.id) throw notFound('Mission not found.');
      if (!['active', 'completed'].includes(status)) throw bad('Status must be active or completed.');
      await store.merge('ailab_missions', id, { status, updatedAt: isoNow(now) });
      return { ...m, status };
    },
    async remove(user, id) {
      guard(user);
      const m = await store.get('ailab_missions', id);
      if (!m || m.userId !== user.id) throw notFound('Mission not found.');
      await store.remove('ailab_missions', id);
      return { ok: true };
    },
  };
}
