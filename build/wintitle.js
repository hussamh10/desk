/* ================= wintitle.js: the window title =================
   document.title says what you work on, so the Mac app's window title (it follows the web view's title, App.swift) and the tab title in a browser
   carry it, and a time tracker that reads the window title (ActivityWatch) can tell the work apart.
     home                                    Agent Desk
     a project's Overview                    <project> — Agent Desk
     a thread                                <project> → <thread> — Agent Desk
     a session open on a thread              <project> → <thread> → <session title> — Agent Desk
     a session open on the Overview          <project> → <session title> — Agent Desk
   With a session open, the thread is the session's own thread (the one the slim line above the terminal shows), not the thread whose page is on screen.
   It is set after every render and every redraw of the head (drawHead runs after a session is renamed and after an automatic title arrives), after each input in a field, and every 2 s as a fallback, and only when it changed. */
function wtTitle(){
  const p=S.view==='project'?proj(S.pid):null; if(!p) return APP_NAME;
  const parts=[p.name||'Untitled project'];
  if(T.name&&T.pid===p.id){
    const [s,t]=sessRowOf(p,T.sid);
    if(t) parts.push(t.name||'Untitled thread');
    parts.push((s&&s[0])||'Session');
  } else {
    const t=S.sel!=='overview'?p.threads.find(x=>x.id===S.sel):null;
    if(t) parts.push(t.name||'Untitled thread');
  }
  return parts.join(' → ')+' — '+APP_NAME;
}
function wtApply(){ try{ const v=wtTitle(); if(document.title!==v) document.title=v; }catch(e){} }
const wtRender0=render;
render=function(){ wtRender0.apply(this,arguments); wtApply(); };
const wtDrawHead0=drawHead;
drawHead=function(){ wtDrawHead0.apply(this,arguments); wtApply(); };
// A name edited in place (a thread, a project) changes the data without a render: look again after each input and when a field loses the keys.
// The slow timer is a cheap fallback for any other change (an automatic title, an edit that arrives from another window).
['input','focusout'].forEach(t=>document.addEventListener(t,()=>setTimeout(wtApply,0),true));
setInterval(wtApply,2000);
wtApply();
