/* ================= the notes and the Feedback box (work.js) =================
   Notes live on disk, on the desk server, in two notepads for each thread:
     the user's:   STATE/notes/<project id>/<thread id>.md        (overview: _overview.md). Only the user writes here.
     Claude's:     STATE/notes/<project id>/<thread id>.claude.md  (`agentdesk note` writes here). The user can read, copy, and delete.
   The page shows them as two tabs, "My notes" and "Claude's notes". It keeps a copy of each, sends the whole file back on each change,
   and sends the revision it read. If the file changed somewhere else (the app and the browser share it), the server says 409.
   The page then takes the new file, applies the same change again, and retries once. */
const NOTES={}, DRAFT={};
let NTAB='mine'; try{ if(localStorage.getItem('desk-ntab')==='claude') NTAB='claude'; }catch(e){}
const nscope=who=>{ const tid=S.sel==='overview'?'_overview':S.sel; who=who==='claude'?'claude':'user'; return {pid:S.pid,tid,who,key:S.pid+'/'+tid+(who==='claude'?'#claude':'')}; };
const nentry=k=>NOTES[k]||(NOTES[k]={doc:{state:null,state_at:'',notes:[]},rev:'',ver:0,loaded:false,err:'',q:Promise.resolve(),saving:0,loading:false,pend:false,st:0});
const nurl=sc=>`/api/notes?project=${encodeURIComponent(sc.pid)}&thread=${encodeURIComponent(sc.tid)}${sc.who==='claude'?'&who=claude':''}`;
const nstamp=()=>{ const d=new Date(), z=n=>String(n).padStart(2,'0'); return `${d.getFullYear()}-${z(d.getMonth()+1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
const oneLine=s=>String(s||'').replace(/\s+/g,' ').trim();
const nthread=sc=>{ const p=proj(sc.pid); return p&&sc.tid!=='_overview'?p.threads.find(x=>x.id===sc.tid):null; };
// "Where it stands" is the thread's State field. For the overview it is the project's status line.
function stateGet(sc){ const p=proj(sc.pid); if(!p) return ''; if(sc.tid==='_overview') return p.status||''; const t=nthread(sc); return t?t.state||'':''; }
function stateSet(sc,v){ const p=proj(sc.pid); if(!p) return; if(sc.tid==='_overview') setProject(p,'status',v); else { const t=nthread(sc); if(t) setThread(p,t,'state',v); } }
async function nfetch(method,url,body){
  const r=await fetch(url,{method,headers:method==='GET'?{}:{'Content-Type':'application/json','X-Desk':'1'},body:body?JSON.stringify(body):undefined});
  let j={}; try{ j=await r.json(); }catch(e){}
  return {ok:r.ok,status:r.status,j};
}
function nadopt(sc,e,j){          // take a file from the server as the truth
  e.doc={state:j.state===undefined?null:j.state,state_at:j.state_at||'',notes:j.notes||[]}; e.rev=j.rev; e.loaded=true; e.err=''; e.ver++;
  if(sc.who==='user' && e.doc.state!==null && !e.pend && e.doc.state!==stateGet(sc) && (!oneLine(seedOf(sc.pid,sc.tid,'state'))||e.doc.state!==oneLine(seedOf(sc.pid,sc.tid,'state')))) stateSet(sc,e.doc.state);      // a line in the file that is only Claude's snapshot text (seed.js) never becomes the user's field
}
function nmutate(sc,fn){          // fn(doc) changes {state,state_at,notes}; runs after earlier changes of this notepad
  const e=nentry(sc.key);
  e.saving++; e.err=''; ndraw();
  e.q=e.q.then(async()=>{
    try{
      if(!e.loaded){ const r=await nfetch('GET',nurl(sc)); if(!r.ok) throw new Error(r.j.error||('The desk server answered '+r.status)); nadopt(sc,e,r.j); }
      for(let k=0;k<2;k++){
        const doc=JSON.parse(JSON.stringify(e.doc)); fn(doc);
        if(sc.who==='user'&&doc.state===null) doc.state=stateGet(sc);        // a file with no such line gets the field as it is now
        const r=await nfetch('PUT',nurl(sc),{rev:e.rev,state:sc.who==='claude'?null:doc.state,state_at:sc.who==='claude'?'':doc.state_at,notes:doc.notes});
        if(r.ok){ nadopt(sc,e,r.j); return; }
        if(r.status===409&&r.j.current){ nadopt(sc,e,r.j.current); continue; }
        throw new Error(r.j.error||('The desk server answered '+r.status));
      }
      throw new Error('These notes keep changing somewhere else. Try again.');
    }catch(er){ e.err=er.message||'Not saved'; notice('Not saved: '+e.err); }
    finally{ e.saving--; ndraw(); }
  });
  return e.q;
}
const nfind=(d,k)=>d.notes.findIndex(n=>n.ts===k.ts&&n.text===k.text);

/* ---- drawing ---- */
const noteLI=(n,i)=>`<li class="sn" data-i="${i}"><div class="sn-meta"><span class="sn-ts">${esc(n.ts)}</span><span class="sn-acts"><button class="sn-b" data-sn="use" data-i="${i}" title="Copy this note into Where it stands">Use as state</button><button class="sn-b" data-sn="del" data-i="${i}">Delete</button></span></div><div class="sn-text" data-i="${i}" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-multiline="true" aria-label="Note of ${esc(n.ts)}">${esc(n.text)}</div></li>`;
// Claude's notes: the text is not editable here. Copy it, use it as the state, or delete it.
const claudeLI=(n,i)=>`<li class="sn" data-i="${i}"><div class="sn-meta"><span class="sn-ts">${esc(n.ts)}</span><span class="sn-acts"><button class="sn-b" data-sn="use" data-who="claude" data-i="${i}" title="Copy this note into Where it stands">Use as state</button><button class="sn-b" data-sn="del" data-who="claude" data-i="${i}">Delete</button></span></div><div class="sn-text ro">${esc(n.text)}</div></li>`;
function ndraw(){
  const root=document.getElementById('npane'); if(!root||!in3()) return;
  const sc=nscope('user'), cs=nscope('claude'); if(root.dataset.key!==sc.key) return;
  const e=nentry(sc.key), ce=nentry(cs.key), t=nthread(sc);
  const stat=document.getElementById('snstat'); const busy=e.saving||ce.saving, er=e.err||ce.err;
  stat.textContent=busy?'Saving…':er?er:!(e.loaded&&ce.loaded)?'Loading…':''; stat.classList.toggle('bad',!!er&&!busy);
  const a=document.activeElement;
  if(!(a&&a.closest&&a.closest('.sn-text'))){          // do not redraw a note while it is being edited
    const old=t&&t.notes?t.notes:'';
    document.getElementById('snlist').innerHTML=(e.doc.notes.map(noteLI).join('')
      +(old?`<li class="sn earlier" data-i="e"><div class="sn-meta"><span class="sn-ts" title="Written before the scratchpad existed. It lives in the edit store on the desk server.">Earlier notes</span><span class="sn-acts"><button class="sn-b" data-sn="use" data-i="e">Use as state</button><button class="sn-b" data-sn="del" data-i="e">Delete</button></span></div><div class="sn-text" data-i="e" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-multiline="true" aria-label="Earlier notes">${esc(old)}</div></li>`:''))
      ||`<li class="sn-empty">${e.loaded?'No notes yet.':''}</li>`;
  }
  document.getElementById('cnlist').innerHTML=ce.doc.notes.map(claudeLI).join('')||`<li class="sn-empty">${ce.loaded?'Claude has written no notes in this thread yet.':''}</li>`;
  const cc=document.getElementById('cncount'); if(cc) cc.textContent=ce.doc.notes.length?String(ce.doc.notes.length):'';
  const f=document.querySelector('.sn-state .ed'); if(f&&document.activeElement!==f){ const v=stateGet(sc); if(f.textContent!==v) f.textContent=v; }
  const sa=document.getElementById('snsa'); if(sa) sa.textContent=e.doc.state_at?'updated '+e.doc.state_at:(t&&t.stateAge&&t.stateAge!=='now'?'updated '+t.stateAge+' ago':'');
}
function ntabs(){
  const root=document.getElementById('npane'); if(!root) return;
  root.querySelectorAll('.sn-tab').forEach(b=>{ const on=b.dataset.ntab===NTAB; b.classList.toggle('on',on); b.setAttribute('aria-selected',on); });
  document.getElementById('pmine').hidden=NTAB!=='mine'; document.getElementById('pclaude').hidden=NTAB!=='claude';
}
function nautosize(ta){ ta.style.height='auto'; ta.style.height=Math.min(ta.scrollHeight+2,220)+'px'; }
function workPane(){          // after render: keep title, status, and purpose in the middle pane; add Where it stands and the two notepads
  const p=proj(S.pid), pane=document.querySelector('.proj-view .pane'); if(!p||!pane) return;
  const sc=nscope('user'), t=nthread(sc); if(sc.tid!=='_overview'&&!t) return;
  let field;
  if(t){
    // the State block goes into the notepad parts below; Next, the sessions, the buttons, and the old Notes box leave the pane
    pane.querySelectorAll('.cols,.th-head .acts,.notes-wrap,.briefbox').forEach(n=>n.remove());
    field=edf('state',t.state,'Write where this thread stands');
  } else {
    pane.querySelectorAll('.loose,.ov-head > .btn').forEach(n=>n.remove());
    field=edAttr('',`data-pfield="status" data-pid="${p.id}"`,p.status,'Write where this project stands');
  }
  // One set of ids, one store (NOTES). "Where it stands" and the notes tabs always sit in the middle pane, below the tasks,
  // with a session open or not (the left area shows an empty state when no session is open: cols.js).
  const html=`<section class="npane" id="npane" data-key="${esc(sc.key)}" title="Saved on this Mac in ~/.local/state/agentdesk/ (notes/${esc(p.id)}/${esc(sc.tid)}.md, notes/${esc(p.id)}/${esc(sc.tid)}.claude.md)">
    <div class="sn-state" id="snstateblk" data-key="${esc(sc.key)}"><div class="lab">Where it stands <span id="snsa"></span></div>${field}</div>
    <div class="sn-notes" id="snnotes">
    <div class="sn-tabs" role="tablist" aria-label="Notes"><button class="sn-tab" role="tab" data-ntab="mine" id="tabmine">My notes</button><button class="sn-tab" role="tab" data-ntab="claude" id="tabclaude">Claude's notes <span class="sn-cnt" id="cncount"></span></button><span class="sn-stat" id="snstat"></span></div>
    <div id="pmine" role="tabpanel" aria-labelledby="tabmine">
      <textarea class="sn-in" id="snin" rows="1" spellcheck="false" aria-label="New note" placeholder="Add a note"></textarea>
      <div class="sn-hint">Enter adds it with the date and time. Shift+Enter starts a new line.</div>
      <ul class="sn-list" id="snlist"></ul></div>
    <div id="pclaude" role="tabpanel" aria-labelledby="tabclaude" hidden>
      <div class="sn-hint">Claude writes these with <code>agentdesk note</code>. You cannot add to them here. You can read, copy, and delete them.</div>
      <ul class="sn-list" id="cnlist"></ul></div></div></section>`;
  pane.insertAdjacentHTML('beforeend',html);
  const ta=document.getElementById('snin'); ta.value=DRAFT[sc.key]||''; nautosize(ta);
  ntabs(); ndraw(); nrefresh(true);
}
const _render1=render;
render=function(){
  _render1();
  if(in3()){ workPane(); const pv=document.querySelector('.proj-view'); if(pv&&WSCROLL.key===S.pid+'|'+S.sel) pv.scrollTop=WSCROLL.top; }
};

/* ---- reading: on open, every 4 s, and when the window comes back ---- */
async function nload(sc,force){
  const e=nentry(sc.key); if(e.saving||e.pend||e.loading) return;
  e.loading=true; const v0=e.ver;
  try{
    const r=await nfetch('GET',nurl(sc));
    if(e.ver===v0&&!e.saving&&!e.pend){
      if(r.ok){ if(force||!e.loaded||r.j.rev!==e.rev){ nadopt(sc,e,r.j); ndraw(); } }
      else if(!e.loaded){ e.err=r.j.error||('The desk server answered '+r.status); ndraw(); }
    }
  }catch(er){ if(!e.loaded){ e.err='The desk server is not answering.'; ndraw(); } }
  e.loading=false;
}
async function nrefresh(force){
  if(!in3()||document.visibilityState!=='visible') return;
  const sc=nscope('user'); await Promise.all([nload(sc,force),nload(nscope('claude'),force)]);
}
setInterval(()=>nrefresh(),4000);
window.addEventListener('focus',()=>nrefresh());

/* ---- writing ---- */
function nadd(){
  const ta=document.getElementById('snin'); if(!ta) return;
  const text=ta.value.replace(/\r/g,'').replace(/^\n+/,'').replace(/\s+$/,''); if(!text.trim()) return;
  const sc=nscope('user'), e=nentry(sc.key), note={ts:nstamp(),text};
  ta.value=''; DRAFT[sc.key]=''; nautosize(ta);
  nmutate(sc,d=>{ d.notes.unshift(note); }).then(()=>{
    if(e.err){ const cur=document.getElementById('snin'); if(cur&&cur.closest('#npane').dataset.key===sc.key&&!cur.value){ cur.value=text; DRAFT[sc.key]=text; nautosize(cur); } }
  });
}
function noteAt(sc,i){ const e=nentry(sc.key); return i==='e'?null:e.doc.notes[+i]; }
function nuse(i,who){
  const us=nscope('user'), sc=nscope(who), t=nthread(us), n=noteAt(sc,i), text=i==='e'?(t&&t.notes)||'':n?n.text:''; const v=oneLine(text); if(!v) return;
  const old=stateGet(us), oldAt=nentry(us.key).doc.state_at;
  stateSet(us,v); nmutate(us,d=>{ d.state=v; d.state_at=nstamp(); });
  notice('Where it stands updated',()=>{ stateSet(us,old); nmutate(us,d=>{ d.state=old; d.state_at=oldAt; }); });
}
function ndel(i,who){
  const sc=nscope(who), e=nentry(sc.key), t=nthread(sc), p=proj(sc.pid);
  if(i==='e'){ if(!t) return; const old=t.notes; setThread(p,t,'notes',''); ndraw(); notice('Earlier notes deleted',()=>{ setThread(p,t,'notes',old); ndraw(); }); return; }
  const n=noteAt(sc,i); if(!n) return; const idx=+i, key={ts:n.ts,text:n.text};
  nmutate(sc,d=>{ const j=nfind(d,key); if(j>=0) d.notes.splice(j,1); }).then(()=>{
    if(!e.err) notice('Note deleted',()=>{ nmutate(sc,d=>{ if(nfind(d,key)<0) d.notes.splice(Math.min(idx,d.notes.length),0,key); }); });
  });
}
let NEDIT=null;            // the note being edited: {i, orig, cancel}
function nsaveEdit(el){
  const ed=NEDIT; NEDIT=null; const sc=nscope('user'); if(!ed||ed.sc.key!==sc.key) return;
  const text=(el.innerText||'').replace(/\r/g,'').replace(/^\n+/,'').replace(/\s+$/,'');
  if(ed.cancel||!text.trim()||text===ed.orig){ if(!ed.cancel&&!text.trim()) notice('A note cannot be empty. Use Delete.'); ndraw(); return; }
  if(ed.i==='e'){ const t=nthread(sc), p=proj(sc.pid); if(t) setThread(p,t,'notes',text); ndraw(); return; }
  const key={ts:ed.ts,text:ed.orig};
  nmutate(sc,d=>{ const j=nfind(d,key); if(j>=0) d.notes[j].text=text; });
}
function nflushState(sc){
  const e=nentry(sc.key); clearTimeout(e.st); if(!e.pend) return; e.pend=false;
  const v=oneLine(stateGet(sc)); nmutate(sc,d=>{ d.state=v; d.state_at=nstamp(); });
}
document.addEventListener('input',e=>{
  const el=e.target; if(!el.closest) return;
  if(el.id==='snin'){ const sc=nscope('user'); DRAFT[sc.key]=el.value; nautosize(el); return; }
  if(el.closest('.sn-state')&&el.classList.contains('ed')){ const sc=nscope('user'), en=nentry(sc.key); en.pend=true; clearTimeout(en.st); en.st=setTimeout(()=>nflushState(sc),700); }
});
document.addEventListener('focusout',e=>{
  const el=e.target; if(!el.closest) return;
  if(el.closest('.sn-state')&&el.classList.contains('ed')) nflushState(nscope('user'));
  if(el.classList.contains('sn-text')&&!el.classList.contains('ro')) nsaveEdit(el);
});
document.addEventListener('focusin',e=>{
  const el=e.target; if(!el.classList||!el.classList.contains('sn-text')||el.classList.contains('ro')) return;
  const sc=nscope('user'), i=el.dataset.i, n=noteAt(sc,i), t=nthread(sc);
  NEDIT={sc,i,orig:i==='e'?(t&&t.notes)||'':n?n.text:'',ts:n?n.ts:'',cancel:false};
});
document.addEventListener('keydown',e=>{
  const el=e.target; if(!el.classList) return;
  if(el.id==='snin'&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){ e.preventDefault(); nadd(); return; }
  if(el.id==='snin'&&e.key==='Escape'){ el.blur(); return; }
  if(el.classList.contains('sn-text')&&!el.classList.contains('ro')){
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){ e.preventDefault(); el.blur(); }
    else if(e.key==='Escape'){ e.preventDefault(); if(NEDIT){ NEDIT.cancel=true; el.textContent=NEDIT.orig; } el.blur(); }
  }
});
document.addEventListener('click',e=>{
  const tb=e.target.closest&&e.target.closest('[data-ntab]');
  if(tb){ NTAB=tb.dataset.ntab==='claude'?'claude':'mine'; try{ localStorage.setItem('desk-ntab',NTAB); }catch(er){} ntabs(); return; }
  const b=e.target.closest&&e.target.closest('[data-sn]'); if(!b) return;
  const who=b.dataset.who==='claude'?'claude':'user';
  if(b.dataset.sn==='use') nuse(b.dataset.i,who); else if(b.dataset.sn==='del') ndel(b.dataset.i,who);
});

/* ================= Feedback ================= */
(function(){
  const box=document.createElement('div'); box.id='fbox'; box.hidden=true; box.setAttribute('role','dialog'); box.setAttribute('aria-label','Feedback');
  box.innerHTML='<textarea id="fbtext" rows="3" maxlength="2000" spellcheck="true" aria-label="Feedback" placeholder="What should change on the desk? Enter saves."></textarea><div class="fb-foot"><span class="fb-ctx" id="fbctx"></span><span class="tsp"></span><button class="textbtn" id="fbcancel">Cancel</button><button class="btn sm" id="fbsave">Save</button></div>';
  document.body.appendChild(box);
  const top=document.querySelector('header.top'), tag=document.getElementById('datatag');
  if(top){ const b=document.createElement('button'); b.className='tag'; b.id='fbbtn'; b.dataset.fb='1'; b.textContent='Feedback'; (tag?tag:top.lastElementChild).after(b); }
})();
function fbCtx(){
  const view=inWork()?'work':S.view==='project'?'project':'home'; let project='', thread='-';
  if(S.view==='project'){ const p=proj(S.pid); project=S.pid||''; if(S.sel==='overview') thread='overview'; else { const t=p&&p.threads.find(x=>x.id===S.sel); thread=t?(t.name||'Untitled thread'):'-'; } }
  return {view,project,thread};
}
function fbOpen(on){
  const box=document.getElementById('fbox'); if(!box) return; box.hidden=!on;
  if(on){ const c=fbCtx(); document.getElementById('fbctx').textContent=[c.view,c.project,c.thread].filter(x=>x&&x!=='-').join(' · '); const ta=document.getElementById('fbtext'); ta.focus(); }
}
async function fbSave(){
  const ta=document.getElementById('fbtext'), text=ta.value.trim(); if(!text) return fbOpen(false);
  try{ await api('/api/feedback',Object.assign(fbCtx(),{text})); ta.value=''; fbOpen(false); notice('Feedback saved'); }
  catch(er){ notice('Not saved: '+er.message); }
}
document.addEventListener('click',e=>{
  const t=e.target; if(!t.closest) return;
  const open=!document.getElementById('fbox').hidden;
  if(t.closest('[data-fb]')){ fbOpen(!open); e.stopPropagation(); return; }
  if(t.closest('#fbsave')){ fbSave(); return; }
  if(t.closest('#fbcancel')){ fbOpen(false); return; }
  if(open&&!t.closest('#fbox')) fbOpen(false);
},true);
document.addEventListener('keydown',e=>{
  const open=!document.getElementById('fbox').hidden; if(!open) return;
  if(e.key==='Escape'&&!(e.target.closest&&e.target.closest('#termpane'))){ e.stopImmediatePropagation(); fbOpen(false); return; }
  if(e.target.id==='fbtext'&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){ e.preventDefault(); fbSave(); }
},true);
