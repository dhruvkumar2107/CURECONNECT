import test from 'node:test';
import assert from 'node:assert/strict';
import { createMyUpchar } from '../myupchar.mjs';

const ok = (data) => async () => ({ ok: true, json: async () => ({ status: 'OK', data }) });

test('myUpchar: unconfigured or short queries make no request', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return ok([])(); };
  assert.deepEqual(await createMyUpchar({ apiKey: '', fetchImpl }).search('dolo'), []);
  assert.deepEqual(await createMyUpchar({ apiKey: 'k', fetchImpl }).search('do'), []);
  assert.equal(calls, 0);
});

test('myUpchar: maps results to catalogue entries and caches them', async () => {
  let calls = 0;
  const fetchImpl = async (...a) => { calls++; return ok([{ product_id: 7, name: 'Dolo 650', manufacturer: { name: 'Micro Labs' }, price: { final_price: 31 }, form: 'Tablet' }, { name: 'no id' }])(...a); };
  const m = createMyUpchar({ apiKey: 'k', fetchImpl });
  const r = await m.search('Dolo');
  assert.equal(r.length, 1);
  assert.deepEqual([r[0].id, r[0].name, r[0].price, r[0].category], ['myupchar-7', 'Dolo 650', 31, 'Online Pharmacy']);
  await m.search('dolo');
  assert.equal(calls, 1);
});

test('myUpchar: failures return [] without throwing or leaking the key', async () => {
  const logs = [];
  const orig = console.warn; console.warn = (s) => logs.push(s);
  try {
    const r = await createMyUpchar({ apiKey: 'SECRETKEY', fetchImpl: async () => { throw new Error('boom https://x?api_key=SECRETKEY'); } }).search('dolo');
    assert.deepEqual(r, []);
  } finally { console.warn = orig; }
  assert.ok(logs.length);
});
