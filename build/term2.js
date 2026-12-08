/* ================= term2.js: a plain shell below the Claude terminal =================
   build.py puts this file after nav.js, in the same scope. The shell is a zsh in the project's folder, in a tmux session of its own
   (the server's /api/shell; names s-<project>-<hash>). One shell for each project, shared by all its threads and sessions.
   It is never a Claude session: the server lists, counts, and sleeps only d-<uuid> names, so nothing about it shows in the Sessions list,
   in the active count, in Recent, or in the sleep sweep.
   Open or closed: the "Shell" button in the title line (kept in this browser, localStorage 'desk-shell'). Closing the split only hides it. The shell
   keeps running in tmux, and the next open attaches to it again. `exit` in the shell ends it, and the pane then offers to start a new one.
   Height: the thin handle above the shell (kept in localStorage 'desk-shell-h', in px; double-click for the default, 30% of the pane).
   Browser: a second xterm.js and a second WebSocket. Mac app: a second native view over #sbody (messages carry slot:'shell').
   An app built before 2026-11-18 has no second view: it ignores `slot` and refuses the name s-<project>-<hash>, so #sbody stayed blank (found 2026-11-18).
   The new app says it has the view (window.__DESK_NATIVE.shell, set in App.swift). When the app does not say so, the shell is drawn by the page itself (xterm.js
   in #sbody, a WebSocket to /ws), as in a browser. The native Claude view covers only #tbody, so #sbody is free. SHNAT is true only for an app with the view. */
const SHNAT=NATIVE&&!!(window.__DESK_NATIVE&&window.__DESK_NATIVE.shell);        // a native shell view exists in this app
const $abtn=document.getElementById('tagy');
const $sw=document.getElementById('swrap'), $sb=document.getElementById('sbody'), $sm=document.getElementById('smsg'), $ssplit=document.getElementById('ssplit'), $sbtn=document.getElementById('tshell');
const SH={open:false,h:0,name:null,pid:null,term:null,fit:null,ws:null,retry:0,gen:0,starting:false,ended:false,msg:false};
try{ SH.open=localStorage.getItem('desk-shell')==='1'; SH.h=Math.max(0,+localStorage.getItem('desk-shell-h')||0); }catch(e){}
const SHMIN=80, CLMIN=140;                     // px: the least height of the shell, and of the Claude terminal above it
const shellWanted=()=>SH.open&&inWork();
function shellH(){
  const total=Math.max(0,window.innerHeight-20-22-3);       // the pane: window minus margins, the title line, and borders
  const want=SH.h>0?SH.h:Math.round(total*0.3);
  return Math.max(SHMIN,Math.min(want,total-CLMIN-9));
}
const shPost=m=>{ try{ window.webkit.messageHandlers.desk.postMessage(m); }catch(e){} };

function shellMsg(text,acts){      // text null: hide it
  if(!text){ $sm.hidden=true; SH.msg=false; shellNRect(); return; }
  SH.msg=true; $sm.innerHTML=`<div>${esc(text)}</div><div class="row">${(acts||[]).map(([l,fn,pri],k)=>`<button class="btn ${pri?'pri':''}" data-sact="${k}">${esc(l)}</button>`).join('')}</div>`;
  SH.acts=(acts||[]).map(a=>a[1]); $sm.hidden=false; shellNRect();
}
$sm.addEventListener('click',e=>{ const b=e.target.closest('[data-sact]'); if(b&&SH.acts&&SH.acts[+b.dataset.sact]) SH.acts[+b.dataset.sact](); });

function ensureShellTerm(){
  if(SH.term) return;
  const term=SH.term=new Terminal(termOptions());
  SH.fit=new FitAddon.FitAddon(); term.loadAddon(SH.fit); term.open($sb);
  term.onData(d=>{ if(SH.ws&&SH.ws.readyState===1) SH.ws.send(ENC.encode(d)); });
  term.onBinary(d=>{ if(SH.ws&&SH.ws.readyState===1) SH.ws.send(Uint8Array.from(d,c=>c.charCodeAt(0)&255)); });
  Promise.all(['17px "Iosevka Term"','bold 17px "Iosevka Term"'].map(f=>document.fonts.load(f))).catch(()=>{}).then(()=>{
    if(SH.term!==term) return; term.options.fontFamily='monospace'; term.options.fontFamily=TERMFONT; shellLayout(); });
  if(typeof registerPathLinks==='function') registerPathLinks(term);
}
function shellLayout(){          // browser: fit the shell to its box and tell tmux
  if(SHNAT||!SH.term||!shellWanted()||$sw.hidden) return;
  let d; try{ d=SH.fit.proposeDimensions(); }catch(e){ return; }
  if(!d||!d.cols||!d.rows) return;
  const c=Math.max(20,d.cols), r=Math.max(5,d.rows);
  if(c!==SH.term.cols||r!==SH.term.rows) SH.term.resize(c,r);
  if(SH.ws&&SH.ws.readyState===1) SH.ws.send(JSON.stringify({resize:[SH.term.cols,SH.term.rows]}));
}

async function shellStart(){
  if(!shellWanted()) return;
  const gen=++SH.gen, pid=T.pid; SH.starting=true; SH.ended=false; SH.pid=pid; shellMsg(null);
  let r; try{ r=await api('/api/shell',{project:pid,dark:!!(DARKMQ&&DARKMQ.matches)}); }
  catch(e){ if(gen!==SH.gen) return; SH.starting=false; SH.ended=true; return shellMsg(e.message,[['Try again',shellStart,true],['Hide',()=>shellToggle(false)]]); }
  if(gen!==SH.gen) return;
  SH.starting=false; SH.name=r.name; SH.retry=0; shellConnect();
}
function shellConnect(){
  const name=SH.name; if(!name||!shellWanted()) return;
  if(SHNAT){
    SH.ws={readyState:1,send(){},close(){}};
    shellMsg(null); shNLast='';
    const r=$sb.getBoundingClientRect();
    shPost({type:'attach',slot:'shell',name,x:r.left,y:r.top,w:r.width,h:r.height,visible:true});
    shellNRect();
    // The app answers an attach with `size` as soon as its view runs (or with `exit`). Silence means the view never opened: say so, do not leave a blank area.
    SH.seen=false; const gen=SH.gen;
    setTimeout(()=>{ if(gen===SH.gen&&SH.name===name&&!SH.seen&&shellWanted()&&!SH.ended){ SH.ended=true;
      shellMsg('The Mac app did not open the shell. Reopen the app. If this stays, build it again with desk/app/build.sh.',[['Try again',()=>{ SH.retry=0; shellStart(); },true],['Hide',()=>shellToggle(false)]]); } },4000);
    return;
  }
  ensureShellTerm(); SH.term.reset(); shellLayout();
  const ws=new WebSocket(`ws://${location.host}/ws?name=${name}&cols=${SH.term.cols}&rows=${SH.term.rows}`);
  ws.binaryType='arraybuffer'; SH.ws=ws;
  ws.onopen=()=>{ SH.retry=0; shellMsg(null); shellLayout(); if(SH.focusOnOpen){ SH.focusOnOpen=false; SH.term.focus(); } };
  ws.onmessage=e=>{ if(typeof e.data!=='string') SH.term.write(new Uint8Array(e.data)); };
  ws.onclose=()=>shellClosed(ws);
}
async function shellClosed(ws){      // the shell's client ended: is the shell gone, or did the link drop?
  if(ws&&SH.ws!==ws) return; SH.ws=null; const name=SH.name, gen=SH.gen, pid=SH.pid;
  if(!shellWanted()||!name) return;
  let alive=false;
  try{ alive=(await api('/api/shell?project='+encodeURIComponent(pid))).alive; }
  catch(e){ if(gen!==SH.gen) return; SH.ended=true; return shellMsg('The desk server is not answering. The shell keeps running in tmux.',[['Try again',()=>{ SH.retry=0; shellStart(); },true],['Hide',()=>shellToggle(false)]]); }
  if(gen!==SH.gen||SH.name!==name||!shellWanted()) return;
  if(alive&&SH.retry<4){ SH.retry++; return setTimeout(()=>{ if(gen===SH.gen&&!SH.ws&&shellWanted()) shellConnect(); },700*SH.retry); }
  SH.ended=true;
  shellMsg(alive?'Lost the connection to this shell.':'The shell ended.',[[alive?'Reconnect':'Start a new shell',()=>{ SH.retry=0; shellStart(); },true],['Hide',()=>shellToggle(false)]]);
}
function shellDisconnect(){      // this page lets go of the shell. It keeps running in tmux.
  SH.gen++; SH.starting=false; SH.ended=false; shellMsg(null);
  const ws=SH.ws; SH.ws=null; if(ws) try{ ws.close(); }catch(e){}
  if(SHNAT&&SH.name) shPost({type:'detach',slot:'shell'});
  SH.name=null; SH.pid=null;
}
function shellSync(){
  const want=shellWanted(), was=!$sw.hidden;
  document.body.classList.toggle('shell-on',want);
  $sw.hidden=!want; $ssplit.hidden=!want;
  agyBtn();
  $sbtn.hidden=!inWork(); $sbtn.classList.toggle('on',SH.open); $sbtn.setAttribute('aria-pressed',String(SH.open));
  $sbtn.title=SH.open?'Close the shell below. It keeps running; Shell opens it again.':'Open a plain shell below Claude, in this project\'s folder.';
  if(want) document.body.style.setProperty('--sh',shellH()+'px');
  if(!want){ if(SH.ws||SH.starting||SH.name) shellDisconnect(); return; }
  if(SH.pid&&SH.pid!==T.pid) shellDisconnect();
  if(!SH.ws&&!SH.starting&&!SH.ended) shellStart();
}
function shellToggle(on){
  SH.open=typeof on==='boolean'?on:!SH.open;
  try{ if(SH.open) localStorage.setItem('desk-shell','1'); else localStorage.removeItem('desk-shell'); }catch(e){}
  SH.focusOnOpen=SH.open; SH.ended=false;
  if(!SH.open) shellDisconnect();
  layoutTerm();
  if(SH.open){ if(SHNAT) shPost({type:'focus',slot:'shell'}); else if(SH.term) SH.term.focus(); }
  else if(T.term&&T.term.focus) T.term.focus();
}
$sbtn.addEventListener('click',()=>shellToggle());

/* ---- the Antigravity button, next to Shell ----
   A press starts a NEW Antigravity (agy) session in the thread of the session that is open, and shows it in this pane. The session that was open is not
   ended: it keeps running in tmux and stays in the sessions column. The new session is a desk session like any other (see "Antigravity sessions" in the README).
   The button is blue while the session in the pane is an Antigravity one. */
function agyBtn(){
  $abtn.hidden=!inWork()||!AGY_OK; const on=inWork()&&isAgy(T.sid);
  $abtn.classList.toggle('on',on); $abtn.setAttribute('aria-pressed',String(on));
  $abtn.title='Start an Antigravity session in this thread. Claude keeps running.';
}
$abtn.addEventListener('click',()=>{
  const p=proj(T.pid); if(!p||!T.sid) return;
  const w=whereIs(p,T.sid), t=w==='loose'?null:p.threads.find(x=>x.id===w);
  openSession(p,t?{where:t.id,title:t.name,engine:'agy'}:{where:'loose',engine:'agy'});
});
const drawHead1=drawHead;
drawHead=function(){ const r=drawHead1.apply(this,arguments); agyBtn(); return r; };

// the page's own layout calls: sync the shell box before the Claude terminal measures its space, then fit the shell
const layoutTerm1=layoutTerm;
layoutTerm=function(){ shellSync(); const r=layoutTerm1.apply(this,arguments); shellLayout(); shellNRect(); return r; };
const detach1=detach;
detach=function(){ const r=detach1.apply(this,arguments); setTimeout(shellSync,0); return r; };      // a switch from one session to another calls detach, then attach: wait one turn

/* ---- the drag handle above the shell ---- */
(function(){
  let drag=null, raf=0;
  const set=(h,save)=>{ SH.h=Math.round(h); document.body.style.setProperty('--sh',shellH()+'px');
    if(save){ try{ if(SH.h>0) localStorage.setItem('desk-shell-h',String(SH.h)); else localStorage.removeItem('desk-shell-h'); }catch(e){} }
    layoutTerm(); };
  $ssplit.addEventListener('pointerdown',e=>{ if(e.button!==0) return; drag={y:e.clientY,h:shellH()}; try{ $ssplit.setPointerCapture(e.pointerId); }catch(er){} document.body.classList.add('splitting-h'); e.preventDefault(); });
  $ssplit.addEventListener('pointermove',e=>{ if(!drag) return; const h=drag.h-(e.clientY-drag.y); if(raf) return; raf=requestAnimationFrame(()=>{ raf=0; set(h,false); }); });
  const end=e=>{ if(!drag) return; const h=drag.h-(e.clientY-drag.y); drag=null; document.body.classList.remove('splitting-h'); try{ $ssplit.releasePointerCapture(e.pointerId); }catch(er){} set(h,true); };
  $ssplit.addEventListener('pointerup',end); $ssplit.addEventListener('pointercancel',end);
  $ssplit.addEventListener('dblclick',()=>set(0,true));
  $ssplit.addEventListener('keydown',e=>{ if(e.key!=='ArrowUp'&&e.key!=='ArrowDown') return; e.preventDefault(); set(shellH()+(e.key==='ArrowUp'?16:-16),true); });
  window.addEventListener('resize',()=>{ if(shellWanted()) document.body.style.setProperty('--sh',shellH()+'px'); });
})();

/* ---- the Mac app: a second native view over #sbody ---- */
let shNLast='', shNQueued=false;
function shellNRectNow(){
  shNQueued=false; if(!SHNAT||!SH.name||!SH.ws) return;
  const r=$sb.getBoundingClientRect();
  const overlapped=['picker','spanel'].some(id=>{ const el=document.getElementById(id); if(!el||el.hidden) return false; const q=el.getBoundingClientRect(); return q.left<r.right&&q.right>r.left&&q.top<r.bottom&&q.bottom>r.top; });
  const visible=shellWanted()&&!$sw.hidden&&$tm.hidden&&!SH.msg&&r.width>0&&r.height>0&&!overlapped;
  const m={type:'rect',slot:'shell',x:r.left,y:r.top,w:r.width,h:r.height,visible}, sig=JSON.stringify(m);
  if(sig===shNLast) return; shNLast=sig; shPost(m);
}
function shellNRect(){ if(SHNAT&&!shNQueued){ shNQueued=true; requestAnimationFrame(shellNRectNow); } }
if(SHNAT){
  const dn0=window.__deskNative;
  window.__deskNative=function(m){
    if(m&&m.name&&SH.name&&m.name===SH.name){          // a message about the shell's view
      if(m.type==='size') SH.seen=true;
      if(m.type==='termfocus'){ const a=document.activeElement; if(a&&a!==document.body&&a.blur) a.blur(); return; }
      if(m.type==='exit'){ if(m.error) console.warn('desk app: '+m.error); shellClosed(SH.ws); }
      return;       // size: nothing to do, the native view sizes the shell itself
    }
    return dn0.apply(this,arguments);
  };
  if(window.ResizeObserver) new ResizeObserver(shellNRect).observe($sb);
  const mo=new MutationObserver(shellNRect);
  mo.observe($tm,{attributes:true,attributeFilter:['hidden']}); mo.observe($sw,{attributes:true,attributeFilter:['hidden','style']});
  ['picker','spanel'].forEach(id=>{ const el=document.getElementById(id); if(el) mo.observe(el,{attributes:true,attributeFilter:['hidden','style']}); });
  window.addEventListener('resize',shellNRect);
}
