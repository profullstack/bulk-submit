/**
 * The engine: submit(blob) => batchId, a worker loop that walks every domain
 * through validate -> scan -> enrich -> publish, and status(batchId).
 *
 * Every stage records { status, reason, at } on the item. A stage that passed
 * is never run again, so a crash, a deploy or a retry resumes where it
 * stopped. Transient failures (timeouts, 429/5xx, DNS hiccups, every AI
 * provider busy) are retried with exponential backoff; anything that says
 * "this site should not be listed" rejects the item with the reason.
 */
import { randomBytes } from 'node:crypto';
import { parseList } from './intake.js';
import { bestIcon, detectAdult, detectNoindex, detectParked, extractMetadata, readManifest, visibleText } from './html.js';
import { createPageFetcher, isTransient } from './fetch.js';
import { createScreenshotter } from './screenshot.js';
import { createReputation } from './reputation.js';
import { createDefaultAi, describeSite } from './ai.js';
import { pingIndexNow } from './indexnow.js';
import { memoryStore } from './store.js';
import { badgeConfig, badgeHtml, findBacklink } from './badge.js';

export const STAGES = ['validate', 'scan', 'enrich', 'publish'];
export const STATES = ['queued', 'running', 'done', 'rejected', 'failed'];

/** Thrown by a stage: the site should not be listed. Not retried. */
export class Rejection extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Rejection';
    this.reason = reason;
  }
}

/** Thrown by submit(): over a cap, or not allowed. `status` is the HTTP answer. */
export class LimitError extends Error {
  constructor(message, status = 429, extra = {}) {
    super(message);
    this.name = 'LimitError';
    this.status = status;
    Object.assign(this, extra);
  }
}

/**
 * Check a site adapter against the contract. Returns a list of problems.
 * @param {any} adapter
 */
export function checkAdapter(adapter) {
  const problems = [];
  if (!adapter || typeof adapter !== 'object') return ['adapter must be an object'];
  if (typeof adapter.name !== 'string' || !adapter.name) problems.push('adapter.name must be a non-empty string');
  if (typeof adapter.categories !== 'function') problems.push('adapter.categories() must be a function returning string[]');
  if (typeof adapter.exists !== 'function') problems.push('adapter.exists(origin) must be a function returning boolean');
  if (typeof adapter.upsert !== 'function') problems.push('adapter.upsert(record) must be a function returning { url }');
  if (adapter.saveImage != null && typeof adapter.saveImage !== 'function') problems.push('adapter.saveImage, when set, must be a function');
  const p = adapter.policy;
  if (p != null) {
    if (p.adult != null && !['reject', 'flag', 'allow'].includes(p.adult)) problems.push("adapter.policy.adult must be 'reject', 'flag' or 'allow'");
    if (p.minQuality != null && !(Number.isFinite(p.minQuality) && p.minQuality >= 0 && p.minQuality <= 100)) problems.push('adapter.policy.minQuality must be 0 to 100');
    if (p.noindex != null && !['reject', 'flag', 'allow'].includes(p.noindex)) problems.push("adapter.policy.noindex must be 'reject', 'flag' or 'allow'");
  }
  return problems;
}

const DEFAULT_POLICY = { adult: 'reject', minQuality: 35, noindex: 'reject', requireScreenshot: false };
const DEFAULT_LIMITS = { maxPerSubmit: 1000, perAccountPerDay: 5000, perIpPerDay: 500, anonymous: true };

const id = (prefix) => `${prefix}_${randomBytes(9).toString('base64url').replace(/[-_]/g, 'x')}`;
const dataUrl = (shot) => `data:${shot.mime};base64,${Buffer.from(shot.bytes).toString('base64')}`;

/**
 * @param {object} opts
 * @param {import('../index.d.ts').SiteAdapter} opts.adapter
 * @param {object} [opts.store]        memoryStore() by default (use sqliteStore/pgStore in production)
 * @param {object} [opts.fetcher]      createPageFetcher() by default
 * @param {object|false} [opts.screenshot]  createScreenshotter() by default; false to skip
 * @param {object} [opts.ai]           an ai-providers router; createDefaultAi() by default
 * @param {object|false} [opts.reputation]  createReputation() by default; false to skip
 * @param {{ key: string, keyLocation?: string, endpoints?: string[] }|false} [opts.indexNow]
 * @param {object} [opts.limits]       { maxPerSubmit, perAccountPerDay, perIpPerDay, anonymous }
 * @param {number} [opts.concurrency]  domains in flight per process (default 4)
 * @param {number} [opts.maxAttempts]  per domain, transient failures (default 6: 30 s to 8 min apart, ~16 min in all)
 * @param {number} [opts.backoffMs]    first retry delay, doubled each time (default 30 s)
 * @param {number} [opts.pollMs]       worker poll interval (default 1000)
 * @param {{ holdMs?: number }} [opts.review]  guided submissions wait this long for the submitter, then publish themselves (default 30 min)
 * @param {{ url: string, host?: string, label?: string, html?: string|((record: object) => string), required?: boolean, dofollow?: boolean }} [opts.badge]
 *        the backlink badge; `required` rejects a site that does not carry it
 * @param {(e: object) => void} [opts.onEvent]
 * @param {() => number} [opts.now]
 */
export function createBulkSubmit(opts) {
  const adapter = opts?.adapter;
  const problems = checkAdapter(adapter);
  if (problems.length) throw new TypeError(`bulk-submit: bad adapter: ${problems.join('; ')}`);
  const policy = { ...DEFAULT_POLICY, ...(adapter.policy ?? {}) };
  const limits = { ...DEFAULT_LIMITS, ...(opts.limits ?? {}) };
  const store = opts.store ?? memoryStore();
  const fetcher = opts.fetcher ?? createPageFetcher(opts.fetch ?? {});
  const screenshot = opts.screenshot === false ? null : opts.screenshot ?? createScreenshotter({ c0mpute: fetcher.c0mpute });
  let ai = opts.ai ?? null;
  const reputation = opts.reputation === false ? null : opts.reputation ?? createReputation();
  const indexNow = opts.indexNow || null;
  const concurrency = opts.concurrency ?? 4;
  const maxAttempts = opts.maxAttempts ?? 6;
  const backoffMs = opts.backoffMs ?? 30_000;
  const pollMs = opts.pollMs ?? 1000;
  const leaseMs = opts.leaseMs ?? 5 * 60_000;
  const holdMs = opts.review?.holdMs ?? 30 * 60_000;
  const badge = badgeConfig(opts.badge, adapter.name);
  const now = opts.now ?? Date.now;
  const onEvent = opts.onEvent ?? (() => {});
  const listeners = new Map();
  const pages = new Map();
  let active = 0;
  let timer = null;
  let ticking = false;
  let categoriesCache = null;

  const getAi = () => (ai ??= createDefaultAi());
  const categories = async () => {
    if (categoriesCache && now() - categoriesCache.at < 600_000) return categoriesCache.list;
    const list = (await adapter.categories()).map(String).filter(Boolean);
    if (!list.length) throw new Error('adapter.categories() returned no categories');
    categoriesCache = { at: now(), list };
    return list;
  };

  function emit(item) {
    onEvent({ type: 'item', item });
    for (const fn of listeners.get(item.batchId) ?? []) {
      try {
        fn(item);
      } catch {
        /* a listener must not break the worker */
      }
    }
  }

  async function save(item, patch) {
    Object.assign(item, patch, { updatedAt: now() });
    await store.updateItem(item.id, { ...patch, updatedAt: item.updatedAt });
    emit(item);
  }

  async function setStage(item, stage, status, reason = null) {
    const stages = { ...item.stages, [stage]: { status, reason, at: now() } };
    await save(item, { stages, stage });
  }

  /** The homepage HTML, from this process's cache or fetched again (after a restart). */
  async function homepage(item) {
    const hit = pages.get(item.id);
    if (hit) return hit;
    const url = item.data?.validate?.finalUrl ?? `${item.origin}/`;
    const page = await fetcher.page(url);
    pages.set(item.id, page);
    return page;
  }

  // ---------- stages ----------

  async function validate(item) {
    try {
      await fetcher.check(`${item.origin}/`);
    } catch (err) {
      if (err?.code === 'blocked') throw new Rejection(`refused: ${err.message} (SSRF guard)`);
      if (err?.dnsCode === 'ENOTFOUND' || /ENOTFOUND|ENODATA/.test(err?.message ?? '')) throw new Rejection('DNS does not resolve');
      throw err;
    }
    let page;
    try {
      page = await fetcher.page(`${item.origin}/`);
    } catch (err) {
      if (err?.code === 'robots') throw new Rejection('robots.txt disallows fetching the homepage');
      if (err?.code === 'blocked') throw new Rejection(`refused: ${err.message} (SSRF guard)`);
      if (err?.code === 'too-large') throw new Rejection('homepage is larger than the size cap');
      if (err?.code === 'status' && !isTransient(err)) throw new Rejection(`homepage answered HTTP ${err.status}`);
      if (err?.code === 'network' && /certificate|CERT_|SSL|TLS|ERR_TLS|EPROTO/i.test(`${err.causeCode ?? ''} ${err.message}`)) throw new Rejection(`HTTPS not reachable: ${err.causeCode ?? err.message}`);
      if (err?.code === 'network' && (err.dnsCode === 'ENOTFOUND' || err.causeCode === 'ENOTFOUND')) throw new Rejection('DNS does not resolve');
      if (err?.code === 'network' && /ECONNREFUSED/.test(`${err.causeCode ?? ''} ${err.message}`) && item.attempts >= 1) throw new Rejection('HTTPS connection refused');
      throw err;
    }
    const final = new URL(page.url);
    if (final.protocol !== 'https:') throw new Rejection(`redirects to plain HTTP (${page.url})`);
    const type = page.headers['content-type'] ?? '';
    if (type && !/html/i.test(type)) throw new Rejection(`homepage is not HTML (${type.split(';')[0]})`);
    // HTML5 lets a page omit <html>, <head>, <body> and <title> (danluu.com does), so when the
    // server says text/html any markup will do; the strict sniff is only for a missing type.
    const head = page.text.slice(0, 50_000);
    const looksHtml = type ? /<!doctype|<[a-z][a-z0-9-]*[\s>\/]/i.test(head) : /<!doctype html|<html|<head|<body|<title/i.test(head);
    if (!looksHtml) throw new Rejection('homepage is not an HTML document');
    const parked = detectParked(page.text, { finalUrl: page.url });
    if (parked.parked) throw new Rejection(`parked or for-sale page: ${parked.reasons.join(', ')}`);
    const listingOrigin = final.origin;
    const hosts = [...new Set([item.origin, listingOrigin])];
    for (const o of hosts) {
      if (await adapter.exists(o)) throw new Rejection(`already listed (${o})`);
    }
    pages.set(item.id, page);
    const moved = new URL(item.origin).host.replace(/^www\./, '') !== final.host.replace(/^www\./, '');
    item.data = { ...item.data, validate: { finalUrl: page.url, origin: listingOrigin, status: page.status, via: page.via } };
    await save(item, { data: item.data });
    return { status: moved ? 'flag' : 'pass', reason: `HTTP ${page.status} via ${page.via}${moved ? `, redirects to ${final.host}` : page.url !== `${item.origin}/` ? `, final ${page.url}` : ''}` };
  }

  async function scan(item) {
    const page = await homepage(item);
    const meta = extractMetadata(page.text, page.url);
    const flags = [];
    const out = {};
    if (reputation) {
      const host = new URL(item.data.validate.origin).hostname;
      const rep = await reputation.check(host);
      out.reputation = rep;
      if (rep.verdict === 'malicious') throw new Rejection(`malicious per ${rep.source}: ${rep.reasons.join('; ')}`);
      if (rep.verdict === 'flag') flags.push(`reputation: ${rep.reasons.join('; ')}`);
      if (rep.verdict === 'unknown') flags.push(`reputation unknown (${rep.reasons[0] ?? 'no answer'})`);
    }
    const noindex = detectNoindex(meta, page.headers);
    out.noindex = noindex.noindex;
    if (noindex.noindex) {
      if (policy.noindex === 'reject') throw new Rejection(`site asks not to be indexed: ${noindex.reason}`);
      if (policy.noindex === 'flag') flags.push(`noindex: ${noindex.reason}`);
    }
    const adult = detectAdult(page.text, meta);
    out.adult = adult.adult;
    if (adult.adult) {
      if (policy.adult === 'reject') throw new Rejection(`adult content: ${adult.reasons.join(', ')}`);
      if (policy.adult === 'flag') flags.push(`adult content: ${adult.reasons.join(', ')}`);
    }
    item.data = { ...item.data, scan: { ...out, flags } };
    await save(item, { data: item.data });
    return flags.length ? { status: 'flag', reason: flags.join('; ') } : { status: 'pass', reason: reputation ? `clean per ${reputation.name}` : 'no reputation check configured' };
  }

  async function image(item, kind, shot) {
    if (!shot) return null;
    const base = { width: shot.width, height: shot.height, via: shot.via, mime: shot.mime };
    if (typeof adapter.saveImage === 'function') {
      const url = await adapter.saveImage({ origin: item.data.validate.origin, kind, bytes: shot.bytes, mime: shot.mime, width: shot.width, height: shot.height });
      if (url) return { url, ...base };
    }
    return { url: dataUrl(shot), ...base };
  }

  async function enrich(item) {
    const page = await homepage(item);
    const finalUrl = item.data.validate.finalUrl;
    const origin = item.data.validate.origin;
    const meta = extractMetadata(page.text, page.url);
    let manifest = null;
    if (meta.manifestUrl) {
      try {
        manifest = readManifest(await fetcher.json(meta.manifestUrl), meta.manifestUrl);
      } catch {
        manifest = null;
      }
    }
    const favicon = bestIcon(meta.icons, manifest?.icons ?? [], origin);
    const notes = [];

    let shots = { errors: [] };
    if (screenshot) shots = await screenshot.capture(finalUrl);
    if (!shots.desktop) notes.push(`no screenshot${shots.errors.length ? ` (${shots.errors.join('; ')})` : ''}`);
    if (!shots.desktop && policy.requireScreenshot) {
      const err = new Error(`screenshot failed: ${shots.errors.join('; ') || 'no provider available'}`);
      err.transient = true;
      throw err;
    }

    const cats = await categories();
    let described;
    try {
      described = await describeSite(getAi(), { ...meta, manifest, text: visibleText(page.text, 6000) }, cats, { site: adapter.name });
    } catch (err) {
      const e = new Error(`AI description failed: ${err?.message ?? err}`);
      e.transient = true;
      throw e;
    }
    if (described.spam) throw new Rejection(`judged spam${described.reason ? `: ${described.reason}` : ''}`);
    if (described.quality < (policy.minQuality ?? 0)) throw new Rejection(`quality ${described.quality} is under ${policy.minQuality}${described.reason ? `: ${described.reason}` : ''}`);

    const screenshots = { desktop: await image(item, 'screenshot', shots.desktop), og: await image(item, 'screenshot-og', shots.og) };
    const flags = [...(item.data.scan?.flags ?? [])];
    const record = {
      origin,
      url: finalUrl,
      host: new URL(origin).host,
      submitted: item.origin,
      name: manifest?.name || meta.siteName || meta.title || new URL(origin).host,
      title: meta.title,
      shortDescription: described.short,
      longDescription: described.long,
      category: described.category,
      tags: described.tags,
      quality: described.quality,
      qualityReason: described.reason,
      image: meta.image,
      favicon: favicon?.url ?? null,
      themeColor: manifest?.themeColor || meta.themeColor || null,
      language: meta.lang,
      manifest,
      isPwa: Boolean(manifest?.isPwa),
      hasServiceWorker: meta.hasServiceWorker,
      feeds: meta.feeds,
      social: meta.social,
      tech: meta.tech,
      screenshots,
      reputation: item.data.scan?.reputation ? { verdict: item.data.scan.reputation.verdict, score: item.data.scan.reputation.score, source: item.data.scan.reputation.source } : null,
      adult: Boolean(item.data.scan?.adult),
      flags,
      ai: { provider: described.provider, model: described.model },
      batchId: item.batchId,
      submittedBy: { account: item.account, ip: item.ip },
      submittedAt: new Date(item.createdAt).toISOString(),
    };
    item.data = { ...item.data, record };
    await save(item, { data: item.data });
    pages.delete(item.id);
    const summary = `${described.category}, quality ${described.quality}, ${shots.desktop ? `screenshot via ${shots.desktop.via}` : 'no screenshot'}, AI via ${described.provider}`;
    return notes.length ? { status: 'flag', reason: `${summary}; ${notes.join('; ')}` } : { status: 'pass', reason: summary };
  }

  /** Read the homepage again and look for the badge. Records the answer on the item. */
  async function checkBadge(item) {
    const url = item.data.validate?.finalUrl ?? `${item.origin}/`;
    const page = await fetcher.page(url);
    const link = findBacklink(page.text, badge.host, page.url);
    const verified = link.found && !(badge.dofollow && link.nofollow);
    const reason = verified ? `link to ${badge.host} found` : link.found ? `the link to ${badge.host} is rel=nofollow` : `no link to ${badge.host} on ${page.url}`;
    const checks = (item.data.badge?.checks ?? 0) + 1;
    item.data = { ...item.data, badge: { verified, reason, href: link.href, checks, checkedAt: now() } };
    if (item.data.record) item.data.record = { ...item.data.record, badgeVerified: verified };
    return item.data.badge;
  }

  /** A guided item waits here for its submitter; a required badge is checked here. */
  async function gate(item) {
    const hold = item.data.hold;
    if (hold && !hold.released) {
      const until = hold.until ?? now() + (hold.ms ?? holdMs);
      if (!hold.until || now() < until) {
        item.data = { ...item.data, hold: { ...hold, until } };
        await save(item, { data: item.data });
        return { wait: true, until, reason: 'waiting for the submitter to review' };
      }
      item.data = { ...item.data, hold: { ...hold, released: now(), auto: true } };
      await save(item, { data: item.data });
    }
    if (badge?.required && !item.data.badge?.verified) {
      const b = await checkBadge(item);
      await save(item, { data: item.data });
      if (!b.verified) throw new Rejection(`badge required: ${b.reason}`);
    }
    return null;
  }

  async function publish(item) {
    const waiting = await gate(item);
    if (waiting) return waiting;
    const record = item.data.record;
    const res = await adapter.upsert(record);
    const url = res?.url;
    if (!url || typeof url !== 'string') throw new Error('adapter.upsert() must return { url }');
    let reason = `listed at ${url}`;
    if (indexNow) {
      const pings = await pingIndexNow(indexNow, [url]);
      const ok = pings.filter((p) => p.ok).map((p) => new URL(p.endpoint).hostname);
      reason += ok.length ? `; IndexNow: ${ok.join(', ')}` : `; IndexNow failed (${pings.map((p) => p.status ?? p.error).join(', ')})`;
    }
    await save(item, { url });
    return { status: 'pass', reason };
  }

  const RUN = { validate, scan, enrich, publish };

  /** Walk one claimed item through the stages it has not passed yet. */
  async function processItem(item) {
    for (const stage of STAGES) {
      const prev = item.stages?.[stage]?.status;
      if (prev === 'pass' || prev === 'flag' || prev === 'skip') continue;
      await setStage(item, stage, 'running');
      try {
        const r = await RUN[stage](item);
        if (r.wait) {
          await setStage(item, stage, 'review', r.reason);
          await save(item, { state: 'queued', nextAt: r.until, leaseUntil: 0, reason: null });
          return item;
        }
        await setStage(item, stage, r.status, r.reason);
      } catch (err) {
        if (err instanceof Rejection) {
          await setStage(item, stage, 'fail', err.reason);
          await save(item, { state: 'rejected', reason: err.reason, leaseUntil: 0 });
          pages.delete(item.id);
          return item;
        }
        const attempts = item.attempts + 1;
        const msg = err?.message ?? String(err);
        if (isTransient(err) && attempts < maxAttempts) {
          const wait = Math.round(Math.max(backoffMs * 2 ** (attempts - 1), err?.retryAfterMs ?? 0));
          await setStage(item, stage, 'retry', `${msg} (retry ${attempts}/${maxAttempts - 1} in ${Math.round(wait / 1000)} s)`);
          await save(item, { state: 'queued', attempts, nextAt: now() + wait, leaseUntil: 0, reason: msg });
          return item;
        }
        await setStage(item, stage, 'fail', msg);
        await save(item, { state: 'failed', attempts, reason: msg, leaseUntil: 0 });
        pages.delete(item.id);
        return item;
      }
    }
    await save(item, { state: 'done', reason: null, leaseUntil: 0 });
    return item;
  }

  async function tick() {
    if (ticking) return 0;
    ticking = true;
    try {
      const room = concurrency - active;
      if (room <= 0) return 0;
      const claimed = await store.claim({ now: now(), limit: room, leaseMs });
      for (const item of claimed) {
        active++;
        processItem(item)
          .catch((err) => onEvent({ type: 'error', error: err, itemId: item.id }))
          .finally(() => {
            active--;
            if (timer) setImmediate(() => tick().catch(() => {}));
          });
      }
      return claimed.length;
    } finally {
      ticking = false;
    }
  }

  async function guidedInfo(items) {
    const record = items[0]?.data?.record ?? null;
    return {
      categories: await categories().catch(() => []),
      holdMinutes: Math.round(holdMs / 60_000),
      badge: badge ? { required: badge.required, host: badge.host, html: badgeHtml(badge, record) } : null,
    };
  }

  return {
    adapter,
    store,
    policy,
    limits,

    /**
     * Queue a pasted list. Returns at once; the worker does the rest.
     * @param {unknown} blob
     * @param {{ account?: string|null, ip?: string|null, meta?: object }} [who]
     */
    async submit(blob, who = {}) {
      await store.init?.();
      const account = who.account ?? null;
      const ip = who.ip ?? null;
      if (!account && !limits.anonymous) throw new LimitError('sign in to submit', 401);
      const parsed = parseList(blob, { max: limits.maxPerSubmit });
      const cap = account ? limits.perAccountPerDay : limits.perIpPerDay;
      let room = Infinity;
      if (Number.isFinite(cap)) {
        const used = await store.countItems({ account, ip: account ? null : ip, since: now() - 86_400_000 });
        room = Math.max(0, cap - used);
        if (room === 0 && parsed.origins.length) throw new LimitError(`daily limit of ${cap} domains reached`, 429, { retryAfter: 3600 });
      }
      const origins = parsed.origins.slice(0, room);
      const overCap = parsed.origins.length - origins.length;
      if (!origins.length) {
        throw new LimitError(parsed.rejected.length ? `no usable domains (${parsed.rejected.length} rejected)` : 'no domains found in the input', 400, { rejected: parsed.rejected });
      }
      const batchId = id('b');
      const t = now();
      const batch = { id: batchId, account, ip, createdAt: t, total: origins.length, rejected: parsed.rejected.slice(0, 500), meta: { duplicates: parsed.duplicates, truncated: parsed.truncated + overCap, ...(who.review ? { review: true } : {}), ...(who.meta ?? {}) } };
      const items = origins.map((o, seq) => ({
        id: `${batchId}_${seq}`,
        batchId,
        seq,
        origin: o.origin,
        input: o.input,
        state: 'queued',
        stage: null,
        stages: {},
        data: who.review ? { hold: { ms: holdMs } } : {},
        attempts: 0,
        nextAt: t,
        leaseUntil: 0,
        url: null,
        reason: null,
        account,
        ip,
        createdAt: t,
        updatedAt: t,
      }));
      await store.createBatch(batch, items);
      onEvent({ type: 'batch', batchId, total: items.length });
      if (timer) setImmediate(() => tick().catch(() => {}));
      return { batchId, accepted: items.length, rejected: parsed.rejected, duplicates: parsed.duplicates, truncated: parsed.truncated + overCap };
    },

    /** Progress of one batch, safe to send to the submitter. */
    async status(batchId) {
      const batch = await store.getBatch(batchId);
      if (!batch) return null;
      const items = await store.listItems(batchId);
      const counts = Object.fromEntries(STATES.map((s) => [s, 0]));
      for (const i of items) counts[i.state] = (counts[i.state] ?? 0) + 1;
      return {
        id: batch.id,
        createdAt: new Date(batch.createdAt).toISOString(),
        total: batch.total,
        counts,
        finished: counts.queued + counts.running === 0,
        rejectedAtIntake: batch.rejected,
        duplicates: batch.meta?.duplicates ?? 0,
        truncated: batch.meta?.truncated ?? 0,
        items: items.map(publicItem),
        ...(batch.meta?.review ? { guided: await guidedInfo(items) } : {}),
      };
    },

    /**
     * The submitter's review of a held listing: optional edits, then publish.
     * @param {string} batchId
     * @param {{ name?: string, shortDescription?: string, longDescription?: string, category?: string, tags?: string[]|string }} [edits]
     * @param {{ seq?: number }} [o]
     */
    async review(batchId, edits = {}, o = {}) {
      const item = await store.getItem(`${batchId}_${o.seq ?? 0}`);
      if (!item) throw new LimitError('no such submission', 404);
      if (!isWaiting(item)) throw new LimitError(item.state === 'done' ? 'already published' : 'not ready for review yet', 409);
      const record = applyEdits(item.data.record, edits, await categories());
      if (badge?.required && !item.data.badge?.verified) throw new LimitError('add the badge to your homepage and verify it first', 409);
      const t = now();
      item.data = { ...item.data, record, hold: { ...item.data.hold, released: t } };
      await save(item, { data: item.data, nextAt: t });
      if (timer) setImmediate(() => tick().catch(() => {}));
      return publicItem(item);
    },

    /**
     * Cancel a submission that has not been published: it stops where it is and is never listed.
     * Works on a held listing and on anything still queued; a running or finished item is refused (409).
     * @param {string} batchId
     * @param {{ seq?: number, reason?: string }} [o]
     */
    async withdraw(batchId, o = {}) {
      const item = await store.getItem(`${batchId}_${o.seq ?? 0}`);
      if (!item) throw new LimitError('no such submission', 404);
      if (item.state !== 'queued') throw new LimitError(item.state === 'done' ? 'already published' : `cannot withdraw a ${item.state} submission`, 409);
      const reason = `withdrawn${o.reason ? `: ${String(o.reason).slice(0, 200)}` : ''}`;
      const stage = item.stage ?? 'validate';
      const stages = { ...item.stages, [stage]: { status: 'fail', reason, at: now() } };
      await save(item, { state: 'rejected', reason, stages, leaseUntil: 0 });
      pages.delete(item.id);
      return publicItem(item);
    },

    /**
     * Look for the badge on the submitter's homepage. Works while the listing is held and after it is live.
     * @param {string} batchId
     * @param {{ seq?: number }} [o]
     */
    async verifyBadge(batchId, o = {}) {
      if (!badge) throw new LimitError('this site has no badge', 404);
      const item = await store.getItem(`${batchId}_${o.seq ?? 0}`);
      if (!item) throw new LimitError('no such submission', 404);
      if (!item.data?.record || (item.state !== 'done' && !isWaiting(item))) throw new LimitError('not ready yet', 409);
      if ((item.data.badge?.checks ?? 0) >= badge.maxChecks) throw new LimitError('too many badge checks for this submission', 429, { retryAfter: 3600 });
      const was = Boolean(item.data.badge?.verified);
      let b;
      try {
        b = await checkBadge(item);
      } catch (err) {
        throw new LimitError(`could not read your homepage: ${err?.message ?? err}`, 502);
      }
      await save(item, { data: item.data });
      if (b.verified && !was && item.state === 'done' && typeof adapter.badgeVerified === 'function') {
        await adapter.badgeVerified({ origin: item.data.record.origin, url: item.url, record: item.data.record });
      }
      return { verified: b.verified, reason: b.reason, href: b.href, html: badgeHtml(badge, item.data.record) };
    },

    /** The bytes of a screenshot that was kept inline (no adapter.saveImage), for the review step. */
    async shot(batchId, o = {}) {
      const item = await store.getItem(`${batchId}_${o.seq ?? 0}`);
      const m = /^data:([^;]+);base64,(.+)$/s.exec(item?.data?.record?.screenshots?.desktop?.url ?? '');
      return m ? { mime: m[1], bytes: Buffer.from(m[2], 'base64') } : null;
    },

    badge,

    /** In-process push of item changes for one batch. Returns an unsubscribe function. */
    subscribe(batchId, fn) {
      if (!listeners.has(batchId)) listeners.set(batchId, new Set());
      listeners.get(batchId).add(fn);
      return () => {
        listeners.get(batchId)?.delete(fn);
        if (!listeners.get(batchId)?.size) listeners.delete(batchId);
      };
    },

    /** Claim and start up to `concurrency` due items. Returns how many were claimed. */
    tick,
    processItem,

    /** Run the queue until it is empty (CLI and tests). */
    async drain({ timeoutMs = 30 * 60_000 } = {}) {
      const end = now() + timeoutMs;
      for (;;) {
        await tick();
        if (active === 0 && (await store.pending()) === 0) return;
        if (now() > end) throw new Error('drain timed out');
        await new Promise((r) => setTimeout(r, Math.min(pollMs, 250)));
      }
    },

    /** Start the worker loop (idempotent). */
    start() {
      if (timer) return;
      timer = setInterval(() => tick().catch((err) => onEvent({ type: 'error', error: err })), pollMs);
      timer.unref?.();
      setImmediate(() => tick().catch(() => {}));
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      while (active > 0) await new Promise((r) => setTimeout(r, 50));
      await screenshot?.close?.();
    },
    get running() {
      return Boolean(timer);
    },
    get active() {
      return active;
    },
  };
}

/** Is this item held for its submitter? */
export function isWaiting(i) {
  return i?.state === 'queued' && i.stages?.publish?.status === 'review' && Boolean(i.data?.hold) && !i.data.hold.released;
}

const EDIT_MAX = { name: 80, shortDescription: 200, longDescription: 2000 };

/** Tags out in one pass (no regex, so no backtracking); a stray "<" or ">" becomes a space. */
function stripTags(s) {
  let out = '';
  let at = 0;
  let closed = false;
  for (;;) {
    const open = s.indexOf('<', at);
    if (open === -1) break;
    out += `${s.slice(at, open)} `;
    // Once no ">" is left, none will be: stop looking, so the scan stays one pass.
    const close = closed ? -1 : s.indexOf('>', open + 1);
    if (close === -1) {
      closed = true;
      at = open + 1;
      continue;
    }
    at = close + 1;
  }
  return (out + s.slice(at)).replaceAll('>', ' ');
}

/** Plain one-line text, capped. The input is cut first so nothing below sees more than a few KB. */
const tidy = (v, max) =>
  stripTags(String(v ?? '').slice(0, max * 8))
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, max);

/**
 * A submitter's edits on top of the generated record. Text only: links are refused,
 * because this text skips the AI check the generated text went through.
 */
export function applyEdits(record, edits, categories) {
  const out = { ...record };
  let changed = false;
  for (const [k, max] of Object.entries(EDIT_MAX)) {
    if (edits?.[k] == null) continue;
    const v = tidy(edits[k], max);
    if (!v) throw new LimitError(`${k} cannot be empty`, 400);
    if (/https?:\/\/|www\./i.test(v)) throw new LimitError(`${k} cannot contain links`, 400);
    if (v !== out[k]) changed = true;
    out[k] = v;
  }
  if (edits?.category != null) {
    const want = String(edits.category).trim().toLowerCase();
    const hit = categories.find((c) => c.toLowerCase() === want);
    if (!hit) throw new LimitError(`unknown category: ${tidy(edits.category, 60)}`, 400);
    if (hit !== out.category) changed = true;
    out.category = hit;
  }
  if (edits?.tags != null) {
    const list = (Array.isArray(edits.tags) ? edits.tags : String(edits.tags).split(','))
      .map((t) => tidy(t, 30).toLowerCase())
      .filter((t) => t && !/https?:|www\./.test(t));
    out.tags = [...new Set(list)].slice(0, 8);
    changed = true;
  }
  if (changed) out.edited = true;
  return out;
}

/** What the status API shows per domain: no raw HTML, no data: URLs. */
export function publicItem(i) {
  const rec = i.data?.record;
  const shot = rec?.screenshots?.desktop?.url;
  return {
    id: i.id,
    seq: i.seq,
    origin: i.origin,
    input: i.input,
    state: i.state,
    stage: i.stage,
    stages: Object.fromEntries(STAGES.map((s) => [s, i.stages?.[s] ?? { status: 'pending', reason: null, at: null }])),
    reason: i.reason,
    attempts: i.attempts,
    url: i.url,
    title: rec?.name ?? null,
    category: rec?.category ?? null,
    favicon: rec?.favicon ?? null,
    screenshot: shot && !shot.startsWith('data:') ? shot : null,
    ...(i.data?.hold
      ? {
          awaiting: isWaiting(i) ? 'review' : null,
          holdUntil: i.data.hold.until ? new Date(i.data.hold.until).toISOString() : null,
          inlineShot: Boolean(shot && shot.startsWith('data:')),
          review: rec ? { name: rec.name, shortDescription: rec.shortDescription, longDescription: rec.longDescription, category: rec.category, tags: rec.tags ?? [] } : null,
        }
      : {}),
    ...(i.data?.badge ? { badge: { verified: Boolean(i.data.badge.verified), reason: i.data.badge.reason ?? null } } : {}),
    updatedAt: new Date(i.updatedAt).toISOString(),
  };
}
