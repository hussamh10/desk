/* ================= catchup.js: "Where we were" and automatic session titles =================
   build.py puts this file last, so its `render`, `applyEdits`, `softRender`, and `scRow` wrappers sit outside the others.
   1. "Where we were": under "Where it stands" on a thread page and on the Overview page (a session open or not), a quiet block with the lead
      of Claude's last reply. The server reads it from the transcript (POST /api/catchup, catchup.py). It never writes into the user's text.
   2. Row tooltips: each row of the sessions column gets that session's last-reply lead in its tooltip.
   3. Titles: Claude Code's own `custom-title` and `ai-title` lines (POST /api/titles) become the session's title, below the desk's own rename. */
const CUD={}, CUX={}, CULEAD={};      // CUD[key] = {items:{sid:{ts,lead,text,chars,title}}, seen}; CUX[key] = {more, open:{sid}}; CULEAD[sid] = lead, for the row tooltips
let CUBUSY=false, CUAGAIN=false, CUTIMER=0, CUSTATE='', CUKEY='';
const cuSig={v:null};
const CUWEEK=7*86400, CUSEEN_MS=5000;
const cuKey=()=>in3()?S.pid+'/'+(S.sel==='overview'?'_overview':S.sel):null;
function cuSids(){
  const p=proj(S.pid); if(!p) return [];
  const t=S.sel==='overview'?null:p.threads.find(x=>x.id===S.sel); if(S.sel!=='overview'&&!t) return [];
  return (t?t.sessions:p.unfiled).map(s=>s[2]).filter(x=>REALID.test(x));
}
const cuTitleOf=(sid,it)=>{ const p=proj(S.pid); let v=''; if(p){ const f=s=>{ if(!v&&s[2]===sid) v=s[0]; }; p.threads.forEach(t=>t.sessions.forEach(f)); p.unfiled.forEach(f); } return v||(it&&it.title)||'Session'; };
const cuAgo=ts=>{ const s=Math.max(0,Date.now()/1000-ts); return s<60?'just now':s<3600?Math.floor(s/60)+' min ago':s<86400?Math.floor(s/3600)+' h ago':Math.floor(s/86400)+' d ago'; };

/* ---- what the block shows: the newest reply, and up to two other sessions that replied in the last 7 days ---- */
function cuPick(d){
  const rows=Object.entries((d&&d.items)||{}).map(([sid,it])=>({sid,it})).filter(x=>x.it&&x.it.lead).sort((a,b)=>b.it.ts-a.it.ts);
  if(!rows.length) return null;
  const now=Date.now()/1000;
  return {top:rows[0], others:rows.slice(1).filter(x=>now-x.it.ts<CUWEEK).slice(0,2)};
}
function cuHTML(key){
  const d=CUD[key], pk=cuPick(d); if(!pk) return '';
  const x=CUX[key]||(CUX[key]={more:false,open:{}}), it=pk.top.it, isNew=!!(d.seen&&it.ts>d.seen);
  const cut=it.chars>it.text.length;
  const others=pk.others.map(o=>`<button class="cu-o ${x.open[o.sid]?'open':''}" data-cu="o" data-sid="${esc(o.sid)}" title="Also in this thread. Click to ${x.open[o.sid]?'fold':'unfold'} it."><span class="cu-ot">${esc(cuTitleOf(o.sid,o.it))} · ${cuAgo(o.it.ts)}: </span>${esc(o.it.lead)}</button>`).join('');
  return `<section class="cu" id="cu" data-key="${esc(key)}" data-sid="${esc(pk.top.sid)}" aria-label="Where we were" title="Read by the desk from the transcript of the session. These are Claude's words, not yours.">`
    +`<div class="cu-h">${isNew?'<span class="cu-dot" aria-hidden="true"></span>':''}<span class="cu-lab">Where we were</span>${isNew?'<span class="cu-new">new since you looked</span>':''}<span class="cu-meta">${esc(cuTitleOf(pk.top.sid,it))} · ${cuAgo(it.ts)}</span><span class="cu-sp"></span><button class="cu-b" data-cu="copy" title="Copy Claude's whole last reply as markdown">Copy</button></div>`
    +`<div class="cu-lead" ${x.more?'hidden':''}>${esc(it.lead)}<button class="cu-more" data-cu="more">more</button></div>`
    +`<div ${x.more?'':'hidden'} class="cu-full-w"><pre class="cu-full">${esc(it.text)}</pre>${cut?`<div class="cu-cut">Cut at ${it.text.length.toLocaleString('en-GB')} of ${it.chars.toLocaleString('en-GB')} characters.</div>`:''}<button class="cu-more" data-cu="less">less</button></div>`
    +others+`</section>`;
}
function cuPlace(force){          // put the block under "Where it stands"; no block when there is nothing to show
  const old=document.getElementById('cu'); const key=cuKey();
  const blk=document.getElementById('snstateblk');
  if(!key||!blk||blk.dataset.key!==key){ if(old) old.remove(); return; }
  const html=cuHTML(key);
  if(!html){ if(old) old.remove(); return; }
  const a=document.activeElement, sel=window.getSelection&&window.getSelection();
  if(!force&&old&&old.dataset.key===key){          // a refresh does not redraw under a focused button or a selection in progress
    if(a&&old.contains(a)) return;
    if(sel&&!sel.isCollapsed&&old.contains(sel.anchorNode)) return;
  }
  const keepScroll=old&&old.querySelector('.cu-full')?old.querySelector('.cu-full').scrollTop:0;
  if(old) old.remove();
  blk.insertAdjacentHTML('afterend',html);
  const f=document.querySelector('#cu .cu-full'); if(f&&keepScroll) f.scrollTop=keepScroll;
  cuMarkSoon();
}

/* ---- the "new since you looked" dot: it clears after 5 s of looking at the block, or at a click in it ---- */
function cuMarkSoon(){
  clearTimeout(CUTIMER); const key=cuKey(), d=key&&CUD[key], pk=d&&cuPick(d);
  if(!pk||!d.seen||!(pk.top.it.ts>d.seen)) return;
  CUTIMER=setTimeout(()=>{ if(document.visibilityState==='visible'&&document.hasFocus()&&cuKey()===key) cuFetch(true); else cuMarkSoon(); },CUSEEN_MS);
}

/* ---- reading ---- */
async function cuFetch(mark){
  const key=cuKey(); if(!key||document.visibilityState!=='visible') return;
  if(CUBUSY){ CUAGAIN=true; return; }
  const sids=cuSids();
  if(!sids.length){ delete CUD[key]; cuPlace(); return; }
  CUBUSY=true; let j;
  try{ j=await api('/api/catchup',{sids,key,mark:!!mark}); }catch(e){ CUBUSY=false; CUAGAIN=false; return; }
  CUBUSY=false; if(CUAGAIN){ CUAGAIN=false; setTimeout(()=>cuFetch(false),0); }
  CUD[key]={items:j.items||{},seen:j.seen||0};
  Object.entries(CUD[key].items).forEach(([sid,it])=>{ CULEAD[sid]=it; });
  if(cuKey()!==key) return;
  cuPlace();
  const sig=Object.entries(CUD[key].items).map(([s,i])=>s+i.ts).join();
  if(sig!==CUSTATE){ CUSTATE=sig; SCSIG=''; if(typeof drawScol==='function') drawScol(); }
}
const _render9=render;
render=function(){ _render9(); cuPlace(); const k=cuKey(); if(!k) CUKEY=''; else if(k!==CUKEY){ CUKEY=k; cuFetch(false); } };
setInterval(()=>{ if(in3()) cuFetch(false); },20000);
window.addEventListener('focus',()=>{ if(in3()) cuFetch(false); });
// when a session of the thread on screen changes its state (Claude finished a turn), read again: this rides on the page's own 3 s poll
const _softRender9=softRender;
softRender=function(){
  _softRender9();
  if(!in3()) return;
  const sg=JSON.stringify(cuSids().map(s=>{ const l=LIVE.find(x=>x.sid===s); return l?[l.state,l.since]:0; }));
  if(sg!==cuSig.v){ const first=cuSig.v===null; cuSig.v=sg; if(!first) cuFetch(false); }
};

/* ---- clicks ---- */
document.addEventListener('click',e=>{
  const b=e.target.closest&&e.target.closest('[data-cu]'); if(!b) return;
  const key=cuKey(), d=key&&CUD[key], pk=d&&cuPick(d), x=key&&(CUX[key]||(CUX[key]={more:false,open:{}})); if(!pk) return;
  const a=b.dataset.cu; b.blur();
  if(a==='more'||a==='less'){ x.more=a==='more'; cuPlace(true); }
  else if(a==='o'){ x.open[b.dataset.sid]=!x.open[b.dataset.sid]; cuPlace(true); }
  else if(a==='copy'){ copyOut(pk.top.it.text).then(r=>notice(r?'Copied the last reply':'Could not copy')); }
  if(d.seen&&pk.top.it.ts>d.seen) cuFetch(true);          // a click in the block counts as looking
}, true);

/* ---- the sessions column: the last reply of a session in its row's tooltip ---- */
const _scRow9=scRow;
scRow=function(x){
  const h=_scRow9(x), c=CULEAD[x.sid]; if(!c||!c.lead) return h;
  return h.replace(/(<button class="sc-main"[^>]*? title=")([^"]*)"/,(m,a,b)=>a+b+'\n\nLast reply, '+cuAgo(c.ts)+':\n'+esc(c.lead.length>300?c.lead.slice(0,300).replace(/\s+\S*$/,'')+'…':c.lead)+'"');
};

/* ---- titles: the desk's own rename first, then Claude Code's custom-title, then its ai-title, then what the snapshot has (the first prompt) ---- */
const CUT={map:{}, rev:'', busy:false};
function cuAllSids(){ const out=[]; D.projects.forEach(p=>{ p.threads.forEach(t=>t.sessions.forEach(s=>{ if(REALID.test(s[2])) out.push(s[2]); })); p.unfiled.forEach(s=>{ if(REALID.test(s[2])) out.push(s[2]); }); }); return [...new Set(out)].slice(0,1200); }
function cuApplyTitles(){         // idempotent; returns true when a title changed
  let ch=false;
  D.projects.forEach(p=>{
    const m=((E.p||{})[p.id]||{}).stitle||{};
    const f=s=>{ const v=CUT.map[s[2]]; if(!v||(typeof m[s[2]]==='string'&&m[s[2]])) return; if(s[0]!==v[0]){ s[0]=v[0]; ch=true; } };
    p.threads.forEach(t=>t.sessions.forEach(f)); p.unfiled.forEach(f);
  });
  return ch;
}
const _applyEdits9=applyEdits;
applyEdits=function(){ _applyEdits9(); cuApplyTitles(); };
async function cuTitles(){
  if(CUT.busy||document.visibilityState!=='visible'||!(D&&D.projects)) return;
  CUT.busy=true; let j;
  try{ j=await api('/api/titles',{sids:cuAllSids(),rev:CUT.rev}); }catch(e){ CUT.busy=false; return; }
  CUT.busy=false;
  if(j.unchanged||!j.titles) return;
  CUT.map=j.titles; CUT.rev=j.rev;
  if(cuApplyTitles()){ PANELSIG=''; SCSIG=''; HOMESIG=''; DIRTY=true; softRender(); drawHead(); }
}
setTimeout(cuTitles,600);
setInterval(cuTitles,30000);
window.addEventListener('focus',()=>cuTitles());
