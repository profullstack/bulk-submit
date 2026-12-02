import { describe, expect, it } from 'vitest';
import { createBulkSubmit } from '../src/core.js';
import { createPageFetcher } from '../src/fetch.js';
import { GOOD_HTML, cleanReputation, fakeAdapter, fakeAi, fakeFetcher, fakeShots, page } from './helpers.js';

const PARKED = '<html><head><title>parked.biz</title></head><body>This domain is for sale. Buy this domain.</body></html>';

function engine(routes, extra = {}) {
  const adapter = fakeAdapter(extra.adapter);
  const bulk = createBulkSubmit({ adapter, fetcher: fakeFetcher(routes, extra.fetcher), ai: fakeAi(), screenshot: fakeShots, reputation: cleanReputation, backoffMs: 1, ...extra.opts });
  return { bulk, adapter };
}

async function run(bulk, blob) {
  const { batchId } = await bulk.submit(blob, { ip: '203.0.113.9' });
  await bulk.drain({ timeoutMs: 10_000 });
  return bulk.status(batchId);
}

describe('validate stage', () => {
  it('rejects private targets (SSRF guard), DNS failures and parked pages with reasons', async () => {
    const { bulk } = engine(
      { 'https://parked.biz/': page(PARKED), 'https://good.dev/': page(GOOD_HTML) },
      { fetcher: { privateHosts: ['intranet.corp-site.com'] } },
    );
    const s = await run(bulk, 'intranet.corp-site.com\nnxdomain-nope.com\nparked.biz\ngood.dev');
    const by = Object.fromEntries(s.items.map((i) => [i.origin, i]));
    expect(by['https://intranet.corp-site.com']).toMatchObject({ state: 'rejected', reason: expect.stringMatching(/private address.*SSRF/) });
    expect(by['https://intranet.corp-site.com'].stages.validate.status).toBe('fail');
    expect(by['https://nxdomain-nope.com']).toMatchObject({ state: 'rejected', reason: 'DNS does not resolve' });
    expect(by['https://parked.biz']).toMatchObject({ state: 'rejected', reason: expect.stringMatching(/^parked or for-sale page: domain for sale/) });
    expect(by['https://good.dev']).toMatchObject({ state: 'done', url: 'https://test.dir/sites/good.dev' });
    expect(s.counts).toMatchObject({ done: 1, rejected: 3, failed: 0, queued: 0, running: 0 });
    expect(s.finished).toBe(true);
  });

  it('rejects non-HTML, HTTP errors, plain-HTTP redirects and already-listed sites', async () => {
    const { bulk } = engine(
      {
        'https://pdf.site/': page('%PDF-1.4', { type: 'application/pdf' }),
        'https://gone.site/': page('', { status: 410 }),
        'https://downgrade.site/': page(GOOD_HTML, { url: 'http://downgrade.site/' }),
        'https://dupe.site/': page(GOOD_HTML),
      },
      { adapter: { exists: async (o) => o === 'https://dupe.site' } },
    );
    const s = await run(bulk, 'pdf.site gone.site downgrade.site dupe.site');
    expect(s.items.map((i) => [i.origin, i.reason])).toEqual([
      ['https://pdf.site', 'homepage is not HTML (application/pdf)'],
      ['https://gone.site', 'homepage answered HTTP 410'],
      ['https://downgrade.site', 'redirects to plain HTTP (http://downgrade.site/)'],
      ['https://dupe.site', 'already listed (https://dupe.site)'],
    ]);
  });

  it('retries a transient failure, then resumes from the failed stage', async () => {
    const { bulk, adapter } = engine({
      'https://flaky.site/': (n) => (n === 1 ? Object.assign(new Error('503 from https://flaky.site/'), { code: 'status', status: 503 }) : page(GOOD_HTML)),
    });
    const s = await run(bulk, 'flaky.site');
    expect(s.items[0]).toMatchObject({ state: 'done', attempts: 1 });
    expect(adapter.listed.size).toBe(1);
  });

  it('gives up after maxAttempts with state failed', async () => {
    const { bulk } = engine({ 'https://down.site/': () => Object.assign(new Error('timed out'), { code: 'timeout' }) }, { opts: { maxAttempts: 2 } });
    const s = await run(bulk, 'down.site');
    expect(s.items[0]).toMatchObject({ state: 'failed', reason: 'timed out' });
    expect(s.items[0].stages.validate.status).toBe('fail');
  });
});

describe('createPageFetcher SSRF guard (real fetcher, fake DNS)', () => {
  it('refuses hosts that resolve to private, loopback, link-local or CGNAT addresses', async () => {
    const addrs = { 'a.test-ssrf.com': '10.1.2.3', 'b.test-ssrf.com': '127.0.0.1', 'c.test-ssrf.com': '169.254.169.254', 'd.test-ssrf.com': '100.64.0.1', 'e.test-ssrf.com': '::ffff:192.168.1.1', 'f.test-ssrf.com': 'fd00::1' };
    const f = createPageFetcher({ lookup: async (h) => [{ address: addrs[h] }], fetchImpl: async () => new Response('should not be called') });
    for (const host of Object.keys(addrs)) await expect(f.check(`https://${host}/`), host).rejects.toMatchObject({ code: 'blocked' });
  });
  it('allows a public address', async () => {
    const f = createPageFetcher({ lookup: async () => [{ address: '93.184.215.14' }] });
    await expect(f.check('https://public.example.net/')).resolves.toBeTruthy();
  });
  it('re-checks redirect hops: a public page redirecting to a private host is refused', async () => {
    const f = createPageFetcher({
      robots: false,
      hostDelayMs: 0,
      lookup: async (h) => [{ address: h === 'evil.test-ssrf.com' ? '93.184.215.14' : '10.0.0.5' }],
      fetchImpl: async (url) => (url.startsWith('https://evil.') ? new Response('', { status: 302, headers: { location: 'https://metadata.test-ssrf.com/' } }) : new Response('<html>secret</html>')),
    });
    await expect(f.page('https://evil.test-ssrf.com/')).rejects.toMatchObject({ code: 'blocked' });
  });

  it('accepts valid HTML5 that omits html/head/body/title when served as text/html (danluu.com shape)', async () => {
    const bare = '<style>body{max-width:40em}</style><meta name=viewport content="width=device-width"><ul><li><a href=/a/>Post</a></ul>';
    const { bulk } = engine({ 'https://bare.dev/': page(bare) });
    const s = await run(bulk, 'bare.dev');
    expect(s.items[0].stages.validate.status).not.toBe('fail');
  });
});
