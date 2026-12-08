/* ================= tour.js: the first-run tours, in blue callouts =================
   Two tours: "home" (the first time home shows) and "project" (the first time a project or thread page opens). Each step is a blue bubble with an arrow, a soft ring around
   its target, "Step N of M", Back, Next, and "Skip tour". Esc skips. A step whose target is not on screen (a narrow window, no session open) is left out.
   Which tours the user has seen is kept by the server (STATE/tour.json, GET and POST /api/tour), so the browser and the Mac app agree. "Reset edits" does not clear it.
   The "?" button (home header, and the bar of the work view) starts the tour of the current view again. build.py puts this file after addproject.js and hints.js. */
const TOUR={ready:false,seen:{home:true,project:true},active:null,i:0,steps:[],timer:0};
const tourEl=sel=>{ let n=null; try{ n=document.querySelector(sel); }catch(e){} if(!n) return null; const r=n.getBoundingClientRect(); return r.width>0&&r.height>0&&n.getClientRects().length?n:null; };
function tourSteps(kind){
  if(kind==='home') return [
    {sel:'#nsbtn',head:'Quick session',text:'Starts a Claude session at once, with no project. It runs in Scratch.'},
    {sel:'#homeedit',head:'Add project and Add area',text:'A project is a folder on your Mac. Add one here, or use Add area to make a group for projects.'},
    {sel:'.card[data-open="agent-desk"]',head:'The Other area',text:'“Agent Desk” is the app’s own code. Open a session there to change your desk.'},
    {sel:'.card[data-open="scratch"]',head:'Scratch',text:'A plain folder for quick questions. Quick session uses it.'},
    {sel:'#sbtn',head:'Sessions',text:'Lists every Claude session that is on, and tells you when one needs you.'},
  ];
  const work=inWork();
  const s=[
    {sel:work?'#termpane':'#npad',head:'The terminal',text:work?'Claude Code runs here, in this project’s folder. That is a session.':'A session is Claude Code running in this project’s folder. New session starts one.',place:'right'},
    {sel:'.proj-view .th-title',head:S.sel==='overview'?'The overview':'The thread',text:S.sel==='overview'?'The overview of the project. Make a thread for each piece of work.':'A thread is one piece of work. The circle is its status: click it to change it. Click the title to rename it.'},
    {sel:'#tasks',head:'Tasks',text:'Small to-dos for this thread. Claude can add and tick them too.'},
    {sel:'.sn-state',head:'Where it stands',text:'One line on the state of the work. Write it when you stop, so you can pick up later.'},
    {sel:'.sn-tabs',head:'My notes and Claude’s notes',text:'My notes are yours alone. Claude’s notes are what Claude wrote with agentdesk note.'},
    {sel:'#scol',head:'The sessions column',text:'New session starts Claude in this thread. Click a row to open or resume it. Right-click a row for more.',place:'left'},
  ];
  if(work) s.push(
    {sel:'#twave',head:'Wave: done for now',text:'Claude stops, the transcript is kept, and the session greys out. Click it in the column to resume.',place:'bottom'},
    {sel:'#tmin',head:'Minimize and close',text:'Minimize hides the pane while Claude keeps running. Close ends the session.',place:'bottom'},
    {sel:'#tkeep',head:'Sleep',text:`A session that is idle for ${SLEEPMIN} minutes goes to sleep. Click it later to resume. Keep awake stops that.`,place:'bottom'});
  else s.push({sel:'#npad',head:'When a session is open',text:`Three buttons appear above it. Wave means done for now: Claude stops and the transcript is kept. Minimize hides the pane. Close ends the session. A session idle for ${SLEEPMIN} minutes sleeps, and wakes when you click it.`,place:'right'});
  return s;
}
function tourMake(kind){
  const all=tourSteps(kind); return all.filter(st=>{ const n=tourEl(st.sel); if(n) n.scrollIntoView({block:'nearest',inline:'nearest'}); return !!n; });
}
(function(){
  const o=document.createElement('div'); o.id='tourov'; o.hidden=true;
  o.innerHTML='<div id="tourring"></div><div id="tourbub" role="dialog" aria-live="polite" aria-labelledby="tourh"><div id="tourarrow"></div><div class="tr-n" id="tourn"></div><div class="tr-h" id="tourh"></div><div class="tr-t" id="tourt"></div><div class="tr-b"><button class="tr-skip" id="tourskip">Skip tour</button><span class="tr-sp"></span><button class="tr-btn" id="tourback">Back</button><button class="tr-btn tr-go" id="tournext">Next</button></div></div>';
  document.body.appendChild(o);
  new MutationObserver(()=>{ if(window.__deskNRect) window.__deskNRect(); }).observe(o,{attributes:true,attributeFilter:['hidden']});          // native.js: hide the native terminal under the tour
})();
function tourPlace(){
  if(!TOUR.active) return;
  const st=TOUR.steps[TOUR.i], n=tourEl(st.sel), bub=document.getElementById('tourbub'), ring=document.getElementById('tourring'), arrow=document.getElementById('tourarrow');
  if(!n){ return tourMove(1,true); }
  const r=n.getBoundingClientRect(), pad=5, vw=document.documentElement.clientWidth, vh=document.documentElement.clientHeight, G=14, M=10;
  Object.assign(ring.style,{left:(r.left-pad)+'px',top:(r.top-pad)+'px',width:(r.width+2*pad)+'px',height:(r.height+2*pad)+'px'});
  bub.style.left='0px'; bub.style.top='0px'; const bw=bub.offsetWidth, bh=bub.offsetHeight;
  const room={bottom:vh-r.bottom-G-M,top:r.top-G-M,right:vw-r.right-G-M,left:r.left-G-M};
  const fits={bottom:room.bottom>=bh,top:room.top>=bh,right:room.right>=bw,left:room.left>=bw};
  let side=[st.place,'bottom','top','right','left'].find(s=>s&&fits[s]);
  if(!side) side=Object.keys(room).sort((a,b)=>room[b]-room[a])[0];
  let x,y;
  if(side==='bottom'||side==='top'){ x=r.left+r.width/2-bw/2; y=side==='bottom'?r.bottom+G:r.top-G-bh; }
  else { y=r.top+r.height/2-bh/2; x=side==='right'?r.right+G:r.left-G-bw; }
  // a large target (a whole column): the bubble sits inside it, near the middle, when no side has room
  if(!fits[side]&&room[side]<bw*0.5){ x=r.left+r.width/2-bw/2; y=r.top+Math.min(r.height/3,120); side='inside'; }
  x=Math.max(M,Math.min(x,vw-bw-M)); y=Math.max(M,Math.min(y,vh-bh-M));
  bub.style.left=Math.round(x)+'px'; bub.style.top=Math.round(y)+'px';
  arrow.className=side; arrow.style.cssText='';
  if(side==='bottom'||side==='top') arrow.style.left=Math.max(16,Math.min(bw-16,r.left+r.width/2-x))+'px';
  else if(side==='left'||side==='right') arrow.style.top=Math.max(16,Math.min(bh-16,r.top+r.height/2-y))+'px';
}
function tourShow(){
  const st=TOUR.steps[TOUR.i], n=tourEl(st.sel); if(n) n.scrollIntoView({block:'nearest',inline:'nearest'});
  document.getElementById('tourn').textContent=`Step ${TOUR.i+1} of ${TOUR.steps.length}`;
  document.getElementById('tourh').textContent=st.head||''; document.getElementById('tourt').textContent=st.text;
  document.getElementById('tourback').disabled=TOUR.i===0;
  document.getElementById('tournext').textContent=TOUR.i===TOUR.steps.length-1?'Done':'Next';
  tourPlace();
  const nx=document.getElementById('tournext'); if(document.activeElement!==nx) nx.focus({preventScroll:true});
}
function tourMove(d,auto){
  if(!TOUR.active) return;
  let j=TOUR.i+d;
  if(auto){ TOUR.steps.splice(TOUR.i,1); if(!TOUR.steps.length) return tourEnd(); j=Math.min(TOUR.i,TOUR.steps.length-1); if(d<0) j=Math.max(0,TOUR.i-1); }
  if(j<0) return; if(j>=TOUR.steps.length) return tourEnd();
  TOUR.i=j; tourShow();
}
function tourEnd(){
  const k=TOUR.active; TOUR.active=null; clearTimeout(TOUR.timer);
  document.getElementById('tourov').hidden=true; document.body.classList.remove('touring');
  if(k){ TOUR.seen[k]=true; sfetch('POST','/api/tour',{tour:k,seen:true}).catch(()=>{}); }
}
function tourStart(kind){
  if(TOUR.active||AP.open) return false;
  if(kind==='home'&&S.view!=='home') return false;
  if(kind==='project'&&!in3()) return false;
  if(S.homeEdit&&kind==='home'){ S.homeEdit=false; render(); }
  if(typeof PANEL!=='undefined'&&PANEL) setPanel(false);
  const steps=tourMake(kind); if(!steps.length){ TOUR.seen[kind]=true; return false; }
  TOUR.active=kind; TOUR.steps=steps; TOUR.i=0; document.body.classList.add('touring');
  document.getElementById('tourov').hidden=false; tourShow(); return true;
}
function tourMaybe(){          // after a render: start the tour of this view when it has not been seen
  if(!TOUR.ready||TOUR.active||AP.open) return;
  const kind=S.view==='home'?'home':in3()?'project':null; if(!kind||TOUR.seen[kind]) return;
  clearTimeout(TOUR.timer);
  TOUR.timer=setTimeout(()=>{ const k=S.view==='home'?'home':in3()?'project':null; if(k===kind&&!TOUR.seen[kind]&&!document.getElementById('toast').classList.contains('act')) tourStart(kind); },700);
}
const _renderTour=render;
render=function(){
  _renderTour.apply(this,arguments);
  if(TOUR.active){ const k=S.view==='home'?'home':in3()?'project':null; if(k!==TOUR.active) return tourEnd(); requestAnimationFrame(tourPlace); }
  else tourMaybe();
};
window.addEventListener('resize',()=>{ if(TOUR.active) tourPlace(); });
document.addEventListener('click',e=>{
  const t=e.target; if(!t.closest) return;
  if(t.closest('#tourov')){
    e.stopPropagation(); e.preventDefault();
    if(t.closest('#tourskip')) tourEnd();
    else if(t.closest('#tournext')) tourMove(1);
    else if(t.closest('#tourback')) tourMove(-1);
    return;
  }
  if(t.closest('#tourbtn,#tourbtn2')){ e.stopPropagation(); e.preventDefault(); if(TOUR.active) return; tourStart(S.view==='home'?'home':in3()?'project':'home'); return; }
  if(TOUR.active){ e.stopPropagation(); e.preventDefault(); }          // the page behind the tour waits
},true);
document.addEventListener('keydown',e=>{
  if(!TOUR.active) return;
  if(e.key==='Escape'){ e.preventDefault(); e.stopImmediatePropagation(); tourEnd(); return; }
  if(e.key==='ArrowRight'){ e.preventDefault(); e.stopImmediatePropagation(); tourMove(1); return; }
  if(e.key==='ArrowLeft'){ e.preventDefault(); e.stopImmediatePropagation(); tourMove(-1); return; }
  if(e.metaKey||e.ctrlKey||e.altKey) return;          // the shortcuts of the browser and the app still work
  if(e.key==='Tab'){
    const f=[...document.querySelectorAll('#tourbub button')].filter(x=>!x.disabled), a=document.activeElement, i=f.indexOf(a);
    e.preventDefault(); e.stopImmediatePropagation();
    f[(i+(e.shiftKey?-1:1)+f.length)%f.length].focus(); return;
  }
  if(e.key==='Enter'&&!(e.target.closest&&e.target.closest('#tourbub'))){ e.preventDefault(); e.stopImmediatePropagation(); tourMove(1); return; }
  if(e.key==='Enter') return;          // Enter on a button of the bubble presses it
  e.stopImmediatePropagation(); e.preventDefault();          // other keys wait, except the shortcuts of the browser
},true);
sfetch('GET','/api/tour').then(r=>{ if(r.ok&&r.j&&typeof r.j==='object'){ TOUR.seen={home:!!r.j.home,project:!!r.j.project}; TOUR.ready=true; tourMaybe(); } }).catch(()=>{});
window.__deskTour={TOUR,start:tourStart};          // for tests
