// Seeds the Care workspace store (the `medicines` catalogue, and — for local stores only — sample pharmacies
// with fresh stock reports).
//
//   npm run seed:care                       seeds whatever store .env selects (CARE_STORE=file by default)
//   npm run seed:care -- --with-sample-pharmacies   also seed sample pharmacies into Firestore (not recommended)
//
// Medicines come from constants.ts (the same catalogue the main site uses), so there is one source of truth.
// Sample pharmacies are DEMO data and are never written to Firestore unless you explicitly ask for it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.mjs';
import { createStorage, clean } from '../server/care/store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  process.loadEnvFile?.(path.join(root, '.env'));
} catch {
  /* no .env */
}

/** Pulls the MEDICINES array literal out of constants.ts (plain object literals only). */
function loadCatalogue() {
  const src = fs.readFileSync(path.join(root, 'constants.ts'), 'utf8');
  const start = src.indexOf('export const MEDICINES');
  const open = src.indexOf('= [', start) + 2;
  const end = src.indexOf('\n];', open) + 2;
  if (start < 0 || open < 2 || end < open) throw new Error('Could not find MEDICINES in constants.ts');
  const list = new Function(`return ${src.slice(open, end)}`)();
  return list.filter((m) => m && m.id && m.name);
}

const SAMPLE_PHARMACIES = [
  { id: 'sample-p1', name: 'Sample Pharmacy – Indiranagar', type: 'Hub', address: '100 Feet Road, Indiranagar, Bangalore', phone: '+91 80 0000 0001', rating: 4.6, location: { latitude: 12.9784, longitude: 77.6408 }, stock: { m1: 120, m2: 60, m12: 25, m23: 14, m31: 40, m21: 80 } },
  { id: 'sample-p2', name: 'Sample Pharmacy – Koramangala', type: 'Local Store', address: '5th Block, Koramangala, Bangalore', phone: '+91 80 0000 0002', rating: 4.3, location: { latitude: 12.9352, longitude: 77.6245 }, stock: { m1: 8, m3: 50, m12: 10, m32: 30 } },
  { id: 'sample-p3', name: 'Sample Pharmacy – Jayanagar', type: 'Local Store', address: '4th Block, Jayanagar, Bangalore', phone: '+91 80 0000 0003', rating: 4.1, location: { latitude: 12.925, longitude: 77.5938 }, stock: { m2: 40, m23: 6, m31: 22, m26: 18 } },
];

const withSamples = process.argv.includes('--with-sample-pharmacies');
const config = loadConfig();
const { store } = await createStorage(config.care);
if (!store) {
  console.error('No store configured. Set CARE_STORE=file in .env (local) or FIREBASE_SERVICE_ACCOUNT_JSON (Firestore).');
  process.exit(1);
}

const meds = loadCatalogue();
await store.batch(meds.map((m) => ({ op: 'set', col: 'medicines', id: m.id, data: clean(m) })));
console.log(`[seed] ${meds.length} medicines written to the "${store.kind}" store (includes "Dolo 650").`);

if (store.kind !== 'firestore' || withSamples) {
  const now = new Date().toISOString();
  const ops = [];
  for (const p of SAMPLE_PHARMACIES) {
    const { stock, ...doc } = p;
    ops.push({ op: 'set', col: 'pharmacies', id: p.id, data: doc });
    ops.push({
      op: 'set', col: 'ailab_pharmacy_profiles', id: p.id,
      data: { pharmacyId: p.id, ownerUid: `seed-${p.id}`, verificationStatus: 'verified', verifiedAt: now, licenseNumber: 'SAMPLE-0000', locationConfirmed: true, location: p.location, documents: [] },
    });
    for (const [medicineId, quantity] of Object.entries(stock)) {
      const med = meds.find((m) => m.id === medicineId);
      ops.push({
        op: 'set', col: 'ailab_stock', id: `${p.id}__${medicineId}`,
        data: { pharmacyId: p.id, medicineId, status: quantity < 10 ? 'low' : 'available', quantity, price: med?.price ?? null, batchNumber: null, expiryDate: null, manufacturer: null, lastVerifiedAt: now, updatedAt: now, updatedBy: 'seed' },
      });
    }
  }
  await store.batch(ops);
  console.log(`[seed] ${SAMPLE_PHARMACIES.length} SAMPLE pharmacies with stock reports written (demo data).`);
}
await store.flush?.();
