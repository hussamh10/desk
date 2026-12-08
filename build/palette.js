
/* ================= Go to (Cmd+P): search projects, threads, and sessions, then go there =================
   build.py puts this file after work.js, in the same scope as live.js, so it uses the page's own names:
   D, S, proj, mark, pmark, sessMark, openProject, goLive, openSession, LIVE.
   Four scopes: All, Projects, Threads, Sessions. In All and Sessions the box also asks the server for text inside the sessions' transcripts
   (GET /api/search, search.py) and shows it in a group "In sessions" under the name matches.
   In the Mac app the native terminal can hold the keys. App.swift has a "Go to…" item (Cmd+P) in the View menu.
   It makes the web view the first responder and calls window.__deskGoto(). */
const PAL={open:false,sel:0,rows:[],sig:'',q:'',scope:'a',inP:false,pid:null,hits:[],hq:'',hst:'',hinfo:null,ctl:null,timer:0,retry:0};
const PAL_MAX=12, PAL_SCMAX=30, PAL_HITS_ALL=10, PAL_RKEY='desk-recent';
const PAL_SC=[['a','All'],['p','Projects'],['t','Threads'],['s','Sessions']];
const PAL_PH={a:'Go to, or search what was said',p:'Search projects',t:'Search threads',s:'Search sessions and what was said'};
const PAL_SRV={t:0,busy:false,map:new Map(),rows:[]};      // GET /api/search/sessions: every transcript the server indexed, with its last change. A session in it gets its real age; one missing from it (no transcript) sorts last
const $pal=document.createElement('div'); $pal.id='pal'; $pal.hidden=true; $pal.setAttribute('role','dialog'); $pal.setAttribute('aria-label','Go to');
$pal.innerHTML=`<div class="pal-in"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.6 10.6L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><input id="palq" type="text" placeholder="${PAL_PH.a}" autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="pallist" aria-label="Go to"><span class="pal-kbd">esc</span></div><div class="pal-sc" id="palsc" role="tablist" aria-label="Search in">${PAL_SC.map(([k,l],i)=>`<button type="button" class="pal-tab" role="tab" data-sc="${k}" title="${l} (⌘${i+1})">${l}</button>`).join('')}<button type="button" class="pal-proj" id="palproj" aria-pressed="false" hidden></button></div><div id="pallist" role="listbox"></div><div class="pal-foot"><span>↑ ↓ move</span><span>↵ go</span><span>⌘1–4 scope</span><span>esc close</span></div>`;
document.body.appendChild($pal);
const $palq=document.getElementById('palq'), $pall=document.getElementById('pallist'), $palsc=document.getElementById('palsc'), $palproj=document.getElementById('palproj');

/* ---- what can be found ---- */
// f is a list of [text, weight, fuzzy]: a field of the item, how much a hit there counts, and whether letters may be skipped.
function palItems(){
  const out=[], seen=new Set(), L=s=>String(s||'').toLowerCase(), now=Date.now()/1000, srv=PAL_SRV.map;
  const sess=(p,t,s)=>{
    if(!s||!s[2]||seen.has(s[2])) return; seen.add(s[2]);
    const l=liveOf(s[2])||sleepOf(s[2]), tn=t?(t.name||'Untitled thread'):'No thread', pn=p.name||'Untitled project', on=!!(l&&!l.asleep), sv=srv.get(s[2]);
    out.push({k:'s',id:'s:'+s[2],pid:p.id,tid:t?t.id:null,sid:s[2],title:s[0]||'Session',l,live:on,st:l?effState(l):null,
      mark:sessMark(s),proj:pn,thr:tn,age:on?agoS(l.activity||l.since||l.created)||'now':(sv?agoS(sv.mtime):(PAL_SRV.t?'':(s[1]||''))),
      mins:on?0:(sv?Math.max(0,(now-sv.mtime)/60):PAL_SRV.t?1e8:ageMins(s[1])),f:[[L(s[0]),1,1],[L(pn),.5,0],[L(tn),.6,1],[L(s[2]),.5,0]]});
  };
  D.projects.forEach(p=>{
    const pn=p.name||'Untitled project';
    out.push({k:'p',id:'p:'+p.id,pid:p.id,title:pn,mark:pmark(p,16),sub:p.area||'',age:p.age||'',mins:ageMins(p.age),
      f:[[L(pn),1,1],[L(p.id),.8,0],[L(p.area),.5,0],[L(p.status),.35,0]]});
    p.threads.forEach(t=>{
      const tn=t.name||'Untitled thread', n0=out.length;
      (t.sessions||[]).forEach(s=>sess(p,t,s));
      const act=Math.min(ageMins(t.age),...out.slice(n0).map(x=>x.mins));      // the newest of the thread's age and its sessions' activity
      out.splice(n0,0,{k:'t',id:'t:'+p.id+'/'+t.id,pid:p.id,tid:t.id,title:tn,mark:mark(t,16),proj:pn,age:t.age||'',mins:ageMins(t.age),act,open:isOpenSt(t),
        f:[[L(tn),1,1],[L(t.id),.8,0],[L(pn),.5,0],[L(t.purpose),.35,0]]});
    });
    (p.unfiled||[]).forEach(s=>sess(p,null,s));
  });
  LIVE.forEach(x=>{                              // a session the snapshot does not list
    const p=proj(x.pid); if(!p||seen.has(x.sid)) return;
    sess(p,null,[x.title||('Session from '+agoS(x.created)+' ago'),agoS(x.created)||'',x.sid]);
  });
  PAL_SRV.rows.forEach(r=>{                      // a transcript the desk has no row for: one he never filed
    const p=proj(r.pid); if(!p||seen.has(r.sid)||r.n<1) return;
    if((((E.p||{})[p.id])||{}).removed&&E.p[p.id].removed.includes(r.sid)) return;       // he removed it on purpose
    sess(p,null,[r.title,agoS(r.mtime),r.sid]);
  });
  return out;
}

/* ---- matching ---- */
// How well one lower-case word fits one lower-case field: 100 exact, 85 prefix, 65 start of a word, 45 inside, 40 first letters of words, under 28 letters in order.
function palFz(t,w,fuzzy){
  if(t===w) return 100; if(t.startsWith(w)) return 85;
  let i=t.indexOf(w); while(i>0&&/[a-z0-9]/.test(t[i-1])) i=t.indexOf(w,i+1);
  if(i>=0) return 65; if(t.includes(w)) return 45;
  if(!fuzzy||w.length<2||t.length>120) return 0;
  if(t.split(/[^a-z0-9]+/).map(x=>x[0]||'').join('').includes(w)) return 40;       // first letters of words: mdq for Meta discourse quality
  let best=0;
  for(let s=t.indexOf(w[0]);s>=0;s=t.indexOf(w[0],s+1)){
    let j=s;
    for(let k=1;k<w.length&&j>=0;k++) j=t.indexOf(w[k],j+1);
    if(j<0) break;
    const span=j-s+1; if(span<=w.length*2+2) best=Math.max(best,28*w.length/span);
  }
  return best;
}
const PAL_KIND={p:8,t:4,s:0};
function palRank(items,q,max){
  const toks=q.split(/\s+/).filter(Boolean), res=[];
  items.forEach(it=>{
    let sum=0;
    for(const w of toks){
      let best=0; for(const [t,wt,fz] of it.f){ if(t){ const v=palFz(t,w,fz)*wt; if(v>best) best=v; } }
      if(!best) return; sum+=best;
    }
    const tl=it.title.toLowerCase(), tier=tl===q?3:tl.startsWith(q)?2:1;
    // Exact, then prefix, then the rest. Inside a tier: match quality, kind, and how recently it was active. A session that is on counts as active now.
    const recent=12*Math.exp(-it.mins/(3*1440)), on=it.live?(it.st==='ask'||it.st==='turn'?14:10):0;
    res.push({it,tier,score:sum/toks.length+PAL_KIND[it.k]+recent+on});
  });
  res.sort((a,b)=>b.tier-a.tier||b.score-a.score||a.it.mins-b.it.mins||a.it.title.localeCompare(b.it.title));
  return res.slice(0,max||PAL_MAX).map(r=>r.it);
}

/* ---- the empty query ---- */
function palRecentIds(){ try{ const a=JSON.parse(localStorage.getItem(PAL_RKEY)||'[]'); return Array.isArray(a)?a:[]; }catch(e){ return []; } }
let palLast='';
function palVisit(){
  if(S.view!=='project'||!proj(S.pid)) return;
  const id=S.sel&&S.sel!=='overview'?'t:'+S.pid+'/'+S.sel:'p:'+S.pid;
  if(id===palLast) return; palLast=id;
  try{ const a=palRecentIds().filter(x=>x!==id); a.unshift(id); localStorage.setItem(PAL_RKEY,JSON.stringify(a.slice(0,12))); }catch(e){}
}
// All: sessions that are on (needs you first), then the threads and projects you opened last.
function palEmpty(items){
  const by=new Map(items.map(i=>[i.id,i])), rows=[], add=(i,sec)=>{ if(i&&!rows.some(r=>r.it===i)) rows.push({it:i,sec}); };
  items.filter(i=>i.k==='s'&&i.live).sort((a,b)=>SORDER[a.st]-SORDER[b.st]||a.mins-b.mins).slice(0,8).forEach(i=>add(i,'On now'));
  palRecentIds().forEach(id=>add(by.get(id),'Recent'));
  if(rows.length<6) items.filter(i=>i.k==='p').sort((a,b)=>a.mins-b.mins).forEach(i=>{ if(rows.length<PAL_MAX) add(i,'Recent'); });
  return rows.slice(0,PAL_MAX);
}
// A scope with no query lists everything of its kind, up to PAL_SCMAX rows.
function palEmptyScope(items,sc){
  if(sc==='p') return items.slice().sort((a,b)=>a.mins-b.mins||a.title.localeCompare(b.title)).slice(0,PAL_SCMAX).map(it=>({it}));
  if(sc==='t'){                                   // open threads, the ones he opened last first, then by the newest activity
    const h=palRecentIds(), rk=id=>{ const i=h.indexOf(id); return i<0?1e9:i; };
    return items.filter(i=>i.open).sort((a,b)=>rk(a.id)-rk(b.id)||a.act-b.act||a.title.localeCompare(b.title)).slice(0,PAL_SCMAX).map(it=>({it}));
  }
  const on=items.filter(i=>i.live).sort((a,b)=>SORDER[a.st]-SORDER[b.st]||a.mins-b.mins);       // sessions: on first, then all the others, newest first
  const off=items.filter(i=>!i.live).sort((a,b)=>a.mins-b.mins||a.title.localeCompare(b.title));
  return on.map(it=>({it,sec:'On now'})).concat(off.map(it=>({it,sec:on.length?'Earlier':''}))).slice(0,PAL_SCMAX);
}

/* ---- text inside sessions (the server's index) ---- */
const palToks=q=>(q.toLowerCase().match(/[\p{L}\p{N}_]+/gu)||[]).slice(0,8);
const palWant=q=>(PAL.scope==='a'||PAL.scope==='s')&&q.length>=3;
const palKey=q=>q+'|'+(PAL.inP&&PAL.pid?PAL.pid:'');
function palSchedule(){
  clearTimeout(PAL.timer); clearTimeout(PAL.retry);
  const q=$palq.value.trim();
  if(!palWant(q)){ if(PAL.ctl) PAL.ctl.abort(); PAL.hits=[]; PAL.hq=''; PAL.hst=''; PAL.hinfo=null; return; }
  if(PAL.hq===palKey(q)&&PAL.hst==='done') return;
  PAL.hst='wait'; PAL.timer=setTimeout(palFetch,250);
}
async function palFetch(){
  const q=$palq.value.trim(), key=palKey(q); if(!PAL.open||!palWant(q)) return;
  if(PAL.ctl) PAL.ctl.abort();
  const ctl=PAL.ctl=new AbortController(); PAL.hst='load';
  try{
    const r=await fetch('/api/search?q='+encodeURIComponent(q)+(PAL.inP&&PAL.pid?'&project='+encodeURIComponent(PAL.pid):''),{signal:ctl.signal});
    if(!r.ok) throw new Error('search '+r.status);
    const j=await r.json(); if(ctl!==PAL.ctl||!PAL.open) return;
    PAL.hits=j.hits||[]; PAL.hq=key; PAL.hinfo=j; PAL.hst='done';
    if(j.indexing) PAL.retry=setTimeout(()=>{ if(PAL.open&&palKey($palq.value.trim())===key){ PAL.hst='wait'; palFetch(); } },2500);      // the first index build is still running: ask again
  }catch(e){ if(e.name==='AbortError') return; if(ctl!==PAL.ctl) return; PAL.hits=[]; PAL.hq=''; PAL.hst='err'; PAL.hinfo=null; }
  palDraw(true);
}
async function palSrvLoad(){
  if(PAL_SRV.busy||Date.now()-PAL_SRV.t<45000) return; PAL_SRV.busy=true;
  try{ const j=await api('/api/search/sessions'); PAL_SRV.rows=j.sessions||[]; PAL_SRV.map=new Map(PAL_SRV.rows.map(r=>[r.sid,r])); PAL_SRV.t=Date.now(); if(PAL.open) palDraw(true); }
  catch(e){ PAL_SRV.t=Date.now()-30000; }          // an old server has no such route: try again in 15 s
  PAL_SRV.busy=false;
}

/* ---- drawing ---- */
function palHi(title,toks){
  const lo=title.toLowerCase(), r=[];
  toks.forEach(w=>{ const i=lo.indexOf(w); if(i>=0) r.push([i,i+w.length]); });
  r.sort((a,b)=>a[0]-b[0]); const m=[];
  r.forEach(x=>{ const l=m[m.length-1]; if(l&&x[0]<=l[1]) l[1]=Math.max(l[1],x[1]); else m.push(x.slice()); });
  let h='',c=0; m.forEach(([a,b])=>{ h+=esc(title.slice(c,a))+'<mark>'+esc(title.slice(a,b))+'</mark>'; c=b; });
  return h+esc(title.slice(c));
}
function palHiAll(s,toks){          // every place a word occurs (a snippet, not a name)
  if(!toks.length) return esc(s);
  const lo=s.toLowerCase(), m=[];
  toks.forEach(w=>{ for(let i=lo.indexOf(w);i>=0;i=lo.indexOf(w,i+w.length)) m.push([i,i+w.length]); });
  m.sort((a,b)=>a[0]-b[0]); const u=[];
  m.forEach(x=>{ const l=u[u.length-1]; if(l&&x[0]<=l[1]) l[1]=Math.max(l[1],x[1]); else u.push(x.slice()); });
  let h='',c=0; u.forEach(([a,b])=>{ h+=esc(s.slice(c,a))+'<mark>'+esc(s.slice(a,b))+'</mark>'; c=b; });
  return h+esc(s.slice(c));
}
const PAL_KL={p:'Project',t:'Thread',s:'Session'};
function palSub(it){
  const parts=[], one=PAL.scope!=='a';            // inside a scope the kind is known: show only where it is
  if(!one) parts.push(`<b>${PAL_KL[it.k]}</b>`);
  if(it.k==='p'){ if(it.sub) parts.push(esc(it.sub)); }
  else { parts.push(esc(it.proj)); if(it.k==='s') parts.push(esc(it.thr)); }
  return parts.join(' · ');
}
const PAL_MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function palDate(ts){
  if(!ts) return ''; const d=new Date(ts*1000), n=new Date();
  if(d.toDateString()===n.toDateString()) return d.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
  return d.getDate()+' '+PAL_MON[d.getMonth()]+(d.getFullYear()!==n.getFullYear()?' '+d.getFullYear():'');
}
// The rows of the list, in order: name matches, then the hits in session text. A row is {row:<item>} or {sec:<title>}.
function palBuild(){
  const q=$palq.value.trim().toLowerCase(), toks=q.split(/\s+/).filter(Boolean), sc=PAL.scope;
  let items=palItems();
  if(sc!=='a') items=items.filter(i=>i.k===sc);
  if(PAL.inP&&PAL.pid&&sc!=='p') items=items.filter(i=>i.pid===PAL.pid);
  const list=[];
  let names;
  if(q) names=palRank(items,q,sc==='a'?PAL_MAX:PAL_SCMAX).map(it=>({it}));
  else names=sc==='a'?palEmpty(items):palEmptyScope(items,sc);
  names.forEach((r,i)=>{ if(r.sec&&(i===0||names[i-1].sec!==r.sec)) list.push({sec:r.sec}); list.push({row:r.it}); });
  const byS=new Map(items.map(i=>[i.sid,i]));
  // The hits: for the current query and scope. While the next ones load, the old ones stay, dimmed and not selectable.
  const hq=$palq.value.trim(), want=palWant(hq), cur=want&&PAL.hq===palKey(hq)&&PAL.hst==='done', hits=want?PAL.hits:[];
  const idx=cur&&PAL.hinfo&&PAL.hinfo.indexing, wait=want&&(PAL.hst==='wait'||PAL.hst==='load');
  const state=PAL.hst==='err'&&want?'search unavailable':idx?'indexing '+PAL.hinfo.done+' of '+PAL.hinfo.total+'…':(wait&&!hits.length?'searching…':'');
  const stale=!cur, cap=sc==='a'?PAL_HITS_ALL:hits.length;
  if(hits.length){
    list.push({sec:'In sessions',state,stale});
    let prev=null;
    hits.slice(0,cap).forEach(h=>{
      const base=byS.get(h.sid), row={k:'h',h,sid:h.sid,pid:h.pid,title:(base&&base.title)||h.title,
        proj:base?base.proj:((proj(h.pid)||{}).name||''),thr:base?base.thr:'No thread',cont:prev===h.sid};
      prev=h.sid; list.push({row,stale});
    });
    if(hits.length>cap&&!stale) list.push({row:{k:'m',n:hits.length-cap}});
  } else if(state&&names.length) list.push({sec:'In sessions',state});
  return {list,toks,q,pending:!!state&&state!=='search unavailable'};
}
function palDraw(keep){
  const b=palBuild(), list=b.list, rows=[];
  let html='';
  list.forEach(x=>{
    if(x.sec!==undefined){ html+=`<div class="pal-sec${x.stale?' stale':''}"><span>${esc(x.sec)}</span>${x.state?`<em>${esc(x.state)}</em>`:''}</div>`; return; }
    const it=x.row;
    if(x.stale){ html+=palHitHtml(it,-1,b.toks); return; }                // old hits: shown, not selectable
    const i=rows.length; rows.push(it);
    html+=it.k==='h'?palHitHtml(it,i,b.toks):it.k==='m'?`<div class="pal-row pal-moreall" id="palr${i}" role="option" data-i="${i}"><span class="pal-mk"></span><span class="pal-tx"><span class="pal-t pal-ma">${it.n} more in sessions. <b>Show all</b> (⌘4)</span></span></div>`
      :`<div class="pal-row" id="palr${i}" role="option" data-i="${i}"><span class="pal-mk">${it.mark}</span><span class="pal-tx"><span class="pal-t">${palHi(it.title,b.toks)}</span><span class="pal-s">${palSub(it)}</span></span><span class="pal-a">${esc(it.age)}</span></div>`;
  });
  if(!rows.length&&!html.includes('pal-hit')) html+=`<div class="pal-none">${b.q?(b.pending?'Searching what was said…':'Nothing matches “'+esc($palq.value.trim())+'”.'):'Nothing to show yet.'}</div>`;
  PAL.rows=rows;
  if(keep) PAL.sel=Math.min(PAL.sel,Math.max(0,PAL.rows.length-1)); else PAL.sel=0;
  const sig=html+'|'+PAL.sel; if(sig!==PAL.sig){ PAL.sig=sig; const top=$pall.scrollTop; $pall.innerHTML=html; if(keep) $pall.scrollTop=top; }
  palMark(!keep);
}
function palHitHtml(h,i,toks){
  const id=i>=0?` id="palr${i}" role="option" data-i="${i}"`:'', hh=h.h, snip=palHiAll(hh.snip,toks), who=hh.who==='you'?'You':'Claude';
  const more=hh.more?`<span class="pal-more">+${hh.more} more in this session</span>`:'';
  const head=h.cont?'':`<span class="pal-t">${esc(h.title)}</span><span class="pal-s">${esc(h.proj)} › ${esc(h.thr)}</span>`;
  return `<div class="pal-row pal-hit${h.cont?' cont':''}${h.stale?' stale':''}"${id}><span class="pal-mk">${h.cont?'':sessMark([h.title,'',h.sid])}</span><span class="pal-tx">${head}<span class="pal-q"><span class="pal-qt"><b>${who}</b> ${snip}</span>${more}</span></span><span class="pal-a">${esc(palDate(hh.ts))}</span></div>`;
}
function palMark(scroll){
  $pall.querySelectorAll('.pal-row[data-i]').forEach(r=>{ const on=+r.dataset.i===PAL.sel; r.classList.toggle('on',on); r.setAttribute('aria-selected',on); if(on&&scroll) r.scrollIntoView({block:'nearest'}); });
  const cur=$pall.querySelector('.pal-row.on'); if(cur) $palq.setAttribute('aria-activedescendant',cur.id); else $palq.removeAttribute('aria-activedescendant');
}
function palTabs(){
  $palsc.querySelectorAll('.pal-tab').forEach(b=>{ const on=b.dataset.sc===PAL.scope; b.classList.toggle('on',on); b.setAttribute('aria-selected',on); });
  const p=PAL.pid&&proj(PAL.pid), show=!!p&&PAL.scope!=='p';
  $palproj.hidden=!show; $palproj.classList.toggle('on',show&&PAL.inP); $palproj.setAttribute('aria-pressed',show&&PAL.inP);
  if(p){ $palproj.textContent='in '+(p.name||'Untitled project'); $palproj.title=(PAL.inP?'Searching only in ':'Search only in ')+(p.name||'this project')+' (⌘⇧P)'; }
  $palq.placeholder=PAL_PH[PAL.scope];
}
function palScope(sc){
  if(!PAL_SC.some(x=>x[0]===sc)) return;
  PAL.scope=sc; PAL.sel=0; palTabs(); palSchedule(); palDraw(); $palq.focus();
}
function palToggleP(on){
  if(!(PAL.pid&&proj(PAL.pid))) return;
  PAL.inP=on===undefined?!PAL.inP:!!on; PAL.hq=''; PAL.hst=''; PAL.sel=0; palTabs(); palSchedule(); palDraw(); $palq.focus();
}

/* ---- go ---- */
function palGo(it){
  if(!it) return;
  if(it.k==='m') return palScope('s');                // "Show all"
  palClose(true);
  if(it.k==='p') return openProject(it.pid);
  if(it.k==='t') return openProject(it.pid,it.tid);
  const l=it.l||liveOf(it.sid)||sleepOf(it.sid);      // a hit in session text has no item: look the session up now
  if(l) return goLive(l.name);                        // on or asleep: goLive opens the project and thread, then attaches or resumes
  const p=proj(it.pid); if(!p) return;
  const w=whereIs(p,it.sid); openProject(p.id,w==='loose'?null:w); openSession(p,{sid:it.sid});
}
function palOpen(o){
  const withP=!!(o&&o.project);
  if(PAL.open){ if(withP) palToggleP(true); $palq.focus(); $palq.select(); return; }
  if(PANEL) setPanel(false);                        // the Sessions list sits in the same place
  closePicker();
  PAL.open=true; PAL.sig=''; PAL.scope='a'; PAL.hits=[]; PAL.hq=''; PAL.hst=''; PAL.hinfo=null;
  PAL.pid=S.view==='project'&&proj(S.pid)?S.pid:null; PAL.inP=withP&&!!PAL.pid;
  $palq.value=''; $pal.hidden=false; palTabs(); palDraw(); $palq.focus(); palSrvLoad();
}
function palClose(skipFocus){
  if(!PAL.open) return; PAL.open=false; $pal.hidden=true; $palq.blur();
  clearTimeout(PAL.timer); clearTimeout(PAL.retry); if(PAL.ctl) PAL.ctl.abort();
  if(!skipFocus && inWork() && T.term && T.term.focus) T.term.focus();     // give the keys back to the terminal
}
window.__deskGoto=function(){ palOpen(); };          // the Mac app's "Go to…" menu item calls this

/* ---- keys. A listener on window in the capture phase runs before every other key handler on the page. ---- */
window.addEventListener('keydown', e=>{
  if(e.isComposing) return;
  const k=(e.key||'').toLowerCase();
  if(k==='p'&&e.shiftKey&&e.metaKey&&!e.ctrlKey&&!e.altKey){          // Cmd+Shift+P: open with "in this project" on
    e.preventDefault(); e.stopImmediatePropagation(); return palOpen({project:true});
  }
  if(k==='p'&&!e.shiftKey&&!e.altKey&&(e.metaKey!==e.ctrlKey)){
    const inTerm=!!(e.target.closest&&e.target.closest('#termpane'));
    if(e.ctrlKey&&inTerm&&!PAL.open) return;        // Ctrl+P is Claude's "previous", so the terminal keeps it
    if(NATIVE&&e.metaKey) return;                   // in the app the menu item takes Cmd+P
    e.preventDefault(); e.stopImmediatePropagation();
    if(PAL.open&&e.ctrlKey){ palMove(-1); return; }
    return PAL.open?palClose():palOpen();
  }
  if(!PAL.open) return;
  if(e.key==='Escape'){ e.preventDefault(); e.stopImmediatePropagation(); return palClose(); }
  if((e.metaKey||e.ctrlKey)&&!e.altKey&&!e.shiftKey&&/^[1-4]$/.test(e.key)){        // Cmd+1 to Cmd+4 (or Ctrl+1 to Ctrl+4): the scope
    e.preventDefault(); e.stopImmediatePropagation(); return palScope(PAL_SC[+e.key-1][0]);
  }
  if(e.target!==$palq) return;
  if(e.key==='Backspace'&&!$palq.value&&PAL.scope!=='a'&&!e.metaKey&&!e.ctrlKey&&!e.altKey){ e.preventDefault(); return palScope('a'); }     // Backspace in an empty box leaves the scope
  const down=e.key==='ArrowDown'||(e.key==='Tab'&&!e.shiftKey)||(e.ctrlKey&&k==='n'), up=e.key==='ArrowUp'||(e.key==='Tab'&&e.shiftKey);
  if(down||up){ e.preventDefault(); e.stopPropagation(); return palMove(down?1:-1); }
  if(e.key==='Enter'){ e.preventDefault(); e.stopPropagation(); return palGo(PAL.rows[PAL.sel]); }
},true);
function palMove(d){ const n=PAL.rows.length; if(!n) return; PAL.sel=(PAL.sel+d+n)%n; palMark(true); }
$palq.addEventListener('input',()=>{
  const m=/^([pts]) /i.exec($palq.value);           // "p ", "t ", "s " at the start: switch scope, and drop the two characters
  if(m){ $palq.value=$palq.value.slice(2); PAL.scope={p:'p',t:'t',s:'s'}[m[1].toLowerCase()]; palTabs(); }
  PAL.sel=0; palSchedule(); palDraw();
});
$pall.addEventListener('mousedown',e=>e.preventDefault());                       // keep the keys in the box
$palsc.addEventListener('mousedown',e=>e.preventDefault());
$palsc.addEventListener('click',e=>{ const t=e.target.closest('.pal-tab'); if(t) return palScope(t.dataset.sc); if(e.target.closest('#palproj')) palToggleP(); });
$pall.addEventListener('mousemove',e=>{ const r=e.target.closest('.pal-row[data-i]'); if(r&&+r.dataset.i!==PAL.sel){ PAL.sel=+r.dataset.i; palMark(false); } });
$pall.addEventListener('click',e=>{ const r=e.target.closest('.pal-row[data-i]'); if(r) palGo(PAL.rows[+r.dataset.i]); });
document.addEventListener('click',e=>{ if(PAL.open&&!e.target.closest('#pal')) palClose(true); },true);

/* ---- hooks: remember what you opened; keep the live marks fresh while the box is open ---- */
const palRender0=render;
render=function(){ palRender0.apply(this,arguments); palVisit(); };
const palDrawLive0=drawLive;
drawLive=function(){ palDrawLive0.apply(this,arguments); if(PAL.open) palDraw(true); };
