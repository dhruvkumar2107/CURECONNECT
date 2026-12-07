// myUpchar medicine search (server-side, so the API key never reaches the browser).
// Mirrors what the main site does: results are cached in the shared `medicines` collection as `myupchar-<id>`
// so Radar, Passport, Mission and Family can use them like any catalogue entry.

const ENDPOINT = 'https://www.myupchar.com/api/medicine/search';
const TTL_MS = 10 * 60 * 1000;

export function createMyUpchar({ apiKey, fetchImpl = fetch, now = () => Date.now() }) {
  const cache = new Map();
  return {
    configured: !!apiKey,

    /** @returns {Promise<object[]>} catalogue-shaped medicines; [] when unconfigured, too short, or on any failure. */
    async search(q) {
      const query = String(q || '').trim();
      if (!apiKey || query.length < 3) return [];
      const key = query.toLowerCase();
      const hit = cache.get(key);
      if (hit && hit.exp > now()) return hit.value;
      try {
        const res = await fetchImpl(`${ENDPOINT}?api_key=${encodeURIComponent(apiKey)}&name=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(6000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        const list = body?.status === 'OK' && Array.isArray(body.data) ? body.data : [];
        const value = list
          .filter((it) => it?.product_id && it?.name)
          .slice(0, 20)
          .map((it) => ({
            id: `myupchar-${it.product_id}`,
            name: String(it.name),
            genericName: it.manufacturer?.name ? String(it.manufacturer.name) : '',
            category: 'Online Pharmacy',
            description: it.form ? String(it.form) : 'Listed on myUpchar.',
            price: Number(it.price?.final_price ?? it.price?.mrp) || null,
            source: 'myupchar',
          }));
        cache.set(key, { value, exp: now() + TTL_MS });
        return value;
      } catch (err) {
        console.warn(`[care] myUpchar search failed: ${String(err?.message || err).slice(0, 120)}`); // never log the URL (it holds the key)
        return [];
      }
    },
  };
}
