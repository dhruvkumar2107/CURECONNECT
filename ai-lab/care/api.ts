// Client for /api/ai-lab/care. The browser never talks to Firebase, Firestore or any third party directly.

const BASE = '/api/ai-lab/care';
const HEADERS = { 'x-ai-lab': '1' };

export class CareError extends Error {
  constructor(public code: string, message: string, public status = 0) {
    super(message);
  }
}

async function parse(res: Response): Promise<never> {
  // 401 "unauthorized" = the invitation gate session ended; the server shows the access-code page on reload.
  let code = 'http_error';
  let message = `The server responded with an error (${res.status}). Please try again.`;
  try {
    const body = await res.json();
    if (body?.error) {
      code = body.error.code;
      message = body.error.message;
    }
  } catch { /* non-JSON error page from a proxy */ }
  if (res.status === 401 && code === 'unauthorized') window.setTimeout(() => window.location.reload(), 1500);
  if (res.status === 401 && code === 'login_required') window.dispatchEvent(new CustomEvent('care:login-required'));
  throw new CareError(code, message, res.status);
}

const offline = (err: unknown): never => {
  if (err instanceof CareError) throw err;
  if (err instanceof DOMException && err.name === 'AbortError') throw new CareError('cancelled', 'Cancelled.');
  throw new CareError('offline', 'Could not reach CureConnect. Check your connection and try again.');
};

async function call<T>(method: string, path: string, body?: unknown, init: { headers?: Record<string, string>; signal?: AbortSignal; raw?: BodyInit } = {}): Promise<T> {
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'same-origin',
      headers: { ...HEADERS, ...(body !== undefined && !init.raw ? { 'content-type': 'application/json' } : {}), ...init.headers },
      body: init.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: init.signal,
    });
    if (!res.ok) return await parse(res);
    return (await res.json()) as T;
  } catch (err) {
    return offline(err);
  }
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => call<T>('GET', path, undefined, { signal }),
  post: <T>(path: string, body: unknown = {}) => call<T>('POST', path, body),
  put: <T>(path: string, body: unknown) => call<T>('PUT', path, body),
  del: <T>(path: string) => call<T>('DELETE', path),
  /** Uploads a file as the raw request body; metadata travels in (URI-encoded) headers. */
  upload: <T>(path: string, file: File, meta: Record<string, string | undefined> = {}) =>
    call<T>('POST', path, undefined, {
      raw: file,
      headers: {
        'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name),
        ...Object.fromEntries(Object.entries(meta).filter(([, v]) => v).map(([k, v]) => [k, encodeURIComponent(v as string)])),
      },
    }),
  /** Downloads a protected file and opens/saves it through a temporary blob URL. */
  async download(path: string, fallbackName = 'document') {
    try {
      const res = await fetch(`${BASE}${path}`, { credentials: 'same-origin', headers: HEADERS });
      if (!res.ok) await parse(res);
      const blob = await res.blob();
      const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err) {
      offline(err);
    }
  },
};

export const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const errorText = (err: unknown) => (err instanceof CareError ? err.message : 'Something went wrong. Please try again.');
