// Family Medicine Command Centre: members, their medicine lists, prescriptions, refill planning and caregiver sharing.
//
// Access rules (enforced here, never in the UI):
//   owner     – everything about their own members, plus sharing
//   manage    – caregiver: view + edit medicines, refill, upload/delete prescriptions for the shared members
//   view      – caregiver: read-only
//   admins and pharmacy accounts have NO access to family health data.

import crypto from 'node:crypto';
import { validateUpload } from '../fileValidation.mjs';
import { DAY, HttpError, addMs, array, bad, conflict, dateOnly, forbidden, hashCode, isoNow, notFound, num, oneOf, round, str } from './util.mjs';

const PERMISSIONS = ['view', 'manage'];
const RELATIONSHIPS = ['self', 'spouse', 'parent', 'child', 'sibling', 'grandparent', 'other'];
const MAX_MEMBERS = 12;
const MAX_MEDS_PER_MEMBER = 40;
const MAX_RX_PER_MEMBER = 30;

const toDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const daysBetween = (fromDay, toDayStr) => Math.round((Date.parse(`${toDayStr}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / DAY);

export function createFamilyService({ core, blobs, vault }) {
  const { store, now } = core;

  const requireCustomer = (user) => {
    if (user.role !== 'user') throw forbidden('The Family Centre is available to customer accounts only.');
  };

  // ── Access resolution ────────────────────────────────────────────────────
  async function grantsFor(user) {
    return store.list('ailab_family_grants', { eq: { caregiverId: user.id } });
  }

  /** 'owner' | 'manage' | 'view' | null */
  async function accessLevel(user, member, grants) {
    if (user.role !== 'user') return null;
    if (member.ownerId === user.id) return 'owner';
    const g = (grants ?? (await grantsFor(user))).find((x) => x.ownerId === member.ownerId && (x.memberIds.includes('*') || x.memberIds.includes(member.id)));
    return g ? g.permission : null;
  }

  async function requireMember(user, memberId, need = 'view') {
    requireCustomer(user);
    const member = await store.get('ailab_family_members', memberId);
    if (!member) throw notFound('Family member not found.');
    const level = await accessLevel(user, member);
    const ok = level === 'owner' || (need === 'view' && level) || (need === 'manage' && level === 'manage');
    if (!ok) throw level ? forbidden('You have view-only access to this person.') : notFound('Family member not found.'); // 404 hides existence
    return { member, level };
  }

  // ── Refill maths (deterministic, from the numbers the user entered) ──────
  function refillInfo(med, today = toDay(now())) {
    if (med.status !== 'active') return { state: 'stopped' };
    const perDay = med.unitsPerDose * med.dosesPerDay;
    if (!(perDay > 0)) return { state: 'as_needed' };
    const elapsed = Math.max(0, daysBetween(med.supplyAsOf, today));
    const remainingUnits = Math.max(0, med.supplyUnits - elapsed * perDay);
    const daysLeft = Math.floor(remainingUnits / perDay);
    const runOutDate = toDay(Date.parse(`${today}T00:00:00Z`) + daysLeft * DAY);
    const state = daysLeft <= 0 ? 'overdue' : daysLeft <= med.refillLeadDays ? 'refill_soon' : 'ok';
    return { state, daysLeft, runOutDate, remainingUnits: round(remainingUnits, 1), refillByDate: toDay(Date.parse(`${runOutDate}T00:00:00Z`) - med.refillLeadDays * DAY) };
  }

  const medView = (m) => ({ ...m, refill: refillInfo(m) });

  async function history(memberId, medId) {
    const events = await store.list('ailab_member_med_history', { eq: { memberId } });
    return events.filter((e) => !medId || e.medId === medId).sort((a, b) => (a.at < b.at ? 1 : -1));
  }
  const logHistory = (user, member, med, kind, details = {}) =>
    store.add('ailab_member_med_history', { memberId: member.id, ownerId: member.ownerId, medId: med.id, medName: med.name, kind, at: isoNow(now), by: user.id, byName: user.name, details });

  function cleanMed(body, { partial = false, existing } = {}) {
    const pick = (key, fn) => (body?.[key] !== undefined || !partial ? fn() : existing?.[key]);
    const asNeeded = body?.asNeeded ?? (existing ? existing.dosesPerDay === 0 : false);
    return {
      name: pick('name', () => str(body?.name, 'medicine name', { min: 2, max: 120 })),
      medicineId: body?.medicineId !== undefined ? str(body.medicineId, 'medicine', { max: 80, optional: true }) ?? null : existing?.medicineId ?? null,
      dosage: pick('dosage', () => str(body?.dosage, 'dosage', { max: 80, optional: true }) ?? null),
      instructions: pick('instructions', () => str(body?.instructions, 'instructions', { max: 200, optional: true }) ?? null),
      unitsPerDose: pick('unitsPerDose', () => num(body?.unitsPerDose ?? 1, 'units per dose', { min: 0.25, max: 20 })),
      dosesPerDay: asNeeded ? 0 : pick('dosesPerDay', () => num(body?.dosesPerDay ?? 1, 'doses per day', { min: 0.25, max: 12 })),
      supplyUnits: pick('supplyUnits', () => num(body?.supplyUnits ?? 0, 'units on hand', { min: 0, max: 100000 })),
      supplyAsOf: pick('supplyAsOf', () => dateOnly(body?.supplyAsOf ?? toDay(now()), 'supply date')),
      refillQuantity: pick('refillQuantity', () => num(body?.refillQuantity, 'usual refill quantity', { min: 1, max: 100000, optional: true }) ?? null),
      refillLeadDays: pick('refillLeadDays', () => num(body?.refillLeadDays ?? 5, 'reminder days', { min: 0, max: 60, int: true })),
      recurring: pick('recurring', () => !!body?.recurring),
    };
  }

  const svc = {
    // ── Members ────────────────────────────────────────────────────────────
    async listMembers(user) {
      requireCustomer(user);
      const grants = await grantsFor(user);
      const own = await store.list('ailab_family_members', { eq: { ownerId: user.id } });
      const shared = [];
      for (const ownerId of new Set(grants.map((g) => g.ownerId))) {
        const theirs = await store.list('ailab_family_members', { eq: { ownerId } });
        const owner = await store.get('users', ownerId);
        for (const m of theirs) {
          const level = await accessLevel(user, m, grants);
          if (level) shared.push({ ...m, access: level, ownerName: owner?.name ?? 'Family account' });
        }
      }
      const allMeds = await Promise.all([...own, ...shared].map((m) => store.list('ailab_member_medicines', { eq: { memberId: m.id } })));
      const decorate = (m, i, list) => {
        const meds = allMeds[i].filter((x) => x.status === 'active');
        const states = meds.map((x) => refillInfo(x).state);
        return { ...m, access: m.access ?? 'owner', activeMedicines: meds.length, refillsDue: states.filter((s) => s === 'refill_soon' || s === 'overdue').length };
      };
      const combined = [...own, ...shared];
      return combined.map((m, i) => decorate(m, i, combined)).sort((a, b) => (a.relationship === 'self' ? -1 : 1) - (b.relationship === 'self' ? -1 : 1) || a.name.localeCompare(b.name));
    },

    async addMember(user, body) {
      requireCustomer(user);
      const existing = await store.list('ailab_family_members', { eq: { ownerId: user.id } });
      if (existing.length >= MAX_MEMBERS) throw conflict(`You can manage up to ${MAX_MEMBERS} people.`);
      const member = {
        ownerId: user.id, name: str(body?.name, 'name', { max: 80 }), relationship: oneOf(body?.relationship, 'relationship', RELATIONSHIPS, { fallback: 'other' }),
        dateOfBirth: dateOnly(body?.dateOfBirth, 'date of birth', { optional: true }) ?? null,
        notes: str(body?.notes, 'notes', { max: 500, optional: true }) ?? null, createdAt: isoNow(now),
      };
      const id = await store.add('ailab_family_members', member);
      await core.audit.log(user, 'family.member_add', { type: 'member', id }, { ownerUid: user.id });
      return { ...member, id, access: 'owner' };
    },

    async updateMember(user, memberId, body) {
      const { member, level } = await requireMember(user, memberId, 'manage');
      if (level !== 'owner') throw forbidden('Only the account owner can edit a person’s profile.');
      const patch = {};
      if (body?.name !== undefined) patch.name = str(body.name, 'name', { max: 80 });
      if (body?.relationship !== undefined) patch.relationship = oneOf(body.relationship, 'relationship', RELATIONSHIPS);
      if (body?.dateOfBirth !== undefined) patch.dateOfBirth = dateOnly(body.dateOfBirth, 'date of birth', { optional: true }) ?? null;
      if (body?.notes !== undefined) patch.notes = str(body.notes, 'notes', { max: 500, optional: true }) ?? null;
      await store.merge('ailab_family_members', memberId, patch);
      await core.audit.log(user, 'family.member_update', { type: 'member', id: memberId }, { ownerUid: user.id });
      return { ...member, ...patch, access: 'owner' };
    },

    /** Removes a person and everything stored about them, including prescription files. */
    async removeMember(user, memberId) {
      const { member, level } = await requireMember(user, memberId, 'manage');
      if (level !== 'owner') throw forbidden('Only the account owner can remove a person.');
      const [meds, rxs, events] = await Promise.all([
        store.list('ailab_member_medicines', { eq: { memberId } }), store.list('ailab_prescriptions', { eq: { memberId } }), store.list('ailab_member_med_history', { eq: { memberId } }),
      ]);
      for (const rx of rxs) await blobs?.remove(rx.blobKey);
      await store.batch([
        ...meds.map((m) => ({ op: 'remove', col: 'ailab_member_medicines', id: m.id })),
        ...rxs.map((r) => ({ op: 'remove', col: 'ailab_prescriptions', id: r.id })),
        ...events.map((e) => ({ op: 'remove', col: 'ailab_member_med_history', id: e.id })),
        { op: 'remove', col: 'ailab_family_members', id: member.id },
      ]);
      await core.audit.log(user, 'family.member_remove', { type: 'member', id: memberId }, { ownerUid: user.id }, { medicines: meds.length, prescriptions: rxs.length });
      return { ok: true };
    },

    // ── Medicines ──────────────────────────────────────────────────────────
    async memberDetail(user, memberId) {
      const { member, level } = await requireMember(user, memberId, 'view');
      const [meds, rxs] = await Promise.all([store.list('ailab_member_medicines', { eq: { memberId } }), store.list('ailab_prescriptions', { eq: { memberId } })]);
      if (level !== 'owner') await core.audit.log(user, 'family.member_view', { type: 'member', id: memberId }, { ownerUid: member.ownerId });
      return {
        member: { ...member, access: level },
        medicines: meds.map(medView).sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) || a.name.localeCompare(b.name)),
        prescriptions: rxs.map(({ blobKey, ...r }) => r).sort((a, b) => (a.uploadedAt < b.uploadedAt ? 1 : -1)),
        history: (await history(memberId)).slice(0, 60),
      };
    },

    async addMedicine(user, memberId, body) {
      const { member } = await requireMember(user, memberId, 'manage');
      const count = (await store.list('ailab_member_medicines', { eq: { memberId } })).length;
      if (count >= MAX_MEDS_PER_MEMBER) throw conflict(`You can track up to ${MAX_MEDS_PER_MEMBER} medicines per person.`);
      const data = cleanMed(body);
      if (data.medicineId && !(await core.catalog.get(data.medicineId))) data.medicineId = null;
      const med = { ...data, memberId, ownerId: member.ownerId, status: 'active', createdAt: isoNow(now) };
      const id = await store.add('ailab_member_medicines', med);
      await logHistory(user, member, { id, name: med.name }, 'added', { dosage: med.dosage });
      await core.audit.log(user, 'family.medicine_add', { type: 'member_medicine', id }, { ownerUid: member.ownerId });
      return medView({ ...med, id });
    },

    async updateMedicine(user, memberId, medId, body) {
      const { member } = await requireMember(user, memberId, 'manage');
      const med = await store.get('ailab_member_medicines', medId);
      if (!med || med.memberId !== memberId) throw notFound('Medicine not found.');
      const next = { ...med, ...cleanMed(body, { partial: true, existing: med }) };
      if (body?.status !== undefined) next.status = oneOf(body.status, 'status', ['active', 'stopped']);
      const { id, ...data } = next;
      await store.set('ailab_member_medicines', medId, data);
      const kind = med.status !== next.status ? (next.status === 'stopped' ? 'stopped' : 'resumed') : 'updated';
      await logHistory(user, member, med, kind, { dosage: next.dosage, dosesPerDay: next.dosesPerDay });
      await core.audit.log(user, 'family.medicine_update', { type: 'member_medicine', id: medId }, { ownerUid: member.ownerId });
      return medView(next);
    },

    async deleteMedicine(user, memberId, medId) {
      const { member } = await requireMember(user, memberId, 'manage');
      const med = await store.get('ailab_member_medicines', medId);
      if (!med || med.memberId !== memberId) throw notFound('Medicine not found.');
      await store.remove('ailab_member_medicines', medId);
      await logHistory(user, member, med, 'removed');
      await core.audit.log(user, 'family.medicine_remove', { type: 'member_medicine', id: medId }, { ownerUid: member.ownerId });
      return { ok: true };
    },

    /** Records that more supply was obtained; remaining units carry over. */
    async refill(user, memberId, medId, body) {
      const { member } = await requireMember(user, memberId, 'manage');
      const med = await store.get('ailab_member_medicines', medId);
      if (!med || med.memberId !== memberId) throw notFound('Medicine not found.');
      const added = num(body?.units ?? med.refillQuantity, 'units received', { min: 1, max: 100000 });
      const remaining = refillInfo(med).remainingUnits ?? 0;
      const patch = { supplyUnits: round(remaining + added, 2), supplyAsOf: toDay(now()), lastRefilledAt: isoNow(now) };
      await store.merge('ailab_member_medicines', medId, patch);
      await logHistory(user, member, med, 'refilled', { added, carriedOver: remaining });
      await core.audit.log(user, 'family.medicine_refill', { type: 'member_medicine', id: medId }, { ownerUid: member.ownerId });
      return medView({ ...med, ...patch });
    },

    async medicineHistory(user, memberId, medId) {
      await requireMember(user, memberId, 'view');
      return history(memberId, medId);
    },

    // ── Refill planning across everyone I can see ──────────────────────────
    async refills(user) {
      requireCustomer(user);
      const members = await svc.listMembers(user);
      const out = [];
      for (const m of members) {
        for (const med of await store.list('ailab_member_medicines', { eq: { memberId: m.id } })) {
          const r = refillInfo(med);
          if (['ok', 'refill_soon', 'overdue'].includes(r.state)) out.push({ memberId: m.id, memberName: m.name, access: m.access, medicineId: med.id, name: med.name, dosage: med.dosage, catalogId: med.medicineId, recurring: med.recurring, refillQuantity: med.refillQuantity, ...r });
        }
      }
      return out.sort((a, b) => a.daysLeft - b.daysLeft);
    },

    /** Best nearby availability for each active medicine, so the family can see what they can get today. */
    async overview(user, radar, from, radiusKm) {
      const members = await svc.listMembers(user);
      const result = [];
      for (const m of members) {
        const meds = (await store.list('ailab_member_medicines', { eq: { memberId: m.id } })).filter((x) => x.status === 'active');
        const rows = [];
        for (const med of meds) {
          let best = null;
          if (med.medicineId && from) {
            const r = await radar.search({ medicineId: med.medicineId, from, radiusKm, colors: ['green', 'yellow', 'red'] });
            best = r.results.find((x) => x.color !== 'red') ?? r.results[0] ?? null;
            rows.push({ id: med.id, name: med.name, catalogId: med.medicineId, refill: refillInfo(med), best: best && { color: best.color, label: best.label, pharmacy: best.pharmacy.name, distanceKm: best.pharmacy.distanceKm, lastVerifiedAt: best.lastVerifiedAt }, checked: true });
          } else {
            rows.push({ id: med.id, name: med.name, catalogId: null, refill: refillInfo(med), best: null, checked: false });
          }
        }
        result.push({ memberId: m.id, name: m.name, relationship: m.relationship, medicines: rows });
      }
      return result;
    },

    /** Creates deduplicated in-app reminders (one per medicine per run-out date). Called hourly. */
    async scanRefills() {
      const meds = await store.list('ailab_member_medicines', { eq: { status: 'active' } });
      let sent = 0;
      for (const med of meds) {
        const r = refillInfo(med);
        if (r.state !== 'refill_soon' && r.state !== 'overdue') continue;
        const member = await store.get('ailab_family_members', med.memberId);
        if (!member) continue;
        const grants = (await store.list('ailab_family_grants', { eq: { ownerId: member.ownerId } })).filter((g) => g.memberIds.includes('*') || g.memberIds.includes(member.id));
        const audience = new Set([member.ownerId, ...grants.filter((g) => g.permission === 'manage').map((g) => g.caregiverId)]);
        for (const uid of audience) {
          const id = await core.notifications.send(uid, {
            type: 'refill', title: r.state === 'overdue' ? `${med.name} may have run out` : `Refill ${med.name} soon`,
            body: `${member.name}: ${r.state === 'overdue' ? 'supply is used up by your numbers' : `about ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'} left`}.`,
            link: '/family', key: `refill:${med.id}:${r.runOutDate}:${r.state}`,
          });
          if (id) sent += 1;
        }
      }
      return sent;
    },

    // ── Prescriptions ──────────────────────────────────────────────────────
    async addPrescription(user, memberId, { buffer, contentType, fileName, fields }) {
      const { member } = await requireMember(user, memberId, 'manage');
      if (!blobs) throw new HttpError(503, 'not_configured', 'Prescription storage is not configured on this server.');
      const check = validateUpload(buffer, contentType, core.config.care.maxDocBytes);
      if (!check.ok) throw new HttpError(check.code === 'file_too_large' ? 413 : 415, check.code, check.message);
      const count = (await store.list('ailab_prescriptions', { eq: { memberId } })).length;
      if (count >= MAX_RX_PER_MEMBER) throw conflict(`You can store up to ${MAX_RX_PER_MEMBER} prescriptions per person.`);
      const id = crypto.randomUUID();
      const blobKey = `rx/${member.ownerId}/${id}`;
      await blobs.put(blobKey, vault.encrypt(buffer, blobKey));
      const meta = {
        ownerId: member.ownerId, memberId, blobKey, mime: check.mimeType, size: buffer.length, uploadedAt: isoNow(now), uploadedBy: user.id,
        fileName: String(fileName || 'prescription').replace(/[^\w.\- ]+/g, '_').slice(0, 80),
        title: str(fields?.title, 'title', { max: 100, optional: true }) ?? 'Prescription',
        doctorName: str(fields?.doctorName, 'doctor', { max: 80, optional: true }) ?? null,
        issuedOn: dateOnly(fields?.issuedOn, 'issue date', { optional: true }) ?? null,
        validUntil: dateOnly(fields?.validUntil, 'valid-until date', { optional: true }) ?? null,
      };
      await store.set('ailab_prescriptions', id, meta);
      await core.audit.log(user, 'family.prescription_add', { type: 'prescription', id }, { ownerUid: member.ownerId });
      const { blobKey: _k, ...pub } = meta;
      return { ...pub, id };
    },

    /** Used by file download and the mission planner: confirms the caller may see this prescription. */
    async prescriptionFor(user, id, { audit = true } = {}) {
      requireCustomer(user);
      const rx = await store.get('ailab_prescriptions', id);
      if (!rx) throw notFound('Prescription not found.');
      const member = await store.get('ailab_family_members', rx.memberId);
      const level = member && (await accessLevel(user, member));
      if (!level) throw notFound('Prescription not found.');
      if (audit) await core.audit.log(user, 'family.prescription_read', { type: 'prescription', id }, { ownerUid: rx.ownerId });
      return rx;
    },

    /** Metadata of every prescription this user may see (own + shared), for attaching to a mission. */
    async listPrescriptions(user) {
      const members = await svc.listMembers(user);
      const out = [];
      for (const m of members) {
        for (const rx of await store.list('ailab_prescriptions', { eq: { memberId: m.id } })) {
          const { blobKey, ...pub } = rx;
          out.push({ ...pub, memberName: m.name });
        }
      }
      return out.sort((a, b) => (a.uploadedAt < b.uploadedAt ? 1 : -1));
    },

    async readPrescription(user, id) {
      const rx = await svc.prescriptionFor(user, id);
      const blob = blobs && (await blobs.get(rx.blobKey));
      if (!blob) throw notFound('Prescription file not found.');
      return { buffer: vault.decrypt(blob, rx.blobKey), mime: rx.mime, name: rx.fileName };
    },

    async deletePrescription(user, id) {
      const rx = await store.get('ailab_prescriptions', id);
      if (!rx) throw notFound('Prescription not found.');
      await requireMember(user, rx.memberId, 'manage');
      await blobs?.remove(rx.blobKey);
      await store.remove('ailab_prescriptions', id);
      await core.audit.log(user, 'family.prescription_remove', { type: 'prescription', id }, { ownerUid: rx.ownerId });
      return { ok: true };
    },

    // ── Caregiver sharing ──────────────────────────────────────────────────
    /** Owner creates a one-time code and gives it to the caregiver in person. Codes are stored only as hashes. */
    async createInvite(user, body) {
      requireCustomer(user);
      const mine = await store.list('ailab_family_members', { eq: { ownerId: user.id } });
      const ids = body?.memberIds === '*' || (Array.isArray(body?.memberIds) && body.memberIds.includes('*'))
        ? ['*'] : array(body?.memberIds, 'people', { min: 1, max: MAX_MEMBERS }).map((x) => str(x, 'person', { max: 80 }));
      if (!ids.includes('*') && ids.some((id) => !mine.some((m) => m.id === id))) throw bad('You can only share people from your own family.');
      const permission = oneOf(body?.permission, 'permission', PERMISSIONS, { fallback: 'view' });
      const code = crypto.randomBytes(5).toString('hex').toUpperCase();
      await store.set('ailab_family_invites', hashCode(code), { ownerId: user.id, memberIds: ids, permission, createdAt: isoNow(now), expiresAt: addMs(now, 3 * DAY), usedAt: null });
      await core.audit.log(user, 'family.invite_create', { type: 'invite', id: hashCode(code).slice(0, 8) }, { ownerUid: user.id }, { permission, people: ids.length });
      return { code, expiresAt: addMs(now, 3 * DAY), permission };
    },

    async redeemInvite(user, body) {
      requireCustomer(user);
      const code = str(body?.code, 'invite code', { max: 20 }).toUpperCase().replace(/\s+/g, '');
      const inv = await store.get('ailab_family_invites', hashCode(code));
      if (!inv || inv.usedAt || Date.parse(inv.expiresAt) <= now()) throw bad('That invite code is invalid, already used, or expired.');
      if (inv.ownerId === user.id) throw bad('You cannot accept your own invitation.');
      const gid = `${inv.ownerId}__${user.id}`;
      const prev = await store.get('ailab_family_grants', gid);
      const ids = inv.memberIds.includes('*') || prev?.memberIds?.includes('*') ? ['*'] : [...new Set([...(prev?.memberIds ?? []), ...inv.memberIds])];
      const permission = prev?.permission === 'manage' || inv.permission === 'manage' ? 'manage' : 'view';
      await store.set('ailab_family_grants', gid, { ownerId: inv.ownerId, caregiverId: user.id, caregiverName: user.name, caregiverEmail: user.email, memberIds: ids, permission, createdAt: prev?.createdAt ?? isoNow(now) });
      await store.merge('ailab_family_invites', hashCode(code), { usedAt: isoNow(now), usedBy: user.id });
      await core.audit.log(user, 'family.invite_redeem', { type: 'grant', id: gid }, { ownerUid: inv.ownerId }, { permission });
      await core.notifications.send(inv.ownerId, { type: 'family.joined', title: `${user.name} accepted your invitation`, body: `They now have ${permission === 'manage' ? 'manage' : 'view-only'} access.`, link: '/family' });
      return { ok: true };
    },

    async listGrants(user) {
      requireCustomer(user);
      const given = await store.list('ailab_family_grants', { eq: { ownerId: user.id } });
      const received = await grantsFor(user);
      const pending = (await store.list('ailab_family_invites', { eq: { ownerId: user.id } })).filter((i) => !i.usedAt && Date.parse(i.expiresAt) > now());
      return {
        given: given.map(({ id, caregiverName, caregiverEmail, memberIds, permission, createdAt }) => ({ id, caregiverName, caregiverEmail, memberIds, permission, createdAt })),
        received: await Promise.all(received.map(async (g) => ({ id: g.id, ownerName: (await store.get('users', g.ownerId))?.name ?? 'Family account', memberIds: g.memberIds, permission: g.permission }))),
        pendingInvites: pending.length,
      };
    },

    async revokeGrant(user, grantId) {
      requireCustomer(user);
      const g = await store.get('ailab_family_grants', grantId);
      if (!g || (g.ownerId !== user.id && g.caregiverId !== user.id)) throw notFound('Access not found.');
      await store.remove('ailab_family_grants', grantId);
      await core.audit.log(user, g.ownerId === user.id ? 'family.access_revoke' : 'family.access_leave', { type: 'grant', id: grantId }, { ownerUid: g.ownerId });
      return { ok: true };
    },
  };
  return svc;
}
