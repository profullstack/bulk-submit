/**
 * IndexNow: tell Bing and Yandex (and through them Seznam, Naver, Yep) that a
 * listing page exists. Never Google Search Console (house rule). The key file
 * must be served by the site at https://<host>/<key>.txt (or keyLocation).
 */
export const INDEXNOW_ENDPOINTS = ['https://www.bing.com/indexnow', 'https://yandex.com/indexnow'];

/**
 * @param {{ key: string, keyLocation?: string, endpoints?: string[], fetchImpl?: typeof fetch }} cfg
 * @param {string[]} urls  listing URLs, all on one host
 * @returns {Promise<{ endpoint: string, ok: boolean, status: number|null, error?: string }[]>}
 */
export async function pingIndexNow(cfg, urls) {
  const list = urls.filter(Boolean);
  if (!cfg?.key || !list.length) return [];
  const host = new URL(list[0]).host;
  const body = JSON.stringify({ host, key: cfg.key, ...(cfg.keyLocation ? { keyLocation: cfg.keyLocation } : {}), urlList: list });
  const fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
  return Promise.all(
    (cfg.endpoints ?? INDEXNOW_ENDPOINTS).map(async (endpoint) => {
      try {
        const res = await fetchImpl(endpoint, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body, signal: AbortSignal.timeout(15_000) });
        res.body?.cancel?.().catch?.(() => {});
        // 200 and 202 both mean accepted.
        return { endpoint, ok: res.status === 200 || res.status === 202, status: res.status };
      } catch (err) {
        return { endpoint, ok: false, status: null, error: err?.message ?? String(err) };
      }
    }),
  );
}
