// HTTP surface of the Care workspace. Mounted under /api/ai-lab/care AFTER the access-gate/CSRF guard in app.mjs.

import express from 'express';
import { createLimiter } from '../rateLimit.mjs';
import { CARE_COOKIE } from './identity.mjs';
import { HttpError, bad, forbidden, haversineKm, location } from './util.mjs';

const fail = (res, status, code, message, extra = {}) => res.status(status).json({ ok: false, error: { code, message, ...extra } });

const readCookie = (req, name) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
};

const numQ = (v) => (v === undefined || v === '' ? undefined : Number(v));

export function createCareRouter({ care, config, now = () => Date.now(), fetchImpl = fetch }) {
  const router = express.Router();
  const json = express.json({ limit: '128kb' });
  const limits = {
    authIp: createLimiter({ limit: 12, windowMs: 15 * 60 * 1000, now }),
    registerIp: createLimiter({ limit: 10, windowMs: 60 * 60 * 1000, now }),
    writes: createLimiter({ limit: 180, windowMs: 60 * 1000, now }),
    geocode: createLimiter({ limit: 30, windowMs: 60 * 1000, now }),
  };

  const h = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof HttpError) return fail(res, err.status, err.code, err.message, err.extra);
      if (err?.type === 'entity.too.large') return fail(res, 413, 'file_too_large', 'That file is too large.');
      console.error(`[care] ${req.method} ${req.path} failed: ${err?.name}`);
      next(err);
    }
  };
  const ok = (res, data = {}) => res.json({ ok: true, ...data });

  if (!care.configured) {
    router.use((_req, res) => fail(res, 503, 'not_configured', care.reason));
    return router;
  }

  // ── Identify the signed-in Care user (optional on read-only routes) ──────────
  router.use(async (req, res, next) => {
    try {
      const session = care.identity.verifyToken(readCookie(req, CARE_COOKIE));
      req.user = session ? await care.identity.loadUser(session.uid) : null;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const hit = limits.writes.hit(req.user?.id ?? `ip:${req.ip}`);
        if (!hit.ok) return fail(res, 429, 'rate_limited', 'You are doing that too quickly. Please wait a moment.');
      }
      next();
    } catch (e) {
      next(e);
    }
  });
  mount(router);
  return router;

  function mount(r) {
    const needUser = (req) => {
      if (!req.user) throw new HttpError(401, 'login_required', 'Please sign in to use this feature.');
      return req.user;
    };
    const needRole = (req, role) => {
      const u = needUser(req);
      if (u.role !== role) throw forbidden(role === 'partner' ? 'This area is for pharmacy accounts.' : role === 'admin' ? 'Administrators only.' : 'This area is for customer accounts.');
      return u;
    };
    const fileHeader = (req, name) => {
      const v = req.get(name);
      if (!v) return undefined;
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    };
    const rawBody = (req) => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
    const raw = express.raw({ type: () => true, limit: config.care.maxDocBytes });
    const sendFile = (res, { buffer, mime, name }) => {
      res.set({
        'Content-Type': mime, 'Content-Length': String(buffer.length), 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      });
      res.send(buffer);
    };
    const from = (req) => {
      const lat = numQ(req.query.lat);
      const lng = numQ(req.query.lng);
      if (lat === undefined && lng === undefined) return null;
      return location({ lat, lng });
    };

    // ── Session ────────────────────────────────────────────────────────────
    r.get('/me', h(async (req, res) => ok(res, {
      user: req.user,
      features: { accounts: care.identity.providerKind !== 'unconfigured', provider: care.identity.providerKind, documents: care.documentsEnabled, freshStockHours: config.care.freshStockHours, sosMaxOpen: config.care.sosMaxOpenPerUser },
      map: { tileUrl: config.care.tileUrl },
    })));

    const startSession = (res, user) => {
      res.setHeader('Set-Cookie', care.identity.cookie(care.identity.issueToken(user.id)));
      ok(res, { user });
    };
    const authGuard = (req, res) => {
      const hit = limits.authIp.hit(`ip:${req.ip}`);
      if (!hit.ok) {
        res.set('Retry-After', String(hit.retryAfterS));
        throw new HttpError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.');
      }
    };
    r.post('/auth/login', json, h(async (req, res) => { authGuard(req, res); const u = await care.identity.login(req.body); limits.authIp.reset(`ip:${req.ip}`); startSession(res, u); }));
    r.post('/auth/register', json, h(async (req, res) => {
      if (!limits.registerIp.hit(`ip:${req.ip}`).ok) throw new HttpError(429, 'rate_limited', 'Too many sign-ups from this network. Please try again later.');
      startSession(res, await care.identity.register(req.body));
    }));
    r.post('/auth/register-partner', json, h(async (req, res) => {
      if (!limits.registerIp.hit(`ip:${req.ip}`).ok) throw new HttpError(429, 'rate_limited', 'Too many sign-ups from this network. Please try again later.');
      startSession(res, await care.identity.registerPartner(req.body));
    }));
    r.post('/auth/logout', h(async (_req, res) => { res.setHeader('Set-Cookie', care.identity.clearCookie()); ok(res); }));

    // ── Find medicines, radar, passport, shortage (read-only; account optional) ─
    r.get('/medicines', h(async (req, res) => {
      if (typeof req.query.ids === 'string') {
        const found = await Promise.all(req.query.ids.split(',').slice(0, 20).map((id) => care.core.catalog.get(id)));
        const medicines = found.filter(Boolean).map(({ id, name, genericName, category, description, price, requiresPrescription, isCritical }) => ({ id, name, genericName, category, description, catalogPrice: price ?? null, requiresPrescription: !!requiresPrescription, isCritical: !!isCritical }));
        return ok(res, { medicines });
      }
      ok(res, { medicines: await care.radar.findMedicines(String(req.query.q ?? ''), { limit: Math.min(Number(req.query.limit) || 20, 60) }) });
    }));

    r.get('/radar', h(async (req, res) => {
      const colors = typeof req.query.colors === 'string' ? req.query.colors.split(',') : undefined;
      const data = await care.radar.search({
        medicineId: String(req.query.medicineId ?? ''), from: from(req), radiusKm: Math.min(Math.max(numQ(req.query.radiusKm) ?? 10, 1), 100), colors, includeNoInfo: req.query.includeNoInfo === '1',
      });
      ok(res, data);
    }));

    r.get('/passport/:medicineId', h(async (req, res) => ok(res, await care.passport.get(req.params.medicineId, req.query.pharmacyId ? String(req.query.pharmacyId) : undefined))));

    r.get('/shortage', h(async (req, res) => ok(res, await care.shortage.overview({ days: Number(req.query.days) || 90 }))));
    r.get('/shortage/:medicineId', h(async (req, res) => ok(res, await care.shortage.medicine(req.params.medicineId, { days: Number(req.query.days) || 90 }))));

    // Place search (OpenStreetMap Nominatim). Rate limited and spaced to respect its usage policy.
    let lastGeocode = 0;
    const geoCache = new Map();
    r.get('/geocode', h(async (req, res) => {
      const q = String(req.query.q ?? '').trim().slice(0, 120);
      if (q.length < 3) throw bad('Type at least 3 characters.');
      if (!limits.geocode.hit(req.user?.id ?? `ip:${req.ip}`).ok) throw new HttpError(429, 'rate_limited', 'Too many searches. Please wait a moment.');
      const hit = geoCache.get(q.toLowerCase());
      if (hit && hit.exp > now()) return ok(res, { places: hit.places });
      const wait = lastGeocode + 1100 - Date.now();
      lastGeocode = Date.now() + Math.max(0, wait);
      if (wait > 0) await new Promise((rs) => setTimeout(rs, wait));
      let data;
      try {
        const url = `${config.care.geocoderUrl}?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`;
        const resp = await fetchImpl(url, { headers: { 'user-agent': config.care.geocoderUserAgent, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        if (!resp.ok) throw new Error(String(resp.status));
        data = await resp.json();
      } catch {
        throw new HttpError(502, 'geocoder_unavailable', 'Place search is unavailable right now. You can still tap the map to choose a location.');
      }
      const places = (Array.isArray(data) ? data : []).slice(0, 5).map((p) => ({ label: String(p.display_name ?? '').slice(0, 160), lat: Number(p.lat), lng: Number(p.lon) })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
      geoCache.set(q.toLowerCase(), { places, exp: now() + 10 * 60 * 1000 });
      ok(res, { places });
    }));

    // ── Medicine SOS (customer) ────────────────────────────────────────────
    r.post('/sos', json, h(async (req, res) => ok(res, { sos: await care.sos.create(needUser(req), req.body) })));
    r.get('/sos', h(async (req, res) => ok(res, { requests: await care.sos.list(needRole(req, 'user')) })));
    r.get('/sos/:id', h(async (req, res) => ok(res, { sos: await care.sos.get(needRole(req, 'user'), req.params.id) })));
    r.post('/sos/:id/cancel', h(async (req, res) => ok(res, { sos: await care.sos.cancel(needRole(req, 'user'), req.params.id) })));
    r.post('/sos/:id/fulfil', json, h(async (req, res) => ok(res, { sos: await care.sos.fulfil(needRole(req, 'user'), req.params.id, req.body) })));
    r.post('/sos/:id/widen', json, h(async (req, res) => ok(res, { sos: await care.sos.widen(needRole(req, 'user'), req.params.id, req.body) })));

    // ── Pharmacy ───────────────────────────────────────────────────────────
    r.get('/pharmacy/sos', h(async (req, res) => ok(res, { requests: await care.sos.inbox(needRole(req, 'partner')) })));
    r.post('/pharmacy/sos/:id/respond', json, h(async (req, res) => ok(res, { response: await care.sos.respond(needRole(req, 'partner'), req.params.id, req.body) })));
    r.get('/pharmacy/profile', h(async (req, res) => ok(res, { profile: await care.pharmacy.getProfile(needRole(req, 'partner')) })));
    r.put('/pharmacy/profile', json, h(async (req, res) => ok(res, { profile: await care.pharmacy.updateProfile(needRole(req, 'partner'), req.body) })));
    r.post('/pharmacy/documents', raw, h(async (req, res) => ok(res, {
      profile: await care.pharmacy.addDocument(needRole(req, 'partner'), { buffer: rawBody(req), contentType: req.get('content-type'), fileName: fileHeader(req, 'x-file-name'), kind: req.get('x-doc-kind') }),
    })));
    r.delete('/pharmacy/documents/:docId', h(async (req, res) => ok(res, { profile: await care.pharmacy.removeDocument(needRole(req, 'partner'), req.params.docId) })));
    r.get('/pharmacy/documents/:docId', h(async (req, res) => { const u = needRole(req, 'partner'); sendFile(res, await care.pharmacy.readDocument(u, u.id, req.params.docId)); }));
    r.post('/pharmacy/submit', h(async (req, res) => ok(res, { profile: await care.pharmacy.submitForReview(needRole(req, 'partner')) })));
    r.get('/pharmacy/inventory', h(async (req, res) => ok(res, await care.pharmacy.inventory(needRole(req, 'partner')))));
    r.post('/pharmacy/inventory/bulk', json, h(async (req, res) => ok(res, await care.pharmacy.bulkUpsert(needRole(req, 'partner'), req.body))));
    r.post('/pharmacy/inventory/confirm', json, h(async (req, res) => ok(res, await care.pharmacy.confirmStock(needRole(req, 'partner'), req.body))));
    r.put('/pharmacy/inventory/:medicineId', json, h(async (req, res) => ok(res, { stock: await care.pharmacy.upsertStock(needRole(req, 'partner'), req.params.medicineId, req.body) })));
    r.delete('/pharmacy/inventory/:medicineId', h(async (req, res) => ok(res, await care.pharmacy.removeStock(needRole(req, 'partner'), req.params.medicineId))));
    r.get('/pharmacy/analytics', h(async (req, res) => ok(res, { analytics: await care.shortage.forPharmacy(needRole(req, 'partner')) })));

    // ── Admin ──────────────────────────────────────────────────────────────
    r.get('/admin/pharmacies', h(async (req, res) => ok(res, { pharmacies: await care.pharmacy.adminQueue(needRole(req, 'admin')) })));
    r.post('/admin/pharmacies/:id/decision', json, h(async (req, res) => ok(res, await care.pharmacy.adminDecide(needRole(req, 'admin'), req.params.id, req.body))));
    r.get('/admin/pharmacies/:id/documents/:docId', h(async (req, res) => sendFile(res, await care.pharmacy.readDocument(needRole(req, 'admin'), req.params.id, req.params.docId))));
    r.get('/admin/notices', h(async (req, res) => ok(res, { notices: await care.passport.listNotices(needRole(req, 'admin')) })));
    r.post('/admin/notices', json, h(async (req, res) => ok(res, { notice: await care.passport.addNotice(needRole(req, 'admin'), req.body) })));
    r.delete('/admin/notices/:id', h(async (req, res) => ok(res, await care.passport.removeNotice(needRole(req, 'admin'), req.params.id))));
    r.post('/admin/checks', json, h(async (req, res) => ok(res, { check: await care.passport.addIndependentCheck(needRole(req, 'admin'), req.body) })));

    // ── Missions ───────────────────────────────────────────────────────────
    r.post('/missions/preview', json, h(async (req, res) => ok(res, { plan: await care.mission.preview(needRole(req, 'user'), req.body) })));
    r.post('/missions', json, h(async (req, res) => ok(res, { mission: await care.mission.create(needRole(req, 'user'), req.body) })));
    r.get('/missions', h(async (req, res) => ok(res, { missions: await care.mission.list(needRole(req, 'user')) })));
    r.get('/missions/:id', h(async (req, res) => ok(res, await care.mission.get(needRole(req, 'user'), req.params.id))));
    r.put('/missions/:id', json, h(async (req, res) => ok(res, { mission: await care.mission.update(needRole(req, 'user'), req.params.id, req.body) })));
    r.post('/missions/:id/status', json, h(async (req, res) => ok(res, { mission: await care.mission.setStatus(needRole(req, 'user'), req.params.id, req.body?.status) })));
    r.delete('/missions/:id', h(async (req, res) => ok(res, await care.mission.remove(needRole(req, 'user'), req.params.id))));

    // ── Family ─────────────────────────────────────────────────────────────
    const fam = care.family;
    r.get('/family/members', h(async (req, res) => ok(res, { members: await fam.listMembers(needRole(req, 'user')) })));
    r.post('/family/members', json, h(async (req, res) => ok(res, { member: await fam.addMember(needRole(req, 'user'), req.body) })));
    r.get('/family/members/:id', h(async (req, res) => ok(res, await fam.memberDetail(needRole(req, 'user'), req.params.id))));
    r.put('/family/members/:id', json, h(async (req, res) => ok(res, { member: await fam.updateMember(needRole(req, 'user'), req.params.id, req.body) })));
    r.delete('/family/members/:id', h(async (req, res) => ok(res, await fam.removeMember(needRole(req, 'user'), req.params.id))));
    r.post('/family/members/:id/medicines', json, h(async (req, res) => ok(res, { medicine: await fam.addMedicine(needRole(req, 'user'), req.params.id, req.body) })));
    r.put('/family/members/:id/medicines/:medId', json, h(async (req, res) => ok(res, { medicine: await fam.updateMedicine(needRole(req, 'user'), req.params.id, req.params.medId, req.body) })));
    r.delete('/family/members/:id/medicines/:medId', h(async (req, res) => ok(res, await fam.deleteMedicine(needRole(req, 'user'), req.params.id, req.params.medId))));
    r.post('/family/members/:id/medicines/:medId/refill', json, h(async (req, res) => ok(res, { medicine: await fam.refill(needRole(req, 'user'), req.params.id, req.params.medId, req.body) })));
    r.get('/family/members/:id/medicines/:medId/history', h(async (req, res) => ok(res, { history: await fam.medicineHistory(needRole(req, 'user'), req.params.id, req.params.medId) })));
    r.post('/family/members/:id/prescriptions', raw, h(async (req, res) => ok(res, {
      prescription: await fam.addPrescription(needRole(req, 'user'), req.params.id, {
        buffer: rawBody(req), contentType: req.get('content-type'), fileName: fileHeader(req, 'x-file-name'),
        fields: { title: fileHeader(req, 'x-rx-title'), doctorName: fileHeader(req, 'x-rx-doctor'), issuedOn: fileHeader(req, 'x-rx-issued'), validUntil: fileHeader(req, 'x-rx-valid-until') },
      }),
    })));
    r.get('/family/prescriptions', h(async (req, res) => ok(res, { prescriptions: await fam.listPrescriptions(needRole(req, 'user')) })));
    r.get('/family/prescriptions/:id/file', h(async (req, res) => sendFile(res, await fam.readPrescription(needRole(req, 'user'), req.params.id))));
    r.delete('/family/prescriptions/:id', h(async (req, res) => ok(res, await fam.deletePrescription(needRole(req, 'user'), req.params.id))));
    r.get('/family/refills', h(async (req, res) => ok(res, { refills: await fam.refills(needRole(req, 'user')) })));
    r.get('/family/overview', h(async (req, res) => ok(res, { people: await fam.overview(needRole(req, 'user'), care.radar, from(req), Math.min(Math.max(numQ(req.query.radiusKm) ?? 10, 1), 100)) })));
    r.get('/family/sharing', h(async (req, res) => ok(res, await fam.listGrants(needRole(req, 'user')))));
    r.post('/family/invites', json, h(async (req, res) => ok(res, await fam.createInvite(needRole(req, 'user'), req.body))));
    r.post('/family/invites/redeem', json, h(async (req, res) => ok(res, await fam.redeemInvite(needRole(req, 'user'), req.body))));
    r.delete('/family/sharing/:id', h(async (req, res) => ok(res, await fam.revokeGrant(needRole(req, 'user'), req.params.id))));

    // ── Notifications, live events, audit ──────────────────────────────────
    r.get('/notifications', h(async (req, res) => ok(res, await care.core.notifications.list(needUser(req).id))));
    r.post('/notifications/read', json, h(async (req, res) => ok(res, { marked: await care.core.notifications.markRead(needUser(req).id, Array.isArray(req.body?.ids) ? req.body.ids : null) })));
    r.get('/events', (req, res) => {
      if (!req.user) return fail(res, 401, 'login_required', 'Please sign in to use this feature.');
      res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      res.write('retry: 5000\n: connected\n\n');
      const unsub = care.core.hub.subscribe(req.user.id, res);
      const beat = setInterval(() => res.write(': ping\n\n'), 25000);
      res.on('close', () => { clearInterval(beat); unsub(); });
    });
    r.get('/audit', h(async (req, res) => ok(res, { entries: await care.core.audit.listFor(needUser(req)) })));

    r.use((_req, res) => fail(res, 404, 'not_found', 'Unknown endpoint.'));
  }
}
