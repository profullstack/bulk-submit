/**
 * End to end against five real public sites: real DNS, real fetch (local, with
 * c0mpute crawl.fetch when C0MPUTE_JOBS_URL/TOKEN or C0MPUTE_CRAWL_CLI=1 is
 * set), real ThreatCrush/nichedb reputation, real TronBrowser screenshots.
 * The model call is real with BULK_SUBMIT_E2E_AI=1, stubbed otherwise.
 *
 * Runs when the network answers. Skipped in CI unless BULK_SUBMIT_E2E=1.
 */
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createBulkSubmit, sqliteStore } from '../src/index.js';
import { fakeAi } from './helpers.js';

const SITES = ['https://www.python.org', 'developer.mozilla.org', 'https://www.wikipedia.org/', 'news.ycombinator.com', 'https://www.rust-lang.org'];
const CATEGORIES = ['Developer Tools', 'Programming Languages', 'Documentation', 'Reference', 'News & Media', 'Community'];

async function online() {
  try {
    const r = await fetch('https://example.com/', { signal: AbortSignal.timeout(5000) });
    return r.ok;
  } catch {
    return false;
  }
}

const enabled = process.env.BULK_SUBMIT_E2E === '1' || (!process.env.CI && (await online()));

describe.skipIf(!enabled)('e2e: five real sites', () => {
  it('validates, scans, enriches, screenshots and publishes', async () => {
    const published = [];
    const adapter = {
      name: 'e2e.test',
      categories: () => CATEGORIES,
      exists: async () => false,
      upsert: async (r) => {
        published.push(r);
        return { url: `https://e2e.test/sites/${r.host}` };
      },
      policy: { adult: 'reject', minQuality: 10 },
    };
    const ai = process.env.BULK_SUBMIT_E2E_AI === '1' ? undefined : fakeAi((n) => ({ short: `Site ${n}.`, long: `Site ${n} long.`, category: 'Reference', tags: ['e2e'], quality: 70, spam: false }));
    const bulk = createBulkSubmit({ adapter, ai, store: sqliteStore(new DatabaseSync(':memory:')), concurrency: 5, backoffMs: 2000, maxAttempts: 2 });
    const { batchId, accepted } = await bulk.submit(SITES.join('\n'), { ip: '127.0.0.1' });
    expect(accepted).toBe(5);
    await bulk.drain({ timeoutMs: 280_000 });
    const s = await bulk.status(batchId);
    for (const i of s.items) console.log(i.state.padEnd(8), i.origin.padEnd(32), Object.values(i.stages).map((x) => x.status).join('/'), i.reason ?? i.url, '|', i.stages.enrich?.reason ?? '');
    for (const r of published) console.log(`  ${r.host}: "${r.shortDescription}" [${r.category}] favicon=${r.favicon} feeds=${r.feeds.length} pwa=${r.isPwa} shot=${r.screenshots.desktop?.via ?? 'none'} ${r.screenshots.desktop ? Math.round(r.screenshots.desktop.url.length / 1365) + 'KB' : ''} ai=${r.ai.provider}`);
    expect(s.finished).toBe(true);
    expect(s.counts.done).toBeGreaterThanOrEqual(4);
    for (const r of published) {
      expect(r.title).toBeTruthy();
      expect(r.favicon).toMatch(/^https:\/\//);
      expect(CATEGORIES).toContain(r.category);
    }
    expect(published.some((r) => r.screenshots.desktop)).toBe(true);
    await bulk.stop();
  }, 300_000);
});
