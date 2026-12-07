import { describe, expect, it } from 'vitest';
import { createBulkSubmit } from '../src/core.js';
import { createHandler } from '../src/http.js';
import { mcpTools, callTool } from '../src/mcp.js';
import { GOOD_HTML, fakeAdapter, fakeAi, fakeFetcher, fakeShots, cleanReputation, page } from './helpers.js';

const make = () =>
  createBulkSubmit({ adapter: fakeAdapter(), fetcher: fakeFetcher({ 'https://acme.dev/': page(GOOD_HTML) }), ai: fakeAi(), screenshot: fakeShots, reputation: cleanReputation, pollMs: 20 });

describe('HTTP handler', () => {
  it('POST queues, GET reports, SSE streams to done', async () => {
    const bulk = make();
    const h = createHandler(bulk, { streamPollMs: 20 });
    expect(await h(new Request('https://site.test/other'))).toBeNull();

    const res = await h(new Request('https://site.test/api/submit/bulk', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7, 10.0.0.1', 'x-real-ip': '203.0.113.5' }, body: JSON.stringify({ domains: 'acme.dev\nnope' }) }));
    expect(res.status).toBe(202);
    const j = await res.json();
    expect(j).toMatchObject({ accepted: 1, rejected: [{ input: 'nope', reason: 'not a public domain (no TLD)' }], statusUrl: `https://site.test/api/submit/bulk/${j.batchId}` });

    const sse = await h(new Request(`https://site.test/api/submit/bulk/${j.batchId}?stream=1`));
    expect(sse.headers.get('content-type')).toMatch(/event-stream/);
    const text = await sse.text();
    expect(text).toMatch(/event: item/);
    expect(text).toMatch(/event: done/);

    const st = await (await h(new Request(`https://site.test/api/submit/bulk/${j.batchId}`))).json();
    expect(st).toMatchObject({ finished: true, counts: { done: 1 } });
    expect(st.items[0].url).toBe('https://test.dir/sites/acme.dev');
    expect((await bulk.store.listItems(j.batchId))[0].ip).toBe('203.0.113.5');
    await bulk.stop();
  });

  it('takes text/plain and form bodies, 404s unknown batches, 401s when identify refuses', async () => {
    const bulk = make();
    const h = createHandler(bulk, { worker: false, identify: (req) => (req.headers.get('authorization') ? { account: 'u1' } : null) });
    expect((await h(new Request('https://s.test/api/submit/bulk', { method: 'POST', body: 'acme.dev' }))).status).toBe(401);
    const ok = await h(new Request('https://s.test/api/submit/bulk', { method: 'POST', headers: { authorization: 'Bearer x', 'content-type': 'text/plain' }, body: 'acme.dev b.dev' }));
    expect((await ok.json()).accepted).toBe(2);
    const form = new FormData();
    form.set('domains', 'c.dev');
    expect((await (await h(new Request('https://s.test/api/submit/bulk', { method: 'POST', headers: { authorization: 'Bearer x' }, body: form }))).json()).accepted).toBe(1);
    expect((await h(new Request('https://s.test/api/submit/bulk/b_missing'))).status).toBe(404);
  });

  it('serves the paste page with escaped config', async () => {
    const h = createHandler(make(), { worker: false, page: { title: 'Submit <to> tsbb' } });
    const res = await h(new Request('https://s.test/api/submit/bulk'));
    const html = await res.text();
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(html).toContain('Submit &lt;to&gt; tsbb');
    expect(html).toContain('data-action="/api/submit/bulk"');
    expect(html).toContain('class="bulk-submit"');
  });
});

describe('MCP tools', () => {
  it('submit_domains then batch_status', async () => {
    const bulk = make();
    const tools = mcpTools(bulk);
    expect(tools.map((t) => t.name).slice(0, 2)).toEqual(['submit_domains', 'batch_status']);
    const sub = await callTool(tools, 'submit_domains', { domains: ['acme.dev'] }, { ip: '1.2.3.4' });
    const { batchId } = JSON.parse(sub.content[0].text);
    await bulk.drain();
    const st = await callTool(tools, 'batch_status', { batchId });
    expect(st.content[0].text).toMatch(/^finished: 0 queued, 0 running, 1 done/);
    expect(st.content[0].text).toContain('https://acme.dev done https://test.dir/sites/acme.dev');
    expect((await callTool(tools, 'batch_status', { batchId: 'nope' })).isError).toBe(true);
    await bulk.stop();
  });

  it('builds status links from x-forwarded-proto/host behind a TLS proxy, or from publicOrigin', async () => {
    const body = JSON.stringify({ domains: 'acme.dev' });
    const req = (headers = {}) => new Request('http://127.0.0.1:3000/api/submit/bulk', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    const viaProxy = await (await createHandler(make())(req({ 'x-forwarded-proto': 'https', 'x-forwarded-host': 'pit.world' }))).json();
    expect(viaProxy.statusUrl).toBe(`https://pit.world/api/submit/bulk/${viaProxy.batchId}`);
    const pinned = await (await createHandler(make(), { publicOrigin: 'https://saasrow.com/' })(req())).json();
    expect(pinned.streamUrl).toBe(`https://saasrow.com/api/submit/bulk/${pinned.batchId}?stream=1`);
  });

  it('ignores client-sent CF-Connecting-IP and leading X-Forwarded-For unless ipHeader opts in', async () => {
    const { clientIp } = await import('../src/http.js');
    const spoof = new Request('https://site.test/', { headers: { 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8, 203.0.113.9' } });
    expect(clientIp(spoof)).toBe('203.0.113.9');
    expect(clientIp(spoof, 'cf-connecting-ip')).toBe('1.2.3.4');
    expect(clientIp(new Request('https://site.test/', { headers: { 'x-real-ip': '203.0.113.2', 'cf-connecting-ip': '1.2.3.4' } }))).toBe('203.0.113.2');
  });
});
