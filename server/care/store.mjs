// Persistence for the Care workspace.
//
// One small document-store interface with three adapters:
//   firestore – the existing CureConnect Firestore project (production)
//   file      – JSON file on disk, for local development without cloud credentials
//   memory    – in-process only, used by the test suite
//
// Queries are deliberately limited to equality filters (+ array-contains) so that Firestore never
// needs a composite index. Sorting, range filtering and aggregation happen in the domain code.
//
// Every document is returned as a plain object with its `id` merged in.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Env-var hosts often store the PEM key with literal \n sequences; restore real newlines. */
const fixKey = (k) => (typeof k === 'string' ? k.replaceAll('\\n', '\n') : k);

export const newId = () => crypto.randomUUID();

const clone = (v) => (v === undefined ? v : structuredClone(v));

/** Firestore rejects `undefined`; strip it everywhere so all adapters behave the same. */
export function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = clean(v);
    return out;
  }
  return value;
}

function matches(doc, { eq = {}, contains = {} }) {
  for (const [k, v] of Object.entries(eq)) if (doc[k] !== v) return false;
  for (const [k, v] of Object.entries(contains)) if (!Array.isArray(doc[k]) || !doc[k].includes(v)) return false;
  return true;
}

// ── Memory / file adapter ──────────────────────────────────────────────────
export function createMemoryStore({ persistPath = null } = {}) {
  /** @type {Map<string, Map<string, object>>} */
  const cols = new Map();
  let timer = null;

  const col = (name) => {
    let c = cols.get(name);
    if (!c) cols.set(name, (c = new Map()));
    return c;
  };

  if (persistPath && fs.existsSync(persistPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(persistPath, 'utf8'));
      for (const [name, docs] of Object.entries(raw)) cols.set(name, new Map(Object.entries(docs)));
    } catch {
      console.warn('[care] could not read the data file; starting empty');
    }
  }

  const persist = () => {
    if (!persistPath) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const raw = {};
      for (const [name, docs] of cols) raw[name] = Object.fromEntries(docs);
      fs.mkdirSync(path.dirname(persistPath), { recursive: true });
      fs.writeFileSync(`${persistPath}.tmp`, JSON.stringify(raw));
      fs.renameSync(`${persistPath}.tmp`, persistPath);
    }, 150);
    timer.unref?.();
  };

  const apply = (op) => {
    const c = col(op.col);
    if (op.op === 'set') c.set(op.id, clean(clone(op.data)));
    else if (op.op === 'merge') c.set(op.id, { ...(c.get(op.id) ?? {}), ...clean(clone(op.data)) });
    else if (op.op === 'remove') c.delete(op.id);
  };

  return {
    kind: persistPath ? 'file' : 'memory',
    async get(name, id) {
      const d = col(name).get(id);
      return d ? { ...clone(d), id } : null;
    },
    async set(name, id, data) {
      apply({ op: 'set', col: name, id, data });
      persist();
    },
    async merge(name, id, data) {
      apply({ op: 'merge', col: name, id, data });
      persist();
    },
    async add(name, data) {
      const id = newId();
      apply({ op: 'set', col: name, id, data });
      persist();
      return id;
    },
    async remove(name, id) {
      apply({ op: 'remove', col: name, id });
      persist();
    },
    async list(name, query = {}) {
      const out = [];
      for (const [id, d] of col(name)) if (matches(d, query)) out.push({ ...clone(d), id });
      return query.limit ? out.slice(0, query.limit) : out;
    },
    async batch(ops) {
      for (const op of ops) apply(op);
      persist();
    },
    async flush() {
      clearTimeout(timer);
      if (!persistPath) return;
      const raw = {};
      for (const [name, docs] of cols) raw[name] = Object.fromEntries(docs);
      fs.mkdirSync(path.dirname(persistPath), { recursive: true });
      fs.writeFileSync(persistPath, JSON.stringify(raw));
    },
  };
}

// ── Firestore adapter ──────────────────────────────────────────────────────
export async function createFirestoreStore({ serviceAccountJson, projectId }) {
  const { Firestore } = await import('@google-cloud/firestore');
  let credentials;
  try {
    credentials = JSON.parse(serviceAccountJson);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.');
  }
  const db = new Firestore({
    projectId: projectId || credentials.project_id,
    credentials: { client_email: credentials.client_email, private_key: fixKey(credentials.private_key) },
    ignoreUndefinedProperties: true,
  });

  const toDoc = (snap) => ({ ...snap.data(), id: snap.id });

  const applyBatch = async (ops) => {
    for (let i = 0; i < ops.length; i += 450) {
      const batch = db.batch();
      for (const op of ops.slice(i, i + 450)) {
        const ref = db.collection(op.col).doc(op.id);
        if (op.op === 'set') batch.set(ref, clean(op.data));
        else if (op.op === 'merge') batch.set(ref, clean(op.data), { merge: true });
        else if (op.op === 'remove') batch.delete(ref);
      }
      await batch.commit();
    }
  };

  return {
    kind: 'firestore',
    async get(name, id) {
      const snap = await db.collection(name).doc(id).get();
      return snap.exists ? toDoc(snap) : null;
    },
    async set(name, id, data) {
      await db.collection(name).doc(id).set(clean(data));
    },
    async merge(name, id, data) {
      await db.collection(name).doc(id).set(clean(data), { merge: true });
    },
    async add(name, data) {
      const ref = await db.collection(name).add(clean(data));
      return ref.id;
    },
    async remove(name, id) {
      await db.collection(name).doc(id).delete();
    },
    async list(name, query = {}) {
      let q = db.collection(name);
      for (const [k, v] of Object.entries(query.eq ?? {})) q = q.where(k, '==', v);
      for (const [k, v] of Object.entries(query.contains ?? {})) q = q.where(k, 'array-contains', v);
      if (query.limit) q = q.limit(query.limit);
      const snap = await q.get();
      return snap.docs.map(toDoc);
    },
    batch: applyBatch,
    async flush() {},
  };
}

// ── Encrypted-blob storage (documents and prescriptions) ───────────────────
export function createMemoryBlobStore({ dir = null } = {}) {
  const mem = new Map();
  const file = (key) => path.join(dir, key.replace(/[^a-zA-Z0-9_.-]/g, '_'));
  if (dir) fs.mkdirSync(dir, { recursive: true });
  return {
    kind: dir ? 'file' : 'memory',
    async put(key, buf) {
      if (dir) fs.writeFileSync(file(key), buf);
      else mem.set(key, Buffer.from(buf));
    },
    async get(key) {
      if (dir) return fs.existsSync(file(key)) ? fs.readFileSync(file(key)) : null;
      return mem.get(key) ? Buffer.from(mem.get(key)) : null;
    },
    async remove(key) {
      if (dir) fs.rmSync(file(key), { force: true });
      else mem.delete(key);
    },
  };
}

export async function createGcsBlobStore({ serviceAccountJson, projectId, bucket }) {
  if (!bucket) throw new Error('FIREBASE_STORAGE_BUCKET is required for document storage.');
  const { Storage } = await import('@google-cloud/storage');
  const credentials = JSON.parse(serviceAccountJson);
  const storage = new Storage({
    projectId: projectId || credentials.project_id,
    credentials: { client_email: credentials.client_email, private_key: fixKey(credentials.private_key) },
  });
  const b = storage.bucket(bucket);
  return {
    kind: 'gcs',
    async put(key, buf) {
      await b.file(`care/${key}`).save(buf, { resumable: false, contentType: 'application/octet-stream' });
    },
    async get(key) {
      const f = b.file(`care/${key}`);
      const [exists] = await f.exists();
      if (!exists) return null;
      const [buf] = await f.download();
      return buf;
    },
    async remove(key) {
      await b.file(`care/${key}`).delete({ ignoreNotFound: true });
    },
  };
}

/** Builds the store + blob store described by `config.care`. */
export async function createStorage(careConfig) {
  const { storeKind } = careConfig;
  if (storeKind === 'firestore') {
    const store = await createFirestoreStore(careConfig);
    const blobs = careConfig.storageBucket
      ? await createGcsBlobStore({ ...careConfig, bucket: careConfig.storageBucket })
      : null; // documents disabled until a bucket is configured
    return { store, blobs };
  }
  if (storeKind === 'file') {
    const dir = path.resolve(careConfig.dataDir);
    return { store: createMemoryStore({ persistPath: path.join(dir, 'care.json') }), blobs: createMemoryBlobStore({ dir: path.join(dir, 'blobs') }) };
  }
  if (storeKind === 'memory') return { store: createMemoryStore(), blobs: createMemoryBlobStore() };
  return { store: null, blobs: null };
}
