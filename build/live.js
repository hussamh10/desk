
/* ================= live sessions: the terminal pane and real session state ================= */
let VIEW0=null; try{ VIEW0=sessionStorage.getItem('desk-view'); }catch(e){}      // the view this tab had before a reload, read before any early render can overwrite it (build.py restores it)
const T={name:null,pid:null,sid:null,term:null,fit:null,ws:null,retry:0,extra:0};
let LIVE=[], LIVESIG='', DIRTY=false, TACT={}, ASKFN=null;
const $tp=document.getElementById('termpane'), $tb=document.getElementById('tbody'), $tm=document.getElementById('tmsg');
const ENC=new TextEncoder();
const TERMFONT='"Iosevka Term", Menlo, monospace';      // Terminal font
const REALID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function api(path,body){
  const r=await fetch(path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Desk':'1'}:{},body:body?JSON.stringify(body):undefined});
  let j={}; try{ j=await r.json(); }catch(e){}
  if(typeof j.sleep_min==='number') SLEEPMIN=j.sleep_min;
  if(!r.ok) throw Object.assign(new Error(j.error||(r.status===401?'Not signed in. Run agentdesk again.':'The desk server answered '+r.status)),{status:r.status,j});
  return j;
}
function ask(msg,label,fn){            // a toast with one action
  const el=document.getElementById('toast'); UNDO=null; ASKFN=fn;
  el.innerHTML=`${esc(msg)}<button class="undo" id="askbtn">${esc(label)}</button>`;
  el.classList.add('on','act'); clearTimeout(tt); tt=setTimeout(()=>{ el.classList.remove('on','act'); ASKFN=null; },9000);
}
let RECENT=[], RECENTOPEN=false;      // RECENT: the server's "recent" list (ended, waved, or asleep in the last 7 days, resumable). RECENTOPEN: the Recent group is expanded. It starts collapsed.
let AGY_OK=true;         // false when the agy program is not installed: the Antigravity button is hidden (Agent Desk)
let AGYS=new Set();      // the desk ids of the sessions that run Antigravity (agy), from /api/sessions. Every other session runs Claude. Added 2026-11-30.
const isAgy = sid => AGYS.has(sid);
const engName = sid => isAgy(sid)?'Antigravity':'Claude';
let SLEEPMIN=30, PANEL=false, PANELSIG='', WAVED={};          // WAVED: session id -> epoch the user waved goodbye (the server keeps it)
try{ PANEL=sessionStorage.getItem('desk-panel')==='1'; }catch(e){}
// A live row has asleep:false. A slept session is a row with asleep:true, state:'asleep', and last = its state before it slept.
const liveOf = sid => LIVE.find(x=>x.sid===sid&&!x.asleep);          // on: tmux holds it
const sleepOf = sid => LIVE.find(x=>x.sid===sid&&x.asleep);          // asleep: ended by the sweeper, transcript kept
const kind = st => st==='run'?'run':(st==='ask'||st==='turn')?'need':'idle';
// The one state to show for a row: ask, turn, run, idle, or asleep. A slept session that had an unseen finished turn stays "turn".
const effState = x => x.asleep ? (x.last==='turn'?'turn':'asleep') : x.state;
const SLABEL={ask:'Asks permission',turn:'Finished its turn',run:'Working',idle:'Idle',asleep:'Asleep'};
const SORDER={ask:0,turn:1,run:2,idle:3,asleep:4};
// Marks for the five states. The page's blue and yellow only. "turn" is a soft yellow ring with a check,
// so it does not read as the solid blue check of a finished thread.
const SYM={
  turn:s=>`<svg width="${s}" height="${s}" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7.4" fill="#FFF8D6" stroke="#FFD400" stroke-width="1.8"/><path d="M5.8 9.3l2.2 2.2 4.2-4.7" fill="none" stroke="#8A6D00" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  idle:s=>`<svg width="${s}" height="${s}" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="3.6" fill="#1A7CF9"/></svg>`,
  asleep:s=>`<svg width="${s}" height="${s}" viewBox="0 0 18 18" aria-hidden="true"><path d="M11.9 3.4A5.9 5.9 0 1 0 14.6 12.6 5.1 5.1 0 0 1 11.9 3.4z" fill="none" stroke="#AEAEB2" stroke-width="1.5" stroke-linejoin="round"/></svg>`
};
function symOf(st,s){ s=s||16; return st==='ask'?mark0({status:'open',live:'need'},s):st==='run'?mark0({status:'open',live:'run'},s):SYM[st](s); }
const agoS = t => { if(!t) return ''; const s=Math.max(0,Date.now()/1000-t); return s<60?'now':s<3600?Math.floor(s/60)+'m':s<86400?Math.floor(s/3600)+'h':Math.floor(s/86400)+'d'; };
// A session row in a thread or in the overview: on (blue icon), working or needs you (their marks), asleep (moon), off (grey icon).
function sessMark(s){
  const l=liveOf(s[2]), z=sleepOf(s[2]);
  if(l) return l.state==='idle' ? `<span class="sopen" title="On: ${engName(s[2])} is open and waiting">${ICON.sess}</span>` : `<span title="${esc(l.state==='run'?'Working':l.state==='turn'?'Finished its turn, not seen yet':'Asks permission')}">${symOf(l.state,16)}</span>`;
  if(z) return `<span class="szz" title="${z.last==='turn'?'Asleep. It had finished its turn, and you have not seen it. Click to resume.':'Asleep: it was idle, so the desk ended it. Click to resume.'}">${z.last==='turn'?SYM.turn(16):SYM.asleep(16)}</span>`;
  return `<span title="Off: not running">${ICON.sess}</span>`;
}
function whereIs(p,sid){ const t=p.threads.find(t=>t.sessions.some(s=>s[2]===sid)); return t?t.id:'loose'; }
function sessRowOf(p,sid){ for(const t of p.threads){ const s=t.sessions.find(s=>s[2]===sid); if(s) return [s,t]; } return [p.unfiled.find(s=>s[2]===sid)||null,null]; }

// What is on: the number of sessions that tmux holds (on) and of slept ones (asleep), for each thread and each project.
// Whose turn it is (needs you, working, a job) is not worked out for threads or projects (removed 2026-11-23).
function applyLive(){
  D.projects.forEach(p=>{
    p.threads.forEach(t=>{
      t.on = t.sessions.filter(s=>liveOf(s[2])).length;             // sessions that are on in this thread
      t.zz = t.sessions.filter(s=>sleepOf(s[2])).length;            // sessions that are asleep
    });
    p._on = LIVE.filter(x=>!x.asleep&&x.pid===p.id).length;         // sessions that are on in this project
    p._zz = LIVE.filter(x=>x.asleep&&x.pid===p.id).length;
  });
}

/* ---- layout ---- */
const inWork = () => !!T.name && S.view==='project' && S.pid===T.pid;            // a session is open: the terminal shows
const in3 = () => S.view==='project' && !!proj(S.pid);                          // the three-column layout: with a session open (terminal on the left) or without (the notepad on the left)
const COMPACT_W = 1000;                                                         // under this window width the sessions column is an icon strip (cols.js)
const sideW = () => document.documentElement.clientWidth<COMPACT_W ? WG.SWC : WG.SW;
function cellW(){
  try{ const w=T.term._core._renderService.dimensions.css.cell.width; if(w>0) return w; }catch(e){}
  const c=document.createElement('canvas').getContext('2d'); c.font='17px '+TERMFONT; return c.measureText('W'.repeat(40)).width/40;
}
/* The work view, left to right: the terminal pane (full window height), the text pane, and a thin column of the thread's sessions.
   workGeom() says where each goes. native.js uses it too. M is the window margin, GAP the space between the parts, SW the width of the sessions column.
   The width of the terminal is 82 columns by default. The drag handle between the terminal and the text pane sets it by hand (USERW, in px,
   kept in localStorage 'desk-split'). With a width set by hand the terminal has as many columns as fit. */
const WG={M:10, GAP:12, NMIN:360, NMAX:1000, CHROME:26, COLS:82, SW:204, SWC:44, TMIN:320};
let USERW=0; try{ USERW=Math.max(0,+localStorage.getItem('desk-split')||0); }catch(e){}
function workGeom(){
  const vw=document.documentElement.clientWidth, side=sideW()+WG.GAP, room=vw-WG.M*2-WG.GAP-WG.NMIN-side;
  const want=USERW>0?USERW:Math.ceil(WG.COLS*cellW())+WG.CHROME+1+T.extra;      // width that holds 82 columns, or the width set by hand
  const tw=Math.max(WG.TMIN,Math.min(want,room));
  const nw=Math.max(WG.NMIN,Math.min(WG.NMAX,vw-WG.M*2-WG.GAP-side-tw));
  const rl=WG.M+tw+WG.GAP;
  return {tw,nw,room,want,left:WG.M,rl,sl:rl+nw+WG.GAP};
}
function applyGeom(g){
  const st=document.body.style; st.setProperty('--wl',g.left+'px'); st.setProperty('--tw',g.tw+'px'); st.setProperty('--nw',g.nw+'px'); st.setProperty('--rl',g.rl+'px');
  st.setProperty('--sl',g.sl+'px'); st.setProperty('--sw',sideW()+'px');
  $tp.style.left=g.left+'px'; $tp.style.width=g.tw+'px';
}
function layoutTerm(again){
  const work=inWork(), p3=in3(); document.body.classList.toggle('work',p3); document.body.classList.toggle('nosess',p3&&!work);
  document.body.classList.toggle('scol-compact',document.documentElement.clientWidth<COMPACT_W); $tp.hidden=!work; if(!p3) return;
  const g=workGeom(); applyGeom(g);
  if(!work||!T.term) return;
  const d=T.fit.proposeDimensions(); if(!d||!d.cols||!d.rows) return;
  if(!USERW && d.cols<WG.COLS && g.tw<g.room && !again){ T.extra+=Math.ceil((WG.COLS-d.cols)*cellW())+1; return layoutTerm(true); }
  const cols=USERW?Math.max(20,d.cols):Math.min(WG.COLS,d.cols), rows=d.rows;      // by hand: as many columns as fit
  if(cols!==T.term.cols||rows!==T.term.rows) T.term.resize(cols,rows);
  sendSize();
}
/* ---- the sessions list: header button, panel, and the list at the top of home ---- */
// The active list: only sessions that are on (tmux holds them): run, ask, turn, idle. Asleep, off, and waved sessions are not in it;
// they stay in their thread's sessions column. Needs-you first, then working, idle.
function liveRows(){
  return LIVE.filter(x=>!x.asleep).map(x=>{ const p=proj(x.pid), [s,t]=p?sessRowOf(p,x.sid):[null,null], st=effState(x);
      return {x,p,s,t,st,k:x.asleep?'asleep':x.state}; })
    .sort((a,b)=>SORDER[a.st]-SORDER[b.st] || (b.x.since||0)-(a.x.since||0));
}
function sessTxt(r){      // line texts of one row
  const proj_=r.p?r.p.name:'Project not on the desk', thr=r.t?(r.t.name||'Untitled thread'):'No thread';
  const title=r.s?r.s[0]:(r.x.title||('Session from '+agoS(r.x.created)+' ago'));
  let lab=SLABEL[r.st]+(r.x.asleep&&r.st==='turn'?', asleep':''), age=agoS(r.x.since);
  return {proj_,thr,title,lab:lab+(age?' · '+age:'')+(isAgy(r.x.sid)?' · agy':'')};
}
function sessAgg(){       // the header button: yellow if any needs you, else blue if any works, else plain
  const sts=LIVE.filter(x=>!x.asleep).map(effState);
  return sts.includes('ask')||sts.includes('turn') ? 'need' : sts.includes('run') ? 'run' : 'plain';
}
// "Active" = on: tmux holds the Claude process, so it uses energy. Asleep, waved, and ended sessions are not active.
const activeN = () => LIVE.filter(x=>!x.asleep).length;
// "Recent": sessions that ended, were waved, or went to sleep in the last 7 days, and that can be resumed (the server checks the transcript; at most 10).
// The server lists them; the page finds the project and the title from its own rows.
function recentRows(){
  const on=new Set(LIVE.filter(x=>!x.asleep).map(x=>x.sid));
  return RECENT.filter(r=>!on.has(r.sid)).map(r=>{
    const p=(r.pid&&proj(r.pid))||D.projects.find(q=>sessRowOf(q,r.sid)[0]); if(!p) return null;
    const [s,t]=sessRowOf(p,r.sid);
    return {r,p,s,t,title:(s&&s[0])||r.title||'Session'};
  }).filter(Boolean);
}
const recentLab = r => { const a=agoS(r.at); return ({waved:'Waved',asleep:'Asleep',ended:'Ended'}[r.why]||'Ended')+' '+(a==='now'?'just now':a+' ago'); };
function recentHtml(home){
  const rows=recentRows(); if(!rows.length) return '';
  const tog=`<button class="rc-tog toggle ${RECENTOPEN?'open':''}" data-rctog="1" aria-expanded="${RECENTOPEN}" title="Sessions that ended, were waved, or went to sleep in the last 7 days. Click one to resume it.">${ICON.chev}<span class="rc-t">Recent</span><span class="sp-n">${rows.length}</span></button>`;
  if(!RECENTOPEN) return `<div class="rc-grp">${tog}</div>`;
  const nm=r=>({proj_:r.p.name||'Untitled project',thr:r.t?(r.t.name||'Untitled thread'):'No thread'});
  const row=r=>{ const n=nm(r); return `<button class="srw rc" data-recent="${esc(r.r.sid)}" title="Resume this session">${ICON.sess}<span class="srt"><span class="srp">${esc(n.proj_)}<span class="srh"> · ${esc(n.thr)}</span></span><span class="srs">${esc(r.title)}</span><span class="srl">${esc(recentLab(r.r))}</span></span></button>`; };
  return `<div class="rc-grp">${tog}`+(home?`<ul>${rows.map(r=>`<li>${row(r)}</li>`).join('')}</ul>`:`<div class="sp-list">${rows.map(row).join('')}</div>`)+'</div>';
}
function resumeRecent(sid){
  const row=recentRows().find(x=>x.r.sid===sid); if(!row) return;
  const p=row.p, w=whereIs(p,sid); openProject(p.id, w==='loose'?null:w);
  openSession(p,{sid});
}
function drawPanel(){
  const el=document.getElementById('spanel'); if(!el) return; el.hidden=!PANEL;
  document.getElementById('sbtn').classList.toggle('open',PANEL); document.getElementById('sbtn').setAttribute('aria-expanded',PANEL);
  if(!PANEL) return;
  const rows=liveRows();
  const html=`<div class="sp-head"><span class="sp-t">Sessions</span><span class="sp-n" title="Active: sessions that are on, so Claude is running in them. Asleep and waved sessions are not counted.">${rows.length} active</span><span class="sp-sp"></span><button class="rbtn sp-x" id="sclose" aria-label="Close the sessions list">${X.x}</button></div>`
    +(rows.length?`<div class="sp-list">${rows.map(r=>{ const t=sessTxt(r);
        return `<button class="srw ${r.st} ${T.name===r.x.name?'cur':''}" data-live="${r.x.name}" title="${esc(r.x.asleep?'Click to resume this session':'Open this session')}">${symOf(r.st,18)}
          <span class="srt"><span class="srp">${esc(t.proj_)}<span class="srh"> · ${esc(t.thr)}</span></span><span class="srs">${esc(t.title)}</span><span class="srl ${r.st}">${esc(t.lab)}</span></span></button>`; }).join('')}</div>`
      :'<p class="sp-empty">No active sessions</p>')
    +recentHtml(false)
    +`<p class="sp-foot">The list above holds only sessions that are on. A session that slept${SLEEPMIN?' (after '+SLEEPMIN+' min idle)':''}, ended, or was waved is under Recent for 7 days, and stays in the sessions column of its thread. Click it to resume.</p>`;
  if(html!==PANELSIG){ PANELSIG=html; el.innerHTML=html; }
}
function setPanel(on){ PANEL=!!on; try{ sessionStorage.setItem('desk-panel',PANEL?'1':'0'); }catch(e){} PANELSIG=''; drawPanel(); }
function drawLive(){
  const rows=LIVE, agg=sessAgg(), on=rows.filter(x=>!x.asleep).length, n=on, nd=rows.filter(x=>!x.asleep&&(effState(x)==='ask'||effState(x)==='turn')).length;
  const slot=document.getElementById('liveslot'), hold=document.activeElement===document.getElementById('sbtn');
  slot.innerHTML=`<button class="sbtn ${agg}" id="sbtn" aria-haspopup="dialog" aria-expanded="${PANEL}" title="${on} session${on===1?' is':'s are'} on, so Claude runs in ${on===1?'it':'them'}. Click for the list.">${agg==='need'?mark0({status:'open',live:'need'},14):agg==='run'?mark0({status:'open',live:'run'},14):ICON.sess}<span>Sessions</span><span class="scnt">${n}<span class="scw"> active</span></span></button>${nd?`<span class="nd" title="${nd} session${nd>1?'s need':' needs'} you">${nd} need you</span>`:''}`;
  if(hold) document.getElementById('sbtn').focus();
  document.getElementById('sbtn').classList.toggle('open',PANEL);
  drawPanel(); homeList();
}
// Small additions to what the page drew: session rows (asleep tag), thread rows and the rail (on dot), home cards (on count), home list.
function decorate(p){
  document.querySelectorAll('.sess li[data-sfrom]').forEach(li=>{
    if(!p) return; const from=li.dataset.sfrom, k=+li.dataset.sidx, th=from==='loose'?null:p.threads.find(x=>x.id===from);
    const s=(from==='loose'?p.unfiled:(th||{sessions:[]}).sessions)[k]; if(!s) return;
    const st=liveOf(s[2])?'on':sleepOf(s[2])?'asleep':'off'; li.dataset.son=st;
    if(st==='asleep'){ const nm=li.querySelector('.nm'); if(nm&&!li.querySelector('.ztag')) nm.insertAdjacentHTML('afterend','<span class="ztag">asleep</span>'); }
  });
  if(p) document.querySelectorAll('[data-sel]').forEach(b=>{
    const t=p.threads.find(x=>x.id===b.dataset.sel); if(!t||finished(t)) return;
    // a session that is on: a blue dot on the thread's mark. Only asleep sessions: a grey ring.
    if(t.on) b.classList.add('hason'); else if(t.zz) b.classList.add('haszz');
    const sub=[t.on?t.on+' on':'',t.zz?t.zz+' asleep':''].filter(Boolean).join(', ');
    if(sub) b.title=(b.title?b.title+' · ':'')+sub;
  });
  document.querySelectorAll('.card[data-open]').forEach(c=>{
    const q=proj(c.dataset.open); if(!q||!q._on) return; const pill=c.querySelector('.pill.quiet'); if(!pill) return;
    pill.insertAdjacentHTML('beforeend',`<span class="pon" title="${q._on} on${q._zz?', '+q._zz+' asleep':''}"><i class="dot on"></i>${q._on} on</span>`);
  });
}
// The top of home: two columns. Left: the active sessions (only those that are on). Right: "Working on", the threads of every project whose status
// is Active, then Long running, then Running (workingThreads, status.js).
function homeList(){
  if(S.view!=='home'||S.homeEdit) return; const main=document.querySelector('main.home'); if(!main) return;
  const rows=liveRows(), work=workingThreads();
  const old=main.querySelector('.today'); if(old) old.remove();                  // these columns replace "Needs you"
  const need=rows.filter(r=>r.st==='ask'||r.st==='turn').length, agg=sessAgg();
  const left=`<div class="tc-col" id="tc-active"><h1 class="h-today">${agg==='need'?mark0({live:'need',status:'open'},24):agg==='run'?mark0({live:'run',status:'open'},24):ICON.sess}Active sessions <span class="age" title="Active: sessions that are on, so Claude is running in them. Asleep and waved sessions are not counted.">${rows.length} active</span>${need?` <span class="yel">${need} need you</span>`:''}</h1>`
    +(rows.length?`<ul>${rows.map(r=>{ const t=sessTxt(r);
      return `<li><button class="trow srw ${r.st}" data-live="${r.x.name}">${symOf(r.st,18)}<span class="proj">${esc(t.proj_)}</span><span class="tn">${esc(t.thr)}</span><span class="msg">${esc(t.title)}</span><span class="srl ${r.st}">${esc(t.lab)}</span></button></li>`; }).join('')}</ul>`
      :'<p class="tc-empty">No active sessions.</p>')+recentHtml(true)+'</div>';
  const right=`<div class="tc-col" id="tc-working"><h1 class="h-today">${ACTIVEMARK(24)}Working on <span class="age">${work.length}</span></h1>`
    +(work.length?`<ul>${work.map(([p,t])=>{ const k=TASKC[p.id+'/'+t.id]; return `<li><button class="trow" data-open="${esc(p.id)}" data-thread="${esc(t.id)}">${cmark(p,t,18)}<span class="proj">${esc(p.name||'Untitled project')}</span><span class="tn">${esc(t.name||'Untitled thread')}</span>${k?`<span class="tl-tk" title="${k[0]} of ${k[1]} tasks done">${k[0]}/${k[1]}</span>`:''}${t.state?`<span class="msg">${esc(t.state)}</span>`:''}</button></li>`; }).join('')}</ul>`
      :'<p class="tc-empty">Nothing here. Set a thread to Active, Running, or Long running and it shows here.</p>')+'</div>';
  // Idempotent: drawLive() calls this on every poll too, so a render that missed the list (seen once in testing, cause not found) heals within 3 s.
  const html=`<section class="topcols">${left}${right}</section>`, cur=main.querySelector('.topcols');
  if(cur&&HOMESIG===html) return;
  if(cur) cur.remove();
  HOMESIG=html; main.insertAdjacentHTML('afterbegin',html);
}
let HOMESIG='';
function drawHead(){
  if(!T.name) return; const p=proj(T.pid); if(!p) return;
  const [s,t]=sessRowOf(p,T.sid), l=liveOf(T.sid);
  const wp=document.getElementById('wproj'); if(wp) wp.textContent=p.name||'Untitled project';
  document.getElementById('tmark').innerHTML=mark0({status:'open',live:l?kind(l.state):'idle'},14);
  // the slim line above the terminal: project > thread > session title. The title is editable in place (cols.js saves it).
  const ttl=document.getElementById('ttitle'), v=s?s[0]:'Session';
  if(document.activeElement!==ttl&&ttl.textContent!==v) ttl.textContent=v;
  const pj=document.getElementById('tproj'); pj.textContent=p.name||'Untitled project';
  document.getElementById('tsub').textContent=t?(t.name||'Untitled thread'):'No thread';
  const kb=document.getElementById('tkeep');
  if(kb){ kb.hidden=!SLEEPMIN; kb.classList.toggle('on',!!(l&&l.keep)); kb.setAttribute('aria-pressed',!!(l&&l.keep));
    kb.title=l&&l.keep?'Sleep is off for this session. Click to let it sleep again.':`Sleeps after ${SLEEPMIN} min idle. Click to keep it awake.`; }
}
const render0=render;
const $wt=()=>document.getElementById('wtop'), WSCROLL={key:'',top:0};
render=function(){
  if(T.name && !(S.view==='project'&&S.pid===T.pid)) detach();
  applyLive();
  const sv=document.querySelector('.proj-view'), svTop=sv&&WSCROLL.key===S.pid+'|'+S.sel?sv.scrollTop:0;      // the right column keeps its scroll position while the same thread is shown
  const keep=$wt(); if(keep&&keep.parentNode!==document.body) document.body.appendChild(keep);      // render0 replaces #app: park the bar first
  render0();
  const work=in3(); document.body.classList.toggle('work',work); document.body.classList.toggle('ovw',work&&S.sel==='overview');
  const slot=document.getElementById('liveslot'), host=work?document.getElementById('scfoot'):null;
  if(host){ if(slot.parentNode!==host) host.appendChild(slot); }                                   // the Sessions button: in the bar in the work view, else in the header
  else if(slot.parentNode.id==='scfoot'){ const home=document.getElementById('homeslot'); if(home) home.before(slot); }
  if(work){ const pv=document.querySelector('.proj-view'); if(pv&&keep) pv.prepend(keep); }
  WSCROLL.key=S.pid+'|'+S.sel; WSCROLL.top=svTop;
  decorate(S.view==='project'?proj(S.pid):null); homeList();
  drawLive(); drawHead(); layoutTerm();
};
(function(){      // header: the sessions button sits at the right, beside the panel it opens; the pane gets a Keep awake button
  const slot=document.getElementById('liveslot'), home=document.getElementById('homeslot'); if(slot&&home) home.before(slot);
  const pn=document.createElement('div'); pn.id='spanel'; pn.hidden=true; pn.setAttribute('role','dialog'); pn.setAttribute('aria-label','Sessions'); document.body.appendChild(pn);
  // The work view's top of the right column: a bar (Home, Feedback, Sessions; the session's title and its three controls), (the thread switcher is gone: the sessions column at the far right holds Overview, the sessions, and the pinned threads).
  // The pane's own title row moves here, so the terminal gets every row. Its ids, and so its handlers, stay.
  const wt=document.createElement('div'); wt.id='wtop';
  wt.innerHTML=`<div id="wbar"><div class="wrow"><button class="textbtn wback" id="wbackbtn" title="Back to the previous view" aria-label="Back">${ICON.back}<span>Back</span></button><button class="textbtn wback" id="whome" title="Go to the home page. The session keeps running." aria-label="Home"><svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 7.6L8 3l5.5 4.6M4 6.8V13h3V9.6h2V13h3V6.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Home</span></button><span class="wproj" id="wproj"></span><span class="tsp"></span><button class="textbtn" id="tourbtn2" title="Show the tour again." aria-label="Show the tour again">?</button><button class="textbtn" data-fb="1" id="fbbtn2">Feedback</button><span class="wctls"><button class="wctl" id="twave" title="Done for now: stops Claude, keeps the transcript, greys the session." aria-label="Done for now">\u{1F44B}</button><button class="wctl" id="tmin" title="Hide this pane. Claude keeps running." aria-label="Minimize. The session keeps running."><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></button><button class="wctl danger" id="tclose" title="End this session. Claude stops; the transcript is kept." aria-label="End session"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/></svg></button></span></div></div>`;
  document.body.appendChild(wt);
  const bar=document.getElementById('wbar');
  if(window.ResizeObserver) new ResizeObserver(()=>{ document.body.style.setProperty('--sptop',(bar.getBoundingClientRect().bottom+6)+'px'); }).observe(bar);
})();

/* ---- terminal ---- */
/* Terminal colours follow the system theme. The dark values match build/thememap.py (--bg #1E1E1D, --ink #ECECEA, --blue-ring). */
const TERM_LIGHT={background:'#FFFFFF',foreground:'#1C1C1E',cursor:'#1C1C1E',cursorAccent:'#FFFFFF',selectionBackground:'#CFE1FD',
  black:'#1C1C1E',red:'#C4261D',green:'#1E7B34',yellow:'#8A6D00',blue:'#1A5FD0',magenta:'#A0329B',cyan:'#0E7C86',white:'#C7C7CC',
  brightBlack:'#6E6E73',brightRed:'#E0342B',brightGreen:'#2E9E4F',brightYellow:'#B58900',brightBlue:'#1A7CF9',brightMagenta:'#C44DBF',brightCyan:'#12A594',brightWhite:'#8E8E93'};
const TERM_DARK={background:'#1E1E1D',foreground:'#ECECEA',cursor:'#ECECEA',cursorAccent:'#1E1E1D',selectionBackground:'#3D5A80',
  black:'#3A3A39',red:'#FF7B72',green:'#5CCB78',yellow:'#E8C547',blue:'#6FAEFF',magenta:'#D58CE8',cyan:'#4CD2C4',white:'#C8C8C5',
  brightBlack:'#8A8A87',brightRed:'#FF9A92',brightGreen:'#7EDB95',brightYellow:'#F5D76E',brightBlue:'#8FC2FF',brightMagenta:'#E5A8F2',brightCyan:'#74E3D8',brightWhite:'#F4F4F2'};
const DARKMQ=window.matchMedia?window.matchMedia('(prefers-color-scheme: dark)'):null;
const termTheme=()=>DARKMQ&&DARKMQ.matches?TERM_DARK:TERM_LIGHT;
function termOptions(){      // the options of both terminals (Claude's, and the shell below it)
  return {cols:82,rows:30,fontFamily:TERMFONT,fontSize:17,fontWeight:'normal',fontWeightBold:'bold',lineHeight:1,cursorBlink:false,scrollback:0,
    macOptionIsMeta:true,macOptionClickForcesSelection:true,theme:termTheme()};
}
// The system theme changed: give both xterm.js terminals the new colours at once.
if(DARKMQ) DARKMQ.addEventListener('change',()=>{ for(const tm of [T.term, typeof SH!=='undefined'&&SH.term]) if(tm&&tm.options) tm.options.theme=termTheme(); });
function ensureTerm(){
  if(T.term) return;
  T.term=new Terminal(termOptions());
  T.fit=new FitAddon.FitAddon(); T.term.loadAddon(T.fit); T.term.open($tb);
  if(typeof registerPathLinks==='function') registerPathLinks(T.term);      // paths.js: Cmd+click on a path opens it
  // A plain drag goes to Claude Code, which selects and copies by itself. A Shift-drag or Option-drag selects here, in xterm.js.
  // Copy that selection when the button comes up, so that "drag, release, paste" works the same for both.
  document.addEventListener('mouseup', e=>{
    if(!(e.shiftKey||e.altKey)) return;
    setTimeout(()=>{ for(const tm of [T.term, typeof SH!=='undefined'&&SH.term]){ const t=tm&&tm.getSelection&&tm.getSelection(); if(t){ copyOut(t); break; } } },0);      // SH.term: the shell below (term2.js)
  });
  // The terminal font. The pane is sized from the measured cell, so measure again once the font has loaded.
  const tf=T.term; T.fontP=Promise.all(['17px "Iosevka Term"','bold 17px "Iosevka Term"'].map(f=>document.fonts.load(f))).catch(()=>{}).then(()=>{
    if(T.term!==tf) return; tf.options.fontFamily='monospace'; tf.options.fontFamily=TERMFONT; layoutTerm(); });
  T.term.onData(d=>{ if(T.ws&&T.ws.readyState===1) T.ws.send(ENC.encode(d)); });
  T.term.onBinary(d=>{ if(T.ws&&T.ws.readyState===1) T.ws.send(Uint8Array.from(d,c=>c.charCodeAt(0)&255)); });
  // Shift+Enter is a new line in Claude's prompt (sent as Esc Enter, the same bytes as Option+Enter).
  T.term.attachCustomKeyEventHandler(e=>{ if(e.key==='Enter'&&e.shiftKey&&!e.metaKey&&!e.ctrlKey){ if(e.type==='keydown'&&T.ws&&T.ws.readyState===1) T.ws.send(ENC.encode('\x1b\r')); return false; } return true; });
}
function sendSize(){ if(T.ws&&T.ws.readyState===1&&T.term) T.ws.send(JSON.stringify({resize:[T.term.cols,T.term.rows]})); }
function showMsg(text,acts){ TACT={}; $tm.innerHTML=`<div>${esc(text)}</div><div class="row">${acts.map(([label,fn,pri],k)=>{ TACT[k]=fn; return `<button class="btn ${pri?'pri':''}" data-tact="${k}">${esc(label)}</button>`; }).join('')}</div>`; $tm.hidden=false; }
function hideMsg(){ $tm.hidden=true; TACT={}; if(T.term) T.term.focus(); }
function connect(){
  const name=T.name, ws=new WebSocket(`ws://${location.host}/ws?name=${name}&cols=${T.term.cols}&rows=${T.term.rows}`);
  ws.binaryType='arraybuffer'; T.ws=ws;
  ws.onopen=()=>{ T.retry=0; hideMsg(); sendSize(); T.term.focus(); setTimeout(poll,600); };
  ws.onmessage=e=>{ if(typeof e.data!=='string') T.term.write(new Uint8Array(e.data)); };
  ws.onclose=async()=>{
    if(T.ws!==ws||T.name!==name) return; T.ws=null;
    let alive; try{ LIVE=(await api('/api/sessions')).sessions; alive=LIVE.some(x=>x.name===name&&!x.asleep); }
    catch(e){ return showMsg('The desk server is not answering. The session keeps running in tmux.',[['Try again',connect,true]]); }
    if(T.name!==name) return;
    if(alive && T.retry<4){ T.retry++; return setTimeout(()=>{ if(T.name===name&&!T.ws) connect(); },700*T.retry); }
    if(alive) return showMsg('Lost the connection to this session.',[['Reconnect',()=>{ T.retry=0; connect(); },true]]);
    showMsg('This session ended.',[['Resume it',()=>{ const p=proj(T.pid), sid=T.sid; detach(true); openSession(p,{sid}); },true],['Close pane',closePane]]);
    DIRTY=true; softRender();
  };
}
function attach(name,pid,sid){
  if(T.name===name&&T.ws){ render(); T.term.focus(); return; }
  detach(true);
  T.name=name; T.pid=pid; T.sid=sid; T.retry=0;
  try{ sessionStorage.setItem('desk-term',JSON.stringify({name,pid,sid})); }catch(e){}
  render(); ensureTerm(); T.term.reset(); $tm.hidden=true; layoutTerm(); connect();
}
function detach(quiet){     // closes this page's view only; the session keeps running in tmux
  const ws=T.ws; T.ws=null; T.name=T.pid=T.sid=null; if(ws) try{ ws.close(); }catch(e){}
  try{ sessionStorage.removeItem('desk-term'); }catch(e){}
  $tp.hidden=true; document.body.classList.remove('work');
  if(!quiet) return;
}
function closePane(){ detach(); render(); }
// The close button. A session that works or asks permission needs a question first. An idle or finished one ends at once, with a way back.
// With no arguments it ends the session in the terminal pane (the bar's Close). With a session id (the session menu, menus.js) it ends that session;
// the pane is closed only when it shows that one, and the question is a toast with a button when it does not.
async function endSession(sid0,pid0){
  const name=sid0?'d-'+sid0:T.name, sid=sid0||T.sid, pid=pid0||T.pid, open=T.name===name; if(!name) return;
  try{ LIVE=(await api('/api/sessions')).sessions; }catch(e){}
  const l=LIVE.find(x=>x.name===name&&!x.asleep);
  if(l&&(l.state==='run'||l.state==='ask')){
    const who=engName(sid), txt=(l.state==='run'?who+' is working. ':who+' is asking for permission. ')+'End this session? '+who+' stops now. The transcript is kept, so you can resume it.';
    const go=()=>{ api('/api/stop',{name}).catch(e=>notice(e.message)); };
    return open?showMsg(txt,[['End session',go,true],['Cancel',hideMsg]]):ask(txt,'End session',go);
  }
  if(open) closePane();
  let r; try{ r=await api('/api/stop',{name}); }catch(e){ return notice(e.message); }
  poll();
  const p=proj(pid);
  if(p&&r.resumable) ask('Session ended','Resume',()=>openSession(p,{sid}));
  else if(!r.resumable) dropSession(p,sid);          // no prompt was sent: no transcript, nothing to resume. Remove it silently.
}
// "Done for now": the wave button. It ends the session as Close does (the transcript stays), and the server marks it waved.
// An idle or finished session goes at once. A working one, or one that asks permission, needs the same question as Close.
// A waved session is in no active list. It comes back only when you click it in its thread's sessions column.
async function waveSession(sid){
  if(!sid) return; const name='d-'+sid;
  try{ const j=await api('/api/sessions'); LIVE=j.sessions; WAVED=j.waved||{}; }catch(e){}
  const l=LIVE.find(x=>x.name===name&&!x.asleep), open=T.name===name;
  const go=async()=>{
    if(T.name===name) closePane();
    let r; try{ r=await api('/api/wave',{name}); }catch(e){ return notice(e.message); }
    if(r.resumable) WAVED[sid]=r.at;
    poll(); DIRTY=true; softRender();
    if(r.resumable) notice('Waved goodbye. Click the session in its thread to resume it.'); else dropSession(projOfSid(sid),sid);      // no transcript: remove it silently
  };
  if(l&&(l.state==='run'||l.state==='ask')){
    const who=engName(sid), txt=(l.state==='run'?who+' is working. ':who+' is asking for permission. ')+'Say goodbye for now? '+who+' stops now. The transcript is kept, so you can resume it.';
    if(open) return showMsg(txt,[['Wave goodbye',go,true],['Cancel',hideMsg]]);
    return ask(txt,'Wave goodbye',go);
  }
  go();
}
// A session with no transcript has nothing to resume. Close it and remove its row, with no question and no notice.
const projOfSid = sid => D.projects.find(q=>sessRowOf(q,sid)[0]);
function dropSession(p,sid){
  if(!p) return; const [s,t]=sessRowOf(p,sid); if(!s) return;
  const from=t?t.id:'loose', k=sessList(p,from).indexOf(s); if(k<0) return;
  if(T.sid===sid) closePane();
  removeSession(p,from,k); DIRTY=true; softRender();
}
function stamp(){ const d=new Date(); return 'Session '+d.toLocaleDateString('en-GB',{day:'numeric',month:'short'})+', '+d.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}); }
async function openSession(p,o){
  o=o||{};
  if(o.sid && !REALID.test(o.sid)) return dropSession(p,o.sid);          // exists only on the desk: no transcript to resume. Remove it silently.
  let r;
  try{ r=await api('/api/start',{project:p.id,session:o.sid||null,title:o.title||'',force:!!o.force,thread:threadBrief(p,o.sid?whereIs(p,o.sid):o.where),task:o.task||'',dark:!!(DARKMQ&&DARKMQ.matches),engine:o.sid?undefined:(o.engine||undefined)}); }
  catch(e){ if(e.status===404&&o.sid) return dropSession(p,o.sid);          // the server has no transcript for it: nothing to resume. Remove it silently.
    if(e.status===409) return ask(e.message,'Open anyway',()=>openSession(p,Object.assign({},o,{force:true})));
    if(e.j&&e.j.folder&&typeof folderOpen==='function') return ask(e.message,'Set folder',()=>folderOpen(p));       // folder.js: the project has no usable folder
    return notice(e.message); }
  if(r.engine==='agy') AGYS.add(r.sid);          // the server also lists it in the next /api/sessions
  if(!o.sid){
    const row=[stamp(),'now',r.sid], t=o.where&&p.threads.find(x=>x.id===o.where);
    if(t){ t.sessions.unshift(row); setThread(p,t,'sessions',t.sessions); } else { p.unfiled.unshift(row); setProject(p,'unfiled',p.unfiled); }
  }
  attach(r.name,p.id,r.sid);
}
function goLive(name){
  const x=LIVE.find(l=>l.name===name); if(!x) return; const p=proj(x.pid); if(!p) return notice('This session belongs to a project that is not on the desk.');
  const w=whereIs(p,x.sid); openProject(p.id, w==='loose'?null:w);
  if(x.asleep) return openSession(p,{sid:x.sid});          // asleep: resume it, which also clears its asleep record
  attach(x.name,p.id,x.sid);
}

/* ---- state polling ---- */
const canRender = () => { const a=document.activeElement; return !(a&&a.closest&&a.closest('.rt,.ed,.sn-in,.sn-text,.sc-rn,.tk-in,.tk-text,#ttitle,#fbox'))&&!S.menu&&!S.move&&!PK&&!dragPid&&!dragTid&&!TKDRAG&&!document.getElementById('pmenu'); };
function softRender(){ if(DIRTY&&canRender()){ DIRTY=false; render(); } else { drawLive(); drawHead(); } }
async function poll(){
  if(document.visibilityState!=='visible') return;
  try{ const j=await api('/api/sessions'); LIVE=j.sessions; WAVED=j.waved||{}; RECENT=j.recent||[]; AGYS=new Set(j.agy||[]); AGY_OK=j.agy_ok!==false; shareStatus(j); }catch(e){ return; }
  const me=T.name&&T.ws&&LIVE.find(x=>x.name===T.name&&!x.asleep);
  if(me&&me.state==='turn'&&document.hasFocus()){ me.state='idle'; api('/api/seen',{name:T.name}).catch(()=>{}); }   // you are looking at it
  const sig=JSON.stringify([LIVE.map(x=>[x.name,x.state,x.keep,x.last||'',x.since||0]),WAVED,RECENT.map(r=>[r.sid,r.why,r.at]),AGYS.size,AGY_OK]);
  if(sig!==LIVESIG){ LIVESIG=sig; DIRTY=true; }
  softRender();
}
setInterval(poll,3000);
document.addEventListener('visibilitychange',poll);
window.addEventListener('resize',()=>layoutTerm());

// The list stays open until you close it, press Esc outside the terminal, or click outside it.
document.addEventListener('keydown', e=>{
  if(e.key!=='Escape'||!PANEL) return; if(e.target.closest&&e.target.closest('#termpane')) return;
  if(document.getElementById('pmenu')) return;          // an open menu takes the Esc first (status.js)
  e.stopImmediatePropagation(); setPanel(false);
}, true);
document.addEventListener('click', e=>{ if(PANEL&&!e.target.closest('#spanel,#sbtn,#pmenu')) setPanel(false); }, true);
document.addEventListener('click', e=>{
  const b=e.target.closest('button'); if(!b) return;
  if(b.id==='sbtn') return setPanel(!PANEL);
  if(b.id==='sclose') return setPanel(false);
  if(b.id==='tkeep'){ const l=liveOf(T.sid); if(!l) return; const want=!l.keep; l.keep=want; drawHead();
    api('/api/keep',{name:l.name,keep:want}).catch(er=>{ l.keep=!want; drawHead(); notice(er.message); }); return; }
  if(b.id==='askbtn'){ const f=ASKFN; ASKFN=null; document.getElementById('toast').classList.remove('on','act'); if(f) f(); return; }
  if(b.dataset.tact!==undefined){ const f=TACT[b.dataset.tact]; if(f) f(); return; }
  if(b.dataset.live) return goLive(b.dataset.live);
  if(b.dataset.rctog!==undefined){ RECENTOPEN=!RECENTOPEN; PANELSIG=''; HOMESIG=''; drawPanel(); homeList(); return; }
  if(b.dataset.recent) return resumeRecent(b.dataset.recent);
  if(b.id==='whome') return goHome();
  if(b.id==='tmin') return closePane();
  if(b.id==='tclose') return endSession();
  if(b.id==='twave') return waveSession(T.sid);
  if(b.dataset.run){ const p=proj(S.pid); if(!p) return; const [from,k]=b.dataset.run.split('|'), s=(from==='loose'?p.unfiled:(p.threads.find(x=>x.id===from)||{sessions:[]}).sessions)[+k]; if(s) openSession(p,{sid:s[2]}); return; }
});
