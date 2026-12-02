/**
 * Intake: a pasted blob in, a deduped list of https origins out.
 *
 * Accepts newline, comma, semicolon or whitespace separated URLs and bare
 * domains, a JSON array (of strings, or of objects with a url/domain/website/
 * homepage/link field), CSV with a header naming one of those columns, and
 * OPML-ish XML (htmlUrl, then xmlUrl, then url attributes). Every candidate
 * that is not a usable public domain comes back in `rejected` with the reason,
 * so a paste of thousands of lines says exactly what was dropped and why.
 */

const URL_FIELDS = ['url', 'website', 'homepage', 'domain', 'link', 'href', 'site', 'origin', 'htmlurl'];

/** TLDs that never resolve on the public internet (RFC 6761, 6762, 8375 and friends). */
const RESERVED_TLDS = new Set(['local', 'localhost', 'internal', 'test', 'example', 'invalid', 'lan', 'home', 'corp', 'intranet', 'private', 'onion', 'arpa']);

/**
 * Pull candidate strings out of whatever was pasted.
 * @param {unknown} blob
 * @returns {string[]}
 */
export function extractCandidates(blob) {
  if (Array.isArray(blob)) return blob.flatMap((v) => (typeof v === 'string' ? extractCandidates(v) : fromObject(v)));
  if (blob && typeof blob === 'object') return fromObject(blob);
  const text = String(blob ?? '').replace(/^﻿/, '').trim();
  if (!text) return [];

  if (text[0] === '[' || text[0] === '{') {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return extractCandidates(parsed);
      for (const key of ['domains', 'urls', 'sites', 'items', 'list', 'data']) {
        if (Array.isArray(parsed?.[key])) return extractCandidates(parsed[key]);
      }
      return fromObject(parsed);
    } catch {
      /* not JSON: fall through to the plain-text reader */
    }
  }

  if (/<(opml|outline)\b/i.test(text)) {
    const out = [];
    for (const m of text.matchAll(/<outline\b[^>]*>/gi)) {
      const attrs = parseAttrs(m[0]);
      const v = attrs.htmlurl || attrs.xmlurl || attrs.url;
      if (v) out.push(decodeEntities(v));
    }
    if (out.length) return out;
  }

  const csv = csvColumn(text.split(/\r?\n/));
  if (csv) return csv;

  return text
    .split(/[\s,;|]+/)
    .map((s) => s.replace(/^[<("'[]+|[>)"'\].,]+$/g, ''))
    .filter(Boolean);
}

function fromObject(o) {
  if (!o || typeof o !== 'object') return [];
  for (const [k, v] of Object.entries(o)) {
    if (URL_FIELDS.includes(k.toLowerCase()) && typeof v === 'string') return [v];
  }
  return [];
}

/** A CSV whose header names a URL column: that column's cells. Otherwise null. */
function csvColumn(lines) {
  const header = lines[0];
  if (!header || !header.includes(',')) return null;
  const cols = splitCsvLine(header).map((c) => c.trim().toLowerCase());
  const idx = cols.findIndex((c) => URL_FIELDS.includes(c));
  if (idx < 0) return null;
  return lines
    .slice(1)
    .map((l) => splitCsvLine(l)[idx]?.trim())
    .filter(Boolean);
}

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Attributes of one start tag, names lowercased. Shared with the HTML reader. */
export function parseAttrs(tag) {
  const attrs = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-\w:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return attrs;
}

export function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&amp;/g, '&');
}

const safeChar = (n) => (Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '');

/**
 * One candidate to an https origin, or the reason it is not one.
 * @param {string} input
 * @returns {{ ok: true, origin: string, host: string, key: string } | { ok: false, reason: string }}
 */
export function normalizeOrigin(input) {
  let s = String(input ?? '').trim();
  if (!s) return { ok: false, reason: 'empty' };
  if (s.length > 2048) return { ok: false, reason: 'too long' };
  if (/^mailto:/i.test(s) || (/@/.test(s) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s))) return { ok: false, reason: 'an email address, not a site' };
  if (/^\/\//.test(s)) s = `https:${s}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, reason: 'not a URL or domain' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: `unsupported scheme ${u.protocol}` };
  if (u.username || u.password) return { ok: false, reason: 'URL carries credentials' };
  if (u.port && u.port !== '443' && u.port !== '80') return { ok: false, reason: 'non-standard port' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return { ok: false, reason: 'no host' };
  if (/^\[.*\]$/.test(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return { ok: false, reason: 'an IP address, not a domain' };
  if (host.length > 253) return { ok: false, reason: 'host too long' };
  const labels = host.split('.');
  if (labels.length < 2) return { ok: false, reason: 'not a public domain (no TLD)' };
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return { ok: false, reason: 'invalid hostname' };
  const tld = labels[labels.length - 1];
  if (RESERVED_TLDS.has(tld)) return { ok: false, reason: `reserved TLD .${tld}` };
  if (/^\d+$/.test(tld) || tld.length < 2) return { ok: false, reason: 'invalid TLD' };
  return { ok: true, origin: `https://${host}`, host, key: host.replace(/^www\./, '') };
}

/**
 * Parse a pasted blob into unique origins (deduped with and without www.).
 * @param {unknown} blob
 * @param {{ max?: number }} [opts]
 */
export function parseList(blob, { max = 5000 } = {}) {
  const seen = new Set();
  const origins = [];
  const rejected = [];
  let duplicates = 0;
  let truncated = 0;
  for (const input of extractCandidates(blob)) {
    const r = normalizeOrigin(input);
    if (!r.ok) {
      rejected.push({ input, reason: r.reason });
      continue;
    }
    if (seen.has(r.key)) {
      duplicates++;
      continue;
    }
    seen.add(r.key);
    if (origins.length >= max) {
      truncated++;
      continue;
    }
    origins.push({ input, origin: r.origin, host: r.host, key: r.key });
  }
  return { origins, rejected, duplicates, truncated };
}
