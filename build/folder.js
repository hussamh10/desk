/* ================= the folder of a project (folder.js) =================
   build.py puts this file after brief.js, in the same scope as the page script.
   A session starts in the project's folder. The folder is the project field `dir`:
     - a snapshot project: setProject(p,'dir',path), so edits.json holds p.<id>.dir
     - a project added on the desk: the path is kept on its added-project record, E.layout.added[{id, dir}]
   The server reads both (desk/server.py, project_dirs) and checks the folder each time it is used (folder_check).
   The page shows the folder under the status lines of the project header, with "Change folder" or "Set folder".
   Choosing: in the Mac app, a native folder picker (message `pickfolder` to the app, answer `folder` back).
   In a browser, a text field with suggestions from GET /api/folders (the sub-folders, two levels deep).
   Before it saves, the page asks GET /api/folders?check=1&path=..., which says yes or names the rule that refuses the folder. */
const FLD={open:false,pid:null,err:'',busy:false,pick:'',pickId:'',offer:true,list:{},chk:{},seq:0,tm:0};
const fldHome=s=>String(s||'').replace(/^\/Users\/[^/]+(?=\/|$)/,'~');
const fldDir=p=>(p&&typeof p.dir==='string')?p.dir:'';
const fldBase=s=>String(s||'').split('/').filter(Boolean).pop()||'';
const fldCur=()=>String(NATIVE?FLD.pick:((document.getElementById('fldin')||{}).value||'')).trim().replace(/\/+$/,'');
function setDir(p,dir){ if(p.added){ p.dir=dir; saveLayout(); } else setProject(p,'dir',dir); }

/* ---- the row in the project header ---- */
function fldRowHTML(p){
  const d=fldDir(p), c=d&&FLD.chk[d], bad=!!(c&&!c.ok);
  return `<span class="fld-l">Folder</span>`
    +(d?`<span class="fld-p${bad?' bad':''}" id="fldpath" title="${esc(d)}">${esc(fldHome(d))}</span><button class="textbtn" data-fld="open">Change folder</button>`
       :`<span class="fld-p none" id="fldpath">None yet</span><button class="textbtn" data-fld="open">Set folder</button>`)
    +(bad?`<div class="fld-w" id="fldwarn">${esc(c.msg)}</div>`:'');
}
function fldRowRefresh(){ const row=document.getElementById('fldrow'), p=proj(S.pid); if(row&&p&&S.view==='project') row.innerHTML=fldRowHTML(p); }
function fldCheckLater(d){          // ask the server whether this folder is still allowed; at most once in 20 s for each path
  const c=FLD.chk[d]; if(c&&Date.now()-c.t<20000) return;
  FLD.chk[d]={ok:c?c.ok:true,msg:c?c.msg:'',t:Date.now()};
  sfetch('GET','/api/folders?check=1&path='+encodeURIComponent(d)).then(r=>{
    const old=FLD.chk[d], now={ok:r.ok,msg:r.ok?'':(r.j.error||('The desk server answered '+r.status)),t:Date.now()};
    FLD.chk[d]=now; if(!old||old.ok!==now.ok||old.msg!==now.msg) fldRowRefresh();
  }).catch(()=>{});
}
function folderLine(){
  if(S.view!=='project') return; const p=proj(S.pid), sh=document.querySelector('.proj-view .shead'); if(!p||!sh) return;
  let row=document.getElementById('fldrow');
  if(!row){ row=document.createElement('div'); row.id='fldrow'; row.className='fld'; sh.appendChild(row); }
  row.innerHTML=fldRowHTML(p);
  const d=fldDir(p); if(d) fldCheckLater(d);
}
const _renderFld=render;
render=function(){ _renderFld(); folderLine(); };

/* ---- the box that sets the folder ---- */
(function(){
  const box=document.createElement('div'); box.id='fldbox'; box.hidden=true; box.setAttribute('role','dialog'); box.setAttribute('aria-label','Folder of the project');
  box.innerHTML=`<div class="fld-h" id="fldt"></div><div class="fld-note">Claude sessions of this project start in this folder.</div>`
    +(NATIVE?`<div class="fld-pickrow"><button class="btn sm" id="fldchoose">Choose folder…</button><span class="fld-pick" id="fldpick"></span></div>`
            :`<input id="fldin" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="Folder path" placeholder="~/Documents/my-project"><ul class="fld-sug" id="fldsug"></ul>`)
    +`<label class="fld-offer" id="fldoffer" hidden><input type="checkbox" id="fldname" checked><span id="fldnl"></span></label>
    <div class="fld-err" id="flderr" role="alert" hidden></div>
    <div class="fb-foot"><span class="tsp"></span><button class="textbtn" id="fldcancel">Cancel</button><button class="btn sm" id="fldsave">Save</button></div>`;
  document.body.appendChild(box);
})();
function fldDraw(){
  const p=proj(FLD.pid), box=document.getElementById('fldbox'); if(!p||!box) return;
  document.getElementById('fldt').textContent='Folder for '+((p.name||'').trim()?'“'+p.name.trim()+'”':'this project');
  const e=document.getElementById('flderr'); e.hidden=!FLD.err; e.textContent=FLD.err;
  document.getElementById('fldsave').disabled=FLD.busy;
  const cand=fldBase(fldCur()), off=document.getElementById('fldoffer');
  off.hidden=!(cand&&!(p.name||'').trim()); document.getElementById('fldnl').textContent='Use “'+cand+'” as the project name';
  if(NATIVE) document.getElementById('fldpick').textContent=FLD.pick?fldHome(FLD.pick):'No folder chosen yet.';
}
function folderOpen(p){
  p=p||proj(S.pid); if(!p) return;
  Object.assign(FLD,{open:true,pid:p.id,err:'',busy:false,pick:'',pickId:'',offer:true});
  document.getElementById('fldname').checked=true;
  document.getElementById('fldbox').hidden=false;
  if(!NATIVE){
    const i=document.getElementById('fldin'), d=fldDir(p); i.value=d?fldHome(d):'~/'; i.focus(); i.setSelectionRange(i.value.length,i.value.length);
    fldSuggest();
  } else FLD.pick=fldDir(p);
  fldDraw();
}
function fldClose(){ FLD.open=false; FLD.pickId=''; clearTimeout(FLD.tm); document.getElementById('fldbox').hidden=true; }
async function fldSuggest(){
  if(NATIVE||!FLD.open) return;
  const inp=document.getElementById('fldin'), ul=document.getElementById('fldsug'), v=inp.value;
  const i=v.lastIndexOf('/'), dir=i>=0?v.slice(0,i+1):'~/', frag=(i>=0?v.slice(i+1):v).toLowerCase();
  let L=FLD.list[dir];
  if(!L||Date.now()-L.t>10000){
    let r=null; try{ r=await sfetch('GET','/api/folders?path='+encodeURIComponent(dir)); }catch(e){}
    L=FLD.list[dir]={t:Date.now(),rows:r&&r.ok?(r.j.folders||[]):[]};
    if(inp.value!==v) return;                                    // typed again meanwhile: that input asks for its own list
  }
  const items=[]; L.rows.forEach(f=>{ items.push({label:f.name,path:f.path,lvl:1}); (f.children||[]).forEach(c=>items.push({label:f.name+'/'+c.name,path:c.path,lvl:2})); });
  const hit=items.filter(x=>!frag||x.label.toLowerCase().includes(frag))
    .sort((a,b)=>(+!a.label.toLowerCase().startsWith(frag))-(+!b.label.toLowerCase().startsWith(frag))||a.lvl-b.lvl||a.label.localeCompare(b.label)).slice(0,12);
  ul.innerHTML=hit.map(x=>`<li><button class="fld-s" data-fldp="${esc(x.path)}" title="${esc(x.path)}"><span class="fld-sn">${esc(x.label)}</span></button></li>`).join('');
}
async function fldSave(){
  const p=proj(FLD.pid); if(!p||FLD.busy) return;
  const raw=fldCur(); if(!raw){ FLD.err=NATIVE?'Choose a folder first.':'Type the path of a folder first.'; return fldDraw(); }
  FLD.busy=true; FLD.err=''; fldDraw();
  let r; try{ r=await sfetch('GET','/api/folders?check=1&path='+encodeURIComponent(raw)); }catch(e){ r={ok:false,j:{error:'The desk server did not answer.'}}; }
  FLD.busy=false;
  if(!r.ok){ FLD.err=r.j.error||('The desk server answered '+r.status); return fldDraw(); }
  const old=fldDir(p), oldName=p.name||'', wantName=FLD.offer&&!oldName.trim()&&r.j.name;
  setDir(p,r.j.path);
  if(wantName) setProject(p,'name',r.j.name);
  FLD.chk[r.j.path]={ok:true,msg:'',t:Date.now()};
  fldClose(); render();
  clearTimeout(ST.t); ST.t=0; await storeFlush();               // the server reads the folder from edits.json: send it now
  autoLoad().then(()=>{ applyAuto(); if(canRender()) render(); }).catch(()=>{});
  notice('Folder set: '+fldHome(r.j.path),()=>{ setDir(p,old); if(wantName) setProject(p,'name',oldName); render(); clearTimeout(ST.t); ST.t=0; storeFlush().then(()=>autoLoad()).then(()=>{ applyAuto(); render(); }).catch(()=>{}); });
}

/* ---- the Mac app's picker ---- */
function fldChoose(){
  FLD.pickId='f'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
  try{ window.webkit.messageHandlers.desk.postMessage({type:'pickfolder',id:FLD.pickId}); }
  catch(e){ FLD.err='The app did not open the folder picker.'; fldDraw(); }
}
async function fldPicked(m){
  if(!FLD.open||!m.id||m.id!==FLD.pickId) return; FLD.pickId='';
  if(typeof m.path!=='string'||!m.path) return;                 // the picker was cancelled
  FLD.pick=m.path; FLD.err=''; fldDraw();
  let r=null; try{ r=await sfetch('GET','/api/folders?check=1&path='+encodeURIComponent(m.path)); }catch(e){}
  if(r&&!r.ok&&FLD.pick===m.path){ FLD.err=r.j.error||('The desk server answered '+r.status); fldDraw(); }   // say why before Save
}
if(NATIVE){ const nat0=window.__deskNative; window.__deskNative=function(m){ if(m&&m.type==='folder'){ fldPicked(m); return; } if(nat0) nat0(m); }; }

/* ---- events ---- */
document.addEventListener('click',e=>{
  const t=e.target; if(!t.closest) return;
  if(t.closest('[data-fld]')){ e.stopPropagation(); if(FLD.open) fldClose(); else folderOpen(proj(S.pid)); return; }
  if(!FLD.open) return;
  if(t.closest('#fldsave')){ e.stopPropagation(); fldSave(); return; }
  if(t.closest('#fldcancel')){ e.stopPropagation(); fldClose(); return; }
  if(t.closest('#fldchoose')){ e.stopPropagation(); fldChoose(); return; }
  const s=t.closest('[data-fldp]');
  if(s){ e.stopPropagation(); const i=document.getElementById('fldin'); i.value=s.dataset.fldp+'/'; i.focus(); FLD.err=''; fldDraw(); fldSuggest(); return; }
  if(!t.closest('#fldbox,#toast')) fldClose();
},true);
document.addEventListener('input',e=>{
  if(!e.target||e.target.id!=='fldin') return;
  FLD.err=''; fldDraw(); clearTimeout(FLD.tm); FLD.tm=setTimeout(fldSuggest,120);
});
document.addEventListener('change',e=>{ if(e.target&&e.target.id==='fldname') FLD.offer=e.target.checked; });
document.addEventListener('keydown',e=>{
  if(!FLD.open) return;
  if(e.key==='Escape'&&!(e.target.closest&&e.target.closest('#termpane'))){ e.stopImmediatePropagation(); fldClose(); return; }
  if(e.target.id==='fldin'&&e.key==='Enter'&&!e.isComposing){ e.preventDefault(); fldSave(); }
},true);

/* ---- a session needs a folder: the start error offers "Set folder"; and a recent edit reaches the server first ---- */
const openSession2=openSession;
openSession=async function(p,o){
  if(ST.dirty||ST.t){ clearTimeout(ST.t); ST.t=0; await storeFlush(); }
  for(let k=0;k<20&&ST.saving;k++) await new Promise(r=>setTimeout(r,100));
  return openSession2(p,o);
};
window.__deskFolder={FLD,open:folderOpen};      // for tests
