/* ================= cols.js: the sessions column, rename, the drag handle, and the click that gives the terminal the keys =================
   build.py puts this file last, so its `render` and `drawHead` wrappers sit outside the others.
   1. Rename. A session's title is kept in the edit store on the server: E.p.<project id>.stitle = {<session id>: title}, so the app and the
      browser agree. applyTitles() puts the titles on every row of the session after the edits and the live facts are applied.
   2. The sessions column: the thread's sessions (the overview's "sessions without a thread") in a thin column at the far right.
   3. The drag handle between the terminal and the text pane (USERW in live.js).
   4. A click anywhere in the terminal pane gives the terminal the keys.
   (Until 2026-11-18 a fifth part held the Pin toggle. It is gone: the status "Active", set with the circle (status.js), takes its place.) */

/* ---- 1. rename ---- */
const _applyEdits2=applyEdits;
applyEdits=function(){ _applyEdits2(); applyTitles(); };
function applyTitles(){
  D.projects.forEach(p=>{
    const m=((E.p||{})[p.id]||{}).stitle; if(!m||typeof m!=='object') return;
    const f=s=>{ const v=m[s[2]]; if(typeof v==='string'&&v) s[0]=v; };
    p.threads.forEach(t=>t.sessions.forEach(f)); p.unfiled.forEach(f);
  });
}
function renameSession(sid,raw){
  const title=String(raw||'').replace(/\s+/g,' ').trim().slice(0,80); if(!title||!sid) return false;
  let found=false;
  D.projects.forEach(p=>{
    let hit=false; const f=s=>{ if(s[2]===sid){ s[0]=title; hit=true; } };
    p.threads.forEach(t=>t.sessions.forEach(f)); p.unfiled.forEach(f);
    if(hit){ found=true; const e=pe(p); e.stitle=e.stitle||{}; e.stitle[sid]=title; }
  });
  if(!found) return false;
  persist(); PANELSIG=''; SCSIG=''; drawHead(); drawPanel();
  return true;
}
// the title in the slim line above the terminal: click, type, Enter saves, Esc cancels
let TTORIG='';
document.addEventListener('focusin',e=>{ if(e.target&&e.target.id==='ttitle') TTORIG=e.target.textContent; });
document.addEventListener('keydown',e=>{
  const el=e.target; if(!el||el.id!=='ttitle') return;
  if(e.key==='Enter'&&!e.isComposing){ e.preventDefault(); el.blur(); }
  else if(e.key==='Escape'){ e.preventDefault(); el.textContent=TTORIG; el.blur(); }
});
document.addEventListener('focusout',e=>{
  const el=e.target; if(!el||el.id!=='ttitle') return;
  const v=(el.textContent||'').replace(/\s+/g,' ').trim();
  if(v&&v!==TTORIG&&T.sid){ if(!renameSession(T.sid,v)) el.textContent=TTORIG; else el.textContent=v; }
  else el.textContent=TTORIG;
  drawHead();
});

/* ---- 2. the sessions column ---- */
const SC=document.createElement('aside'); SC.id='scol'; SC.hidden=true; SC.setAttribute('aria-label','Sessions of this thread'); document.body.appendChild(SC);
SC.innerHTML='<div id="scmain"></div><div id="scfoot"></div>';          // #scmain is drawn again and again; #scfoot holds the Sessions button (live.js moves it there), pinned at the bottom
let SCSIG='', SCOPEN=false, SCDRAG=null;          // SCDRAG: the session row being dragged (menus.js); the column is not drawn again during a drag          // SCOPEN: in the icon strip (window under 1000 px), the column is opened over the text pane
const fmtDay=t=>new Date(t*1000).toLocaleDateString('en-GB',{day:'numeric',month:'short'});
const fmtFull=t=>new Date(t*1000).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
function scItems(p){
  const t=S.sel==='overview'?null:p.threads.find(x=>x.id===S.sel);
  const items=(t?t.sessions:p.unfiled).map(s=>({s,sid:s[2],l:liveOf(s[2]),z:sleepOf(s[2]),w:WAVED[s[2]]||0}));
  const waved=x=>x.w&&!x.l;
  return {t, items:items.filter(x=>!waved(x)).concat(items.filter(waved).sort((a,b)=>b.w-a.w))};      // waved ones last, newest wave first
}
function scRow(x){
  const {s,sid,l,z,w}=x, real=REALID.test(sid), cur=T.sid===sid, title=s[0]||'Untitled session';
  let cls,meta,mark,tip;
  if(l){ cls='on'; mark=sessMark(s); meta=`${SLABEL[effState(l)]}${l.since?' · '+agoS(l.since):''}`; tip='Open this session'; }
  else if(w){ cls='waved'; mark='<span class="sc-wv" aria-hidden="true">\u{1F44B}</span>'; meta='waved '+fmtDay(w); tip='Waved goodbye on '+fmtFull(w)+'. Click to resume it'; }
  else if(z){ cls='asleep'; mark=sessMark(s); meta='Asleep · resume'; tip='Asleep: the desk ended it when it was idle. Click to resume it'; }
  else { cls='off'; mark=sessMark(s); meta=`Resume${s[1]?' · '+s[1]:''}`; tip='Not running. Click to resume it'; }
  if(isAgy(sid)) meta+=' · agy';          // the quiet mark of an Antigravity session; a Claude session has none
  return `<div class="sc-row ${cls} ${cur?'cur':''}" data-sid="${esc(sid)}" draggable="true">
    <button class="sc-main" data-sopen="${esc(sid)}" title="${esc(title)}. ${esc(tip)}" aria-label="${esc(title)}. ${esc(meta)}">
      <span class="sc-mk">${mark}</span><span class="sc-body"><span class="sc-tt">${esc(title)}</span><span class="sc-mt">${esc(meta)}</span></span></button>
    <span class="sc-tools"><button class="sc-ic" data-srn="${esc(sid)}" title="Rename this session" aria-label="Rename this session"><svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 13l.6-3L11 2.6a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L6 12.4 3 13z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg></button>${(w&&!l)||!real?'':`<button class="sc-ic" data-swv="${esc(sid)}" title="Done for now" aria-label="Done for now">\u{1F44B}</button>`}</span></div>`;
}
function drawScol(){
  const work=in3(); SC.hidden=!work; SC.classList.toggle('compact',document.documentElement.clientWidth<COMPACT_W); SC.classList.toggle('open',SCOPEN); if(!work) return;
  const a=document.activeElement; if(a&&a.classList&&a.classList.contains('sc-rn')) return;      // a title is being typed
  if(SCDRAG) return;
  const p=proj(S.pid); if(!p) return;
  const {t,items}=scItems(p);
  // the open threads of this project: every thread that is not done or archived (a parked thread counts as open).
  // In the order of status: Active, Long running, Running, Planned, Parked (status.js).
  const ths=statusOrder(p).filter(isOpenSt);
  const compact=document.documentElement.clientWidth<COMPACT_W;
  const html=`${compact?`<button class="sc-tog" id="sctog" aria-expanded="${SCOPEN}" title="${SCOPEN?'Fold the sessions column':'Open the sessions column'}" aria-label="${SCOPEN?'Fold the sessions column':'Open the sessions column'}">${SCOPEN?'›':'‹'}</button>`:''}
    <button class="sc-nav ${S.sel==='overview'?'cur':''}" data-sel="overview" title="Open the overview of this project">${ICON.doc.replace('width="18" height="18"','width="14" height="14"')}<span>Overview</span></button>
    <div class="sc-sec sc-ths" aria-label="Open threads"><div class="sc-head"><span class="sc-t">Threads</span><span class="sc-n">${ths.length}</span></div>
      ${ths.length?ths.map(x=>`<button class="sc-pin ${S.sel===x.id?'cur':''}" data-sel="${esc(x.id)}" title="${esc(x.name||'Untitled thread')}">${cmark(p,x,14)}<span class="t">${esc(x.name||'Untitled thread')}</span></button>`).join(''):'<p class="sc-empty">No open threads.</p>'}</div>
    <div class="sc-head sc-hs"><span class="sc-t">Sessions</span><span class="sc-n">${items.length}</span></div>
    <div class="sc-sub" title="${esc(t?t.name||'Untitled thread':'No thread')}">${esc(t?t.name||'Untitled thread':'Without a thread')}</div>
    <button class="sc-new" id="scnew" title="Start a new Claude session${t?' in this thread':' with no thread'}">${ICON.plusSm}<span>New session</span></button>
    <div class="sc-list">${items.length?items.map(scRow).join(''):'<p class="sc-empty">No sessions yet. Press New session to start one.</p>'}</div>`;
  if(html!==SCSIG){ SCSIG=html; document.getElementById('scmain').innerHTML=html; }
}
function scRename(sid){
  const row=SC.querySelector(`.sc-row[data-sid="${sid}"]`); if(!row) return;
  const cur=(row.querySelector('.sc-tt')||{}).textContent||'';
  const inp=document.createElement('input'); inp.className='sc-rn'; inp.value=cur; inp.maxLength=80; inp.spellcheck=false; inp.setAttribute('aria-label','Session title');
  row.classList.add('renaming'); row.draggable=false; row.appendChild(inp); inp.focus(); inp.select();
  let done=false;
  const fin=ok=>{ if(done) return; done=true; const v=inp.value; inp.remove(); row.classList.remove('renaming'); if(ok&&v.trim()&&v.trim()!==cur) renameSession(sid,v); SCSIG=''; drawScol(); };
  inp.addEventListener('keydown',e=>{ e.stopPropagation(); if(e.key==='Enter'&&!e.isComposing){ e.preventDefault(); fin(true); } else if(e.key==='Escape'){ e.preventDefault(); fin(false); } });
  inp.addEventListener('blur',()=>fin(true));
}
document.addEventListener('click',e=>{
  const b=e.target.closest&&e.target.closest('#scol button'); if(!b) return;
  const p=proj(S.pid); if(!p) return;
  if(b.id==='sctog'){ SCOPEN=!SCOPEN; SCSIG=''; drawScol(); return; }
  if(b.id==='scnew') return scNewSession();
  if(b.dataset.sopen) return openSession(p,{sid:b.dataset.sopen});
  if(b.dataset.srn) return scRename(b.dataset.srn);
  if(b.dataset.swv) return waveSession(b.dataset.swv);
});
/* ---- 2b. the left area with no session open: a quiet empty state (the notes stay in the middle pane, as with a session open) ---- */
function scNewSession(){          // the New session button of the sessions column, and of the empty left area
  const p=proj(S.pid); if(!p) return;
  const t=S.sel==='overview'?null:p.threads.find(x=>x.id===S.sel);
  return openSession(p,t?{where:t.id,title:t.name}:{where:'loose'});
}
const NP=document.createElement('aside'); NP.id='npad'; NP.setAttribute('aria-label','No session open');
NP.innerHTML='<div class="ne"><p class="ne-1">No session open.</p><p class="ne-2">A session is Claude Code running in this project\'s folder.</p><button class="btn pri" id="nenew">New session</button></div>';
document.body.appendChild(NP);
document.addEventListener('click',e=>{ if(e.target.closest&&e.target.closest('#nenew')){ e.stopPropagation(); scNewSession(); } },true);
const _renderCols=render;
render=function(){ _renderCols(); drawScol(); };
const _drawHead2=drawHead;
drawHead=function(){ _drawHead2(); drawScol(); };
document.addEventListener('click',e=>{ if(SCOPEN&&!e.target.closest('#scol')){ SCOPEN=false; SCSIG=''; drawScol(); } },true);
window.addEventListener('resize',()=>{ SCSIG=''; drawScol(); });

/* ---- 3. the drag handle between the terminal and the text pane ----
   It sets USERW (the terminal's width in px, kept in localStorage 'desk-split'). layoutTerm() then sizes the terminal to as many columns as fit,
   and sends that size to tmux (the WebSocket 'resize' message in the browser; the native view's own frame in the app). Double-click: back to 82 columns. */
const SPL=document.createElement('div'); SPL.id='splitter'; SPL.setAttribute('role','separator'); SPL.setAttribute('aria-orientation','vertical'); SPL.tabIndex=0;
SPL.title='Drag to resize the terminal. Double-click for 82 columns.'; SPL.setAttribute('aria-label','Resize the terminal'); document.body.appendChild(SPL);
function setUserW(w,save){
  const g=workGeom(); USERW=w>0?Math.round(Math.max(WG.TMIN,Math.min(w,g.room))):0;
  if(save){ try{ if(USERW) localStorage.setItem('desk-split',String(USERW)); else localStorage.removeItem('desk-split'); }catch(e){} }
  layoutTerm();
}
(function(){
  let drag=null, raf=0;
  SPL.addEventListener('pointerdown',e=>{ if(e.button!==0||!in3()) return; drag={x:e.clientX,w:workGeom().tw}; try{ SPL.setPointerCapture(e.pointerId); }catch(er){} document.body.classList.add('splitting'); e.preventDefault(); });
  SPL.addEventListener('pointermove',e=>{ if(!drag) return; const w=drag.w+e.clientX-drag.x; if(raf) return; raf=requestAnimationFrame(()=>{ raf=0; setUserW(w,false); }); });
  const end=e=>{ if(!drag) return; const w=drag.w+e.clientX-drag.x; drag=null; document.body.classList.remove('splitting'); try{ SPL.releasePointerCapture(e.pointerId); }catch(er){} setUserW(w,true); };
  SPL.addEventListener('pointerup',end); SPL.addEventListener('pointercancel',end);
  SPL.addEventListener('dblclick',()=>{ T.extra=0; setUserW(0,true); });
  SPL.addEventListener('keydown',e=>{ if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight') return; e.preventDefault(); setUserW(workGeom().tw+(e.key==='ArrowRight'?16:-16),true); });
})();

/* ---- 4. a click in the terminal pane gives the terminal the keys ---- */
$tp.addEventListener('mousedown',e=>{
  if(e.target.closest('button,#ttitle,#tmsg')) return;
  const a=document.activeElement; if(a&&a!==document.body&&!$tp.contains(a)&&a.blur) a.blur();          // a note, a title: let go
  const inSh=!!e.target.closest('#swrap,#ssplit');            // a click in the shell below gives the keys to the shell (term2.js)
  setTimeout(()=>{ if(inSh){ if(SH.term&&shellWanted()) SH.term.focus(); } else if(T.term&&T.name&&$tm.hidden) T.term.focus(); },0);
});
