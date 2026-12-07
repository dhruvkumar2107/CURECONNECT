// Groq communication (OpenAI-compatible chat completions). Drop-in alternative to ./gemini.mjs:
// same interface (streamText / generateJson / status / model / configured), stateless, nothing stored.
//
// Capability notes (honest limits):
//  - Images (PNG/JPEG/WebP) are read with a Groq vision model. PDFs cannot be read by Groq: they are
//    refused with a clear message rather than silently analysed badly.
//  - JSON output uses JSON mode with the schema described in the prompt, then the server's own
//    normalisers validate it, exactly as for Gemini.

import { AiError } from './gemini.mjs';

const ENDPOINT = 'https://api.groq.com/openai/v1';

/** Converts Gemini-style `contents` into OpenAI-style messages. */
export function toGroqMessages(systemInstruction, contents) {
  const messages = [];
  if (systemInstruction) messages.push({ role: 'system', content: systemInstruction });
  let usesImage = false;
  for (const c of contents) {
    const role = c.role === 'model' ? 'assistant' : 'user';
    const parts = [];
    for (const p of c.parts ?? []) {
      if (typeof p.text === 'string') parts.push({ type: 'text', text: p.text });
      else if (p.inlineData) {
        const { mimeType, data } = p.inlineData;
        if (!/^image\/(png|jpeg|webp)$/.test(mimeType)) {
          throw new AiError('unsupported_file', 'This AI provider can read photos (PNG, JPG, WebP) but not PDFs. Please upload a photo or screenshot of the document instead.', 415);
        }
        usesImage = true;
        parts.push({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${data}` } });
      }
    }
    const textOnly = parts.every((p) => p.type === 'text');
    messages.push({ role, content: textOnly ? parts.map((p) => p.text).join('\n') : parts });
  }
  return { messages, usesImage };
}

export function toGroqError(err, signal) {
  if (err instanceof AiError) return err;
  if (signal?.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    const reason = signal?.reason;
    if (reason?.name === 'TimeoutError' || err?.name === 'TimeoutError') return new AiError('timeout', 'The AI service took too long to respond. Please try again.', 504);
    return new AiError('cancelled', 'The request was cancelled.', 499);
  }
  console.warn(`[ai] Groq request failed: status=${err?.status ?? 'n/a'} name=${err?.name ?? 'Error'}`);
  const s = err?.status;
  if (s === 401 || s === 403) return new AiError('invalid_api_key', 'The Groq API key was rejected. The site owner needs to check it.', 503);
  if (s === 404) return new AiError('model_unavailable', 'The configured Groq model is not available.', 503);
  if (s === 429) return new AiError('quota_exceeded', 'The AI usage quota has been reached. Please try again later.', 429);
  if (s === 413) return new AiError('provider_rejected', 'That file is too large for the AI service. Try a smaller photo.', 413);
  if (s === 400 || s === 422) return new AiError('provider_rejected', 'The AI service could not process this request.', 400);
  if (s >= 500) return new AiError('provider_unavailable', `The AI service is temporarily unavailable (provider error ${s}). Please try again shortly.`, 503);
  return new AiError('network_error', 'Could not reach the AI service. Please try again.', 503);
}

export function createGroqService({ apiKey, model, visionModel, fetchImpl = fetch }) {
  let statusCache = { at: 0, value: null };

  const requireKey = () => {
    if (!apiKey) throw new AiError('not_configured', 'The AI service is not configured yet (missing GROQ_API_KEY).', 503);
  };

  async function post(body, signal) {
    let res;
    try {
      res = await fetchImpl(`${ENDPOINT}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      throw toGroqError(err, signal);
    }
    if (!res.ok) {
      await res.text().catch(() => '');
      throw toGroqError({ status: res.status }, signal);
    }
    return res;
  }

  return {
    model,
    providerName: 'Groq',
    configured: Boolean(apiKey),

    async *streamText({ systemInstruction, contents, maxOutputTokens = 4096, signal }) {
      requireKey();
      const { messages, usesImage } = toGroqMessages(systemInstruction, contents);
      const res = await post({ model: usesImage ? visionModel : model, messages, max_tokens: maxOutputTokens, temperature: 0.4, stream: true }, signal);
      let finishReason;
      let buf = '';
      const decoder = new TextDecoder();
      try {
        for await (const chunk of res.body) {
          buf += decoder.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') return { finishReason };
            let j;
            try { j = JSON.parse(data); } catch { continue; }
            const choice = j.choices?.[0];
            if (choice?.finish_reason) finishReason = choice.finish_reason === 'stop' ? 'STOP' : choice.finish_reason === 'length' ? 'MAX_TOKENS' : choice.finish_reason;
            const text = choice?.delta?.content;
            if (text) yield text;
          }
        }
      } catch (err) {
        throw toGroqError(err, signal);
      }
      return { finishReason };
    },

    async generateJson({ systemInstruction, contents, schema, maxOutputTokens = 8192, signal }) {
      requireKey();
      const instruction = `${systemInstruction ?? ''}\n\nRespond with a single valid JSON object only (no markdown, no commentary) that conforms to this JSON Schema:\n${JSON.stringify(schema)}`;
      const { messages, usesImage } = toGroqMessages(instruction, contents);
      const res = await post({ model: usesImage ? visionModel : model, messages, max_tokens: Math.min(maxOutputTokens, 8192), temperature: 0.1, response_format: { type: 'json_object' } }, signal);
      const j = await res.json().catch(() => null);
      const choice = j?.choices?.[0];
      if (choice?.finish_reason === 'length') throw new AiError('output_truncated', 'The analysis was too long to complete. Try a shorter document or fewer pages.', 502);
      try {
        return JSON.parse(choice?.message?.content ?? '');
      } catch {
        throw new AiError('invalid_provider_response', 'The AI service returned an unreadable response. Please try again.', 502);
      }
    },

    async status() {
      if (!apiKey) return { state: 'not_configured', model };
      if (statusCache.value && Date.now() - statusCache.at < 5 * 60 * 1000) return statusCache.value;
      let value;
      try {
        // A real (tiny) completion, so "online" means chat will actually work (model ids contain "/", so /models/{id} is unreliable).
        const res = await fetchImpl(`${ENDPOINT}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16 }), signal: AbortSignal.timeout(10000) });
        value = { state: res.ok ? 'online' : toGroqError({ status: res.status }).code, model };
      } catch (err) {
        const e = toGroqError(err);
        value = { state: e.code === 'network_error' || e.code === 'timeout' ? 'unreachable' : e.code, model };
      }
      statusCache = { at: Date.now(), value };
      return value;
    },
  };
}
