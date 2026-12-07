import { Script, runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { applyEdits, createBulkSubmit, LimitError } from '../src/core.js';
import { createHandler } from '../src/http.js';
import { findBacklink } from '../src/badge.js';
import { DEFAULT_NETWORKS, renderShare, shareClientSource, shareLinks } from '../src/share.js';
import { renderGuidedWidget } from '../src/guided.js';
import { mcpTools, callTool } from '../src/mcp.js';
import { CATEGORIES, GOOD_HTML, cleanReputation, fakeAdapter, fakeAi, fakeFetcher, fakeShots, page } from './helpers.js';

const BADGE = '<footer><a href="https://test.dir/?ref=badge">Listed on test.dir</a></footer>';

function make({ html = GOOD_HTML, badge, adapter = fakeAdapter(), now, holdMs } = {}) {
  const routes = { 'https://acme.dev/': () => page(typeof html === 'function' ? html() : html) };
  const bulk = createBulkSubmit({ adapter, fetcher: fakeFetcher(routes), ai: fakeAi(), screenshot: fakeShots, reputation: cleanReputation, indexNow: false, pollMs: 20, badge, now, review: holdMs ? { holdMs } : undefined });
  return { bulk, adapter };
}

/** Tick until the first item of the batch satisfies `until`. */
async function settle(bulk, batchId, until) {
  for (let i = 0; i < 200; i++) {
    await bulk.tick();
    const s = await bulk.status(batchId);
    if (until(s.items[0], s)) return s;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('did not settle');
}

describe('guided flow: hold, review, publish', () => {
  it('holds a reviewed submission before publish, then publishes it with the edits', async () => {
    const { bulk, adapter } = make();
    const { batchId } = await bulk.submit('acme.dev', { review: true });
    const s = await settle(bulk, batchId, (i) => i.awaiting === 'review');
    expect(s.finished).toBe(false);
    expect(adapter.listed.size).toBe(0);
    expect(s.items[0]).toMatchObject({ state: 'queued', inlineShot: true, review: { name: 'Acme Builder - ship faster', category: 'Developer Tools' } });
    expect(s.items[0].stages.publish.status).toBe('review');
    expect(s.guided).toMatchObject({ categories: CATEGORIES, holdMinutes: 30, badge: null });

    await expect(bulk.review(batchId, { category: 'Nope' })).rejects.toThrow(/unknown category/);
    await expect(bulk.review(batchId, { shortDescription: 'Buy at https://spam.example' })).rejects.toThrow(/links/);
    await bulk.review(batchId, { name: 'Acme <b>Builder</b> Pro', category: 'productivity', tags: 'Build, TS, build' });
    const done = await settle(bulk, batchId, (i) => i.state === 'done');
    expect(done.finished).toBe(true);
    expect(done.items[0]).toMatchObject({ url: 'https://test.dir/sites/acme.dev', awaiting: null });
    expect(adapter.listed.get('https://acme.dev')).toMatchObject({ name: 'Acme Builder Pro', category: 'Productivity', tags: ['build', 'ts'], edited: true });
    await expect(bulk.review(batchId)).rejects.toMatchObject({ status: 409 });
  });

  it('publishes by itself when the hold runs out', async () => {
    let t = 1_700_000_000_000;
    const { bulk, adapter } = make({ now: () => t, holdMs: 60_000 });
    const { batchId } = await bulk.submit('acme.dev', { review: true });
    await settle(bulk, batchId, (i) => i.awaiting === 'review');
    await bulk.tick();
    expect(adapter.listed.size).toBe(0);
    t += 61_000;
    await settle(bulk, batchId, (i) => i.state === 'done');
    expect(adapter.listed.get('https://acme.dev').edited).toBeUndefined();
  });

  it('withdraws a held listing so it is never published, and refuses a published one', async () => {
    const { bulk, adapter } = make();
    const { batchId } = await bulk.submit('acme.dev', { review: true });
    await settle(bulk, batchId, (i) => i.awaiting === 'review');
    const h = createHandler(bulk, { worker: false });
    const res = await h(new Request(`https://s.test/api/submit/bulk/${batchId}/withdraw`, { method: 'POST' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: 'rejected', reason: 'withdrawn' });
    for (let i = 0; i < 5; i++) await bulk.tick();
    expect(adapter.listed.size).toBe(0);
    expect((await bulk.status(batchId)).finished).toBe(true);
    await expect(bulk.review(batchId)).rejects.toMatchObject({ status: 409 });

    const second = await bulk.submit('acme.dev');
    await bulk.drain();
    await expect(bulk.withdraw(second.batchId)).rejects.toMatchObject({ status: 409 });
    await expect(bulk.withdraw('b_missing')).rejects.toMatchObject({ status: 404 });
  });

  it('leaves an ordinary bulk submission alone', async () => {
    const { bulk, adapter } = make();
    const { batchId } = await bulk.submit('acme.dev');
    await bulk.drain();
    const s = await bulk.status(batchId);
    expect(s.guided).toBeUndefined();
    expect(s.items[0].awaiting).toBeUndefined();
    expect(adapter.listed.size).toBe(1);
  });
});

describe('badge', () => {
  it('finds a backlink, ignores comments and other hosts, reports nofollow', () => {
    expect(findBacklink(BADGE, 'test.dir')).toEqual({ found: true, href: 'https://test.dir/?ref=badge', nofollow: false });
    expect(findBacklink('<a href=https://www.test.dir/x>x</a>', 'test.dir').found).toBe(true);
    expect(findBacklink('<a href="https://sub.test.dir/">x</a>', 'test.dir').found).toBe(true);
    expect(findBacklink(`<!-- ${BADGE} -->`, 'test.dir').found).toBe(false);
    expect(findBacklink(`<!-- a --><!-- unclosed ${BADGE}`, 'test.dir').found).toBe(false);
    expect(findBacklink(`<!-- a -->${BADGE}<!-- b -->`, 'test.dir').found).toBe(true);
    // Hostile input stays linear: 200k unclosed comment openers return at once.
    expect(findBacklink('<!--'.repeat(200_000), 'test.dir').found).toBe(false);
    expect(findBacklink('<a href="https://nottest.dir/">x</a><a href="https://evil.example/?u=test.dir">y</a>', 'test.dir').found).toBe(false);
    expect(findBacklink('<a rel="nofollow noopener" href="https://test.dir/">x</a>', 'test.dir')).toMatchObject({ found: true, nofollow: true });
  });

  it('verifies during the hold and marks the record', async () => {
    let html = GOOD_HTML;
    const { bulk, adapter } = make({ html: () => html, badge: { url: 'https://test.dir/' } });
    const { batchId } = await bulk.submit('acme.dev', { review: true });
    const s = await settle(bulk, batchId, (i) => i.awaiting === 'review');
    expect(s.guided.badge).toMatchObject({ required: false, host: 'test.dir' });
    expect(s.guided.badge.html).toContain('href="https://test.dir/"');
    expect(await bulk.verifyBadge(batchId)).toMatchObject({ verified: false, reason: 'no link to test.dir on https://acme.dev/' });
    html = GOOD_HTML.replace('</body>', `${BADGE}</body>`);
    expect(await bulk.verifyBadge(batchId)).toMatchObject({ verified: true });
    await bulk.review(batchId);
    await settle(bulk, batchId, (i) => i.state === 'done');
    expect(adapter.listed.get('https://acme.dev').badgeVerified).toBe(true);
  });

  it('a required badge blocks review and rejects a site without it; a late badge calls adapter.badgeVerified', async () => {
    const required = make({ badge: { url: 'https://test.dir/', required: true } });
    const a = await required.bulk.submit('acme.dev', { review: true });
    await settle(required.bulk, a.batchId, (i) => i.awaiting === 'review');
    await expect(required.bulk.review(a.batchId)).rejects.toThrow(/badge/);

    const plain = await required.bulk.submit('acme.dev');
    const rejected = await settle(required.bulk, plain.batchId, (i) => i.state === 'rejected');
    expect(rejected.items[0].reason).toMatch(/badge required: no link to test.dir/);

    let html = GOOD_HTML;
    const badgeVerified = vi.fn();
    const late = make({ html: () => html, badge: { url: 'https://test.dir/' }, adapter: fakeAdapter({ badgeVerified }) });
    const b = await late.bulk.submit('acme.dev');
    await settle(late.bulk, b.batchId, (i) => i.state === 'done');
    html = GOOD_HTML.replace('</body>', `${BADGE}</body>`);
    expect((await late.bulk.verifyBadge(b.batchId)).verified).toBe(true);
    expect(badgeVerified).toHaveBeenCalledWith(expect.objectContaining({ origin: 'https://acme.dev', url: 'https://test.dir/sites/acme.dev' }));
  });
});

describe('guided HTTP routes and MCP tools', () => {
  it('serves the page, takes { url, review }, reviews, verifies and serves the screenshot', async () => {
    const { bulk, adapter } = make({ badge: { url: 'https://test.dir/' } });
    const h = createHandler(bulk, { worker: false });
    const base = 'https://site.test/api/submit/bulk';
    const pageRes = await h(new Request(`${base}/guided`));
    const body = await pageRes.text();
    expect(pageRes.headers.get('content-type')).toMatch(/html/);
    expect(body).toContain('class="guided-submit"');
    expect(body).toContain('data-step="badge"');

    const post = (path, payload) => h(new Request(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }));
    const { batchId } = await (await post('', { url: 'https://acme.dev', review: true })).json();
    expect((await post(`/${batchId}/review`, {})).status).toBe(409);
    await settle(bulk, batchId, (i) => i.awaiting === 'review');

    const shot = await h(new Request(`${base}/${batchId}/shot`));
    expect(shot.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await shot.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));

    expect(await (await post(`/${batchId}/badge`, {})).json()).toMatchObject({ verified: false });
    expect((await post(`/${batchId}/review`, { category: 'Nope' })).status).toBe(400);
    const ok = await post(`/${batchId}/review`, { name: 'Acme' });
    expect(ok.status).toBe(200);
    await settle(bulk, batchId, (i) => i.state === 'done');
    expect(adapter.listed.get('https://acme.dev').name).toBe('Acme');
    expect((await post('/b_missing/review', {})).status).toBe(404);
  });

  it('exposes review_listing, verify_badge and share_links', async () => {
    const { bulk } = make();
    const tools = mcpTools(bulk);
    expect(tools.map((t) => t.name)).toEqual(['submit_domains', 'batch_status', 'review_listing', 'verify_badge', 'share_links']);
    const sub = JSON.parse((await callTool(tools, 'submit_domains', { domains: 'acme.dev', review: true })).content[0].text);
    await settle(bulk, sub.batchId, (i) => i.awaiting === 'review');
    expect((await callTool(tools, 'verify_badge', { batchId: sub.batchId })).isError).toBe(true);
    expect((await callTool(tools, 'review_listing', { batchId: sub.batchId, name: 'Acme' })).isError).toBeUndefined();
    const links = JSON.parse((await callTool(tools, 'share_links', { url: 'https://test.dir/sites/acme.dev', title: 'Acme' })).content[0].text);
    expect(links.find((l) => l.id === 'w3bs').href).toContain('social.w3bs.org/intent/compose');
    await bulk.stop();
  });
});

describe('share links', () => {
  const o = { url: 'https://test.dir/sites/acme.dev?a=1&b=2', title: 'Acme & Co', site: 'test.dir' };

  it('builds one link per network with the URL and text encoded', () => {
    const links = shareLinks(o);
    expect(links.map((l) => l.id)).toEqual(DEFAULT_NETWORKS);
    const by = Object.fromEntries(links.map((l) => [l.id, l.href]));
    const u = encodeURIComponent(o.url);
    const t = encodeURIComponent('Acme & Co, found on test.dir');
    expect(by.x).toBe(`https://x.com/intent/post?text=${t}&url=${u}`);
    expect(by.bluesky).toBe(`https://bsky.app/intent/compose?text=${t}%20${u}`);
    expect(by.w3bs).toBe(`https://social.w3bs.org/intent/compose?text=${t}%20${u}`);
    expect(by.mastodon).toBe(`https://mastodon.social/share?text=${t}%20${u}`);
    expect(by.linkedin).toBe(`https://www.linkedin.com/sharing/share-offsite/?url=${u}`);
    expect(by.reddit).toBe(`https://www.reddit.com/submit?url=${u}&title=${encodeURIComponent('Acme & Co')}`);
    expect(by.hackernews).toBe(`https://news.ycombinator.com/submitlink?u=${u}&t=${encodeURIComponent('Acme & Co')}`);
    expect(by.email).toMatch(/^mailto:\?subject=Acme%20%26%20Co&body=/);
    expect(shareLinks({ ...o, networks: ['w3bs', 'nope', 'x'] }).map((l) => l.id)).toEqual(['w3bs', 'x']);
    expect(() => shareLinks({})).toThrow(/url is required/);
  });

  it('renders an escaped row that works without JavaScript', () => {
    const html = renderShare({ ...o, title: '<script>alert(1)</script>', nonce: 'n1' });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('<style nonce="n1">');
    expect(html.match(/<a data-sh=/g)).toHaveLength(DEFAULT_NETWORKS.length);
    expect(html).toContain('data-sh="copy"');
    expect(renderShare({ ...o, styles: false, script: false, copy: false })).not.toMatch(/<style|<script|data-sh="copy"/);
  });

  it('the browser builders give the same links as the server ones', () => {
    const source = shareClientSource();
    expect(source).not.toContain('<');
    const sandbox = { encodeURIComponent, out: null };
    runInNewContext(`${source};out=JSON.stringify(pfShareLinks(${JSON.stringify({ url: o.url, title: o.title, text: 'Acme & Co, found on test.dir' })}))`, sandbox);
    expect(JSON.parse(sandbox.out)).toEqual(shareLinks(o));
  });

  it('the guided page script parses, with and without the badge step', () => {
    for (const badge of [true, false]) {
      const html = renderGuidedWidget({ site: 'test.dir', badge });
      // The page script is the last <script> in the fragment; compile it without running it.
      const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
      expect(script).toContain('pfShareLinks');
      expect(() => new Script(script)).not.toThrow();
      expect(html.includes('data-step="badge"')).toBe(badge);
      // type=url makes the browser refuse a bare "acme.dev" before the script can add https://
      expect(html).toMatch(/<input type="text" name="url"/);
    }
  });
});

describe('applyEdits', () => {
  it('keeps what was not edited and refuses empty text', () => {
    const rec = { name: 'A', shortDescription: 'S', longDescription: 'L', category: 'Games', tags: ['x'] };
    expect(applyEdits(rec, {}, CATEGORIES)).toEqual(rec);
    expect(() => applyEdits(rec, { name: '  ' }, CATEGORIES)).toThrow(LimitError);
  });
  it('strips tags and control characters in one pass, whatever the input', () => {
    const rec = { name: 'A', shortDescription: 'S', longDescription: 'L', category: 'Games', tags: [] };
    expect(applyEdits(rec, { name: 'Acme <b>Builder</b>\tPro <img src=x onerror=1>' }, CATEGORIES).name).toBe('Acme Builder Pro');
    expect(applyEdits(rec, { name: 'a < b > c' }, CATEGORIES).name).toBe('a c');
    expect(applyEdits(rec, { name: `ok ${'<'.repeat(500_000)}` }, CATEGORIES).name).toBe('ok');
  });
});
