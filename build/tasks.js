/* ================= tasks.js: a checklist for each thread =================
   A task is a small step that is not worth a thread. The list sits in the middle pane of a thread, under the purpose and above "Where it stands".
   Each task: a checkbox, one line of text (click to edit, Enter saves, Esc cancels), a grip to drag it, and on hover a "start session" button and a delete button.
   An input at the bottom adds a task on Enter. Checked tasks show below the unchecked ones, grey.
   The tasks are kept on the desk server, one file for each thread (STATE/tasks/<project id>/<thread id>.json), not in the edit store, because the server
   itself reads them: the brief (brief.py) lists the open ones, and `agentdesk task add` and `agentdesk task done` change them. GET and PUT /api/tasks?project=&thread=
   with a revision. A stale PUT gets 409 and the current list; the page applies the same change to that list and sends it again.
   GET /api/tasks with no query gives {"<project id>/<thread id>": [done, total]} for every thread that has tasks: that is the quiet "2/5" in the Overview list and on home.
   2026-11-22: a task has three states, `state`: 'open', 'active', 'done' (the old `done` flag is written too and wins if the two disagree). The box cycles open, active, done,
   open on a click (Shift+click goes back). A task can have subtasks, one level only: `sub` is the id of the parent. Tab in the text of a task makes it a subtask of the task above,
   Shift+Tab lifts it back; "+ subtask" on hover adds one under a task. A parent shows the quiet count "done subtasks/subtasks". */
const TASKC={}, TK={}, TKDRAFT={};          // TASKC: "project/thread" -> [done, total]. TK: the open lists. TKDRAFT: the text in the add input
let TKDRAG=null, TKSIG='', TKORIG=null, TKADDSUB='';          // TKADDSUB: the id of the task whose "+ subtask" input is open
const tkKey=()=>S.pid+'/'+S.sel;
const tkEntry=k=>TK[k]||(TK[k]={tasks:[],rev:'',loaded:false,q:Promise.resolve(),saving:0,err:'',loading:false,sig:''});
const tkUrl=k=>{ const i=k.indexOf('/'); return `/api/tasks?project=${encodeURIComponent(k.slice(0,i))}&thread=${encodeURIComponent(k.slice(i+1))}`; };
const TK_LEN=300;
const tkId=()=>'k'+Math.random().toString(36).slice(2,10);
const TKSTATES=['open','active','done'];
const tkNorm=t=>{ const st=t.done===true?'done':(t.state==='active'?'active':'open'); const o=Object.assign({},t,{state:st,done:st==='done'}); if(!o.sub) delete o.sub; return o; };      // a task saved before states: done true is done, else open
const tkNext=(st,back)=>TKSTATES[(TKSTATES.indexOf(st)+(back?2:1))%3];
const TKSTLAB={open:'Open',active:'Active',done:'Done'};
function tkCount(k,tasks){          // true when the count of this thread changed
  const d=tasks.filter(t=>t.state==='done').length, n=tasks.length, was=TASKC[k];
  if(n) TASKC[k]=[d,n]; else delete TASKC[k];
  return n?!(was&&was[0]===d&&was[1]===n):!!was;
}
// The counts show in the Overview list and on home. Draw them again there; a thread page draws its own list.
function tkCountsChanged(){ if(S.view==='home'||(S.view==='project'&&S.sel==='overview')){ DIRTY=true; softRender(); } else if(typeof drawScol==='function') drawScol(); }
function tkAdopt(k,e,j){ e.tasks=(j.tasks||[]).map(tkNorm); e.rev=j.rev; e.loaded=true; e.err=''; if(tkCount(k,e.tasks)) tkCountsChanged(); }

const TKTICK='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8.4l2.5 2.5L12 5.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TKPLUS='<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 3v8M3 7h8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const tkLI=(t,subs,isSub)=>{
  const st=t.state, done=st==='done', cnt=subs&&subs.length?`<span class="tk-cnt" title="Subtasks done">${subs.filter(x=>x.state==='done').length}/${subs.length}</span>`:'';
  return `<li class="tk ${st} ${isSub?'sub':''}" data-id="${esc(t.id)}" data-done="${done?1:0}" data-state="${st}" data-sub="${isSub?esc(t.sub):''}"><span class="tk-grip" title="Drag to reorder" aria-hidden="true">${X.grip}</span>`
  +`<button type="button" class="tk-box" data-tkbox="${esc(t.id)}" role="checkbox" aria-checked="${done?'true':st==='active'?'mixed':'false'}" aria-label="${isSub?'Subtask':'Task'}: ${TKSTLAB[st]}. Click for ${TKSTLAB[tkNext(st)]}, Shift+click for ${TKSTLAB[tkNext(st,true)]}." title="${TKSTLAB[st]} · click for ${TKSTLAB[tkNext(st)].toLowerCase()}, Shift+click to go back">${TKTICK}</button>`
  +`<div class="tk-text" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="${isSub?'Subtask':'Task'}">${esc(t.text)}</div>${cnt}`
  +`<span class="tk-tools">${isSub?'':`<button class="tk-ic tk-ic-sub" data-tksub="${esc(t.id)}" title="Add a subtask" aria-label="Add a subtask">${TKPLUS}<span>subtask</span></button>`}<button class="tk-ic" data-tkgo="${esc(t.id)}" title="Start a session for this task" aria-label="Start a session for this task">${ICON.play}</button>`
  +`<button class="tk-ic" data-tkdel="${esc(t.id)}" title="Delete this task" aria-label="Delete this task">${X.x}</button></span></li>`;
};
const tkSubIn=id=>`<li class="tk-addsub" data-for="${esc(id)}"><input class="tk-subin" data-for="${esc(id)}" maxlength="${TK_LEN}" placeholder="Add a subtask" aria-label="Add a subtask" spellcheck="false" autocomplete="off" value="${esc(TKDRAFT['sub:'+id]||'')}"></li>`;
// the order on screen: open and active tasks first, then done ones; each task is followed by its subtasks (open and active first, then done)
function tkHTML(tasks){
  const kids=id=>tasks.filter(t=>t.sub===id), tops=tasks.filter(t=>!t.sub);
  const one=t=>{ const ks=kids(t.id); return tkLI(t,ks)+ks.filter(x=>x.state!=='done').concat(ks.filter(x=>x.state==='done')).map(x=>tkLI(x,null,true)).join('')+(TKADDSUB===t.id?tkSubIn(t.id):''); };
  return tops.filter(t=>t.state!=='done').map(one).join('')+tops.filter(t=>t.state==='done').map(one).join('');
}
function tdraw(force){
  const root=document.getElementById('tasks'); if(!root||!in3()) return;
  const k=tkKey(); if(root.dataset.key!==k) return;
  const e=tkEntry(k), done=e.tasks.filter(t=>t.state==='done');
  const st=document.getElementById('tkstat'); const msg=e.err?e.err:e.saving?'Saving…':!e.loaded?'Loading…':''; st.textContent=msg; st.classList.toggle('bad',!!e.err&&!e.saving);
  document.getElementById('tkn').textContent=e.tasks.length?`${done.length}/${e.tasks.length}`:'';
  const a=document.activeElement; if(!force&&a&&a.closest&&a.closest('.tk-text')) return;          // do not redraw a task while it is being edited
  const sig=JSON.stringify([e.tasks,TKADDSUB]); const ul=document.getElementById('tklist'); if(!force&&ul.dataset.sig===sig) return;
  const keep=a&&a.classList&&a.classList.contains('tk-subin')?{id:a.dataset.for,v:a.value,s:a.selectionStart}:null;      // the "+ subtask" input keeps the keys across a redraw
  const kb=a&&a.classList&&a.classList.contains('tk-box')?a.dataset.tkbox:null;          // a box keeps the keys across a redraw, so Space can be pressed again
  ul.dataset.sig=sig; ul.innerHTML=tkHTML(e.tasks);
  if(kb){ const n=ul.querySelector(`.tk-box[data-tkbox="${CSS.escape(kb)}"]`); if(n) n.focus(); }
  if(keep){ const n=ul.querySelector(`.tk-subin[data-for="${CSS.escape(keep.id)}"]`); if(n){ n.focus(); n.setSelectionRange(keep.s,keep.s); } }
}
function tkDecor(){          // after each render: the Tasks block goes under the purpose, above the notes (with a session open) or "Where it stands"
  if(!in3()||S.sel==='overview') return;
  const p=proj(S.pid), t=p&&p.threads.find(x=>x.id===S.sel), pane=document.querySelector('.proj-view .pane'); if(!t||!pane||pane.querySelector('#tasks')) return;
  const k=tkKey();
  const html=`<section class="tasks" id="tasks" data-key="${esc(k)}" aria-label="Tasks"><div class="tk-top"><h4>Tasks</h4><span class="tk-n" id="tkn"></span><span class="tk-stat" id="tkstat"></span></div>`
    +`<ul class="tk-list" id="tklist"></ul><input class="tk-in" id="tkin" maxlength="${TK_LEN}" placeholder="Add a task" aria-label="Add a task" spellcheck="false" autocomplete="off"></section>`;
  const anchor=pane.querySelector('#npane')||pane.querySelector('#snstateblk');
  if(anchor) anchor.insertAdjacentHTML('beforebegin',html); else pane.insertAdjacentHTML('beforeend',html);
  document.getElementById('tkin').value=TKDRAFT[k]||'';
  tdraw(); tload(k);
}
const _renderTasks=render;
render=function(){ _renderTasks(); tkDecor(); };

/* ---- reading: on open, every 4 s, and when the window comes back ---- */
async function tload(k,force){
  const e=tkEntry(k); if(e.saving||e.loading) return; e.loading=true;
  try{
    const r=await nfetch('GET',tkUrl(k));
    if(!e.saving){
      if(r.ok){ if(force||!e.loaded||r.j.rev!==e.rev){ tkAdopt(k,e,r.j); tdraw(); } }
      else if(!e.loaded){ e.err=r.j.error||('The desk server answered '+r.status); tdraw(); }
    }
  }catch(er){ if(!e.loaded){ e.err='The desk server is not answering.'; tdraw(); } }
  e.loading=false;
}
async function tkCounts(){
  if(document.visibilityState!=='visible') return;
  try{
    const r=await nfetch('GET','/api/tasks'); if(!r.ok||!r.j.counts) return;
    const sig=JSON.stringify(r.j.counts); if(sig===TKSIG) return; TKSIG=sig;
    Object.keys(TASKC).forEach(x=>delete TASKC[x]); Object.assign(TASKC,r.j.counts); tkCountsChanged();
  }catch(er){}
}
function tkRefresh(){ tkCounts(); if(in3()&&S.sel!=='overview') tload(tkKey()); }
setInterval(tkRefresh,4000);
window.addEventListener('focus',tkRefresh);
tkCounts();

/* ---- writing: fn(list) changes a copy of the list; it runs again on the server's list after a 409 ---- */
function tkMutate(k,fn){
  const e=tkEntry(k); e.saving++; e.err=''; tdraw();
  e.q=e.q.then(async()=>{
    try{
      if(!e.loaded){ const r=await nfetch('GET',tkUrl(k)); if(!r.ok) throw new Error(r.j.error||('The desk server answered '+r.status)); tkAdopt(k,e,r.j); }
      for(let n=0;n<3;n++){
        const list=clone(e.tasks); fn(list);
        const r=await nfetch('PUT',tkUrl(k),{rev:e.rev,tasks:list});
        if(r.ok){ tkAdopt(k,e,r.j); return; }
        if(r.status===409&&r.j.current){ tkAdopt(k,e,r.j.current); continue; }
        throw new Error(r.j.error||('The desk server answered '+r.status));
      }
      throw new Error('These tasks keep changing somewhere else. Try again.');
    }catch(er){ e.err=er.message||'Not saved'; notice('Not saved: '+e.err); }
    finally{ e.saving--; tdraw(); }
  });
  return e.q;
}
const tkIdx=(l,id)=>l.findIndex(x=>x.id===id);
// the list with each task followed by its subtasks, so that a block (a task and its subtasks) is contiguous
function tkCanon(l){ const out=[]; l.filter(t=>!t.sub).forEach(t=>{ out.push(t); l.filter(c=>c.sub===t.id).forEach(c=>out.push(c)); }); return out; }
const tkSet=(t,st)=>{ t.state=st; t.done=st==='done'; };
function tkAdd(){
  const inp=document.getElementById('tkin'); if(!inp) return;
  const text=inp.value.replace(/\s+/g,' ').trim(); if(!text) return;
  const k=tkKey(), id=tkId(); inp.value=''; TKDRAFT[k]='';
  tkMutate(k,l=>{ l.push({id,text:text.slice(0,TK_LEN),done:false,state:'open'}); }).then(()=>{
    if(tkEntry(k).err){ const cur=document.getElementById('tkin'); if(cur&&cur.closest('#tasks').dataset.key===k&&!cur.value){ cur.value=text; TKDRAFT[k]=text; } }
  });
}
function tkAddSub(inp){
  const text=inp.value.replace(/\s+/g,' ').trim(); if(!text) return;
  const k=tkKey(), pid=inp.dataset.for, id=tkId(); inp.value=''; TKDRAFT['sub:'+pid]='';
  tkMutate(k,l=>{
    const par=l.find(x=>x.id===pid); if(!par||par.sub) return;          // the parent is gone, or is itself a subtask: nothing to add under
    const c=tkCanon(l); l.length=0; c.forEach(x=>l.push(x));
    let at=tkIdx(l,pid)+1; while(at<l.length&&l[at].sub===pid) at++;
    l.splice(at,0,{id,text:text.slice(0,TK_LEN),done:false,state:'open',sub:pid});
  }).then(()=>{ if(tkEntry(k).err){ TKDRAFT['sub:'+pid]=text; tdraw(true); } });
}
function tkEdit(el){
  const o=TKORIG; TKORIG=null; if(!o||o.k!==tkKey()) return;
  const text=(el.innerText||'').replace(/\s+/g,' ').trim();
  if(o.cancel||text===o.text){ tdraw(); return; }
  if(!text){ notice('A task cannot be empty. Use delete.'); el.textContent=o.text; tdraw(); return; }
  if(text.length>TK_LEN) notice(`A task is ${TK_LEN} characters at most. The text was cut.`);
  tkMutate(o.k,l=>{ const t=l.find(x=>x.id===o.id); if(t) t.text=text.slice(0,TK_LEN); });
}
// A change made from the text of a task (Tab, Shift+Tab, Cmd+Enter): the text typed so far is saved with it, and the keys stay in that task.
function tkFromText(el,fn){
  const li=el.closest('li.tk'); if(!li) return; const id=li.dataset.id, k=tkKey();
  const text=(el.innerText||'').replace(/\s+/g,' ').trim(); TKORIG=null;
  tkMutate(k,l=>{ const t=l.find(x=>x.id===id); if(!t) return; if(text&&text.length<=TK_LEN) t.text=text; fn(l,t); }).then(()=>{
    tdraw(true); const n=document.querySelector(`li.tk[data-id="${CSS.escape(id)}"] .tk-text`);
    if(n&&document.getElementById('tasks')&&document.getElementById('tasks').dataset.key===k){ n.focus(); const r=document.createRange(); r.selectNodeContents(n); r.collapse(false); const sel=getSelection(); sel.removeAllRanges(); sel.addRange(r); }
  });
}
// Tab: this task becomes a subtask of the task above it (shown order). A task that has subtasks cannot (one level only).
function tkIndent(l,t){
  if(t.sub) return;
  if(l.some(x=>x.sub===t.id)){ notice('A task with subtasks cannot become a subtask. Move its subtasks out first.'); return; }
  const order=[...document.querySelectorAll('#tklist li.tk')].map(n=>n.dataset.id), i=order.indexOf(t.id); if(i<1) return;
  const above=l.find(x=>x.id===order[i-1]); if(!above) return;
  const pid=above.sub||above.id; if(pid===t.id) return;
  l.splice(tkIdx(l,t.id),1); const c=tkCanon(l); l.length=0; c.forEach(x=>l.push(x));
  let at=tkIdx(l,pid)+1; while(at<l.length&&l[at].sub===pid) at++;
  t.sub=pid; l.splice(at,0,t);
}
// Shift+Tab: a subtask goes back to top level, right under the group of its old parent.
function tkOutdent(l,t){
  if(!t.sub) return;
  const pid=t.sub; delete t.sub; l.splice(tkIdx(l,t.id),1); const c=tkCanon(l); l.length=0; c.forEach(x=>l.push(x));
  let at=tkIdx(l,pid)+1; while(at<l.length&&l[at].sub===pid) at++;
  l.splice(at,0,t);
}
document.addEventListener('input',e=>{ const el=e.target; if(el&&el.id==='tkin') TKDRAFT[tkKey()]=el.value; else if(el&&el.classList&&el.classList.contains('tk-subin')) TKDRAFT['sub:'+el.dataset.for]=el.value; });
document.addEventListener('keydown',e=>{
  const el=e.target; if(!el||!el.classList) return;
  if(el.id==='tkin'){ if(e.key==='Enter'&&!e.isComposing){ e.preventDefault(); tkAdd(); } else if(e.key==='Escape'){ e.preventDefault(); el.blur(); } return; }
  if(el.classList.contains('tk-subin')){
    if(e.key==='Enter'&&!e.isComposing){ e.preventDefault(); tkAddSub(el); }
    else if(e.key==='Escape'){ e.preventDefault(); TKADDSUB=''; TKDRAFT['sub:'+el.dataset.for]=''; el.blur(); tdraw(true); }
    return;
  }
  if(el.classList.contains('tk-text')){
    if(e.isComposing) return;
    if(e.key==='Tab'){ e.preventDefault(); const back=e.shiftKey; tkFromText(el,(l,t)=>{ if(back) tkOutdent(l,t); else tkIndent(l,t); }); }
    else if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){ e.preventDefault(); const back=e.shiftKey; tkFromText(el,(l,t)=>tkSet(t,tkNext(t.state,back))); }
    else if(e.key==='Enter'){ e.preventDefault(); el.blur(); }
    else if(e.key==='Escape'){ e.preventDefault(); if(TKORIG){ TKORIG.cancel=true; el.textContent=TKORIG.text; } el.blur(); }
  }
});
document.addEventListener('focusin',e=>{
  const el=e.target; if(!el||!el.classList||!el.classList.contains('tk-text')) return;
  const li=el.closest('li.tk'); TKORIG={k:tkKey(),id:li.dataset.id,text:el.textContent,cancel:false};
});
document.addEventListener('focusout',e=>{
  const el=e.target; if(!el||!el.classList) return;
  if(el.classList.contains('tk-text')) tkEdit(el);
  else if(el.classList.contains('tk-subin')&&!el.value.trim()) setTimeout(()=>{ const a=document.activeElement; if(a&&a.classList&&a.classList.contains('tk-subin')) return; if(TKADDSUB===el.dataset.for){ TKADDSUB=''; tdraw(true); } },0);      // an empty "+ subtask" input closes when it loses the keys
});
// the box: open, active, done, open. Shift+click goes back. A parent's box changes only the parent.
function tkCycle(id,back){ tkMutate(tkKey(),l=>{ const t=l.find(x=>x.id===id); if(t) tkSet(t,tkNext(t.state,back)); }); }
document.addEventListener('click',e=>{
  const bx=e.target.closest&&e.target.closest('.tk-box'); if(bx){ e.preventDefault(); tkCycle(bx.dataset.tkbox,e.shiftKey); return; }
  const sb=e.target.closest&&e.target.closest('[data-tksub]');
  if(sb){ TKADDSUB=sb.dataset.tksub; tdraw(true); const n=document.querySelector(`.tk-subin[data-for="${CSS.escape(TKADDSUB)}"]`); if(n) n.focus(); return; }
  const b=e.target.closest&&e.target.closest('[data-tkdel],[data-tkgo]'); if(!b) return;
  const k=tkKey(), p=proj(S.pid), th=p&&p.threads.find(x=>x.id===S.sel), e0=tkEntry(k);
  if(b.dataset.tkdel){
    const id=b.dataset.tkdel, idx=e0.tasks.findIndex(x=>x.id===id), task=e0.tasks[idx]; if(!task) return;
    const kids=e0.tasks.filter(x=>x.sub===id).map(x=>x.id);          // deleting a parent moves its subtasks up to top level
    tkMutate(k,l=>{ const j=l.findIndex(x=>x.id===id); if(j>=0) l.splice(j,1); l.forEach(x=>{ if(x.sub===id) delete x.sub; }); }).then(()=>{
      if(!tkEntry(k).err) notice(kids.length?`Task deleted. Its ${kids.length} subtask${kids.length===1?'':'s'} moved up.`:'Task deleted',()=>{ tkMutate(k,l=>{ if(l.some(x=>x.id===id)) return; l.splice(Math.min(idx,l.length),0,task); l.forEach(x=>{ if(kids.includes(x.id)) x.sub=id; }); }); });
    });
  } else if(p&&th){
    const task=e0.tasks.find(x=>x.id===b.dataset.tkgo); if(task) openSession(p,{where:th.id,title:task.text.slice(0,60),task:task.text});
  }
});
// drag a task by its grip, among the tasks of the same level and state: top-level tasks among themselves (a task moves with its subtasks), subtasks among the subtasks of the same parent
document.addEventListener('mousedown',e=>{ const g=e.target.closest&&e.target.closest('.tk-grip'); if(g) g.closest('li.tk').draggable=true; });
document.addEventListener('dragstart',e=>{
  const li=e.target.closest&&e.target.closest('li.tk'); if(!li) return;
  TKDRAG={id:li.dataset.id,done:li.dataset.done,sub:li.dataset.sub}; e.dataTransfer.effectAllowed='move'; e.dataTransfer.setData('text/plain','desk-task'); setTimeout(()=>li.classList.add('dragging'),0);
});
const tkClearDrop=()=>document.querySelectorAll('.tk.drop-above,.tk.drop-below').forEach(n=>n.classList.remove('drop-above','drop-below'));
const tkSame=(li,d)=>li&&li.dataset.id!==d.id&&li.dataset.done===d.done&&li.dataset.sub===d.sub;
document.addEventListener('dragover',e=>{
  if(!TKDRAG) return; const li=e.target.closest&&e.target.closest('li.tk'); if(!tkSame(li,TKDRAG)) return;
  e.preventDefault(); tkClearDrop(); const b=li.getBoundingClientRect(); li.classList.add(e.clientY<b.top+b.height/2?'drop-above':'drop-below');
});
document.addEventListener('drop',e=>{
  if(!TKDRAG) return; const li=e.target.closest&&e.target.closest('li.tk'), d=TKDRAG; TKDRAG=null; tkClearDrop();
  if(!tkSame(li,d)) return;
  e.preventDefault(); const to=li.dataset.id, b=li.getBoundingClientRect(), after=e.clientY>=b.top+b.height/2;
  tkMutate(tkKey(),l=>{
    const c=tkCanon(l); l.length=0; c.forEach(x=>l.push(x));
    const block=id=>{ const t=l.find(x=>x.id===id); return t&&!t.sub?[t,...l.filter(x=>x.sub===id)]:[t]; };      // a top-level task and its subtasks, or one subtask
    const mv=block(d.id); if(!mv[0]) return;
    mv.forEach(x=>l.splice(l.indexOf(x),1));
    const tg=block(to); if(!tg[0]) { l.push(...mv); return; }
    const at=after?l.indexOf(tg[tg.length-1])+1:l.indexOf(tg[0]);
    l.splice(at,0,...mv);
  });
});
document.addEventListener('dragend',()=>{ TKDRAG=null; tkClearDrop(); document.querySelectorAll('li.tk').forEach(n=>{ n.draggable=false; n.classList.remove('dragging'); }); });
