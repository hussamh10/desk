/* ================= the edit store, and live facts about each project (store.js) =================
   build.py puts this file after work.js, in the same scope as the page script.

   1. The edit store. The page keeps one object E: layout, project edits, thread edits, moved and removed sessions.
      It used to live in localStorage only. Now the desk server holds it (STATE/edits.json, GET and PUT /api/edits,
      with a revision number), so the Mac app and a browser show the same desk.
        - Before its first render the page reads E from the server (storeBoot).
        - persist() (the page's own save call) now waits 400 ms, then sends E (storeFlush).
        - A PUT names the revision it read. On 409 the page takes the server's E, applies its own change on top
          (merge3, a three-way merge against the last E the server confirmed), and sends again, once.
        - Every 4 s the page asks whether the revision moved (storeTick). It takes the new E only when it has no
          unsent change of its own and the user is not typing, dragging, or holding a menu (the page's canRender).
        - localStorage 'desk-edits-v4-cache' keeps a copy. The page shows it only when the server cannot be reached,
          and says so. The old key 'desk-edits-v4' is read once for migration and never changed or removed.
   2. Live facts (GET /api/auto): the status line from the project's own record, shown grey under the user's own
      line; the age of the project's newest session; sessions that began outside the desk. */
const OLDKEY='desk-edits-v4', METAKEY='desk-edits-v4-meta', UNSENT='desk-edits-v4-unsent', SKIPKEY='desk-edits-v4-skip';
const ST={rev:0, base:{}, baseKnown:true, online:true, ready:false, dirty:false, saving:false, again:false, t:0, redo:false, ticking:false, ft:0};
const AUTO={pr:{}, ts:0, sig:''};
const lget=k=>{ try{ return localStorage.getItem(k); }catch(e){ return null; } };
const lset=(k,v)=>{ try{ localStorage.setItem(k,v); }catch(e){} };
const clone=x=>JSON.parse(JSON.stringify(x));
function canon(x){ if(Array.isArray(x)) return '['+x.map(canon).join(',')+']'; if(x&&typeof x==='object') return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}'; return JSON.stringify(x); }
const same=(a,b)=>canon(a)===canon(b);
const hashOf=s=>{ let h=2166136261; for(let i=0;i<s.length;i++){ h^=s.charCodeAt(i); h=Math.imul(h,16777619); } return (h>>>0).toString(16); };
async function sfetch(method,url,body,ms){
  const ac=new AbortController(), to=setTimeout(()=>ac.abort(),ms||4000);
  try{
    const r=await fetch(url,{method,signal:ac.signal,headers:method==='GET'?{}:{'Content-Type':'application/json','X-Desk':'1'},body:body===undefined?undefined:JSON.stringify(body)});
    let j={}; try{ j=await r.json(); }catch(e){}
    return {ok:r.ok,status:r.status,j};
  } finally{ clearTimeout(to); }
}

/* ---- small notices that stay until hidden (the toast lasts 2 s) ---- */
const BAN={};
function banner(id,msg){
  if(msg===null) delete BAN[id]; else BAN[id]=msg;
  let el=document.getElementById('storebar');
  if(!el){ el=document.createElement('div'); el.id='storebar'; el.setAttribute('role','status'); document.body.appendChild(el); }
  const ids=Object.keys(BAN); el.hidden=!ids.length;
  el.innerHTML=ids.map(k=>`<div class="sb-row"><span>${esc(BAN[k])}</span><button class="textbtn" data-sbx="${k}" aria-label="Hide this notice">Hide</button></div>`).join('');
}
document.addEventListener('click',e=>{ const b=e.target.closest&&e.target.closest('[data-sbx]'); if(b){ banner(b.dataset.sbx,null); e.stopPropagation(); } },true);
(function(){
  const st=document.createElement('style');
  st.textContent=`.auto{font-size:12px;line-height:1.35;color:var(--grey);margin-top:3px;text-align:left}
.card .auto{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sn-state .auto{margin:4px 0 0}
#storebar{position:fixed;top:46px;right:16px;z-index:45;max-width:360px;display:flex;flex-direction:column;gap:6px}
#storebar[hidden]{display:none}
#storebar .sb-row{background:var(--yellow-note-bg);border:1px solid var(--yellow-note-rule);color:var(--yellow-note-ink);border-radius:12px;padding:8px 10px;font-size:12.5px;line-height:1.4;display:flex;gap:10px;align-items:flex-start;box-shadow:0 2px 10px var(--shadow)}
#storebar .sb-row span{flex:1}
#storebar .sb-row .textbtn{flex:none;font-size:12px}
body.work #storebar{top:auto;bottom:64px;right:auto;left:calc(var(--rl,700px) + 10px);width:calc(var(--nw,380px) - 20px);max-width:none}`;
  document.head.appendChild(st);
})();

/* ---- the offline state ---- */
function goOffline(){
  if(!ST.online) return; ST.online=false;
  banner('offline','The desk server did not answer. This page shows the copy saved in this browser. Your edits stay here until the server answers.');
  notice('Edit store offline: edits are kept in this browser');
}
function cacheWrite(){ lset(EKEY,JSON.stringify(E)); lset(METAKEY,JSON.stringify({rev:ST.rev,dirty:ST.dirty})); }
function flash(){ const el=document.getElementById('saved'); if(!el) return; el.classList.add('on'); clearTimeout(ST.ft); ST.ft=setTimeout(()=>el.classList.remove('on'),1200); }

/* ---- a three-way merge of E: base is the last E the server confirmed, mine is the page's E, theirs is the server's now ----
   Per key: only one side changed it, that side wins. Both changed it, mine wins. Lists that only grow or shrink by item
   (added, deleted, removed, hidden) merge as sets. Other lists (order, sessions) count as one value. */
const SETKEYS=new Set(['added','deleted','removed','hidden']);
const isObj=x=>x&&typeof x==='object'&&!Array.isArray(x);
function mergeSet(b,m,t){
  b=Array.isArray(b)?b:[]; const has=(a,x)=>a.some(y=>same(x,y)), out=t.slice();
  m.forEach(x=>{ if(!has(b,x)&&!has(out,x)) out.push(x); });                 // I added it
  return out.filter(x=>!(has(b,x)&&!has(m,x)));                              // I removed it
}
function merge3(base,mine,theirs){
  if(same(mine,theirs)) return clone(mine);
  if(same(mine,base)) return clone(theirs);
  if(same(theirs,base)) return clone(mine);
  if(isObj(mine)&&isObj(theirs)){
    const b=isObj(base)?base:{}, out={};
    new Set([...Object.keys(theirs),...Object.keys(mine)]).forEach(k=>{
      const inM=k in mine, inT=k in theirs, inB=k in b;
      if(inM&&inT){
        out[k]=(SETKEYS.has(k)&&Array.isArray(mine[k])&&Array.isArray(theirs[k]))?mergeSet(b[k],mine[k],theirs[k]):merge3(b[k],mine[k],theirs[k]);
      } else if(inM){ if(!inB||!same(mine[k],b[k])) out[k]=clone(mine[k]); }   // they removed it: it stays only if I changed it
      else if(inT){ if(!inB||!same(theirs[k],b[k])) out[k]=clone(theirs[k]); } // I removed it: it stays only if they changed it
    });
    return out;
  }
  return clone(mine);
}

/* ---- from E to what the page shows ---- */
function redoD(){        // rebuild D from the snapshot and E, as the page's own undo does
  Object.assign(D,JSON.parse(BASE)); applyEdits();
  const p=proj(S.pid);
  if(S.view==='project'){ if(!p) S.view='home'; else if(S.sel!=='overview'&&!p.threads.find(t=>t.id===S.sel)) S.sel='overview'; }
  S.menu=null; S.move=null;
}
function tryRedo(){ if(ST.redo&&canRender()){ ST.redo=false; redoD(); render(); } }
const mayAdopt=()=>ST.ready&&!ST.dirty&&!ST.saving&&!ST.t&&canRender();
function adoptRemote(rev,edits){
  ST.rev=rev; ST.base=clone(edits); ST.baseKnown=true; E=clone(edits); ST.dirty=false; ST.redo=false; cacheWrite(); redoD(); render();
}
function mergeIn(cur){   // the server's edits changed under me: keep my change on top of them
  const theirs=cur.edits||{};
  E=merge3(ST.base,E,theirs); ST.base=clone(theirs); ST.baseKnown=true; ST.rev=cur.rev; ST.redo=true; cacheWrite(); tryRedo();
}

/* ---- saving ---- */
persist=function(){                       // replaces the page's persist: same name, same callers
  ST.dirty=true;
  const rb=document.getElementById('resetedits'); if(rb) rb.hidden=false;
  clearTimeout(ST.t); ST.t=setTimeout(()=>{ ST.t=0; storeFlush(); },400);
};
async function storeFlush(){
  if(ST.saving){ ST.again=true; return; }
  ST.saving=true;
  try{
    do{
      ST.again=false;
      if(!ST.online&&!(await storeReconnect())) break;
      for(let k=0;k<2;k++){                // the second round is the one retry after a 409
        const mine=clone(E);
        if(same(mine,ST.base)){ ST.dirty=false; break; }
        let r;
        try{ r=await sfetch('PUT','/api/edits',{rev:ST.rev,edits:mine}); }catch(e){ goOffline(); break; }
        if(r.ok){ ST.rev=r.j.rev; ST.base=mine; ST.dirty=!same(E,mine); flash(); break; }
        if(r.status===409&&r.j.current){ mergeIn(r.j.current); continue; }
        notice('Not saved: '+(r.j.error||('the desk server answered '+r.status))); break;
      }
    }while(ST.again);
  } finally{ ST.saving=false; cacheWrite(); }
}
async function storeReconnect(){          // true when the server answers and the page may send
  let r; try{ r=await sfetch('GET','/api/edits'); }catch(e){ return false; }
  if(!r.ok) return false;
  const srv=r.j.edits||{}, rev=r.j.rev;
  ST.online=true; banner('offline',null);
  if(ST.dirty&&rev===ST.rev){ ST.base=clone(srv); notice('The desk server answers again. Sending your edits.'); return true; }
  if(ST.dirty&&ST.baseKnown){ mergeIn({rev,edits:srv}); notice('The desk server answers again. Your edits are merged with its changes and sent.'); return true; }   // the server moved while this page was cut off
  if(ST.dirty&&!same(E,srv)){
    lset(UNSENT,JSON.stringify(E)); ST.dirty=false;
    banner('unsent','Edits made while the desk server was down were not sent, because the server changed meanwhile. They are in this browser under "'+UNSENT+'".');
    adoptRemote(rev,srv); return true;
  }
  if(!ST.dirty&&(rev!==ST.rev||!same(E,srv))&&mayAdopt()) adoptRemote(rev,srv);
  return true;
}
window.addEventListener('pagehide',()=>{    // a last attempt for an unsent change; the cache copy covers a failure
  clearTimeout(ST.t); ST.t=0; cacheWrite();
  if(ST.ready&&ST.online&&ST.dirty&&!ST.saving) try{ fetch('/api/edits',{method:'PUT',keepalive:true,headers:{'Content-Type':'application/json','X-Desk':'1'},body:JSON.stringify({rev:ST.rev,edits:E})}); }catch(e){}
});

/* ---- reading: every 4 s, and when the window comes back ---- */
async function storeTick(){
  if(!ST.ready||document.visibilityState!=='visible'||ST.ticking) return;
  ST.ticking=true;
  try{
    if(!ST.online){ if(await storeReconnect()&&ST.dirty) storeFlush(); }
    else if(ST.dirty&&!ST.saving&&!ST.t) storeFlush();               // an earlier send failed or hit a second 409
    else if(!ST.dirty&&!ST.saving){
      let r=null; try{ r=await sfetch('GET','/api/edits?since='+ST.rev); }catch(e){}
      if(!r||!r.ok) goOffline();
      else if(!r.j.same&&r.j.rev!==ST.rev&&mayAdopt()) adoptRemote(r.j.rev,r.j.edits||{});
    }
    tryRedo();
    if(Date.now()-AUTO.ts>15000) autoRefresh();
  } finally{ ST.ticking=false; }
}
document.addEventListener('focusout',()=>setTimeout(()=>{      // the user left a field: apply what waited for it
  tryRedo(); if(ST.autoDefer&&canRender()){ ST.autoDefer=false; applyAuto(); render(); }
},0));
document.addEventListener('visibilitychange',storeTick);
window.addEventListener('focus',storeTick);

/* ---- first read, and the one-time move of the old local edits to the server ---- */
const localOld=()=>{ try{ const x=JSON.parse(lget(OLDKEY)||'null'); return x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length?x:null; }catch(e){ return null; } };
function oldEditsNotice(srv){      // this browser holds old edits that the server does not: say so once, change nothing
  const old=localOld(); if(!old) return; const h=hashOf(canon(old));
  if(lget(SKIPKEY)===h) return; lset(SKIPKEY,h);
  if(!same(old,srv)) banner('old','This browser holds older edits that the desk server does not have. The desk shows the server\'s edits, and nothing was uploaded. The older copy stays in this browser under "'+OLDKEY+'".');
}
async function migrate(meta){      // the server has no edits.json yet
  const old=localOld(), cache=(meta.dirty&&Object.keys(E).length)?E:null, cand=cache||old;
  if(!cand){ E={}; return; }
  let r=null; try{ r=await sfetch('PUT','/api/edits',{rev:0,edits:cand}); }catch(e){}
  if(r&&r.ok){
    ST.rev=r.j.rev; E=clone(cand); ST.base=clone(cand); ST.dirty=false;
    if(old) lset(SKIPKEY,hashOf(canon(old)));
    notice('Your edits are now saved on the desk server');
  } else if(r&&r.status===409&&r.j.current){        // another page uploaded first: it wins
    ST.rev=r.j.current.rev; E=clone(r.j.current.edits||{}); ST.base=clone(E); ST.dirty=false; oldEditsNotice(E);
  } else { E=clone(cand); ST.rev=0; ST.base={}; ST.baseKnown=false; ST.dirty=true; goOffline(); }
}
async function storeBoot(){
  const meta=(()=>{ try{ return JSON.parse(lget(METAKEY)||'null')||{}; }catch(e){ return {}; } })();
  let r=null; await Promise.all([ sfetch('GET','/api/edits').then(x=>{ r=x; }).catch(()=>{}), autoLoad().catch(()=>{}) ]);
  if(r&&r.ok&&typeof r.j.rev==='number'){
    ST.rev=r.j.rev;
    if(r.j.edits){
      const srv=r.j.edits;
      if(meta.dirty&&meta.rev===ST.rev&&!same(E,srv)){ ST.base=clone(srv); ST.dirty=true; }        // edits made while the server was down; nobody wrote since
      else {
        if(meta.dirty&&!same(E,srv)){ lset(UNSENT,JSON.stringify(E)); banner('unsent','Edits made while the desk server was down were not sent, because the server changed meanwhile. They are in this browser under "'+UNSENT+'".'); }
        E=clone(srv); ST.base=clone(srv); ST.dirty=false; oldEditsNotice(srv);
      }
    } else await migrate(meta);
  } else {
    // the server did not answer: show the cache copy, or else the old key
    if(!Object.keys(E).length){ const old=localOld(); if(old) E=clone(old); }
    ST.rev=meta.rev||0; ST.base=meta.dirty?{}:clone(E); ST.baseKnown=!meta.dirty; ST.dirty=!!meta.dirty; goOffline();
  }
  cacheWrite(); ST.ready=true;
  if(ST.dirty&&ST.online) persist();
  setInterval(storeTick,4000);
}

/* ---- live facts: the project's own status line, its age, sessions begun outside the desk ---- */
const agoLong=t=>{ if(!t) return ''; const s=Math.max(0,Date.now()/1000-t); return s<600?'now':s<3600?Math.floor(s/60)+' m':s<86400?Math.floor(s/3600)+' h':Math.floor(s/86400)+' d'; };
async function autoLoad(){        // true when something the page shows has changed
  AUTO.ts=Date.now();
  const r=await sfetch('GET','/api/auto',undefined,3000); if(!r.ok||!r.j.projects) return false;
  AUTO.pr=r.j.projects;
  const sig=canon(Object.entries(AUTO.pr).map(([k,v])=>[k,agoLong(v.age_ts),v.status,(v.ext||[]).map(e=>e.sid+e.title)]));
  const ch=sig!==AUTO.sig; AUTO.sig=sig; return ch;
}
function autoRefresh(){
  autoLoad().then(ch=>{ if(ch||ST.autoDefer){ applyAuto(); if(canRender()){ ST.autoDefer=false; render(); } else ST.autoDefer=true; } }).catch(()=>{});
}
function applyAuto(){             // idempotent: sets the age, and adds sessions that no thread, no unfiled list, and no removal holds
  D.projects.forEach(p=>{
    const a=AUTO.pr[p.id]; if(!a) return;
    if(a.age_ts) p.age=agoLong(a.age_ts);
    const hold=new Set(); p.threads.forEach(t=>t.sessions.forEach(s=>hold.add(s[2]))); p.unfiled.forEach(s=>hold.add(s[2]));
    const gone=new Set((((E.p||{})[p.id])||{}).removed||[]);
    const add=(a.ext||[]).filter(x=>!hold.has(x.sid)&&!gone.has(x.sid)).sort((x,y)=>y.mtime-x.mtime);
    if(add.length) p.unfiled=add.map(x=>[x.title,agoLong(x.mtime),x.sid]).concat(p.unfiled);
  });
}
const _applyEdits=applyEdits;
applyEdits=function(){ _applyEdits(); applyAuto(); };
const _removeSession=removeSession;      // a removed session must not come back as "new": record its id
removeSession=function(p,from,idx){
  const s=_removeSession(p,from,idx);
  if(s&&s[2]){ const e=pe(p); e.removed=e.removed||[]; if(!e.removed.includes(s[2])) e.removed.push(s[2]); persist(); }
  return s;
};
function storeReset(){            // the header's "Reset edits": clears the server's copy too, with an Undo
  const snap=clone(E); E={}; persist(); redoD(); render();
  notice('All edits reset',()=>{ E=snap; persist(); redoD(); render(); });
}

/* ---- the automatic status line, grey under the user's own line ---- */
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function shortDate(iso){ const m=/^(\d{4})-(\d\d)-(\d\d)/.exec(iso||''); if(!m) return ''; return (+m[3])+' '+MON[+m[2]-1]+(+m[1]!==new Date().getFullYear()?' '+m[1]:''); }
function autoLine(pid){
  const a=((AUTO.pr[pid]||{}).status); if(!a||!a.text) return null;
  const src=a.src==='LOG.md'&&a.kind==='entry'?'LOG.md entry':a.src, d=shortDate(a.date);
  return {text:`${src}${d?', '+d:''}: ${a.text}`, title:`Read by the desk from the project's ${a.src==='wiki'?'wiki page':a.kind==='entry'?'LOG.md (its newest dated entry, because it has no snapshot)':'LOG.md snapshot'}${a.date?' ('+a.date+')':''}. These are not your words.`};
}
function autoLines(){
  const put=(host,pid)=>{ const L=autoLine(pid); if(!L||!host) return;
    host.insertAdjacentHTML('afterend',`<div class="auto" title="${esc(L.title)}">${esc(L.text)}</div>`); };
  if(S.view==='home'&&!S.homeEdit) document.querySelectorAll('.card[data-open]').forEach(c=>{ if(!c.querySelector('.auto')) put(c.querySelector('.stl'),c.dataset.open); });
  if(S.view==='project'){
    const sh=document.querySelector('.shead .sstatus'); if(sh&&!sh.nextElementSibling?.classList.contains('auto')) put(sh,S.pid);
    const sc=document.querySelector('.sn-state .ed'); if(sc&&sc.closest('.sn-state').dataset.key===S.pid+'/_overview'&&!sc.nextElementSibling?.classList.contains('auto')) put(sc,S.pid);
  }
}
const _renderStore=render;
render=function(){ _renderStore(); autoLines(); };
window.__deskStore={ST,AUTO,get E(){ return E; },canRender:()=>canRender(),S:()=>S};      // for tests: read-only view of the store state
