/**
 * Where batches and per-domain progress live. One small interface, three
 * implementations: memory (tests, one-off CLI runs), SQLite (bun:sqlite,
 * better-sqlite3 or node:sqlite: anything with prepare().run/get/all + exec)
 * and Postgres (any `query(sql, params)` function: pg, postgres.js via
 * sql.unsafe, Bun SQL). The site's own listings never go here; the adapter
 * owns those.
 *
 * Item: { id, batchId, seq, origin, input, state, stage, stages, data,
 *         attempts, nextAt, leaseUntil, url, reason, account, ip, createdAt, updatedAt }
 *   state: queued | running | done | rejected | failed
 *   stages: { validate|scan|enrich|publish: { status: pass|fail|flag|skip|running, reason, at } }
 */

const JSON_COLS = ['stages', 'data'];

function rowToItem(r) {
  if (!r) return null;
  const parse = (v) => (v == null ? {} : typeof v === 'string' ? JSON.parse(v) : v);
  return {
    id: r.id,
    batchId: r.batch_id,
    seq: Number(r.seq),
    origin: r.origin,
    input: r.input,
    state: r.state,
    stage: r.stage,
    stages: parse(r.stages),
    data: parse(r.data),
    attempts: Number(r.attempts ?? 0),
    nextAt: Number(r.next_at ?? 0),
    leaseUntil: Number(r.lease_until ?? 0),
    url: r.url ?? null,
    reason: r.reason ?? null,
    account: r.account ?? null,
    ip: r.ip ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function rowToBatch(r) {
  if (!r) return null;
  const parse = (v) => (v == null ? null : typeof v === 'string' ? JSON.parse(v) : v);
  return { id: r.id, account: r.account ?? null, ip: r.ip ?? null, createdAt: Number(r.created_at), total: Number(r.total), rejected: parse(r.rejected) ?? [], meta: parse(r.meta) ?? {} };
}

const COLS = { batchId: 'batch_id', nextAt: 'next_at', leaseUntil: 'lease_until', createdAt: 'created_at', updatedAt: 'updated_at' };
const col = (k) => COLS[k] ?? k;

/** In-process store. */
export function memoryStore() {
  const batches = new Map();
  const items = new Map();
  const clone = (v) => structuredClone(v);
  return {
    kind: 'memory',
    async init() {},
    async createBatch(batch, list) {
      batches.set(batch.id, clone(batch));
      for (const it of list) items.set(it.id, clone(it));
    },
    async getBatch(id) {
      return batches.has(id) ? clone(batches.get(id)) : null;
    },
    async listItems(batchId) {
      return [...items.values()].filter((i) => i.batchId === batchId).sort((a, b) => a.seq - b.seq).map(clone);
    },
    async getItem(id) {
      return items.has(id) ? clone(items.get(id)) : null;
    },
    async claim({ now, limit, leaseMs }) {
      const due = [...items.values()]
        .filter((i) => (i.state === 'queued' && i.nextAt <= now) || (i.state === 'running' && i.leaseUntil <= now))
        .sort((a, b) => a.nextAt - b.nextAt || a.createdAt - b.createdAt || a.seq - b.seq)
        .slice(0, limit);
      for (const i of due) Object.assign(i, { state: 'running', leaseUntil: now + leaseMs, updatedAt: now });
      return due.map(clone);
    },
    async updateItem(id, patch) {
      const i = items.get(id);
      if (i) Object.assign(i, clone(patch));
    },
    async countItems({ account, ip, since }) {
      let n = 0;
      for (const i of items.values()) if (i.createdAt >= since && ((account && i.account === account) || (ip && i.ip === ip))) n++;
      return n;
    },
    async pending() {
      let n = 0;
      for (const i of items.values()) if (i.state === 'queued' || i.state === 'running') n++;
      return n;
    },
  };
}

function ddl(prefix, { pg = false } = {}) {
  const big = pg ? 'BIGINT' : 'INTEGER';
  const json = pg ? 'JSONB' : 'TEXT';
  return [
    `CREATE TABLE IF NOT EXISTS ${prefix}_batches (id TEXT PRIMARY KEY, account TEXT, ip TEXT, created_at ${big} NOT NULL, total INTEGER NOT NULL, rejected ${json}, meta ${json})`,
    `CREATE TABLE IF NOT EXISTS ${prefix}_items (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, seq INTEGER NOT NULL, origin TEXT NOT NULL, input TEXT, state TEXT NOT NULL, stage TEXT, stages ${json}, data ${json}, attempts INTEGER NOT NULL DEFAULT 0, next_at ${big} NOT NULL DEFAULT 0, lease_until ${big} NOT NULL DEFAULT 0, url TEXT, reason TEXT, account TEXT, ip TEXT, created_at ${big} NOT NULL, updated_at ${big} NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS ${prefix}_items_due ON ${prefix}_items (state, next_at)`,
    `CREATE INDEX IF NOT EXISTS ${prefix}_items_batch ON ${prefix}_items (batch_id, seq)`,
    `CREATE INDEX IF NOT EXISTS ${prefix}_items_account ON ${prefix}_items (account, created_at)`,
    `CREATE INDEX IF NOT EXISTS ${prefix}_items_ip ON ${prefix}_items (ip, created_at)`,
  ];
}

const ITEM_FIELDS = ['id', 'batchId', 'seq', 'origin', 'input', 'state', 'stage', 'stages', 'data', 'attempts', 'nextAt', 'leaseUntil', 'url', 'reason', 'account', 'ip', 'createdAt', 'updatedAt'];
const enc = (k, v) => (JSON_COLS.includes(k) ? JSON.stringify(v ?? {}) : v ?? null);

/**
 * SQLite: bun:sqlite Database, better-sqlite3, or node:sqlite DatabaseSync.
 * @param {{ prepare(sql: string): any, exec(sql: string): any }} db
 */
export function sqliteStore(db, { prefix = 'bulk_submit' } = {}) {
  const q = (sql) => db.prepare(sql);
  let ready = false;
  const init = async () => {
    if (ready) return;
    for (const s of ddl(prefix)) db.exec(s);
    ready = true;
  };
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  return {
    kind: 'sqlite',
    init,
    async createBatch(batch, list) {
      await init();
      const ins = q(`INSERT INTO ${prefix}_items (${ITEM_FIELDS.map(col).join(',')}) VALUES (${ITEM_FIELDS.map(() => '?').join(',')})`);
      tx(() => {
        q(`INSERT INTO ${prefix}_batches (id, account, ip, created_at, total, rejected, meta) VALUES (?,?,?,?,?,?,?)`).run(batch.id, batch.account ?? null, batch.ip ?? null, batch.createdAt, batch.total, JSON.stringify(batch.rejected ?? []), JSON.stringify(batch.meta ?? {}));
        for (const it of list) ins.run(...ITEM_FIELDS.map((k) => enc(k, it[k])));
      });
    },
    async getBatch(id) {
      await init();
      return rowToBatch(q(`SELECT * FROM ${prefix}_batches WHERE id = ?`).get(id));
    },
    async listItems(batchId) {
      await init();
      return q(`SELECT * FROM ${prefix}_items WHERE batch_id = ? ORDER BY seq`).all(batchId).map(rowToItem);
    },
    async getItem(id) {
      await init();
      return rowToItem(q(`SELECT * FROM ${prefix}_items WHERE id = ?`).get(id));
    },
    async claim({ now, limit, leaseMs }) {
      await init();
      let rows = [];
      tx(() => {
        rows = q(`SELECT id FROM ${prefix}_items WHERE (state = 'queued' AND next_at <= ?) OR (state = 'running' AND lease_until <= ?) ORDER BY next_at, created_at, seq LIMIT ?`).all(now, now, limit);
        const up = q(`UPDATE ${prefix}_items SET state = 'running', lease_until = ?, updated_at = ? WHERE id = ?`);
        for (const r of rows) up.run(now + leaseMs, now, r.id);
      });
      const get = q(`SELECT * FROM ${prefix}_items WHERE id = ?`);
      return rows.map((r) => rowToItem(get.get(r.id)));
    },
    async updateItem(id, patch) {
      await init();
      const keys = Object.keys(patch).filter((k) => ITEM_FIELDS.includes(k) && k !== 'id');
      if (!keys.length) return;
      q(`UPDATE ${prefix}_items SET ${keys.map((k) => `${col(k)} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => enc(k, patch[k])), id);
    },
    async countItems({ account, ip, since }) {
      await init();
      const r = q(`SELECT COUNT(*) AS n FROM ${prefix}_items WHERE created_at >= ? AND ((? IS NOT NULL AND account = ?) OR (? IS NOT NULL AND ip = ?))`).get(since, account ?? null, account ?? null, ip ?? null, ip ?? null);
      return Number(r?.n ?? 0);
    },
    async pending() {
      await init();
      return Number(q(`SELECT COUNT(*) AS n FROM ${prefix}_items WHERE state IN ('queued','running')`).get()?.n ?? 0);
    },
  };
}

/**
 * Postgres through any query function. Several workers may share it: claim()
 * uses FOR UPDATE SKIP LOCKED.
 * @param {(sql: string, params?: unknown[]) => Promise<any>} query  returns rows, or { rows }
 */
export function pgStore(query, { prefix = 'bulk_submit' } = {}) {
  const rows = async (sql, params = []) => {
    const r = await query(sql, params);
    return Array.isArray(r) ? r : r?.rows ?? [];
  };
  let ready = null;
  const init = () => (ready ??= (async () => {
    for (const s of ddl(prefix, { pg: true })) await rows(s);
  })());
  const pgEnc = (k, v) => (JSON_COLS.includes(k) ? JSON.stringify(v ?? {}) : v ?? null);
  const jsonCast = (k, p) => (JSON_COLS.includes(k) ? `${p}::text::jsonb` : p);
  return {
    kind: 'postgres',
    init,
    async createBatch(batch, list) {
      await init();
      await rows(`INSERT INTO ${prefix}_batches (id, account, ip, created_at, total, rejected, meta) VALUES ($1,$2,$3,$4,$5,$6::text::jsonb,$7::text::jsonb)`, [batch.id, batch.account ?? null, batch.ip ?? null, batch.createdAt, batch.total, JSON.stringify(batch.rejected ?? []), JSON.stringify(batch.meta ?? {})]);
      const per = 200;
      for (let i = 0; i < list.length; i += per) {
        const chunk = list.slice(i, i + per);
        const params = [];
        const values = chunk.map((it) => {
          const start = params.length + 1;
          ITEM_FIELDS.forEach((k) => params.push(pgEnc(k, it[k])));
          return `(${ITEM_FIELDS.map((k, j) => jsonCast(k, `$${start + j}`)).join(',')})`;
        });
        await rows(`INSERT INTO ${prefix}_items (${ITEM_FIELDS.map(col).join(',')}) VALUES ${values.join(',')}`, params);
      }
    },
    async getBatch(id) {
      await init();
      return rowToBatch((await rows(`SELECT * FROM ${prefix}_batches WHERE id = $1`, [id]))[0]);
    },
    async listItems(batchId) {
      await init();
      return (await rows(`SELECT * FROM ${prefix}_items WHERE batch_id = $1 ORDER BY seq`, [batchId])).map(rowToItem);
    },
    async getItem(id) {
      await init();
      return rowToItem((await rows(`SELECT * FROM ${prefix}_items WHERE id = $1`, [id]))[0]);
    },
    async claim({ now, limit, leaseMs }) {
      await init();
      const r = await rows(
        `UPDATE ${prefix}_items SET state = 'running', lease_until = $1, updated_at = $2 WHERE id IN (
           SELECT id FROM ${prefix}_items WHERE (state = 'queued' AND next_at <= $2) OR (state = 'running' AND lease_until <= $2)
           ORDER BY next_at, created_at, seq LIMIT $3 FOR UPDATE SKIP LOCKED) RETURNING *`,
        [now + leaseMs, now, limit],
      );
      return r.map(rowToItem);
    },
    async updateItem(id, patch) {
      await init();
      const keys = Object.keys(patch).filter((k) => ITEM_FIELDS.includes(k) && k !== 'id');
      if (!keys.length) return;
      await rows(`UPDATE ${prefix}_items SET ${keys.map((k, i) => `${col(k)} = ${jsonCast(k, `$${i + 1}`)}`).join(', ')} WHERE id = $${keys.length + 1}`, [...keys.map((k) => pgEnc(k, patch[k])), id]);
    },
    async countItems({ account, ip, since }) {
      await init();
      const r = await rows(`SELECT COUNT(*)::int AS n FROM ${prefix}_items WHERE created_at >= $1 AND (($2::text IS NOT NULL AND account = $2) OR ($3::text IS NOT NULL AND ip = $3))`, [since, account ?? null, ip ?? null]);
      return Number(r[0]?.n ?? 0);
    },
    async pending() {
      await init();
      return Number((await rows(`SELECT COUNT(*)::int AS n FROM ${prefix}_items WHERE state IN ('queued','running')`))[0]?.n ?? 0);
    },
  };
}
