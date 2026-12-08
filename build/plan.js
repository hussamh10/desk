/* ================= plan.js: the thread list of the Overview page =================
   One compact list, sorted by status: Active, Long running, Running, Planned, Parked (status.js: statusOrder). A thin divider sits between
   the statuses. Finished and Archived threads are hidden behind one quiet line at the bottom, "Finished 12 · Archived 3", which opens in place.
   A row is the status circle (a control), the title, a quiet task count ("2/5") when the thread has tasks, and at the right the number of sessions.
   (Sessions, not age: a thread's age comes from the 2026-11-15 snapshot and the desk does not update it, so it is wrong for most threads.)
   Drag a row to reorder it among the rows of the same status. The status is changed with the circle or its menu.
   build.py replaces the old groups (Open, Parked, Finished, Archived, with headings, pins, and ages) with a call to threadListHTML(p). */

const TLOPEN={};                      // project id -> the Finished and Archived rows are shown (not kept over a reload)
function tlRow(p,t){
  const k=(TASKC[p.id+'/'+t.id]||[0,0]), ns=t.sessions.length;
  const tip=[t.name||'Untitled thread',t.purpose||'',`${STLAB[t.status]||'Planned'}${ns?', '+ns+' session'+(ns>1?'s':''):''}`].filter(Boolean).join('\n');
  return `<button class="srow tl-row ${esc(t.status)}" data-sel="${esc(t.id)}" draggable="true" title="${esc(tip)}">${cmark(p,t,18)}<span class="nm">${esc(t.name||'Untitled thread')}</span>`
    +(k[1]?`<span class="tl-tk" title="${k[0]} of ${k[1]} tasks done">${k[0]}/${k[1]}</span>`:'')
    +(ns?`<span class="tl-m">${ns} session${ns>1?'s':''}</span>`:'')+'</button>';
}
function tlRows(p,list){
  let h='', last=null;
  list.forEach(t=>{ const r=srank(t); if(last!==null&&r!==last) h+='<div class="tl-div"></div>'; last=r; h+=tlRow(p,t); });
  return h;
}
function threadListHTML(p){
  const ord=statusOrder(p), live=ord.filter(isOpenSt), fin=ord.filter(finished), arc=ord.filter(t=>t.status==='archived'), open=!!TLOPEN[p.id];
  let h=`<div class="tl-head"><span class="tl-t">Threads</span><button class="sortbtn" id="sortbtn" aria-label="Change thread order inside a status" title="${p.sort==='manual'?'Order kept by hand. Click for most recent first.':'Most recent first. Drag a thread to keep an order by hand.'}">${p.sort==='manual'?'By hand':'Recent first'}</button><span class="tl-sp"></span><button class="tl-new" id="newthread">${ICON.plusSm}New thread</button></div>`;
  h+=`<div class="tl" id="tl">${live.length?tlRows(p,live):'<p class="tl-empty">No open threads.</p>'}</div>`;
  if(fin.length||arc.length){
    const lab=[fin.length?'Finished '+fin.length:'',arc.length?'Archived '+arc.length:''].filter(Boolean).join(' · ');
    h+=`<button class="tl-closed ${open?'open':''}" id="tlclosed" aria-expanded="${open}" title="${open?'Hide':'Show'} the finished and archived threads">${lab}</button>`;
    if(open) h+=`<div class="tl tl-fin">${tlRows(p,fin.concat(arc))}</div>`;
  }
  return h;
}
document.addEventListener('click',e=>{
  const b=e.target.closest&&e.target.closest('#tlclosed'); if(!b||S.view!=='project') return;
  e.stopPropagation(); TLOPEN[S.pid]=!TLOPEN[S.pid]; render(); const n=document.getElementById('tlclosed'); if(n) n.focus();
},true);
// A thread moves only among the threads of its own status: a drop on a row of another status is refused.
// (The mockup's own drag code sets the drop target. This listener runs first and keeps it from accepting.)
function dragStatus(e){
  if(!dragTid) return null; const r=e.target.closest&&e.target.closest('.srow[data-sel]'), p=proj(S.pid), d=p&&p.threads.find(x=>x.id===dragTid), t=r&&p&&p.threads.find(x=>x.id===r.dataset.sel);
  return d&&t&&r.dataset.sel!==dragTid&&srank(d)!==srank(t)?'refuse':null;
}
document.addEventListener('dragover',e=>{ if(dragStatus(e)==='refuse') e.stopImmediatePropagation(); },true);
document.addEventListener('drop',e=>{ if(dragStatus(e)==='refuse'){ e.stopImmediatePropagation(); dragTid=null; clearDrop(); } },true);
