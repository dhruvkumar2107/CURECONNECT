// Accounts for the Care workspace.
//
// Production reuses the EXISTING CureConnect accounts: email + password is checked by Firebase Authentication
// (REST API, server-side) and the profile/role is read from the existing `users` collection. The browser never
// loads the Firebase SDK, so the AI Lab keeps its strict no-third-party-scripts CSP.
//
// A "local" provider (scrypt-hashed passwords in the local store) exists for development and the test suite only.
// It is refused when NODE_ENV=production.

import crypto from 'node:crypto';
import { HttpError, bad, str } from './util.mjs';

export const CARE_COOKIE = 'cc_care';
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

const FIREBASE_ERRORS = {
  EMAIL_NOT_FOUND: [401, 'invalid_credentials', 'Incorrect email or password.'],
  INVALID_PASSWORD: [401, 'invalid_credentials', 'Incorrect email or password.'],
  INVALID_LOGIN_CREDENTIALS: [401, 'invalid_credentials', 'Incorrect email or password.'],
  USER_DISABLED: [403, 'account_disabled', 'This account has been disabled.'],
  EMAIL_EXISTS: [409, 'email_in_use', 'This email is already registered. Try signing in instead.'],
  WEAK_PASSWORD: [400, 'weak_password', 'Please choose a stronger password (at least 8 characters).'],
  TOO_MANY_ATTEMPTS_TRY_LATER: [429, 'rate_limited', 'Too many attempts. Please try again later.'],
  OPERATION_NOT_ALLOWED: [503, 'not_configured', 'Email/password sign-in is not enabled for this project.'],
};

function firebaseProvider(careConfig, fetchImpl = fetch) {
  const call = async (endpoint, body) => {
    let res;
    try {
      res = await fetchImpl(`https://identitytoolkit.googleapis.com/v1/accounts:${endpoint}?key=${encodeURIComponent(careConfig.firebaseWebApiKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, returnSecureToken: true }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new HttpError(502, 'auth_unreachable', 'Could not reach the sign-in service. Please try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const key = String(data?.error?.message ?? '').split(' ')[0];
      const mapped = FIREBASE_ERRORS[key];
      if (mapped) throw new HttpError(mapped[0], mapped[1], mapped[2]);
      // Server misconfiguration (bad/restricted FIREBASE_WEB_API_KEY, Auth not set up): not the user's fault, not transient.
      const reasons = (data?.error?.details ?? []).map((d) => d?.reason).filter(Boolean);
      const configReason = reasons.find((r) => /^API_KEY_|SERVICE_DISABLED|CONFIGURATION_NOT_FOUND/.test(r))
        ?? (/^(CONFIGURATION_NOT_FOUND|PROJECT_NOT_FOUND)$/.test(key) ? key : null);
      if (configReason) {
        console.error(`[care] firebase auth misconfigured: ${configReason} — check FIREBASE_WEB_API_KEY and that Email/Password sign-in is enabled.`);
        throw new HttpError(503, 'not_configured', 'Sign-in is temporarily unavailable (server configuration). Please try again later.');
      }
      console.warn(`[care] firebase auth failed: ${reasons[0] || key || res.status}`);
      throw new HttpError(502, 'auth_failed', 'Sign-in failed. Please try again.');
    }
    return data;
  };
  return {
    kind: 'firebase',
    async signIn(email, password) {
      const d = await call('signInWithPassword', { email, password });
      return { uid: d.localId, email: d.email ?? email, displayName: d.displayName || '' };
    },
    async signUp(email, password) {
      const d = await call('signUp', { email, password });
      return { uid: d.localId, email: d.email ?? email, displayName: '' };
    },
  };
}

function localProvider(store) {
  const hash = (password, salt) => crypto.scryptSync(password, salt, 32).toString('hex');
  return {
    kind: 'local',
    async signIn(email, password) {
      const rec = (await store.list('ailab_local_users', { eq: { email } }))[0];
      const ok = rec && crypto.timingSafeEqual(Buffer.from(hash(password, rec.salt), 'hex'), Buffer.from(rec.hash, 'hex'));
      if (!ok) throw new HttpError(401, 'invalid_credentials', 'Incorrect email or password.');
      return { uid: rec.id, email, displayName: rec.displayName || '' };
    },
    async signUp(email, password) {
      if ((await store.list('ailab_local_users', { eq: { email } })).length) {
        throw new HttpError(409, 'email_in_use', 'This email is already registered. Try signing in instead.');
      }
      const salt = crypto.randomBytes(16).toString('hex');
      const uid = crypto.randomUUID();
      await store.set('ailab_local_users', uid, { email, salt, hash: hash(password, salt) });
      return { uid, email, displayName: '' };
    },
  };
}

export function createIdentity({ config, store, now = () => Date.now(), fetchImpl }) {
  const care = config.care;
  let provider = null;
  if (care.authKind === 'firebase') provider = firebaseProvider(care, fetchImpl);
  else if (care.authKind === 'local' && !config.isProduction) provider = localProvider(store);

  const key = crypto.createHmac('sha256', config.sessionSecret || 'unconfigured').update(`care-session:${config.accessCode}`).digest();
  const sign = (p) => crypto.createHmac('sha256', key).update(p).digest();

  const requireProvider = () => {
    if (!provider) throw new HttpError(503, 'not_configured', 'Account sign-in is not configured on this server yet (FIREBASE_WEB_API_KEY).');
    return provider;
  };

  const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role });

  function cleanCredentials(body) {
    const email = str(body?.email, 'email', { max: 254 }).toLowerCase();
    if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
    const password = typeof body?.password === 'string' ? body.password : '';
    if (password.length < 8 || password.length > 128) throw bad('Password must be 8–128 characters.');
    return { email, password };
  }

  /** Creates the profile in the EXISTING `users` collection (same shape the main site writes). */
  async function ensureUserDoc(uid, { email, name, role = 'user', extra = {} }) {
    const existing = await store.get('users', uid);
    if (existing) return existing;
    const doc = { id: uid, name, email, points: 0, role, createdAt: new Date(now()).toISOString(), ...extra };
    await store.set('users', uid, doc);
    return doc;
  }

  return {
    providerKind: provider?.kind ?? 'unconfigured',

    async register(body) {
      const { email, password } = cleanCredentials(body);
      const name = str(body?.name, 'name', { max: 80 });
      const acct = await requireProvider().signUp(email, password);
      const user = await ensureUserDoc(acct.uid, { email, name });
      return publicUser(user);
    },

    /** Pharmacy owner sign-up: same documents the main site's partner sign-up writes, plus a verification profile. */
    async registerPartner(body) {
      const { email, password } = cleanCredentials(body);
      const name = str(body?.pharmacyName, 'pharmacy name', { max: 120 });
      const address = str(body?.address, 'address', { max: 240 });
      const phone = str(body?.phone, 'phone number', { min: 6, max: 24 });
      const acct = await requireProvider().signUp(email, password);
      const user = await ensureUserDoc(acct.uid, { email, name, role: 'partner', extra: { address, phone } });
      if (!(await store.get('pharmacies', acct.uid))) {
        // Mirrors pages/PartnerSignUpPage.tsx so the pharmacy also shows up on the main site.
        await store.set('pharmacies', acct.uid, {
          id: acct.uid, name, address, phone, type: 'Local Store', rating: 0,
          location: { latitude: 12.9716, longitude: 77.5946 }, inventory: [],
        });
      }
      await store.merge('ailab_pharmacy_profiles', acct.uid, {
        pharmacyId: acct.uid, ownerUid: acct.uid, verificationStatus: 'unverified', locationConfirmed: false,
        documents: [], createdAt: new Date(now()).toISOString(),
      });
      return publicUser(user);
    },

    async login(body) {
      const { email, password } = cleanCredentials(body);
      const acct = await requireProvider().signIn(email, password);
      const existing = await store.get('users', acct.uid);
      const user = existing ?? (await ensureUserDoc(acct.uid, { email, name: acct.displayName || email.split('@')[0] }));
      return publicUser(user);
    },

    issueToken(uid) {
      const payload = Buffer.from(JSON.stringify({ uid, exp: now() + config.sessionTtlMs })).toString('base64url');
      return `${payload}.${sign(payload).toString('base64url')}`;
    },

    verifyToken(token) {
      if (typeof token !== 'string' || token.length > 600) return null;
      const [payload, mac] = token.split('.');
      if (!payload || !mac) return null;
      const expected = sign(payload);
      const given = Buffer.from(mac, 'base64url');
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
      try {
        const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        return typeof d.uid === 'string' && typeof d.exp === 'number' && d.exp > now() ? d : null;
      } catch {
        return null;
      }
    },

    /** Always re-reads the profile so role changes (e.g. admin revoked) take effect immediately. */
    async loadUser(uid) {
      const u = await store.get('users', uid);
      return u ? publicUser({ ...u, role: ['user', 'partner', 'admin'].includes(u.role) ? u.role : 'user' }) : null;
    },

    cookie(token) {
      const parts = [`${CARE_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.floor(config.sessionTtlMs / 1000)}`];
      if (config.isProduction) parts.push('Secure');
      return parts.join('; ');
    },
    clearCookie() {
      const parts = [`${CARE_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
      if (config.isProduction) parts.push('Secure');
      return parts.join('; ');
    },
  };
}
