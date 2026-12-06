// Medicine Trust Passport: shows exactly what is known about a medicine listing and WHO said it.
//
// Three kinds of information are kept apart and labelled in every response:
//   catalogue          – CureConnect's product catalogue entry
//   pharmacy_provided  – batch, expiry, manufacturer, price, stock time: entered by the pharmacy, NOT independently verified
//   independent        – checks recorded by a CureConnect administrator with a named source and reference
// Nothing here claims a product is authentic or certified.

import { DAY, bad, forbidden, isoNow, notFound, oneOf, str, dateOnly } from './util.mjs';

const STANDING_GUIDANCE = [
  'Buy medicines only from a licensed pharmacy and ask for a bill that shows the batch number.',
  'Check that the packaging is sealed, the printed batch number and expiry date match the pack you receive, and the medicine looks as expected.',
  'Do not use a medicine past its expiry date, or one whose packaging looks tampered with.',
  'If something seems wrong, ask the pharmacist, and report suspected spurious or substandard medicines to your state drug control authority.',
];

export function createPassportService({ core }) {
  const { store, now } = core;

  function expiryNotice(expiryDate) {
    if (!expiryDate) return null;
    const ms = Date.parse(`${expiryDate}T23:59:59Z`) - now();
    if (ms < 0) return { level: 'warning', title: 'Past its listed expiry date', body: `The pharmacy-provided expiry date (${expiryDate}) has passed. Do not buy or use this batch.` };
    if (ms < 90 * DAY) return { level: 'caution', title: 'Short shelf life remaining', body: `The pharmacy-provided expiry date is ${expiryDate} (${Math.ceil(ms / DAY)} days away). Check it will outlast your course.` };
    return null;
  }

  async function listing(medicine, row) {
    const independent = await store.list('ailab_independent_checks', { eq: { medicineId: medicine.id, pharmacyId: row.pharmacy.id } });
    const matching = independent.filter((c) => !c.batchNumber || (row.batchNumber && c.batchNumber.toLowerCase() === row.batchNumber.toLowerCase()));
    const checklist = [
      { key: 'pharmacy_verified', label: 'Pharmacy licence document reviewed by CureConnect', state: row.pharmacy.isVerified ? 'yes' : 'no', source: row.pharmacy.isVerified ? 'independent' : null, detail: row.pharmacy.isVerified ? `Reviewed ${row.pharmacy.verification.verifiedAt?.slice(0, 10) ?? ''}. This confirms the pharmacy’s licence paperwork, not any individual product.` : 'This pharmacy has not completed verification.' },
      { key: 'stock_fresh', label: 'Stock verified recently', state: row.color === 'green' || row.color === 'red' ? 'yes' : 'no', source: 'pharmacy_provided', detail: row.lastVerifiedAt ? `Last verified by the pharmacy ${row.lastVerifiedAt}.` : 'The pharmacy has not verified this stock.' },
      { key: 'batch', label: 'Batch number supplied', state: row.batchNumber ? 'yes' : 'no', source: 'pharmacy_provided', detail: row.batchNumber ? 'Entered by the pharmacy; compare with the pack you receive.' : 'Not supplied.' },
      { key: 'expiry', label: 'Expiry date supplied', state: row.expiryDate ? 'yes' : 'no', source: 'pharmacy_provided', detail: row.expiryDate ? 'Entered by the pharmacy; check the pack itself.' : 'Not supplied.' },
      { key: 'manufacturer', label: 'Manufacturer supplied', state: row.manufacturer ? 'yes' : 'no', source: 'pharmacy_provided', detail: row.manufacturer ? 'Entered by the pharmacy.' : 'Not supplied.' },
      { key: 'independent', label: 'Independent check of this batch recorded', state: matching.length ? 'yes' : 'no', source: matching.length ? 'independent' : null, detail: matching.length ? 'See the independent checks below.' : 'No independent check has been recorded for this listing.' },
    ];
    const notice = expiryNotice(row.expiryDate);
    return {
      pharmacy: { id: row.pharmacy.id, name: row.pharmacy.name, address: row.pharmacy.address, phone: row.pharmacy.phone, verified: row.pharmacy.isVerified, verifiedAt: row.pharmacy.verification.verifiedAt },
      stock: { color: row.color, label: row.label, reason: row.reason, status: row.status, quantity: row.quantity, lastVerifiedAt: row.lastVerifiedAt, source: row.source },
      pharmacyProvided: { manufacturer: row.manufacturer, batchNumber: row.batchNumber, expiryDate: row.expiryDate, price: row.price },
      independentChecks: matching.map(({ source, reference, result, note, checkedOn, batchNumber }) => ({ source, reference, result, note, checkedOn, batchNumber })),
      checklist,
      notices: notice ? [notice] : [],
    };
  }

  return {
    async get(medicineId, pharmacyId) {
      const medicine = await core.catalog.get(medicineId);
      if (!medicine) throw notFound('That medicine is not in the catalogue.');
      const rows = (await core.stock.availability(medicineId)).filter((r) => !pharmacyId || r.pharmacy.id === pharmacyId);
      if (pharmacyId && !rows.length) throw notFound('That pharmacy has not listed this medicine.');
      const listings = await Promise.all(rows.map((r) => listing(medicine, r)));
      const order = { green: 0, yellow: 1, red: 2 };
      listings.sort((a, b) => (order[a.stock.color] ?? 3) - (order[b.stock.color] ?? 3));

      const published = (await store.list('ailab_safety_notices')).filter((n) => !n.medicineId || n.medicineId === medicineId);
      const notices = [
        ...published.sort((a, b) => (a.publishedOn < b.publishedOn ? 1 : -1)).map((n) => ({ level: n.severity, title: n.title, body: n.body, source: { name: n.sourceName, url: n.sourceUrl ?? null, publishedOn: n.publishedOn }, origin: 'published_notice' })),
        ...(medicine.requiresPrescription ? [{ level: 'info', title: 'Prescription medicine', body: 'This medicine is listed as requiring a valid prescription from a registered doctor. Do not take it without medical advice.', origin: 'catalogue' }] : []),
        ...(medicine.isCritical ? [{ level: 'info', title: 'Time-critical medicine', body: 'This medicine is flagged as critical in the catalogue. Do not stop or change it without speaking to your doctor.', origin: 'catalogue' }] : []),
      ];
      return {
        medicine: {
          id: medicine.id, name: medicine.name, genericName: medicine.genericName, category: medicine.category, description: medicine.description,
          requiresPrescription: !!medicine.requiresPrescription, isCritical: !!medicine.isCritical, catalogPrice: medicine.price ?? null, source: 'catalogue',
        },
        listings,
        notices,
        guidance: STANDING_GUIDANCE,
        legend: {
          catalogue: 'From the CureConnect product catalogue.',
          pharmacy_provided: 'Entered by the pharmacy. CureConnect has not independently verified it.',
          independent: 'Recorded by a CureConnect administrator with a named source.',
        },
        statement: 'CureConnect does not certify that any medicine is authentic. This page shows what a pharmacy has told us and what, if anything, has been checked independently.',
        generatedAt: isoNow(now),
      };
    },

    // ── Admin-managed, sourced records ───────────────────────────────────────
    async addNotice(user, body) {
      if (user.role !== 'admin') throw forbidden();
      const doc = {
        medicineId: str(body?.medicineId, 'medicine', { max: 80, optional: true }) ?? null,
        title: str(body?.title, 'title', { max: 120 }), body: str(body?.body, 'notice text', { max: 800 }),
        severity: oneOf(body?.severity, 'severity', ['info', 'caution', 'warning'], { fallback: 'info' }),
        sourceName: str(body?.sourceName, 'source name', { max: 120 }), sourceUrl: str(body?.sourceUrl, 'source link', { max: 300, optional: true }) ?? null,
        publishedOn: dateOnly(body?.publishedOn, 'published date'), createdBy: user.id, createdAt: isoNow(now),
      };
      if (doc.sourceUrl && !/^https?:\/\//i.test(doc.sourceUrl)) throw bad('The source link must start with http:// or https://');
      if (doc.medicineId && !(await core.catalog.get(doc.medicineId))) throw bad('Unknown medicine.');
      const id = await store.add('ailab_safety_notices', doc);
      await core.audit.log(user, 'passport.notice_add', { type: 'notice', id }, {});
      return { ...doc, id };
    },
    async listNotices(user) {
      if (user.role !== 'admin') throw forbidden();
      return (await store.list('ailab_safety_notices')).sort((a, b) => (a.publishedOn < b.publishedOn ? 1 : -1));
    },
    async removeNotice(user, id) {
      if (user.role !== 'admin') throw forbidden();
      await store.remove('ailab_safety_notices', id);
      await core.audit.log(user, 'passport.notice_remove', { type: 'notice', id }, {});
      return { ok: true };
    },
    async addIndependentCheck(user, body) {
      if (user.role !== 'admin') throw forbidden();
      const doc = {
        medicineId: str(body?.medicineId, 'medicine', { max: 80 }), pharmacyId: str(body?.pharmacyId, 'pharmacy', { max: 80 }),
        batchNumber: str(body?.batchNumber, 'batch number', { max: 60, optional: true }) ?? null,
        source: str(body?.source, 'source', { max: 160 }), reference: str(body?.reference, 'reference', { max: 200 }),
        result: oneOf(body?.result, 'result', ['matched', 'not_matched']), note: str(body?.note, 'note', { max: 400, optional: true }) ?? null,
        checkedOn: dateOnly(body?.checkedOn, 'check date'), createdBy: user.id, createdAt: isoNow(now),
      };
      if (!(await core.catalog.get(doc.medicineId))) throw bad('Unknown medicine.');
      const id = await store.add('ailab_independent_checks', doc);
      await core.audit.log(user, 'passport.check_add', { type: 'check', id }, { pharmacyId: doc.pharmacyId });
      return { ...doc, id };
    },
  };
}
