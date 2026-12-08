"""Build static/index.html from base.html (the page skeleton) plus the parts in this folder.
Run:  python3 build/build.py     (each replacement must match exactly once, or the build stops)"""
APP_NAME = "Agent Desk"          # the name in the page title, the header, and the window title. The server (server.py) and the Mac app (app/build.sh, Config.swift) have their own copies.
from pathlib import Path
here = Path(__file__).resolve().parent
src = (here / "base.html").read_text()
import sys; sys.path.insert(0, str(here))
import thememap

def rep(old, new, count=1):
    global src
    assert src.count(old) == count, (src.count(old), old[:70])
    src = src.replace(old, new)

# 2026-11-22, dark mode: the mockup is not edited. Here its :root block gives way to the tokens of thememap.py, and every hex colour of its <style>
# block becomes var(--token). The page then follows the system theme (prefers-color-scheme) and has no switch. See README, "Dark mode".
_a, _b = src.index("<style>") + 7, src.index("</style>")
_css = src[_a:_b]
_r0 = _css.index(":root{"); _r1 = _css.index("}", _r0) + 1
_css = thememap.css_tokens() + ":root{--r:10px}" + thememap.themify_css(_css[:_r0] + _css[_r1:])
src = src[:_a] + _css + src[_b:]
rep('<meta name="viewport" content="width=device-width,initial-scale=1">', '<meta name="viewport" content="width=device-width,initial-scale=1">\n<meta name="color-scheme" content="light dark">')
rep("<title>Agent desk · Things-like v4</title>", f"<title>{APP_NAME}</title>")
rep(f"<title>{APP_NAME}</title>", f'<title>{APP_NAME}</title>\n<link rel="icon" type="image/png" sizes="32x32" href="icon-32.png">\n<link rel="apple-touch-icon" sizes="180x180" href="apple-touch-icon.png">')
rep("</style>\n</head>", (here / "live.css").read_text() + (here / "work.css").read_text() + (here / "palette.css").read_text() + '</style>\n<link rel="stylesheet" href="vendor/xterm.css">\n</head>')
rep('<span class="sp"></span>\n  <span id="homeslot"></span>', '<span id="liveslot"></span>\n  <span class="sp"></span>\n  <span id="homeslot"></span>')
rep('  <span class="tag st">Things-like v4</span>\n', "")
rep('<div id="app"></div>', '''<div id="app"></div>
<aside id="termpane" hidden aria-label="Claude session">
  <div class="thead" id="tline"><span id="tmark"></span><span class="tcr" id="tproj"></span><span class="tsep">›</span><span class="tsub" id="tsub"></span><span class="tsep">›</span><span class="tt" id="ttitle" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="Session title. Click to rename." title="Click to rename this session"></span><span class="tsp"></span><button class="textbtn" id="tshell" hidden aria-pressed="false">Shell</button><button class="textbtn" id="tagy" hidden aria-pressed="false">Antigravity</button><button class="textbtn" id="tkeep" hidden>Keep awake</button></div>
  <div id="twrap"><div id="tbody"></div></div>
  <div id="ssplit" role="separator" aria-orientation="horizontal" aria-label="Resize the shell" title="Drag to resize the shell. Double-click for the default height." tabindex="0" hidden></div>
  <div id="swrap" hidden><div id="sbody"></div><div id="smsg" hidden></div></div>
  <div id="tmsg" hidden></div>
</aside>''')
rep('<script src="data.js"></script>', '<script src="vendor/xterm.js"></script>\n<script src="vendor/addon-fit.js"></script>\n<script src="data.js"></script>')
# the terminal owns its keys: Esc must reach Claude, not send the page home
rep("document.addEventListener('keydown', e=>{\n  const el=e.target, rt=el.closest&&el.closest('.rt');",
    "document.addEventListener('keydown', e=>{\n  if(e.target.closest&&e.target.closest('#termpane,.sn-in,.sn-text,.sc-rn,.tk-in,.tk-subin,.tk-text,#fbox,#fldbox')) return;\n  const el=e.target, rt=el.closest&&el.closest('.rt');")
# the three session buttons start real sessions
rep("const a=b.dataset.act, mock=()=>['New session','now','mock-'+Date.now().toString(36)];", "const a=b.dataset.act;")
rep("if(a==='startp'){ p.unfiled.unshift(mock()); setProject(p,'unfiled',p.unfiled); render(); notice(`Would start a session in ${p.name}`); }",
    "if(a==='startp') openSession(p,{where:'loose'});")
rep("if(a==='resume') notice(`Would resume '${t.sessions[0][0]}' in Terminal`);", "if(a==='resume') openSession(p,{sid:t.sessions[0][2]});")
rep("if(a==='new'){ t.sessions.unshift(mock()); setThread(p,t,'sessions',t.sessions); render(); notice(`Would start a new session in '${t.name||'Untitled thread'}'`); }",
    "if(a==='new') openSession(p,{where:t.id,title:t.name});")
rep('${ICON.sess}<span class="nm">${esc(s[0])}</span>',
    '${sessMark(s)}<button class="nm slink" data-run="${from}|${k}" title="Open in the terminal pane">${esc(s[0])}</button>')
rep('<span class="tag" id="datatag">Mock data</span>', '<span class="tag" id="datatag" hidden></span>')       # the header pill "projects as of <date>" is not used: there is no snapshot
rep('<span class="brand">Desk</span>', f'<span class="brand">{APP_NAME}</span>')
# work.js (notes, feedback) follows native.js. native.js follows live.js in the same scope. It does nothing in a browser; in the Mac app it swaps xterm.js for the native terminal.
rep("try{ const v=JSON.parse(sessionStorage.getItem('desk-view')||'null'); if(v&&v.view==='project'", "try{ const v=JSON.parse(VIEW0||'null'); if(v&&v.view==='project'")
rep("if(D.snapshot) document.getElementById('datatag')", (here / "live.js").read_text() + "\n" + (here / "native.js").read_text() + "\n" + (here / "work.js").read_text() + "\n" + (here / "copy.js").read_text() + "\n" + (here / "palette.js").read_text() + "\nif(D.snapshot) document.getElementById('datatag')")
# store.js: the edit store lives on the server (desk/server.py, /api/edits), and live project facts (/api/auto).
# The page's own edits key becomes the offline cache; the old key 'desk-edits-v4' is only read, once, to migrate.
rep("const EKEY='desk-edits-v4';", "const EKEY='desk-edits-v4-cache';")
rep("(function(){\nconst D = window.DESK;", "(async function(){\nconst D = window.DESK;")
# no "Claude's draft" seed in Agent Desk (seed.js is gone): seedOf() answers an empty string where work.js asks for it
rep("const BASE=JSON.stringify({areas:D.areas,projects:D.projects});\napplyEdits();", "const seedOf=()=>'';\nconst BASE=JSON.stringify({areas:D.areas,projects:D.projects});\nawait storeBoot();\napplyEdits();")
rep("    try{ localStorage.setItem(EKEY,JSON.stringify(E)); }catch(e){}\n    const p=proj(S.pid);", "    persist();\n    const p=proj(S.pid);")
rep("if(b.id==='resetedits'){ try{ localStorage.removeItem(EKEY); }catch(e){} location.reload(); return; }", "if(b.id==='resetedits'){ storeReset(); return; }")
rep("if(D.snapshot) document.getElementById('datatag')", (here / "store.js").read_text() + "\nif(D.snapshot) document.getElementById('datatag')")
# brief.js (the brief that a thread's session gets; no manual phase) follows store.js, so its wrappers sit outside the others
rep("if(D.snapshot) document.getElementById('datatag')", (here / "brief.js").read_text() + "\nif(D.snapshot) document.getElementById('datatag')")
rep('</style>\n<link rel="stylesheet" href="vendor/xterm.css">', (here / "brief.css").read_text() + (here / "folder.css").read_text() + (here / "cols.css").read_text() + (here / "status.css").read_text() + (here / "tasks.css").read_text() + (here / "term2.css").read_text() + (here / "catchup.css").read_text() + (here / "theme.css").read_text() + thememap.svg_dark_rules() + '</style>\n<link rel="stylesheet" href="vendor/xterm.css">')
# folder.js (the folder of a project): its `render` wrapper goes outside the others, so it follows brief.js
rep("if(D.snapshot) document.getElementById('datatag')", (here / "folder.js").read_text() + "\n" + (here / "cols.js").read_text() + "\n" + (here / "status.js").read_text() + "\n" + (here / "plan.js").read_text() + "\n" + (here / "tasks.js").read_text() + "\n" + (here / "menus.js").read_text() + "\n" + (here / "nav.js").read_text() + "\n" + (here / "term2.js").read_text() + "\n" + (here / "paths.js").read_text() + "\n" + (here / "catchup.js").read_text() + "\nif(D.snapshot) document.getElementById('datatag')")
# share.js, share.css (Quick session, the empty home, the missing-program bar), addproject.js (the Add a project dialog), hints.js (hover hints), tour.js (the first-run tours) and the window title (wintitle.js). They sit after every file they wrap or call.
rep('</style>\n<link rel="stylesheet" href="vendor/xterm.css">', (here / "share.css").read_text() + (here / "addproject.css").read_text() + (here / "tour.css").read_text() + '</style>\n<link rel="stylesheet" href="vendor/xterm.css">')
rep("if(D.snapshot) document.getElementById('datatag')", f"const APP_NAME={APP_NAME!r};\n" + (here / "share.js").read_text() + "\n" + (here / "addproject.js").read_text() + "\n" + (here / "hints.js").read_text() + "\n" + (here / "tour.js").read_text() + "\n" + (here / "wintitle.js").read_text() + "\nif(D.snapshot) document.getElementById('datatag')")
# 2026-11-18: the status circle replaces the "Open" pill (the status chip) and the "Waiting on someone" pill. The circle in the thread's title is the control.
rep("meta=`<button class=\"st-chip\" data-menu=\"status\" aria-label=\"Change status\">${cap(t.status)}</button>${closed?'':phaseBtn(t.phase,'phase')}${t.pinned?'<span>· Pinned</span>':''}<span>· ${esc(t.age)}</span>",
    "meta=`${closed?'':phaseBtn(t.phase,'phase')}<span>${esc(t.age)}</span>")
rep("<h2 class=\"th-title\">${mark(t,22)}${edf('name',t.name,'Thread name')}</h2>", "<h2 class=\"th-title\">${cmark(p,t,22)}${edf('name',t.name,'Thread name')}</h2>")
# a project added on the desk keeps its folder `dir` on its added-project record; a snapshot project keeps it as the project field `dir`
rep("D.projects.push(Object.assign(NEWP(),{id:a.id,area:(L.area||{})[a.id]||D.areas[0]}));", "D.projects.push(Object.assign(NEWP(),{id:a.id,area:(L.area||{})[a.id]||D.areas[0],dir:typeof a.dir==='string'?a.dir:''}));")
rep("['name','status','overview','unfiled','phase','sort'].forEach(f=>{", "['name','status','overview','unfiled','phase','sort','dir'].forEach(f=>{")
rep("added:D.projects.filter(p=>p.added).map(p=>({id:p.id}))};", "added:D.projects.filter(p=>p.added).map(p=>p.dir?{id:p.id,dir:p.dir}:{id:p.id})};")
# after the first render: learn the live sessions, and reopen the terminal this tab had
rep("render();\n})();", """navReady();          // nav.js: from here on, a change of view adds a history entry
render();
poll().then(()=>{ try{ const v=JSON.parse(sessionStorage.getItem('desk-term')||'null'); if(v&&S.view==='project'&&S.pid===v.pid&&LIVE.some(x=>x.name===v.name)) attach(v.name,v.pid,v.sid); else sessionStorage.removeItem('desk-term'); }catch(e){} });
})();""")
rep("""  side+=`<div class="sortrow"><span>Threads</span><button class="sortbtn" id="sortbtn" aria-label="Change thread order">${p.sort==='manual'?'By hand':'Recent first'}</button></div>`;
  GROUPS.forEach(([k,label])=>{
    const rows=g[k], op=S.open[k];
    side+=`<div class="sgroup"><button class="srow toggle ${op?'open':''} ${rows.length?'':'none'}" data-grp="${k}" aria-expanded="${op}">${ICON.chev}<span class="nm glabel">${label}</span><span class="cnt">${rows.length}</span></button>${op?rows.map(srow).join(''):''}</div>`;
  });
  side+=`<button class="srow newt" id="newthread">${ICON.plus}<span class="nm">New thread</span></button>`;""", "  side+=threadListHTML(p);")
rep("const displayOrder = p => { const g=groups(p); return [...g.open,...g.parked,...g.finished,...g.archived]; };", "const displayOrder = p => statusOrder(p);")
(here.parent / "static/index.html").write_text(src)
print("wrote", here.parent / "static/index.html", len(src), "bytes")
