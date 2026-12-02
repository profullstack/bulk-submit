/**
 * Dependency-free HTML reading for one homepage: metadata (title, description,
 * Open Graph, Twitter, icons, theme colour, language, manifest, feeds, social
 * links, JSON-LD, tech hints) plus the heuristics the pipeline gates on
 * (parked / for-sale pages, adult content, noindex).
 *
 * Lifted from launchpadder-web's metadata fetchers (favicon selectors with the
 * /favicon.ico default, OG/Twitter maps, JSON-LD) without cheerio: a regex
 * tag scan is enough for <head> metadata and keeps the package install-free.
 */
import { decodeEntities, parseAttrs } from './intake.js';

const strip = (s) =>
  decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

function resolve(href, base) {
  if (!href) return null;
  try {
    const u = new URL(href.trim(), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Every start tag of one name, as attribute maps. */
function tags(html, name) {
  const re = new RegExp(`<${name}\\b[^>]*>`, 'gi');
  return [...html.matchAll(re)].map((m) => parseAttrs(m[0]));
}

/** Visible text, roughly: scripts, styles and tags removed. */
export function visibleText(html, max = 20000) {
  return strip(
    String(html)
      .slice(0, 400_000)
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' '),
  ).slice(0, max);
}

const SOCIAL = [
  ['x', /^https?:\/\/(www\.)?(twitter|x)\.com\/(?!share|intent|home|search)[\w]{1,30}\/?$/i],
  ['github', /^https?:\/\/(www\.)?github\.com\/[\w.-]+\/?([\w.-]+\/?)?$/i],
  ['linkedin', /^https?:\/\/([a-z]{2,3}\.)?linkedin\.com\/(company|in|school)\/[^/?#]+\/?$/i],
  ['youtube', /^https?:\/\/(www\.)?youtube\.com\/(@[\w.-]+|c\/[^/?#]+|channel\/[\w-]+|user\/[^/?#]+)\/?$/i],
  ['bluesky', /^https?:\/\/bsky\.app\/profile\/[^/?#]+\/?$/i],
  ['discord', /^https?:\/\/(www\.)?(discord\.gg|discord\.com\/invite)\/[\w-]+\/?$/i],
  ['facebook', /^https?:\/\/(www\.)?facebook\.com\/(?!sharer|share|dialog)[^/?#]+\/?$/i],
  ['instagram', /^https?:\/\/(www\.)?instagram\.com\/[^/?#]+\/?$/i],
  ['reddit', /^https?:\/\/(www\.)?reddit\.com\/(r|user|u)\/[^/?#]+\/?$/i],
  ['tiktok', /^https?:\/\/(www\.)?tiktok\.com\/@[^/?#]+\/?$/i],
  ['telegram', /^https?:\/\/(t\.me|telegram\.me)\/[\w]+\/?$/i],
  ['producthunt', /^https?:\/\/(www\.)?producthunt\.com\/(products|posts)\/[^/?#]+\/?$/i],
];

const TECH = [
  ['Next.js', /__NEXT_DATA__|\/_next\/static\//],
  ['Nuxt', /__NUXT__|\/_nuxt\//],
  ['SvelteKit', /__sveltekit|\/_app\/immutable\//],
  ['Astro', /astro-island|\/_astro\//],
  ['Gatsby', /___gatsby/],
  ['Remix', /__remixContext/],
  ['React', /data-reactroot|react-dom/],
  ['Vue', /data-v-[0-9a-f]{6,}/],
  ['Angular', /ng-version=/],
  ['WordPress', /wp-content\/|wp-includes\//],
  ['Shopify', /cdn\.shopify\.com|Shopify\.theme/],
  ['Wix', /static\.wixstatic\.com|wix-bolt/],
  ['Squarespace', /static1\.squarespace\.com/],
  ['Webflow', /webflow\.(js|com)|data-wf-page/],
  ['Ghost', /ghost-(sdk|portal)|content="Ghost/],
  ['Framer', /framerusercontent\.com|data-framer/],
  ['Hugo', /content="Hugo/],
  ['Docusaurus', /docusaurus/],
  ['Tailwind CSS', /\b(?:md|lg):(?:flex|grid|hidden)\b/],
  ['Cloudflare', /cdn-cgi\//],
  ['Vercel', /_vercel\//],
  ['Google Analytics', /googletagmanager\.com|google-analytics\.com/],
  ['Plausible', /plausible\.io\/js/],
  ['Stripe', /js\.stripe\.com/],
];

/**
 * Metadata of one HTML page. Pure: no network.
 * @param {string} html
 * @param {string} baseUrl  the page's final URL (after redirects)
 */
export function extractMetadata(html, baseUrl) {
  const src = String(html ?? '');
  const headEnd = src.search(/<\/head>/i);
  const head = headEnd > 0 ? src.slice(0, headEnd) : src.slice(0, 200_000);
  const metas = tags(head, 'meta');
  const links = tags(head, 'link');
  const meta = {};
  for (const m of metas) {
    const k = (m.property || m.name || m.itemprop || m['http-equiv'] || '').toLowerCase();
    if (k && m.content != null && meta[k] == null) meta[k] = strip(m.content);
  }
  const og = Object.fromEntries(Object.entries(meta).filter(([k]) => k.startsWith('og:')).map(([k, v]) => [k.slice(3), v]));
  const twitter = Object.fromEntries(Object.entries(meta).filter(([k]) => k.startsWith('twitter:')).map(([k, v]) => [k.slice(8), v]));
  const titleTag = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const base = resolve(tags(head, 'base')[0]?.href, baseUrl) ?? baseUrl;

  const icons = [];
  for (const l of links) {
    const rel = (l.rel || '').toLowerCase();
    if (!/(^|\s)(icon|shortcut icon|apple-touch-icon|apple-touch-icon-precomposed|mask-icon)(\s|$)/.test(rel) && rel !== 'shortcut icon') continue;
    const url = resolve(l.href, base);
    if (url) icons.push({ url, rel, sizes: l.sizes || null, type: l.type || null });
  }

  const feeds = links
    .filter((l) => /(^|\s)alternate(\s|$)/i.test(l.rel || '') && /(rss|atom|feed)\+xml|application\/feed\+json/i.test(l.type || ''))
    .map((l) => ({ url: resolve(l.href, base), title: l.title ? strip(l.title) : null, type: /atom/i.test(l.type) ? 'atom' : /json/i.test(l.type) ? 'json' : 'rss' }))
    .filter((f) => f.url);

  const manifestHref = links.find((l) => /(^|\s)manifest(\s|$)/i.test(l.rel || ''))?.href;
  const canonical = resolve(links.find((l) => /(^|\s)canonical(\s|$)/i.test(l.rel || ''))?.href, base);

  const social = {};
  for (const a of tags(src.slice(0, 600_000), 'a').concat(links.filter((l) => /(^|\s)me(\s|$)/i.test(l.rel || '')))) {
    const href = resolve(a.href, base);
    if (!href) continue;
    for (const [name, re] of SOCIAL) if (!social[name] && re.test(href)) social[name] = href.replace(/\/$/, '');
    if (!social.mastodon && /(^|\s)me(\s|$)/i.test(a.rel || '') && /^https:\/\/[^/]+\/@[\w]+\/?$/.test(href)) social.mastodon = href;
  }

  const jsonLd = [];
  for (const m of src.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const v = JSON.parse(m[1].trim());
      for (const node of Array.isArray(v) ? v : Array.isArray(v?.['@graph']) ? v['@graph'] : [v]) {
        if (node && typeof node === 'object') jsonLd.push({ type: node['@type'] ?? null, name: node.name ?? null, description: node.description ?? null });
      }
    } catch {
      /* broken JSON-LD is common; skip it */
    }
    if (jsonLd.length >= 10) break;
  }

  const tech = TECH.filter(([, re]) => re.test(src.slice(0, 600_000))).map(([n]) => n);
  if (meta.generator) tech.unshift(meta.generator.split(/\s+\d/)[0]);

  const lang = (src.match(/<html\b[^>]*\blang\s*=\s*["']?([a-zA-Z-]{2,15})/i)?.[1] || meta['content-language'] || og.locale || '').replace('_', '-') || null;

  const image = resolve(og['image:secure_url'] || og.image || og['image:url'] || twitter.image || twitter['image:src'], base);

  return {
    url: baseUrl,
    canonical,
    title: strip(og.title || twitter.title || titleTag || '') || null,
    htmlTitle: titleTag ? strip(titleTag) : null,
    siteName: og.site_name || meta['application-name'] || null,
    description: meta.description || og.description || twitter.description || null,
    image,
    imageAlt: og['image:alt'] || twitter['image:alt'] || null,
    icons,
    themeColor: meta['theme-color'] || meta['msapplication-tilecolor'] || null,
    lang: lang ? lang.toLowerCase() : null,
    manifestUrl: resolve(manifestHref, base),
    feeds,
    social,
    jsonLd,
    tech: [...new Set(tech)],
    keywords: meta.keywords ? meta.keywords.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 20) : [],
    robots: [meta.robots, meta.googlebot].filter(Boolean).join(', ').toLowerCase() || null,
    rating: meta.rating || meta['rating'] || null,
    hasServiceWorker: /serviceWorker\s*\.\s*register\s*\(/.test(src),
    og,
    twitter,
  };
}

/** Largest square-ish icon, preferring the manifest's and apple-touch icons over a 16px favicon. */
export function bestIcon(icons, manifestIcons = [], origin) {
  const all = [
    ...manifestIcons.map((i) => ({ ...i, rel: 'manifest' })),
    ...icons,
  ].filter((i) => i?.url && !/mask-icon/.test(i.rel ?? ''));
  const size = (i) => {
    if (/svg/i.test(i.type ?? '') || /\.svg(\?|$)/i.test(i.url)) return 512;
    if (/any/i.test(i.sizes ?? '')) return 512;
    const nums = String(i.sizes ?? '').match(/(\d+)x(\d+)/g)?.map((s) => Number(s.split('x')[0])) ?? [];
    if (nums.length) return Math.max(...nums);
    if (/apple-touch/.test(i.rel ?? '')) return 180;
    return 32;
  };
  all.sort((a, b) => size(b) - size(a));
  if (all[0]) return { url: all[0].url, size: size(all[0]) };
  return origin ? { url: `${origin}/favicon.ico`, size: null } : null;
}

const PARKED_PATTERNS = [
  [/this domain (name )?(is|may be) for sale/i, 'domain for sale'],
  [/buy this domain/i, 'buy this domain'],
  [/(the )?domain [\w.-]+ is for sale/i, 'domain for sale'],
  [/(make an offer|inquire about) (on )?this domain/i, 'make an offer on this domain'],
  [/this (web ?page|domain) is parked/i, 'parked page'],
  [/parked (free,? )?(courtesy of|by|at) /i, 'parked page'],
  [/domain parking/i, 'domain parking'],
  [/(sedo|dan\.com|afternic|undeveloped\.com|hugedomains|bodis|parkingcrew|above\.com|uniregistry|godaddy\.com\/domainsearch|sav\.com|atom\.com|squadhelp)/i, 'domain marketplace'],
  [/related searches/i, 'ad-feed parking (related searches)'],
  [/is coming soon|website coming soon|under construction/i, 'placeholder / coming soon'],
  [/(future home of|welcome to nginx!|apache2 (ubuntu|debian) default page|it works!|default web site page|index of \/)/i, 'server default page'],
  [/this (site|domain) (has expired|is suspended|has been suspended)|account (has been )?suspended/i, 'expired or suspended'],
];

/**
 * Is this a parked, for-sale, placeholder or default-server page? Heuristic: a
 * phrase hit alone is enough on a thin page; on a substantial page it takes two
 * so a blog post that mentions "domain parking" is not dropped.
 * @returns {{ parked: boolean, reasons: string[] }}
 */
export function detectParked(html, { finalUrl } = {}) {
  const src = String(html ?? '');
  const text = visibleText(src, 30000);
  const reasons = [];
  for (const [re, why] of PARKED_PATTERNS) if (re.test(text) || (why === 'domain marketplace' && re.test(src.slice(0, 100_000)) && /for sale|buy|offer|parking/i.test(text))) reasons.push(why);
  if (finalUrl && /(sedo\.com|dan\.com|afternic\.com|hugedomains\.com|godaddy\.com|undeveloped\.com|parkingcrew\.net|bodis\.com|atom\.com)/i.test(new URL(finalUrl).hostname)) reasons.push(`redirects to a domain marketplace (${new URL(finalUrl).hostname})`);
  if (/window\.location(\.href)?\s*=\s*["'][^"']*(park|lander|sedoparking|bodis)/i.test(src)) reasons.push('parking redirect script');
  const unique = [...new Set(reasons)];
  const words = text.split(/\s+/).filter(Boolean).length;
  const thin = words < 250;
  const parked = unique.some((r) => r.startsWith('redirects to') || r === 'parking redirect script') || (unique.length >= 1 && thin) || unique.length >= 2;
  return { parked, reasons: unique, words };
}

const ADULT_RE = /\b(porn|pornhub|xxx|xvideos|nsfw|sex ?cams?|camgirls?|escorts?|hentai|onlyfans|nude|naked|fetish|milf|erotic|adult (videos?|content|entertainment))\b/gi;

/** Adult content signals: RTA label, rating meta, keyword density. */
export function detectAdult(html, meta = {}) {
  const src = String(html ?? '');
  const reasons = [];
  if (/RTA-5042-1996-1400-1577-RTA/i.test(src)) reasons.push('RTA adult label');
  if (/^(adult|mature|restricted)$/i.test(meta.rating ?? '')) reasons.push(`rating meta: ${meta.rating}`);
  const head = `${meta.title ?? ''} ${meta.description ?? ''} ${(meta.keywords ?? []).join(' ')}`;
  const headHits = head.match(ADULT_RE)?.length ?? 0;
  const bodyHits = visibleText(src, 20000).match(ADULT_RE)?.length ?? 0;
  if (headHits >= 1) reasons.push(`adult terms in title/description (${headHits})`);
  if (bodyHits >= 8) reasons.push(`adult terms on the page (${bodyHits})`);
  return { adult: reasons.length > 0, reasons };
}

/** noindex from <meta name=robots> or the X-Robots-Tag header. */
export function detectNoindex(meta = {}, headers = {}) {
  const get = (k) => (typeof headers.get === 'function' ? headers.get(k) : headers[k] ?? headers[k.toLowerCase()]);
  const tag = String(get('x-robots-tag') ?? '').toLowerCase();
  const robots = String(meta.robots ?? '').toLowerCase();
  if (/\b(noindex|none)\b/.test(robots)) return { noindex: true, reason: `meta robots "${meta.robots}"` };
  if (/\b(noindex|none)\b/.test(tag) && !/^\s*[\w-]+bot\s*:/.test(tag)) return { noindex: true, reason: `X-Robots-Tag "${tag}"` };
  return { noindex: false, reason: null };
}

/** A web app manifest's useful bits, and whether it describes an installable PWA. */
export function readManifest(json, manifestUrl) {
  if (!json || typeof json !== 'object') return null;
  const icons = (Array.isArray(json.icons) ? json.icons : [])
    .map((i) => ({ url: resolve(i?.src, manifestUrl), sizes: i?.sizes ?? null, type: i?.type ?? null, purpose: i?.purpose ?? null }))
    .filter((i) => i.url);
  const display = json.display ?? null;
  const name = json.name ?? json.short_name ?? null;
  const startUrl = json.start_url != null ? resolve(String(json.start_url), manifestUrl) : null;
  const bigIcon = icons.some((i) => /any|\b(19[2-9]|[2-9]\d\d|\d{4,})x/.test(i.sizes ?? '') || /svg/.test(i.type ?? ''));
  const isPwa = Boolean(name && bigIcon && startUrl && ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].includes(display) || (name && bigIcon && Array.isArray(json.display_override) && json.display_override.length));
  return {
    name,
    shortName: json.short_name ?? null,
    description: json.description ?? null,
    display,
    startUrl,
    themeColor: json.theme_color ?? null,
    backgroundColor: json.background_color ?? null,
    categories: Array.isArray(json.categories) ? json.categories.slice(0, 10) : [],
    icons,
    isPwa,
  };
}
