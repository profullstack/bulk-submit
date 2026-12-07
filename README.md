# @profullstack/bulk-submit

Paste a list of domains into a directory site and walk away. Every domain is
checked, scanned, described, screenshotted and published on its own, with the
reason for every pass and fail on screen. No human review step.

It is the shared engine behind the bulk submit pages on tsbb.dev, hqtui,
saasrow.com, pit.world/directories, built.indie and pwamart.com. The UX follows
Unraid Community Apps' submit flow (enter, Validate, Scan, Submit, each step
with a tick and a reason), minus the person clicking through it.

```sh
npm i @profullstack/bulk-submit
```

## What happens to each domain

| Stage | Checks | Rejects with a reason when |
| --- | --- | --- |
| **intake** | newline/comma/space lists, JSON, CSV (`url`/`domain`/`website` column), OPML; normalised to `https://host`, deduped with and without `www.` | email, IP, localhost, reserved TLD, bad hostname, odd port |
| **validate** | DNS, SSRF guard (every resolved address and every redirect hop public), HTTPS 200 HTML, final URL recorded, parked/for-sale/default-server heuristics, `adapter.exists()` on the submitted and the final origin | no DNS, private address, HTTP error, not HTML, redirects to plain HTTP, parked, already listed |
| **scan** | ThreatCrush reputation (keyless via nichedb.dev; threatcrush.com with `THREATCRUSH_API_KEY`), adult signals, `noindex` (meta or `X-Robots-Tag`), robots.txt | domain on a blocklist, adult or noindex (per `adapter.policy`) |
| **enrich** | title, description, OG/Twitter image, best favicon, theme colour, language, web app manifest (`isPwa`), RSS/Atom/JSON feeds, social links, tech hints, JSON-LD, screenshots (1440x900 + 1200x630), then one AI JSON call: short + long description, category from `adapter.categories()` only, tags, quality 0-100, spam | judged spam, quality under `policy.minQuality` |
| **publish** | `adapter.upsert(record)`, then IndexNow to Bing and Yandex for the listing URL (never Google Search Console) | |

Each stage writes `{ status, reason, at }` on the item. A stage that passed is
never run again, so a crash or a deploy resumes where it stopped. Timeouts,
429s, 5xx and a busy AI network are retried with backoff (30 s doubling, six attempts, about 16 minutes in all, so a busy AI network gets time);
after `maxAttempts` the item is `failed` with the last reason.

## The adapter (the whole site contract)

```ts
interface SiteAdapter {
  name: string;                                         // "tsbb.dev"
  categories(): string[] | Promise<string[]>;           // the only categories the model may pick
  exists(origin: string): boolean | Promise<boolean>;   // already listed?
  upsert(record: ListingRecord): { url: string } | Promise<{ url: string }>;
  saveImage?(img: { origin, kind, bytes, mime, width, height }): string | Promise<string>; // optional: store screenshots, return a URL
  policy?: { adult?: 'reject' | 'flag' | 'allow'; minQuality?: number; noindex?: 'reject' | 'flag' | 'allow'; requireScreenshot?: boolean };
}
```

Defaults: `adult: 'reject'`, `minQuality: 35`, `noindex: 'reject'`. Without
`saveImage` screenshots arrive in the record as `data:` URLs; implement it
(R2, a volume) for anything past a handful of domains. `ListingRecord` is typed
in `index.d.ts`: origin, url, name, shortDescription, longDescription,
category, tags, quality, image, favicon, themeColor, language, manifest, isPwa,
feeds, social, tech, screenshots, reputation, flags, ai provider, batchId.

## Next.js (App Router)

```ts
// lib/bulk.ts
import { DatabaseSync } from 'node:sqlite';
import { createBulkSubmit, sqliteStore } from '@profullstack/bulk-submit';
import { db, listings } from './db';

export const bulk = createBulkSubmit({
  adapter: {
    name: 'saasrow.com',
    categories: () => ['Analytics', 'Developer Tools', 'Marketing', 'Productivity'],
    exists: async (origin) => Boolean(await listings.findByOrigin(origin)),
    upsert: async (r) => ({ url: `https://saasrow.com/apps/${(await listings.upsert(r)).slug}` }),
    policy: { adult: 'reject', minQuality: 40 },
  },
  store: sqliteStore(new DatabaseSync('data/bulk-submit.db')),
  indexNow: { key: process.env['INDEXNOW_KEY']! },
});

// app/api/submit/bulk/[[...id]]/route.ts
import { nextRoute } from '@profullstack/bulk-submit/next';
import { bulk } from '@/lib/bulk';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const { GET, POST } = nextRoute(bulk, { identify: async (req) => ({ account: (await session(req))?.userId ?? null, ip: req.headers.get('x-forwarded-for') }) });
```

`GET /api/submit/bulk` serves the paste page. To put it inside your layout
instead, render `renderWidget({ action: '/api/submit/bulk' })` from
`@profullstack/bulk-submit/ui` in a server component.

## Hono

```ts
import { Hono } from 'hono';
import { createBulkSubmit, pgStore } from '@profullstack/bulk-submit';
import { mountHono } from '@profullstack/bulk-submit/hono';
import { sql } from './db';

const bulk = createBulkSubmit({
  adapter: {
    name: 'tsbb.dev',
    categories: () => sql`select name from categories`.then((r) => r.map((c) => c.name)),
    exists: async (origin) => (await sql`select 1 from sites where origin = ${origin}`).length > 0,
    upsert: async (r) => ({ url: `https://tsbb.dev/s/${(await saveSite(r)).slug}` }),
  },
  store: pgStore((text, params) => sql.unsafe(text, params)),
  indexNow: { key: process.env.INDEXNOW_KEY },
  limits: { perAccountPerDay: 2000, perIpPerDay: 200 },
});

const app = new Hono();
mountHono(app, bulk, { basePath: '/api/submit/bulk' });
export default app;
```

The worker starts on the first request in the same process. To run it as its
own process instead: `createHandler(bulk, { worker: false })` on the web side
and `bulk.start()` in the worker (both pointed at the same Postgres store;
claims use `FOR UPDATE SKIP LOCKED`).

## HTTP API

| | |
| --- | --- |
| `POST /api/submit/bulk` | body: `{ "domains": "..." }` (string or array), `text/plain`, or a form field `domains`. 202 `{ batchId, accepted, rejected, duplicates, truncated, statusUrl, streamUrl }`. 429 over a cap, 401 when `identify` returns null. |
| `GET /api/submit/bulk/:batchId` | `{ total, counts, finished, items: [{ origin, state, stage, stages: { validate, scan, enrich, publish }, reason, url, title, category, favicon, screenshot }] }` |
| `GET /api/submit/bulk/:batchId?stream=1` | SSE (`Accept: text/event-stream` works too): `batch` (counts), `item` (one changed domain), `done`. |

## Guided flow: one site, five steps

The same engine behind a page for one submitter: **Website, Screenshot, Review, Badge, Live**.

```
GET  /api/submit/bulk/guided           the page (or renderGuidedWidget() in your own layout)
POST /api/submit/bulk                  { "url": "https://acme.dev", "review": true }
GET  /api/submit/bulk/:batchId         items[0].awaiting === "review", items[0].review, guided: { categories, badge }
POST /api/submit/bulk/:batchId/badge   { verified, reason, html }
POST /api/submit/bulk/:batchId/review  { name?, shortDescription?, longDescription?, category?, tags? } then it publishes
GET  /api/submit/bulk/:batchId/shot    the screenshot, when the adapter has no saveImage
POST /api/submit/bulk/:batchId/withdraw  cancel it before it is published (also bulk.withdraw())
```

With `review: true` a listing stops before publish and waits for its submitter.
Nothing waits for ever: after `review.holdMs` (30 minutes by default) it publishes
itself as written. Edits are plain text (links are refused, since they skip the AI
check), the category must be one of the adapter's, and an edited record carries
`edited: true`.

The badge is a link back to the directory on the submitter's homepage:

```js
createBulkSubmit({
  adapter,
  badge: { url: 'https://tsbb.dev/', html: (record) => '<a href="https://tsbb.dev/">Listed on tsbb</a>', required: false, dofollow: false },
  review: { holdMs: 30 * 60_000 },
});
```

A verified badge sets `record.badgeVerified` before `upsert`; one verified after
publish calls the optional `adapter.badgeVerified({ origin, url, record })`.
`required: true` turns the badge into a condition: no review without it, and every
submission (bulk ones too) is rejected when the homepage does not carry the link.
The check reads the HTML the server sends, so a badge added by client-side
JavaScript is not seen. Without a `badge` option the page has four steps.

In your own layout:

```js
import { renderGuidedWidget } from '@profullstack/bulk-submit/guided';
const html = renderGuidedWidget({ action: '/api/submit/bulk', site: 'tsbb.dev', badge: true });
```

## Share links

The Live step ends with share links, and the same module puts them on any listing
page. It has no dependencies, so a client component can import it.

```js
import { shareLinks, renderShare } from '@profullstack/bulk-submit/share';

shareLinks({ url, title, site: 'tsbb.dev' });   // [{ id, label, href }] for your own markup
renderShare({ url, title, site: 'tsbb.dev' });  // an HTML fragment: links, copy link, native share
```

Networks, in order: X, Bluesky, W3BS Social (social.w3bs.org), Mastodon, LinkedIn,
Reddit, Hacker News, Threads, Facebook, Telegram, WhatsApp, email. Pass
`networks: ['x', 'bluesky', 'w3bs']` to choose. Every link is a plain `<a>`, so it
works without JavaScript; the script adds copy link, the native share sheet and
asking which Mastodon server to post from. The default text is
`"<title>, found on <site>"`.

## CLI

```sh
bulk-submit https://tsbb.dev < domains.txt          # posts, then follows progress
bulk-submit https://tsbb.dev --file list.csv --token "$BULK_SUBMIT_TOKEN" --json
bulk-submit status https://tsbb.dev b_3kq9...
bulk-submit parse < domains.txt                     # intake only, nothing sent
```

A bare site URL gets `/api/submit/bulk` appended. One line per finished domain
on stdout (`--json` for JSONL), a live counter on stderr.

## MCP

`mcpTools(bulk)` also gives `review_listing`, `verify_badge` and `share_links`;
`submit_domains` takes `review: true`.

```js
import { mcpTools, remoteMcpTools, callTool } from '@profullstack/bulk-submit/mcp';
const tools = mcpTools(bulk, { identify: (ctx) => ({ account: ctx.userId }) });
// or, from an MCP server that is not the worker:
const tools = remoteMcpTools('https://tsbb.dev/api/submit/bulk', { token });
// tools: submit_domains { domains }, batch_status { batchId, full? }
// each: { name, description, inputSchema (JSON Schema), handler(args, ctx) -> { content } }
```

## Fetching, screenshots and AI

**Pages** go through `@profullstack/scraper-daemon`'s fetcher: per-host gate (1
request per second per host), robots.txt, SSRF checks on every hop, 15 s
budget, 2 MB cap. The c0mpute network's `crawl.fetch` workload sits in front of
it (`C0MPUTE_JOBS_URL` + `C0MPUTE_JOBS_TOKEN`, a `c0mpute jobs serve` bridge) or
behind it as the fallback for sites that block or time out on us
(`C0MPUTE_CRAWL_CLI=1` uses the `c0mpute crawl fetch` CLI). Pick with
`fetch: { c0mputeMode: 'first' | 'fallback' | 'off' }`.

**Screenshots** try, per size, first success wins:

1. c0mpute `crawl.screenshot`, only once the bridge's `/healthz` (or
   `c0mpute crawl --help`) lists it. Spec sent: `{ v: 1, url, width, height,
   full_page: false, format: 'png', timeout_ms }`; the output may carry base64
   in `image`/`data`/`png`/`body`, or a `blob` id read from `/v1/blobs/:id`.
2. TronBrowser's public relay (`https://tronbrowser.dev/mcp/tron`,
   `screenshot_page`): 1280x900 PNG, keyless, spaced to its 30/min limit.
   Desktop size only. `TRONBROWSER_MCP_URL` to point elsewhere.
3. Local Playwright, when `playwright` is installed and its Chromium is downloaded.

A domain with no screenshot is still published, with the stage flagged,
unless `policy.requireScreenshot` is set.

**AI** is one `generateObject` call through `@profullstack/ai-providers`:
c0mpute first, then OpenAI and Anthropic alternating (house rule; never an SDK
import here). c0mpute gets 15 s when a paid key is set, so the fallback helps,
and 180 s when none is, since then nothing could help and 4B CPU nodes take
20 to 140 s. Without `C0MPUTE_API_KEY` the free 4B models are asked for.
Override with `BULK_SUBMIT_C0MPUTE_TIMEOUT_MS`, or pass your own router as `ai`.
Descriptions come back factual, without em dashes or markdown; the category is
validated against `adapter.categories()` and a wrong one is repaired once, then
the next provider is tried.

## Limits

`limits: { maxPerSubmit: 1000, perAccountPerDay: 5000, perIpPerDay: 500, anonymous: true }`.
A paste over the remaining allowance is cut to fit (`truncated` says how many);
an exhausted allowance answers 429 with `Retry-After`. Put
`@profullstack/throttle` in front of the route for request-rate limits.

## Styling

Every rule is in `@layer components`, scoped to `.bulk-submit`, so the site's
CSS wins. Theme with `--bs-accent --bs-pass --bs-fail --bs-flag --bs-bg --bs-fg
--bs-muted --bs-border --bs-radius --bs-font --bs-mono`. Squircle corners,
`field-sizing` and `color-mix` are progressive enhancement over plain values.

## Stores

`memoryStore()` (tests, one-off CLI runs), `sqliteStore(db)` (bun:sqlite,
better-sqlite3 or node:sqlite) and `pgStore(query)` (pg, postgres.js
`sql.unsafe`, Bun SQL). Tables `bulk_submit_batches` and `bulk_submit_items`
are created on first use. Listings themselves stay in the site's own database.

## Tests

```sh
pnpm test            # unit tests, no network
pnpm test:e2e        # five real sites (python.org, MDN, wikipedia, HN, rust-lang)
BULK_SUBMIT_E2E_AI=1 pnpm test:e2e   # with the real AI call
```

The e2e test runs whenever the network answers and is skipped in CI unless
`BULK_SUBMIT_E2E=1`.

## License

MIT
