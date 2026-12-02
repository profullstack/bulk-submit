/**
 * Screenshots through a chain of providers, first success wins per size:
 *
 *   1. c0mpute `crawl.screenshot` (used only once the network reports it runs it)
 *   2. TronBrowser's public relay (tronbrowser.dev/mcp/tron screenshot_page:
 *      ungoogled-chromium, 1280x900 viewport PNG, keyless, ~30/min per caller)
 *   3. local Playwright, when `playwright` or `playwright-core` is installed
 *
 * Two sizes are asked for: desktop (1440x900) and og (1200x630). A provider
 * that cannot do a size (TronBrowser has one fixed viewport) is skipped for it.
 */
import { createC0mpute } from './c0mpute.js';

export const SIZES = { desktop: { width: 1440, height: 900 }, og: { width: 1200, height: 630 } };

/** @param {ReturnType<typeof createC0mpute>} [net] */
export function c0mputeScreenshots(net = createC0mpute()) {
  return {
    name: 'c0mpute',
    sizes: ['desktop', 'og'],
    async available() {
      return net.configured && (await net.supports('crawl.screenshot'));
    },
    shoot: (url, size) => net.screenshot(url, SIZES[size]),
  };
}

/**
 * @param {object} [opts]
 * @param {string} [opts.endpoint]  default https://tronbrowser.dev/mcp/tron (TRONBROWSER_MCP_URL)
 * @param {number} [opts.minGapMs]  spacing between calls from this process (default 2100: the relay allows 30/min)
 */
export function tronbrowserScreenshots(opts = {}) {
  const endpoint = opts.endpoint ?? process.env.TRONBROWSER_MCP_URL ?? 'https://tronbrowser.dev/mcp/tron';
  const minGapMs = opts.minGapMs ?? 2100;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  let next = 0;
  let id = 0;
  return {
    name: 'tronbrowser',
    sizes: ['desktop'],
    async available() {
      return true;
    },
    async shoot(url) {
      const wait = next - Date.now();
      next = Math.max(Date.now(), next) + minGapMs;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'screenshot_page', arguments: { url } } }),
        signal: AbortSignal.timeout(60_000),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.error) throw Object.assign(new Error(`tronbrowser: ${j.error?.message ?? res.status}`), { transient: res.status === 429 || res.status >= 500 });
      if (j.result?.isError) throw new Error(`tronbrowser: ${j.result.content?.[0]?.text ?? 'screenshot failed'}`);
      const img = j.result?.content?.find((c) => c.type === 'image');
      if (!img?.data) throw new Error('tronbrowser: no image in the answer');
      return { bytes: Uint8Array.from(Buffer.from(img.data, 'base64')), mime: img.mimeType ?? 'image/png', width: 1280, height: 900, via: 'tronbrowser' };
    },
  };
}

/** Local Playwright Chromium, if installed. One browser per process, a fresh context per shot. */
export function playwrightScreenshots(opts = {}) {
  let browserP = null;
  let mod;
  let broken = null;
  const load = async () => {
    if (mod !== undefined) return mod;
    for (const name of ['playwright', 'playwright-core']) {
      try {
        mod = await import(name);
        return mod;
      } catch {
        /* not installed */
      }
    }
    mod = null;
    return mod;
  };
  return {
    name: 'playwright',
    sizes: ['desktop', 'og'],
    async available() {
      return !broken && Boolean(await load());
    },
    async shoot(url, size) {
      const pw = await load();
      if (!pw) throw new Error('playwright is not installed');
      if (broken) throw broken;
      if (!browserP) {
        browserP = pw.chromium.launch({ headless: true, ...(opts.launch ?? {}) });
        // A missing browser binary will not fix itself: stop offering this provider.
        browserP.catch((err) => {
          broken = new Error(`playwright cannot launch Chromium: ${String(err?.message ?? err).split('\n')[0]}`);
          browserP = null;
        });
      }
      let browser;
      try {
        browser = await browserP;
      } catch {
        throw broken ?? new Error('playwright launch failed');
      }
      const { width, height } = SIZES[size];
      const ctx = await browser.newContext({ viewport: { width, height }, userAgent: opts.userAgent, javaScriptEnabled: true });
      try {
        const page = await ctx.newPage();
        await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
        await page.waitForTimeout(800);
        const bytes = await page.screenshot({ type: 'png' });
        return { bytes: new Uint8Array(bytes), mime: 'image/png', width, height, via: 'playwright' };
      } finally {
        await ctx.close().catch(() => {});
      }
    },
    async close() {
      if (browserP) await (await browserP).close().catch(() => {});
      browserP = null;
    },
  };
}

/**
 * @param {object} [opts]
 * @param {Array} [opts.providers]  default [c0mpute, tronbrowser, playwright]
 * @param {Array<'desktop'|'og'>} [opts.sizes]
 */
export function createScreenshotter(opts = {}) {
  const providers = opts.providers ?? [c0mputeScreenshots(opts.c0mpute), tronbrowserScreenshots(opts.tronbrowser), playwrightScreenshots(opts.playwright)];
  const sizes = opts.sizes ?? ['desktop', 'og'];
  return {
    providers,
    /** { desktop?: Shot, og?: Shot, errors: string[] }. Never throws. */
    async capture(url) {
      const out = { errors: [] };
      for (const size of sizes) {
        for (const p of providers) {
          if (!p.sizes.includes(size)) continue;
          let ok = false;
          try {
            ok = await p.available();
          } catch {
            ok = false;
          }
          if (!ok) continue;
          try {
            out[size] = await p.shoot(url, size);
            break;
          } catch (err) {
            out.errors.push(`${p.name} ${size}: ${err?.message ?? err}`);
          }
        }
      }
      return out;
    },
    async close() {
      for (const p of providers) await p.close?.();
    },
  };
}
