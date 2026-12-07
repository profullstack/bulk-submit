/**
 * The HTTP surface, web-standard (Request in, Response out), so one handler
 * serves Hono, Next.js route handlers, Bun.serve, Deno and Workers.
 *
 *   POST {base}            submit: JSON { domains } | text/plain | form field `domains`
 *   GET  {base}/{batchId}  status JSON; with Accept: text/event-stream (or ?stream=1) an SSE feed
 *   GET  {base}            the paste page (HTML), unless `page: false`
 *
 * The guided one-site flow (Website, Screenshot, Review, Badge, Live):
 *   GET  {base}/guided            the guided page (HTML), unless `guided: false`
 *   POST {base}                   with `review: true`: the listing waits for its submitter before publish
 *   POST {base}/{batchId}/review  JSON edits (or {}): publish the held listing
 *   POST {base}/{batchId}/badge   look for the backlink badge on the submitter's homepage
 *   GET  {base}/{batchId}/shot    the screenshot, when the adapter has no saveImage
 *   POST {base}/{batchId}/withdraw  cancel a submission that has not been published
 */
import { LimitError } from './core.js';
import { renderPage } from './ui.js';
import { renderGuidedPage } from './guided.js';

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

/** The caller's IP from the usual proxy headers (first hop of X-Forwarded-For). */
/**
 * The client IP for rate limits. Only headers our own proxy sets can be trusted:
 * a client can send CF-Connecting-IP or a leading X-Forwarded-For entry itself.
 * Default: X-Real-IP (set and overwritten by Caddy/nginx), else the LAST
 * X-Forwarded-For entry (appended by the nearest proxy). Behind Cloudflare or Fly,
 * pass ipHeader: 'cf-connecting-ip' / 'fly-client-ip' explicitly.
 */
export function clientIp(request, ipHeader) {
  const h = request.headers;
  if (ipHeader) return h.get(ipHeader)?.split(',')[0].trim() || null;
  const xff = h.get('x-forwarded-for');
  return h.get('x-real-ip')?.trim() || (xff ? xff.split(',').map((s) => s.trim()).filter(Boolean).pop() : null) || null;
}

const truthy = (v) => v === true || v === 1 || /^(1|true|yes|on)$/i.test(String(v ?? ''));

/** The pasted list, and whether the submitter asked to review before publish (`review`, or one `url`). */
async function readBlob(request) {
  const type = request.headers.get('content-type') ?? '';
  if (/application\/json/i.test(type)) {
    const body = await request.json().catch(() => null);
    if (body == null) return { blob: null };
    if (typeof body === 'string' || Array.isArray(body)) return { blob: body };
    return { blob: body.domains ?? body.urls ?? body.url ?? body.list ?? body.text ?? body.sites ?? null, review: truthy(body.review) };
  }
  if (/form/i.test(type)) {
    const form = await request.formData().catch(() => null);
    const v = form?.get('domains') ?? form?.get('url') ?? form?.get('list');
    const review = truthy(form?.get('review'));
    if (v && typeof v === 'object' && typeof v.text === 'function') return { blob: await v.text(), review };
    return { blob: v ?? null, review };
  }
  return { blob: await request.text() };
}

const limitAnswer = (err) =>
  json({ error: { 429: 'rate_limited', 401: 'unauthorized', 404: 'not_found', 409: 'conflict', 502: 'bad_gateway' }[err.status] ?? 'bad_request', detail: err.message, ...(err.rejected ? { rejected: err.rejected.slice(0, 200) } : {}) }, err.status, err.retryAfter ? { 'retry-after': String(err.retryAfter) } : {});

/**
 * @param {ReturnType<import('./core.js').createBulkSubmit>} bulk
 * @param {object} [opts]
 * @param {string} [opts.basePath]  default /api/submit/bulk
 * @param {(req: Request) => Promise<{account?: string|null, ip?: string|null}|null>|{account?: string|null, ip?: string|null}|null} [opts.identify]
 *        who is submitting; return null to refuse (401). Default: anonymous, by IP.
 * @param {boolean} [opts.worker]   start the worker loop in this process on first request (default true)
 * @param {boolean|object} [opts.page]  serve the paste page at GET {base}; an object is passed to renderPage
 * @param {number} [opts.maxBodyBytes]  default 2 MB
 * @param {number} [opts.streamPollMs]  default 1000
 */
/** The origin clients reach us on: an explicit option, else the proxy's forwarded headers, else the request. */
function publicOrigin(request, url, configured) {
  if (configured) return String(configured).replace(/\/$/, '');
  const h = (n) => request.headers.get(n)?.split(',')[0].trim();
  const proto = h('x-forwarded-proto');
  const host = h('x-forwarded-host') ?? url.host;
  return /^https?$/.test(proto ?? '') ? `${proto}://${host}` : url.origin;
}

export function createHandler(bulk, opts = {}) {
  const base = (opts.basePath ?? '/api/submit/bulk').replace(/\/$/, '');
  const maxBody = opts.maxBodyBytes ?? 2_000_000;
  const pollMs = opts.streamPollMs ?? 1000;
  const identify = opts.identify ?? ((req) => ({ account: null, ip: clientIp(req, opts.ipHeader) }));
  const wantPage = opts.page !== false;

  return async function handle(request) {
    const url = new URL(request.url);
    const origin = publicOrigin(request, url, opts.publicOrigin);
    const path = url.pathname.replace(/\/$/, '');
    if (path !== base && !path.startsWith(`${base}/`)) return null;
    if (opts.worker !== false) bulk.start();
    const rest = path.slice(base.length + 1);

    if (request.method === 'POST' && !rest) {
      const length = Number(request.headers.get('content-length') ?? 0);
      if (length > maxBody) return json({ error: 'too_large', detail: `body over ${maxBody} bytes` }, 413);
      const who = await identify(request);
      if (!who) return json({ error: 'unauthorized', detail: 'sign in to submit' }, 401);
      const { blob, review } = await readBlob(request);
      if (blob == null || (typeof blob === 'string' && blob.length > maxBody)) return json({ error: 'bad_request', detail: 'send { "domains": "..." } as JSON, a text/plain body, or a form field named domains' }, 400);
      try {
        const r = await bulk.submit(blob, { account: who.account ?? null, ip: who.ip ?? clientIp(request), review: review || url.searchParams.get('review') === '1' });
        return json({ ...r, rejected: r.rejected.slice(0, 200), statusUrl: `${origin}${base}/${r.batchId}`, streamUrl: `${origin}${base}/${r.batchId}?stream=1` }, 202);
      } catch (err) {
        if (err instanceof LimitError) return limitAnswer(err);
        throw err;
      }
    }

    const html = (body) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

    if (request.method === 'GET' && !rest) {
      if (!wantPage) return json({ error: 'not_found' }, 404);
      return html(renderPage({ action: base, ...(typeof opts.page === 'object' ? opts.page : {}) }));
    }

    // The guided one-site page: Website, Screenshot, Review, Badge, Live.
    if (request.method === 'GET' && rest === 'guided') {
      if (opts.guided === false) return json({ error: 'not_found' }, 404);
      return html(renderGuidedPage({ action: base, site: bulk.adapter?.name, badge: Boolean(bulk.badge), ...(typeof opts.guided === 'object' ? opts.guided : {}) }));
    }

    // Per-submission actions of the guided flow. The batch id is the capability.
    const sub = /^([\w-]{3,64})\/(review|badge|shot|withdraw)$/.exec(rest);
    if (sub) {
      const [, batchId, what] = sub;
      if (what === 'shot') {
        if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
        const shot = await bulk.shot(batchId);
        if (!shot) return json({ error: 'not_found' }, 404);
        return new Response(shot.bytes, { headers: { 'content-type': /^image\/(png|jpeg|webp)$/.test(shot.mime) ? shot.mime : 'application/octet-stream', 'cache-control': 'private, max-age=600', 'x-content-type-options': 'nosniff' } });
      }
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      if (!(await identify(request))) return json({ error: 'unauthorized', detail: 'sign in to submit' }, 401);
      try {
        if (what === 'badge') return json(await bulk.verifyBadge(batchId));
        if (what === 'withdraw') return json(await bulk.withdraw(batchId));
        const body = /application\/json/i.test(request.headers.get('content-type') ?? '') ? await request.json().catch(() => null) : {};
        if (body == null || typeof body !== 'object') return json({ error: 'bad_request', detail: 'send a JSON object of edits, or {}' }, 400);
        return json(await bulk.review(batchId, body));
      } catch (err) {
        if (err instanceof LimitError) return limitAnswer(err);
        throw err;
      }
    }

    if (request.method === 'GET' && /^[\w-]{3,64}$/.test(rest)) {
      const status = await bulk.status(rest);
      if (!status) return json({ error: 'not_found', detail: 'no such batch' }, 404);
      const stream = url.searchParams.get('stream') === '1' || /text\/event-stream/.test(request.headers.get('accept') ?? '');
      if (!stream) return json(status);
      return sse(bulk, rest, status, pollMs, request.signal);
    }

    return json({ error: 'not_found' }, 404);
  };
}

/** SSE: a `batch` event with counts, an `item` event per changed domain, `done` when finished. */
function sse(bulk, batchId, first, pollMs, signal) {
  const enc = new TextEncoder();
  let closed = false;
  let timer = null;
  let beat = null;
  const seen = new Map();
  const stream = new ReadableStream({
    start(controller) {
      const send = (event, data) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          stop();
        }
      };
      const stop = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        clearInterval(beat);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      const push = (status) => {
        const { items, ...head } = status;
        send('batch', head);
        for (const it of items) {
          const key = `${it.updatedAt}|${it.state}`;
          if (seen.get(it.id) === key) continue;
          seen.set(it.id, key);
          send('item', it);
        }
        if (status.finished) {
          send('done', head);
          stop();
        }
      };
      controller.enqueue(enc.encode('retry: 3000\n\n'));
      push(first);
      timer = setInterval(async () => {
        try {
          const s = await bulk.status(batchId);
          if (s) push(s);
        } catch {
          /* transient store error: next poll */
        }
      }, pollMs);
      beat = setInterval(() => !closed && controller.enqueue(enc.encode(': ping\n\n')), 15_000);
      signal?.addEventListener?.('abort', stop);
    },
    cancel() {
      closed = true;
      clearInterval(timer);
      clearInterval(beat);
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' } });
}
