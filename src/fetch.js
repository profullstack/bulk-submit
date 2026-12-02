/**
 * Page fetching for the pipeline: the local polite, SSRF-safe fetcher from
 * @profullstack/scraper-daemon (per-host gate, robots.txt, every redirect hop
 * re-checked against private addresses, 10 s budget, size cap), with the
 * c0mpute network's crawl.fetch in front of it or behind it.
 *
 *   c0mpute: 'first'    c0mpute, then local when the network cannot fetch
 *   c0mpute: 'fallback' local, then c0mpute when the site blocks or times out on us
 *   c0mpute: 'off'
 *
 * Default: 'first' with a bridge configured, 'fallback' with only the CLI,
 * 'off' when neither is. The SSRF check always runs locally first.
 */
import { createFetcher, FetchError, hostGate } from '@profullstack/scraper-daemon';
import { createC0mpute } from './c0mpute.js';

export const DEFAULT_USER_AGENT = 'Mozilla/5.0 (compatible; bulk-submit/0.1; +https://github.com/profullstack/bulk-submit)';

export { FetchError };

/** Will trying again later plausibly help? */
export function isTransient(err) {
  if (!err) return false;
  if (err.transient === true) return true;
  if (err.transient === false) return false;
  if (err.code === 'timeout') return true;
  if (err.code === 'network') return err.dnsCode !== 'ENOTFOUND' && err.causeCode !== 'ENOTFOUND' && !/certificate|CERT_|SSL|TLS|ERR_TLS/i.test(`${err.causeCode ?? ''} ${err.message}`);
  if (err.code === 'status') return err.status === 429 || err.status === 408 || (err.status >= 500 && err.status <= 504);
  return false;
}

function headersObject(h) {
  const out = {};
  if (!h) return out;
  if (typeof h.forEach === 'function') h.forEach((v, k) => (out[k.toLowerCase()] = v));
  else for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = String(v);
  return out;
}

/**
 * @param {object} [opts]
 * @param {string} [opts.userAgent]
 * @param {number} [opts.timeoutMs]          per page, all hops (default 15 s)
 * @param {number} [opts.maxBytes]           default 2 MB
 * @param {number} [opts.hostDelayMs]        politeness between requests to one host (default 1000)
 * @param {boolean} [opts.robots]            honour robots.txt (default true)
 * @param {'first'|'fallback'|'off'} [opts.c0mputeMode]
 * @param {object} [opts.c0mpute]            options for createC0mpute, or an instance
 * @param {boolean} [opts.allowPrivate]      tests only
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {Function} [opts.lookup]           DNS lookup override (tests)
 */
export function createPageFetcher(opts = {}) {
  const userAgent = opts.userAgent ?? DEFAULT_USER_AGENT;
  const local = createFetcher({
    userAgent,
    timeoutMs: opts.timeoutMs ?? 15_000,
    maxBytes: opts.maxBytes ?? 2_000_000,
    robots: opts.robots ?? true,
    allowPrivate: opts.allowPrivate ?? false,
    gate: opts.gate ?? hostGate({ concurrency: 1, delayMs: opts.hostDelayMs ?? 1000 }),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.lookup ? { lookup: opts.lookup } : {}),
  });
  const net = opts.c0mpute && typeof opts.c0mpute.fetchPage === 'function' ? opts.c0mpute : createC0mpute(opts.c0mpute ?? {});
  const mode = opts.c0mputeMode ?? (net.transport === 'bridge' ? 'first' : net.transport === 'cli' ? 'fallback' : 'off');

  async function viaLocal(url, accept) {
    const r = await local.text(url, { accept });
    return { url: r.url, status: r.status, headers: headersObject(r.headers), text: r.text, via: 'local' };
  }

  async function viaNet(url) {
    if (!(await net.supports('crawl.fetch'))) throw new FetchError('network', 'c0mpute crawl.fetch unavailable');
    const r = await net.fetchPage(url);
    if (r.status >= 400) throw new FetchError('status', `${r.status} from ${r.url} (via c0mpute)`, { status: r.status, url: r.url });
    return r;
  }

  /** Should a local failure be retried through the network? Blocks and timeouts, not dead hosts or robots. */
  const worthNet = (err) => err?.code === 'timeout' || (err?.code === 'status' && [403, 429, 503].includes(err.status)) || (err?.code === 'network' && err.dnsCode !== 'ENOTFOUND');

  return {
    userAgent,
    c0mpute: net,
    mode,
    /** SSRF guard: throws FetchError('blocked') for private targets, ('network') for no DNS. */
    check: (url) => local.check(url),
    robotsAllowed: (url) => local.allowed(url),

    /** An HTML page: { url (final), status, headers, text, via }. Throws FetchError. */
    async page(url, { accept = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' } = {}) {
      await local.check(url);
      if (mode === 'first') {
        try {
          return await viaNet(url);
        } catch (err) {
          if (err?.code === 'status' && err.status < 500 && err.status !== 429) throw err;
          return viaLocal(url, accept);
        }
      }
      try {
        return await viaLocal(url, accept);
      } catch (err) {
        if (mode === 'fallback' && net.configured && worthNet(err)) {
          try {
            return await viaNet(url);
          } catch {
            throw err;
          }
        }
        throw err;
      }
    },

    /** Small JSON documents (manifests): always local, robots-aware. */
    async json(url) {
      await local.check(url);
      return local.json(url);
    },

    /** HEAD-ish probe for an asset: does it answer 2xx with an image type? Local only. */
    async probe(url) {
      try {
        await local.check(url);
        const r = await local.text(url, { accept: 'image/*,*/*;q=0.5' });
        return { ok: true, type: r.headers.get?.('content-type') ?? null, url: r.url };
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    },
  };
}
