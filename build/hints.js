/* ================= hints.js: a short hover hint on each control and section a new user meets =================
   The page's tooltips are the `title` attribute (there is no other tooltip component). Most controls are drawn again on each render,
   so this file keeps a table of [selector, hint] and writes the `title` of every match after a render and after the page changes.
   A hint is one plain sentence of at most 12 words. A hint that depends on the state of the page is a function of the element.
   Hints that are written where the control is drawn: the status circle (status.js stTip), the Sessions button, Keep awake, Antigravity, the three
   window controls (live.js, term2.js), Shell (term2.js), Back and Home (live.js), the session row (cols.js scRow), New session (cols.js). */
const HINTS=[
  ['#nsbtn','Start a quick Claude session in Scratch. Shortcut: ⌘K.'],
  ['#homeedit',el=>S.homeEdit?'Leave edit mode.':'Add a project, or arrange your areas and projects.'],
  ['#homearea','Make a new group for your projects.'],
  ['#tourbtn','Show the tour again.'],
  ['#resetedits','Undo every edit: names, areas, added projects. You can undo this.'],
  ['#fbbtn,#fbbtn2','Write down what should change. It is saved on this Mac.'],
  ['main.home .area > h2','An area groups related projects.'],
  ['.card[data-open]','Open this project: its threads, notes and sessions.'],
  ['.apadd','Add a project to this area.'],
  ['#addarea','Add an empty area. Projects can be added to it later.'],
  ['.th-title .ed[data-field="name"]','Click to rename this thread.'],
  ['#newthread','Add a thread: one piece of work with its own notes.'],
  ['#tasks .tk-top','Small to-dos for this thread. Claude can add and tick them too.'],
  ['.sn-state .lab','One line on where this work stands right now.'],
  ['#tabmine','Your own notes for this thread. Only you write here.'],
  ['#tabclaude','Notes Claude wrote with agentdesk note. You can read them.'],
  ['#scol .sc-hs,#scol .sc-sub','Claude sessions of this thread. Click one to open or resume it.'],
  ['#scol .sc-sec .sc-t','Open threads of this project. Click one to switch.'],
  ['#scol .sc-mt','State of this session, and for how long.'],
];
function hintsApply(){
  HINTS.forEach(([sel,h])=>{
    let list; try{ list=document.querySelectorAll(sel); }catch(e){ return; }
    list.forEach(el=>{ const v=typeof h==='function'?h(el):h; if(el.getAttribute('title')!==v) el.setAttribute('title',v); });
  });
}
(function(){
  let raf=0; const later=()=>{ if(raf) return; raf=requestAnimationFrame(()=>{ raf=0; hintsApply(); }); };
  const mo=new MutationObserver(later);
  ['app','scol','wtop','homeslot','liveslot','scfoot'].forEach(id=>{ const n=document.getElementById(id); if(n) mo.observe(n,{childList:true,subtree:true}); });
  mo.observe(document.body,{childList:true});
  hintsApply();
})();
const _renderHints=render;
render=function(){ _renderHints.apply(this,arguments); hintsApply(); };
