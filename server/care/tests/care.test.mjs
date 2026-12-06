// Run with: npm test
// Real services, real HTTP, a controllable clock. Only the storage is in-memory and Gemini is not involved.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../../app.mjs';
import { loadConfig } from '../../config.mjs';
import { createCare } from '../index.mjs';
import { createMemoryBlobStore, createMemoryStore } from '../store.mjs';
import { bestStopOrder } from '../mission.mjs';
import { MIN_EVENTS, outagesFor, rateOf, restockEstimate, segmentsFor } from '../shortage.mjs';
import { haversineKm } from '../util.mjs';

const CODE = 'test-access-code-123';
const env = { AI_LAB_ACCESS_CODE: CODE, AI_LAB_SESSION_SECRET: 'x'.repeat(40), CARE_STORE: 'memory', CARE_AUTH: 'local', AI_LAB_SESSION_HOURS: '5000' };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n SECRET-LICENCE-TEXT', 'latin1');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('SECRET-RX-IMAGE'), Buffer.alloc(32)]);
const HOUR = 3600e3;
const DAY = 24 * HOUR;

// Koramangala-ish centre; offsets in degrees (~0.009° ≈ 1 km)
const HOME = { lat: 12.935, lng: 77.62 };
const at = (km) => ({ lat: HOME.lat + km * 0.009, lng: HOME.lng });

const booted = [];
after(async () => {
  for (const c of booted) {
    c.server.closeAllConnections?.();
    await new Promise((r) => c.server.close(r));
  }
});

async function boot() {
  const clock = { t: Date.parse('2026-03-01T09:00:00Z') };
  const now = () => clock.t;
  const config = loadConfig(env);
  const store = createMemoryStore();
  const blobs = createMemoryBlobStore();
  const care = await createCare({ config, storage: { store, blobs }, now });
  const geocoderCalls = [];
  const fetchImpl = async (url) => {
    geocoderCalls.push(String(url));
    return new Response(JSON.stringify([{ display_name: 'Koramangala, Bengaluru', lat: '12.9352', lon: '77.6245' }]), { status: 200 });
  };
  const app = createApp({ config, gemini: { configured: false, model: 'x', status: async () => ({}) }, distDir: null, now, care, fetchImpl });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;

  const gate = await fetch(`${url}/ai-lab/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${CODE}`, redirect: 'manual' });
  const gateCookie = gate.headers.get('set-cookie').split(';')[0];

  /** A browser-like client with its own care session cookie. */
  const client = () => {
    let care = '';
    const call = async (method, p, body, headers = {}) => {
      const isRaw = Buffer.isBuffer(body);
      const res = await fetch(`${url}/api/ai-lab/care${p}`, {
        method,
        headers: { 'x-ai-lab': '1', cookie: [gateCookie, care].filter(Boolean).join('; '), ...(body && !isRaw ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body),
      });
      const sc = res.headers.get('set-cookie');
      if (sc?.startsWith('cc_care=')) care = sc.split(';')[0].replace(/^cc_care=$/, '');
      const type = res.headers.get('content-type') ?? '';
      const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
      return { status: res.status, data, res };
    };
    return {
      get: (p, h) => call('GET', p, undefined, h), post: (p, b, h) => call('POST', p, b ?? {}, h), put: (p, b) => call('PUT', p, b),
      del: (p) => call('DELETE', p), raw: (p, buf, h) => call('POST', p, buf, h),
    };
  };
  const ctxOut = { clock, now, store, blobs, care, server, url, client, geocoderCalls, gateCookie, close: () => new Promise((r) => server.close(r)) };
  booted.push(ctxOut);
  return ctxOut;
}

let n = 0;
async function newUser(ctx, name = 'Asha Rao') {
  const c = ctx.client();
  const email = `user${++n}@example.com`;
  const r = await c.post('/auth/register', { name, email, password: 'correct-horse-9' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return Object.assign(c, { id: r.data.user.id, email });
}

async function newPharmacy(ctx, { name, where, verified = true, delivery = false }) {
  const c = ctx.client();
  const email = `rx${++n}@example.com`;
  const r = await c.post('/auth/register-partner', { pharmacyName: name, email, password: 'correct-horse-9', address: `${name}, Bengaluru`, phone: '+91 80 1234 5678' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const id = r.data.user.id;
  const p = await c.put('/pharmacy/profile', { licenseNumber: `KA-${n}-2024`, location: { ...where, label: name }, hours: '9am-9pm', delivery: { offered: delivery, radiusKm: 4 } });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  if (verified) await verify(ctx, c, id);
  return Object.assign(c, { id });
}

async function verify(ctx, pharmacyClient, id) {
  const up = await pharmacyClient.raw('/pharmacy/documents', PDF, { 'content-type': 'application/pdf', 'x-file-name': 'licence.pdf', 'x-doc-kind': 'license' });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const sub = await pharmacyClient.post('/pharmacy/submit');
  assert.equal(sub.status, 200, JSON.stringify(sub.data));
  const admin = ctx.adminClient ?? (ctx.adminClient = await makeAdmin(ctx));
  const d = await admin.post(`/admin/pharmacies/${id}/decision`, { decision: 'verify' });
  assert.equal(d.status, 200, JSON.stringify(d.data));
}

async function makeAdmin(ctx) {
  const c = ctx.client();
  const email = `admin${++n}@example.com`;
  const r = await c.post('/auth/register', { name: 'Admin', email, password: 'correct-horse-9' });
  await ctx.store.merge('users', r.data.user.id, { role: 'admin' });
  return c;
}

async function seedCatalog(ctx) {
  const meds = [
    { id: 'm1', name: 'Dolo 650', genericName: 'Paracetamol', category: 'Analgesic', description: 'Fever', price: 30, requiresPrescription: false },
    { id: 'm11', name: 'Augmentin 625', genericName: 'Amoxicillin + Clavulanic Acid', category: 'Antibiotic', description: 'Bacterial infections', price: 200, requiresPrescription: true, isCritical: true },
    { id: 'm41', name: 'Glycomet 500', genericName: 'Metformin', category: 'Antidiabetic', description: 'Diabetes', price: 45, requiresPrescription: true },
    { id: 'm21', name: 'Cetrizine', genericName: 'Cetirizine', category: 'Antihistamine', description: 'Allergy', price: 18, requiresPrescription: false },
  ];
  for (const m of meds) await ctx.store.set('medicines', m.id, m);
  ctx.care.core.invalidate();
}

const stock = (c, id, body) => c.put(`/pharmacy/inventory/${id}`, { status: 'available', quantity: 50, price: 25, ...body });

// ─────────────────────────────────────────────────────────────────────────────

describe('care: accounts and access', () => {
  let ctx;
  before(async () => { ctx = await boot(); await seedCatalog(ctx); });

  test('care API needs the access-gate session and the CSRF header', async () => {
    const noGate = await fetch(`${ctx.url}/api/ai-lab/care/me`, { headers: { 'x-ai-lab': '1' } });
    assert.equal(noGate.status, 401);
    const noHeader = await fetch(`${ctx.url}/api/ai-lab/care/auth/login`, { method: 'POST', headers: { cookie: ctx.gateCookie, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(noHeader.status, 403);
  });

  test('register, sign in, wrong password, duplicate email, weak password', async () => {
    const c = ctx.client();
    assert.equal((await c.get('/me')).data.user, null);
    const weak = await c.post('/auth/register', { name: 'A B', email: 'weak@example.com', password: 'short' });
    assert.equal(weak.status, 400);
    const reg = await c.post('/auth/register', { name: 'Asha Rao', email: 'asha@example.com', password: 'correct-horse-9' });
    assert.equal(reg.status, 200);
    assert.equal(reg.data.user.role, 'user');
    assert.equal((await c.get('/me')).data.user.email, 'asha@example.com');
    const dup = await ctx.client().post('/auth/register', { name: 'Asha', email: 'asha@example.com', password: 'correct-horse-9' });
    assert.equal(dup.status, 409);
    const bad = await ctx.client().post('/auth/login', { email: 'asha@example.com', password: 'wrong-password-1' });
    assert.equal(bad.status, 401);
    const good = ctx.client();
    assert.equal((await good.post('/auth/login', { email: 'asha@example.com', password: 'correct-horse-9' })).status, 200);
    assert.equal((await good.post('/auth/logout')).status, 200);
  });

  test('profile uses the existing `users` collection shape', async () => {
    const u = await newUser(ctx);
    const doc = await ctx.store.get('users', u.id);
    assert.equal(doc.role, 'user');
    assert.equal(doc.points, 0);
    assert.ok(!('password' in doc) && !('hash' in doc));
  });

  test('user-only and pharmacy-only areas are role protected', async () => {
    const u = await newUser(ctx);
    const rx = await newPharmacy(ctx, { name: 'Role Pharmacy', where: at(1), verified: false });
    assert.equal((await ctx.client().get('/family/members')).status, 401);
    assert.equal((await u.get('/pharmacy/inventory')).status, 403);
    assert.equal((await u.get('/admin/pharmacies')).status, 403);
    assert.equal((await rx.get('/family/members')).status, 403);
    assert.equal((await rx.post('/missions/preview', { items: [] })).status, 403);
    assert.equal((await rx.post('/sos', { medicineName: 'x', quantity: 1, location: HOME })).status, 403);
  });

  test('place search proxies the geocoder and validates input', async () => {
    const u = await newUser(ctx);
    assert.equal((await u.get('/geocode?q=ab')).status, 400);
    const r = await u.get('/geocode?q=Koramangala');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.places[0], { label: 'Koramangala, Bengaluru', lat: 12.9352, lng: 77.6245 });
    await u.get('/geocode?q=Koramangala');
    assert.equal(ctx.geocoderCalls.length, 1, 'second identical search is served from cache');
  });
});

describe('care: pharmacy verification and inventory', () => {
  let ctx;
  before(async () => { ctx = await boot(); await seedCatalog(ctx); });

  test('verification needs licence number, document, location, and admin approval', async () => {
    const c = ctx.client();
    const reg = await c.post('/auth/register-partner', { pharmacyName: 'Green Cross', email: 'gc@example.com', password: 'correct-horse-9', address: 'MG Road', phone: '+91 80 000 0000' });
    const id = reg.data.user.id;
    assert.equal((await c.post('/pharmacy/submit')).status, 409);
    // mirrors the main site's partner document
    assert.equal((await ctx.store.get('pharmacies', id)).type, 'Local Store');
    assert.equal((await c.get('/pharmacy/profile')).data.profile.verificationStatus, 'unverified');
    await c.put('/pharmacy/profile', { licenseNumber: 'KA-0001', location: at(0.5) });
    assert.equal((await c.post('/pharmacy/submit')).status, 409, 'still missing the document');
    const doc = await c.raw('/pharmacy/documents', PDF, { 'content-type': 'application/pdf', 'x-file-name': 'l.pdf' });
    assert.equal(doc.status, 200);
    assert.equal((await c.post('/pharmacy/submit')).data.profile.verificationStatus, 'pending');
    const admin = await makeAdmin(ctx);
    const queue = await admin.get('/admin/pharmacies');
    assert.equal(queue.data.pharmacies[0].verificationStatus, 'pending');
    assert.equal((await admin.post(`/admin/pharmacies/${id}/decision`, { decision: 'reject' })).status, 400, 'a reason is required');
    assert.equal((await admin.post(`/admin/pharmacies/${id}/decision`, { decision: 'verify' })).status, 200);
    assert.equal((await c.get('/pharmacy/profile')).data.profile.verificationStatus, 'verified');
  });

  test('documents are encrypted at rest and every read is audited', async () => {
    const c = await newPharmacy(ctx, { name: 'Vault Pharmacy', where: at(1), verified: false });
    await c.raw('/pharmacy/documents', PDF, { 'content-type': 'application/pdf', 'x-file-name': 'licence.pdf' });
    const meta = (await ctx.store.get('ailab_pharmacy_profiles', c.id)).documents[0];
    const stored = await ctx.blobs.get(meta.blobKey);
    assert.ok(!stored.includes('SECRET-LICENCE-TEXT'), 'ciphertext must not contain the plaintext');
    const dl = await c.get(`/pharmacy/documents/${meta.id}`);
    assert.equal(dl.status, 200);
    assert.ok(dl.data.includes('SECRET-LICENCE-TEXT'));
    assert.equal(dl.res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(dl.res.headers.get('content-disposition'), /^attachment/);
    const other = await newPharmacy(ctx, { name: 'Snoop Pharmacy', where: at(2), verified: false });
    assert.equal((await other.get(`/pharmacy/documents/${meta.id}`)).status, 404, 'cannot read another pharmacy’s document');
    const audit = (await c.get('/audit')).data.entries;
    assert.ok(audit.some((e) => e.action === 'pharmacy.document_read'));
    const bad = await c.raw('/pharmacy/documents', Buffer.from('<script>alert(1)</script>............'), { 'content-type': 'application/pdf', 'x-file-name': 'x.pdf' });
    assert.equal(bad.status, 415);
  });

  test('changing the map location after verification requires re-review', async () => {
    const c = await newPharmacy(ctx, { name: 'Mover Pharmacy', where: at(1) });
    assert.equal((await c.get('/pharmacy/profile')).data.profile.verificationStatus, 'verified');
    await c.put('/pharmacy/profile', { location: at(8) });
    assert.equal((await c.get('/pharmacy/profile')).data.profile.verificationStatus, 'unverified');
    assert.ok((await c.get('/audit')).data.entries.some((e) => e.action === 'pharmacy.verification_reset'));
  });

  test('stock updates validate input, write history, and are audited', async () => {
    const c = await newPharmacy(ctx, { name: 'Stock Pharmacy', where: at(1) });
    const future = new Date(ctx.clock.t + 200 * DAY).toISOString().slice(0, 10);
    const past = new Date(ctx.clock.t - 5 * DAY).toISOString().slice(0, 10);
    assert.equal((await stock(c, 'nope')).status, 404);
    assert.equal((await stock(c, 'm1', { status: 'bogus' })).status, 400);
    assert.equal((await stock(c, 'm1', { quantity: 0 })).status, 400, 'quantity 0 cannot be "available"');
    assert.equal((await stock(c, 'm1', { expiryDate: past })).status, 400, 'expired stock cannot be listed as available');
    assert.equal((await stock(c, 'm1', { price: -1 })).status, 400);
    const ok = await stock(c, 'm1', { batchNumber: 'B-123', expiryDate: future, manufacturer: 'Micro Labs' });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.stock.lastVerifiedAt, new Date(ctx.clock.t).toISOString());
    assert.equal((await ctx.store.list('ailab_stock_events', { eq: { pharmacyId: c.id } })).length, 1);
    const inv = await c.get('/pharmacy/inventory');
    assert.equal(inv.data.items[0].medicineName, 'Dolo 650');
    assert.equal(inv.data.items[0].classification.color, 'green');
    assert.ok((await c.get('/audit')).data.entries.some((e) => e.action === 'stock.update'));
    // another pharmacy cannot modify this one's stock: each pharmacy only ever writes its own record
    const other = await newPharmacy(ctx, { name: 'Other Pharmacy', where: at(2) });
    await stock(other, 'm1', { price: 99 });
    assert.equal((await ctx.store.get('ailab_stock', `${c.id}__m1`)).price, 25);
  });

  test('"confirm stock" refreshes the verification time and keeps history', async () => {
    const c = await newPharmacy(ctx, { name: 'Confirm Pharmacy', where: at(1) });
    await stock(c, 'm1');
    ctx.clock.t += 20 * HOUR;
    const r = await c.post('/pharmacy/inventory/confirm', {});
    assert.equal(r.data.confirmed, 1);
    const rec = await ctx.store.get('ailab_stock', `${c.id}__m1`);
    assert.equal(rec.lastVerifiedAt, new Date(ctx.clock.t).toISOString());
    assert.equal((await ctx.store.list('ailab_stock_events', { eq: { pharmacyId: c.id } })).filter((e) => e.kind === 'verify').length, 1);
  });
});

describe('care: availability radar', () => {
  let ctx;
  before(async () => { ctx = await boot(); await seedCatalog(ctx); });

  test('green only for verified + fresh; yellow when stale, unverified or legacy; red when reported unavailable', async () => {
    const green = await newPharmacy(ctx, { name: 'Verified Fresh', where: at(1) });
    const stale = await newPharmacy(ctx, { name: 'Verified Stale', where: at(2) });
    const unver = await newPharmacy(ctx, { name: 'Unverified', where: at(3), verified: false });
    const red = await newPharmacy(ctx, { name: 'Verified Out', where: at(4) });
    const far = await newPharmacy(ctx, { name: 'Far Away', where: at(40) });
    await stock(stale, 'm1');
    ctx.clock.t += 30 * HOUR;
    await stock(green, 'm1');
    await stock(unver, 'm1');
    await stock(red, 'm1', { status: 'unavailable', quantity: undefined, price: undefined });
    await stock(far, 'm1');
    // a legacy listing from the main site's `pharmacies.inventory` array
    await ctx.store.set('pharmacies', 'p1', { id: 'p1', name: 'Apollo Legacy', address: 'Indiranagar', phone: '1', type: 'Hub', rating: 4.8, location: { latitude: at(1.5).lat, longitude: at(1.5).lng }, inventory: [{ medicineId: 'm1', quantity: 80, lastUpdated: '2025-01-01T00:00:00Z' }] });
    ctx.care.core.invalidate();

    const user = await newUser(ctx);
    const r = await user.get(`/radar?medicineId=m1&lat=${HOME.lat}&lng=${HOME.lng}&radiusKm=10`);
    assert.equal(r.status, 200);
    const by = Object.fromEntries(r.data.results.map((x) => [x.pharmacy.name, x]));
    assert.equal(by['Verified Fresh'].color, 'green');
    assert.equal(by['Verified Fresh'].label, 'Recently verified available');
    assert.equal(by['Verified Stale'].color, 'yellow');
    assert.match(by['Verified Stale'].reason, /more than 24 hours/);
    assert.equal(by['Unverified'].color, 'yellow');
    assert.match(by['Unverified'].reason, /not completed/);
    assert.equal(by['Verified Out'].color, 'red');
    assert.equal(by['Apollo Legacy'].color, 'yellow');
    assert.equal(by['Apollo Legacy'].source, 'legacy_listing');
    assert.equal(by['Apollo Legacy'].lastVerifiedAt, null, 'legacy listings never show a verification time');
    assert.equal(by['Far Away'], undefined, 'outside the radius');
    assert.deepEqual(r.data.counts, { green: 1, yellow: 3, red: 1, grey: 0 });
    // sorted green → yellow → red, then by distance
    assert.deepEqual(r.data.results.map((x) => x.color), ['green', 'yellow', 'yellow', 'yellow', 'red']);
    // filters
    const onlyGreen = await user.get(`/radar?medicineId=m1&lat=${HOME.lat}&lng=${HOME.lng}&radiusKm=10&colors=green`);
    assert.deepEqual(onlyGreen.data.results.map((x) => x.color), ['green']);
    // distance
    assert.ok(Math.abs(by['Verified Fresh'].pharmacy.distanceKm - 1) < 0.2);
    // freshness expires: 25 hours later the green pharmacy is no longer "recently verified"
    ctx.clock.t += 25 * HOUR;
    const later = await user.get(`/radar?medicineId=m1&lat=${HOME.lat}&lng=${HOME.lng}&radiusKm=10`);
    assert.equal(later.data.counts.green, 0);
    assert.equal(later.data.counts.red, 0, 'an old "unavailable" report is no longer shown as current');
    // a pharmacy that never reported m11 is not shown at all
    const none = await user.get(`/radar?medicineId=m11&lat=${HOME.lat}&lng=${HOME.lng}&radiusKm=10`);
    assert.equal(none.data.results.length, 0);
    assert.equal((await user.get('/radar?medicineId=zzz')).status, 404);
  });

  test('pharmacies still on the sign-up placeholder location are not placed on the map', async () => {
    const c = ctx.client();
    await c.post('/auth/register-partner', { pharmacyName: 'Placeholder Pharmacy', email: 'ph@example.com', password: 'correct-horse-9', address: 'x', phone: '+91 80 000 0000' });
    const user = await newUser(ctx);
    const r = await user.get(`/radar?medicineId=m1&lat=${HOME.lat}&lng=${HOME.lng}&radiusKm=50`);
    assert.ok(!r.data.results.some((x) => x.pharmacy.name === 'Placeholder Pharmacy'));
  });

  test('find medicines ranks name matches first', async () => {
    const user = await newUser(ctx);
    const r = await user.get('/medicines?q=dolo');
    assert.equal(r.data.medicines[0].id, 'm1');
    assert.equal((await user.get('/medicines?q=metformin')).data.medicines[0].id, 'm41');
    assert.equal((await user.get('/medicines?q=zzzzzz')).data.medicines.length, 0);
  });
});

describe('care: medicine SOS', () => {
  let ctx;
  before(async () => { ctx = await boot(); await seedCatalog(ctx); });

  test('broadcast reaches only verified pharmacies in range; only they can respond', async () => {
    const near = await newPharmacy(ctx, { name: 'Near Verified', where: at(2), delivery: true });
    const nearUnverified = await newPharmacy(ctx, { name: 'Near Unverified', where: at(1), verified: false });
    const far = await newPharmacy(ctx, { name: 'Far Verified', where: at(30) });
    const user = await newUser(ctx);
    const created = await user.post('/sos', { medicineId: 'm11', dosage: '625 mg', quantity: 2, location: { ...HOME, label: 'Koramangala' }, radiusKm: 10, notes: 'urgent' });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const sos = created.data.sos;
    assert.equal(sos.status, 'open');
    assert.equal(sos.medicineName, 'Augmentin 625');
    assert.equal(sos.notifiedCount, 1);

    // the pharmacy receives a persisted notification and the request in its inbox
    assert.equal((await near.get('/notifications')).data.items[0].type, 'sos.new');
    const inbox = (await near.get('/pharmacy/sos')).data.requests;
    assert.equal(inbox.length, 1);
    assert.ok(Math.abs(inbox[0].distanceKm - 2) < 0.3);
    assert.equal(inbox[0].requesterName, 'Asha');
    assert.ok(!('userId' in inbox[0]) && !('location' in inbox[0]), 'no requester identity or exact position leaks to pharmacies');
    assert.equal((await far.get('/pharmacy/sos')).data.requests.length, 0);
    assert.equal((await nearUnverified.get('/pharmacy/sos')).data.requests.length, 0);

    // not targeted / not verified → cannot respond
    assert.equal((await far.post(`/pharmacy/sos/${sos.id}/respond`, { availability: 'available' })).status, 404);
    await ctx.store.merge('ailab_sos', sos.id, { targetPharmacyIds: [...(await ctx.store.get('ailab_sos', sos.id)).targetPharmacyIds, nearUnverified.id] });
    assert.equal((await nearUnverified.post(`/pharmacy/sos/${sos.id}/respond`, { availability: 'available' })).status, 403);

    // validation
    assert.equal((await near.post(`/pharmacy/sos/${sos.id}/respond`, { availability: 'maybe' })).status, 400);
    const noDelivery = await newPharmacy(ctx, { name: 'No Delivery', where: at(2.5), delivery: false });
    await ctx.store.merge('ailab_sos', sos.id, { targetPharmacyIds: [...(await ctx.store.get('ailab_sos', sos.id)).targetPharmacyIds, noDelivery.id] });
    assert.equal((await noDelivery.post(`/pharmacy/sos/${sos.id}/respond`, { availability: 'available', price: 190, fulfilment: 'delivery' })).status, 400);

    // verified pharmacy responds; the user is notified and sees the response
    const resp = await near.post(`/pharmacy/sos/${sos.id}/respond`, { availability: 'available', price: 195, quantityAvailable: 2, fulfilment: 'both', etaMinutes: 30, note: 'Ready at counter' });
    assert.equal(resp.status, 200, JSON.stringify(resp.data));
    const detail = (await user.get(`/sos/${sos.id}`)).data.sos;
    assert.equal(detail.responses.length, 1);
    assert.equal(detail.responses[0].pharmacy.name, 'Near Verified');
    assert.equal(detail.responses[0].pharmacy.phone, '+91 80 1234 5678');
    assert.equal(detail.responses[0].price, 195);
    assert.ok(Math.abs(detail.responses[0].distanceKm - 2) < 0.3);
    assert.equal((await user.get('/notifications')).data.items[0].type, 'sos.response');
    assert.ok(!('targetPharmacyIds' in detail));

    // updating a response keeps one record per pharmacy
    await near.post(`/pharmacy/sos/${sos.id}/respond`, { availability: 'available', price: 190, fulfilment: 'collection' });
    assert.equal((await user.get(`/sos/${sos.id}`)).data.sos.responses.length, 1);
  });

  test('other users cannot read or change someone else’s request', async () => {
    const a = await newUser(ctx);
    const b = await newUser(ctx);
    const { data } = await a.post('/sos', { medicineName: 'Rare Tablet', quantity: 1, location: HOME });
    assert.equal((await b.get(`/sos/${data.sos.id}`)).status, 403);
    assert.equal((await b.post(`/sos/${data.sos.id}/cancel`)).status, 403);
    assert.equal((await b.get('/sos')).data.requests.length, 0);
  });

  test('cancel, fulfil, widen, expiry and the open-request limit', async () => {
    const user = await newUser(ctx);
    const first = (await user.post('/sos', { medicineName: 'Alpha', quantity: 1, location: HOME })).data.sos;
    const cancelled = await user.post(`/sos/${first.id}/cancel`);
    assert.equal(cancelled.data.sos.status, 'cancelled');
    assert.equal((await user.post(`/sos/${first.id}/cancel`)).status, 409);

    const second = (await user.post('/sos', { medicineName: 'Bravo', quantity: 1, location: HOME, expiresInHours: 2, radiusKm: 2 })).data.sos;
    const far = await newPharmacy(ctx, { name: 'Widen Target', where: at(6) });
    assert.equal((await user.get(`/sos/${second.id}`)).data.sos.notifiedCount, 0);
    const widened = await user.post(`/sos/${second.id}/widen`, { radiusKm: 10 });
    assert.equal(widened.data.sos.notifiedCount >= 1, true);
    assert.equal((await far.get('/pharmacy/sos')).data.requests.some((r) => r.id === second.id), true);
    assert.equal((await user.post(`/sos/${second.id}/widen`, { radiusKm: 5 })).status, 400, 'cannot narrow');

    ctx.clock.t += 3 * HOUR;
    const expired = (await user.get(`/sos/${second.id}`)).data.sos;
    assert.equal(expired.status, 'expired');
    assert.equal((await far.post(`/pharmacy/sos/${second.id}/respond`, { availability: 'available' })).status, 409);
    assert.equal((await user.post(`/sos/${second.id}/cancel`)).status, 409);
    assert.ok((await user.get('/notifications')).data.items.some((x) => x.type === 'sos.expired'));

    const third = (await user.post('/sos', { medicineName: 'Charlie', quantity: 1, location: HOME })).data.sos;
    const done = await user.post(`/sos/${third.id}/fulfil`, {});
    assert.equal(done.data.sos.status, 'fulfilled');

    // limit: max 3 open at once
    for (const m of ['D1', 'D2', 'D3']) assert.equal((await user.post('/sos', { medicineName: m, quantity: 1, location: HOME })).status, 200);
    const over = await user.post('/sos', { medicineName: 'D4', quantity: 1, location: HOME });
    assert.equal(over.status, 409);
    // history includes closed requests
    assert.ok((await user.get('/sos')).data.requests.length >= 6);
  });

  test('input validation', async () => {
    const user = await newUser(ctx);
    assert.equal((await user.post('/sos', { quantity: 1, location: HOME })).status, 400, 'medicine name required');
    assert.equal((await user.post('/sos', { medicineName: 'X1', quantity: 0, location: HOME })).status, 400);
    assert.equal((await user.post('/sos', { medicineName: 'X1', quantity: 1, location: { lat: 200, lng: 0 } })).status, 400);
    assert.equal((await user.post('/sos', { medicineName: 'X1', quantity: 1 })).status, 400, 'location required');
    assert.equal((await user.post('/sos', { medicineId: 'unknown', quantity: 1, location: HOME })).status, 400);
  });
});

describe('care: mission planner', () => {
  let ctx;
  let user;
  before(async () => {
    ctx = await boot();
    await seedCatalog(ctx);
    const a = await newPharmacy(ctx, { name: 'Pharmacy A', where: at(1) });
    const b = await newPharmacy(ctx, { name: 'Pharmacy B', where: at(3) });
    const c = await newPharmacy(ctx, { name: 'Pharmacy C', where: at(2) });
    // A: m1 + m41 ; B: m1 + m11 + m41 (cheaper m1) ; C: m21 only; nobody: nothing for 'zzz'
    await stock(a, 'm1', { price: 30 }); await stock(a, 'm41', { price: 50 });
    await stock(b, 'm1', { price: 22 }); await stock(b, 'm11', { price: 190 }); await stock(b, 'm41', { price: 44 });
    await stock(c, 'm21', { price: 15 });
    user = await newUser(ctx);
  });

  const mission = (items, extra = {}) => ({ title: 'Mum’s medicines', location: HOME, radiusKm: 10, items, ...extra });

  test('finds a combination, flags unavailable medicines, and never claims route optimality', async () => {
    const r = await user.post('/missions/preview', mission([
      { medicineId: 'm1', quantity: 2 }, { medicineId: 'm11', quantity: 1, dosage: '625' }, { medicineId: 'm41', quantity: 3 }, { medicineId: 'm21', quantity: 1 }, { name: 'Unlisted Syrup', quantity: 1 },
    ]));
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const plan = r.data.plan;
    assert.equal(plan.summary.medicines, 5);
    assert.equal(plan.summary.coverable, 4);
    assert.deepEqual(plan.unavailable.map((u) => u.name), ['Unlisted Syrup']);
    assert.ok(plan.plans.length >= 1);
    const fewest = plan.plans.find((p) => p.id === 'fewest_visits');
    assert.equal(fewest.totals.medicinesCovered, 4);
    assert.equal(fewest.totals.visits, 2, 'B (m1,m11,m41) + C (m21) beats three stops');
    const names = fewest.stops.map((s) => s.pharmacy.name).sort();
    assert.deepEqual(names, ['Pharmacy B', 'Pharmacy C']);
    // m1 was cheaper at B, prices are totalled from pharmacy-entered prices
    const stopB = fewest.stops.find((s) => s.pharmacy.name === 'Pharmacy B');
    assert.equal(stopB.items.find((i) => i.name === 'Dolo 650').unitPrice, 22);
    assert.equal(fewest.totals.estimatedCost, 22 * 2 + 190 + 44 * 3 + 15);
    assert.ok(plan.notes.some((t) => /straight-line/.test(t)));
    assert.ok(!JSON.stringify(plan).match(/optimal route|globally optimal(?! optimum)/i) || plan.notes.join(' ').includes('not a guaranteed global optimum'));
    assert.ok(plan.comparison.length >= 3);
    const nearest = plan.plans.find((p) => p.id === 'nearest');
    if (nearest) assert.ok(nearest.totals.straightLineRoundTripKm <= fewest.totals.straightLineRoundTripKm + 1e-9);
  });

  test('prescription status is explicit; saved missions re-plan against live stock', async () => {
    const m = await user.post('/missions', mission([{ medicineId: 'm11', quantity: 1 }, { medicineId: 'm1', quantity: 1 }]));
    assert.equal(m.status, 200);
    const got = await user.get(`/missions/${m.data.mission.id}`);
    const rx = got.data.plan.prescriptionsNeeded;
    assert.deepEqual(rx, [{ name: 'Augmentin 625', status: 'not_attached' }]);
    // another user cannot see it
    const other = await newUser(ctx);
    assert.equal((await other.get(`/missions/${m.data.mission.id}`)).status, 404);
    assert.equal((await other.del(`/missions/${m.data.mission.id}`)).status, 404);
    assert.equal((await user.get('/missions')).data.missions.length >= 1, true);
    assert.equal((await user.del(`/missions/${m.data.mission.id}`)).status, 200);
  });

  test('validation: duplicates, empty list, bad quantity, foreign prescription', async () => {
    assert.equal((await user.post('/missions/preview', mission([]))).status, 400);
    assert.equal((await user.post('/missions/preview', mission([{ medicineId: 'm1', quantity: 1 }, { medicineId: 'm1', quantity: 2 }]))).status, 400);
    assert.equal((await user.post('/missions/preview', mission([{ medicineId: 'm1', quantity: 0 }]))).status, 400);
    assert.equal((await user.post('/missions/preview', mission([{ medicineId: 'm1', quantity: 1, prescriptionId: 'does-not-exist' }]))).status, 404);
  });

  test('stop ordering is the shortest straight-line round trip', () => {
    const start = { lat: 0, lng: 0 };
    const stops = [{ id: 'far', location: { lat: 0, lng: 0.2 } }, { id: 'near', location: { lat: 0, lng: 0.05 } }, { id: 'mid', location: { lat: 0, lng: 0.1 } }];
    const { order, km } = bestStopOrder(start, stops);
    assert.deepEqual(order.map((s) => s.id).sort(), ['far', 'mid', 'near']);
    assert.ok(['near,mid,far', 'far,mid,near'].includes(order.map((s) => s.id).join(',')), 'monotone order, either direction');
    assert.ok(Math.abs(km - 2 * haversineKm(start, stops[0].location)) < 1e-6);
  });
});

describe('care: family centre', () => {
  let ctx;
  before(async () => { ctx = await boot(); await seedCatalog(ctx); });

  test('members, medicines, refill maths and history', async () => {
    const owner = await newUser(ctx, 'Priya Nair');
    const m = (await owner.post('/family/members', { name: 'Grandpa', relationship: 'grandparent' })).data.member;
    assert.equal((await owner.post('/family/members', { name: '', relationship: 'child' })).status, 400);
    const med = (await owner.post(`/family/members/${m.id}/medicines`, { name: 'Glycomet 500', medicineId: 'm41', dosage: '500 mg', unitsPerDose: 1, dosesPerDay: 2, supplyUnits: 20, supplyAsOf: '2026-03-01', refillLeadDays: 3, refillQuantity: 60, recurring: true })).data.medicine;
    assert.equal(med.refill.daysLeft, 10);
    assert.equal(med.refill.runOutDate, '2026-03-11');
    assert.equal(med.refill.state, 'ok');

    ctx.clock.t += 8 * DAY; // 2026-03-09 → 2 days left, inside the 3-day lead
    const detail = (await owner.get(`/family/members/${m.id}`)).data;
    assert.equal(detail.medicines[0].refill.state, 'refill_soon');
    assert.equal(detail.medicines[0].refill.daysLeft, 2);
    assert.equal((await owner.get('/family/refills')).data.refills[0].name, 'Glycomet 500');

    // reminders: created once per medicine per run-out date, no duplicates on re-scan
    await ctx.care.family.scanRefills();
    await ctx.care.family.scanRefills();
    assert.equal((await owner.get('/notifications')).data.items.filter((x) => x.type === 'refill').length, 1);

    const refilled = (await owner.post(`/family/members/${m.id}/medicines/${med.id}/refill`, { units: 60 })).data.medicine;
    assert.equal(refilled.supplyUnits, 64, '4 units were left (2 days × 2) and 60 were added');
    assert.equal(refilled.refill.state, 'ok');

    await owner.put(`/family/members/${m.id}/medicines/${med.id}`, { status: 'stopped' });
    const hist = (await owner.get(`/family/members/${m.id}/medicines/${med.id}/history`)).data.history;
    assert.deepEqual(hist.map((h) => h.kind).sort(), ['added', 'refilled', 'stopped']);
    assert.equal((await owner.get('/family/refills')).data.refills.length, 0, 'stopped medicines are not planned');
  });

  test('as-needed medicines have no run-out prediction', async () => {
    const owner = await newUser(ctx);
    const m = (await owner.post('/family/members', { name: 'Me', relationship: 'self' })).data.member;
    const med = (await owner.post(`/family/members/${m.id}/medicines`, { name: 'Dolo 650', asNeeded: true, supplyUnits: 10 })).data.medicine;
    assert.equal(med.refill.state, 'as_needed');
  });

  test('strangers, pharmacies and admins cannot see family health data', async () => {
    const owner = await newUser(ctx);
    const m = (await owner.post('/family/members', { name: 'Child', relationship: 'child' })).data.member;
    await owner.post(`/family/members/${m.id}/medicines`, { name: 'Cetrizine', dosesPerDay: 1, supplyUnits: 10 });
    const stranger = await newUser(ctx);
    assert.equal((await stranger.get(`/family/members/${m.id}`)).status, 404, 'existence is not revealed');
    assert.equal((await stranger.post(`/family/members/${m.id}/medicines`, { name: 'x1' })).status, 404);
    assert.equal((await stranger.del(`/family/members/${m.id}`)).status, 404);
    const rx = await newPharmacy(ctx, { name: 'Curious Pharmacy', where: at(1) });
    assert.equal((await rx.get(`/family/members/${m.id}`)).status, 403);
    const admin = await makeAdmin(ctx);
    assert.equal((await admin.get(`/family/members/${m.id}`)).status, 403);
  });

  test('caregiver sharing: invite codes, view vs manage, revocation, audit trail', async () => {
    const owner = await newUser(ctx, 'Owner One');
    const a = (await owner.post('/family/members', { name: 'Alice', relationship: 'parent' })).data.member;
    const b = (await owner.post('/family/members', { name: 'Bob', relationship: 'parent' })).data.member;
    const caregiver = await newUser(ctx, 'Care Giver');
    assert.equal((await caregiver.post('/family/invites/redeem', { code: 'NOPE1234' })).status, 400);
    assert.equal((await owner.post('/family/invites', { memberIds: ['not-mine'] })).status, 400);

    const inv = (await owner.post('/family/invites', { memberIds: [a.id], permission: 'view' })).data;
    assert.match(inv.code, /^[0-9A-F]{10}$/);
    assert.equal((await owner.post('/family/invites/redeem', { code: inv.code })).status, 400, 'cannot accept own invite');
    assert.equal((await caregiver.post('/family/invites/redeem', { code: inv.code })).status, 200);
    assert.equal((await caregiver.post('/family/invites/redeem', { code: inv.code })).status, 400, 'one-time code');

    const seen = (await caregiver.get('/family/members')).data.members;
    assert.deepEqual(seen.map((x) => x.name), ['Alice']);
    assert.equal(seen[0].access, 'view');
    assert.equal((await caregiver.get(`/family/members/${a.id}`)).status, 200);
    assert.equal((await caregiver.get(`/family/members/${b.id}`)).status, 404, 'not shared');
    assert.equal((await caregiver.post(`/family/members/${a.id}/medicines`, { name: 'Sneaky' })).status, 403, 'view-only');
    assert.equal((await caregiver.put(`/family/members/${a.id}`, { name: 'Renamed' })).status, 403);

    // upgrade to manage with a second invite
    const inv2 = (await owner.post('/family/invites', { memberIds: [a.id], permission: 'manage' })).data;
    await caregiver.post('/family/invites/redeem', { code: inv2.code });
    const added = await caregiver.post(`/family/members/${a.id}/medicines`, { name: 'Telma 40', dosesPerDay: 1, supplyUnits: 30 });
    assert.equal(added.status, 200);
    assert.equal((await caregiver.del(`/family/members/${a.id}`)).status, 403, 'only the owner can remove a person');
    assert.equal((await caregiver.post('/family/invites', { memberIds: [a.id] })).data.code === undefined, true, 'caregiver cannot re-share someone else’s family');

    // the owner can see who accessed what
    const ownerAudit = (await owner.get('/audit')).data.entries.map((e) => e.action);
    for (const act of ['family.invite_create', 'family.invite_redeem', 'family.medicine_add', 'family.member_view']) assert.ok(ownerAudit.includes(act), act);

    // revoke → immediate loss of access
    const grant = (await owner.get('/family/sharing')).data.given[0];
    assert.equal((await owner.del(`/family/sharing/${grant.id}`)).status, 200);
    assert.equal((await caregiver.get(`/family/members/${a.id}`)).status, 404);
    assert.equal((await caregiver.get('/family/members')).data.members.length, 0);
  });

  test('expired invite codes are rejected', async () => {
    const owner = await newUser(ctx);
    const m = (await owner.post('/family/members', { name: 'Eve', relationship: 'other' })).data.member;
    const inv = (await owner.post('/family/invites', { memberIds: [m.id] })).data;
    ctx.clock.t += 4 * DAY;
    assert.equal((await (await newUser(ctx)).post('/family/invites/redeem', { code: inv.code })).status, 400);
  });

  test('prescriptions are encrypted, access-controlled, audited and deleted with the person', async () => {
    const owner = await newUser(ctx);
    const m = (await owner.post('/family/members', { name: 'Dad', relationship: 'parent' })).data.member;
    const up = await owner.raw(`/family/members/${m.id}/prescriptions`, PNG, { 'content-type': 'image/png', 'x-file-name': 'rx%201.png', 'x-rx-title': 'Diabetes review', 'x-rx-doctor': 'Dr. Rao', 'x-rx-issued': '2026-02-20' });
    assert.equal(up.status, 200, JSON.stringify(up.data));
    const rx = up.data.prescription;
    assert.equal(rx.title, 'Diabetes review');
    assert.ok(!('blobKey' in rx), 'storage keys are never exposed');
    const stored = await ctx.blobs.get((await ctx.store.get('ailab_prescriptions', rx.id)).blobKey);
    assert.ok(!stored.includes('SECRET-RX-IMAGE'));
    const dl = await owner.get(`/family/prescriptions/${rx.id}/file`);
    assert.equal(dl.status, 200);
    assert.ok(dl.data.includes('SECRET-RX-IMAGE'));
    assert.equal(dl.res.headers.get('cache-control'), 'private, no-store');

    const stranger = await newUser(ctx);
    assert.equal((await stranger.get(`/family/prescriptions/${rx.id}/file`)).status, 404);
    assert.equal((await stranger.del(`/family/prescriptions/${rx.id}`)).status, 404);
    assert.equal((await owner.raw(`/family/members/${m.id}/prescriptions`, Buffer.from('not an image at all....'), { 'content-type': 'image/png' })).status, 415);
    assert.ok((await owner.get('/audit')).data.entries.some((e) => e.action === 'family.prescription_read'));

    // a prescription can be attached to a mission only by someone who may see it
    const miss = await owner.post('/missions/preview', { location: HOME, radiusKm: 5, items: [{ medicineId: 'm11', quantity: 1, prescriptionId: rx.id }] });
    assert.equal(miss.status, 200);
    assert.deepEqual(miss.data.plan.prescriptionsNeeded, [{ name: 'Augmentin 625', status: 'attached' }]);
    assert.equal((await stranger.post('/missions/preview', { location: HOME, radiusKm: 5, items: [{ medicineId: 'm11', quantity: 1, prescriptionId: rx.id }] })).status, 404);

    const blobKey = (await ctx.store.get('ailab_prescriptions', rx.id)).blobKey;
    assert.equal((await owner.del(`/family/members/${m.id}`)).status, 200);
    assert.equal(await ctx.store.get('ailab_prescriptions', rx.id), null);
    assert.equal(await ctx.blobs.get(blobKey), null, 'files are deleted with the person');
  });

  test('availability overview uses the radar for each medicine', async () => {
    const rx = await newPharmacy(ctx, { name: 'Family Pharmacy', where: at(1) });
    await stock(rx, 'm41');
    const owner = await newUser(ctx);
    const m = (await owner.post('/family/members', { name: 'Mum', relationship: 'parent' })).data.member;
    await owner.post(`/family/members/${m.id}/medicines`, { name: 'Glycomet 500', medicineId: 'm41', dosesPerDay: 2, supplyUnits: 30 });
    await owner.post(`/family/members/${m.id}/medicines`, { name: 'Homeopathic drops', dosesPerDay: 2, supplyUnits: 30 });
    const o = (await owner.get(`/family/overview?lat=${HOME.lat}&lng=${HOME.lng}&radiusKm=10`)).data.people[0];
    assert.equal(o.medicines.find((x) => x.name === 'Glycomet 500').best.color, 'green');
    assert.equal(o.medicines.find((x) => x.name === 'Homeopathic drops').checked, false, 'non-catalogue medicines are not guessed at');
  });
});

describe('care: shortage predictor (pure analytics)', () => {
  const ev = (day, status, extra = {}) => ({ pharmacyId: 'p', medicineId: 'm', at: new Date(Date.parse('2026-01-01T00:00:00Z') + day * DAY).toISOString(), kind: 'update', status, ...extra });
  const T0 = Date.parse('2026-01-01T00:00:00Z');

  test('segments trust a report for at most 7 days; removals end tracking', () => {
    const segs = segmentsFor([ev(0, 'available'), ev(20, 'unavailable')], T0, T0 + 30 * DAY);
    assert.equal(segs[0].end - segs[0].start, 7 * DAY);
    assert.equal(segs[1].end - segs[1].start, 7 * DAY);
    const r = rateOf(segs);
    assert.equal(r.rate, 0.5);
    assert.deepEqual(segmentsFor([ev(0, 'available'), ev(1, 'available', { kind: 'remove' })], T0, T0 + 30 * DAY).length, 1);
  });

  test('outage episodes: completed vs still open', () => {
    const o = outagesFor([ev(0, 'available'), ev(2, 'unavailable'), ev(5, 'available'), ev(8, 'unavailable')], T0 + 10 * DAY);
    assert.equal(o.length, 2);
    assert.equal(o[0].completed, true);
    assert.equal(o[0].end - o[0].start, 3 * DAY);
    assert.equal(o[1].completed, false);
    assert.equal(o[1].ageMs, 2 * DAY);
  });

  test('restock estimate needs enough past outages and is always an estimate', () => {
    const few = restockEstimate([DAY, 2 * DAY], null, T0);
    assert.equal(few.available, false);
    assert.equal(few.needed, 1);
    assert.match(few.message, /Not enough history/);
    const enough = restockEstimate([2 * DAY, 3 * DAY, 4 * DAY], { start: T0, ageMs: DAY }, T0 + DAY);
    assert.equal(enough.available, true);
    assert.equal(enough.basedOnOutages, 3);
    assert.ok(new Date(enough.window.from) < new Date(enough.window.to));
    assert.match(enough.message, /not a guaranteed restock date/);
    const longer = restockEstimate([2 * DAY, 3 * DAY, 4 * DAY], { start: T0, ageMs: 9 * DAY }, T0 + 9 * DAY);
    assert.equal(longer.window, undefined, 'no window once the outage is longer than past ones');
  });
});

describe('care: shortage predictor (end to end)', () => {
  let ctx;
  before(async () => { ctx = await boot(); await seedCatalog(ctx); });

  test('with no history it says more data is required and invents nothing', async () => {
    const user = await newUser(ctx);
    const o = (await user.get('/shortage')).data;
    assert.equal(o.data.stockReports, 0);
    assert.deepEqual(o.alerts, []);
    assert.deepEqual(o.frequentlyUnavailable, []);
    const d = (await user.get('/shortage/m1')).data;
    assert.equal(d.sufficient, false);
    assert.ok(d.needMore.length >= 1);
    assert.equal(d.availabilityRate, null);
    assert.equal(d.restock.available, false);
    assert.ok(d.series.every((s) => s.availabilityRate === null));
    assert.equal((await user.get('/shortage/nope')).status, 404);
    assert.equal((await user.get('/shortage?days=7')).status, 400);
  });

  test('real pharmacy updates over time produce a trend, an alert and a restock estimate', async () => {
    const pharmacies = [];
    for (let i = 0; i < 3; i++) pharmacies.push(await newPharmacy(ctx, { name: `History ${i}`, where: at(i + 1) }));
    // 24 days: first 12 days stock is available; later each pharmacy runs out, comes back, runs out again…
    for (let day = 0; day < 24; day++) {
      for (const [i, p] of pharmacies.entries()) {
        const out = day >= 12 && (day + i) % 4 < 3; // mostly out in the second half, with short restocks
        await stock(p, 'm1', out ? { status: 'unavailable', quantity: undefined, price: undefined } : {});
      }
      ctx.clock.t += DAY;
    }
    const user = await newUser(ctx);
    const d = (await user.get('/shortage/m1')).data;
    assert.equal(d.sufficient, true, JSON.stringify(d.needMore));
    assert.equal(d.observedPharmacies, 3);
    assert.equal(d.trend, 'declining');
    assert.ok(d.trendDeltaPoints <= -15);
    assert.ok(['watch', 'shortage'].includes(d.alert));
    assert.ok(d.series.some((s) => s.availabilityRate !== null));
    assert.equal(d.restock.available, true, 'enough completed outages were recorded');
    assert.match(d.restock.message, /Estimate only|already longer|typically lasted/);
    assert.ok(d.restock.basedOnOutages >= 3);

    const o = (await user.get('/shortage')).data;
    assert.ok(o.alerts.some((a) => a.id === 'm1'));
    assert.ok(o.frequentlyUnavailable.some((a) => a.id === 'm1'));
    assert.ok(o.data.stockReports >= MIN_EVENTS);
    assert.match(o.disclaimer, /not medical advice/);
    // medicines with no history are not listed
    assert.ok(!o.medicines.some((m) => m.id === 'm21'));
  });

  test('demand trends come from real searches, SOS requests and missions', async () => {
    const user = await newUser(ctx);
    ctx.clock.t += 61 * 1000; // analytics are cached for 60 s
    for (let i = 0; i < 6; i++) await user.get(`/radar?medicineId=m21&lat=${HOME.lat}&lng=${HOME.lng}`);
    ctx.clock.t += 61 * 1000;
    const o = (await user.get('/shortage')).data;
    const t = o.demandTrends.find((x) => x.id === 'm21');
    assert.equal(t.last7Days, 6);
    assert.equal(t.breakdownLast7Days.searches, 6);
    assert.equal(t.changePercent, null, 'no previous week to compare, so no percentage is invented');
  });

  test('pharmacy analytics reflect only its own history', async () => {
    const p = await newPharmacy(ctx, { name: 'Analytics Pharmacy', where: at(1) });
    assert.equal((await p.get('/pharmacy/analytics')).data.analytics.hasHistory, false);
    await stock(p, 'm41');
    await stock(p, 'm21', { status: 'unavailable', quantity: undefined, price: undefined });
    const a = (await p.get('/pharmacy/analytics')).data.analytics;
    assert.equal(a.totals.tracked, 2);
    assert.equal(a.totals.unavailable, 1);
    assert.equal(a.reportsLast30Days, 2);
    assert.equal(a.daily.length, 30);
  });
});

describe('care: medicine trust passport', () => {
  let ctx;
  before(async () => { ctx = await boot(); await seedCatalog(ctx); });

  test('separates catalogue, pharmacy-provided and independent information, and never claims authenticity', async () => {
    const rx = await newPharmacy(ctx, { name: 'Passport Pharmacy', where: at(1) });
    const exp = new Date(ctx.clock.t + 40 * DAY).toISOString().slice(0, 10);
    await stock(rx, 'm11', { batchNumber: 'AUG-778', expiryDate: exp, manufacturer: 'GSK' });
    const user = await newUser(ctx);
    const p = (await user.get('/passport/m11')).data;
    assert.equal(p.medicine.source, 'catalogue');
    assert.equal(p.listings.length, 1);
    const l = p.listings[0];
    assert.deepEqual(l.pharmacyProvided, { manufacturer: 'GSK', batchNumber: 'AUG-778', expiryDate: exp, price: 25 });
    assert.equal(l.independentChecks.length, 0);
    const byKey = Object.fromEntries(l.checklist.map((c) => [c.key, c]));
    assert.equal(byKey.pharmacy_verified.state, 'yes');
    assert.equal(byKey.batch.source, 'pharmacy_provided');
    assert.equal(byKey.independent.state, 'no');
    assert.ok(l.notices.some((n) => /Short shelf life/.test(n.title)));
    assert.ok(p.notices.some((n) => n.title === 'Prescription medicine'));
    assert.match(p.statement, /does not certify/);
    assert.ok(!/authentic(ated)?\b/i.test(JSON.stringify(p).replace(/does not certify that any medicine is authentic/, '')), 'no authenticity claims');
    assert.equal((await user.get(`/passport/m11?pharmacyId=${rx.id}`)).status, 200);
    assert.equal((await user.get('/passport/m11?pharmacyId=nobody')).status, 404);

    // expired batch → warning; admin-recorded independent checks are only used for the matching batch
    ctx.clock.t += 60 * DAY;
    const expired = (await user.get('/passport/m11')).data.listings[0];
    assert.ok(expired.notices.some((n) => n.level === 'warning'));

    const admin = ctx.adminClient ?? (ctx.adminClient = await makeAdmin(ctx));
    assert.equal((await user.post('/admin/checks', {})).status, 403);
    const check = await admin.post('/admin/checks', { medicineId: 'm11', pharmacyId: rx.id, batchNumber: 'AUG-778', source: 'State drug controller lab report', reference: 'SDC/2026/114', result: 'matched', checkedOn: '2026-03-02' });
    assert.equal(check.status, 200, JSON.stringify(check.data));
    const after = (await user.get('/passport/m11')).data.listings[0];
    assert.equal(after.independentChecks[0].reference, 'SDC/2026/114');
    assert.equal(after.checklist.find((c) => c.key === 'independent').state, 'yes');
  });

  test('published safety notices need a named source; empty state is truthful', async () => {
    const user = await newUser(ctx);
    const none = (await user.get('/passport/m1')).data;
    assert.ok(!none.notices.some((n) => n.origin === 'published_notice'), 'no notices are invented');
    const admin = ctx.adminClient ?? (ctx.adminClient = await makeAdmin(ctx));
    assert.equal((await admin.post('/admin/notices', { title: 'x', body: 'y' })).status, 400);
    const n = await admin.post('/admin/notices', { medicineId: 'm1', title: 'Batch recall notice', body: 'Details at the source.', severity: 'warning', sourceName: 'Regulator bulletin', sourceUrl: 'https://example.org/bulletin/1', publishedOn: '2026-02-01' });
    assert.equal(n.status, 200, JSON.stringify(n.data));
    const withNotice = (await user.get('/passport/m1')).data;
    const pub = withNotice.notices.find((x) => x.origin === 'published_notice');
    assert.equal(pub.source.name, 'Regulator bulletin');
    assert.equal((await admin.post('/admin/notices', { title: 'bad', body: 'bad', sourceName: 's', sourceUrl: 'javascript:alert(1)', publishedOn: '2026-02-01' })).status, 400);
  });
});

describe('care: live notifications', () => {
  test('server-sent events deliver pharmacy requests as they happen', async () => {
    const ctx = await boot();
    await seedCatalog(ctx);
    const rx = await newPharmacy(ctx, { name: 'Live Pharmacy', where: at(1) });
    const user = await newUser(ctx);
    assert.equal((await ctx.client().get('/events')).status, 401);

    // open the stream as the pharmacy
    const cookie = [ctx.gateCookie, `cc_care=${ctx.care.identity.issueToken(rx.id)}`].join('; ');
    const ac = new AbortController();
    const res = await fetch(`${ctx.url}/api/ai-lab/care/events`, { headers: { cookie, 'x-ai-lab': '1' }, signal: ac.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const next = async () => { const { value } = await reader.read(); buf += dec.decode(value); };
    await next(); // connected comment
    await user.post('/sos', { medicineName: 'Insulin Glargine', quantity: 1, location: HOME });
    while (!buf.includes('sos.new')) await next();
    assert.match(buf, /event: notification/);
    assert.match(buf, /Medicine SOS: Insulin Glargine/);
    ac.abort();
  });
});
