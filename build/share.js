/* ================= share.js: what Agent Desk adds to the desk page =================
   Replaces computer.js and seed.js of the owner's desk. build.py puts it after the files it uses (live.js, native.js, nav.js, folder.js).
   - "Quick session" button in the home header, and Cmd+K. In a project, or a thread, it starts a session there (the same call as the
     "New session" button of the sessions column). On home it starts a session in the built-in project "Scratch".
   - A line at the top of home when there is no project of your own, with an "Add project" button (it opens the dialog of addproject.js).
   - A bar at the top when Claude Code (or tmux) is not installed.
   build.py puts `const APP_NAME=...;` in front of this file. */
const SCRATCH_PID='scratch';
const BUILTIN_PIDS=['agent-desk','scratch'];
let MISSING=[];

function nsMount(){
  const brand=document.querySelector('header.top .brand'); if(!brand||document.getElementById('nsbtn')) return;
  const b=document.createElement('button'); b.id='nsbtn'; b.className='nsbtn'; b.textContent='Quick session'; b.title='Quick session (⌘K)';
  brand.after(b);
}
nsMount();

async function newSession(){
  if(typeof AP!=='undefined'&&AP.open) return;          // the Add a project dialog is open
  if(typeof PANEL!=='undefined'&&PANEL) setPanel(false);
  if(typeof PAL!=='undefined'&&PAL.open) palClose(true);
  if(S.view==='project'&&proj(S.pid)){
    const p=proj(S.pid), t=S.sel==='overview'?null:p.threads.find(x=>x.id===S.sel);
    return openSession(p,t?{where:t.id,title:t.name}:{where:'loose'});          // the same call as the New session button of the sessions column (cols.js)
  }
  const p=proj(SCRATCH_PID); if(!p) return notice('The Scratch project is not on the desk.');
  openProject(p.id,null);
  await openSession(p,{where:'loose'});
}
window.__deskNewSession=newSession;            // the Mac app's "New session" menu item calls this

window.addEventListener('keydown',e=>{        // Cmd+K. In the Mac app the menu item takes it. Ctrl+K stays with the terminal (Claude's "delete to end of line").
  if(typeof AP!=='undefined'&&AP.open) return;
  if(e.isComposing||!e.metaKey||e.ctrlKey||e.altKey||e.shiftKey||(e.key||'').toLowerCase()!=='k') return;
  if(typeof NATIVE!=='undefined'&&NATIVE) return;
  e.preventDefault(); e.stopImmediatePropagation(); newSession();
},true);
document.addEventListener('click',e=>{ if(e.target.closest&&e.target.closest('#nsbtn')){ e.stopPropagation(); newSession(); } },true);

/* ---- a project of your own: the "Add project" button of the empty home opens the dialog of addproject.js ---- */
document.addEventListener('click',e=>{ if(e.target.closest&&e.target.closest('#addfirst')){ e.stopPropagation(); apOpen(); } },true);
function emptyHome(){
  if(S.view!=='home'||S.homeEdit) return; const main=document.querySelector('main.home'); if(!main) return;
  const old=main.querySelector('.emptyhome'); if(old) old.remove();
  if(D.projects.some(p=>!BUILTIN_PIDS.includes(p.id))) return;
  const el=document.createElement('section'); el.className='emptyhome';
  el.innerHTML='<p>You have no projects yet. A project is a folder on your Mac. Claude sessions run in it.</p><button class="btn pri" id="addfirst">Add project</button>';
  const first=main.querySelector('section.area'); if(first) main.insertBefore(el,first); else main.appendChild(el);
}
const _renderShare=render;
render=function(){ _renderShare.apply(this,arguments); emptyHome(); };

/* ---- Claude Code or tmux missing ---- */
function shareStatus(j){        // called by poll() in live.js with the answer of /api/sessions
  MISSING=Array.isArray(j.missing)?j.missing:[];
  let bar=document.getElementById('missbar');
  if(!MISSING.length){ if(bar) bar.remove(); return; }
  const what=MISSING.includes('claude')
    ?'Claude Code is not installed on this Mac, so sessions cannot start. Open Terminal and run: curl -fsSL https://claude.ai/install.sh | bash'
    :'tmux is not installed on this Mac, so sessions cannot start. Open Terminal and run: brew install tmux';
  if(!bar){ bar=document.createElement('div'); bar.id='missbar'; bar.setAttribute('role','alert'); document.body.prepend(bar); }
  if(bar.textContent!==what) bar.textContent=what;
}
