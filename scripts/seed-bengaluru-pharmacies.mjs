// Seeds 20 Bengaluru pharmacies (invented shop names, real localities/coordinates) with verified profiles and
// fresh stock reports, into whatever store .env selects (CARE_STORE). Idempotent: re-running overwrites them.
//
//   node scripts/seed-bengaluru-pharmacies.mjs            write / refresh the 20 pharmacies
//   node scripts/seed-bengaluru-pharmacies.mjs --remove   delete them again
//
// These are DEMO records: every document carries demo: true and ids start with "blr-demo-". Phone numbers use the
// unassigned +91 80 0000 xxxx range so nobody real gets called.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.mjs';
import { createStorage } from '../server/care/store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  process.loadEnvFile?.(path.join(root, '.env'));
} catch {
  /* no .env */
}

// [name, type, address, lat, lng]
const PHARMACIES = [
  ['Sri Lakshmi Medicals', 'Local Store', '12th Main Road, Indiranagar, Bengaluru 560038', 12.9719, 77.6412],
  ['Koramangala Health Pharmacy', 'Hub', '80 Feet Road, 4th Block, Koramangala, Bengaluru 560034', 12.9338, 77.6271],
  ['Jayanagar Family Chemists', 'Local Store', '11th Main, 4th Block, Jayanagar, Bengaluru 560011', 12.9293, 77.5826],
  ['Whitefield Care Pharmacy', 'Hub', 'ITPL Main Road, Whitefield, Bengaluru 560066', 12.9698, 77.7500],
  ['HSR Wellness Medicals', 'Local Store', '27th Main Road, Sector 1, HSR Layout, Bengaluru 560102', 12.9116, 77.6474],
  ['Malleshwaram Medical Stores', 'Local Store', 'Sampige Road, Malleshwaram, Bengaluru 560003', 13.0035, 77.5710],
  ['Basavanagudi Pharma Point', 'Local Store', 'DVG Road, Basavanagudi, Bengaluru 560004', 12.9426, 77.5738],
  ['Electronic City MedPoint', 'Hub', 'Neeladri Road, Phase 1, Electronic City, Bengaluru 560100', 12.8452, 77.6602],
  ['Marathahalli Life Pharmacy', 'Local Store', 'Outer Ring Road, Marathahalli, Bengaluru 560037', 12.9569, 77.7011],
  ['BTM Layout Medicals', 'Local Store', '16th Main Road, BTM 2nd Stage, Bengaluru 560076', 12.9166, 77.6101],
  ['Rajajinagar Sanjeevini Chemists', 'Local Store', 'Dr Rajkumar Road, Rajajinagar, Bengaluru 560010', 12.9910, 77.5525],
  ['Yelahanka New Town Pharmacy', 'Local Store', '4th Phase, Yelahanka New Town, Bengaluru 560064', 13.1007, 77.5963],
  ['Hebbal Lifeline Medicals', 'Local Store', 'Bellary Road, Hebbal, Bengaluru 560024', 13.0358, 77.5970],
  ['JP Nagar Arogya Pharmacy', 'Local Store', '24th Main Road, JP Nagar 6th Phase, Bengaluru 560078', 12.9063, 77.5857],
  ['Banashankari Health Mart', 'Local Store', 'Outer Ring Road, Banashankari 3rd Stage, Bengaluru 560085', 12.9255, 77.5468],
  ['Bellandur Green Cross Pharmacy', 'Local Store', 'Sarjapur–Marathahalli Road, Bellandur, Bengaluru 560103', 12.9260, 77.6762],
  ['Sadashivanagar Medicals', 'Local Store', 'Sankey Road, Sadashivanagar, Bengaluru 560080', 13.0068, 77.5813],
  ['Ulsoor Lake Chemists', 'Local Store', 'Kensington Road, Ulsoor, Bengaluru 560008', 12.9817, 77.6200],
  ['KR Puram City Pharmacy', 'Local Store', 'Old Madras Road, KR Puram, Bengaluru 560036', 13.0076, 77.6955],
  ['Majestic 24x7 Medicals', 'Hub', 'Tank Bund Road, Gandhinagar (Majestic), Bengaluru 560009', 12.9767, 77.5713],
];

// Deterministic pseudo-random so re-runs produce the same stock.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0) / 2 ** 32);
}

const config = loadConfig();
const { store } = await createStorage(config.care);
if (!store) {
  console.error('No store configured. Set CARE_STORE / FIREBASE_SERVICE_ACCOUNT_JSON in .env.');
  process.exit(1);
}

const remove = process.argv.includes('--remove');
const ids = PHARMACIES.map((_, i) => `blr-demo-${String(i + 1).padStart(2, '0')}`);
const meds = await store.list('medicines');
if (!remove && !meds.length) {
  console.error('The medicines catalogue is empty. Run "npm run seed:care" first.');
  process.exit(1);
}
const medIds = meds.map((m) => m.id).filter((id) => /^m\d+$/.test(id)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

// Medicines that get ~45 days of stock history + demand, so Shortage Insights has real trends to analyse.
// shortage: availability collapses over the last ~3 weeks; watch: dips recently; normal: rare short outages.
const PROFILE = {
  m11: 'shortage', m30: 'shortage', m45: 'shortage', // Augmentin 625, Asthalin Inhaler, Lantus
  m12: 'watch', m23: 'watch', // Azithral 500, Montair LC
  m1: 'normal', m2: 'normal', m21: 'normal', m31: 'normal', m41: 'normal', m46: 'normal', m59: 'normal',
};
const DAY = 24 * 60 * 60 * 1000;
const pOut = (profile, daysAgo) => (profile === 'shortage' ? (daysAgo > 21 ? 0.08 : daysAgo > 10 ? 0.4 : 0.65) : profile === 'watch' ? (daysAgo > 18 ? 0.06 : 0.3) : 0.06);
const pRestock = (profile, daysAgo) => (profile === 'shortage' && daysAgo <= 21 ? 0.25 : 0.6);

const nowMs = Date.now();
const now = new Date(nowMs).toISOString();
const ops = [];
let stockRows = 0;
let historyEvents = 0;
let demandEvents = 0;

if (remove) {
  for (const col of ['ailab_stock_events', 'ailab_demand_events']) {
    for (const d of await store.list(col, { eq: { demo: true } })) ops.push({ op: 'remove', col, id: d.id });
  }
}

PHARMACIES.forEach(([name, type, address, latitude, longitude], i) => {
  const id = ids[i];
  const r = rng(i + 101);
  const stockIds = medIds.filter(() => r() < 0.3);
  if (remove) {
    ops.push({ op: 'remove', col: 'pharmacies', id }, { op: 'remove', col: 'ailab_pharmacy_profiles', id });
    for (const m of medIds) ops.push({ op: 'remove', col: 'ailab_stock', id: `${id}__${m}` });
    return;
  }
  const location = { latitude, longitude };
  const phone = `+91 80 0000 ${String(1100 + i + 1)}`;
  ops.push({ op: 'set', col: 'pharmacies', id, data: { id, name, address, phone, type, rating: Math.round((3.8 + r() * 1.1) * 10) / 10, location, inventory: [], demo: true } });
  ops.push({
    op: 'set', col: 'ailab_pharmacy_profiles', id,
    data: { pharmacyId: id, ownerUid: `seed-${id}`, verificationStatus: 'verified', verifiedAt: now, licenseNumber: `DEMO-KA-${1000 + i}`, locationConfirmed: true, location, documents: [], demo: true },
  });
  const stockRow = (medicineId, status, quantity, at) => {
    const med = meds.find((m) => m.id === medicineId);
    stockRows += 1;
    return {
      op: 'set', col: 'ailab_stock', id: `${id}__${medicineId}`,
      data: { pharmacyId: id, medicineId, status, quantity, price: med?.price ?? null, batchNumber: null, expiryDate: null, manufacturer: null, lastVerifiedAt: at, updatedAt: at, updatedBy: 'seed', demo: true },
    };
  };
  for (const medicineId of stockIds) {
    const quantity = r() < 0.2 ? Math.floor(r() * 9) + 1 : Math.floor(r() * 150) + 10;
    if (!PROFILE[medicineId]) ops.push(stockRow(medicineId, quantity < 10 ? 'low' : 'available', quantity, now));
  }

  // Stock history for the tracked medicines this pharmacy carries (its own random pick + ~40% extra coverage).
  const fr = rng(i + 7001);
  const tracked = Object.keys(PROFILE).filter((m) => medIds.includes(m) && (stockIds.includes(m) || fr() < 0.4));
  for (const medicineId of tracked) {
    const profile = PROFILE[medicineId];
    const hr = rng((i + 1) * 1000 + Number(medicineId.slice(1)));
    const price = meds.find((m) => m.id === medicineId)?.price ?? null;
    let out = false;
    let quantity = 0;
    let k = 0;
    const emit = (atMs) => {
      const daysAgo = (nowMs - atMs) / DAY;
      out = out ? hr() > pRestock(profile, daysAgo) : hr() < pOut(profile, daysAgo);
      quantity = out ? 0 : hr() < 0.2 ? Math.floor(hr() * 9) + 1 : Math.floor(hr() * 140) + 10;
      const status = out ? 'unavailable' : quantity < 10 ? 'low' : 'available';
      const at = new Date(atMs).toISOString();
      ops.push({ op: 'set', col: 'ailab_stock_events', id: `blr-demo-ev-${id}-${medicineId}-${k}`, data: { pharmacyId: id, medicineId, at, kind: k === 0 ? 'update' : 'verify', status, quantity, price, demo: true } });
      k += 1;
      historyEvents += 1;
      return { status, at };
    };
    for (let t = nowMs - 45 * DAY + hr() * 2 * DAY; t < nowMs - 2 * DAY; t += (3 + hr() * 2) * DAY) emit(t);
    const last = emit(nowMs - (1 + hr() * 20) * 60 * 60 * 1000); // latest report within the last day
    ops.push(stockRow(medicineId, last.status, quantity, last.at));
  }
});

// Demand (searches / SOS / missions) over the last 14 days; rising for shortage medicines.
if (!remove) {
  for (const [medicineId, profile] of Object.entries(PROFILE)) {
    if (!medIds.includes(medicineId)) continue;
    const dr = rng(9000 + Number(medicineId.slice(1)));
    const [prev, recent] = profile === 'shortage' ? [5, 14] : profile === 'watch' ? [6, 9] : [4 + Math.floor(dr() * 3), 4 + Math.floor(dr() * 3)];
    const spread = (count, fromDays, k0) => {
      for (let k = 0; k < count; k++) {
        const roll = dr();
        const kind = profile === 'shortage' ? (roll < 0.7 ? 'search' : roll < 0.9 ? 'sos' : 'mission') : roll < 0.9 ? 'search' : roll < 0.95 ? 'sos' : 'mission';
        const at = new Date(nowMs - (fromDays - dr() * 7) * DAY).toISOString();
        ops.push({ op: 'set', col: 'ailab_demand_events', id: `blr-demo-dem-${medicineId}-${k0 + k}`, data: { medicineId, kind, at, demo: true } });
        demandEvents += 1;
      }
    };
    spread(prev, 14, 0);
    spread(recent, 7, prev);
  }
}

for (let i = 0; i < ops.length; i += 400) await store.batch(ops.slice(i, i + 400));
await store.flush?.();
console.log(remove
  ? `[seed] removed ${PHARMACIES.length} Bengaluru demo pharmacies and their history from the "${store.kind}" store.`
  : `[seed] ${PHARMACIES.length} Bengaluru pharmacies, ${stockRows} stock rows, ${historyEvents} history events, ${demandEvents} demand events written to the "${store.kind}" store.`);
