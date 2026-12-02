/**
 * The paste page: server-rendered HTML plus ~4 KB of vanilla JS. A textarea,
 * one Submit button, then one row per domain with Validate / Scan / Enrich /
 * Publish marks and the reason for each, live over SSE.
 *
 * Restyle with CSS custom properties on .bulk-submit (or :root):
 *   --bs-accent --bs-pass --bs-fail --bs-flag --bs-bg --bs-fg --bs-muted
 *   --bs-border --bs-radius --bs-font --bs-mono
 * Every rule sits in @layer components, so a site's own CSS wins. Modern CSS
 * (corner-shape, field-sizing, color-mix, light-dark) is progressive
 * enhancement: the plain declaration comes first.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const STYLES = `
@layer components {
.bulk-submit{--bs-accent:#2563eb;--bs-pass:#15803d;--bs-fail:#b91c1c;--bs-flag:#b45309;--bs-bg:Canvas;--bs-fg:CanvasText;--bs-muted:#6b7280;--bs-border:#d1d5db;--bs-radius:12px;--bs-font:system-ui,-apple-system,"Segoe UI",sans-serif;--bs-mono:ui-monospace,SFMono-Regular,Menlo,monospace;
  color-scheme:light dark;font-family:var(--bs-font);color:var(--bs-fg);background:var(--bs-bg);max-width:960px;margin-inline:auto;padding:1rem}
.bulk-submit h1{font-size:1.8rem;margin:0 0 .25rem}
.bulk-submit .bs-intro{color:var(--bs-muted);margin:0 0 1rem}
.bulk-submit textarea{width:100%;min-height:10rem;max-height:60vh;field-sizing:content;box-sizing:border-box;font:0.9rem/1.5 var(--bs-mono);padding:.75rem;border:1px solid var(--bs-border);border-radius:var(--bs-radius);corner-shape:squircle;background:var(--bs-bg);color:var(--bs-fg)}
.bulk-submit .bs-bar{display:flex;gap:.75rem;align-items:center;flex-wrap:wrap;margin:.75rem 0 1.25rem}
.bulk-submit button{font:inherit;font-weight:600;padding:.6rem 1.2rem;border:0;border-radius:var(--bs-radius);corner-shape:squircle;background:var(--bs-accent);color:#fff;cursor:pointer}
.bulk-submit button[disabled]{opacity:.55;cursor:progress}
.bulk-submit .bs-count,.bulk-submit .bs-summary{color:var(--bs-muted);font-size:.9rem}
.bulk-submit .bs-summary b{color:var(--bs-fg)}
.bulk-submit .bs-err{color:var(--bs-fail)}
.bulk-submit ol{list-style:none;margin:0;padding:0;display:grid;gap:.5rem}
.bulk-submit li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.25rem 1rem;padding:.65rem .8rem;border:1px solid var(--bs-border);border-radius:var(--bs-radius);corner-shape:squircle;
  background:#8881;background:color-mix(in srgb,var(--bs-fg) 3%,var(--bs-bg))}
.bulk-submit li[data-state=done]{border-color:var(--bs-pass)}
.bulk-submit li[data-state=rejected],.bulk-submit li[data-state=failed]{border-color:var(--bs-fail)}
.bulk-submit .bs-domain{font-family:var(--bs-mono);font-weight:600;overflow-wrap:anywhere;display:flex;gap:.5rem;align-items:center}
.bulk-submit .bs-domain img{width:18px;height:18px;border-radius:4px}
.bulk-submit .bs-steps{display:flex;gap:.35rem;flex-wrap:wrap;justify-content:end}
.bulk-submit .bs-step{font-size:.75rem;padding:.15rem .5rem;border-radius:999px;border:1px solid var(--bs-border);color:var(--bs-muted);white-space:nowrap}
.bulk-submit .bs-step[data-s=pass]{color:var(--bs-pass);border-color:currentColor}
.bulk-submit .bs-step[data-s=flag]{color:var(--bs-flag);border-color:currentColor}
.bulk-submit .bs-step[data-s=fail]{color:var(--bs-fail);border-color:currentColor}
.bulk-submit .bs-step[data-s=running],.bulk-submit .bs-step[data-s=retry]{color:var(--bs-accent);border-color:currentColor}
.bulk-submit .bs-why{grid-column:1/-1;font-size:.82rem;color:var(--bs-muted);overflow-wrap:anywhere}
.bulk-submit .bs-why a{color:var(--bs-accent)}
.bulk-submit details{margin-top:1rem;color:var(--bs-muted);font-size:.85rem}
@media (max-width:560px){.bulk-submit li{grid-template-columns:1fr}.bulk-submit .bs-steps{justify-content:start}}
}`;

export const SCRIPT = `(()=>{
const root=document.currentScript.closest('.bulk-submit')||document.querySelector('.bulk-submit');
const action=root.dataset.action,ta=root.querySelector('textarea'),btn=root.querySelector('button'),count=root.querySelector('.bs-count'),list=root.querySelector('ol'),sum=root.querySelector('.bs-summary'),rej=root.querySelector('.bs-rejected');
const STAGES=['validate','scan','enrich','publish'],LABEL={validate:'Validate',scan:'Scan',enrich:'Enrich',publish:'Publish'},MARK={pass:'\\u2713',flag:'!',fail:'\\u2717',running:'\\u2026',retry:'\\u21bb',pending:'\\u00b7'};
const rows=new Map();let es=null;
const lines=()=>ta.value.split(/[\\s,;]+/).filter(s=>/\\./.test(s)).length;
ta.addEventListener('input',()=>{count.textContent=lines()+' domains'});
function row(it){let li=rows.get(it.id);if(!li){li=document.createElement('li');li.innerHTML='<div class="bs-domain"></div><div class="bs-steps"></div><div class="bs-why"></div>';rows.set(it.id,li);
 const after=[...rows.values()].find(r=>+r.dataset.seq>it.seq&&r.isConnected);after?list.insertBefore(li,after):list.append(li)}
 li.dataset.seq=it.seq;li.dataset.state=it.state;
 const d=li.querySelector('.bs-domain');d.textContent='';if(it.favicon){const i=new Image();i.src=it.favicon;i.alt='';i.loading='lazy';i.onerror=()=>i.remove();d.append(i)}d.append(document.createTextNode(it.origin.replace(/^https:\\/\\//,'')));
 const st=li.querySelector('.bs-steps');st.textContent='';for(const s of STAGES){const x=it.stages[s]||{status:'pending'},e=document.createElement('span');e.className='bs-step';e.dataset.s=x.status;e.title=(x.reason||x.status);e.textContent=(MARK[x.status]||'')+' '+LABEL[s];st.append(e)}
 const w=li.querySelector('.bs-why');w.textContent='';
 if(it.url){const a=document.createElement('a');a.href=it.url;a.textContent=it.url;a.target='_blank';a.rel='noopener';w.append('Listed: ',a);if(it.category)w.append(' in '+it.category)}
 else{const cur=it.stage&&it.stages[it.stage];w.textContent=it.reason||(cur&&cur.reason)||(it.state==='queued'?'Queued':'Working: '+(it.stage||''))}}
function head(b){const c=b.counts||{};sum.innerHTML='';const parts=[['done','listed'],['rejected','rejected'],['failed','failed'],['running','working'],['queued','queued']];
 sum.append(b.finished?'Finished. ':'Running. ');for(const[k,l]of parts){const e=document.createElement('b');e.textContent=c[k]||0;sum.append(e,' '+l+'  ')}sum.append('of '+b.total+'.');
 if(b.rejectedAtIntake&&b.rejectedAtIntake.length&&!rej.dataset.done){rej.dataset.done=1;rej.hidden=false;rej.querySelector('ul').innerHTML='';for(const r of b.rejectedAtIntake.slice(0,200)){const li=document.createElement('li');li.textContent=r.input+': '+r.reason;rej.querySelector('ul').append(li)}rej.querySelector('summary').textContent=b.rejectedAtIntake.length+(b.rejectedAtIntake.length===1?' line':' lines')+' skipped at intake'}
 if(b.finished)btn.disabled=false}
function follow(id){if(es)es.close();history.replaceState(null,'','#batch='+id);btn.disabled=true;
 if(!window.EventSource)return poll(id);
 es=new EventSource(action+'/'+encodeURIComponent(id)+'?stream=1');
 es.addEventListener('batch',e=>head(JSON.parse(e.data)));es.addEventListener('item',e=>row(JSON.parse(e.data)));
 es.addEventListener('done',e=>{head(JSON.parse(e.data));es.close();es=null});es.onerror=()=>{if(es&&es.readyState===2){es=null;poll(id)}}}
async function poll(id){for(;;){const r=await fetch(action+'/'+encodeURIComponent(id),{headers:{accept:'application/json'}});if(!r.ok)return;const b=await r.json();b.items.forEach(row);head(b);if(b.finished)return;await new Promise(r=>setTimeout(r,2000))}}
root.querySelector('form').addEventListener('submit',async ev=>{ev.preventDefault();if(!ta.value.trim())return;btn.disabled=true;sum.textContent='Submitting\\u2026';list.textContent='';rows.clear();delete rej.dataset.done;rej.hidden=true;
 try{const r=await fetch(action,{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({domains:ta.value})});const j=await r.json();
  if(!r.ok){sum.innerHTML='';const e=document.createElement('span');e.className='bs-err';e.textContent=j.detail||j.error||('HTTP '+r.status);sum.append(e);btn.disabled=false;return}
  follow(j.batchId)}catch(e){sum.textContent=String(e);btn.disabled=false}});
const m=location.hash.match(/batch=([\\w-]+)/);if(m)follow(m[1]);
})();`;

/**
 * The paste widget as an HTML fragment (style + markup + script) for a site's own layout.
 * @param {{ action?: string, title?: string, intro?: string, placeholder?: string, button?: string, nonce?: string }} [o]
 */
export function renderWidget(o = {}) {
  const action = o.action ?? '/api/submit/bulk';
  const nonce = o.nonce ? ` nonce="${esc(o.nonce)}"` : '';
  return `<style${nonce}>${STYLES}</style>
<section class="bulk-submit" data-action="${esc(action)}">
  <h1>${esc(o.title ?? 'Submit sites in bulk')}</h1>
  <p class="bs-intro">${esc(o.intro ?? 'Paste one or thousands of domains or URLs (one per line, or separated by commas or spaces; JSON, CSV and OPML work too). Each one is checked, scanned, described and published on its own; nothing waits for a person.')}</p>
  <form>
    <label for="bs-domains" style="position:absolute;left:-9999px">Domains</label>
    <textarea id="bs-domains" name="domains" spellcheck="false" autocomplete="off" placeholder="${esc(o.placeholder ?? 'example.com\nhttps://another.site\nthird.dev')}"></textarea>
    <div class="bs-bar"><button type="submit">${esc(o.button ?? 'Submit')}</button><span class="bs-count">0 domains</span></div>
  </form>
  <p class="bs-summary" aria-live="polite"></p>
  <ol></ol>
  <details class="bs-rejected" hidden><summary></summary><ul></ul></details>
  <script${nonce}>${SCRIPT}</script>
</section>`;
}

/** A complete page around the widget. */
export function renderPage(o = {}) {
  return `<!doctype html>
<html lang="${esc(o.lang ?? 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(o.pageTitle ?? o.title ?? 'Bulk submit')}</title>
${o.head ?? ''}
</head>
<body>
${renderWidget(o)}
</body>
</html>`;
}
