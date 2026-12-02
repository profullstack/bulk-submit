import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { memoryStore, sqliteStore } from '../src/store.js';

const item = (batchId, seq, extra = {}) => ({ id: `${batchId}_${seq}`, batchId, seq, origin: `https://s${seq}.com`, input: `s${seq}.com`, state: 'queued', stage: null, stages: {}, data: {}, attempts: 0, nextAt: 0, leaseUntil: 0, url: null, reason: null, account: null, ip: '1.1.1.1', createdAt: 1000, updatedAt: 1000, ...extra });

for (const [name, make] of [
  ['memory', () => memoryStore()],
  ['sqlite (node:sqlite)', () => sqliteStore(new DatabaseSync(':memory:'))],
]) {
  describe(`${name} store`, () => {
    it('creates, lists, claims with a lease, updates and counts', async () => {
      const s = make();
      await s.init();
      await s.createBatch({ id: 'b1', account: null, ip: '1.1.1.1', createdAt: 1000, total: 3, rejected: [{ input: 'x', reason: 'y' }], meta: { duplicates: 1 } }, [item('b1', 0), item('b1', 1), item('b1', 2, { nextAt: 5000 })]);
      expect(await s.getBatch('b1')).toMatchObject({ id: 'b1', total: 3, rejected: [{ input: 'x', reason: 'y' }], meta: { duplicates: 1 } });
      const claimed = await s.claim({ now: 2000, limit: 5, leaseMs: 100 });
      expect(claimed.map((i) => i.seq)).toEqual([0, 1]);
      expect(claimed[0]).toMatchObject({ state: 'running', leaseUntil: 2100 });
      expect(await s.claim({ now: 2050, limit: 5, leaseMs: 100 })).toEqual([]);
      // An expired lease is claimable again (a worker died mid-item).
      expect((await s.claim({ now: 2200, limit: 1, leaseMs: 100 })).map((i) => i.seq)).toEqual([0]);
      await s.updateItem('b1_0', { state: 'done', stages: { validate: { status: 'pass', reason: 'ok', at: 1 } }, data: { record: { a: 1 } }, url: 'https://dir/x', updatedAt: 3000 });
      const got = await s.getItem('b1_0');
      expect(got).toMatchObject({ state: 'done', url: 'https://dir/x', stages: { validate: { status: 'pass' } }, data: { record: { a: 1 } } });
      expect((await s.listItems('b1')).map((i) => i.state)).toEqual(['done', 'running', 'queued']);
      expect(await s.countItems({ ip: '1.1.1.1', since: 0 })).toBe(3);
      expect(await s.countItems({ ip: '9.9.9.9', since: 0 })).toBe(0);
      expect(await s.countItems({ ip: '1.1.1.1', since: 1001 })).toBe(0);
      expect(await s.pending()).toBe(2);
    });
  });
}
