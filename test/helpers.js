/** Fakes shared by the unit tests: no network anywhere. */
export const CATEGORIES = ['Developer Tools', 'Productivity', 'News & Media', 'Games'];

export function fakeAdapter(overrides = {}) {
  const listed = new Map();
  return {
    name: 'test.dir',
    categories: () => CATEGORIES,
    exists: async (origin) => listed.has(origin),
    upsert: async (record) => {
      listed.set(record.origin, record);
      return { url: `https://test.dir/sites/${record.host}` };
    },
    listed,
    ...overrides,
  };
}

export const page = (body, { head = '', status = 200, type = 'text/html; charset=utf-8', url } = {}) => ({ body, head, status, type, url });

export const GOOD_HTML = `<!doctype html><html lang="en"><head>
<title>Acme Builder - ship faster</title>
<meta name="description" content="Acme Builder compiles TypeScript projects and deploys them.">
<meta property="og:image" content="/og.png"><meta name="theme-color" content="#123456">
<link rel="icon" href="/favicon-32.png" sizes="32x32"><link rel="apple-touch-icon" href="/apple.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="alternate" type="application/rss+xml" href="/feed.xml" title="Blog">
</head><body><h1>Acme Builder</h1><p>${'Acme Builder is a build tool for TypeScript monorepos. '.repeat(40)}</p>
<a href="https://github.com/acme/builder">GitHub</a><a href="https://x.com/acmebuilder">X</a>
<script>navigator.serviceWorker.register('/sw.js')</script></body></html>`;

export const MANIFEST = { name: 'Acme Builder', short_name: 'Acme', display: 'standalone', start_url: '/', icons: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }], theme_color: '#123456' };

/**
 * A fetcher with the same surface as createPageFetcher(), serving canned pages.
 * routes: { 'https://host/': page | Error | (n) => page|Error }
 */
export function fakeFetcher(routes = {}, { manifests = {}, privateHosts = [] } = {}) {
  const calls = { page: 0 };
  const hits = new Map();
  return {
    calls,
    c0mpute: { configured: false },
    async check(url) {
      const host = new URL(url).hostname;
      if (privateHosts.includes(host)) throw Object.assign(new Error(`${host} resolves to a private address`), { code: 'blocked' });
      if (host.startsWith('nxdomain')) throw Object.assign(new Error(`no address for ${host} (ENOTFOUND)`), { code: 'network', dnsCode: 'ENOTFOUND' });
    },
    async page(url) {
      calls.page++;
      await this.check(url);
      let r = routes[url];
      const n = (hits.get(url) ?? 0) + 1;
      hits.set(url, n);
      if (typeof r === 'function') r = r(n);
      if (!r) throw Object.assign(new Error(`404 from ${url}`), { code: 'status', status: 404 });
      if (r instanceof Error) throw r;
      if (r.status >= 400) throw Object.assign(new Error(`${r.status} from ${url}`), { code: 'status', status: r.status });
      return { url: r.url ?? url, status: r.status, headers: { 'content-type': r.type, ...(r.headers ?? {}) }, text: r.body, via: 'local' };
    },
    async json(url) {
      if (manifests[url]) return manifests[url];
      throw Object.assign(new Error('404'), { code: 'status', status: 404 });
    },
  };
}

export function fakeAi(answer = { short: 'A build tool for TypeScript monorepos.', long: 'Acme Builder compiles TypeScript monorepos and deploys them. It publishes an RSS feed.', category: 'developer tools', tags: ['Build', 'TypeScript'], quality: 82, spam: false, reason: 'Real product.' }) {
  const calls = [];
  return {
    calls,
    async generateObject(req) {
      calls.push(req);
      const raw = typeof answer === 'function' ? answer(calls.length) : answer;
      if (raw instanceof Error) throw raw;
      return { object: req.schema(raw), provider: 'fake', model: 'fake-1' };
    },
  };
}

export const cleanReputation = { name: 'fake', check: async () => ({ verdict: 'clean', score: 0, reasons: [], source: 'fake' }) };

export const fakeShots = {
  async capture() {
    return { desktop: { bytes: new Uint8Array([137, 80, 78, 71]), mime: 'image/png', width: 1440, height: 900, via: 'fake' }, errors: [] };
  },
};
