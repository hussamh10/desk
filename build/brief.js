/* ================= brief.js: the brief that a thread's session gets =================
   (This file replaced activity.js on 2026-11-23. The computed activity words and the whose-turn marks are gone; see README, "Removed 2026-11-23".)
   When the page starts or resumes a session of a thread, it sends the thread's fields; the server (brief.py) turns them into a short brief for Claude.
   The page shows a "briefed" tag on the session row, and the brief text in a disclosure. */

// The manual phase is gone since 2026-11-16. The mockup's phase code stays but finds no phase: no phase mark, label, or chip draws.
PHASES.length=0;
phaseChips=function(){ return ''; };
phaseBtn=function(){ return ''; };
let BRIEFED=new Set(), BRIEFSIG='', BRIEFTXT={}, BRIEFOPEN=new Set();
async function briefRefresh(){
  if(document.visibilityState!=='visible') return;
  try{ const j=await api('/api/briefs'); const sig=j.sids.join(','); BRIEFED=new Set(j.sids); if(sig!==BRIEFSIG){ BRIEFSIG=sig; DIRTY=true; softRender(); } }catch(e){}
}

function briefDecorate(){
  const p=S.view==='project'?proj(S.pid):null; if(!p) return;
  // briefed tag on the session rows; the disclosure with the brief under the thread's sessions
  document.querySelectorAll('.sess li[data-sfrom]').forEach(li=>{
    const from=li.dataset.sfrom, th=from==='loose'?null:p.threads.find(x=>x.id===from), s=th&&th.sessions[+li.dataset.sidx];
    if(s&&BRIEFED.has(s[2])&&!li.querySelector('.btag')){ const nm=li.querySelector('.nm'); if(nm) nm.insertAdjacentHTML('afterend','<span class="btag" title="Claude got a brief about this thread when this session started">briefed</span>'); }
  });
  const t=p.threads.find(x=>x.id===S.sel), box=document.querySelector('.proj-view .cols .blk .sess');
  const s=t&&t.sessions.find(x=>BRIEFED.has(x[2]));
  if(s&&box&&!document.querySelector('.briefbox')){
    const open=BRIEFOPEN.has(s[2]);
    box.insertAdjacentHTML('afterend',`<details class="briefbox" data-sid="${esc(s[2])}" ${open?'open':''}><summary>Brief Claude got</summary><pre class="brieftxt">${esc(BRIEFTXT[s[2]]||'Loading…')}</pre></details>`);
    if(open&&!BRIEFTXT[s[2]]) briefLoad(s[2]);
  }
}
async function briefLoad(sid){
  try{ BRIEFTXT[sid]=(await api('/api/brief?sid='+encodeURIComponent(sid))).text; }catch(e){ BRIEFTXT[sid]='The desk could not read this brief.'; }
  document.querySelectorAll('.briefbox').forEach(d=>{ if(d.dataset.sid===sid) d.querySelector('.brieftxt').textContent=BRIEFTXT[sid]; });
}
document.addEventListener('toggle',e=>{
  const d=e.target; if(!d.classList||!d.classList.contains('briefbox')) return;
  const sid=d.dataset.sid; if(d.open){ BRIEFOPEN.add(sid); if(!BRIEFTXT[sid]) briefLoad(sid); } else BRIEFOPEN.delete(sid);
},true);
const render3=render;
render=function(){ render3(); briefDecorate(); };

// Brief: what the page sends with /api/start for a session of a thread. The server checks it and builds the text.
function threadBrief(p,where){
  const t=where&&where!=='loose'?p.threads.find(x=>x.id===where):null; if(!t) return null;
  const c=(v,n)=>String(v||'').slice(0,n);
  return {id:t.id,name:c(t.name,400),purpose:c(t.purpose,4000),state:c(t.state,4000),next:c(t.next,4000)};
}
const openSession1=openSession;
openSession=async function(p,o){ const r=await openSession1(p,o); briefRefresh(); return r; };

briefRefresh();
setInterval(briefRefresh,6000);
document.addEventListener('visibilitychange',()=>{ briefRefresh(); });
