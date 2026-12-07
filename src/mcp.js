/**
 * MCP tool definitions a site registers on its own MCP server:
 *   submit_domains { domains }  -> { batchId, accepted, rejected, statusUrl? }
 *   batch_status   { batchId }  -> counts + one line per domain
 *
 * Each tool is { name, description, inputSchema (JSON Schema), handler(args, ctx) }
 * and the handler returns MCP `content`. Register them however your server
 * takes plain JSON-Schema tools (tsbb, @profullstack/webmcp, a hand-rolled
 * JSON-RPC loop), or with the SDK through its low-level request handlers.
 */

import { shareLinks } from './share.js';

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true });

export const TOOL_SCHEMAS = {
  submit_domains: {
    type: 'object',
    properties: {
      domains: { description: 'Domains or URLs: newline/comma/space separated text, or an array of strings.', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      review: { type: 'boolean', description: 'Hold each listing before publish so it can be read and edited with review_listing. A held listing publishes itself when the hold runs out.' },
    },
    required: ['domains'],
    additionalProperties: false,
  },
  review_listing: {
    type: 'object',
    properties: {
      batchId: { type: 'string', description: 'The id submit_domains returned (submitted with review: true).' },
      name: { type: 'string' },
      shortDescription: { type: 'string', description: 'One line, up to 200 characters, no links.' },
      longDescription: { type: 'string', description: 'Up to 2000 characters, no links.' },
      category: { type: 'string', description: 'One of the site categories.' },
      tags: { type: 'array', items: { type: 'string' } },
    },
    required: ['batchId'],
    additionalProperties: false,
  },
  verify_badge: {
    type: 'object',
    properties: { batchId: { type: 'string', description: 'The id submit_domains returned.' } },
    required: ['batchId'],
    additionalProperties: false,
  },
  share_links: {
    type: 'object',
    properties: { url: { type: 'string', description: 'The listing URL to share.' }, title: { type: 'string' }, text: { type: 'string', description: 'The post text; default "<title>, found on <site>".' } },
    required: ['url'],
    additionalProperties: false,
  },
  batch_status: {
    type: 'object',
    properties: { batchId: { type: 'string', description: 'The id submit_domains returned.' }, full: { type: 'boolean', description: 'Return every field per domain instead of one line each.' } },
    required: ['batchId'],
    additionalProperties: false,
  },
};

function summarize(s, full) {
  if (full) return s;
  const lines = s.items.map((i) => `${i.origin} ${i.state}${i.url ? ` ${i.url}` : ''}${i.reason ? `: ${i.reason}` : ''}`);
  return `${s.finished ? 'finished' : 'running'}: ${Object.entries(s.counts).map(([k, v]) => `${v} ${k}`).join(', ')} of ${s.total}\n${lines.join('\n')}`;
}

/**
 * Tools backed by an engine in this process.
 * @param {ReturnType<import('./core.js').createBulkSubmit>} bulk
 * @param {{ identify?: (ctx: any) => Promise<{account?: string|null, ip?: string|null}|null>|{account?: string|null, ip?: string|null}|null, site?: string }} [opts]
 */
export function mcpTools(bulk, opts = {}) {
  const site = opts.site ?? bulk.adapter?.name ?? 'this directory';
  return [
    {
      name: 'submit_domains',
      description: `Submit domains to ${site}. Each is validated, scanned for malware and parking, described, screenshotted and published with no human review. Returns a batchId for batch_status.`,
      inputSchema: TOOL_SCHEMAS.submit_domains,
      async handler(args, ctx) {
        const who = opts.identify ? await opts.identify(ctx) : { account: ctx?.account ?? null, ip: ctx?.ip ?? null };
        if (!who) return fail('not allowed: sign in first');
        bulk.start();
        try {
          const r = await bulk.submit(args?.domains, { ...who, review: Boolean(args?.review) });
          return text({ batchId: r.batchId, accepted: r.accepted, duplicates: r.duplicates, truncated: r.truncated, rejected: r.rejected.slice(0, 50) });
        } catch (err) {
          return fail(err?.message ?? String(err));
        }
      },
    },
    {
      name: 'batch_status',
      description: `Progress of a ${site} bulk submission: per domain, which of validate / scan / enrich / publish passed, and why anything was rejected.`,
      inputSchema: TOOL_SCHEMAS.batch_status,
      async handler(args) {
        const s = await bulk.status(String(args?.batchId ?? ''));
        return s ? text(summarize(s, args?.full)) : fail('no such batch');
      },
    },
    {
      name: 'review_listing',
      description: `Publish a ${site} listing that was submitted with review: true, with optional edits to its name, descriptions, category and tags. batch_status shows the generated text first.`,
      inputSchema: TOOL_SCHEMAS.review_listing,
      async handler(args, ctx) {
        if (opts.identify && !(await opts.identify(ctx))) return fail('not allowed: sign in first');
        const { batchId, ...edits } = args ?? {};
        try {
          return text(await bulk.review(String(batchId ?? ''), edits));
        } catch (err) {
          return fail(err?.message ?? String(err));
        }
      },
    },
    {
      name: 'verify_badge',
      description: `Check that the submitted site's homepage links back to ${site} (the listing badge). Returns the snippet to add when it does not.`,
      inputSchema: TOOL_SCHEMAS.verify_badge,
      async handler(args, ctx) {
        if (opts.identify && !(await opts.identify(ctx))) return fail('not allowed: sign in first');
        try {
          return text(await bulk.verifyBadge(String(args?.batchId ?? '')));
        } catch (err) {
          return fail(err?.message ?? String(err));
        }
      },
    },
    {
      name: 'share_links',
      description: `Links that open a ready-to-post share of a ${site} listing on X, Bluesky, W3BS Social, Mastodon, LinkedIn, Reddit, Hacker News and others. Nothing is posted.`,
      inputSchema: TOOL_SCHEMAS.share_links,
      async handler(args) {
        try {
          return text(shareLinks({ url: String(args?.url ?? ''), title: args?.title, text: args?.text, site }));
        } catch (err) {
          return fail(err?.message ?? String(err));
        }
      },
    },
  ];
}

/**
 * The same two tools over a site's HTTP API, for an MCP server that is not the worker.
 * @param {string} apiUrl  e.g. https://tsbb.dev/api/submit/bulk
 * @param {{ token?: string, fetchImpl?: typeof fetch }} [opts]
 */
export function remoteMcpTools(apiUrl, opts = {}) {
  const base = apiUrl.replace(/\/$/, '');
  const f = opts.fetchImpl ?? globalThis.fetch;
  const headers = { accept: 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) };
  return [
    {
      name: 'submit_domains',
      description: `Submit domains to ${new URL(base).host}; returns a batchId for batch_status.`,
      inputSchema: TOOL_SCHEMAS.submit_domains,
      async handler(args) {
        const res = await f(base, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ domains: args?.domains }) });
        const j = await res.json().catch(() => ({}));
        return res.ok ? text(j) : fail(j.detail ?? j.error ?? `HTTP ${res.status}`);
      },
    },
    {
      name: 'batch_status',
      description: `Progress of a ${new URL(base).host} bulk submission.`,
      inputSchema: TOOL_SCHEMAS.batch_status,
      async handler(args) {
        const res = await f(`${base}/${encodeURIComponent(String(args?.batchId ?? ''))}`, { headers });
        const j = await res.json().catch(() => ({}));
        return res.ok ? text(summarize(j, args?.full)) : fail(j.detail ?? j.error ?? `HTTP ${res.status}`);
      },
    },
  ];
}

/** Dispatch a tools/call by name over a tool list. */
export async function callTool(tools, name, args, ctx) {
  const t = tools.find((x) => x.name === name);
  if (!t) return fail(`unknown tool ${name}`);
  return t.handler(args ?? {}, ctx);
}
