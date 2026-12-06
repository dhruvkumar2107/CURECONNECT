import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGroqService, toGroqMessages } from '../groq.mjs';

const sse = (...lines) => new Response(new ReadableStream({ start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(l)); c.close(); } }), { status: 200 });
const make = (fetchImpl) => createGroqService({ apiKey: 'test-key', model: 'm', visionModel: 'v', fetchImpl });

describe('groq adapter', () => {
  it('converts Gemini-style contents and picks the vision model for images', () => {
    const { messages, usesImage } = toGroqMessages('sys', [
      { role: 'user', parts: [{ text: 'hi' }] }, { role: 'model', parts: [{ text: 'hello' }] },
      { role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: 'QUJD' } }, { text: 'read' }] },
    ]);
    assert.equal(messages[0].role, 'system');
    assert.equal(messages[2].role, 'assistant');
    assert.equal(usesImage, true);
    assert.equal(messages[3].content[0].image_url.url, 'data:image/png;base64,QUJD');
  });

  it('refuses PDFs with a clear message instead of guessing', () => {
    assert.throws(() => toGroqMessages('', [{ role: 'user', parts: [{ inlineData: { mimeType: 'application/pdf', data: 'x' } }] }]), (e) => e.code === 'unsupported_file' && e.status === 415);
  });

  it('streams text and sends the bearer key (never logged)', async () => {
    let seen;
    const g = make(async (url, init) => { seen = { url, auth: init.headers.authorization, body: JSON.parse(init.body) }; return sse('data: {"choices":[{"delta":{"content":"Hel"}}]}\n', 'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n', 'data: [DONE]\n'); });
    let out = '';
    for await (const t of g.streamText({ systemInstruction: 's', contents: [{ role: 'user', parts: [{ text: 'q' }] }] })) out += t;
    assert.equal(out, 'Hello');
    assert.equal(seen.auth, 'Bearer test-key');
    assert.equal(seen.body.stream, true);
    assert.equal(seen.body.model, 'm');
  });

  it('parses JSON mode output and rejects garbage', async () => {
    const ok = make(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"a":1}' }, finish_reason: 'stop' }] })));
    assert.deepEqual(await ok.generateJson({ contents: [{ role: 'user', parts: [{ text: 'x' }] }], schema: {} }), { a: 1 });
    const bad = make(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'nope' }, finish_reason: 'stop' }] })));
    await assert.rejects(bad.generateJson({ contents: [{ role: 'user', parts: [{ text: 'x' }] }], schema: {} }), (e) => e.code === 'invalid_provider_response');
  });

  it('maps provider errors to safe messages', async () => {
    for (const [status, code] of [[401, 'invalid_api_key'], [429, 'quota_exceeded'], [503, 'provider_unavailable']]) {
      const g = make(async () => new Response('secret provider body', { status }));
      await assert.rejects(async () => { for await (const _ of g.streamText({ contents: [{ role: 'user', parts: [{ text: 'q' }] }] })); }, (e) => e.code === code && !/secret/.test(e.message));
    }
  });

  it('reports not_configured without a key', async () => {
    const g = createGroqService({ apiKey: '', model: 'm', visionModel: 'v' });
    assert.equal(g.configured, false);
    assert.equal((await g.status()).state, 'not_configured');
  });
});
