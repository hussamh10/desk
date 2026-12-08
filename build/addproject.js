/* ================= addproject.js: the "Add a project" dialog, and the "+ Project" / "+ Area" buttons of the home edit mode =================
   build.py puts this file after share.js. It uses folder.js (fldHome, FLD.list), store.js (sfetch, storeFlush) and the page's NEWP, saveLayout, setProject.
   One dialog: Folder (Choose…, up to five suggested folders), Name, Area, Description. Create adds the project the way the page always did:
   a record in E.layout.added ({id, dir}), the name and the one-line description (the project's status line, "Where it stands") as project fields in edits.json,
   and the new area (if any) in E.layout.areas. The server checks the folder each time (GET /api/folders?check=1&path=...), before the dialog enables its other fields
   and again when Create is pressed.
   Folder choice: in the Mac app, the native picker (message `pickfolder`, the answer `folder` comes to window.__deskNative, the same bridge as folder.js).
   In a browser, a compact list of sub-folders (GET /api/folders) under a text field. */
const AP={open:false,dir:'',name:'',nameDirty:false,area:'',err:'',busy:false,browse:false,sug:[],sugDone:false,pickId:'',from:null};
const AREAIN={open:false,v:''};          // the inline "+ Area" input of the home edit mode
const apPretty=n=>{ const t=String(n||'').replace(/[-_]+/g,' ').replace(/\s+/g,' ').trim(); return t?t.charAt(0).toUpperCase()+t.slice(1):''; };
const apEl=id=>document.getElementById(id);
const apAreaVal=()=>{ const s=apEl('aparea'); return s?s.value:''; };
const apAreaName=()=>apAreaVal()==='__new__'?(apEl('apnewarea').value||'').trim():apAreaVal();
const apReady=()=>!!(AP.dir&&(apEl('apname').value||'').trim()&&apAreaName());

(function(){
  const bk=document.createElement('div'); bk.id='apbk'; bk.hidden=true;
  bk.innerHTML=`<div id="apbox" role="dialog" aria-modal="true" aria-labelledby="apt" aria-describedby="apd">
    <h2 id="apt">Add a project</h2>
    <p id="apd">A project is a folder on your Mac. Claude sessions run in it.</p>
    <div class="ap-f"><div class="ap-l" id="aplf">Folder</div>
      <div class="ap-row"><button class="btn sm" id="apchoose" aria-describedby="appath">Choose…</button><span class="ap-path none" id="appath">No folder chosen yet</span></div>
      <div class="ap-br" id="apbr" hidden>
        <input id="apin" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="Folder path" placeholder="~/Documents/my-project">
        <ul class="ap-ls" id="apls"></ul>
        <div class="ap-brf"><button class="textbtn" id="apbrx">Close</button><button class="btn sm" id="apuse">Use this folder</button></div></div>
      <div class="ap-chips" id="apchips" hidden></div>
      <div class="ap-err" id="aperr" role="alert" hidden></div></div>
    <div class="ap-f"><label class="ap-l" for="apname">Name</label><input class="ap-in" id="apname" type="text" maxlength="80" autocomplete="off" disabled></div>
    <div class="ap-f"><label class="ap-l" for="aparea">Area</label><select class="ap-in" id="aparea" disabled></select>
      <input class="ap-in" id="apnewarea" type="text" maxlength="60" autocomplete="off" placeholder="Name of the new area" aria-label="Name of the new area" hidden></div>
    <div class="ap-f"><label class="ap-l" for="apdesc">Description <span>(optional)</span></label><input class="ap-in" id="apdesc" type="text" maxlength="200" autocomplete="off" placeholder="One line about the project" disabled></div>
    <div class="ap-foot"><button class="textbtn" id="apcancel">Cancel</button><button class="btn pri" id="apcreate" disabled>Create</button></div></div>`;
  document.body.appendChild(bk);
  new MutationObserver(()=>{ if(window.__deskNRect) window.__deskNRect(); }).observe(bk,{attributes:true,attributeFilter:['hidden']});          // native.js: hide the native terminal under the dialog
})();

function apDefaultArea(want){
  if(want&&D.areas.includes(want)) return want;
  return D.areas.find(a=>a.toLowerCase()!=='other')||D.areas[0]||'__new__';
}
function apOpen(o){
  if(AP.open) return; o=o||{};
  if(typeof PANEL!=='undefined'&&PANEL) setPanel(false);
  Object.assign(AP,{open:true,dir:'',name:'',nameDirty:false,err:'',busy:false,browse:false,pickId:'',from:document.activeElement});
  apEl('apname').value=''; apEl('apdesc').value=''; apEl('apnewarea').value=''; apEl('apin').value='~/';
  const sel=apEl('aparea');
  sel.innerHTML=D.areas.map(a=>`<option value="${esc(a)}">${esc(a)}</option>`).join('')+'<option value="__new__">New area…</option>';
  sel.value=apDefaultArea(o.area); apEl('apnewarea').hidden=sel.value!=='__new__';
  apEl('apbk').hidden=false; apDraw();
  apEl('apchoose').focus();
  apSuggest();
}
function apClose(restore){
  AP.open=false; AP.pickId=''; apEl('apbk').hidden=true;
  const f=AP.from; AP.from=null; if(restore!==false&&f&&f.isConnected&&f.focus) try{ f.focus(); }catch(e){}
}
function apDraw(){
  const has=!!AP.dir, nm=apEl('apname'), ar=apEl('aparea'), de=apEl('apdesc'), na=apEl('apnewarea');
  [nm,ar,de,na].forEach(x=>{ x.disabled=!has; });
  if(has&&document.activeElement!==nm) nm.value=AP.name;
  const pa=apEl('appath'); pa.textContent=has?fldHome(AP.dir):'No folder chosen yet'; pa.classList.toggle('none',!has); pa.title=has?AP.dir:'';
  apEl('apchoose').textContent=has?'Change…':'Choose…';
  na.hidden=ar.value!=='__new__';
  const e=apEl('aperr'); e.hidden=!AP.err; e.textContent=AP.err;
  apEl('apbr').hidden=NATIVE||!AP.browse;
  const cb=apEl('apchips'); cb.hidden=!AP.sug.length||AP.browse;
  apEl('apcreate').disabled=!apReady()||AP.busy;
}
/* ---- choosing the folder ---- */
async function apSetFolder(path){
  path=String(path||'').trim().replace(/\/+$/,''); if(!path){ AP.err=NATIVE?'Choose a folder first.':'Type the path of a folder first.'; return apDraw(); }
  let r; try{ r=await sfetch('GET','/api/folders?check=1&path='+encodeURIComponent(path)); }catch(e){ r={ok:false,j:{error:'The desk server did not answer.'}}; }
  if(!AP.open) return;
  if(!r.ok){ AP.err=r.j.error||('The desk server answered '+r.status); return apDraw(); }
  AP.err=''; AP.dir=r.j.path; AP.browse=false;
  if(!AP.nameDirty) AP.name=apPretty(r.j.name);
  apDraw();
  const nm=apEl('apname'); nm.focus(); nm.select();
}
function apChoose(){
  if(NATIVE){
    AP.pickId='a'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
    try{ window.webkit.messageHandlers.desk.postMessage({type:'pickfolder',id:AP.pickId}); }
    catch(e){ AP.err='The app did not open the folder picker.'; apDraw(); }
    return;
  }
  AP.browse=!AP.browse; apDraw();
  if(AP.browse){ const i=apEl('apin'); i.focus(); i.setSelectionRange(i.value.length,i.value.length); apList(); }
}
if(NATIVE){ const nat1=window.__deskNative; window.__deskNative=function(m){
  if(m&&m.type==='folder'&&AP.open&&m.id&&m.id===AP.pickId){ AP.pickId=''; if(typeof m.path==='string'&&m.path) apSetFolder(m.path); return; }
  if(nat1) nat1(m); }; }
async function apDirList(dir){          // the sub-folders of dir, two levels deep (the same call and cache as folder.js)
  let L=FLD.list[dir];
  if(!L||Date.now()-L.t>10000){
    let r=null; try{ r=await sfetch('GET','/api/folders?path='+encodeURIComponent(dir)); }catch(e){}
    L=FLD.list[dir]={t:Date.now(),rows:r&&r.ok?(r.j.folders||[]):[]};
  }
  return L.rows;
}
async function apList(){          // the compact list under the path field (browser only)
  if(NATIVE||!AP.open||!AP.browse) return;
  const inp=apEl('apin'), ul=apEl('apls'), v=inp.value;
  const i=v.lastIndexOf('/'), dir=i>=0?v.slice(0,i+1):'~/', frag=(i>=0?v.slice(i+1):v).toLowerCase();
  const rows=await apDirList(dir); if(inp.value!==v) return;
  const items=[]; rows.forEach(f=>{ items.push({label:f.name,path:f.path,lvl:1}); (f.children||[]).forEach(c=>items.push({label:f.name+'/'+c.name,path:c.path,lvl:2})); });
  const hit=items.filter(x=>!frag||x.label.toLowerCase().includes(frag))
    .sort((a,b)=>(+!a.label.toLowerCase().startsWith(frag))-(+!b.label.toLowerCase().startsWith(frag))||a.lvl-b.lvl||a.label.localeCompare(b.label)).slice(0,8);
  ul.innerHTML=hit.map(x=>`<li><button class="ap-s" data-app="${esc(x.path)}" title="${esc(x.path)}">${esc(x.label)}</button></li>`).join('')||'<li class="ap-none">No folders here.</li>';
}
const AP_PARENTS=['projects','developer','code','dev','src','repos','github','work','documents','desktop'];
const AP_SKIP=['library','applications','public','movies','music','pictures'];
async function apSuggest(){          // up to five folders of the home folder: sub-folders of the usual project places first, then the top folders
  const rows=await apDirList('~/'); if(!AP.open) return;
  const out=[];
  AP_PARENTS.forEach(par=>{ rows.filter(f=>f.name.toLowerCase()===par).forEach(f=>(f.children||[]).forEach(c=>out.push({label:f.name+'/'+c.name,path:c.path}))); });
  rows.filter(f=>!AP_SKIP.includes(f.name.toLowerCase())&&!AP_PARENTS.includes(f.name.toLowerCase())).forEach(f=>out.push({label:f.name,path:f.path}));
  AP.sug=out.slice(0,5); AP.sugDone=true;
  apEl('apchips').innerHTML=AP.sug.map(x=>`<button class="ap-chip" data-app="${esc(x.path)}" title="${esc(fldHome(x.path))}">${esc(x.label)}</button>`).join('');
  apDraw();
}
/* ---- Create ---- */
async function apCreate(){
  if(!apReady()||AP.busy) return;
  AP.busy=true; apDraw();
  let r; try{ r=await sfetch('GET','/api/folders?check=1&path='+encodeURIComponent(AP.dir)); }catch(e){ r={ok:false,j:{error:'The desk server did not answer.'}}; }
  AP.busy=false;
  if(!r.ok){ AP.err=r.j.error||('The desk server answered '+r.status); AP.dir=''; return apDraw(); }
  const name=apEl('apname').value.trim(), desc=apEl('apdesc').value.trim().replace(/\s+/g,' ');
  let area=apAreaName(); const same=D.areas.find(a=>a.toLowerCase()===area.toLowerCase()); if(same) area=same; else D.areas.push(area);
  const p=Object.assign(NEWP(),{id:'p-'+Date.now().toString(36),area,dir:r.j.path});
  D.projects.push(p); saveLayout(); setProject(p,'name',name); if(desc) setProject(p,'status',desc);
  clearTimeout(ST.t); ST.t=0; await storeFlush();           // the server must know the project (and its folder) before the page asks for its notes
  apClose(false); S.homeEdit=false;
  openProject(p.id,null);
  autoLoad().then(()=>{ applyAuto(); if(canRender()) render(); }).catch(()=>{});
}
/* ---- events ---- */
document.addEventListener('click',e=>{
  const t=e.target; if(!t.closest) return;
  if(AP.open){
    if(t.closest('#apchoose')){ e.stopPropagation(); apChoose(); return; }
    if(t.closest('#apcancel')){ e.stopPropagation(); apClose(); return; }
    if(t.closest('#apcreate')){ e.stopPropagation(); apCreate(); return; }
    if(t.closest('#apbrx')){ e.stopPropagation(); AP.browse=false; apDraw(); apEl('apchoose').focus(); return; }
    if(t.closest('#apuse')){ e.stopPropagation(); apSetFolder(apEl('apin').value); return; }
    const s=t.closest('.ap-s[data-app]');
    if(s){ e.stopPropagation(); const i=apEl('apin'); i.value=s.dataset.app+'/'; i.focus(); AP.err=''; apDraw(); apList(); return; }
    const c=t.closest('.ap-chip[data-app]'); if(c){ e.stopPropagation(); apSetFolder(c.dataset.app); return; }
    if(!t.closest('#apbox')){ e.stopPropagation(); e.preventDefault(); }           // a click on the page behind the dialog does nothing
    return;
  }
  const ad=t.closest('[data-apadd]');
  if(ad){ e.stopPropagation(); apOpen({area:D.areas[+ad.dataset.apadd]}); return; }
  if(t.closest('#homearea')){ e.stopPropagation(); S.homeEdit=true; AREAIN.open=true; AREAIN.v=''; render(); areaInMount(true); return; }   // the header "Add area": edit mode, with the "+ Area" input open
  if(t.closest('#addarea')){ e.stopPropagation(); AREAIN.open=true; AREAIN.v=''; areaInMount(true); return; }
},true);
document.addEventListener('input',e=>{
  const id=e.target&&e.target.id;
  if(id==='apin'){ AP.err=''; apDraw(); clearTimeout(AP.tm); AP.tm=setTimeout(apList,120); }
  else if(id==='apname'){ AP.nameDirty=true; AP.name=e.target.value; apDraw(); }
  else if(id==='apnewarea'||id==='apdesc') apDraw();
  else if(id==='areain') AREAIN.v=e.target.value;
});
document.addEventListener('change',e=>{
  if(e.target&&e.target.id==='aparea'){ apDraw(); if(e.target.value==='__new__') apEl('apnewarea').focus(); }
});
document.addEventListener('keydown',e=>{
  if(AP.open){
    if(e.key==='Escape'){ e.preventDefault(); e.stopImmediatePropagation(); if(AP.browse&&e.target.closest&&e.target.closest('#apbr')){ AP.browse=false; apDraw(); apEl('apchoose').focus(); } else apClose(); return; }
    if(e.key==='Tab'){
      const f=[...apEl('apbox').querySelectorAll('button,input,select')].filter(x=>!x.disabled&&!x.hidden&&!x.closest('[hidden]')&&x.offsetParent!==null);
      if(!f.length) return;
      const a=document.activeElement, i=f.indexOf(a);
      if(e.shiftKey&&(i<=0)){ e.preventDefault(); f[f.length-1].focus(); }
      else if(!e.shiftKey&&(i<0||i===f.length-1)){ e.preventDefault(); f[0].focus(); }
      e.stopImmediatePropagation(); return;
    }
    if(e.key==='Enter'&&!e.isComposing){
      const t=e.target;
      if(t.id==='apin'){ e.preventDefault(); e.stopImmediatePropagation(); apSetFolder(t.value); return; }
      if(t.tagName==='BUTTON') return;           // Enter on a button presses it
      e.preventDefault(); e.stopImmediatePropagation(); apCreate(); return;
    }
    e.stopPropagation(); return;           // keys do not reach the page behind the dialog
  }
  if(e.target&&e.target.id==='areain'){
    if(e.key==='Enter'&&!e.isComposing){ e.preventDefault(); e.stopImmediatePropagation(); areaInCommit(); }
    else if(e.key==='Escape'){ e.preventDefault(); e.stopImmediatePropagation(); areaInClose(); }
    else e.stopPropagation();
  }
},true);
/* ---- "+ Area": an inline name input after the last area ---- */
function areaInMount(focus){
  const foot=document.querySelector('.homefoot'); if(!foot||!S.homeEdit||!AREAIN.open) return;
  if(!foot.querySelector('#areain')){
    foot.innerHTML='<input id="areain" class="ap-in ap-areain" type="text" maxlength="60" autocomplete="off" spellcheck="false" placeholder="Name of the new area" aria-label="Name of the new area"><span class="ap-hint">Enter adds it. Esc cancels.</span>';
    const i=apEl('areain'); i.value=AREAIN.v;
    i.addEventListener('blur',()=>{ setTimeout(()=>{ if(AREAIN.open&&i.isConnected&&document.activeElement!==i&&document.hasFocus()) areaInClose(); },0); });
    focus=true;
  }
  if(focus){ const i=apEl('areain'); i.focus(); i.setSelectionRange(i.value.length,i.value.length); i.scrollIntoView({block:'nearest'}); }
}
function areaInClose(){ AREAIN.open=false; AREAIN.v=''; if(S.homeEdit) render(); }
function areaInCommit(){
  const v=(apEl('areain').value||'').replace(/\s+/g,' ').trim(); if(!v) return;
  if(D.areas.some(a=>a.toLowerCase()===v.toLowerCase())){ notice('There is an area called '+v+' already.'); return; }
  AREAIN.open=false; AREAIN.v='';
  D.areas.push(v); saveLayout(); render();
  const h=document.querySelector(`.area[data-ai="${D.areas.length-1}"]`); if(h) h.scrollIntoView({block:'nearest'});
}
const _renderAp=render;
render=function(){ _renderAp.apply(this,arguments); if(S.view!=='home'||!S.homeEdit) AREAIN.open=false; else areaInMount(false); };
window.__deskAP={AP,open:apOpen};      // for tests
