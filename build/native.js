/* ================= native terminal: in the Mac app, the terminal is not drawn by this page =================
   build.py puts this file right after live.js, in the same scope. In a browser nothing here runs.
   In the app (window.webkit.messageHandlers.desk exists) a native view sits over #tbody. The page tells
   the app where #tbody is and which session to show. It sends no command: the app asks the server for it.
   Messages to the app:  attach {name,x,y,w,h,visible}  rect {x,y,w,h,visible}  detach  focus
   Messages from the app (window.__deskNative): size {cols,rows,cellW}  exit {name,code}  key {on}  termfocus {name} */
const NATIVE = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.desk);
if(NATIVE){
  const NB = Object.assign({cellW:7.8, cellH:16, key:true}, window.__DESK_NATIVE||{});
  const post = m => { try{ window.webkit.messageHandlers.desk.postMessage(m); }catch(e){} };
  let lastRect = '', rectQueued = false;

  // The native view covers the page. Hide it while the page draws something over the terminal pane.
  const overlapped = r => ['picker','spanel','apbk','tourov'].some(id=>{
    const el=document.getElementById(id); if(!el||el.hidden) return false;
    const q=el.getBoundingClientRect(); return q.left<r.right&&q.right>r.left&&q.top<r.bottom&&q.bottom>r.top;
  });
  const nRectNow = () => {
    rectQueued=false;
    const r=$tb.getBoundingClientRect();
    const visible = inWork() && !$tp.hidden && $tm.hidden && r.width>0 && r.height>0 && !overlapped(r);
    const m={type:'rect',x:r.left,y:r.top,w:r.width,h:r.height,visible};
    const sig=JSON.stringify(m); if(sig===lastRect) return; lastRect=sig; post(m);
  };
  const nRect = () => { if(!rectQueued){ rectQueued=true; requestAnimationFrame(nRectNow); } };

  // The page is the app's window: it is "focused" when the window is key, even while the native view has the keys.
  document.hasFocus = () => NB.key;

  // Toasts, the sessions list, and the feedback box sit over the right column in the work view (live.css), never over the terminal.

  cellW = () => NB.cellW;

  ensureTerm = function(){
    if(T.term) return;
    T.term={ cols:82, rows:30, focus(){ post({type:'focus'}); }, reset(){}, resize(c,r){ this.cols=c; this.rows=r; } };
  };

  layoutTerm = function(){
    const work=inWork(), p3=in3(); document.body.classList.toggle('work',p3); document.body.classList.toggle('nosess',p3&&!work);
    document.body.classList.toggle('scol-compact',document.documentElement.clientWidth<COMPACT_W); $tp.hidden=!work;
    if(p3) applyGeom(workGeom());
    nRect();
  };

  sendSize = function(){};                 // the native view sizes the terminal itself

  const showMsg0=showMsg, hideMsg0=hideMsg;
  showMsg = function(text,acts){ showMsg0(text,acts); nRectNow(); };
  hideMsg = function(){ hideMsg0(); nRectNow(); };

  const detach0=detach;
  detach = function(quiet){ if(T.name) post({type:'detach'}); return detach0(quiet); };

  // The same logic as ws.onclose in live.js: the terminal's process ended. Is the session gone, or did the link drop?
  async function nClosed(name){
    if(T.name!==name || !T.ws) return; T.ws=null;
    let alive; try{ LIVE=(await api('/api/sessions')).sessions; alive=LIVE.some(x=>x.name===name&&!x.asleep); }
    catch(e){ return showMsg('The desk server is not answering. The session keeps running in tmux.',[['Try again',connect,true]]); }
    if(T.name!==name) return;
    if(alive && T.retry<4){ T.retry++; return setTimeout(()=>{ if(T.name===name&&!T.ws) connect(); },700*T.retry); }
    if(alive) return showMsg('Lost the connection to this session.',[['Reconnect',()=>{ T.retry=0; connect(); },true]]);
    showMsg('This session ended.',[['Resume it',()=>{ const p=proj(T.pid), sid=T.sid; detach(true); openSession(p,{sid}); },true],['Close pane',closePane]]);
    DIRTY=true; softRender();
  }

  connect = function(){
    const name=T.name; if(!name) return;
    T.ws={ readyState:1, send(){}, close(){} };          // stands in for the WebSocket: poll() and attach() test T.ws
    hideMsg(); setTimeout(poll,600);
    const r=$tb.getBoundingClientRect();
    lastRect='';
    post({type:'attach',name,x:r.left,y:r.top,w:r.width,h:r.height,visible:true});
    nRectNow();
  };

  window.__deskNative = function(m){
    if(!m) return;
    if(m.type==='termfocus'){          // a click in the native terminal: the native view has the keys now. Let go of whatever the page had focused.
      const a=document.activeElement; if(a&&a!==document.body&&a.blur) a.blur();
      if(T.name&&T.ws) poll();
      return;
    }
    if(m.type==='key'){ NB.key=!!m.on; if(m.on) poll(); return; }
    if(m.type==='size'){
      if(m.name!==T.name) return;
      if(m.cellW>0 && Math.abs(m.cellW-NB.cellW)>0.005){ NB.cellW=m.cellW; layoutTerm(); }
      T.term.resize(m.cols,m.rows);
      // The native font fits fewer than 82 columns: widen the pane by the missing cells, once.
      if(!USERW && m.cols<82 && T.extra<200){ const g=workGeom(); if(g.want<g.room){ T.extra+=Math.ceil((82-m.cols)*cellW())+1; layoutTerm(); } }
      return;
    }
    if(m.type==='exit'){ if(m.error) console.warn('desk app: '+m.error); nClosed(m.name); }
  };

  if(window.ResizeObserver) new ResizeObserver(nRect).observe($tb);
  const mo=new MutationObserver(nRect);
  mo.observe($tm,{attributes:true,attributeFilter:['hidden']});
  mo.observe($tp,{attributes:true,attributeFilter:['hidden','style']});
  window.__deskNRect=nRect;          // addproject.js and tour.js tell the app when their overlay shows or hides
  ['picker','spanel'].forEach(id=>{ const el=document.getElementById(id); if(el) mo.observe(el,{attributes:true,attributeFilter:['hidden','style']}); });
  window.addEventListener('resize',nRect);
  document.body.classList.add('native');
}
