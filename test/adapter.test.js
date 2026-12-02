import { describe, expect, it, vi } from 'vitest';
import { checkAdapter, createBulkSubmit, LimitError } from '../src/core.js';
import { CATEGORIES, GOOD_HTML, MANIFEST, cleanReputation, fakeAdapter, fakeAi, fakeFetcher, fakeShots, page } from './helpers.js';

describe('adapter contract', () => {
  it('accepts the minimal adapter', () => {
    expect(checkAdapter({ name: 'x', categories: () => [], exists: async () => false, upsert: async () => ({ url: 'u' }) })).toEqual([]);
  });
  it('names every missing or wrong member', () => {
    expect(checkAdapter(null)).toEqual(['adapter must be an object']);
    expect(checkAdapter({ policy: { adult: 'maybe', minQuality: 200 } })).toEqual([
      'adapter.name must be a non-empty string',
      'adapter.categories() must be a function returning string[]',
      'adapter.exists(origin) must be a function returning boolean',
      'adapter.upsert(record) must be a function returning { url }',
      "adapter.policy.adult must be 'reject', 'flag' or 'allow'",
      'adapter.policy.minQuality must be 0 to 100',
    ]);
    expect(() => createBulkSubmit({ adapter: { name: 'x' } })).toThrow(/bad adapter/);
  });

  it('hands upsert a complete record and stores images through saveImage', async () => {
    const saveImage = vi.fn(async ({ kind, origin }) => `https://cdn.test.dir/${new URL(origin).host}/${kind}.png`);
    const adapter = fakeAdapter({ saveImage });
    const upsert = vi.spyOn(adapter, 'upsert');
    const fetcher = fakeFetcher({ 'https://acme.dev/': page(GOOD_HTML) }, { manifests: { 'https://acme.dev/manifest.webmanifest': MANIFEST } });
    const bulk = createBulkSubmit({ adapter, fetcher, ai: fakeAi(), screenshot: fakeShots, reputation: cleanReputation, indexNow: false });
    const { batchId } = await bulk.submit('acme.dev');
    await bulk.drain();
    const rec = upsert.mock.calls[0][0];
    expect(rec).toMatchObject({
      origin: 'https://acme.dev',
      url: 'https://acme.dev/',
      host: 'acme.dev',
      name: 'Acme Builder',
      shortDescription: 'A build tool for TypeScript monorepos.',
      category: 'Developer Tools',
      tags: ['build', 'typescript'],
      quality: 82,
      favicon: 'https://acme.dev/icon-512.png',
      image: 'https://acme.dev/og.png',
      themeColor: '#123456',
      language: 'en',
      isPwa: true,
      feeds: [{ url: 'https://acme.dev/feed.xml', title: 'Blog', type: 'rss' }],
      social: { github: 'https://github.com/acme/builder', x: 'https://x.com/acmebuilder' },
      screenshots: { desktop: { url: 'https://cdn.test.dir/acme.dev/screenshot.png', width: 1440, height: 900, via: 'fake', mime: 'image/png' }, og: null },
      reputation: { verdict: 'clean', score: 0, source: 'fake' },
      adult: false,
      flags: [],
      ai: { provider: 'fake', model: 'fake-1' },
      batchId,
    });
    expect(saveImage).toHaveBeenCalledOnce();
    const s = await bulk.status(batchId);
    expect(s.items[0]).toMatchObject({ state: 'done', title: 'Acme Builder', category: 'Developer Tools', screenshot: 'https://cdn.test.dir/acme.dev/screenshot.png' });
    expect(Object.values(s.items[0].stages).map((x) => x.status)).toEqual(['pass', 'pass', 'pass', 'pass']);
  });

  it('applies policy: adult reject/flag, minQuality, spam, malicious reputation', async () => {
    const routes = { 'https://xxx.site/': page('<html><head><title>Free XXX videos</title></head><body>hi</body></html>'), 'https://meh.site/': page(GOOD_HTML), 'https://bad.site/': page(GOOD_HTML) };
    const rep = { name: 'fake', check: async (h) => (h === 'bad.site' ? { verdict: 'malicious', score: 90, reasons: ['abuse.ch: botnet_cc'], source: 'fake' } : { verdict: 'clean', score: 0, reasons: [], source: 'fake' }) };
    const bulk = createBulkSubmit({ adapter: fakeAdapter({ policy: { minQuality: 50 } }), fetcher: fakeFetcher(routes), ai: fakeAi({ short: 'x', long: 'y', category: 'Games', tags: [], quality: 20, spam: false }), screenshot: fakeShots, reputation: rep });
    const { batchId } = await bulk.submit('xxx.site meh.site bad.site');
    await bulk.drain();
    const s = await bulk.status(batchId);
    expect(s.items.map((i) => [i.origin, i.state, i.stage])).toEqual([
      ['https://xxx.site', 'rejected', 'scan'],
      ['https://meh.site', 'rejected', 'enrich'],
      ['https://bad.site', 'rejected', 'scan'],
    ]);
    expect(s.items[0].reason).toMatch(/^adult content/);
    expect(s.items[1].reason).toBe('quality 20 is under 50');
    expect(s.items[2].reason).toBe('malicious per fake: abuse.ch: botnet_cc');

    const flagging = createBulkSubmit({ adapter: fakeAdapter({ policy: { adult: 'flag' } }), fetcher: fakeFetcher(routes), ai: fakeAi(), screenshot: fakeShots, reputation: cleanReputation });
    const b2 = await flagging.submit('xxx.site');
    await flagging.drain();
    const s2 = await flagging.status(b2.batchId);
    expect(s2.items[0]).toMatchObject({ state: 'done' });
    expect(s2.items[0].stages.scan.status).toBe('flag');
  });

  it('enforces per-IP daily caps and anonymous=false', async () => {
    const bulk = createBulkSubmit({ adapter: fakeAdapter(), fetcher: fakeFetcher({}), ai: fakeAi(), screenshot: false, reputation: false, limits: { perIpPerDay: 3 } });
    const r = await bulk.submit('a.com b.com', { ip: '198.51.100.1' });
    expect(r.accepted).toBe(2);
    const r2 = await bulk.submit('c.com d.com e.com', { ip: '198.51.100.1' });
    expect(r2).toMatchObject({ accepted: 1, truncated: 2 });
    await expect(bulk.submit('f.com', { ip: '198.51.100.1' })).rejects.toBeInstanceOf(LimitError);
    await expect(bulk.submit('f.com', { ip: '198.51.100.2' })).resolves.toMatchObject({ accepted: 1 });
    const closed = createBulkSubmit({ adapter: fakeAdapter(), fetcher: fakeFetcher({}), ai: fakeAi(), limits: { anonymous: false } });
    await expect(closed.submit('a.com', { ip: '1.2.3.4' })).rejects.toMatchObject({ status: 401 });
    await expect(bulk.submit('not-a-domain', {})).rejects.toMatchObject({ status: 400 });
  });

  it('only offers the adapter categories to the model', async () => {
    const ai = fakeAi();
    const bulk = createBulkSubmit({ adapter: fakeAdapter(), fetcher: fakeFetcher({ 'https://acme.dev/': page(GOOD_HTML) }), ai, screenshot: false, reputation: false });
    await bulk.submit('acme.dev');
    await bulk.drain();
    expect(ai.calls[0].system).toContain(JSON.stringify(CATEGORIES));
    expect(ai.calls[0].user).toContain('Acme Builder');
  });
});
