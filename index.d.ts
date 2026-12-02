// Types for @profullstack/bulk-submit (plain ESM, no build step).

export type StageName = 'validate' | 'scan' | 'enrich' | 'publish';
export type ItemState = 'queued' | 'running' | 'done' | 'rejected' | 'failed';
export type StageStatus = 'pending' | 'running' | 'pass' | 'flag' | 'fail' | 'retry' | 'skip';

/** The whole contract a directory site implements. */
export interface SiteAdapter {
  /** Shown to the model and in MCP tool descriptions, e.g. "tsbb.dev". */
  name: string;
  /** The only categories the model may choose from. */
  categories(): string[] | Promise<string[]>;
  /** Is this https origin already listed? Called with the submitted and the final (post-redirect) origin. */
  exists(origin: string): boolean | Promise<boolean>;
  /** Create or update the listing; return its public URL (pinged to IndexNow). */
  upsert(record: ListingRecord): { url: string } | Promise<{ url: string }>;
  /** Optional: store a screenshot and return its URL. Without it screenshots are data: URLs in the record. */
  saveImage?(img: { origin: string; kind: 'screenshot' | 'screenshot-og'; bytes: Uint8Array; mime: string; width: number; height: number }): string | null | Promise<string | null>;
  policy?: {
    /** Default 'reject'. */
    adult?: 'reject' | 'flag' | 'allow';
    /** 0-100, default 35. */
    minQuality?: number;
    /** Sites that send noindex. Default 'reject'. */
    noindex?: 'reject' | 'flag' | 'allow';
    /** Retry enrich until a screenshot is taken. Default false. */
    requireScreenshot?: boolean;
  };
}

export interface Screenshot {
  url: string;
  width: number;
  height: number;
  via: string;
  mime: string;
}

export interface WebAppManifest {
  name: string | null;
  shortName: string | null;
  description: string | null;
  display: string | null;
  startUrl: string | null;
  themeColor: string | null;
  backgroundColor: string | null;
  categories: string[];
  icons: { url: string; sizes: string | null; type: string | null; purpose: string | null }[];
  isPwa: boolean;
}

export interface ListingRecord {
  origin: string;
  url: string;
  host: string;
  submitted: string;
  name: string;
  title: string | null;
  shortDescription: string;
  longDescription: string;
  category: string;
  tags: string[];
  quality: number;
  qualityReason: string | null;
  image: string | null;
  favicon: string | null;
  themeColor: string | null;
  language: string | null;
  manifest: WebAppManifest | null;
  isPwa: boolean;
  hasServiceWorker: boolean;
  feeds: { url: string; title: string | null; type: 'rss' | 'atom' | 'json' }[];
  social: Record<string, string>;
  tech: string[];
  screenshots: { desktop: Screenshot | null; og: Screenshot | null };
  reputation: { verdict: 'clean' | 'flag' | 'malicious' | 'unknown'; score: number | null; source: string } | null;
  adult: boolean;
  flags: string[];
  ai: { provider: string; model: string };
  batchId: string;
  submittedBy: { account: string | null; ip: string | null };
  submittedAt: string;
}

export interface StageResult {
  status: StageStatus;
  reason: string | null;
  at: number | null;
}

export interface PublicItem {
  id: string;
  seq: number;
  origin: string;
  input: string;
  state: ItemState;
  stage: StageName | null;
  stages: Record<StageName, StageResult>;
  reason: string | null;
  attempts: number;
  url: string | null;
  title: string | null;
  category: string | null;
  favicon: string | null;
  screenshot: string | null;
  updatedAt: string;
}

export interface BatchStatus {
  id: string;
  createdAt: string;
  total: number;
  counts: Record<ItemState, number>;
  finished: boolean;
  rejectedAtIntake: { input: string; reason: string }[];
  duplicates: number;
  truncated: number;
  items: PublicItem[];
}

export interface SubmitResult {
  batchId: string;
  accepted: number;
  rejected: { input: string; reason: string }[];
  duplicates: number;
  truncated: number;
}

export interface Who {
  account?: string | null;
  ip?: string | null;
}

export interface Limits {
  /** Domains taken from one paste (default 1000). */
  maxPerSubmit?: number;
  /** Per signed-in account per 24 h (default 5000). */
  perAccountPerDay?: number;
  /** Per IP per 24 h for anonymous callers (default 500). */
  perIpPerDay?: number;
  /** Allow submissions without an account (default true). */
  anonymous?: boolean;
}

export interface Store {
  readonly kind: string;
  init(): Promise<void>;
  createBatch(batch: object, items: object[]): Promise<void>;
  getBatch(id: string): Promise<object | null>;
  listItems(batchId: string): Promise<object[]>;
  getItem(id: string): Promise<object | null>;
  claim(opts: { now: number; limit: number; leaseMs: number }): Promise<object[]>;
  updateItem(id: string, patch: object): Promise<void>;
  countItems(opts: { account?: string | null; ip?: string | null; since: number }): Promise<number>;
  pending(): Promise<number>;
}

export interface PageFetcher {
  check(url: string): Promise<URL>;
  page(url: string): Promise<{ url: string; status: number; headers: Record<string, string>; text: string; via: string }>;
  json(url: string): Promise<unknown>;
  c0mpute?: C0mpute;
  mode?: 'first' | 'fallback' | 'off';
}

export interface Shot {
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
  via: string;
}

export interface ScreenshotProvider {
  name: string;
  sizes: ('desktop' | 'og')[];
  available(): Promise<boolean>;
  shoot(url: string, size: 'desktop' | 'og'): Promise<Shot>;
  close?(): Promise<void>;
}

export interface Screenshotter {
  providers: ScreenshotProvider[];
  capture(url: string): Promise<{ desktop?: Shot; og?: Shot; errors: string[] }>;
  close(): Promise<void>;
}

export interface C0mpute {
  name: 'c0mpute';
  configured: boolean;
  transport: 'bridge' | 'cli' | null;
  available(): Promise<string[]>;
  supports(workload: string): Promise<boolean>;
  fetchPage(url: string, opts?: { timeoutMs?: number }): Promise<{ url: string; status: number; headers: Record<string, string>; text: string; via: string }>;
  screenshot(url: string, size?: { width: number; height: number }): Promise<Shot>;
}

export interface Reputation {
  name: string;
  check(host: string): Promise<{ verdict: 'clean' | 'flag' | 'malicious' | 'unknown'; score: number | null; reasons: string[]; source: string }>;
}

export interface BulkSubmitOptions {
  adapter: SiteAdapter;
  store?: Store;
  fetcher?: PageFetcher;
  /** Options for the default createPageFetcher(). */
  fetch?: Parameters<typeof createPageFetcher>[0];
  screenshot?: Screenshotter | { capture(url: string): Promise<{ desktop?: Shot; og?: Shot; errors: string[] }> } | false;
  /** An @profullstack/ai-providers router, or anything with generateObject(). */
  ai?: { generateObject(req: any): Promise<{ object: any; provider: string; model: string }> };
  reputation?: Reputation | false;
  indexNow?: { key: string; keyLocation?: string; endpoints?: string[] } | false;
  limits?: Limits;
  concurrency?: number;
  maxAttempts?: number;
  backoffMs?: number;
  pollMs?: number;
  leaseMs?: number;
  onEvent?: (e: { type: string; [k: string]: unknown }) => void;
  now?: () => number;
}

export interface BulkSubmit {
  readonly adapter: SiteAdapter;
  readonly store: Store;
  readonly policy: Required<NonNullable<SiteAdapter['policy']>>;
  readonly limits: Required<Limits>;
  submit(blob: unknown, who?: Who & { meta?: object }): Promise<SubmitResult>;
  status(batchId: string): Promise<BatchStatus | null>;
  subscribe(batchId: string, fn: (item: object) => void): () => void;
  tick(): Promise<number>;
  drain(opts?: { timeoutMs?: number }): Promise<void>;
  start(): void;
  stop(): Promise<void>;
  readonly running: boolean;
  readonly active: number;
}

export declare function createBulkSubmit(opts: BulkSubmitOptions): BulkSubmit;
export declare function checkAdapter(adapter: unknown): string[];
export declare function publicItem(item: object): PublicItem;
export declare class Rejection extends Error {
  reason: string;
}
export declare class LimitError extends Error {
  status: number;
  retryAfter?: number;
}
export declare const STAGES: StageName[];
export declare const STATES: ItemState[];

export declare function parseList(blob: unknown, opts?: { max?: number }): { origins: { input: string; origin: string; host: string; key: string }[]; rejected: { input: string; reason: string }[]; duplicates: number; truncated: number };
export declare function normalizeOrigin(input: string): { ok: true; origin: string; host: string; key: string } | { ok: false; reason: string };
export declare function extractCandidates(blob: unknown): string[];

export declare function extractMetadata(html: string, baseUrl: string): Record<string, any>;
export declare function bestIcon(icons: object[], manifestIcons?: object[], origin?: string): { url: string; size: number | null } | null;
export declare function detectParked(html: string, opts?: { finalUrl?: string }): { parked: boolean; reasons: string[]; words: number };
export declare function detectAdult(html: string, meta?: object): { adult: boolean; reasons: string[] };
export declare function detectNoindex(meta?: object, headers?: object): { noindex: boolean; reason: string | null };
export declare function readManifest(json: unknown, manifestUrl: string): WebAppManifest | null;
export declare function visibleText(html: string, max?: number): string;

export declare const DEFAULT_USER_AGENT: string;
export declare function isTransient(err: unknown): boolean;
export declare function createPageFetcher(opts?: {
  userAgent?: string;
  timeoutMs?: number;
  maxBytes?: number;
  hostDelayMs?: number;
  robots?: boolean;
  c0mputeMode?: 'first' | 'fallback' | 'off';
  c0mpute?: Parameters<typeof createC0mpute>[0] | C0mpute;
  allowPrivate?: boolean;
  fetchImpl?: typeof fetch;
  lookup?: (host: string) => Promise<{ address: string }[]>;
}): PageFetcher;
export declare function createC0mpute(opts?: { url?: string; token?: string; cli?: boolean; bin?: string; maxPrice?: number; timeoutMs?: number; fetchImpl?: typeof fetch }): C0mpute;

export declare const SIZES: { desktop: { width: number; height: number }; og: { width: number; height: number } };
export declare function createScreenshotter(opts?: { providers?: ScreenshotProvider[]; sizes?: ('desktop' | 'og')[]; c0mpute?: C0mpute; tronbrowser?: object; playwright?: object }): Screenshotter;
export declare function c0mputeScreenshots(net?: C0mpute): ScreenshotProvider;
export declare function tronbrowserScreenshots(opts?: { endpoint?: string; minGapMs?: number; fetchImpl?: typeof fetch }): ScreenshotProvider;
export declare function playwrightScreenshots(opts?: { launch?: object; userAgent?: string }): ScreenshotProvider;

export declare function createReputation(opts?: { apiKey?: string; baseUrl?: string; malicious?: number; fetchImpl?: typeof fetch }): Reputation;
export declare function judgeReputation(answer: unknown, opts?: { threshold?: number }): { verdict: 'clean' | 'flag' | 'malicious' | 'unknown'; score: number | null; reasons: string[] };

export declare const C0MPUTE_TIMEOUT_MS: number;
export declare const C0MPUTE_SOLO_TIMEOUT_MS: number;
export declare const FREE_C0MPUTE_MODELS: string[];
export declare function createDefaultAi(opts?: object): any;
export declare function describeSite(ai: { generateObject(req: any): Promise<any> }, meta: object, categories: string[], opts?: { site?: string }): Promise<{ short: string; long: string; category: string; tags: string[]; quality: number; spam: boolean; reason: string | null; provider: string; model: string }>;
export declare function normalizeAi(value: unknown, categories: string[]): { short: string; long: string; category: string; tags: string[]; quality: number; spam: boolean; reason: string | null; hype: number };
export declare function buildPrompt(meta: object, categories: string[], opts?: { site?: string }): { system: string; user: string };
export declare function cleanText(s: string, max?: number): string;

export declare const INDEXNOW_ENDPOINTS: string[];
export declare function pingIndexNow(cfg: { key: string; keyLocation?: string; endpoints?: string[] }, urls: string[]): Promise<{ endpoint: string; ok: boolean; status: number | null; error?: string }[]>;

export declare function memoryStore(): Store;
export declare function sqliteStore(db: { prepare(sql: string): any; exec(sql: string): any }, opts?: { prefix?: string }): Store;
export declare function pgStore(query: (sql: string, params?: unknown[]) => Promise<any>, opts?: { prefix?: string }): Store;

export interface HandlerOptions {
  basePath?: string;
  /** Origin used in statusUrl/streamUrl, e.g. "https://pit.world". Default: x-forwarded-proto/host, else the request URL. */
  publicOrigin?: string;
  /** Header holding the client IP when behind Cloudflare/Fly, e.g. "cf-connecting-ip". Default: X-Real-IP, else the last X-Forwarded-For entry. */
  ipHeader?: string;
  identify?: (req: Request) => Who | null | Promise<Who | null>;
  worker?: boolean;
  page?: boolean | PageOptions;
  maxBodyBytes?: number;
  streamPollMs?: number;
}
export declare function createHandler(bulk: BulkSubmit, opts?: HandlerOptions): (request: Request) => Promise<Response | null>;
export declare function clientIp(request: Request, ipHeader?: string): string | null;
export declare function mountHono<T extends { all(path: string, handler: (c: any) => any): any }>(app: T, bulk: BulkSubmit, opts?: HandlerOptions): T;
export declare function fetchHandler(bulk: BulkSubmit, opts?: HandlerOptions): (request: Request) => Promise<Response>;
export declare function nextRoute(bulk: BulkSubmit, opts?: HandlerOptions): { GET: (req: Request) => Promise<Response>; POST: (req: Request) => Promise<Response> };

export interface PageOptions {
  action?: string;
  title?: string;
  intro?: string;
  placeholder?: string;
  button?: string;
  nonce?: string;
  lang?: string;
  pageTitle?: string;
  head?: string;
}
export declare const STYLES: string;
export declare const SCRIPT: string;
export declare function renderWidget(opts?: PageOptions): string;
export declare function renderPage(opts?: PageOptions): string;

export interface McpTool {
  name: string;
  description: string;
  inputSchema: object;
  handler(args: any, ctx?: any): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>;
}
export declare const TOOL_SCHEMAS: { submit_domains: object; batch_status: object };
export declare function mcpTools(bulk: BulkSubmit, opts?: { identify?: (ctx: any) => Who | null | Promise<Who | null>; site?: string }): McpTool[];
export declare function remoteMcpTools(apiUrl: string, opts?: { token?: string; fetchImpl?: typeof fetch }): McpTool[];
export declare function callTool(tools: McpTool[], name: string, args: any, ctx?: any): ReturnType<McpTool['handler']>;
