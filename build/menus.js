/* ================= menus.js: the session menu, the Move picker, and the drag of a session onto a thread =================
   Right-click (Control-click on a Mac) on a session row opens a small menu at the pointer. It works on every place a session row shows:
   the sessions column, the Sessions panel, the Active sessions of home, and Recent. The menu is the same component as the status menu (status.js: pmOpen),
   so the keys, Esc, and a click outside work the same way.
     Open                  open the session (resume it when it is off). Hidden for the session that the terminal shows.
     Rename                the title, in place, in the sessions column (the column opens first when needed)
     Move to thread...     the Move picker: the project's threads with their status circles, and "No thread"
     Wave (done for now)   as the wave button. Hidden for a session with no real id, and for one that is waved and off.
     Close (end session)   as the bar's Close (endSession in live.js). Hidden when the session is not on.
   A move is the existing move record (moveSession, in the mockup code): the session leaves one list and goes first in the other, and the edit store keeps it.
   A session row of the sessions column can also be dragged onto a thread in the column's Threads list (or onto Overview, which means "no thread").
   build.py puts this file after tasks.js. */
function sessCtx(el){
  const sc=el.closest('.sc-row[data-sid]'), lv=el.closest('[data-live]'), rc=el.closest('[data-recent]');
  if(sc) return {sid:sc.dataset.sid,p:proj(S.pid)};
  if(lv){ const x=LIVE.find(l=>l.name===lv.dataset.live); return x?{sid:x.sid,p:proj(x.pid)}:null; }
  if(rc){ const r=recentRows().find(x=>x.r.sid===rc.dataset.recent); return r?{sid:r.r.sid,p:r.p}:null; }
  return null;
}
const pmIc=h=>`<span class="pm-ic" aria-hidden="true">${h}</span>`;
const PMI={
  open:pmIc(ICON.play), move:pmIc(X.move), close:pmIc(X.x), wave:pmIc('<span class="pm-em">\u{1F44B}</span>'),
  rename:pmIc('<svg width="14" height="14" viewBox="0 0 16 16"><path d="M3 13l.6-3L11 2.6a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L6 12.4 3 13z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>')
};
function ctxOpen(sid,p){
  const x=LIVE.find(l=>l.sid===sid&&!l.asleep); if(x) return goLive(x.name);
  const w=whereIs(p,sid); openProject(p.id,w==='loose'?null:w); openSession(p,{sid});
}
function ctxRename(sid,p){
  const w=whereIs(p,sid), sel=w==='loose'?'overview':w;
  if(S.view!=='project'||S.pid!==p.id||S.sel!==sel) openProject(p.id,w==='loose'?null:w);
  if(document.documentElement.clientWidth<COMPACT_W) SCOPEN=true;           // the strip shows no titles: open the column
  SCSIG=''; drawScol(); scRename(sid);
}
function moveSessTo(pid,sid,to){
  const p=proj(pid); if(!p) return; const [s,t]=sessRowOf(p,sid); if(!s) return;
  const from=t?t.id:'loose'; if(from===to) return;
  const idx=sessList(p,from).indexOf(s), tt=to==='loose'?null:p.threads.find(x=>x.id===to); if(to!=='loose'&&!tt) return;
  undoable(`Moved to ${tt?"'"+(tt.name||'Untitled thread')+"'":'no thread'}`,()=>moveSession(p,from,idx,to));
}
function moveMenu(rect,p,sid){          // the Move picker
  const [s,t]=sessRowOf(p,sid), from=t?t.id:'loose';
  const ts=statusOrder(p).filter(x=>groupOf(x)==='open'||groupOf(x)==='parked');
  const items=[{head:'Move to'}].concat(ts.map(x=>({k:x.id,label:x.name||'Untitled thread',checked:x.id===from,icon:mark({status:x.status,live:'idle'},16)})),
    ['sep',{k:'loose',label:'No thread',checked:from==='loose',icon:ICON.doc.replace('width="18" height="18"','width="16" height="16"')}]);
  pmOpen(rect,'mv|'+sid,'Move this session to a thread',items,(k,checked)=>{ if(!checked) moveSessTo(p.id,sid,k); });
}
function sessMenu(rect,ctx){
  const {sid,p}=ctx, l=liveOf(sid), real=REALID.test(sid), w=WAVED[sid], row=p?sessRowOf(p,sid)[0]:null, shown=T.name&&T.sid===sid;
  const items=[];
  if(!shown) items.push({k:'open',label:'Open',icon:PMI.open});
  if(row&&p) items.push({k:'rename',label:'Rename',icon:PMI.rename},{k:'move',label:'Move to thread…',icon:PMI.move});
  if(real&&!(w&&!l)) items.push({k:'wave',label:'Wave (done for now)',icon:PMI.wave,title:'End the session for now. The transcript stays.'});
  if(l) items.push('sep',{k:'close',label:'Close (end session)',icon:PMI.close,cls:'stm-danger',title:'End Claude. The transcript stays, so you can resume it.'});
  if(!items.length) return;
  pmOpen(rect,'sx|'+sid,'Session',items,k=>{
    if(k==='open') return p?ctxOpen(sid,p):(l&&goLive(l.name));
    if(k==='rename') return ctxRename(sid,p);
    if(k==='move') return moveMenu(rect,p,sid);
    if(k==='wave') return waveSession(sid);
    if(k==='close') return endSession(sid,(l&&l.pid)||(p&&p.id));
  });
}
document.addEventListener('contextmenu',e=>{
  const row=e.target.closest&&e.target.closest('.sc-row[data-sid],[data-live],[data-recent]'); if(!row) return;
  e.preventDefault(); e.stopPropagation();
  const ctx=sessCtx(row); if(!ctx) return;
  if(PM&&PM.key==='sx|'+ctx.sid){ pmClose(); return; }
  const pt={left:e.clientX,right:e.clientX,top:e.clientY,bottom:e.clientY};
  sessMenu(pt,ctx);
},true);
/* drag a session row of the column onto a thread of the Threads list, or onto Overview (no thread) */
const scDropTo=e=>{ const r=e.target.closest&&e.target.closest('#scol .sc-pin[data-sel],#scol .sc-nav[data-sel]'); if(!r||!SCDRAG) return null; return {r,to:r.dataset.sel==='overview'?'loose':r.dataset.sel}; };
const scDragNow=sid=>{ const p=proj(S.pid), [s,t]=p?sessRowOf(p,sid):[null,null]; return t?t.id:'loose'; };
document.addEventListener('dragstart',e=>{
  const r=e.target.closest&&e.target.closest('.sc-row[data-sid]'); if(!r||r.classList.contains('renaming')) return;
  SCDRAG={sid:r.dataset.sid}; e.dataTransfer.effectAllowed='move'; e.dataTransfer.setData('text/plain','desk-session'); setTimeout(()=>r.classList.add('dragging'),0);
});
document.addEventListener('dragover',e=>{
  const d=scDropTo(e); if(!d||d.to===scDragNow(SCDRAG.sid)) return;
  e.preventDefault(); document.querySelectorAll('#scol .drop-into').forEach(n=>n.classList.remove('drop-into')); d.r.classList.add('drop-into');
});
document.addEventListener('drop',e=>{
  const d=scDropTo(e); if(!d) return; const sid=SCDRAG.sid; SCDRAG=null; document.querySelectorAll('#scol .drop-into').forEach(n=>n.classList.remove('drop-into'));
  e.preventDefault(); moveSessTo(S.pid,sid,d.to);
});
document.addEventListener('dragend',()=>{ SCDRAG=null; document.querySelectorAll('#scol .drop-into,#scol .dragging').forEach(n=>n.classList.remove('drop-into','dragging')); SCSIG=''; drawScol(); });
