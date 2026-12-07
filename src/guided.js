/**
 * The guided page: one site, five steps.
 *
 *   1 Website     paste one URL
 *   2 Screenshot  the engine validates, scans, describes and screenshots it (live over SSE)
 *   3 Review      the submitter reads what was written and may edit it
 *   4 Badge       the backlink badge: copy the snippet, verify it (skipped when the site has no badge)
 *   5 Live        the listing URL and share links
 *
 * Nothing waits on the submitter for ever: a listing left at step 3 or 4
 * publishes itself when the hold runs out (unless the badge is required).
 *
 * Restyle with the same custom properties as the paste page (--bs-accent,
 * --bs-pass, --bs-fail, --bs-bg, --bs-fg, --bs-muted, --bs-border, --bs-radius,
 * --bs-font, --bs-mono) on .guided-submit. Every rule sits in @layer components.
 */
import { SHARE_SCRIPT, SHARE_STYLES, shareClientSource } from './share.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const GUIDED_STYLES = `
@layer components {
.guided-submit{--bs-accent:#2563eb;--bs-pass:#15803d;--bs-fail:#b91c1c;--bs-bg:Canvas;--bs-fg:CanvasText;--bs-muted:#6b7280;--bs-border:#d1d5db;--bs-radius:12px;--bs-font:system-ui,-apple-system,"Segoe UI",sans-serif;--bs-mono:ui-monospace,SFMono-Regular,Menlo,monospace;
  color-scheme:light dark;font-family:var(--bs-font);color:var(--bs-fg);background:var(--bs-bg);max-width:760px;margin-inline:auto;padding:1rem}
.guided-submit h1{font-size:1.7rem;margin:0 0 .25rem;text-align:center}
.guided-submit .gs-intro{color:var(--bs-muted);margin:0 0 1.25rem;text-align:center}
.guided-submit .gs-steps{display:flex;flex-wrap:wrap;justify-content:center;gap:.35rem;list-style:none;margin:0 0 1.5rem;padding:0}
.guided-submit .gs-steps li{display:flex;align-items:center;gap:.45rem;padding:.4rem .8rem;border:1px solid var(--bs-border);border-radius:999px;font-size:.82rem;font-weight:600;color:var(--bs-muted)}
.guided-submit .gs-steps li b{display:inline-grid;place-items:center;width:1.4rem;height:1.4rem;border-radius:50%;background:var(--bs-muted);color:#fff;font-size:.75rem}
.guided-submit .gs-steps li[data-s=active]{border-color:var(--bs-accent);color:var(--bs-accent)}
.guided-submit .gs-steps li[data-s=active] b{background:var(--bs-accent)}
.guided-submit .gs-steps li[data-s=done]{border-color:var(--bs-pass);color:var(--bs-pass)}
.guided-submit .gs-steps li[data-s=done] b{background:var(--bs-pass)}
.guided-submit .gs-panel{border:1px solid var(--bs-border);border-radius:var(--bs-radius);corner-shape:squircle;padding:1.25rem;display:grid;gap:.85rem}
.guided-submit .gs-panel[hidden]{display:none}
.guided-submit label{display:grid;gap:.3rem;font-size:.85rem;font-weight:600}
.guided-submit input[type=text],.guided-submit select,.guided-submit textarea{width:100%;box-sizing:border-box;font:inherit;font-weight:400;padding:.6rem .7rem;border:1px solid var(--bs-border);border-radius:var(--bs-radius);corner-shape:squircle;background:var(--bs-bg);color:var(--bs-fg)}
.guided-submit textarea{min-height:5.5rem;field-sizing:content}
.guided-submit textarea.gs-code{font:.8rem/1.5 var(--bs-mono);min-height:4rem}
.guided-submit .gs-bar{display:flex;gap:.6rem;flex-wrap:wrap;align-items:center}
.guided-submit button{font:inherit;font-weight:600;padding:.6rem 1.2rem;border:0;border-radius:var(--bs-radius);corner-shape:squircle;background:var(--bs-accent);color:#fff;cursor:pointer}
.guided-submit button.gs-ghost{background:transparent;color:var(--bs-fg);border:1px solid var(--bs-border)}
.guided-submit button[disabled]{opacity:.55;cursor:progress}
.guided-submit .gs-note{color:var(--bs-muted);font-size:.85rem;margin:0}
.guided-submit .gs-msg{font-size:.9rem;margin:0;overflow-wrap:anywhere}
.guided-submit .gs-msg[data-k=err]{color:var(--bs-fail)}
.guided-submit .gs-msg[data-k=ok]{color:var(--bs-pass)}
.guided-submit .gs-checks{list-style:none;margin:0;padding:0;display:grid;gap:.35rem;font-size:.9rem}
.guided-submit .gs-checks li{display:grid;grid-template-columns:1.2rem 5.5rem minmax(0,1fr);gap:.4rem;color:var(--bs-muted)}
.guided-submit .gs-checks li[data-s=pass],.guided-submit .gs-checks li[data-s=flag]{color:var(--bs-pass)}
.guided-submit .gs-checks li[data-s=fail]{color:var(--bs-fail)}
.guided-submit .gs-checks li[data-s=running],.guided-submit .gs-checks li[data-s=retry]{color:var(--bs-accent)}
.guided-submit .gs-checks span:last-child{color:var(--bs-muted);overflow-wrap:anywhere}
.guided-submit img.gs-shot{width:100%;height:auto;aspect-ratio:16/10;object-fit:cover;object-position:top;border:1px solid var(--bs-border);border-radius:var(--bs-radius)}
.guided-submit .gs-live a{color:var(--bs-accent);font-weight:600;overflow-wrap:anywhere}
.guided-submit .gs-hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}
}`;

// The page script. `__SHARE__` is replaced with the share-link builders.
const SCRIPT = `(()=>{
__SHARE__
const root=document.currentScript.closest('.guided-submit')||document.querySelector('.guided-submit');
const action=root.dataset.action,site=root.dataset.site||location.host,hasBadge=root.dataset.badge==='1';
const $=s=>root.querySelector(s),steps=[...root.querySelectorAll('.gs-steps li')],panels=[...root.querySelectorAll('.gs-panel')];
const ORDER=steps.map(s=>s.dataset.step);
const MARK={pass:'\\u2713',flag:'\\u2713',fail:'\\u2717',running:'\\u2026',retry:'\\u21bb',pending:'\\u00b7',review:'\\u2713'},LABEL={validate:'Website',scan:'Safety',enrich:'Screenshot'};
let id=null,es=null,item=null,guided=null,filled=false,at=null;
function show(step){if(at===step)return;at=step;const n=ORDER.indexOf(step);
 steps.forEach((s,i)=>{s.dataset.s=i<n?'done':i===n?'active':'pending'});
 panels.forEach(p=>{p.hidden=p.dataset.step!==step});
 const h=root.querySelector('.gs-panel[data-step="'+step+'"] [data-focus]');if(h)h.focus({preventScroll:true})}
function msg(el,kind,text){el.dataset.k=kind;el.textContent=text}
function checks(it){const ul=$('.gs-checks');ul.textContent='';
 for(const s of['validate','scan','enrich']){const x=it.stages[s]||{status:'pending'},li=document.createElement('li');li.dataset.s=x.status;
  const a=document.createElement('span'),b=document.createElement('span'),c=document.createElement('span');a.textContent=MARK[x.status]||'';b.textContent=LABEL[s];c.textContent=x.reason||(x.status==='running'?'Working':'');li.append(a,b,c);ul.append(li)}}
function fill(it){if(filled||!it.review)return;filled=true;
 $('[name=name]').value=it.review.name||'';$('[name=shortDescription]').value=it.review.shortDescription||'';$('[name=longDescription]').value=it.review.longDescription||'';$('[name=tags]').value=(it.review.tags||[]).join(', ');
 const sel=$('[name=category]');sel.textContent='';for(const c of(guided&&guided.categories)||[it.review.category]){const o=document.createElement('option');o.value=o.textContent=c;o.selected=c===it.review.category;sel.append(o)}
 const img=$('.gs-shot'),src=it.screenshot||(it.inlineShot?action+'/'+encodeURIComponent(id)+'/shot':'');if(src){img.src=src;img.alt='Screenshot of '+it.origin.replace(/^https:\\/\\//,'');img.hidden=false}
 if(guided&&guided.badge){$('.gs-code').value=guided.badge.html;$('.gs-skip').hidden=guided.badge.required;$('.gs-badge-note').textContent=guided.badge.required?'A link back to '+guided.badge.host+' on your homepage is required to be listed.':'A link back to '+guided.badge.host+' on your homepage marks your listing as verified. You can skip this.'}
 if(guided&&guided.holdMinutes)$('.gs-hold').textContent='If you leave now, your listing publishes itself in about '+guided.holdMinutes+' minutes.'}
function live(it){const a=$('.gs-live a');a.href=it.url;a.textContent=it.url;const title=it.title||it.origin.replace(/^https:\\/\\//,'');
 const box=$('.gs-share');box.textContent='';const row=document.createElement('div');row.className='pf-share';row.dataset.url=it.url;row.dataset.title=title;row.dataset.text=title+', found on '+site;
 const lab=document.createElement('span');lab.className='sh-label';lab.textContent='Share';row.append(lab);
 for(const l of pfShareLinks({url:it.url,title,text:title+', found on '+site})){const s=document.createElement('a');s.dataset.sh=l.id;s.href=l.href;s.target='_blank';s.rel='noopener nofollow';s.title='Share on '+l.label;s.textContent=l.label;row.append(s)}
 const c=document.createElement('button');c.type='button';c.dataset.sh='copy';c.textContent='Copy link';row.append(c);box.append(row);
 const sc=document.createElement('script');sc.textContent=root.querySelector('template.gs-share-js').content.textContent;if(root.dataset.nonce)sc.nonce=root.dataset.nonce;box.append(sc)}
function onItem(it){if(it.seq!==0)return;item=it;
 if(it.state==='done'&&it.url){live(it);show('live');return}
 if(it.state==='rejected'||it.state==='failed'){checks(it);msg($('.gs-run-msg'),'err',(it.state==='rejected'?'We could not accept this website: ':'Something went wrong: ')+(it.reason||'no reason given'));$('.gs-again').hidden=false;show('screenshot');return}
 if(it.awaiting==='review'){fill(it);if(at!=='badge')show('review');return}
 if(at==='review'||at==='badge')return;
 checks(it);msg($('.gs-run-msg'),'','Checking your website. This takes a few seconds.');show('screenshot')}
function onHead(b){if(b.guided)guided=b.guided;if(item&&item.awaiting==='review')fill(item)}
function follow(b){id=b;history.replaceState(null,'','#s='+b);show('screenshot');
 if(!window.EventSource)return poll();
 es=new EventSource(action+'/'+encodeURIComponent(id)+'?stream=1');
 es.addEventListener('batch',e=>onHead(JSON.parse(e.data)));es.addEventListener('item',e=>onItem(JSON.parse(e.data)));
 es.addEventListener('done',()=>{es.close();es=null});es.onerror=()=>{if(es&&es.readyState===2){es=null;poll()}}}
async function poll(){for(;;){const r=await fetch(action+'/'+encodeURIComponent(id),{headers:{accept:'application/json'}});if(!r.ok){if(r.status===404){reset();return}}else{const b=await r.json();onHead(b);if(b.items[0])onItem(b.items[0]);if(b.finished)return}await new Promise(r=>setTimeout(r,2000))}}
function reset(){if(es)es.close();es=null;id=null;item=null;filled=false;history.replaceState(null,'',location.pathname+location.search);$('.gs-again').hidden=true;$('.gs-go').disabled=false;msg($('.gs-url-msg'),'','');show('website')}
async function post(path,body){const r=await fetch(action+path,{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify(body)});let j={};try{j=await r.json()}catch{}return{ok:r.ok,status:r.status,j}}
$('.gs-form').addEventListener('submit',async ev=>{ev.preventDefault();const m=$('.gs-url-msg');if($('[name=website]').value)return;
 let u=$('[name=url]').value.trim();if(!u)return;if(!/^https?:\\/\\//i.test(u))u='https://'+u;
 $('.gs-go').disabled=true;msg(m,'','Submitting\\u2026');
 try{const{ok,j,status}=await post('',{url:u,review:true});
  if(!ok){msg(m,'err',(j.rejected&&j.rejected[0]&&j.rejected[0].reason)||j.detail||j.error||('HTTP '+status));$('.gs-go').disabled=false;return}
  msg(m,'','');follow(j.batchId)}catch(e){msg(m,'err','Connection error. Please retry.');$('.gs-go').disabled=false}});
const edits=()=>({name:$('[name=name]').value,shortDescription:$('[name=shortDescription]').value,longDescription:$('[name=longDescription]').value,category:$('[name=category]').value,tags:$('[name=tags]').value});
async function publish(btn,m){btn.disabled=true;msg(m,'','Publishing\\u2026');
 try{const{ok,j,status}=await post('/'+encodeURIComponent(id)+'/review',edits());
  if(!ok&&!(status===409&&/already/.test(j.detail||''))){msg(m,'err',j.detail||j.error||('HTTP '+status));btn.disabled=false;if(/empty|links|category/.test(j.detail||''))show('review');return}
  if(!es)poll()}catch(e){msg(m,'err','Connection error. Please retry.');btn.disabled=false}}
$('.gs-review').addEventListener('submit',ev=>{ev.preventDefault();if(hasBadge&&guided&&guided.badge){show('badge');return}publish($('.gs-ok'),$('.gs-review-msg'))});
$('.gs-verify').addEventListener('click',async()=>{const b=$('.gs-verify'),m=$('.gs-badge-msg');b.disabled=true;msg(m,'','Reading your homepage\\u2026');
 try{const{ok,j,status}=await post('/'+encodeURIComponent(id)+'/badge',{});
  if(!ok)msg(m,'err',j.detail||j.error||('HTTP '+status));else if(j.verified){msg(m,'ok','Badge found. Publishing\\u2026');return publish(b,m)}else msg(m,'err','Not found yet: '+j.reason+'. Add the snippet to your homepage, then verify again.')}
 catch(e){msg(m,'err','Connection error. Please retry.')}b.disabled=false});
$('.gs-skip').addEventListener('click',()=>publish($('.gs-skip'),$('.gs-badge-msg')));
$('.gs-back').addEventListener('click',()=>show('review'));
$('.gs-copy').addEventListener('click',async()=>{const b=$('.gs-copy');try{await navigator.clipboard.writeText($('.gs-code').value);b.textContent='Copied'}catch{b.textContent='Copy failed'}setTimeout(()=>{b.textContent='Copy snippet'},1800)});
for(const b of root.querySelectorAll('.gs-again,.gs-another'))b.addEventListener('click',reset);
const m=location.hash.match(/s=([\\w-]+)/);if(m)follow(m[1]);else show('website');
})();`;

export const GUIDED_SCRIPT = SCRIPT.replace('__SHARE__', () => shareClientSource());

/**
 * The guided widget as an HTML fragment (style + markup + script) for a site's own layout.
 * @param {{ action?: string, site?: string, badge?: boolean, title?: string, intro?: string, placeholder?: string, rules?: string, nonce?: string }} [o]
 */
export function renderGuidedWidget(o = {}) {
  const action = o.action ?? '/api/submit/bulk';
  const site = o.site ?? '';
  const badge = o.badge !== false;
  const nonce = o.nonce ? ` nonce="${esc(o.nonce)}"` : '';
  const names = ['Website', 'Screenshot', 'Review', ...(badge ? ['Badge'] : []), 'Live'];
  const stepList = names.map((n, i) => `<li data-step="${n.toLowerCase()}" data-s="${i ? 'pending' : 'active'}"><b>${i + 1}</b>${n}</li>`).join('');
  return `<style${nonce}>${GUIDED_STYLES}${SHARE_STYLES}</style>
<section class="guided-submit" data-action="${esc(action)}" data-site="${esc(site)}" data-badge="${badge ? 1 : 0}"${o.nonce ? ` data-nonce="${esc(o.nonce)}"` : ''}>
  <h1>${esc(o.title ?? 'Submit your site')}</h1>
  <p class="gs-intro">${esc(o.intro ?? 'Paste your URL. We check it, take a screenshot and write the listing; you review it and it goes live.')}</p>
  <ol class="gs-steps">${stepList}</ol>

  <form class="gs-panel gs-form" data-step="website">
    <label>Your website's URL<input type="text" name="url" required inputmode="url" autocomplete="url" autocapitalize="off" spellcheck="false" placeholder="${esc(o.placeholder ?? 'https://mywebsite.com')}" data-focus></label>
    <input class="gs-hp" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
    <p class="gs-note">${esc(o.rules ?? 'Real, working websites only. Parked, spam and unsafe sites are turned away automatically.')}</p>
    <div class="gs-bar"><button type="submit" class="gs-go">Continue</button></div>
    <p class="gs-msg gs-url-msg" aria-live="polite"></p>
  </form>

  <div class="gs-panel" data-step="screenshot" hidden>
    <ul class="gs-checks"></ul>
    <p class="gs-msg gs-run-msg" aria-live="polite"></p>
    <div class="gs-bar"><button type="button" class="gs-ghost gs-again" hidden>Try another website</button></div>
  </div>

  <form class="gs-panel gs-review" data-step="review" hidden>
    <img class="gs-shot" alt="" hidden>
    <label>Name<input type="text" name="name" maxlength="80" required data-focus></label>
    <label>One line<input type="text" name="shortDescription" maxlength="200" required></label>
    <label>Description<textarea name="longDescription" maxlength="2000" required></textarea></label>
    <label>Category<select name="category"></select></label>
    <label>Tags (comma separated)<input type="text" name="tags" maxlength="250"></label>
    <p class="gs-note gs-hold"></p>
    <div class="gs-bar"><button type="submit" class="gs-ok">${badge ? 'Continue' : 'Publish'}</button></div>
    <p class="gs-msg gs-review-msg" aria-live="polite"></p>
  </form>

  ${
    badge
      ? `<div class="gs-panel" data-step="badge" hidden>
    <p class="gs-note gs-badge-note"></p>
    <label>Paste this on your homepage (the footer is fine)<textarea class="gs-code" readonly spellcheck="false"></textarea></label>
    <div class="gs-bar"><button type="button" class="gs-ghost gs-copy">Copy snippet</button><button type="button" class="gs-verify" data-focus>Verify and publish</button><button type="button" class="gs-ghost gs-skip">Skip and publish</button><button type="button" class="gs-ghost gs-back">Back</button></div>
    <p class="gs-msg gs-badge-msg" aria-live="polite"></p>
  </div>`
      : '<span hidden><textarea class="gs-code"></textarea><button class="gs-verify"></button><button class="gs-skip"></button><button class="gs-back"></button><button class="gs-copy"></button><p class="gs-badge-note"></p><p class="gs-badge-msg"></p></span>'
  }

  <div class="gs-panel gs-live" data-step="live" hidden>
    <p class="gs-msg" data-k="ok">Your listing is live.</p>
    <p><a href="#" target="_blank" rel="noopener"></a></p>
    <div class="gs-share"></div>
    <div class="gs-bar"><button type="button" class="gs-ghost gs-another">Submit another website</button></div>
  </div>

  <template class="gs-share-js">${esc(SHARE_SCRIPT)}</template>
  <script${nonce}>${GUIDED_SCRIPT}</script>
</section>`;
}

/** A complete page around the guided widget. */
export function renderGuidedPage(o = {}) {
  return `<!doctype html>
<html lang="${esc(o.lang ?? 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.pageTitle ?? o.title ?? 'Submit your site')}</title>
${o.head ?? ''}
</head>
<body>
${renderGuidedWidget(o)}
</body>
</html>`;
}
