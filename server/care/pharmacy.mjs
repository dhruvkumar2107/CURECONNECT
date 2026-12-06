// Pharmacy side: profile, verification documents, inventory with stock history, and admin review.

import crypto from 'node:crypto';
import { validateUpload } from '../fileValidation.mjs';
import { stockKey } from './core.mjs';
import { HttpError, array, bad, conflict, forbidden, isoNow, location, notFound, num, oneOf, dateOnly, str, toLatLng } from './util.mjs';

export const STOCK_STATUSES = ['available', 'low', 'unavailable'];
const DOC_KINDS = ['license', 'registration', 'other'];
const MAX_DOCS = 6;

const safeName = (n) => String(n || 'document').replace(/[^\w.\- ]+/g, '_').slice(0, 80) || 'document';

export function createPharmacyService({ core, blobs, vault }) {
  const { store, now } = core;
  const publicProfile = (p) => ({
    id: p.pharmacyId,
    verificationStatus: p.verificationStatus ?? 'unverified',
    verifiedAt: p.verifiedAt ?? null,
    reviewNote: p.reviewNote ?? null,
    licenseNumber: p.licenseNumber ?? '',
    locationConfirmed: !!p.locationConfirmed,
    location: p.location ?? null,
    hours: p.hours ?? '',
    delivery: p.delivery ?? { offered: false, radiusKm: 0 },
    documents: (p.documents ?? []).map(({ id, name, kind, mime, size, uploadedAt }) => ({ id, name, kind, mime, size, uploadedAt })),
    canSubmit: canSubmit(p),
  });

  const canSubmit = (p) =>
    !!p.licenseNumber && !!p.locationConfirmed && (p.documents ?? []).some((d) => d.kind === 'license') &&
    ['unverified', 'rejected'].includes(p.verificationStatus ?? 'unverified');

  async function requirePharmacy(user) {
    if (user.role !== 'partner') throw forbidden('Only pharmacy accounts can do this.');
    const [doc, profile] = await Promise.all([store.get('pharmacies', user.id), store.get('ailab_pharmacy_profiles', user.id)]);
    if (!doc) throw notFound('No pharmacy is linked to this account.');
    return { doc, profile: profile ?? { pharmacyId: user.id, ownerUid: user.id, verificationStatus: 'unverified', documents: [] } };
  }

  const reviewReset = async (user, profile, why) => {
    if (profile.verificationStatus === 'verified' || profile.verificationStatus === 'pending') {
      await core.audit.log(user, 'pharmacy.verification_reset', { type: 'pharmacy', id: user.id }, { pharmacyId: user.id }, { why });
      return { verificationStatus: 'unverified', verifiedAt: null, reviewNote: `Details changed (${why}); please submit again for review.` };
    }
    return {};
  };

  const svc = {
    async getProfile(user) {
      const { doc, profile } = await requirePharmacy(user);
      const view = core.directory.view(doc, profile);
      return { ...publicProfile(profile), name: view.name, address: view.address, phone: view.phone, mapLocation: view.location, locationNote: view.locationNote };
    },

    async updateProfile(user, body) {
      const { doc, profile } = await requirePharmacy(user);
      const patch = {};
      const reasons = [];
      if (body.name !== undefined) patch.name = str(body.name, 'pharmacy name', { max: 120 });
      if (body.address !== undefined) patch.address = str(body.address, 'address', { max: 240 });
      if (body.phone !== undefined) patch.phone = str(body.phone, 'phone number', { min: 6, max: 24 });
      if (body.hours !== undefined) patch.hours = str(body.hours, 'opening hours', { max: 120, optional: true }) ?? '';
      if (body.delivery !== undefined) {
        patch.delivery = {
          offered: !!body.delivery?.offered,
          radiusKm: body.delivery?.offered ? num(body.delivery?.radiusKm ?? 3, 'delivery radius', { min: 0.5, max: 50 }) : 0,
        };
      }
      if (body.licenseNumber !== undefined) {
        const lic = str(body.licenseNumber, 'licence number', { min: 4, max: 60 });
        if (lic !== profile.licenseNumber) {
          patch.licenseNumber = lic;
          if (profile.licenseNumber) reasons.push('licence number');
        }
      }
      if (body.location !== undefined) {
        const loc = location(body.location);
        const prev = toLatLng(profile.location);
        patch.location = loc;
        patch.locationConfirmed = true;
        if (prev && (Math.abs(prev.lat - loc.lat) > 1e-4 || Math.abs(prev.lng - loc.lng) > 1e-4)) reasons.push('map location');
      }
      if (reasons.length) Object.assign(patch, await reviewReset(user, profile, reasons.join(' and ')));
      await store.merge('ailab_pharmacy_profiles', user.id, { ...patch, pharmacyId: user.id, ownerUid: user.id, updatedAt: isoNow(now) });
      await core.audit.log(user, 'pharmacy.profile_update', { type: 'pharmacy', id: user.id }, { pharmacyId: user.id }, { fields: Object.keys(patch) });
      core.invalidate('pharmacies');
      return svc.getProfile(user);
    },

    // ── Verification documents (encrypted at rest) ───────────────────────────
    async addDocument(user, { buffer, contentType, fileName, kind }) {
      const { profile } = await requirePharmacy(user);
      if (!blobs) throw new HttpError(503, 'not_configured', 'Document storage is not configured on this server.');
      const check = validateUpload(buffer, contentType, core.config.care.maxDocBytes);
      if (!check.ok) throw new HttpError(check.code === 'file_too_large' ? 413 : 415, check.code, check.message);
      const k = oneOf(kind, 'document type', DOC_KINDS, { fallback: 'license' });
      const docs = profile.documents ?? [];
      if (docs.length >= MAX_DOCS) throw conflict(`You can keep at most ${MAX_DOCS} documents. Delete one first.`);
      const id = crypto.randomUUID();
      const key = `pharmdoc/${user.id}/${id}`;
      await blobs.put(key, vault.encrypt(buffer, key));
      const meta = { id, name: safeName(fileName), kind: k, mime: check.mimeType, size: buffer.length, uploadedAt: isoNow(now), blobKey: key };
      const patch = { documents: [...docs, meta], ...(await reviewReset(user, profile, 'verification documents')) };
      await store.merge('ailab_pharmacy_profiles', user.id, { ...patch, pharmacyId: user.id, ownerUid: user.id });
      await core.audit.log(user, 'pharmacy.document_add', { type: 'document', id }, { pharmacyId: user.id }, { kind: k });
      return svc.getProfile(user);
    },

    async removeDocument(user, docId) {
      const { profile } = await requirePharmacy(user);
      const meta = (profile.documents ?? []).find((d) => d.id === docId);
      if (!meta) throw notFound('Document not found.');
      await blobs?.remove(meta.blobKey);
      await store.merge('ailab_pharmacy_profiles', user.id, {
        documents: profile.documents.filter((d) => d.id !== docId), ...(await reviewReset(user, profile, 'verification documents')),
      });
      await core.audit.log(user, 'pharmacy.document_remove', { type: 'document', id: docId }, { pharmacyId: user.id });
      return svc.getProfile(user);
    },

    /** Owner or an admin may read a verification document; each read is audited. */
    async readDocument(user, pharmacyId, docId) {
      if (user.role !== 'admin' && !(user.role === 'partner' && user.id === pharmacyId)) throw forbidden();
      const profile = await store.get('ailab_pharmacy_profiles', pharmacyId);
      const meta = profile?.documents?.find((d) => d.id === docId);
      if (!meta || !blobs) throw notFound('Document not found.');
      const blob = await blobs.get(meta.blobKey);
      if (!blob) throw notFound('Document not found.');
      await core.audit.log(user, 'pharmacy.document_read', { type: 'document', id: docId }, { pharmacyId });
      return { buffer: vault.decrypt(blob, meta.blobKey), mime: meta.mime, name: meta.name };
    },

    async submitForReview(user) {
      const { profile } = await requirePharmacy(user);
      if (!canSubmit(profile)) {
        const missing = [];
        if (!profile.licenseNumber) missing.push('your licence number');
        if (!profile.locationConfirmed) missing.push('your map location');
        if (!(profile.documents ?? []).some((d) => d.kind === 'license')) missing.push('a licence document');
        throw conflict(missing.length ? `Before submitting, add ${missing.join(', ')}.` : 'Your profile is already submitted or verified.');
      }
      await store.merge('ailab_pharmacy_profiles', user.id, { verificationStatus: 'pending', submittedAt: isoNow(now), reviewNote: null });
      await core.audit.log(user, 'pharmacy.submit_for_review', { type: 'pharmacy', id: user.id }, { pharmacyId: user.id });
      core.invalidate('pharmacies');
      return svc.getProfile(user);
    },

    // ── Admin review ─────────────────────────────────────────────────────────
    async adminQueue(user) {
      if (user.role !== 'admin') throw forbidden();
      const profiles = await store.list('ailab_pharmacy_profiles');
      const dir = await core.directory.all();
      return profiles
        .filter((p) => p.verificationStatus !== 'unverified')
        .map((p) => ({ ...publicProfile(p), name: dir.find((d) => d.id === p.pharmacyId)?.name ?? p.pharmacyId, address: dir.find((d) => d.id === p.pharmacyId)?.address ?? '', submittedAt: p.submittedAt ?? null }))
        .sort((a, b) => (a.verificationStatus === 'pending' ? -1 : 1) - (b.verificationStatus === 'pending' ? -1 : 1) || String(b.submittedAt).localeCompare(String(a.submittedAt)));
    },

    async adminDecide(user, pharmacyId, body) {
      if (user.role !== 'admin') throw forbidden();
      const decision = oneOf(body?.decision, 'decision', ['verify', 'reject', 'suspend']);
      const note = str(body?.note, 'note', { max: 400, optional: true });
      const profile = await store.get('ailab_pharmacy_profiles', pharmacyId);
      if (!profile) throw notFound('Pharmacy profile not found.');
      if (decision === 'verify') {
        if (!canVerify(profile)) throw conflict('Licence number, licence document and a confirmed map location are required before verification.');
        await store.merge('ailab_pharmacy_profiles', pharmacyId, { verificationStatus: 'verified', verifiedAt: isoNow(now), verifiedBy: user.id, reviewNote: note ?? null });
      } else if (decision === 'reject') {
        if (!note) throw bad('Please give the pharmacy a reason so they can fix it.');
        await store.merge('ailab_pharmacy_profiles', pharmacyId, { verificationStatus: 'rejected', reviewNote: note, verifiedAt: null });
      } else {
        await store.merge('ailab_pharmacy_profiles', pharmacyId, { verificationStatus: 'suspended', reviewNote: note ?? 'Suspended by CureConnect.', verifiedAt: null });
      }
      await core.audit.log(user, `pharmacy.${decision}`, { type: 'pharmacy', id: pharmacyId }, { pharmacyId }, { note: note ?? null });
      core.invalidate('pharmacies');
      await core.notifications.send(pharmacyId, {
        type: 'verification',
        title: decision === 'verify' ? 'Your pharmacy is verified' : decision === 'reject' ? 'Verification needs changes' : 'Your pharmacy was suspended',
        body: decision === 'verify' ? 'You can now respond to Medicine SOS requests and your stock can show as confirmed.' : note ?? '',
        link: '/pharmacy/profile',
      });
      return { ok: true };
    },

    // ── Inventory ────────────────────────────────────────────────────────────
    async inventory(user) {
      const { doc } = await requirePharmacy(user);
      const [records, meds] = await Promise.all([core.stock.forPharmacy(user.id), core.catalog.all()]);
      const medById = new Map(meds.map((m) => [m.id, m]));
      const items = records.map((r) => ({
        ...r,
        medicineName: medById.get(r.medicineId)?.name ?? r.medicineId,
        genericName: medById.get(r.medicineId)?.genericName ?? '',
        classification: core.stock.classify(r, { isVerified: true }, null),
      }));
      const have = new Set(records.map((r) => r.medicineId));
      const legacy = (doc.inventory ?? [])
        .filter((i) => !have.has(i.medicineId) && medById.has(i.medicineId))
        .map((i) => ({ medicineId: i.medicineId, medicineName: medById.get(i.medicineId).name, quantity: i.quantity, price: i.price ?? null, expiryDate: i.expiryDate?.slice(0, 10) ?? null }));
      items.sort((a, b) => a.medicineName.localeCompare(b.medicineName));
      return { items, legacyUnverified: legacy };
    },

    async upsertStock(user, medicineId, body, { audit = true } = {}) {
      await requirePharmacy(user);
      const med = await core.catalog.get(medicineId);
      if (!med) throw notFound('That medicine is not in the catalogue.');
      const status = oneOf(body?.status, 'stock status', STOCK_STATUSES);
      const quantity = num(body?.quantity, 'quantity', { min: 0, max: 100000, int: true, optional: true });
      if (quantity === 0 && status !== 'unavailable') throw bad('A quantity of 0 means the medicine is unavailable.');
      if (quantity > 0 && status === 'unavailable') throw bad('Remove the quantity, or mark the medicine as available.');
      const price = num(body?.price, 'price', { min: 0, max: 1000000, optional: true });
      const expiryDate = dateOnly(body?.expiryDate, 'expiry date', { optional: true });
      if (expiryDate && status !== 'unavailable' && Date.parse(`${expiryDate}T23:59:59Z`) < now()) {
        throw bad('That expiry date has passed. Expired stock must not be listed as available.');
      }
      const at = isoNow(now);
      const record = {
        pharmacyId: user.id, medicineId, status, quantity: status === 'unavailable' ? 0 : quantity ?? null,
        price: price ?? null, batchNumber: str(body?.batchNumber, 'batch number', { max: 60, optional: true }) ?? null,
        expiryDate: expiryDate ?? null, manufacturer: str(body?.manufacturer, 'manufacturer', { max: 120, optional: true }) ?? null,
        lastVerifiedAt: at, updatedAt: at, updatedBy: user.id,
      };
      await store.batch([
        { op: 'set', col: 'ailab_stock', id: stockKey(user.id, medicineId), data: record },
        { op: 'set', col: 'ailab_stock_events', id: crypto.randomUUID(), data: { pharmacyId: user.id, medicineId, at, kind: 'update', status, quantity: record.quantity, price: record.price } },
      ]);
      if (audit) await core.audit.log(user, 'stock.update', { type: 'medicine', id: medicineId }, { pharmacyId: user.id }, { status, quantity: record.quantity });
      return record;
    },

    async bulkUpsert(user, body) {
      const items = array(body?.items, 'items', { min: 1, max: 100 });
      const results = [];
      for (const it of items) results.push(await svc.upsertStock(user, str(it?.medicineId, 'medicine', { max: 80 }), it, { audit: false }));
      await core.audit.log(user, 'stock.bulk_update', { type: 'pharmacy', id: user.id }, { pharmacyId: user.id }, { count: results.length });
      return { updated: results.length };
    },

    /** "I checked my shelves": refreshes the verification timestamp without changing quantities. */
    async confirmStock(user, body) {
      await requirePharmacy(user);
      const records = await core.stock.forPharmacy(user.id);
      const only = Array.isArray(body?.medicineIds) ? new Set(body.medicineIds) : null;
      const target = records.filter((r) => !only || only.has(r.medicineId));
      const at = isoNow(now);
      const ops = [];
      for (const r of target) {
        ops.push({ op: 'merge', col: 'ailab_stock', id: stockKey(user.id, r.medicineId), data: { lastVerifiedAt: at, updatedBy: user.id } });
        ops.push({ op: 'set', col: 'ailab_stock_events', id: crypto.randomUUID(), data: { pharmacyId: user.id, medicineId: r.medicineId, at, kind: 'verify', status: r.status, quantity: r.quantity ?? null, price: r.price ?? null } });
      }
      await store.batch(ops);
      await core.audit.log(user, 'stock.confirm', { type: 'pharmacy', id: user.id }, { pharmacyId: user.id }, { count: target.length });
      return { confirmed: target.length, at };
    },

    async removeStock(user, medicineId) {
      await requirePharmacy(user);
      await store.remove('ailab_stock', stockKey(user.id, medicineId));
      await store.add('ailab_stock_events', { pharmacyId: user.id, medicineId, at: isoNow(now), kind: 'remove', status: 'unavailable', quantity: 0, price: null });
      await core.audit.log(user, 'stock.remove', { type: 'medicine', id: medicineId }, { pharmacyId: user.id });
      return { ok: true };
    },
  };

  const canVerify = (p) => !!p.licenseNumber && !!p.locationConfirmed && (p.documents ?? []).some((d) => d.kind === 'license');
  return svc;
}
