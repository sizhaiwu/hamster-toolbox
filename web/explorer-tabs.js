'use strict';

// Guest and transient workspaces stay within the current browser tab.
// Store navigation only: never cache credentials, file versions or mutations.
let fileTabs=[],activeFileTab='',future=[],navigationAbort=null,workspaceStorageOK=true,scrollRestorePending=null;
const maxFileTabs=20,maxTabHistory=40;
// Closed tabs are local to this window and login. Only keep navigation
// state, never recycle-bin items, file objects, selection or credentials.
const closedFileTabs=[];
const directorySelectionMemory=Symbol('directory-selection');
// A pane can become a top-level tab. Share only in-memory identity with
// same-origin pane frames, never serialize it in the saved workspace.
const directoryIdentity=Symbol.for('hamster.explorer.directory-identity');
function folderTracking(location){
  if(!windowsShellEnabled()||!location?.path)return {};
  return {FollowFolder:true,FolderRef:location[directoryIdentity]||''};
}
function followFolderRedirect(data,snapshot,options){
  const {Redirect:folder,Gone:gone}=data;
  const previous=snapshot?.[directorySelectionMemory];
  let selectionSnapshot=null;
  if(!gone&&previous){
    const prefix=options.from.replace(/[\\/]+$/,'')+separator();
    const remap=value=>value?.startsWith(prefix)?join(folder,value.slice(prefix.length)):'';
    selectionSnapshot={[directorySelectionMemory]:{paths:previous.paths.map(remap).filter(Boolean),anchor:remap(previous.anchor),focused:remap(previous.focused)}};
  }
  return navigate(folder,{remember:false,mode:options.mode,searchOverride:gone?'':options.search,
    page:gone?0:options.page,scroll:gone?0:options.scroll,selectionSnapshot,force:true,operation:options.operation,
    followed:gone?'parent':'move',previousFolder:options.from});
}
const pendingSearchFocus=new WeakMap();
function captureDirectorySelection(location){
 const focused=document.activeElement?.closest('#entries .entry')?.dataset.path||'';
 location[directorySelectionMemory]={paths:[...selection],anchor:selectionAnchor,focused};return location;
}
function restoreDirectorySelection(location){
 const saved=location?.[directorySelectionMemory];if(!saved)return '';
 const visible=new Set(rows.map(item=>item.Path));
 for(const item of saved.paths)if(visible.has(item))selection.add(item);
 selectionAnchor=visible.has(saved.anchor)?saved.anchor:[...selection][0]||'';
 return visible.has(saved.focused)?saved.focused:[...selection][0]||'';
}

// A drop or "Move to" may target a different tab. Reveal the latest move
// once on arrival, without changing tabs or persisting names in the workspace.
let pendingMovedSelection=null;
function rememberMovedSelection(targetRoot,folder,names){
 pendingMovedSelection=names.length?{root:targetRoot,folder:explorerDragPath(folder),names,expires:Date.now()+120000}:null;
}
function movedSelectionFor(targetRoot,folder){
 const pending=pendingMovedSelection;
 if(!pending)return null;
 if(Date.now()>pending.expires){pendingMovedSelection=null;return null}
 return pending.root===targetRoot&&pending.folder===explorerDragPath(folder)?pending:null;
}
function restoreMovedSelection(pending){
 if(!pending||pending!==pendingMovedSelection||pending.folder!==explorerDragPath(path)||pending.root!==root)return '';
 pendingMovedSelection=null;
 const paths=pending.names.map(name=>join(path,name));
 return restoreDirectorySelection({[directorySelectionMemory]:{paths,anchor:paths[0],focused:paths[0]}});
}

function restoreExplorerWorkspace(){return local&&window.toolboxSettings?.RestoreTabs&&!window.toolboxDesktopMedia?.standalone}
// Keep each detached window's history private on reload. Only its navigation
// snapshot is shared with the next detached window, never with the main one.
function detachedExplorer(){return window.hamsterDesktop?.workspaceWindow===true}
function tabStorage(){return restoreExplorerWorkspace()&&!detachedExplorer()?localStorage:sessionStorage}
function savedWorkspaceKey(){return detachedExplorer()?'detachedWorkspace':'workspace'}
function activeTab(){return fileTabs.find(tab=>tab.id===activeFileTab)}
function workspaceKey(){return 'hamster.files.tabs.v1.'+(local?'local':'guest')}
function forgetTabs(){if(!window.explorerPanes?.child)try{tabStorage().removeItem(workspaceKey())}catch{}fileTabs=[];activeFileTab='';closedFileTabs.length=0;pendingMovedSelection=null;window.explorerPanes?.reset()}
function tabID(){return 'tab-'+(globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2))}
function allowedLocation(location){
  if(!location||typeof location.path!=='string'||location.path.length>32768||typeof location.root!=='string')return false;
  if(local)return location.root==='';
  return !/^[\\/]|[:\x00]/.test(location.path)&&!location.path.split(/[\\/]/).includes('..')&&Boolean(boot?.Roots?.some(item=>item.ID===location.root));
}
function restoreHistoryLocation(value){
  const result={root:value.root,path:value.path,offset:Number.isInteger(value.offset)?Math.max(0,Math.min(Number.MAX_SAFE_INTEGER,value.offset)):0,scroll:Number.isFinite(value.scroll)?Math.max(0,Math.min(20000000,value.scroll)):0};
  if(typeof value.search==='string')result.search=value.search.slice(0,256);
  result.recursive=value.recursive===true;
  if(validExplorerSort(value.sort))result.sort=value.sort;
  if(['asc','desc'].includes(value.order))result.order=value.order;
  if(validExplorerLayout(value.view))result.view=value.view;
  return result;
}
function newTabState(location={root,path}){
  return {id:tabID(),root:location.root,path:location.path,back:[],forward:[],search:'',recursive:false,sort:defaultSort,order:defaultOrder,view:defaultView,offset:0,scroll:0};
}
function rememberTab(){
  const tab=activeTab();if(!tab||tab.bin)return;
  const scroll=scrollRestorePending?.tab===activeFileTab?scrollRestorePending.value:loading?tab.scroll:Math.max(0,window.scrollY||0);
  if(!loading)captureDirectorySelection(tab);
  Object.assign(tab,{root,path,back:history.slice(-maxTabHistory),forward:future.slice(-maxTabHistory),search:$('search').value.slice(0,256),recursive:$('searchRecursive').checked,sort:sortKey,order:sortOrder,view,offset,scroll});
}
// A virtual bin tab stores no paths, file keys, searches or selection state.
function workspaceTab({id,root,path,search,recursive,sort,order,view,offset,scroll,bin,group}){
  return {id,root,path,search,recursive,sort,order,view,offset,scroll,...(bin?{bin:true}:group?{group}:{})};
}
let serverWorkspaceTimer;
function persistTabs(flush=false){
  if(!activeFileTab)return;
  if(window.explorerPanes?.child){window.explorerPanes.publish();return}
  if(window.hamsterDesktop)window.dispatchEvent(new Event('hamster-desktop-workspace'));
  try{
    const saved=fileTabs.map(tab=>({...workspaceTab(tab),back:tab.back,forward:tab.forward}));
    let value=JSON.stringify({version:1,active:activeFileTab,tabs:saved});
    if(value.length>1024*1024)value=JSON.stringify({version:1,active:activeFileTab,tabs:saved.map(tab=>({...tab,back:[],forward:[]}))});
    tabStorage().setItem(workspaceKey(),value);workspaceStorageOK=true;
    clearTimeout(serverWorkspaceTimer);
    if(restoreExplorerWorkspace()){
      const workspace={version:1,active:activeFileTab,tabs:saved.map(workspaceTab)};
      const change={[savedWorkspaceKey()]:workspace};
      if(flush){fetch(endpoint('api/preferences'),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Hamster-Browser':'1'},body:JSON.stringify(change),keepalive:true}).catch(()=>{})}
      else serverWorkspaceTimer=setTimeout(()=>savePreferences(change),300);
      // A new window can open before the debounced write reaches the server.
      if(detachedExplorer())localStorage.setItem(workspaceKey()+'.detached',JSON.stringify(workspace));
    }

  }catch{workspaceStorageOK=false}
}
function restoreTabs(){
  fileTabs=[];activeFileTab='';closedFileTabs.length=0;
  if(window.explorerPanes?.child){window.explorerPanes.restore();return}
  try{
    const restoreWindow=restoreExplorerWorkspace();
    const initial=restoreWindow&&window.hamsterDesktop?.initialWorkspace?.tabs;
    const previous=restoreWindow&&boot.Preferences?.[savedWorkspaceKey()];
    let text=initial?.tabs?.length?JSON.stringify(initial):tabStorage().getItem(workspaceKey());
    if(!text&&restoreWindow){
      if(detachedExplorer())text=localStorage.getItem(workspaceKey()+'.detached');
      if(!text&&previous)text=JSON.stringify(previous);
      // On first use, start with a copy of the main window's tabs.
      if(!text&&detachedExplorer())text=localStorage.getItem(workspaceKey())||JSON.stringify(boot.Preferences?.workspace);
    }
    if(text&&text.length<=1024*1024){
      const saved=JSON.parse(text);
      if(saved.version===1&&Array.isArray(saved.tabs)){
        const ids=new Set();
        for(const item of saved.tabs.slice(0,maxFileTabs)){
          if(!allowedLocation(item))continue;
          if(item.bin&&(!windowsShellEnabled()||item.bin!==true||item.path||item.root||fileTabs.some(tab=>tab.bin)))continue;
          const tab=newTabState(item);
          if(typeof item.id==='string'&&/^[a-z0-9_-]{1,80}$/i.test(item.id)&&!ids.has(item.id))tab.id=item.id;
          ids.add(tab.id);
          if(item.bin){tab.bin=true;fileTabs.push(tab);continue}
          const group=item.group??(initial?previous?.tabs?.find(t=>t.id===tab.id)?.group:null);
          if(typeof group==='string'&&/^[a-z0-9_-]{1,80}$/i.test(group)&&fileTabs.filter(t=>t.group===group).length<4)tab.group=group;
          tab.back=Array.isArray(item.back)?item.back.filter(allowedLocation).slice(-maxTabHistory).map(restoreHistoryLocation):[];
          tab.forward=Array.isArray(item.forward)?item.forward.filter(allowedLocation).slice(-maxTabHistory).map(restoreHistoryLocation):[];
          tab.search=typeof item.search==='string'?item.search.slice(0,256):'';
          tab.recursive=item.recursive===true;
          tab.sort=validExplorerSort(item.sort)?item.sort:'name';
          tab.order=['asc','desc'].includes(item.order)?item.order:tab.sort==='name'?'asc':'desc';
          tab.view=validExplorerLayout(item.view)?item.view:view;
          tab.offset=Number.isInteger(item.offset)?Math.max(0,Math.min(Number.MAX_SAFE_INTEGER,item.offset)):0;
          tab.scroll=Number.isFinite(item.scroll)?Math.max(0,Math.min(20000000,item.scroll)):0;
          fileTabs.push(tab);
        }
        if(fileTabs.some(tab=>tab.id===saved.active))activeFileTab=saved.active;
      }
    }
  }catch{workspaceStorageOK=false}
  if(!fileTabs.length)fileTabs.push(newTabState({root:local?'':boot.Roots[0]?.ID||'',path:''}));
  if(!activeFileTab)activeFileTab=fileTabs[0].id;
}
function sharedLocationName(id){
  const share=boot?.Roots?.find(item=>item.ID===id);if(!share)return '共享目录';
  const same=boot.Roots.filter(item=>item.Name===share.Name);
  return share.Name+(same.length>1?' '+(same.findIndex(item=>item.ID===id)+1):'');
}
function locationDetails(location){
  const windows=local&&separator()==='\\',split=windows?/[\\/]+/:/\/+/,parts=location.path.split(split).filter(Boolean);
  let anchor=local?'/':sharedLocationName(location.root),folders=parts;
  if(windows){
    if(/^[\\/]{2}/.test(location.path)){anchor='\\\\'+parts.slice(0,2).join('\\');folders=parts.slice(2)}
    else{anchor=parts[0]?.toUpperCase()||'';folders=parts.slice(1)}
  }
  const name=folders.at(-1)||(isExplorerNetworkServer(location.path)?parts[0]:local?(location.path?(windows?anchor+'\\':'/'):'此电脑'):anchor);
  const normalized=windows?location.path.replace(/[\\/]+/g,'/').replace(/\/+$/,'').toLowerCase():location.path.replace(/\/+$/,'')||'/';
  return {name,anchor,parents:folders.slice(0,-1),key:JSON.stringify([location.root||'',normalized]),title:local?(location.path||'此电脑'):anchor+(location.path?'/'+location.path:''),windows};
}
function locationDisplay(location,peers,{showDuplicateDrive=false}={}){
  const current=locationDetails(location),nameKey=name=>current.windows?name.toLowerCase():name;
  const matches=peers.map(locationDetails).filter(item=>nameKey(item.name)===nameKey(current.name));
  if(matches.every(item=>item.key===current.key)){
    const showDrive=showDuplicateDrive&&matches.length>1&&current.windows&&/^[A-Z]:$/.test(current.anchor);
    return {...current,context:showDrive?current.anchor:''};
  }
  const context=(item,depth)=>{
    const parents=item.parents.slice(-depth),tail=depth?parents.join(item.windows?'\\':'/'):'';
    if(!tail)return item.anchor||'此电脑';
    const omitted=depth<item.parents.length;
    return item.windows?item.anchor+'\\'+(omitted?'…\\':'')+tail:local?(omitted?'…/':'/')+tail:item.anchor+'/'+(omitted?'…/':'')+tail;
  };
  for(let depth=0;depth<=current.parents.length;depth++){
    const text=context(current,depth);
    if(matches.every(item=>item.key===current.key||nameKey(context(item,depth))!==nameKey(text)))return {...current,context:text};
  }
  return {...current,context:current.title};
}
function labelLocation(target,display,prefix=''){
  const name=document.createElement('span');name.className='location-name';name.textContent=prefix+display.name;target.replaceChildren(name);
  if(display.context){const context=document.createElement('span');context.className='location-context';context.textContent=display.context;target.append(context)}
  target.title=display.title;
}
function updateTabScrollButtons(){
  const strip=$('fileTabs');
  $('fileTabsPrev').disabled=strip.scrollLeft<=2;
  $('fileTabsNext').disabled=strip.scrollWidth-strip.clientWidth-strip.scrollLeft<=2;
}
function revealActiveFileTab(){
  const strip=$('fileTabs'),current=document.getElementById(window.explorerPanes?.focusedID?.()||activeFileTab);
  // Compare against the whole slot, including both arrows, so that they
  // disappear as soon as the tabs would fit without them.
  const width=strip.parentElement.clientWidth||strip.clientWidth;
  const overflow=width>0&&strip.scrollWidth>width+1;
  $('fileTabsPrev').hidden=$('fileTabsNext').hidden=!overflow;
  if(!current||!overflow)return;
  const box=current.parentElement.getBoundingClientRect(),area=strip.getBoundingClientRect();
  // DOM rectangles include Explorer zoom, scrollLeft is in unscaled pixels.
  const zoom=strip.currentCSSZoom||(strip.offsetWidth?area.width/strip.offsetWidth:1);
  // Leave the active label clear of the fade at either end of the strip.
  const inset=Math.max(0,Math.min(14*zoom,(area.width-box.width)/2));
  if(box.left<area.left+inset)strip.scrollLeft-=Math.ceil((area.left+inset-box.left)/zoom);
  else if(box.right>area.right-inset)strip.scrollLeft+=Math.ceil((box.right-area.right+inset)/zoom);
  updateTabScrollButtons();
}
function bindTabScrolling(){
  const strip=$('fileTabs');
  for(const [id,icon,label,step] of [
    ['fileTabsPrev','back','向左滚动标签栏',-1],['fileTabsNext','forward','向右滚动标签栏',1]
  ]){
    const button=$(id);
    button.append(controlIcon(icon));explorerHint(button,label);
    button.onclick=()=>{strip.scrollLeft+=step*Math.max(1,strip.clientWidth-32)};
  }
  strip.addEventListener('scroll',updateTabScrollButtons,{passive:true});
  strip.addEventListener('wheel',event=>{
    if(event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||
      Math.abs(event.deltaX)>=Math.abs(event.deltaY)||strip.scrollWidth<=strip.clientWidth+1)return;
    event.preventDefault();
    const unit=event.deltaMode===1?16:event.deltaMode===2?strip.clientWidth:1;
    strip.scrollLeft+=event.deltaY*unit;
  },{passive:false});
  // The sidebar, zoom and the live transfer indicator also resize the slot.
  if(window.ResizeObserver)new ResizeObserver(revealActiveFileTab).observe(strip.parentElement);
}
function renderTabs(){
  if(window.explorerPanes?.child)return;
  const strip=$('fileTabs');strip.replaceChildren();
  const folders=fileTabs.filter(tab=>!tab.bin);
  for(const tab of fileTabs){
    const wrap=document.createElement('div');wrap.className='browser-tab'+(tab.id===activeFileTab?' active':'');wrap.setAttribute('role','presentation');
    if(!tab.bin)setExplorerDropFolder(wrap,tab.path,tab.root);
    else wrap.classList.add('bin-tab');
    const display=tab.bin?{name:'回收站',title:'回收站',context:''}:locationDisplay(tab,folders,{showDuplicateDrive:true});
    const title=display.name+(display.context?' · '+display.context:'');
    const label=button('',()=>{if(!navigationSortClickBlocked())switchFileTab(tab.id)},'tab-label');
    labelLocation(label,display);wrap.classList.toggle('has-location',Boolean(display.context));
    if(/^[A-Z]:$/.test(display.context))label.querySelector('.location-context').classList.add('drive-context');
    label.id=tab.id;label.setAttribute('role','tab');label.setAttribute('aria-selected',String(tab.id===activeFileTab));
    label.setAttribute('aria-controls',tab.bin?'recyclePage':'entries');label.tabIndex=tab.id===activeFileTab?0:-1;
    const special=tab.bin?'回收站':local&&!tab.path?'此电脑':'',values={name:()=>special?explorerText(special):title};
    if(special){setExplorerCopy(label.querySelector('.location-name'),special);explorerHint(label,special)}
    else label.setAttribute('aria-label',title);
    if(tab.bin)label.prepend(controlIcon('trash'));
    else label.prepend(explorerIcon(local&&!tab.path?'computer':local&&/^[A-Za-z]:[\\/]?$/.test(tab.path)?'drive':'folder'));
    label.onauxclick=e=>{if(e.button===1){e.preventDefault();closeFileTab(tab.id)}};
    label.onkeydown=e=>{
      if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){showFileTabContext(e,tab.id,label);return}
      if(e.altKey||e.ctrlKey||e.metaKey)return;
      const index=fileTabs.indexOf(tab);let target;
      if(e.key==='ArrowRight')target=fileTabs[(index+1)%fileTabs.length];
      if(e.key==='ArrowLeft')target=fileTabs[(index+fileTabs.length-1)%fileTabs.length];
      if(e.key==='Home')target=fileTabs[0];if(e.key==='End')target=fileTabs.at(-1);
      if(target){e.preventDefault();switchFileTab(target.id).then(()=>document.getElementById(target.id)?.focus())}
    };
    const close=button('×',()=>closeFileTab(tab.id),'tab-close');explorerCopyAttribute(close,'aria-label','关闭标签页 {name}',values);explorerCopyAttribute(close,'title',fileTabs.length===1?'至少保留一个标签页':'关闭标签页');close.disabled=mutating||fileTabs.length===1;label.disabled=mutating;
    const more=button('···',event=>showFileTabContext(event,tab.id,label),'tab-more');explorerCopyAttribute(more,'title','标签页操作');explorerCopyAttribute(more,'aria-label','标签页操作 {name}',values);more.disabled=mutating;
    wrap.oncontextmenu=event=>showFileTabContext(event,tab.id,label);
    bindNavigationSort(wrap,'tabs',tab.id,'x',moveFileTab,()=>mutating);
    wrap.append(label,more,close);strip.append(wrap);
  }
  $('newTab').disabled=mutating||fileTabs.length>=maxFileTabs;
  if($('paneToggle'))$('paneToggle').disabled=mutating||!!activeTab()?.bin;
  window.explorerPanes?.render();
  requestAnimationFrame(revealActiveFileTab);
}
function moveFileTab(source,target,after=false){
  if(mutating)return;
  const next=reorderNavigation(fileTabs,source,target,after,tab=>tab.id);if(!next)return;
  rememberTab();fileTabs=next;renderTabs();persistTabs();
}
async function duplicateFileTab(id){
  if(mutating||fileTabs.length>=maxFileTabs)return;
  if(window.explorerPanes&&!window.explorerPanes.canLeave())return;
  cancelFileMarquee?.();
  rememberTab();const source=fileTabs.find(tab=>tab.id===id);if(!source||source.bin||!allowedLocation(source))return;
  const copy={...source,id:tabID(),back:source.back.map(item=>({...item})),forward:source.forward.map(item=>({...item}))};
  delete copy.group;
  fileTabs.splice(fileTabs.indexOf(source)+1,0,copy);await switchFileTab(copy.id,{remember:false});
}
async function closeRelatedFileTabs(id,rightOnly=false){
  if(mutating)return;const index=fileTabs.findIndex(tab=>tab.id===id);if(index<0)return;
  const keep=rightOnly?fileTabs.slice(0,index+1):[fileTabs[index]];
  if(window.explorerPanes&&!window.explorerPanes.canLeave())return;
  if(fileTabs.some(tab=>tab.bin&&!keep.includes(tab))&&!recycleTab.close())return;
  cancelFileMarquee?.();
  rememberTab();
  for(let i=fileTabs.length-1;i>=0;i--)if(!keep.includes(fileTabs[i]))rememberClosedTab(fileTabs[i],i);
  fileTabs=keep;
  if(!fileTabs.some(tab=>tab.id===activeFileTab))await switchFileTab(id,{remember:false});else{renderTabs();persistTabs()}
}
const tabTravel={back:[],forward:[]};
function tabDestination(direction){
  if(!optionOn('across'))return;
  const stack=tabTravel[direction];
  while(stack.length&&!fileTabs.some(tab=>tab.id===stack.at(-1)&&tab.id!==activeFileTab))stack.pop();
  return stack.at(-1);
}
function travelTabs(direction){
  const id=tabDestination(direction);
  if(!id||mutating||loading)return;
  tabTravel[direction].pop();
  switchFileTab(id,{travel:direction});
}
async function switchFileTab(id,{remember=true,travel}={}){
  if(mutating){say('请等待当前文件操作结束后再切换标签。',true);return}
  const next=fileTabs.find(tab=>tab.id===id);if(!next)return;
  if((remember||id!==activeFileTab)&&window.explorerPanes?.interceptSwitch(id))return;
  if(next.bin&&viewingRecycleBin()){closeNav();return}
  cancelFileMarquee?.();
  if(viewingRecycleBin())recycleTab.hide();
  if(next.bin)next.previous=activeTab()?.bin?null:activeFileTab;
  if(optionOn('across')&&id!==activeFileTab&&fileTabs.some(tab=>tab.id===activeFileTab)){
    const stack=travel==='back'?tabTravel.forward:tabTravel.back;
    if(!travel)tabTravel.forward.length=0;
    stack.push(activeFileTab);if(stack.length>100)stack.shift();
  }
  if(sizeSaveTimer)saveExplorerSize();
  if(remember)rememberTab();
  closeExplorerPathMenu();closeExplorerPathEditor();
  clearTimeout(searchTimer);navigationAbort?.abort();requestID++;loading=false;
  for(const dialog of document.querySelectorAll('dialog[open]:not(#propertiesDialog):not(#fileEditor):not(#fileEditorDiscard):not(#taskResultDialog):not(#generalSettingsDialog)'))dialog.close();
  clearViewer();closeNav();selection.clear();selectionMode=false;selectionAnchor='';
  activeFileTab=id;root=next.root;path=next.path;history=[...next.back];future=[...next.forward];view=next.view;offset=next.offset;rows=[];total=0;parent='';
  $('search').value=next.search;$('searchRecursive').checked=next.recursive;sortKey=next.sort;sortOrder=next.order;updateExplorerSearchScope();
  if(!window.toolboxDesktopMedia?.standalone)applyLayoutSnapshot(rememberedLayout(root,path)||defaultExplorerLayout());
  $('location').value=local?path:(boot.Roots.find(item=>item.ID===root)?.Name||'共享目录')+(path?'/'+path:'');
  if(next.bin){
    scrollRestorePending=null;
    renderTabs();recycleTab.show();side();persistTabs();return;
  }
  renderTabs();render();breadcrumb();side();persistTabs();
  const navigationRevision=requestID+1;
  const restored=await navigate(path,{remember:false,page:next.offset,scroll:next.scroll,selectionSnapshot:next,restoreLayout:true});
  if(!restored&&!windowsShellEnabled()&&requestID===navigationRevision&&activeFileTab===id&&$('loginPanel').hidden){
    history=[];future=[];next.back=[];next.forward=[];
    const available=await navigate('',{remember:false,scroll:0});
    if(available)say('上次的目录已不存在或无法访问，已返回可用的根目录。',true);
  }
}
function openRecycleTab(){
  if(!windowsShellEnabled()||mutating)return;
  const existing=fileTabs.find(tab=>tab.bin);
  if(existing)return switchFileTab(existing.id);
  if(window.explorerPanes&&!window.explorerPanes.canLeave())return;
  if(fileTabs.length>=maxFileTabs){say('最多打开20个标签页，请先关闭不需要的标签。',true);return}
  const tab=newTabState({root:'',path:''});tab.bin=true;
  fileTabs.push(tab);return switchFileTab(tab.id);
}
function leaveRecyclePage(){
  if(!viewingRecycleBin())return;
  const previous=fileTabs.find(tab=>!tab.bin&&tab.id===activeTab()?.previous)||fileTabs.find(tab=>!tab.bin);
  return previous?switchFileTab(previous.id):openFileTab({root:'',path:''});
}
async function openFileTab(location={root,path}){
  if(window.explorerPanes?.child)return window.explorerPanes.open(location);
  if(window.explorerPanes&&!window.explorerPanes.canLeave())return;
  if(mutating){say('请等待当前文件操作结束后再新建标签。',true);return}
  if(fileTabs.length>=maxFileTabs){say('最多打开20个标签页，请先关闭不需要的标签。',true);return}
  if(!allowedLocation(location))return;
  cancelFileMarquee?.();
  rememberTab();const tab=newTabState(location);fileTabs.push(tab);await switchFileTab(tab.id,{remember:false});
}
async function closeFileTab(id){
  if(mutating||fileTabs.length<=1)return;
  const index=fileTabs.findIndex(tab=>tab.id===id);if(index<0)return;
  if(window.explorerPanes&&!window.explorerPanes.canLeave(id===activeFileTab?null:id))return;
  if(fileTabs[index].bin&&!recycleTab.close())return;
  cancelFileMarquee?.();
  rememberTab();
  const wasActive=id===activeFileTab;
  rememberClosedTab(fileTabs[index],index);
  fileTabs.splice(index,1);
  if(wasActive)await switchFileTab(fileTabs[Math.min(index,fileTabs.length-1)].id,{remember:false});else{renderTabs();persistTabs()}
}
function rememberClosedTab(tab,index){
  const state=tab.bin?{bin:true}:{...workspaceTab(tab),back:tab.back.map(restoreHistoryLocation),forward:tab.forward.map(restoreHistoryLocation)};
  closedFileTabs.push({index,state});
  if(closedFileTabs.length>maxFileTabs)closedFileTabs.shift();
}
function reopenFileTab(){
  if(mutating||!closedFileTabs.length)return;
  if(window.explorerPanes&&!window.explorerPanes.canLeave())return;
  if(fileTabs.length>=maxFileTabs){say('最多打开20个标签页，请先关闭不需要的标签。',true);return}
  while(closedFileTabs.length){
    const {state,index}=closedFileTabs.pop();
    if(state.bin){
      if(!windowsShellEnabled()||fileTabs.some(tab=>tab.bin))continue;
    }else if(!allowedLocation(state))continue;
    const tab=state.bin?{...newTabState({root:'',path:''}),bin:true}:
      {...state,id:tabID(),back:state.back.filter(allowedLocation),forward:state.forward.filter(allowedLocation)};
    delete tab.group;
    fileTabs.splice(index,0,tab);
    return switchFileTab(tab.id);
  }
}
// Keep default navigation available even if the optional settings UI is not loaded.
const explorerShortcutDefaults={
  newTab:['Ctrl+T'],closeTab:['Ctrl+W','Ctrl+F4'],reopenTab:['Ctrl+Shift+T'],split:['Ctrl+Shift+S'],
  prevTab:['Ctrl+Shift+Tab','Ctrl+PageUp'],nextTab:['Ctrl+Tab','Ctrl+PageDown'],
  ...Object.fromEntries(Array.from({length:9},(_,i)=>['tab'+(i+1),['Ctrl+'+(i+1)]])),
  search:['Ctrl+F'],location:['Ctrl+L','Alt+D'],recent:['F4'],refresh:['F5','Ctrl+R'],
  back:['Alt+ArrowLeft','Backspace'],forward:['Alt+ArrowRight'],up:['Alt+ArrowUp'],hidden:['Ctrl+H'],
  newFolder:['Ctrl+Shift+N'],rename:['F2'],properties:['Alt+Enter'],remove:['Delete'],removePermanent:['Shift+Delete'],selectAll:['Ctrl+A'],
  cut:['Ctrl+X'],copy:['Ctrl+C'],paste:['Ctrl+V'],undo:['Ctrl+Z'],redo:['Ctrl+Y','Ctrl+Shift+Z']
};
function explorerShortcutKey(event){
  // Use the physical number row even on layouts where digits require Shift.
  const key=/^Digit[0-9]$/.test(event.code)?event.code.at(-1):event.key?.length===1?event.key.toUpperCase():event.key;
  return (event.ctrlKey||event.metaKey?'Ctrl+':'')+(event.altKey?'Alt+':'')+(event.shiftKey?'Shift+':'')+key;
}
const explorerShortcuts=window.explorerShortcuts={
  bindings:explorerShortcutDefaults,
  label(id){return this.bindings[id]?.join(' / ')||''},
  hint(node,label,id){
    const keys=this.label(id);
    const description=()=>label.endsWith('）')?explorerText(label).replace(/\s*[（(][^()（）]+[）)]$/,''):explorerText(label);
    explorerCopyAttribute(node,'title',keys?'{label} ({keys})':'{label}',{label:description,keys});
  },
  match(event){
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.getModifierState?.('AltGraph'))return '';
    const key=explorerShortcutKey(event);
    // Preserve native editing even when a text shortcut was moved to a tab,
    // location or search command that otherwise works in the address bar.
    if(/^(?:Shift\+Delete|(?:Ctrl\+)?(?:Backspace|Delete|Insert)|Ctrl\+(?:Shift\+)?(?:[ACVXYZ]|Arrow(?:Up|Down|Left|Right)|Home|End))$/.test(key)&&
       document.activeElement?.closest('textarea,input:not([type=checkbox]):not([type=radio]),[contenteditable]:not([contenteditable=false])'))return '';
    return Object.keys(this.bindings).find(id=>this.bindings[id].includes(key))||'';
  },
  run(id){
    if(mutating||!activeFileTab||$('app').hidden||explorerBlockingDialog())return;
    closeContextMenu();closeExplorerColumnsMenu();
    if(id==='newTab')return openFileTab();
    if(id==='reopenTab')return reopenFileTab();
    if(id==='closeTab')return closeFileTab(activeFileTab);
    if(id==='split')return window.explorerPanes?.toggle();
    const step=id==='prevTab'?-1:id==='nextTab'?1:0;
    const target=step?fileTabs[(fileTabs.indexOf(activeTab())+step+fileTabs.length)%fileTabs.length]:
      id==='tab9'?fileTabs.at(-1):fileTabs[Number(id.slice(3))-1];
    if(target&&target.id!==activeFileTab)return switchFileTab(target.id);
  }
};
// Capture before the code editor and media controls handle the key. A close
// in a viewer must never fall through to the directory tab behind it.
function closeExplorerContentShortcut(event){
  if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.altKey||event.shiftKey||
     !(event.ctrlKey||event.metaKey)||event.key?.toLowerCase()!=='w')return;
  const viewer=$('viewer'),editor=$('fileEditor');
  const floating=document.activeElement?.closest('.floating-window');
  const editing=editor.open&&!viewer.open&&(editor.classList.contains('editor-expanded')||editor.contains(document.activeElement));
  const properties=document.activeElement?.closest('#propertiesDialog');
  if(!viewer.open&&!editing&&!floating&&!properties)return;
  event.preventDefault();event.stopImmediatePropagation();
  if(event.repeat||document.querySelector('dialog[open]:not(#viewer):not(#fileEditor):not(#propertiesDialog)'))return;
  if(properties){
    $('propertiesClose').click();
  }else if(editing){
    if(fileEdit&&!savingEditor())closeEditorTab(fileEdit);
  }else if(viewer.open){
    viewer.close();
  }else{
    const win=floatingWindows.get(floating.id);
    if(win)closeFloating(win);
  }
}
function explorerWorkspaceShortcut(event){
  if($('app').hidden||!activeFileTab||window.toolboxDesktopMedia?.standalone||explorerBlockingDialog())return;
  const focus=document.activeElement;
  if(focus?.closest('.floating-window,video,audio,[contenteditable]:not([contenteditable=false]),textarea,select,#fileEditor,#inlineRenameInput'))return;
  const id=explorerShortcuts.match(event);
  if(!id||!['refresh','newFolder','newTab','closeTab','reopenTab','prevTab','nextTab','split'].includes(id)&&!/^tab[1-9]$/.test(id))return;
  if(id==='newFolder'&&viewingRecycleBin())return;
  event.preventDefault();
  if(event.repeat||mutating)return;
  if(id==='refresh'||id==='newFolder'){
    closeContextMenu();closeExplorerColumnsMenu();
    $(viewingRecycleBin()?'recycleRefresh':id).click();
  }else if(!window.explorerPanes?.hostAction(id,event))explorerShortcuts.run(id);
}
function updateTabActions(){
  $('back').disabled=loading||mutating||(!history.length&&!tabDestination('back'));
  $('forward').disabled=loading||mutating||(!future.length&&!tabDestination('forward'));
  const selectedFolders=selected();$('openFolderTab').hidden=selectedFolders.length!==1||!(selectedFolders[0]?.Dir||selectedFolders[0]?.Kind==='shortcut');
  $('openFolderTab').disabled=loading||mutating;
  $('newTab').disabled=mutating||fileTabs.length>=maxFileTabs;
  for(const tab of $('fileTabs').querySelectorAll('button'))tab.disabled=mutating||(tab.classList.contains('tab-close')&&fileTabs.length===1);
}
function initializeTabs(){
  restoreTabs();renderTabs();
  bindWorkspaceEvents();
  $('newTab').onclick=()=>openFileTab(focusedExplorerLocation());
  $('openFolderTab').onclick=()=>{const folder=selected()[0];if(folder?.Dir)openFileTab({root,path:folder.Path});else if(folder?.Kind==='shortcut')openDirectoryShortcut(folder,true)};
  $('back').onclick=()=>{if(history.length){const previous=history.at(-1);navigate(previous.path,{targetRoot:previous.root,mode:'back'})}else travelTabs('back')};
  $('forward').onclick=()=>{if(future.length){const next=future.at(-1);navigate(next.path,{targetRoot:next.root,mode:'forward'})}else travelTabs('forward')};
}
let workspaceScrollTimer,workspaceEventsBound=false;
function bindWorkspaceEvents(){
  if(workspaceEventsBound)return;workspaceEventsBound=true;
  bindTabScrolling();
  window.addEventListener('keydown',closeExplorerContentShortcut,true);
  document.addEventListener('keydown',explorerWorkspaceShortcut);
  addEventListener('scroll',()=>{clearTimeout(workspaceScrollTimer);workspaceScrollTimer=setTimeout(()=>{if(!loading&&!mutating){rememberTab();persistTabs()}},150)},{passive:true});
  addEventListener('pagehide',()=>{rememberTab();persistTabs(true)});
  addEventListener('resize',()=>requestAnimationFrame(revealActiveFileTab));
}
