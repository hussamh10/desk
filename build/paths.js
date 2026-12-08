/* ================= paths.js: open a path from a terminal, and drop files on a terminal =================
   build.py puts this file after term2.js, in the same scope.
   1. Paths. Text in a terminal that starts with "/" or "~/" and names something that exists is a link. Cmd+click opens it: a folder in Finder,
      a file in its default app (the server runs `open`, see POST /api/open). A thing that runs when opened (an app, a script) is shown in Finder instead.
      A path can hold spaces and an en dash, so the page cannot tell where it ends. It sends the text from the "/" to the end of the row (and, when the row
      is full, the next rows) to POST /api/paths. The server answers the longest start of that text that exists on this Mac.
      Browser: an xterm.js link provider (underline on hover). Mac app: the native view sends the rows around a Cmd+click as `pathclick`.
   2. Drop. A file or folder dropped on a terminal pastes its path, backslash-escaped for the shell, with a space after it. Mac app: the native view does it
      (DeskTerm, Terminal.swift). Browser: only when the drop carries a path (text/uri-list), which Chrome does not give for files from Finder. */
const PTH={cache:new Map(),hint:null};
const PATH_START=/(?:^|[\s"'`(\[<{=,*|])(~\/|\/)(?=[^\s\/])/g;
function pathStarts(s){ const out=[]; PATH_START.lastIndex=0; let m; while((m=PATH_START.exec(s))) out.push(m.index+m[0].length-m[1].length); return out; }

// A terminal row as text. cols[i] and wid[i] say where UTF-16 unit i of the text sits: its first cell, and the cell width of its character.
function xtermRow(term,y){
  const line=term.buffer.active.getLine(y); if(!line) return null;
  let s='', cols=[], wid=[];
  for(let x=0;x<line.length;x++){ const c=line.getCell(x); if(!c) break; const w=c.getWidth(); if(w===0) continue; const ch=c.getChars()||' '; s+=ch; for(let k=0;k<ch.length;k++){ cols.push(x); wid.push(w); } }
  return {s,cols,wid,wrapped:line.isWrapped,n:line.length};
}
async function resolveCands(cands){
  const keys=cands.map(c=>JSON.stringify(c)), now=Date.now(), need=[];
  keys.forEach((k,i)=>{ const h=PTH.cache.get(k); if(!h||now-h.t>30000) need.push(i); });
  for(let a=0;a<need.length;a+=24){
    const part=need.slice(a,a+24);
    try{ const r=await api('/api/paths',{cands:part.map(i=>cands[i])}); part.forEach((i,j)=>PTH.cache.set(keys[i],{t:now,v:r.results[j]||null})); }
    catch(e){ part.forEach(i=>PTH.cache.set(keys[i],{t:now-25000,v:null})); }       // the server did not answer: no link now, ask again in 5 s
  }
  if(PTH.cache.size>400){ for(const k of [...PTH.cache.keys()].slice(0,200)) PTH.cache.delete(k); }
  return keys.map(k=>(PTH.cache.get(k)||{}).v||null);
}
// The paths that cover row yi. get(i) gives the row i as xtermRow() does (or null). A path that starts in an earlier row and runs on is found too.
async function pathLinks(get,yi){
  const cands=[], meta=[], memo=new Map(), row=i=>{ if(!memo.has(i)) memo.set(i,get(i)); return memo.get(i); };
  for(let i=yi-2;i<=yi;i++){
    const r=row(i); if(!r) continue;
    for(const st of pathStarts(r.s)){
      const segs=[r.s.slice(st)], rows=[i];
      for(let k=1;k<=2;k++){          // the next row joins when this one is full or wrapped by the terminal
        const prev=row(i+k-1), nx=row(i+k); if(!nx) break;
        const t=prev.s.trimEnd().length, endc=t?prev.cols[t-1]+prev.wid[t-1]:0;
        if(!(nx.wrapped||endc>=prev.n-30)) break;
        segs.push(nx.s); rows.push(i+k);
      }
      if(rows[rows.length-1]<yi) continue;
      cands.push(segs); meta.push({st,rows});
    }
  }
  if(!cands.length) return [];
  const res=await resolveCands(cands), links=[];
  res.forEach((r,j)=>{
    if(!r) return; const {st,rows}=meta[j], spans=[];
    r.used.forEach((u,k)=>{ if(!u) return; const rw=row(rows[k]), a=(k===0?st:0)+u[0], b=(k===0?st:0)+u[1]; if(b>a&&rw.cols[b-1]!==undefined) spans.push({y:rows[k],x1:rw.cols[a],x2:rw.cols[b-1]+rw.wid[b-1]}); });
    if(spans.some(sp=>sp.y===yi)) links.push({path:r.path,dir:r.dir,spans});
  });
  return links;
}
async function openPath(path){
  try{ const r=await api('/api/open',{path}); if(r.action==='revealed') notice('Shown in Finder. It can run code, so it was not opened.'); return true; }
  catch(e){ notice(e.message); return false; }
}
function pathHint(show,e,text){
  if(!PTH.hint){ PTH.hint=document.createElement('div'); PTH.hint.id='pathhint'; PTH.hint.hidden=true; document.body.appendChild(PTH.hint); }
  if(!show){ PTH.hint.hidden=true; return; }
  PTH.hint.textContent=text; PTH.hint.style.left=Math.min(e.clientX+12,window.innerWidth-PTH.hint.offsetWidth-8)+'px'; PTH.hint.style.top=(e.clientY+16)+'px'; PTH.hint.hidden=false;
  PTH.hint.style.left=Math.max(4,Math.min(e.clientX+12,window.innerWidth-PTH.hint.offsetWidth-8))+'px';
}
// Browser: the link provider of one xterm.js terminal.
function registerPathLinks(term){
  term.registerLinkProvider({provideLinks(y,cb){
    const get=i=>(i<0||i>=term.buffer.active.length)?null:xtermRow(term,i);
    pathLinks(get,y-1).then(ls=>cb(ls.length?ls.map(l=>{
      const a=l.spans[0], z=l.spans[l.spans.length-1], what=l.dir?'open this folder in Finder':'open this file';
      return {range:{start:{x:a.x1+1,y:a.y+1},end:{x:z.x2,y:z.y+1}}, text:l.path, decorations:{pointerCursor:true,underline:true},
        activate:(e)=>{ pathHint(false); if(e.metaKey) openPath(l.path); },
        hover:(e)=>pathHint(true,e,'\u2318-click to '+what), leave:()=>pathHint(false)};
    }):undefined)).catch(()=>cb(undefined));
  }});
}
// Mac app: a Cmd+click in a native view. The app sends the rows around the click: {id,name,row,col,ncols,rows:[{y,s,c,w,r}]}. It waits for `pathdone`:
// if no path is under the click, the app gives the click to the terminal as before (for example a link that Claude drew).
if(NATIVE){
  const dn1=window.__deskNative;
  window.__deskNative=function(m){ if(m&&m.type==='pathclick'){ nativePathClick(m); return; } return dn1.apply(this,arguments); };
  async function nativePathClick(m){
    const byY=new Map((m.rows||[]).map(r=>[r.y,{s:String(r.s),cols:r.c,wid:r.w,wrapped:!!r.r,n:m.ncols}]));
    let handled=false;
    try{
      const ls=await pathLinks(i=>byY.get(i)||null,m.row);
      const hit=ls.find(l=>l.spans.some(sp=>sp.y===m.row&&m.col>=sp.x1&&m.col<sp.x2));
      if(hit){ handled=true; await openPath(hit.path); }
    }catch(e){}
    try{ window.webkit.messageHandlers.desk.postMessage({type:'pathdone',id:m.id,handled}); }catch(e){}
  }
}

/* ---- drop ---- */
function shq(p){      // one path for a shell: a backslash before every character that is not plain, as Terminal.app writes it
  if(/[\x00-\x1f\x7f]/.test(p)) return "$'"+p.replace(/[\\']/g,'\\$&').replace(/\n/g,'\\n').replace(/\t/g,'\\t').replace(/[\x00-\x1f\x7f]/g,c=>'\\x'+c.charCodeAt(0).toString(16).padStart(2,'0'))+"'";
  return p.replace(/[^A-Za-z0-9_\-.,:+=@%\/~\u0080-\uffff]/g,'\\$&');
}
const hasFiles=dt=>!!dt&&Array.prototype.indexOf.call(dt.types||[],'Files')>=0;
function dropPaths(dt){
  const out=[], add=t=>{ t=String(t||'').trim(); if(!t) return;
    if(/^file:\/\//i.test(t)){ try{ t=decodeURIComponent(new URL(t).pathname); }catch(e){ return; } }
    if(t.startsWith('/')&&!/[\x00]/.test(t)) out.push(t.length>1?t.replace(/\/+$/,''):t); };
  (dt.getData('text/uri-list')||'').split(/\r?\n/).filter(l=>l&&l[0]!=='#').forEach(add);
  if(!out.length) (dt.getData('text/plain')||'').split(/\r?\n/).forEach(add);
  return out;
}
function wireDrop(el,term){
  el.addEventListener('dragover',e=>{ if(!hasFiles(e.dataTransfer)) return; e.preventDefault(); e.dataTransfer.dropEffect='copy'; });
  el.addEventListener('drop',e=>{
    if(!hasFiles(e.dataTransfer)) return; e.preventDefault(); e.stopPropagation();
    const t=term(), ps=dropPaths(e.dataTransfer);
    if(!ps.length) return notice('This browser does not tell the page where a dropped file is. Drop it in the Mac app, which does.');
    if(t){ t.paste(ps.map(shq).join(' ')+' '); t.focus(); }
  });
}
wireDrop($tb,()=>T.term); wireDrop($sb,()=>SH.term);
// A file dropped anywhere else must not make the browser leave the page.
document.addEventListener('dragover',e=>{ if(hasFiles(e.dataTransfer)&&!(e.target.closest&&e.target.closest('#tbody,#sbody'))){ e.preventDefault(); e.dataTransfer.dropEffect='none'; } },true);
document.addEventListener('drop',e=>{ if(hasFiles(e.dataTransfer)&&!(e.target.closest&&e.target.closest('#tbody,#sbody'))) e.preventDefault(); },true);
