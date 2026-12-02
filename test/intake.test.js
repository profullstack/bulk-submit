import { describe, expect, it } from 'vitest';
import { extractCandidates, normalizeOrigin, parseList } from '../src/intake.js';

describe('normalizeOrigin', () => {
  it('turns bare domains and URLs into https origins', () => {
    expect(normalizeOrigin('Example.COM')).toMatchObject({ ok: true, origin: 'https://example.com' });
    expect(normalizeOrigin('http://www.example.com/a/b?c=1#d')).toMatchObject({ ok: true, origin: 'https://www.example.com', key: 'example.com' });
    expect(normalizeOrigin('//cdn.example.org/x')).toMatchObject({ ok: true, origin: 'https://cdn.example.org' });
    expect(normalizeOrigin('example.com.')).toMatchObject({ ok: true, origin: 'https://example.com' });
    expect(normalizeOrigin('https://bücher.de')).toMatchObject({ ok: true, origin: 'https://xn--bcher-kva.de' });
  });

  it('drops junk with a reason', () => {
    const bad = {
      '': 'empty',
      'foo@bar.com': 'an email address, not a site',
      'mailto:a@b.co': 'an email address, not a site',
      localhost: 'not a public domain (no TLD)',
      '10.0.0.1': 'an IP address, not a domain',
      'http://[::1]/': 'an IP address, not a domain',
      'ftp://example.com': 'unsupported scheme ftp:',
      'https://user:pw@example.com': 'URL carries credentials',
      'example.com:8080': 'non-standard port',
      'printer.local': 'reserved TLD .local',
      'thing.internal': 'reserved TLD .internal',
      'a_b.com': 'invalid hostname',
      '-bad.com': 'invalid hostname',
    };
    for (const [input, reason] of Object.entries(bad)) expect(normalizeOrigin(input), input).toEqual({ ok: false, reason });
  });
});

describe('extractCandidates', () => {
  it('splits plain text on newlines, commas, semicolons and spaces', () => {
    expect(extractCandidates('a.com, b.com;c.com\nd.com  e.com\t"f.com".')).toEqual(['a.com', 'b.com', 'c.com', 'd.com', 'e.com', 'f.com']);
  });
  it('reads JSON arrays of strings and objects, and wrapped lists', () => {
    expect(extractCandidates('["a.com", {"url": "https://b.com"}, {"domain": "c.com"}]')).toEqual(['a.com', 'https://b.com', 'c.com']);
    expect(extractCandidates('{"domains": ["x.io", "y.io"]}')).toEqual(['x.io', 'y.io']);
    expect(extractCandidates(['p.dev\nq.dev', { website: 'r.dev' }])).toEqual(['p.dev', 'q.dev', 'r.dev']);
  });
  it('reads CSV by its url/domain column', () => {
    expect(extractCandidates('name,website,notes\nAcme,acme.com,"big, co"\nFoo,"https://foo.io",x')).toEqual(['acme.com', 'https://foo.io']);
  });
  it('reads OPML htmlUrl, then xmlUrl', () => {
    const opml = `<?xml version="1.0"?><opml><body><outline text="A" htmlUrl="https://a.blog/" xmlUrl="https://a.blog/feed"/><outline text="B" xmlUrl="https://b.blog/rss?x=1&amp;y=2"/></body></opml>`;
    expect(extractCandidates(opml)).toEqual(['https://a.blog/', 'https://b.blog/rss?x=1&y=2']);
  });
});

describe('parseList', () => {
  it('dedupes with and without www, reports rejects, caps at max', () => {
    const r = parseList('a.com\nwww.a.com\nhttps://a.com/x\nb.com\nnot a domain\nc.com\nd.com', { max: 3 });
    expect(r.origins.map((o) => o.origin)).toEqual(['https://a.com', 'https://b.com', 'https://c.com']);
    expect(r.duplicates).toBe(2);
    expect(r.truncated).toBe(1);
    expect(r.rejected.map((x) => x.input)).toEqual(['not', 'a', 'domain']);
  });
  it('handles thousands of lines quickly', () => {
    const blob = Array.from({ length: 5000 }, (_, i) => `site${i}.example.net`).join('\n');
    const t = Date.now();
    const r = parseList(blob, { max: 10_000 });
    expect(r.origins).toHaveLength(5000);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
