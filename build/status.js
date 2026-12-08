/* ================= status.js: the status of a thread, as one circle =================
   One field, six values. It is the thread field `status` in the edit store (E.p.<project id>.threads.<thread id>.status), so the app and the browser agree.

     value     circle                                   name          meaning
     parked    dotted ring, grey                        Parked        set aside
     open      plain empty ring                         Planned       planned, or back burner
     active    yellow ring with a yellow centre         Active        what I am working on right now (this replaced Pin)
     running   half-filled blue circle                  Running       in progress
     long      the running circle with a centre dot     Long running  a long background job, for example a scrape (this replaced the right-click dot)
     done      solid blue circle with a check           Finished

   `archived` exists too. It is not in the menu, except "Archive", a secondary item. A stored `dropped` is read as `archived` (applyEdits in the mockup; the stored value stays).
   `groupOf` (the mockup) puts active, running, and long in the Open group, so the project card still counts them as open.

   A click on the circle opens a menu of the six (and Archive) at the circle. Cmd+click advances without the menu: Planned -> Running -> Finished -> Planned;
   from any other status it goes to Running. The circle always shows the status. Whose turn it is does not show on it (removed 2026-11-23).
   build.py puts this file after cols.js, so its wrappers sit outside the others. */

const STLAB={parked:'Parked',open:'Planned',active:'Active',running:'Running',long:'Long running',done:'Finished',archived:'Archived'};
const STMENU=['parked','open','active','running','long','done'];                // the order of the menu
const STMEAN={parked:'set aside',open:'planned, or back burner',active:'what I am working on now',running:'in progress',long:'a long background job',done:'finished',archived:'archived'};
const SRANK={active:0,long:1,running:2,open:3,parked:4,done:5,archived:6};      // the order of every list
const STCYC={open:'running',running:'done',done:'open'};                           // Cmd+click; any other status goes to running
const srank=t=>SRANK[t.status]!==undefined?SRANK[t.status]:3;
const isOpenSt=t=>t.status!=='done'&&t.status!=='archived';

const SVGW=s=>`width="${s}" height="${s}" viewBox="0 0 18 18" aria-hidden="true"`;
const ACTIVEMARK=s=>`<svg ${SVGW(s)}><circle cx="9" cy="9" r="7.1" fill="none" stroke="#F2B400" stroke-width="1.7"/><circle cx="9" cy="9" r="3.9" fill="#FFD400"/></svg>`;
const HALFMARK=s=>`<svg ${SVGW(s)}><circle cx="9" cy="9" r="7" fill="none" stroke="#1A7CF9" stroke-width="1.6"/><path d="M9 2a7 7 0 0 0 0 14z" fill="#1A7CF9"/></svg>`;
const LONGMARK=s=>HALFMARK(s).replace(/<\/svg>$/,'<circle cx="9" cy="9" r="2.6" fill="#1C1C1E" stroke="#fff" stroke-width="1.3"/></svg>');
const STICON={active:ACTIVEMARK,running:HALFMARK,long:LONGMARK};
const mark2=mark;
mark=function(t,size){
  if(t&&STICON[t.status]) return STICON[t.status](size||18);      // active, running, long draw here
  return mark2(t,size);
};

// the order of a project's threads: Active, Long running, Running, Planned, Parked, then Finished and Archived. Inside a status: the order kept by hand
// (after a drag), else the most recently active first.
function statusOrder(p){
  const base=p.sort==='manual'?p.threads.slice():p.threads.slice().sort((x,y)=>ageMins(x.age)-ageMins(y.age));
  return base.map((t,i)=>[t,i]).sort((a,b)=>srank(a[0])-srank(b[0])||a[1]-b[1]).map(x=>x[0]);
}
// the threads of every project that I am working on now: Active, then Long running, then Running (hidden projects left out)
function workingThreads(){
  const out=[]; D.projects.forEach(p=>{ if(p.hidden) return; statusOrder(p).forEach(t=>{ if(t.status==='active'||t.status==='long'||t.status==='running') out.push([p,t]); }); });
  return out.map((x,i)=>[x,i]).sort((a,b)=>srank(a[0][1])-srank(b[0][1])||a[1]-b[1]).map(x=>x[0]);
}

function stTip(t){
  return `${STLAB[t.status]||'Planned'}. Click to choose: Parked, Planned, Active, Running, Long running, Finished.`;
}
// A clickable circle for the thread t of project p. Use it where threads are listed. (A chip inside text keeps the plain mark().)
function cmark(p,t,size){
  return `<span class="stc" data-stc="${esc(p.id)}|${esc(t.id)}" role="button" aria-haspopup="menu" aria-label="Status of this thread: ${esc(STLAB[t.status]||'Planned')}. Click to change." title="${esc(stTip(t))}">${mark(t,size||18)}</span>`;
}
function setStatus(p,t,to){
  const was=t.status||'open'; if(was===to) return;
  const nm=t.name||'Untitled thread';
  setThread(p,t,'status',to); render();
  // a Finished or Archived thread leaves the visible list: say so, with a way back
  if(to==='done'||to==='archived')
    notice(`'${nm}' is now ${STLAB[to].toLowerCase()}`,()=>{ setThread(p,t,'status',was); render(); });
}
function advanceStatus(p,t){ setStatus(p,t,STCYC[t.status||'open']||'running'); }

/* ---- the menu: one component for the status menu, the session menu, and the Move picker (menus.js uses it too) ----
   pmOpen(rect, key, label, items, onPick). An item is {k, icon, label, checked, cls, title}, 'sep' (a divider), or {head} (a title that cannot be picked).
   Keys: Up and Down move (they wrap), Home and End jump, Enter picks, Esc closes (and the page does not go home), Tab closes.
   A click outside closes it. A click on the circle or row that opened it only closes it. */
let PM=null;                           // {key, onPick}: the menu that is open, and what opened it
const CHECK='<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7.4l2.6 2.6L11 4.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function pmClose(){ const m=document.getElementById('pmenu'); if(m) m.remove(); PM=null; }
function pmOpen(rect,key,label,items,onPick){
  pmClose();
  const m=document.createElement('div'); m.id='pmenu'; m.setAttribute('role','menu'); m.setAttribute('aria-label',label);
  m.innerHTML=items.map(it=>it==='sep'?'<div class="stm-sep" role="separator"></div>'
    :it.head?`<div class="stm-head">${esc(it.head)}</div>`
    :`<button role="menuitemradio" aria-checked="${!!it.checked}" data-pk="${esc(it.k)}" tabindex="-1" class="${it.cls||''}" title="${esc(it.title||'')}">${it.icon||''}<span class="stm-n">${esc(it.label)}</span><span class="stm-ck">${it.checked?CHECK:''}</span></button>`).join('');
  document.body.appendChild(m);
  const w=m.offsetWidth, h=m.offsetHeight;
  m.style.left=Math.max(6,Math.min(rect.left-6,window.innerWidth-w-8))+'px';
  m.style.top=(rect.bottom+h+10>window.innerHeight?Math.max(6,rect.top-h-4):rect.bottom+4)+'px';
  PM={key,onPick};
  const first=m.querySelector('[aria-checked="true"]')||m.querySelector('button'); if(first) first.focus({preventScroll:true});
}
// the status menu of a circle
function stOpen(c){
  const key=c.dataset.stc, [pid,tid]=key.split('|'), p=proj(pid), t=p&&p.threads.find(x=>x.id===tid); if(!t) return;
  const cur=t.status||'open', item=(k,label,cls)=>({k,label,cls,checked:k===cur,title:STMEAN[k]||'',icon:mark({status:k,live:'idle'},16)});
  pmOpen(c.getBoundingClientRect(),key,'Status of this thread',STMENU.map(k=>item(k,STLAB[k])).concat(['sep',item('archived','Archive','stm-sec')]),k=>{
    const q=proj(pid), u=q&&q.threads.find(x=>x.id===tid); if(u) setStatus(q,u,k); });
}
const inStrip=el=>!!el.closest('#scol.compact:not(.open)');         // icon strip: the circle is the whole row, so a click switches the thread
document.addEventListener('click',e=>{
  const tg=e.target; if(!tg||!tg.closest) return;
  if(e.ctrlKey&&tg.closest('.sc-row[data-sid],[data-live],[data-recent]')){ e.stopPropagation(); e.preventDefault(); return; }          // Control-click on a session row is a right-click (menus.js): it opens nothing
  const it=tg.closest('#pmenu [data-pk]');
  if(it&&PM){ e.stopPropagation(); e.preventDefault(); const f=PM.onPick, k=it.dataset.pk, checked=it.getAttribute('aria-checked')==='true'; pmClose(); if(f) f(k,checked); return; }
  const c=tg.closest('[data-stc]');
  if(PM&&!tg.closest('#pmenu')){                               // a click outside closes it; a click on what opened it only closes it
    const same=c&&c.dataset.stc===PM.key; pmClose();
    if(same){ e.stopPropagation(); e.preventDefault(); return; }
  }
  if(!c||inStrip(c)) return;
  e.stopPropagation(); e.preventDefault();
  if(e.metaKey){ const [pid,tid]=c.dataset.stc.split('|'), p=proj(pid), t=p&&p.threads.find(x=>x.id===tid); if(t) advanceStatus(p,t); }
  else stOpen(c);
},true);
document.addEventListener('keydown',e=>{
  const m=PM&&document.getElementById('pmenu'); if(!m) return;
  const items=[...m.querySelectorAll('button[data-pk]')], i=items.indexOf(document.activeElement);
  const go=n=>{ e.preventDefault(); e.stopImmediatePropagation(); if(items.length) items[(n+items.length)%items.length].focus({preventScroll:true}); };
  if(e.key==='Escape'){ e.preventDefault(); e.stopImmediatePropagation(); pmClose(); }
  else if(e.key==='ArrowDown') go(i<0?0:i+1);
  else if(e.key==='ArrowUp') go(i<0?items.length-1:i-1);
  else if(e.key==='Home') go(0);
  else if(e.key==='End') go(items.length-1);
  else if(e.key==='Tab'){ pmClose(); }
},true);
window.addEventListener('resize',pmClose);
document.addEventListener('scroll',e=>{ if(PM&&!(e.target&&e.target.closest&&e.target.closest('#pmenu'))) pmClose(); },true);
