#!/usr/bin/env node
/**
 * bulk-submit: paste a list of domains into a site that mounts @profullstack/bulk-submit.
 *
 *   bulk-submit https://tsbb.dev < domains.txt
 *   bulk-submit https://tsbb.dev/api/submit/bulk --file domains.txt --token $TOKEN
 *   bulk-submit status https://tsbb.dev <batchId>
 *   bulk-submit parse < domains.txt          (intake only, nothing sent)
 */
import { readFileSync } from 'node:fs';
import { parseList } from '../src/intake.js';

const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--file' || a === '-f') flags.file = argv[++i];
  else if (a === '--token' || a === '-t') flags.token = argv[++i];
  else if (a === '--json') flags.json = true;
  else if (a === '--no-follow') flags.noFollow = true;
  else if (a === '--quiet' || a === '-q') flags.quiet = true;
  else if (a === '--help' || a === '-h') flags.help = true;
  else if (a === '--version' || a === '-v') flags.version = true;
  else pos.push(a);
}

const USAGE = `bulk-submit <site-or-api-url> [--file domains.txt] [--token T] [--json] [--no-follow] < domains.txt
bulk-submit status <site-or-api-url> <batchId> [--json]
bulk-submit parse [--file domains.txt] < domains.txt

Domains: one per line, or comma/space separated; JSON arrays, CSV with a url/domain column and OPML work.
Token: --token or BULK_SUBMIT_TOKEN, sent as Authorization: Bearer.
A bare site URL gets /api/submit/bulk appended.`;

if (flags.version) {
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  process.exit(0);
}
if (flags.help || !pos.length) {
  console.log(USAGE);
  process.exit(pos.length || flags.help ? 0 : 2);
}

const token = flags.token ?? process.env.BULK_SUBMIT_TOKEN;
const headers = { accept: 'application/json', 'user-agent': 'bulk-submit-cli', ...(token ? { authorization: `Bearer ${token}` } : {}) };
const tty = process.stderr.isTTY;
const say = (s) => !flags.quiet && process.stderr.write(s);

function apiUrl(u) {
  const url = new URL(/^https?:\/\//.test(u) ? u : `https://${u}`);
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/api/submit/bulk';
  return url.toString().replace(/\/$/, '');
}

async function input() {
  if (flags.file) return readFileSync(flags.file, 'utf8');
  if (process.stdin.isTTY) {
    console.error('reading domains from stdin (Ctrl-D to end)...');
  }
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

const MARK = { done: '✓', rejected: '✗', failed: '!' };
const printed = new Set();
function printItem(it) {
  if (!['done', 'rejected', 'failed'].includes(it.state) || printed.has(it.id)) return;
  printed.add(it.id);
  if (tty) process.stderr.write('\r\x1b[K');
  if (flags.json) console.log(JSON.stringify(it));
  else console.log(`${MARK[it.state]} ${it.origin}  ${it.state === 'done' ? it.url : it.reason ?? it.state}`);
}
function progress(b, final = false) {
  const c = b.counts;
  const line = `[${c.done + c.rejected + c.failed}/${b.total}] listed ${c.done}, rejected ${c.rejected}, failed ${c.failed}, working ${c.running}, queued ${c.queued}`;
  if (tty) say(`\r\x1b[K${line}`);
  else if (final) say(`${line}\n`);
}

async function follow(base, batchId) {
  const url = `${base}/${encodeURIComponent(batchId)}`;
  try {
    const res = await fetch(`${url}?stream=1`, { headers: { ...headers, accept: 'text/event-stream' } });
    if (!res.ok || !/event-stream/.test(res.headers.get('content-type') ?? '')) throw new Error('no stream');
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let last = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = block.match(/^event: (.+)$/m)?.[1];
        const data = block.match(/^data: (.+)$/m)?.[1];
        if (!event || !data) continue;
        const v = JSON.parse(data);
        if (event === 'item') printItem(v);
        if (event === 'batch' || event === 'done') {
          last = v;
          progress(v, event === 'done');
        }
        if (event === 'done') {
          if (tty) say('\n');
          return last;
        }
      }
    }
    if (last?.finished) return last;
  } catch {
    /* fall back to polling */
  }
  for (;;) {
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`status ${res.status}: ${await res.text()}`);
    const b = await res.json();
    b.items.forEach(printItem);
    progress(b, b.finished);
    if (b.finished) {
      if (tty) say('\n');
      return b;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function main() {
  const [cmd] = pos;
  if (cmd === 'parse') {
    const r = parseList(await input(), { max: 100_000 });
    if (flags.json) console.log(JSON.stringify(r, null, 2));
    else {
      for (const o of r.origins) console.log(o.origin);
      for (const x of r.rejected) console.error(`skip ${x.input}: ${x.reason}`);
      console.error(`${r.origins.length} domains, ${r.rejected.length} skipped, ${r.duplicates} duplicates`);
    }
    return 0;
  }
  if (cmd === 'status') {
    const base = apiUrl(pos[1]);
    const res = await fetch(`${base}/${encodeURIComponent(pos[2])}`, { headers });
    const j = await res.json();
    if (flags.json || !res.ok) console.log(JSON.stringify(j, null, 2));
    else {
      j.items.forEach((it) => console.log(`${it.state.padEnd(8)} ${it.origin}  ${it.url ?? it.reason ?? it.stage ?? ''}`));
      progress({ ...j, finished: true }, true);
    }
    return res.ok ? 0 : 1;
  }

  const base = apiUrl(cmd);
  const blob = await input();
  const local = parseList(blob, { max: 100_000 });
  if (!local.origins.length) {
    console.error(`no domains found (${local.rejected.length} lines skipped)`);
    return 2;
  }
  const res = await fetch(base, { method: 'POST', headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' }, body: blob });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`submit failed (${res.status}): ${j.detail ?? j.error ?? 'unknown error'}`);
    return 1;
  }
  say(`batch ${j.batchId}: ${j.accepted} accepted, ${j.rejected.length} skipped at intake, ${j.duplicates} duplicates${j.truncated ? `, ${j.truncated} over the limit` : ''}\n`);
  for (const x of j.rejected) say(`  skip ${x.input}: ${x.reason}\n`);
  if (flags.noFollow) {
    console.log(j.batchId);
    return 0;
  }
  const final = await follow(base, j.batchId);
  return final.counts.failed > 0 ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err?.message ?? err);
    process.exit(1);
  },
);
