/**
 * The c0mpute network as a fetcher and (when it ships) a screenshotter.
 *
 * Two transports, both optional:
 *   - a buyer bridge (`c0mpute jobs serve`): POST {url}/v1/jobs with a bearer
 *     token. Set C0MPUTE_JOBS_URL + C0MPUTE_JOBS_TOKEN. Fast, 32 jobs in flight.
 *   - the CLI (`c0mpute crawl fetch <url>`): one libp2p session per call, slower,
 *     no setup beyond the binary. Opt in with C0MPUTE_CRAWL_CLI=1 (or `cli: true`).
 *
 * Feature check: the bridge's GET /healthz lists the workloads this build runs
 * (`crawl.fetch` today, `crawl.screenshot` once it lands); the CLI is asked via
 * `c0mpute crawl --help`. Nothing here assumes a workload exists until asked.
 */
import { execFile } from 'node:child_process';

const env = typeof process !== 'undefined' ? process.env : {};

export class C0mputeError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'C0mputeError';
    Object.assign(this, extra);
  }
}

/**
 * @param {object} [opts]
 * @param {string} [opts.url]       bridge base URL (C0MPUTE_JOBS_URL)
 * @param {string} [opts.token]     bridge token (C0MPUTE_JOBS_TOKEN)
 * @param {boolean} [opts.cli]      use the `c0mpute` CLI when there is no bridge (C0MPUTE_CRAWL_CLI=1)
 * @param {string} [opts.bin]       CLI path (C0MPUTE_BIN, default `c0mpute`)
 * @param {number} [opts.maxPrice]  USD per job (C0MPUTE_MAX_PRICE, default 0.01)
 * @param {number} [opts.timeoutMs] whole job, auction included (default 45 s)
 * @param {typeof fetch} [opts.fetchImpl]
 */
export function createC0mpute(opts = {}) {
  const url = (opts.url ?? env.C0MPUTE_JOBS_URL ?? '').replace(/\/$/, '');
  const token = opts.token ?? env.C0MPUTE_JOBS_TOKEN ?? '';
  const cli = opts.cli ?? /^(1|true|yes|on)$/i.test(env.C0MPUTE_CRAWL_CLI ?? '');
  const bin = opts.bin ?? env.C0MPUTE_BIN ?? 'c0mpute';
  const maxPrice = Number(opts.maxPrice ?? env.C0MPUTE_MAX_PRICE ?? 0.01);
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const bridge = Boolean(url && token);
  let workloads = null;
  let workloadsAt = 0;

  /** Workloads this transport can run, cached 10 minutes. */
  async function available() {
    if (workloads && Date.now() - workloadsAt < 600_000) return workloads;
    let list = [];
    if (bridge) {
      try {
        const res = await fetchImpl(`${url}/healthz`, { signal: AbortSignal.timeout(5000) });
        const j = await res.json();
        list = Array.isArray(j.workloads) ? j.workloads : [];
      } catch {
        list = [];
      }
    } else if (cli) {
      const help = await run(['crawl', '--help'], 10_000).catch(() => '');
      if (/\bfetch\b/.test(help)) list.push('crawl.fetch');
      if (/\bscreenshot\b/.test(help)) list.push('crawl.screenshot');
    }
    workloads = list;
    workloadsAt = Date.now();
    return list;
  }

  function run(args, ms) {
    return new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: ms, maxBuffer: 32 * 1024 * 1024, env: { ...env, RUST_LOG: env.RUST_LOG ?? 'error', NO_COLOR: '1' } }, (err, stdout) => {
        if (err && !stdout) return reject(new C0mputeError(`c0mpute CLI: ${err.message.split('\n')[0]}`, { transient: true }));
        resolve(String(stdout));
      });
    });
  }

  /** Run one job, returning its `result` ({ok, output, error}) plus who ran it. */
  async function job(workload, spec) {
    if (bridge) {
      const res = await fetchImpl(`${url}/v1/jobs`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ workload, spec, max_price: maxPrice, timeout_ms: timeoutMs }),
        signal: AbortSignal.timeout(timeoutMs + 5000),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new C0mputeError(`c0mpute ${workload}: ${j.error ?? res.status}${j.detail ? `: ${j.detail}` : ''}`, { transient: res.status >= 500 || res.status === 429 || j.error === 'no_bids' });
      return { ...(j.result ?? {}), worker: j.worker, price: j.price, blobUrl: (id) => `${url}/v1/blobs/${encodeURIComponent(id)}` };
    }
    if (cli) {
      const [, cmd] = workload.split('.');
      const out = await run(['crawl', cmd, spec.url, '--max-price', String(maxPrice)], timeoutMs);
      let j;
      try {
        j = JSON.parse(out.slice(out.indexOf('{')));
      } catch {
        throw new C0mputeError(`c0mpute CLI: unreadable output`, { transient: true });
      }
      return { ...(j.result ?? {}), worker: j.worker, price: j.price };
    }
    throw new C0mputeError('c0mpute is not configured (set C0MPUTE_JOBS_URL + C0MPUTE_JOBS_TOKEN, or C0MPUTE_CRAWL_CLI=1)');
  }

  return {
    name: 'c0mpute',
    configured: bridge || cli,
    transport: bridge ? 'bridge' : cli ? 'cli' : null,
    available,
    async supports(workload) {
      return (await available()).includes(workload);
    },

    /** crawl.fetch: { url, status, headers, text, via }. Throws C0mputeError when the worker could not fetch. */
    async fetchPage(pageUrl, { timeoutMs: t = 20_000 } = {}) {
      const r = await job('crawl.fetch', { v: 1, url: pageUrl, timeout_ms: Math.min(t, 30_000) });
      if (!r.ok) throw new C0mputeError(`c0mpute worker: ${r.error ?? 'fetch failed'}`, { transient: !/robots|private|refus/i.test(String(r.error)) });
      const o = r.output ?? {};
      const body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body ?? '');
      return { url: o.url ?? pageUrl, status: o.status, headers: lower(o.headers), text: body, via: `c0mpute:${(r.worker ?? '').slice(-8)}` };
    },

    /**
     * crawl.screenshot (being built in profullstack/c0mpute). Spec sent:
     * { v: 1, url, width, height, full_page: false, format: 'png', timeout_ms }.
     * Output read from any of: image | data | png | body (base64), or blob (an id
     * fetched from the bridge's /v1/blobs/:id).
     */
    async screenshot(pageUrl, { width = 1440, height = 900 } = {}) {
      const r = await job('crawl.screenshot', { v: 1, url: pageUrl, width, height, full_page: false, format: 'png', timeout_ms: 30_000 });
      if (!r.ok) throw new C0mputeError(`c0mpute worker: ${r.error ?? 'screenshot failed'}`, { transient: true });
      const o = r.output ?? {};
      const b64 = o.image ?? o.data ?? o.png ?? (typeof o.body === 'string' ? o.body : null);
      let bytes = null;
      if (typeof b64 === 'string') bytes = Uint8Array.from(Buffer.from(b64.replace(/^data:[^,]+,/, ''), 'base64'));
      else if (o.blob && r.blobUrl) {
        const res = await fetchImpl(r.blobUrl(o.blob), { headers: { authorization: `Bearer ${token}` } });
        if (!res.ok) throw new C0mputeError(`c0mpute blob ${o.blob}: ${res.status}`, { transient: true });
        bytes = new Uint8Array(await res.arrayBuffer());
      }
      if (!bytes?.length) throw new C0mputeError('c0mpute screenshot: empty output', { transient: true });
      return { bytes, mime: o.mime ?? o.content_type ?? 'image/png', width: o.width ?? width, height: o.height ?? height, via: `c0mpute:${(r.worker ?? '').slice(-8)}` };
    },
  };
}

function lower(h) {
  const out = {};
  for (const [k, v] of Object.entries(h ?? {})) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
  return out;
}
