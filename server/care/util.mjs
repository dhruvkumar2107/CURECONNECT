// Shared helpers: errors, input validation, geography, and document encryption.

import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
export const bad = (message, extra) => new HttpError(400, 'invalid_request', message, extra);
export const forbidden = (message = 'You do not have access to this.') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found.') => new HttpError(404, 'not_found', message);
export const conflict = (message) => new HttpError(409, 'conflict', message);

// ── Validation ─────────────────────────────────────────────────────────────
// Each helper returns a cleaned value or throws a 400 with a message naming the field.

const label = (f) => f.replace(/([A-Z])/g, ' $1').toLowerCase();

export function str(v, field, { min = 0, max = 200, optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return undefined;
    throw bad(`Please enter ${label(field)}.`);
  }
  if (typeof v !== 'string') throw bad(`${label(field)} must be text.`);
  const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (t.length < Math.max(min, optional ? 0 : 1)) {
    if (optional && !t) return undefined;
    throw bad(`${label(field)} is too short.`);
  }
  if (t.length > max) throw bad(`${label(field)} must be at most ${max} characters.`);
  return t;
}

export function num(v, field, { min = -Infinity, max = Infinity, optional = false, int = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return undefined;
    throw bad(`Please enter ${label(field)}.`);
  }
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw bad(`${label(field)} must be a number.`);
  if (int && !Number.isInteger(n)) throw bad(`${label(field)} must be a whole number.`);
  if (n < min || n > max) throw bad(`${label(field)} must be between ${min} and ${max}.`);
  return n;
}

export function oneOf(v, field, options, { optional = false, fallback } = {}) {
  if (v === undefined || v === null || v === '') {
    if (fallback !== undefined) return fallback;
    if (optional) return undefined;
    throw bad(`Please choose ${label(field)}.`);
  }
  if (!options.includes(v)) throw bad(`${label(field)} must be one of: ${options.join(', ')}.`);
  return v;
}

export function dateOnly(v, field, { optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return undefined;
    throw bad(`Please enter ${label(field)}.`);
  }
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw bad(`${label(field)} must be a date (YYYY-MM-DD).`);
  }
  return v;
}

export function location(v, field = 'location', { optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw bad('Please set a location.');
  }
  if (typeof v !== 'object') throw bad('The location is invalid.');
  const lat = num(v.lat ?? v.latitude, 'latitude', { min: -90, max: 90 });
  const lng = num(v.lng ?? v.longitude, 'longitude', { min: -180, max: 180 });
  const text = str(v.label, 'location label', { max: 160, optional: true });
  return { lat: round(lat, 5), lng: round(lng, 5), ...(text ? { label: text } : {}) };
}

export function array(v, field, { min = 0, max = 50 } = {}) {
  if (!Array.isArray(v)) throw bad(`${label(field)} must be a list.`);
  if (v.length < min) throw bad(`Please add at least ${min} ${label(field)}.`);
  if (v.length > max) throw bad(`You can add at most ${max} ${label(field)}.`);
  return v;
}

export const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// ── Geography ──────────────────────────────────────────────────────────────
export function haversineKm(a, b) {
  if (!a || !b) return null;
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Existing documents store { latitude, longitude }; the Care workspace uses { lat, lng }. */
export function toLatLng(c) {
  if (!c) return null;
  const lat = c.lat ?? c.latitude;
  const lng = c.lng ?? c.longitude;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

// ── Encryption of uploaded documents (AES-256-GCM) ─────────────────────────
export function createVault(keyHex, { fallbackSecret = '', allowDerived = false } = {}) {
  let key = null;
  if (/^[0-9a-f]{64}$/i.test(keyHex || '')) key = Buffer.from(keyHex, 'hex');
  else if (allowDerived && fallbackSecret) {
    key = Buffer.from(crypto.hkdfSync('sha256', fallbackSecret, 'cureconnect-care', 'document-key', 32));
  }
  return {
    available: !!key,
    encrypt(buf, aad) {
      if (!key) throw new HttpError(503, 'not_configured', 'Document storage is not configured (AI_LAB_DATA_KEY).');
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(aad));
      const body = Buffer.concat([cipher.update(buf), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decrypt(blob, aad) {
      if (!key) throw new HttpError(503, 'not_configured', 'Document storage is not configured (AI_LAB_DATA_KEY).');
      const iv = blob.subarray(0, 12);
      const tag = blob.subarray(12, 28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(aad));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
    },
  };
}

export const hashCode = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');
export const isoNow = (now) => new Date(now()).toISOString();
export const addMs = (now, ms) => new Date(now() + ms).toISOString();
export const HOUR = 3600 * 1000;
export const DAY = 24 * HOUR;
