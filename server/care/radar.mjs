// Medicine Availability Radar and the Find Medicines search.

import { bad, haversineKm, notFound, round } from './util.mjs';

const COLORS = ['green', 'yellow', 'red', 'grey'];
const RANK = { green: 0, yellow: 1, red: 2, grey: 3 };

export function createRadarService({ core, myupchar = null }) {
  const publicRow = (row, from) => ({
    pharmacy: (({ legacyInventory, ...p }) => ({ ...p, distanceKm: from && p.location ? round(haversineKm(from, p.location), 1) : null }))(row.pharmacy),
    color: row.color,
    label: row.label,
    reason: row.reason,
    source: row.source,
    status: row.status,
    lastVerifiedAt: row.lastVerifiedAt,
    quantity: row.quantity,
    price: row.price,
    // Pharmacy-provided details, never presented as independently verified.
    batchNumber: row.batchNumber,
    expiryDate: row.expiryDate,
    manufacturer: row.manufacturer,
  });

  return {
    COLORS,

    async findMedicines(q, { limit = 20 } = {}) {
      let meds = await core.catalog.search(q, { limit });
      // Few local matches: also ask myUpchar and keep what it returns in the shared catalogue.
      if (myupchar?.configured && meds.length < 3) {
        const have = new Set(meds.map((m) => m.id));
        const extra = (await myupchar.search(q)).filter((m) => !have.has(m.id));
        if (extra.length) {
          await core.store.batch(extra.map(({ source, ...data }) => ({ op: 'merge', col: 'medicines', id: data.id, data })));
          core.invalidate('medicines');
          meds = [...meds, ...extra].slice(0, limit);
        }
      }
      return meds.map(({ id, name, genericName, category, description, price, requiresPrescription, isCritical }) => ({
        id, name, genericName, category, description, catalogPrice: price ?? null, requiresPrescription: !!requiresPrescription, isCritical: !!isCritical,
      }));
    },

    /** Everything the radar needs for one medicine around one point. */
    async search({ medicineId, from, radiusKm = 10, colors, includeNoInfo = false }) {
      const medicine = await core.catalog.get(medicineId);
      if (!medicine) throw notFound('That medicine is not in the catalogue.');
      if (from && (!Number.isFinite(from.lat) || !Number.isFinite(from.lng))) throw bad('The location is invalid.');
      const wanted = new Set((colors?.length ? colors : COLORS.slice(0, 3)).filter((c) => COLORS.includes(c)));
      if (includeNoInfo) wanted.add('grey');

      await core.demand.log(medicineId, 'search');
      const rows = await core.stock.availability(medicineId, { includeGrey: true });
      const withDistance = rows.map((r) => ({ ...r, d: from && r.pharmacy.location ? haversineKm(from, r.pharmacy.location) : null }));

      const unlocated = withDistance.filter((r) => !r.pharmacy.location && r.color !== 'grey').length;
      const inRange = withDistance.filter((r) => r.pharmacy.location && (!from || r.d <= radiusKm));
      const counts = Object.fromEntries(COLORS.map((c) => [c, inRange.filter((r) => r.color === c).length]));
      const results = inRange
        .filter((r) => wanted.has(r.color))
        .sort((a, b) => RANK[a.color] - RANK[b.color] || (a.d ?? 0) - (b.d ?? 0))
        .map((r) => publicRow(r, from));

      return {
        medicine: { id: medicine.id, name: medicine.name, genericName: medicine.genericName, category: medicine.category, requiresPrescription: !!medicine.requiresPrescription, catalogPrice: medicine.price ?? null },
        freshStockHours: core.config.care.freshStockHours,
        counts,
        results,
        hiddenWithoutLocation: unlocated,
        asOf: new Date(core.now()).toISOString(),
      };
    },
  };
}
