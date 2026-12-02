import { describe, expect, it } from 'vitest';
import { bestIcon, detectAdult, detectNoindex, detectParked, extractMetadata, readManifest } from '../src/html.js';
import { GOOD_HTML, MANIFEST } from './helpers.js';

describe('extractMetadata', () => {
  it('reads title, description, images, icons, feeds, manifest, social and tech', () => {
    const m = extractMetadata(GOOD_HTML, 'https://acme.dev/');
    expect(m.title).toBe('Acme Builder - ship faster');
    expect(m.description).toMatch(/compiles TypeScript/);
    expect(m.image).toBe('https://acme.dev/og.png');
    expect(m.themeColor).toBe('#123456');
    expect(m.lang).toBe('en');
    expect(m.manifestUrl).toBe('https://acme.dev/manifest.webmanifest');
    expect(m.feeds).toEqual([{ url: 'https://acme.dev/feed.xml', title: 'Blog', type: 'rss' }]);
    expect(m.social).toEqual({ github: 'https://github.com/acme/builder', x: 'https://x.com/acmebuilder' });
    expect(m.icons.map((i) => i.url)).toEqual(['https://acme.dev/favicon-32.png', 'https://acme.dev/apple.png']);
    expect(m.hasServiceWorker).toBe(true);
  });
  it('decodes entities and prefers og:title', () => {
    const m = extractMetadata('<html><head><title>A &amp; B</title><meta property="og:title" content="Tom &#39;n&#x27; Jerry"></head></html>', 'https://x.io/');
    expect(m.title).toBe("Tom 'n' Jerry");
    expect(m.htmlTitle).toBe('A & B');
  });
});

describe('readManifest + bestIcon', () => {
  it('detects an installable PWA and picks the biggest icon', () => {
    const man = readManifest(MANIFEST, 'https://acme.dev/manifest.webmanifest');
    expect(man.isPwa).toBe(true);
    expect(man.startUrl).toBe('https://acme.dev/');
    const m = extractMetadata(GOOD_HTML, 'https://acme.dev/');
    expect(bestIcon(m.icons, man.icons, 'https://acme.dev')).toEqual({ url: 'https://acme.dev/icon-512.png', size: 512 });
  });
  it('is not a PWA without display mode or big icon', () => {
    expect(readManifest({ name: 'x', icons: [{ src: '/i.png', sizes: '48x48' }], display: 'browser', start_url: '/' }, 'https://x.io/m.json').isPwa).toBe(false);
  });
  it('falls back to /favicon.ico', () => {
    expect(bestIcon([], [], 'https://x.io')).toEqual({ url: 'https://x.io/favicon.ico', size: null });
  });
});

describe('detectParked', () => {
  it('flags for-sale and parking pages', () => {
    expect(detectParked('<html><body><h1>example.com</h1><p>This domain is for sale! Make an offer on this domain today.</p></body></html>').parked).toBe(true);
    expect(detectParked('<html><body>Related Searches: cheap flights, car insurance</body></html>').parked).toBe(true);
    expect(detectParked('<html><head><title>Welcome to nginx!</title></head><body><h1>Welcome to nginx!</h1></body></html>').parked).toBe(true);
    expect(detectParked('<html><body>hi</body></html>', { finalUrl: 'https://www.hugedomains.com/domain_profile.cfm?d=x' }).parked).toBe(true);
    expect(detectParked('<script>window.location.href="/lander"</script><script>window.location = "https://sedoparking.com/x"</script>').parked).toBe(true);
  });
  it('does not flag a real page that mentions parking once', () => {
    expect(detectParked(GOOD_HTML.replace('<h1>', '<p>We wrote about domain parking scams.</p><h1>')).parked).toBe(false);
  });
});

describe('detectAdult / detectNoindex', () => {
  it('uses the RTA label, rating meta and title terms', () => {
    expect(detectAdult('<meta name="RATING" content="RTA-5042-1996-1400-1577-RTA">', {}).adult).toBe(true);
    expect(detectAdult('', { rating: 'adult' }).adult).toBe(true);
    expect(detectAdult('', { title: 'Free XXX videos' }).adult).toBe(true);
    expect(detectAdult(GOOD_HTML, { title: 'Acme Builder' }).adult).toBe(false);
  });
  it('reads meta robots and X-Robots-Tag', () => {
    expect(detectNoindex({ robots: 'noindex, nofollow' }, {}).noindex).toBe(true);
    expect(detectNoindex({}, { 'x-robots-tag': 'noindex' }).noindex).toBe(true);
    expect(detectNoindex({}, { 'x-robots-tag': 'googlebot: noindex' }).noindex).toBe(false);
    expect(detectNoindex({ robots: 'index, follow' }, {}).noindex).toBe(false);
  });
});
