/* ================= nav.js: Back =================
   The page keeps a short view history, so that Back returns to the view you came from, and not to Home.
   A view is home, a project's Overview, or one thread of a project (S.view, S.pid, S.sel). Each time the view changes, the page adds one
   entry to the browser's own history (history.pushState). The Back button in the bar calls history.back(), so the browser's Back and Cmd+[
   do the same. The state of an entry is {n, view, pid, sel}; n counts the entries since the page was opened (kept over a reload by the browser).
   With n = 0 there is nothing to go back to: the Back button is dimmed, and Home still works.
   A thread that no longer exists falls back to its project's Overview; a project that no longer exists falls back to Home.
   build.py puts this file last, so its `render` wrapper sits outside the others. */
const NAV={key:'',skip:false,ready:false};          // ready: the page has made its first render (build.py calls navReady() just before it). An early render, before the saved view is restored, records nothing.
function navReady(){ NAV.ready=true; }
const navKey=()=>S.view==='project'&&proj(S.pid)?'p|'+S.pid+'|'+S.sel:'h';
const navState=n=>S.view==='project'&&proj(S.pid)?{n,view:'project',pid:S.pid,sel:S.sel}:{n,view:'home'};
const navN=()=>{ const s=history.state; return s&&typeof s.n==='number'?s.n:0; };
function navDraw(){ const b=document.getElementById('wbackbtn'); if(b){ const can=navN()>0; b.disabled=!can; b.title=can?'Back to the previous view':'Nothing to go back to. Use Home.'; } }
const render4=render;
render=function(){
  render4();
  if(!NAV.ready) return;
  const k=navKey();
  try{
    if(!NAV.key) history.replaceState(navState(navN()),'');                 // the first view of this page (a reload keeps n)
    else if(k!==NAV.key&&!NAV.skip) history.pushState(navState(navN()+1),''); // a new view: one more entry
  }catch(e){}
  NAV.key=k; navDraw();
};
function navBack(){ if(navN()>0) history.back(); else goHome(); }
window.addEventListener('popstate',e=>{
  const st=e.state; if(!st||!st.view) return;
  NAV.skip=true;
  try{
    S.menu=null; S.move=null;
    const p=st.view==='project'?proj(st.pid):null;
    if(p){ S.view='project'; S.pid=st.pid; S.sel=(st.sel==='overview'||p.threads.find(t=>t.id===st.sel))?st.sel:'overview'; const t=p.threads.find(x=>x.id===S.sel); if(t) S.open[groupOf(t)]=true; }
    else S.view='home';
    render();
  }finally{ NAV.skip=false; }
});
document.addEventListener('click',e=>{ const b=e.target.closest&&e.target.closest('#wbackbtn'); if(b&&!b.disabled) navBack(); });
