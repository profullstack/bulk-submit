/**
 * Share links for a listing page: X, Bluesky, W3BS Social, Mastodon, LinkedIn,
 * Reddit, Hacker News, Threads, Facebook, Telegram, WhatsApp, email, plus copy
 * link. No dependencies and no Node built-ins, so a client component can
 * import it too.
 *
 *   import { shareLinks, renderShare } from '@profullstack/bulk-submit/share';
 *   shareLinks({ url, title, site: 'saasrow.com' })   // [{ id, label, href }] for your own markup
 *   renderShare({ url, title, site: 'saasrow.com' })  // an HTML fragment (style + links + ~1 KB script)
 *
 * Every link is a plain <a href>, so it works without JavaScript. The script
 * only adds: copy link, the native share sheet where one exists, and asking
 * which Mastodon server to post from (remembered in localStorage).
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const q = (params) =>
  Object.entries(params)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');

/** Text and link in one field, for the networks that take a single `text`. */
const joined = (text, url) => (text ? `${text} ${url}` : url);

/** id -> { label, href({ url, title, text, mastodon }) } */
export const NETWORKS = {
  x: { label: 'X', href: ({ url, text }) => `https://x.com/intent/post?${q({ text, url })}` },
  bluesky: { label: 'Bluesky', href: ({ url, text }) => `https://bsky.app/intent/compose?${q({ text: joined(text, url) })}` },
  w3bs: { label: 'W3BS Social', href: ({ url, text }) => `https://social.w3bs.org/intent/compose?${q({ text: joined(text, url) })}` },
  mastodon: { label: 'Mastodon', href: ({ url, text, mastodon }) => `https://${mastodon || 'mastodon.social'}/share?${q({ text: joined(text, url) })}` },
  linkedin: { label: 'LinkedIn', href: ({ url }) => `https://www.linkedin.com/sharing/share-offsite/?${q({ url })}` },
  reddit: { label: 'Reddit', href: ({ url, title }) => `https://www.reddit.com/submit?${q({ url, title })}` },
  hackernews: { label: 'Hacker News', href: ({ url, title }) => `https://news.ycombinator.com/submitlink?${q({ u: url, t: title })}` },
  threads: { label: 'Threads', href: ({ url, text }) => `https://www.threads.net/intent/post?${q({ text: joined(text, url) })}` },
  facebook: { label: 'Facebook', href: ({ url }) => `https://www.facebook.com/sharer/sharer.php?${q({ u: url })}` },
  telegram: { label: 'Telegram', href: ({ url, text }) => `https://t.me/share/url?${q({ url, text })}` },
  whatsapp: { label: 'WhatsApp', href: ({ url, text }) => `https://wa.me/?${q({ text: joined(text, url) })}` },
  email: { label: 'Email', href: ({ url, title, text }) => `mailto:?${q({ subject: title || text, body: joined(text, url) })}` },
};

export const DEFAULT_NETWORKS = ['x', 'bluesky', 'w3bs', 'mastodon', 'linkedin', 'reddit', 'hackernews', 'threads', 'facebook', 'telegram', 'whatsapp', 'email'];

/** The line a network gets when the caller gives no `text`: "Acme, found on saasrow.com". */
export function shareText({ title, site, text } = {}) {
  if (text) return String(text);
  if (title && site) return `${title}, found on ${site}`;
  return title ? String(title) : '';
}

/**
 * The share links as data, for a site's own markup (JSX, a template, a CLI).
 * @param {{ url: string, title?: string, text?: string, site?: string, networks?: string[], mastodon?: string }} o
 * @returns {{ id: string, label: string, href: string }[]}
 */
export function shareLinks(o = {}) {
  if (!o.url) throw new TypeError('shareLinks: url is required');
  const url = String(o.url);
  const text = shareText(o);
  const title = o.title ? String(o.title) : text;
  return (o.networks ?? DEFAULT_NETWORKS)
    .filter((id) => NETWORKS[id])
    .map((id) => ({ id, label: NETWORKS[id].label, href: NETWORKS[id].href({ url, title, text, mastodon: o.mastodon }) }));
}

/**
 * JavaScript source that defines `pfShareLinks(o)` in a page: the same link
 * builders as shareLinks(), for a page that only learns the URL in the browser.
 */
export function shareClientSource() {
  // A string literal that is safe inside <script>: no "<" (so no </script> or <!--) and no raw line separators.
  const lit = (v) =>
    JSON.stringify(String(v))
      .replace(/</g, '\\u003c')
      .split(String.fromCharCode(0x2028)).join('\\u2028')
      .split(String.fromCharCode(0x2029)).join('\\u2029');
  const nets = DEFAULT_NETWORKS.map((id) => `${lit(id)}:{label:${lit(NETWORKS[id].label)},href:${NETWORKS[id].href.toString()}}`).join(',');
  return `const pfShareLinks=(()=>{const q=${q.toString()};const joined=${joined.toString()};const N={${nets}};return o=>Object.keys(N).map(id=>({id,label:N[id].label,href:N[id].href(o)}))})();`;
}

export const SHARE_STYLES = `
@layer components {
.pf-share{--sh-border:#8886;--sh-accent:#2563eb;display:flex;flex-wrap:wrap;gap:.4rem;align-items:center;margin:0;padding:0;font:inherit}
.pf-share .sh-label{font-size:.85rem;opacity:.75;margin-inline-end:.25rem}
.pf-share a,.pf-share button{display:inline-flex;align-items:center;min-height:2rem;padding:.2rem .7rem;box-sizing:border-box;border:1px solid var(--sh-border);border-radius:999px;background:transparent;color:inherit;font:inherit;font-size:.8rem;line-height:1.2;text-decoration:none;white-space:nowrap;cursor:pointer}
.pf-share a:hover,.pf-share button:hover,.pf-share a:focus-visible,.pf-share button:focus-visible{border-color:var(--sh-accent);color:var(--sh-accent)}
}`;

export const SHARE_SCRIPT = `(()=>{
for(const root of document.querySelectorAll('.pf-share:not([data-on])')){root.dataset.on=1;
const url=root.dataset.url,title=root.dataset.title||'',text=root.dataset.text||'';
const copy=root.querySelector('[data-sh=copy]');
if(copy)copy.addEventListener('click',async()=>{const was=copy.textContent;try{await navigator.clipboard.writeText(url);copy.textContent='Copied'}catch{copy.textContent='Copy failed'}setTimeout(()=>{copy.textContent=was},1800)});
const nat=root.querySelector('[data-sh=native]');
if(nat&&navigator.share){nat.hidden=false;nat.addEventListener('click',()=>navigator.share({title,text,url}).catch(()=>{}))}
const m=root.querySelector('a[data-sh=mastodon]');
if(m)m.addEventListener('click',ev=>{let host=null;try{host=localStorage.getItem('pf-mastodon')}catch{}
 if(!host){host=prompt('Your Mastodon server (for example mastodon.social)','mastodon.social');if(host===null){ev.preventDefault();return}}
 host=String(host).trim().replace(/^https?:\\/\\//,'').replace(/\\/.*$/,'');if(!/^[a-z0-9.-]+\\.[a-z]{2,}$/i.test(host)){ev.preventDefault();return}
 try{localStorage.setItem('pf-mastodon',host)}catch{}
 m.href='https://'+host+'/share?text='+encodeURIComponent((text?text+' ':'')+url)});
}})();`;

/**
 * The share row as an HTML fragment: one labelled link per network.
 * @param {{ url: string, title?: string, text?: string, site?: string, networks?: string[], mastodon?: string, label?: string|false,
 *           copy?: boolean, native?: boolean, nonce?: string, styles?: boolean, script?: boolean }} o
 */
export function renderShare(o = {}) {
  const links = shareLinks(o);
  const nonce = o.nonce ? ` nonce="${esc(o.nonce)}"` : '';
  const label = o.label === false ? '' : `<span class="sh-label">${esc(o.label ?? 'Share')}</span>`;
  const items = links.map((l) => `<a data-sh="${l.id}" href="${esc(l.href)}" target="_blank" rel="noopener nofollow" title="Share on ${esc(l.label)}">${esc(l.label)}</a>`);
  if (o.copy !== false) items.push('<button type="button" data-sh="copy">Copy link</button>');
  if (o.native !== false) items.push('<button type="button" data-sh="native" hidden>More</button>');
  return `${o.styles === false ? '' : `<style${nonce}>${SHARE_STYLES}</style>`}
<div class="pf-share" data-url="${esc(o.url)}" data-title="${esc(o.title ?? '')}" data-text="${esc(shareText(o))}">${label}${items.join('')}</div>
${o.script === false ? '' : `<script${nonce}>${SHARE_SCRIPT}</script>`}`;
}
