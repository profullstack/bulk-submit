/**
 * The backlink badge: the snippet a submitter puts on their homepage, and the
 * check that it is there. The check reads the homepage HTML the server sends
 * (no JavaScript runs), so a badge injected client-side is not seen.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const bare = (h) => String(h ?? '').toLowerCase().replace(/^www\./, '');

/** Normalize a `badge` option. Returns null when the site has no badge. */
export function badgeConfig(badge, adapterName) {
  if (!badge) return null;
  const raw = badge.url ?? (badge.host ? `https://${badge.host}/` : null);
  if (!raw) throw new TypeError('bulk-submit: badge needs a url (the directory homepage the badge links to) or a host');
  const url = new URL(raw);
  return {
    url: url.href,
    host: bare(badge.host ?? url.host),
    label: badge.label ?? `Listed on ${adapterName}`,
    html: badge.html ?? null,
    required: Boolean(badge.required),
    dofollow: Boolean(badge.dofollow),
    maxChecks: badge.maxChecks ?? 30,
  };
}

/** The snippet to paste. `badge.html` may be a string or (record) => string. */
export function badgeHtml(cfg, record) {
  if (typeof cfg.html === 'function') return String(cfg.html(record));
  if (cfg.html) return String(cfg.html);
  return `<a href="${esc(cfg.url)}" target="_blank" rel="noopener">${esc(cfg.label)}</a>`;
}

/**
 * Drop HTML comments in one pass (no regex, so no backtracking on hostile input).
 * An unclosed comment swallows the rest of the page, as it does in a browser.
 */
export function stripComments(html) {
  let out = '';
  let at = 0;
  for (;;) {
    const open = html.indexOf('<!--', at);
    if (open === -1) return out + html.slice(at);
    out += html.slice(at, open);
    const close = html.indexOf('-->', open + 4);
    if (close === -1) return out;
    at = close + 3;
  }
}

/**
 * Find a link to `host` (or a subdomain of it) in a page.
 * @returns {{ found: boolean, href: string|null, nofollow: boolean }}
 */
export function findBacklink(html, host, baseUrl) {
  const want = bare(host);
  let hit = null;
  // Comments out first: a commented-out badge is not a badge.
  const text = stripComments(String(html ?? ''));
  for (const m of text.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = m[1];
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs);
    if (!href) continue;
    let u;
    try {
      u = new URL((href[1] ?? href[2] ?? href[3]).trim(), baseUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    const h = bare(u.hostname);
    if (h !== want && !h.endsWith(`.${want}`)) continue;
    const rel = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs);
    const nofollow = /\b(nofollow|sponsored|ugc)\b/i.test(rel ? rel[1] ?? rel[2] ?? rel[3] : '');
    if (!nofollow) return { found: true, href: u.href, nofollow: false };
    hit ??= { found: true, href: u.href, nofollow: true };
  }
  return hit ?? { found: false, href: null, nofollow: false };
}
