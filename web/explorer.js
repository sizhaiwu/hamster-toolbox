'use strict';
const $=id=>document.getElementById(id);
// A restored text editor is a sibling window, not a modal directory operation.
function explorerBlockingDialog(){
  return document.querySelector('dialog[open]:not(#propertiesDialog):not(#fileEditor:not(.editor-expanded))');
}
function canUseNativePrograms(){return local&&!boot?.Remote&&boot?.NativePrograms!==false;}
let local=false,boot=null,root='',path='',parent='',rows=[],total=0,offset=0,selection=new Set(),history=[],loading=false,mutating=false,view='grid',previewIndex=-1,movePath='',moveParent='',uploadRequest=null;
let textBytes=null,tileSize=180,tileGap=16,photoGap=4;
let listDensity='standard',groupEntries=null,inlineFolders=false,showHidden=true,showExtensions=true;
let showThumbnails=true,doubleClickUp=false;
let expandedFolder=null;
let inlineRename=null;
let textPreviewCode=null,textPreviewAbort=null,textPreviewValue=null;
let textPreviewWrap=innerWidth<=700;try{const savedWrap=localStorage.getItem('hamster.files.preview.wrap');if(savedWrap!==null)textPreviewWrap=savedWrap==='true'}catch{}
let favorites=[],requestID=0,previewRequest=0,searchTimer;
let preferenceWrites=Promise.resolve(),preferenceSaveID=0,preferenceLoadError='';
let quickAccessSaving=false;
let selectionMode=false,selectionAnchor='',nativeOpening=false;
const selectionCards=[];
let listingWindow=null;
let renderedSelectionMode,renderedSelectionBlocked;
const explorerPageSizes=[50,100,200,500,1000];
let pageSize=200,showAll=false,sidebarCollapsed=false,defaultSort='name',defaultOrder='asc';
let sidebarGroups={};
let sortKey='name',sortOrder='asc';
let sortGroup='',sortFolders='',sortChildren=false;
let defaultView='grid',defaultSizing={tileSize:180,tileGap:16,photoGap:4,listDensity:'standard'},rememberLayouts=true;
let autoPhotoFolders=false,mediaMajority;
let layoutSettingsBusy=false;
const folderLayouts=new Map(),maxFolderLayouts=200,folderLayoutStorage='hamster.files.folderLayouts';
const explorerLayouts={grid:{label:'图标视图',icon:'gridView'},list:{label:'详细列表',icon:'listView'},compact:{label:'紧凑列表',icon:'compactView'},columns:{label:'多列视图',icon:'columnsView'},photos:{label:'照片视图',icon:'photosView'}};
const explorerSortKeys=new Set([...document.querySelectorAll('[data-sort-value]')].map(button=>button.dataset.sortValue));
let detailsPaneOpen=false,detailsItem=null,detailsRoot='';
let detailsRead=null,detailsDelay,detailsMetadata=null;
let photoLayoutFrame=0,photoLayoutWidth=0;
const photoAspects=new Map();
let photoSizeRead=null,photoWall=null,photoViewportFrame=0;
let sizeSaveTimer=0,sizeAnchorFrame=0,wheelDelta=0,lastSizeWheel=0;
function validExplorerLayout(value){return typeof value==='string'&&Object.hasOwn(explorerLayouts,value)}
function validExplorerSort(value){return explorerSortKeys.has(value)&&(local||!['duration','bitrate'].includes(value))}
function defaultExplorerSortOrder(value){return ['modified','created','size','image-size','duration','bitrate','count','total-count'].includes(value)?'desc':'asc'}
function validListDensity(value){return ['compact','standard','spacious'].includes(value)}
// Older snapshots used a separate compact view. A missing density on a
// regular list now means that the folder follows the appearance setting.
function savedListDensity(layout){
  if(validListDensity(layout?.listDensity))return layout.listDensity;
  if(layout?.view==='compact')return 'compact';
}
function listViewForDensity(mode,density){
  if(mode!=='list'&&mode!=='compact')return mode;
  return density==='compact'?'compact':'list';
}
function isListLayout(){return view==='list'||view==='compact'}
const icons={image:'▧',video:'▶',audio:'♫',pdf:'PDF',text:'≡',file:'▤',drive:'▣'};
const base=location.pathname.startsWith('/files/')?'/files/':'/';
const explorerSizeScales={
  binary:{base:1024,units:['KiB','MiB','GiB','TiB'],groups:['小于 1 MiB','1 MiB 至 1 GiB','1 GiB 及以上']},
  decimal:{base:1000,units:['KB','MB','GB','TB'],groups:['小于 1 MB','1 MB 至 1 GB','1 GB 及以上']}
};
const explorerSizeScale=()=>explorerOptions.units==='decimal'?explorerSizeScales.decimal:explorerSizeScales.binary;
function bytes(n){
  const {base,units}=explorerSizeScale();
  if(n<base)return n+' B';
  let x=n/base,i=0;
  while(x>=base&&i<units.length-1){x/=base;i++}
  return x.toFixed(2)+' '+units[i];
}
let noticeTimer;
let listingDirectorySizeJob=null;
let selectedFolderSizes=null;
let directorySizeObserver=null,directorySizeTimer,directorySizeWake=Infinity;
const visibleDirectorySizes=new Set();
let directorySizeRows=new WeakMap();
// Watch the actual size control: hidden columns, offscreen cards and
// layouts without a size field should never start recursive disk reads.
function directorySizeState(item,itemRoot){
  let row=directorySizeRows.get(item);
  if(!row){
    row={item,itemRoot,due:0,result:item.FolderSize};
    directorySizeRows.set(item,row);
  }
  row.automatic=optionOn('sizes')&&local&&!item.ManualSize&&!!item.Version&&!item.Path.startsWith('\\\\')&&typeof IntersectionObserver==='function';
  return row;
}
function watchDirectorySize({item,itemRoot,card,meta}){
  const row=directorySizeState(item,itemRoot);
  Object.assign(row,{card,meta,button:null,observed:null});
  row.meta.sizeRow=row;
  if(row.result){
    showListingDirectorySize(row,row.result,true);
    if(!row.due)row.due=Date.now()+(row.result.RefreshMS??30000);
  }
  if(!row.automatic&&row.result)return;
  if(!row.automatic){setListingDirectorySize(row,'计算','计算目录大小');return}
  if(!row.result){
    if(row.due===Infinity&&row.previousCopy)setListingDirectorySize(row,...row.previousCopy);
    else setListingDirectorySize(row,'…','计算中…');
  }
  if(!directorySizeObserver){
    const observer=new IntersectionObserver(entries=>{
      if(observer!==directorySizeObserver)return;
      for(const entry of entries){
        const row=entry.target.sizeRow;
        if(row?.observed!==entry.target)continue;
        const target=row.meta;
        if(entry.isIntersecting)visibleDirectorySizes.add(target);
        else{
          visibleDirectorySizes.delete(target);
          if(listingDirectorySizeJob?.auto&&listingDirectorySizeJob.row.meta===target&&!selection.has(target.sizeRow.item.Path))cancelListingDirectorySize();
        }
      }
      scheduleDirectorySizes();
      refreshLiveFolderWatch();
    });
    directorySizeObserver=observer;
  }
  observeDirectorySize(row,row.meta);
}
function observeDirectorySize(row,target){
  if(!row?.automatic||!directorySizeObserver||row.observed===target)return;
  if(row.observed){directorySizeObserver.unobserve(row.observed);visibleDirectorySizes.delete(row.meta)}
  row.observed=target;target.sizeRow=row;
  directorySizeObserver.observe(target);
}
function scheduleDirectorySizes(delay=150){
  if(document.hidden||listingDirectorySizeJob||(!visibleDirectorySizes.size&&!selection.size))return;
  // A stream of file changes must not push an already scheduled scan back.
  const now=Date.now(),wake=now+delay;
  if(directorySizeWake<=wake&&directorySizeWake>now-1000)return;
  clearTimeout(directorySizeTimer);
  directorySizeWake=wake;
  directorySizeTimer=setTimeout(()=>{directorySizeWake=Infinity;runVisibleDirectorySize()},delay);
}
function runVisibleDirectorySize(){
  if(document.hidden||listingDirectorySizeJob)return;
  if(loading||mutating||explorerBlockingDialog()){scheduleDirectorySizes(1000);return}
  const now=Date.now();
  let next;
  // Prioritize the viewport. The remaining queue is built once per selection,
  // including offscreen folders and selections with a hidden size column.
  for(const meta of visibleDirectorySizes){
    const row=meta.sizeRow;
    if(!meta.isConnected){visibleDirectorySizes.delete(meta);continue}
    if(row.due<(next?.due??Infinity))next=row;
  }
  if(selection.size&&!selectedFolderSizes&&!inlineRename?.batch)updateSelectionSummary();
  if(selection.size&&selectedFolderSizes?.pending.size&&(!next||next.due>now||next.fullScan)){
    const batch=[];
    for(const row of selectedFolderSizes.pending){
      if(row.due>now){if(row.due<(next?.due??Infinity))next=row;continue}
      if(row.fullScan){if(!next||next.due>now)next=row;break}
      batch.push(row);
      if(batch.length===16)break;
    }
    if(batch.length){calculateListingDirectorySize(batch[0],true,batch.slice(1));return}
  }
  if(!next)return;
  if(next.due<=now)calculateListingDirectorySize(next,true);
  else scheduleDirectorySizes(next.due-now);
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&listingDirectorySizeJob?.auto)cancelListingDirectorySize();
  scheduleDirectorySizes();
});
function setListingDirectorySize(row,label,title,values={},interactive=!row.automatic){
  row.previousCopy=[label,title,values,interactive];
  if(!row.card)return;
  const totalCell=row.card.querySelector('[data-list-column="total-count"]');
  if(totalCell)updateColumnCell(row.card,totalCell,'total-count');
  // Keep raw bytes for retries and cancellation, even if the unit changes mid-scan.
  if(values.size!=null)values={...values,size:bytes(values.size)};
  const {meta}=row;
  setExplorerCopy(meta,label,values);
  meta.classList.toggle('entry-size-placeholder',interactive);
  if(!interactive){
    row.button?.remove();row.button=null;
    explorerCopyAttribute(meta,'title',title,values);
    return;
  }
  if(!row.button){
    const calculate=button('',event=>{event.preventDefault();event.stopPropagation();calculateListingDirectorySize(row)},'entry-size');
    calculate.ondblclick=event=>{event.preventDefault();event.stopPropagation()};
    explorerCopyAttribute(calculate,'aria-label','计算目录大小：{name}',{name:row.item.Name});
    row.card.append(calculate);row.button=calculate;
  }
  setExplorerCopy(row.button,label,values);
  if(label==='至少 {size}'&&row.button.clientWidth&&row.button.scrollWidth>row.button.clientWidth){
    setExplorerCopy(row.button,'{size}',{size:'≥'+values.size});
  }
  explorerCopyAttribute(row.button,'title',title,values);
}
function stopListingDirectorySize(){
  selectedFolderSizes=null;
  directorySizeObserver?.disconnect();directorySizeObserver=null;
  visibleDirectorySizes.clear();clearTimeout(directorySizeTimer);directorySizeWake=Infinity;
  cancelListingDirectorySize();
}
function cancelListingDirectorySize(){
  const job=listingDirectorySizeJob;if(!job)return;listingDirectorySizeJob=null;job.controller.abort();
  if(job.row.meta?.isConnected){if(job.previous)setListingDirectorySize(job.row,...job.previous);job.control?.removeAttribute('aria-busy');updateDetailsFileTotal(job.row)}
}
let sizeOrderTimer;
function measuredSort(key){return key==='size'||key==='total-count'}
function orderByMeasuredSize(items){
  const count=sortKey==='total-count';
  const value=item=>{
    if(!item.Dir)return count?null:item.Size;
    const stat=directorySizeRows.get(item)?.result||item.FolderSize;
    return stat?.Complete&&!stat.Skipped?(count?stat.Files:stat.Size)??null:null;
  };
  const direction=sortOrder==='desc'?-1:1,folders=sortFolders||explorerOptions.folders;
  return items.sort((a,b)=>{
    if(a.Dir!==b.Dir&&folders!=='mixed')return (a.Dir?-1:1)*(folders==='first'?direction:1);
    const x=value(a),y=value(b);
    if(x===null||y===null)return Number(x===null)-Number(y===null);
    return (x-y)*direction;
  });
}
function scheduleSizeOrder(){
  clearTimeout(sizeOrderTimer);
  const revision=requestID;
  sizeOrderTimer=setTimeout(()=>{
    if(revision!==requestID||!measuredSort(sortKey)||loading||mutating)return;
    if(inlineRename||explorerBlockingDialog()||!$('contextMenu').hidden){scheduleSizeOrder();return}
    const ordered=groupPageEntries(orderByMeasuredSize(rows.slice()));
    if(ordered.every((item,i)=>item===rows[i]))return;
    const cards=new Map([...$('entries').children].map(card=>[card.explorerEntry,card]));
    if(!listingWindow&&!ordered.every(item=>cards.has(item)))return;
    const focus=document.activeElement;
    // Asynchronous folder totals can reorder the page again after the initial sort.
    // Follow only a visible selection so a later result can't pull the user back.
    const bounds=focus?.matches('#entries .selected>.entry-open')&&focus.getBoundingClientRect();
    const follow=bounds&&bounds.bottom>Math.max($('listHeadingBar').getBoundingClientRect().bottom,
      document.querySelector('.sticky-navigation').getBoundingClientRect().bottom)&&
      bounds.top<document.querySelector('.explorer-footer').getBoundingClientRect().top;
    const previewed=rows[previewIndex];
    closeInlineFolder();rows=ordered;
    if(previewed)previewIndex=rows.indexOf(previewed);
    if(listingWindow)listingWindow.refresh();
    else{
      for(const item of rows)$('entries').append(cards.get(item));
      groupExplorerEntries();
    }
    if(focus?.isConnected&&focus.closest('#entries')){
      focus.focus({preventScroll:true});
      if(follow)focus.scrollIntoView?.({block:'nearest',inline:'nearest',behavior:'instant'});
    }
  },240);
}
function sameDirectorySize(a,b){
  return a&&['Size','Files','Directories','Complete','Skipped','Note'].every(key=>a[key]===b[key]);
}
function showListingDirectorySize(row,result,mounting=false){
  row.result=result;
  if(!mounting){
    if(entryHover?.tip&&entryHover.item===row.item)showEntryTooltip();
    if(measuredSort(sortKey)&&!loading)scheduleSizeOrder();
    if(detailsItem===row.item)updateExplorerDetailFields(detailsItem);
    if(selection.has(row.item.Path))updateMeasuredSummary(row);
  }
  if(!row.card)return;
  const complete=result.Complete&&!result.Skipped;
  if(row.automatic&&complete){
    const note=result.Note||'按文件大小统计，非磁盘占用；统计期间文件变化可能影响结果。';
    setListingDirectorySize(row,'{size}','{files} 个文件，{dirs} 个子目录。{note}',{size:result.Size,files:result.Files,dirs:result.Directories,note:()=>explorerText(note)});
    return;
  }
  const label=complete?'{size}':'至少 {size}';
  const counts=result.Skipped?'{files} 个文件，{directories} 个子目录，跳过 {skipped} 项':'{files} 个文件，{directories} 个子目录';
  const title=counts+(result.Note?'；{note}。点击重新计算':'；按文件大小统计，非磁盘占用。点击重新计算');
  setListingDirectorySize(row,label,title,{size:result.Size,files:result.Files,directories:result.Directories,skipped:result.Skipped,note:()=>explorerText(result.Note||'')},true);
}
async function calculateListingDirectorySize(row,auto=false,more=[]){
  const {item,itemRoot,meta}=row;
  if(loading||mutating)return;
  if(listingDirectorySizeJob){
    if(auto)return;
    if(listingDirectorySizeJob.row===row){
      row.due=Infinity;cancelListingDirectorySize();
      if(selection.has(item.Path))updateMeasuredSummary(row);
      scheduleDirectorySizes();return;
    }
    if(!listingDirectorySizeJob.auto){say('已有目录正在计算大小，可点击“计算中…”停止后再计算其他目录。',true);return}
    cancelListingDirectorySize();
  }
  const started=Date.now();
  const full=auto&&row.fullScan;
  row.changed=false;
  const control=auto?meta:row.button;
  const job={row,auto,control,controller:new AbortController(),revision:requestID,previous:row.previousCopy};listingDirectorySizeJob=job;
  if(!auto)setListingDirectorySize(row,'计算中…','正在计算目录大小，点击停止',{},true);
  else if(!row.result)setListingDirectorySize(row,'计算中…','计算中…');
  control?.setAttribute('aria-busy','true');
  if(!auto)updateDetailsFileTotal(row);
  const current=()=>listingDirectorySizeJob===job&&job.revision===requestID&&(row.meta?.isConnected||auto&&selection.has(item.Path));
  const targets=more.map(other=>({Path:other.item.Path,Version:other.item.Version}));
  let delay=0;
  try{
    const body={Path:item.Path,Version:item.Version||''};
    if(auto)body.Auto=true;
    if(full)body.Full=true;
    if(targets.length)body.More=targets;
    const {More:extra,...result}=await api('properties-size',body,itemRoot,job.controller.signal);
    if(!current())return;
    if(auto&&!full&&result.TimedOut){
      row.fullScan=true;row.due=Date.now();
      if(selectedFolderSizes?.pending.delete(row))selectedFolderSizes.pending.add(row);
      // The long pass may wait behind other visible rows. Restore the idle
      // label so cancelling that pass cannot leave a stuck busy indicator.
      if(job.previous)setListingDirectorySize(row,...job.previous);
      return;
    }
    if(!auto||row.button||!sameDirectorySize(row.result,result)){
      showListingDirectorySize(row,result);
    }
    // Once a folder needed a long pass, avoid repeating its quick pass.
    row.due=result.Complete?Date.now()+Math.min(180000,Math.max(30000,(Date.now()-started)*60)):Infinity;
    for(let i=0;i<(extra?.length||0)&&i<more.length;i++){
      const other=more[i];
      if(!selectedFolderSizes?.pending.has(other)||other.changed||other.item.Version!==targets[i].Version)continue;
      showListingDirectorySize(other,extra[i]);
      other.due=extra[i].Complete?Date.now()+30000:Infinity;
    }
  }catch(e){
    if(!current()||e.name==='AbortError')return;
    if(auto&&e.status===429){
      delay=500;row.due=Date.now()+delay;if(job.previous)setListingDirectorySize(row,...job.previous);
    }else{
      row.due=Infinity;if(selection.has(item.Path))updateMeasuredSummary(row);
      setListingDirectorySize(row,'重试','计算失败：{error}。点击重试',{error:e.message},true);
      if(!auto)say('目录大小计算失败：{error}',true,false,{error:e.message});
    }
  }finally{
    if(listingDirectorySizeJob===job){
      if(row.changed)row.due=Date.now()+Math.min(3000,Math.max(150,Date.now()-started));
      // One traversal per pane at a time. Yield longer after slow reads or
      // contention, but don't insert an 80 ms pause after every empty folder.
      delay=Math.max(delay,Math.min(80,Math.floor((Date.now()-started)/4)));
      listingDirectorySizeJob=null;control?.removeAttribute('aria-busy');updateDetailsFileTotal(row);scheduleDirectorySizes(delay)}
  }
}
window.addEventListener('pagehide',stopListingDirectorySize);
let activeOpenHint=null,noticeRevision=0;
function say(text,bad=false,quiet=false,values){
  noticeRevision++;
  $('noticeDetails').hidden=true;
  activeOpenHint=null;
  clearTimeout(noticeTimer);setExplorerCopy($('notice'),text,values);$('notice').classList.toggle('error',bad);$('notice').setAttribute('role',bad?'alert':'status');
  $('noticeToast').hidden=quiet||!text;$('noticeToast').classList.toggle('error',bad);
  if(!bad&&!quiet&&text&&!/^(正在|请等待)/.test(text))noticeTimer=setTimeout(()=>{$('noticeToast').hidden=true},6500);
}
$('dismissNotice').onclick=()=>{noticeRevision++;clearTimeout(noticeTimer);$('noticeToast').hidden=true};
// Fast operations only need a result. A delayed update must not revive a
// dismissed notice or replace a newer message from a different operation.
function startExplorerProgress(label,total){
  say('');
  let revision=noticeRevision,done=0,visible=false;
  const timer=setTimeout(()=>{
    if(revision!==noticeRevision)return;
    say(label,false,false,{done,total});
    revision=noticeRevision;visible=true;
  },250);
  return {
    advance(count=1){
      done+=count;
      if(visible&&noticeRevision===revision)setExplorerCopy($('notice'),label,{done,total});
    },
    stop(){
      clearTimeout(timer);
      if(visible&&noticeRevision===revision)say('');
    }
  };
}
function showExplorerOpenHint(help=false,truncated=false){
  const hint=()=>{
    const single=optionOn('single'),details=explorerText(writable()?'Ctrl/⌘ 多选，Shift 连选。':'此共享只读。');
    const custom=help&&explorerShortcuts.customOpenHint?.();
    if(custom)return [explorerText(single?'单击打开，选择模式下单击选中。':'单击选中，双击打开；也可选中后在“更多”中打开。'),custom,details].join(' ');
    if(help)return explorerText(single?'单击打开，选择模式下单击选中。F2 改名、Delete 移入回收站、Shift+Delete 永久删除、方向键选择、Backspace 后退。 {details}':'单击选中，双击打开；F2 改名、Delete 移入回收站、Shift+Delete 永久删除、方向键选择、Backspace 后退。 {details}',{details});
    const parts=truncated?[explorerText('目录超过20000项，仅展示前20000项，请进入更具体的子目录。')]:[explorerText(single?'单击打开，选择模式下单击选中。':'单击选中，双击打开；也可选中后在“更多”中打开。'),details];
    if(!workspaceStorageOK)parts.push(explorerText('浏览器未允许保存标签，刷新后无法恢复。'));
    return parts.join(' ');
  };
  say('{hint}',false,!help&&!truncated&&workspaceStorageOK,{hint});
  activeOpenHint=hint;
}
$('browserHelp').onclick=()=>showExplorerOpenHint(true);
function syncEntryOpenHint({card,open,quickTitle}){
  if(quickTitle)return;
  const item=card.explorerEntry,values=open.entryValues,single=optionOn('single');
  let label=single?'单击打开 {name}':'选择 {name}，双击打开';
  if(selectionMode)label='选择 {name}';
  else if(item.Locked)label='{drive} 已被 BitLocker 锁定';
  else if(values.space)label=single?'单击打开 {name} · {space}':'选择 {name}，双击打开 · {space}';
  const hover=!selectionMode&&item.Kind==='video'&&hoverPreviewEnabled&&(!item.Network||optionOn('network'));
  const title=hover?(single?'单击打开 {name}，悬停可静音预览':'选择 {name}，双击打开；鼠标悬停可静音预览'):label;
  explorerCopyAttribute(open,'title',title,values);
  explorerCopyAttribute(open,'aria-label',label,values);
}
// One delegated tooltip per pane. Read the current listing only, including
// any folder total already measured by the normal size column.
let entryHover=null;
function hideEntryTooltip(){
  if(!entryHover)return;
  const {timer,tip,titles,open}=entryHover;
  entryHover=null;clearTimeout(timer);tip?.remove();
  if(tip&&open.getAttribute('aria-describedby')===tip.id)open.removeAttribute('aria-describedby');
  for(const [node,title] of titles)if(!node.title)node.title=title;
}
function suppressEntryTitles({open,titles}){
  for(const node of [open,open.querySelector('.entry-title')]){
    if(node?.title){titles.set(node,node.title);node.removeAttribute('title')}
  }
}
function showEntryTooltip(){
  const {open,item,card,x,y}=entryHover;
  if(!open.isConnected||card.explorerEntry!==item||!open.contains(document.elementFromPoint(x,y))||
    loading||mutating||inlineRename||explorerResourceDrag||document.hidden||!$('contextMenu').hidden||
    explorerBlockingDialog()||videoHover?.card===card)return hideEntryTooltip();
  // A quick grid placeholder may have acquired its normal titles while waiting.
  suppressEntryTitles(entryHover);
  const tip=entryHover.tip??=document.createElement('div');
  tip.id='entryTooltip';tip.className='entry-tooltip';tip.setAttribute('role','tooltip');
  if(!open.hasAttribute('aria-describedby'))open.setAttribute('aria-describedby',tip.id);
  const name=document.createElement('strong'),type=document.createElement('span'),info=document.createElement('span');
  name.textContent=item.Name;name.dir='auto';
  const extension=explorerExtension(item).slice(1).toUpperCase();
  type.textContent=extension&&item.Kind!=='shortcut'?explorerText('{extension} 文件',{extension}):explorerText(explorerTypeLabel(item));
  const stat=item.Dir?(directorySizeRows.get(item)?.result||item.FolderSize):item;
  let size=stat?.Size!=null?bytes(stat.Size).replace(/\.00 /,' '):'';
  if(size&&item.Dir&&(!stat.Complete||stat.Skipped))size=explorerText('至少 {size}',{size});
  const date=formatExplorerDate(item.Modified);
  info.textContent=[size,date&&explorerText('修改于 {date}',{date})].filter(Boolean).join(' · ');
  tip.replaceChildren(name,type,info);
  const pane=$('listingScroll').getBoundingClientRect();
  const left=Math.max(0,pane.left)+6,right=Math.min(innerWidth,pane.right)-6;
  tip.style.maxWidth=Math.max(0,right-left)+'px';
  const above=y-18,below=innerHeight-y-28;
  tip.style.maxHeight=Math.max(above,below)+'px';
  if(!tip.isConnected)$('app').append(tip);
  const box=tip.getBoundingClientRect();
  tip.style.left=Math.max(left,Math.min(x+12,right-box.width))+'px';
  tip.style.top=(box.height<=below?y+22:Math.max(6,y-12-box.height))+'px';
}
$('entries').addEventListener('pointermove',event=>{
  if(event.pointerType!=='mouse'||event.buttons||inlineRename)return;
  const open=event.target.closest('.entry-open'),card=open?.closest('.entry'),item=card?.explorerEntry;
  // Extra columns, badges and the size control have their own contextual help.
  const hint=event.target.closest('[title]');
  if(!item||item.Kind==='drive'||item.Kind==='network-share'||videoHover?.card===card||
    hint&&hint!==open&&!hint.matches('.entry-title'))return hideEntryTooltip();
  const x=event.clientX,y=event.clientY;
  if(entryHover?.open===open&&entryHover.item===item){
    if(Math.hypot(x-entryHover.x,y-entryHover.y)<6)return;
    if(!entryHover.tip)clearTimeout(entryHover.timer);
    else hideEntryTooltip();
  }else hideEntryTooltip();
  if(!entryHover){
    entryHover={open,card,item,titles:new Map()};
    suppressEntryTitles(entryHover);
  }
  Object.assign(entryHover,{x,y,timer:setTimeout(showEntryTooltip,450)});
});
$('entries').addEventListener('pointerout',event=>{
  if(entryHover&&!entryHover.open.contains(event.relatedTarget))hideEntryTooltip();
});
for(const name of ['keydown','pointerdown','pointercancel','contextmenu','dragstart','scroll','resize','visibilitychange',
  'hamster-presentation-change','hamster-desktop-background'])window.addEventListener(name,hideEntryTooltip,true);
window.addEventListener('blur',hideEntryTooltip);
function syncExplorerOpenHints(){
  const single=optionOn('single');
  explorerCopyAttribute($('openSelected'),'title',single?'打开选中的项目（Enter）':'打开选中的项目；也可双击或按 Enter');
  explorerCopyAttribute($('browserHelp'),'title',single?'查看单击打开和多选的操作说明':'查看单击、双击和多选的操作说明');
  for(const controls of selectionCards)syncEntryOpenHint(controls);
  // Keep the current notice's visibility and timeout, and never replace unrelated feedback.
  if(activeOpenHint)setExplorerCopy($('notice'),'{hint}',{hint:activeOpenHint});
}
function endpoint(route,extra={},requestRoot=root){const query=new URLSearchParams({...((!local&&requestRoot)?{root:requestRoot}:{}),...extra});return base+route+(query.size?'?'+query:'')}
function expireExplorerSession(route,expiredGuest=false){
  window.explorerPanes?.expire();
  const browsing=!$('app').hidden;
  discardExplorerTransfers();
  clearTransferLeases();
  resourceClipboard=null;syncCutMarks(null);lastTransferDetails=null;pendingMovedSelection=null;closedFileTabs.length=0;
  $('lastTransferDetails').hidden=$('noticeDetails').hidden=true;
  explorerOperations.reset();clearViewerImageCache();
  stopListingMedia();stopListingDirectorySize();stopExplorerColumnReads();
  clearPhotoCache();
  closeExplorerColumnsMenu();closeFloatingMedia();
  if(editorMinimized)disposeFileEditorWorkspace();
  for(const dialog of document.querySelectorAll('dialog[open]:not(#remoteSessionExpired)'))dialog.close();
  navigationAbort?.abort();requestID++;
  if(boot?.Remote){window.toolboxRemoteSessionExpired?.();return}
  $('app').hidden=true;$('loginPanel').hidden=false;
  if(route!=='login'&&(browsing||expiredGuest))setExplorerCopy($('loginError'),'共享会话已过期，请重新输入访问口令');
}
async function api(route,data={},requestRoot=root,signal){
  if(local&&(route==='list'||route==='properties'&&(data.IncludeContents||data.Columns?.includes('count')))){
    data={...data,...(!optionOn('dotfiles')&&{ShowDotfiles:true}),...(!optionOn('protected')&&{HideSystem:true})};
    // Sorting by the recursive count explicitly requests a measurement, even
    // when background size calculations are off.
    if(route==='list'&&!optionOn('sizes')&&data.Sort!=='total-count')data={...data,SkipFolderSizes:true};
  }
  if(route==='list'){
    const order=data.FolderOrder||sortFolders||explorerOptions.folders;
    if(order&&order!=='always')data={...data,FolderOrder:order};
  }
  if(route==='list'&&data.Search&&window.explorerSearch?.enabled())data={...data,Relevance:window.explorerSearch.relevant()};
  const response=await fetch(endpoint('api/'+route,{},requestRoot),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Hamster-Browser':'1'},body:JSON.stringify(data),signal,keepalive:route==='preferences'||route==='transfer-lease'&&!!data.Release,priority:route==='photo-sizes'?'high':'auto'});
  if(!response.ok){
    if(response.status===401&&!signal?.aborted)expireExplorerSession(route,response.headers?.get('X-Hamster-Session')==='expired-guest');
    const error=Error((await response.text()).trim());error.status=response.status;throw error;
  }
  if(response.headers?.get?.('Content-Type')?.includes('application/x-ndjson'))return window.explorerSearch.stream(response,signal);
  return response.json();
}
function button(text,handler,cls){const b=document.createElement('button');b.type='button';b.textContent=text;b.title=text;if(cls)b.className=cls;b.onclick=handler;return b}
function closeNav(){$('navBackdrop').hidden=true;document.body.classList.remove('nav-open');$('toggleNav').setAttribute('aria-expanded','false');applySidebar()}
$('toggleNav').onclick=()=>{const open=!document.body.classList.contains('nav-open');document.body.classList.toggle('nav-open',open);$('navBackdrop').hidden=!open;$('toggleNav').setAttribute('aria-expanded',String(open))};$('navBackdrop').onclick=closeNav;
function selected(){return selection.size?rows.filter(x=>selection.has(x.Path)):[]}
function writable(){return local?!isExplorerNetworkServer(path):Boolean(boot?.Roots?.find(x=>x.ID===root)?.Writable)}
function trackSelectedSize(summary,row,stat){
  const previous=summary.folders.get(row);
  if(summary.folders.has(row)){
    if(previous?.Size!=null){summary.size-=previous.Size;summary.known--}
    if(!previous?.Complete||previous.Skipped)summary.incomplete--;
  }
  summary.folders.set(row,stat);
  if(!stat&&row.automatic&&Number.isFinite(row.due))summary.pending.add(row);
  else summary.pending.delete(row);
  if(!stat?.Complete||stat.Skipped)summary.incomplete++;
  if(stat?.Size!=null){summary.size+=stat.Size;summary.known++}
}
function displaySelectionSize({counts,size,known,incomplete,pending}){
  const label=!known?()=>explorerText(pending.size?'计算中…':'未统计'):
    ()=>incomplete?explorerText('至少 {size}',{size:bytes(size)}):bytes(size);
  setExplorerCopy($('summary'),'{count} 项 · 已选 {selected} 项 · {size}',{...counts,size:label});
}
function updateMeasuredSummary(row){
  const summary=selectedFolderSizes;
  if(!summary?.folders.has(row)){updateSelectionSummary();return}
  trackSelectedSize(summary,row,row.result);
  // A quick batch changes several rows at once. Publish its total only once.
  if(summary.queued)return;
  summary.queued=true;
  queueMicrotask(()=>{
    summary.queued=false;
    if(summary===selectedFolderSizes&&!inlineRename?.batch)displaySelectionSize(summary);
  });
}
function updateSelectionSummary(items=selected()){
  selectedFolderSizes=null;
  const job=listingDirectorySizeJob;
  if(job?.auto&&!selection.has(job.row.item.Path)&&!visibleDirectorySizes.has(job.row.meta))cancelListingDirectorySize();
  if(inlineRename?.batch){
    setExplorerCopy($('summary'),'批量重命名 {count} 项 · Enter 确认，Esc 取消',{count:inlineRename.batch.length});
    return;
  }
  const counts={count:total,selected:items.length};
  if(!items.length){
    setExplorerCopy($('summary'),explorerHomePage.active?'{count} 个驱动器':'{count} 项',counts);
    return;
  }
  if(items.every(item=>item.Kind==='drive')){
    const label=items.length===1&&items[0].Locked?'{count} 项 · 已选 {selected} 项 · {size}':'{count} 项 · 已选 {selected} 项';
    setExplorerCopy($('summary'),label,{...counts,size:()=>explorerText('BitLocker 已锁定')});return;
  }
  const summary={counts,size:0,incomplete:0,known:0,pending:new Set(),folders:new Map()};
  for(const item of items){
    if(!item.Dir){summary.size+=item.Size||0;summary.known++;continue}
    const row=directorySizeRows.get(item)??(listingWindow&&item.Kind!=='network-share'&&item.Kind!=='drive'?directorySizeState(item,root):null);
    trackSelectedSize(summary,row||item,row?.result||item.FolderSize);
  }
  selectedFolderSizes=summary;
  if(summary.pending.size)scheduleDirectorySizes();
  displaySelectionSize(summary);
}
function syncSelection(){
  if(selectionMode||optionOn('checks'))listingWindow?.finishGrid();
  syncResourceClipboard();
  const boxes=selectionMode||optionOn('checks');
  if(selectionMode)closeInlineFolder();
  $('entries').classList.toggle('persistent-checks',boxes&&!selectionMode);
  $('entries').classList.toggle('selecting',boxes);$('listHeader').classList.toggle('selecting',boxes);
  setExplorerCopy($('selectModeLabel'),selectionMode?'完成选择':'选择模式');$('selectMode').setAttribute('aria-pressed',String(selectionMode));
  const blocked=loading||mutating,available=rows.length>0;
  $('selectMode').disabled=blocked||!available;$('selectAll').hidden=$('clearSelection').hidden=!selectionMode;
  $('selectAll').disabled=blocked||!available;$('clearSelection').disabled=blocked||!selection.size;
  for(const id of ['rename','move','copyTo','remove','removePermanent'])$(id).hidden=!selection.size;
  $('openLocal').hidden=!canUseNativePrograms();$('openLocal').disabled=!canUseNativePrograms()||!path||isExplorerNetworkServer(path)||blocked||nativeOpening;
  // Only touch controls whose state changed. render() rebuilds this index
  // together with the page, including after a tab or layout change.
  const mode=selectionMode?'select':boxes?'checks':'browse';
  const modeChanged=renderedSelectionMode!==mode,blockedChanged=renderedSelectionBlocked!==blocked;
  syncCardSelection(selectionCards,boxes,blocked,modeChanged,blockedChanged);
  renderedSelectionMode=mode;renderedSelectionBlocked=blocked;
  updateDetailsPane();
}
function syncCardSelection(cards,boxes,blocked,modeChanged,blockedChanged){
  for(const controls of cards){
    const checked=selection.has(controls.path);
    if(blockedChanged&&controls.check)controls.check.disabled=blocked;
    if(!modeChanged&&controls.checked===checked)continue;
    const {card,open,label,check}=controls,created=controls.checked===undefined;
    controls.checked=checked;
    card.classList.toggle('selected',checked);
    if(check)check.checked=boxes&&checked;
    if(modeChanged||created){
      if(label)label.hidden=!boxes;
      syncEntryOpenHint(controls);
    }
    if(selectionMode||checked)open.setAttribute('aria-pressed',String(checked));else open.removeAttribute('aria-pressed');
  }
}
function selectItem(item,event={},checked){
  if(loading||mutating)return;
  pendingSearchFocus.delete(activeTab());
  const anchor=rows.findIndex(row=>row.Path===selectionAnchor),index=rows.indexOf(item);
  if(event.shiftKey&&anchor>=0){if(!event.ctrlKey&&!event.metaKey)selection.clear();for(const row of rows.slice(Math.min(anchor,index),Math.max(anchor,index)+1))selection.add(row.Path)}
  else{if(checked??!selection.has(item.Path))selection.add(item.Path);else selection.delete(item.Path);selectionAnchor=item.Path}
  actions();
}
function selectPage(){if(loading||mutating)return;for(const item of rows)selection.add(item.Path);selectionAnchor=rows[0]?.Path||'';actions()}
$('selectMode').onclick=()=>{if(loading||mutating)return;selectionMode=!selectionMode;if(!selectionMode){selection.clear();selectionAnchor=''}actions()};
$('selectAll').onclick=selectPage;$('clearSelection').onclick=()=>{selection.clear();selectionAnchor='';actions()};
function moveExplorerKeyboardSelection(event){
 const focus=document.activeElement,inside=focus===document.body||focus===$('entries')||Boolean(focus.closest('#entries'));
 if(!inside||!rows.length||event.altKey||event.ctrlKey||event.metaKey)return false;
 const key=event.key;if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(key))return false;
 if((view==='list'||view==='compact')&&['ArrowLeft','ArrowRight'].includes(key))return false;
 const cards=[...$('entries').querySelectorAll('.entry')],focused=focus.closest('.entry')?.dataset.path;
 let index=rows.findIndex(item=>item.Path===focused);if(index<0)index=rows.findIndex(item=>selection.has(item.Path));
 let next=index;
 if(key==='Home')next=0;else if(key==='End')next=rows.length-1;else if(index<0)next=key==='ArrowUp'||key==='ArrowLeft'?rows.length-1:0;
 else{
  if(key==='ArrowLeft')next=Math.max(0,index-1);if(key==='ArrowRight')next=Math.min(rows.length-1,index+1);
  if(listingWindow?.photos)next=listingWindow.adjacent(index,key);
  else if(view==='photos'&&cards[index]?.getBoundingClientRect().height)next=adjacentPhoto(cards,index,key);
  else if(key==='ArrowUp'||key==='ArrowDown'){
    const direction=key==='ArrowDown'?1:-1;
    if(listingWindow)next=listingWindow.adjacent(index,direction);
    else next=adjacentExplorerRow(cards,index,direction);
  }
 }
 event.preventDefault();
 if(!event.shiftKey)selection.clear();
 selectItem(rows[next],event,true);
 const open=ensureListingCard(next)?.open;open?.focus({preventScroll:true});open?.scrollIntoView?.({block:'nearest',inline:'nearest'});
 if(photoWall)refreshPhotoViewport();
 return true;
}
function adjacentPhoto(cards,index,key){
  const source=cards[index].getBoundingClientRect(),vertical=key==='ArrowUp'||key==='ArrowDown',sign=key==='ArrowDown'||key==='ArrowRight'?1:-1;
  let nearest=index,score=Infinity;
  for(const [i,card] of cards.entries()){
    if(i===index)continue;
    const box=card.getBoundingClientRect(),dx=box.left-source.left,dy=box.top+box.height/2-source.top-source.height/2;
    if((vertical?dy:dx)*sign<=2)continue;
    const cost=vertical?Math.abs(dy)+Math.abs(dx)*3:Math.abs(dx)+Math.max(0,source.top-box.bottom,box.top-source.bottom)*3+Math.abs(dy)*.25;
    if(cost<score){nearest=i;score=cost}
  }
  return nearest;
}
function adjacentExplorerRow(cards,index,direction){
 const current=cards[index].getBoundingClientRect(),x=current.left+current.width/2;
 if(!current.height||view==='list'||view==='compact')return Math.max(0,Math.min(cards.length-1,index+direction));
 let rowTop=null,nearest=index,distance=Infinity;
 for(let i=index+direction;i>=0&&i<cards.length;i+=direction){
  const box=cards[i].getBoundingClientRect();
  if(rowTop===null&&Math.abs(box.top-current.top)<=2)continue;
  rowTop??=box.top;
  if(Math.abs(box.top-rowTop)>2)break;
  const delta=Math.abs(box.left+box.width/2-x);
  if(delta<distance){nearest=i;distance=delta}
 }
 return nearest;
}
function focusExplorerSearch(event){
  if($('app').hidden||explorerBlockingDialog()||window.toolboxDesktopMedia?.standalone)return;
  event.preventDefault();
  closeContextMenu();closeExplorerPathMenu();closeExplorerPathEditor();closeNav();
  if(!viewingRecycleBin())showDirectorySearch(true);
  const field=viewingRecycleBin()?$('recycleSearch'):$('search');field.focus();field.select();if(field===$('search'))window.explorerSearch?.focus();
}
window.addEventListener('hamster-explorer-find',focusExplorerSearch);
document.addEventListener('keydown',event=>{
  if(explorerShortcuts.match(event)==='search')focusExplorerSearch(event);
});
function explorerFileShortcut(event,action){
 if(!$('contextMenu').hidden)return;
 const focus=document.activeElement,listFocus=focus===document.body||focus===$('entries')||Boolean(focus.closest('#entries'));
 if(!listFocus)return;
 const mutation=action==='rename'||action==='remove'||action==='removePermanent';
 if(mutation&&selected().some(item=>transferPathBusy(item.Path))){
  event.preventDefault();if(!event.repeat)say(transferConflictNotice,true);return;
 }
 if(mutation&&!$(action).disabled){
  event.preventDefault();if(!event.repeat)$(action).click();return;
 }
 if(event.altKey||event.ctrlKey||event.metaKey)return;
 const space=event.key===' '||event.key==='Spacebar'||event.code==='Space';
 if((space||event.key==='Enter')&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){
  // Keep native button and checkbox activation on the other controls in a row.
  const onEntry=focus.matches('.entry-open');
  if(!onEntry&&focus!==document.body&&focus!==$('entries'))return;
  if(selection.size>1){if(onEntry)event.preventDefault();return}
  const item=onEntry?focus.closest('.entry')?.explorerEntry:selected()[0];
  if(!item||((selectionMode||space)&&!selection.has(item.Path)))return;
  if(space&&(item.Dir||item.Kind==='shortcut'))return;
  event.preventDefault();
  if(!event.repeat){
    if(space&&(usesSystemApplication(item)||usesFileEditor(item)))preview(rows.indexOf(item),{direct:true});
    else activateResource(item);
  }
  return;
 }
 moveExplorerKeyboardSelection(event);
}
function explorerClipboardShortcut(action,event){
  if(loading||mutating||inlineRename||explorerBlockingDialog())return;
  if(action==='paste'?!resourceClipboard:!selection.size||window.getSelection()?.toString())return;
  event.preventDefault();
  if(event.repeat)return;
  closeContextMenu();
  if(action==='paste')pasteSelectedResources();
  else copySelectedResources(action==='cut'?'move':'copy');
}
document.addEventListener('keydown',event=>{
  if(event.defaultPrevented)return;
  const focus=document.activeElement,editing=focus.isContentEditable||focus.closest('[contenteditable]:not([contenteditable=false]),.floating-window,video,audio')||focus.matches('textarea,select,input:not([type=checkbox]):not([type=radio])');
  if($('app').hidden||viewingRecycleBin()||explorerBlockingDialog()||editing)return;
  const action=explorerShortcuts.match(event);
  if(action==='paste'||action==='copy'||action==='cut'){
    if(focus.closest('.entry-folder-expand,.entry-inline')||action!=='paste'&&window.getSelection()?.toString())return;
    if(!window.explorerPanes?.routeClipboardKey?.(action,event))explorerClipboardShortcut(action,event);
    return;
  }
  if(loading||mutating)return;
  if(action==='hidden'){
    event.preventDefault();if(!event.repeat)setHiddenItems(!showHidden);return;
  }
  if(focus.closest('.entry-folder-expand,.entry-inline'))return;
  if(action==='properties'&&selection.size&&$('contextMenu').hidden){
    event.preventDefault();
    if(!event.repeat)showSelectionProperties(selected());
    return;
  }
  explorerFileShortcut(event,action);
  if(action==='selectAll'){event.preventDefault();selectPage()}
  if(local&&(action==='undo'||action==='redo')){
    event.preventDefault();if(!event.repeat)replayFiles(action==='redo');return;
  }
  if($('contextMenu').hidden&&dismissProperties(event))return;
  if(event.key==='Escape'&&$('contextMenu').hidden&&(cancelPendingCut()||selectionMode||selection.size)){
    event.preventDefault();selectionMode=false;selection.clear();selectionAnchor='';actions();
  }
});
async function openExplorerLocalFolder(folder){
  if(!canUseNativePrograms()||!folder||loading||mutating||nativeOpening)return;
  nativeOpening=true;actions();
  try{await api('open-local',{Path:folder});say('已在本机系统文件管理器中打开文件夹')}
  catch(error){say(error.message,true)}finally{nativeOpening=false;actions()}
}
$('openLocal').onclick=()=>openExplorerLocalFolder(path);
function updateMutationActions(items){
  const write=writable()&&Boolean(path||root)&&!loading&&!mutating;
  const conflict=items.some(item=>transferPathBusy(item.Path));
  const unavailable=!items.length||!write||items.some(item=>!item.Version);
  $('newFile').disabled=$('newFolder').disabled=!write||transferPathBusy(path,false);
  $('rename').disabled=unavailable||conflict||(!local&&items.length>1);
  $('remove').disabled=$('removePermanent').disabled=unavailable||conflict;
  $('move').disabled=$('copyTo').disabled=unavailable;
  $('upload').disabled=$('uploadFolder').disabled=!write;
}
function actions(){
  listVideoPreviews.sync();
  updateFileHistory();
  const items=selected();
  updateMutationActions(items);
  $('download').hidden=items.length!==1||items[0]?.Dir;
  $('download').disabled=$('download').hidden||mutating;
  $('openSelected').hidden=items.length!==1;$('openSelected').disabled=items.length!==1||loading||mutating;
  setExplorerCopy($('permission'),local?'本机管理':writable()?'允许修改':'只读共享');
  updateSelectionSummary(items);
  updateCommandBar(items.length>0);
  updateTabActions();syncSelection();
  if(pendingPagination&&!loading&&!mutating)queueMicrotask(applyPendingPagination);
}
function isTextDocument(item){
  if(!item||item.Dir)return false;
  return item.Kind==='text'||item.Kind==='file'&&(
    explorerIconKind(item)==='code'||/^(?:Dockerfile|Makefile|LICENSE|README|\.gitignore|\.env)$|\.(?:toml|conf|cfg|properties|vue|svelte|scss|less|lua|kt|swift|dart|r|rs|sh|sql|php|rb|cxx|hxx|mdx|rst|tsx?|mts|cts|env)$/i.test(item.Name));
}
function usesFileEditor(item){
  return local&&!boot?.Remote&&!window.toolboxDesktopMedia?.standalone&&isTextDocument(item)&&
    !(windowsShellEnabled()&&window.toolboxSettings?.TextOpenMode==='system');
}
function openEditorOrPreview(item,itemRoot){
  if(item.Size>2*1024*1024)return preview(rows.indexOf(item),{direct:true});
  return openTextEditor(item,false,itemRoot);
}
function usesSystemApplication(item){
  if(!windowsShellEnabled()||!item?.Version||item.Dir||item.Kind==='shortcut')return false;
  if(usesFileEditor(item))return false;
  if(item.Kind==='image'||item.Kind==='video'){
    return window.toolboxSettings?.[item.Kind==='image'?'ImagePreviewMode':'VideoPreviewMode']==='system';
  }
  return true;
}
async function openSystemApplication(item,itemRoot=root){
  if(!windowsShellEnabled()||!item?.Version||nativeFileOpening||mutating||loading)return;
  stopVideoHover();
  nativeFileOpening=true;
  const tab=activeFileTab,revision=requestID;
  try{
    const result=await api('open-with',{Path:item.Path,Version:item.Version,Default:true},itemRoot);
    if(!result.Preview)explorerHomePage.visit(item);
    if(result.Preview&&tab===activeFileTab&&revision===requestID&&rows.includes(item)&&!explorerBlockingDialog()){
      if(isTextDocument(item))await openEditorOrPreview(item,itemRoot);
      else await preview(rows.indexOf(item),{direct:true});
    }
  }catch(error){say(error.message,true)}
  finally{nativeFileOpening=false}
}
function activateResource(item,itemRoot=root){
  if(!item||loading||mutating)return;
  window.explorerSearch?.visit(item);
  if(item.Dir)navigate(item.Path,{targetRoot:itemRoot});
  else if(item.Kind==='shortcut'||localInternetShortcut(item))openDirectoryShortcut(item);
  else if(usesFileEditor(item))openEditorOrPreview(item,itemRoot);
  else if(usesSystemApplication(item))openSystemApplication(item,itemRoot);
  else preview(rows.indexOf(item));
}
$('openSelected').onclick=()=>activateResource(selected()[0]);
// Only the text itself is a rename target. A title spans the entire name
// column, and photo captions let pointer events pass through to the image.
function onExplorerName(open,x,y){
  const title=open.querySelector('.entry-title');
  if(!title)return false;
  const inside=rect=>x>=rect.left&&x<rect.right&&y>=rect.top&&y<rect.bottom;
  if(!inside(title.getBoundingClientRect()))return false;
  const range=document.createRange();
  range.selectNodeContents(title.querySelector('.tagged-name')||title);
  return Array.from(range.getClientRects()).some(inside);
}
// One pending click per pane, independent of the number of virtual rows.
function initializeClickRename(){
  const entries=$('entries');
  let press,timer;
  function cancel(){
    press=null;
    if(timer){clearTimeout(timer);timer=null}
  }
  function eligible(card,item){
    return !loading&&!mutating&&!inlineRename&&!selectionMode&&!displayedSearch&&!optionOn('single')&&
      selection.size===1&&selection.has(item.Path)&&!$('rename').disabled&&
      document.hasFocus()&&(document.activeElement===document.body||entries.contains(document.activeElement))&&
      card.isConnected&&card.explorerEntry===item&&!explorerBlockingDialog()&&$('contextMenu').hidden;
  }
  const plain=event=>event.button===0&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey;
  window.addEventListener('pointerdown',event=>{
    cancel();
    if(event.pointerType!=='mouse'||!plain(event)||event.defaultPrevented)return;
    const open=event.target.closest?.('.entry-open');
    if(!open||!entries.contains(open))return;
    const card=open.closest('.entry'),item=card?.explorerEntry;
    if(item&&eligible(card,item)&&onExplorerName(open,event.clientX,event.clientY)){
      press={open,card,item,revision:requestID,x:event.clientX,y:event.clientY};
    }
  },true);
  entries.addEventListener('click',event=>{
    const down=press;
    press=null;
    if(!down||event.defaultPrevented||event.detail!==1||!plain(event)||!down.open.contains(event.target)||
       Math.hypot(event.clientX-down.x,event.clientY-down.y)>4)return;
    timer=setTimeout(()=>{
      timer=null;
      if(down.revision===requestID&&eligible(down.card,down.item))beginInlineRename();
    },boot.DoubleClickMS||500);
  });
  for(const name of ['keydown','pointercancel','dragstart','contextmenu','dblclick'])window.addEventListener(name,cancel,true);
  window.addEventListener('blur',cancel);
  window.addEventListener('scroll',cancel,{passive:true});
  window.addEventListener('wheel',cancel,{capture:true,passive:true});
}
initializeClickRename();
// Marquee selection prevents the browser's normal focus change on blank space.
$('listingScroll').addEventListener('pointerdown',event=>{
 if(inlineRename&&!inlineRename.box.contains(event.target))inlineRename.input.blur();
},true);
$('entries').addEventListener('click',event=>{if(!event.target.closest('.entry,.entry-inline')&&!loading&&!mutating){selection.clear();selectionAnchor='';actions()}});
$('entries').addEventListener('dblclick',event=>{
  if(!doubleClickUp||!path||loading||mutating||selectionMode||$('up').disabled||explorerBlockingDialog())return;
  if(event.ctrlKey||event.shiftKey||event.altKey||event.metaKey||event.target.closest('.entry,.entry-inline,button,input,select,a'))return;
  $('up').click();
});
async function loadPreferences(){
  let stored={},legacyFavorites=[],hasLegacy=false;
  preferenceLoadError=local?boot.PreferencesError||'':'';
  try{const raw=localStorage.getItem('hamster.files.view');stored=JSON.parse(raw||'{}')||{};hasLegacy=raw!==null}catch{}
  if(local)try{const raw=localStorage.getItem('hamster.files.favorites');const parsed=JSON.parse(raw||'[]');if(Array.isArray(parsed))legacyFavorites=parsed.filter(x=>typeof x==='string').slice(0,20);hasLegacy=hasLegacy||raw!==null}catch{}
  const saved=local&&boot.Preferences?boot.Preferences:stored;
  shellPins=windowsShellEnabled()&&Array.isArray(saved.shellPins)?saved.shellPins:[];
  shellPinHints=shellPins.length&&Array.isArray(saved.shellPinHints)?saved.shellPinHints:[];
  loadExplorerOptions(local?saved.display:null);
  view=validExplorerLayout(saved.view)?saved.view:'grid';tileSize=Number.isFinite(saved.tileSize)?Math.max(140,Math.min(420,saved.tileSize)):180;
  tileGap=Number.isInteger(saved.tileGap)?Math.max(0,Math.min(32,saved.tileGap)):16;
  photoGap=Number.isInteger(saved.photoGap)?Math.max(0,Math.min(32,saved.photoGap)):4;
  listDensity=savedListDensity(saved)||'standard';
  view=listViewForDensity(view,listDensity);
  groupEntries=typeof saved.groupEntries==='boolean'?saved.groupEntries:null;inlineFolders=saved.inlineFolders===true;
  showHidden=saved.showHidden!==false;showExtensions=saved.showExtensions!==false;
  showThumbnails=saved.showThumbnails!==false;doubleClickUp=saved.doubleClickUp===true;
  listColumns=readExplorerColumns(saved.listColumns);
  listColumnWidths=readExplorerColumnWidths(saved.listColumnWidths);
  defaultView=view;defaultSizing={tileSize,tileGap,photoGap,listDensity};rememberLayouts=saved.rememberLayouts!==false;
  autoPhotoFolders=saved.autoPhotoFolders===true;
  folderLayouts.clear();
  let records=saved.folderLayouts;
  if(!local)try{records=JSON.parse(localStorage.getItem(folderLayoutStorage)||'[]')}catch{}
  if(Array.isArray(records))for(const record of records.slice(-maxFolderLayouts)){
    const key=folderLayoutKey(record?.root,record?.path);
    if(key&&validLayoutSnapshot(record.layout))folderLayouts.set(key,record);
  }
  pageSize=explorerPageSizes.includes(saved.pageSize)?saved.pageSize:200;
  showAll=local&&saved.showAll===true;
  sidebarCollapsed=saved.sidebarCollapsed===true;
  sidebarGroups={};
  for(const trigger of document.querySelectorAll('[data-sidebar-group]')){
    const group=trigger.dataset.sidebarGroup,value=saved.sidebarGroups?.[group];
    if(typeof value==='boolean')sidebarGroups[group]=value;
  }
  applyExplorerSidebarGroups();
  defaultSort=validExplorerSort(saved.sort)?saved.sort:'name';defaultOrder=['asc','desc'].includes(saved.order)?saved.order:defaultExplorerSortOrder(defaultSort);
  hoverPreviewEnabled=(window.toolboxFeedback?.listVideoMode?.()||(saved.hoverPreview===false?'off':'hover'))==='hover';
  syncExplorerOpenHints();
  detailsSizing.load(saved);
  detailsPaneOpen=saved.detailsPane===true;updateDetailsPane();
  syncExplorerPagination();sortKey=defaultSort;sortOrder=defaultOrder;applySidebar();
  favorites=local?(boot.Preferences?boot.Preferences.favorites:legacyFavorites):[];
  if(!Array.isArray(favorites))favorites=[];
  // Migrate only on first use. An empty browser on a new port must never replace saved favorites.
  if(local&&!boot.Preferences&&!preferenceLoadError&&hasLegacy){if(!await savePreferences({view,pageSize,showAll,tileSize,tileGap,photoGap,listDensity,groupEntries,inlineFolders,showHidden,showExtensions,listColumns,listColumnWidths,sidebarGroups,detailsPane:detailsPaneOpen,favorites:[...favorites]}))preferenceLoadError='旧收藏未能保存到工具箱，请检查数据目录是否可写。'}
}
function syncExplorerPagination(){
  $('pageSize').value=pageSize;
  $('pageSize').closest('.pagination').hidden=showAll||explorerHomePage.active&&total<=pageSize;
  $('previous').disabled=showAll||offset===0;
  $('next').disabled=showAll||offset+rows.length>=total;
  $('page').textContent=showAll?'':total?Math.floor(offset/pageSize)+1+' / '+Math.ceil(total/pageSize):'0 / 0';
}
// Do not tear down a preview, rename or in-flight navigation in another pane.
let pendingPagination=null,changingPagination=false;
async function applyPendingPagination(){
  if(!pendingPagination||changingPagination||loading||mutating||inlineRename||document.querySelector('dialog[open]:not(#fileEditor:not(.editor-expanded)):not(#generalSettingsDialog)'))return;
  const {size,all,remote}=pendingPagination;
  pendingPagination=null;
  if(size===pageSize&&all===showAll){syncExplorerPagination();syncExplorerOptions();return}
  const previousSize=pageSize,previousAll=showAll;
  pageSize=size;showAll=all;
  syncExplorerPagination();syncExplorerOptions();
  if(viewingRecycleBin())syncRecycleDisplay();
  else{
    changingPagination=true;
    const page=showAll?0:Math.floor(offset/pageSize)*pageSize;
    const listing=navigate(path,{remember:false,page,selectionSnapshot:captureDirectorySelection({})});
    const id=requestID;
    const loaded=await listing;
    changingPagination=false;
    if(pendingPagination)queueMicrotask(applyPendingPagination);
    // Never leave a partial listing labelled as the whole folder after a failed read.
    if(!loaded&&id===requestID){
      pageSize=previousSize;showAll=previousAll;
      syncExplorerPagination();syncExplorerOptions();return;
    }
  }
  if(!remote){
    saveDisplayOption({pageSize,showAll});
    window.explorerPanes?.notify('pagination',size,all);
  }
}
function setExplorerPagination(size,all,remote=false){
  if(!explorerPageSizes.includes(size)||typeof all!=='boolean'||(all&&!local))return;
  pendingPagination={size,all,remote};
  applyPendingPagination();
}
document.addEventListener('close',applyPendingPagination,true);
function savePreferences(change){
  if(!local)return Promise.resolve(true);
  const id=++preferenceSaveID;
  preferenceWrites=preferenceWrites.then(async()=>{try{await api('preferences',change);return true}catch(e){if(id===preferenceSaveID)say('设置保存失败，重启后可能丢失：{error}',true,false,{error:()=>explorerText(e.message)});return false}});
  return preferenceWrites;
}
function folderLayoutKey(targetRoot,folder){
  if(typeof folder!=='string'||folder.length>4096||/[\x00-\x1f\x7f]/.test(folder))return '';
  if(local){
    if(!folder)return '';
    return separator()==='\\'?'local:'+folder.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase():'local:'+(folder.replace(/\/+$/,'')||'/');
  }
  return boot?.Roots?.some(share=>share.ID===targetRoot)?JSON.stringify([targetRoot,folder.replace(/\/+$/,'')]):'';
}
function validLayoutSnapshot(layout){
  return layout&&validExplorerLayout(layout.view)&&validExplorerSort(layout.sort)&&['asc','desc'].includes(layout.order)&&Number.isInteger(layout.tileSize)&&layout.tileSize>=140&&layout.tileSize<=420&&[layout.tileGap,layout.photoGap].every(gap=>Number.isInteger(gap)&&gap>=0&&gap<=32);
}
function rememberedLayout(targetRoot,folder){
  return rememberLayouts&&!window.toolboxDesktopMedia?.standalone?folderLayouts.get(folderLayoutKey(targetRoot,folder))?.layout:null;
}
// Only inherit ordering. Layout, density and automatic photo detection remain local.
function inheritedExplorerSort(targetRoot,folder){
  if(!rememberLayouts||!folder||window.toolboxDesktopMedia?.standalone)return null;
  const key=folderLayoutKey(targetRoot,folder),sep=local?separator():'/';
  let best=null,length=-1;
  for(const [parentKey,record] of folderLayouts){
    if(!record.layout.sortChildren||parentKey===key||!local&&record.root!==targetRoot)continue;
    const prefix=local?parentKey:record.path.replace(/\/+$/,'');
    if(prefix.length>length&&(local?key:folder).startsWith(prefix.endsWith(sep)?prefix:prefix+sep)){
      best=record.layout;length=prefix.length;
    }
  }
  if(!best)return null;
  const {sort,order,sortGroup,sortFolders}=best;
  return {sort,order,sortGroup,sortFolders};
}
function defaultExplorerLayout(){return {view:defaultView,sort:defaultSort,order:defaultOrder,...defaultSizing}}
// Only a fallback for the open directory. Never save an inferred view as
// either the global default or a manual folder preference.
function folderDefaultView(){return autoPhotoFolders&&mediaMajority?'photos':defaultView}
function folderDefaultLayout(){return {...defaultExplorerLayout(),view:folderDefaultView()}}
function applyLayoutSnapshot(layout){
  ({view,sort:sortKey,order:sortOrder,tileSize,tileGap,photoGap}=layout);
  sortFolders=layout.sortFolders||'';sortGroup=layout.sortGroup||'';sortChildren=!!layout.sortChildren;
  listDensity=savedListDensity(layout)||defaultSizing.listDensity;
  view=listViewForDensity(view,listDensity);
}
function syncLayoutMemory(){
  const setting=$('rememberLayouts');
  if(!layoutSettingsBusy)setting.checked=rememberLayouts;
  setting.disabled=layoutSettingsBusy;
  if(!layoutSettingsBusy)$('autoPhotoFolders').checked=autoPhotoFolders;
  $('autoPhotoFolders').disabled=layoutSettingsBusy;
  $('forgetLayout').disabled=layoutSettingsBusy||!rememberedLayout(root,path);
  $('browseDefaultView').value=defaultView;
}
function saveGuestFolderLayouts(){
  if(!local)try{localStorage.setItem(folderLayoutStorage,JSON.stringify([...folderLayouts.values()]))}catch{return false}
  return true;
}
// Toolbar changes belong to the current folder. Only Settings writes defaults.
function persistExplorerLayout(density=savedListDensity(rememberedLayout(root,path))){
  const key=folderLayoutKey(root,path);
  if(rememberLayouts&&key){
    const layout={view:listViewForDensity(view,density),sort:sortKey,order:sortOrder,tileSize,tileGap,photoGap};
    if(sortFolders)layout.sortFolders=sortFolders;
    if(sortGroup)layout.sortGroup=sortGroup;
    if(sortChildren)layout.sortChildren=true;
    if(density)layout.listDensity=density;
    const record={path,layout};
    folderLayouts.delete(key);folderLayouts.set(key,local?record:{...record,root});
    if(folderLayouts.size>maxFolderLayouts)folderLayouts.delete(folderLayouts.keys().next().value);
    if(local)savePreferences({folderLayout:record});
    else if(!saveGuestFolderLayouts())say('保存失败，请重试。',true);
  }
  syncLayoutMemory();syncExplorerOptions();
}
function setDefaultListDensity(value){
  defaultSizing.listDensity=listDensity=value;
  defaultView=listViewForDensity(defaultView,value);
  view=listViewForDensity(view,value);
  const change={view:defaultView,listDensity:value};
  const current=rememberedLayout(root,path);
  if(savedListDensity(current)){
    // Clear just this override in the same write as the default. Keep the
    // folder's other preferences, including its icon size and sort order.
    const layout={...current,view:listViewForDensity(current.view,'standard')};
    delete layout.listDensity;
    change.folderLayout={path,layout};
    folderLayouts.set(folderLayoutKey(root,path),change.folderLayout);
  }
  setView();rememberTab();persistTabs();
  saveDisplayOption(change);
}
function restoreCurrentExplorerLayout(){
  if(loading||mutating||viewingRecycleBin())return;
  const saved=rememberedLayout(root,path);
  if(!saved&&autoPhotoFolders&&mediaMajority===undefined&&(path||root)&&!$('search').value){
    // Turning on detection in an already open folder needs the full result,
    // which may span many pages. The listing cache can serve this request.
    navigate(path,{remember:false,page:offset,restoreLayout:true});
    return;
  }
  const layout=saved||{...folderDefaultLayout(),...inheritedExplorerSort(root,path)};
  const resort=sortKey!==layout.sort||sortOrder!==layout.order||sortFolders!==(layout.sortFolders||'')||sortGroup!==(layout.sortGroup||'');
  closeInlineFolder();stopVideoHover();applyLayoutSnapshot(layout);setView();groupExplorerEntries();
  if(resort)navigate(path,{remember:false});else{rememberTab();persistTabs()}
}
function initializeExplorerLayoutSettings(){
  const section=$('explorerLayoutSettings'),dialog=$('generalSettingsDialog');
  section.hidden=false;
  dialog.addEventListener('close',()=>$('layoutSettingsStatus').hidden=true);
  if(local){$('generalTabBrowse').hidden=false;initializeExplorerOptions();explorerShortcuts.initialize?.(boot.Preferences?.shortcuts);return}
  dialog.dataset.layoutOnly='';
  dialog.querySelector('.general-settings-tabs').hidden=true;
  for(const panel of dialog.querySelectorAll('[role=tabpanel]'))panel.hidden=panel.id!=='generalBrowse';
  $('explorerBrowseOptions').hidden=$('browseDefaultViewRow').hidden=true;
  $('generalSettingsStatus').hidden=true;
  explorerCopyAttribute($('openGeneralSettings'),'title','通用设置：资源管理器布局');$('openGeneralSettings').hidden=false;
}
async function writeLayoutSetting(change,apply,message){
  const dialog=$('generalSettingsDialog'),focus=document.activeElement,restoreFocus=[ $('rememberLayouts'),$('forgetLayout'),$('autoPhotoFolders') ].includes(focus);
  layoutSettingsBusy=true;syncLayoutMemory();
  const status=$('layoutSettingsStatus');status.hidden=false;status.textContent='正在保存…';
  try{
    const saved=await savePreferences(change);
    setExplorerCopy(status,saved&&apply()!==false?message:'保存失败，请重试。');
  }finally{
    layoutSettingsBusy=false;syncLayoutMemory();
    if(restoreFocus&&dialog.open&&document.activeElement===document.body)(focus.disabled?$('rememberLayouts'):focus).focus();
  }
}
$('autoPhotoFolders').onchange=()=>{
  if(sizeSaveTimer)saveExplorerSize();
  const enabled=$('autoPhotoFolders').checked;
  writeLayoutSetting({autoPhotoFolders:enabled},()=>{
    autoPhotoFolders=enabled;
    if(!cacheExplorerView()&&!local){autoPhotoFolders=!enabled;return false}
    if(!rememberedLayout(root,path)&&!$('search').value)restoreCurrentExplorerLayout();
  },'已自动保存');
};
$('rememberLayouts').onchange=()=>{
  if(sizeSaveTimer)saveExplorerSize();
  const enabled=$('rememberLayouts').checked;
  writeLayoutSetting({rememberLayouts:enabled},()=>{
    rememberLayouts=enabled;
    if(!cacheExplorerView()&&!local){rememberLayouts=!enabled;return false}
    restoreCurrentExplorerLayout();
  },enabled?'已启用目录布局记忆。':'已暂停目录布局记忆。');
};
$('forgetLayout').onclick=()=>{
  if(sizeSaveTimer)saveExplorerSize();
  const key=folderLayoutKey(root,path),record=folderLayouts.get(key);
  if(!record)return;
  writeLayoutSetting({folderLayout:{path,layout:null}},()=>{
    folderLayouts.delete(key);
    if(!saveGuestFolderLayouts()){folderLayouts.set(key,record);return false}
    if(key===folderLayoutKey(root,path))restoreCurrentExplorerLayout();
  },'已清除此目录的布局记忆。');
};
let explorerDrives=null,explorerDrivesLoading=false,explorerBranchID=0;
function explorerDiskUsage(disk){
  if(!(disk?.Total>0&&disk.Free>=0&&disk.Free<=disk.Total))return null;
  const {Total,Free}=disk,used=(Total-Free)/Total*100,bar=document.createElement('progress');
  bar.max=100;bar.value=used;bar.className='disk-usage-bar';bar.classList.toggle('disk-low-space',used>=90);
  explorerCopyAttribute(bar,'aria-label','磁盘已用空间');
  const available=bytes(Free);
  return {available,label:'{available} 可用 / {total}',values:{available,total:bytes(Total)},bar};
}
function showExplorerDiskUsage(open,meta,usage){
  const label=document.createElement('span');setExplorerCopy(label,usage.label,usage.values);
  meta.classList.add('disk-usage');meta.replaceChildren(label,usage.bar);explorerCopyAttribute(meta,'title',usage.label,usage.values);
  open.entryValues.space=()=>explorerText(usage.label,usage.values);
}
function setExplorerFileSize(item,meta,title,date){
  meta.textContent=bytes(item.Size);
  // The compact grid has no separate size or modification columns.
  title.title=[item.Name,meta.textContent,date.textContent].filter(Boolean).join(' · ');
}
function refreshExplorerSizeUnits(){
  // Reformat the current page without restarting thumbnail or folder-size requests.
  for(const {card,open,meta} of selectionCards){
    if(!meta)continue;
    const item=card.explorerEntry;
    if(item.Kind==='drive'){
      const usage=explorerDiskUsage(item.Disk);
      if(!usage)continue;
      showExplorerDiskUsage(open,meta,usage);
      syncEntryOpenHint({card,open});
    }else if(item.Dir){
      const row=directorySizeRows.get(item);
      if(row?.result)setListingDirectorySize(row,...row.previousCopy);
    }else if(item.Kind!=='shortcut')setExplorerFileSize(item,meta,open.querySelector('.entry-title'),open.querySelector('.entry-date'));
  }
  if(explorerDrives)renderExplorerDrives();
  if(sortKey==='size'&&shouldGroupEntries())groupExplorerEntries();
  updateSelectionSummary();
  if(detailsItem)updateExplorerDetailFields(detailsItem);
}
function createExplorerDriveBranch(entry,depth=0){
  const branch=document.createElement('div'),row=document.createElement('div'),panel=document.createElement('div');
  branch.className='computer-branch';branch.dataset.path=entry.Path;
  branch.style.setProperty('--branch-indent',Math.min(depth,6)*13+'px');
  row.className='computer-branch-row';
  panel.className='computer-branch-children';panel.id='computer-branch-'+(++explorerBranchID);panel.hidden=true;
  const name=entry.Name||entry.Path;
  const open=button('',()=>openSidebarLocation(entry.Path),depth?'computer-folder':'computer-drive');
  open.dataset.path=entry.Path;
  open.classList.toggle('active',sidebarMatches(entry.Path));
  open.onauxclick=event=>{if(event.button===1){event.preventDefault();openFileTab({root:'',path:entry.Path})}};
  setExplorerDropFolder(open,entry.Path,'');
  if(depth||entry.Kind==='terminal'||entry.Kind==='user'){
    labelLocation(open,{name,title:entry.Path});
    open.prepend(explorerIcon(depth?'folder':entry.Kind));
    if(!depth)open.classList.add('explorer-place-open');
  }

  const toggle=button('',()=>{
    panel.hidden=!panel.hidden;toggle.setAttribute('aria-expanded',String(!panel.hidden));
    if(panel.hidden){
      request?.abort();request=null;panel.replaceChildren();panel.removeAttribute('aria-busy');
    }else loadFolders(0);
  },'computer-branch-toggle');
  explorerCopyAttribute(toggle,'title','展开或折叠 {name}',{name});explorerCopyAttribute(toggle,'aria-label','子文件夹 · {name}',{name});
  toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls',panel.id);
  toggle.append(controlIcon('forward'));
  row.append(toggle,open);branch.append(row,panel);

  let request=null;
  async function loadFolders(offset,source){
    if(request)return;
    const controller=new AbortController();request=controller;
    const revision=requestID,tab=activeFileTab;
    const restoreFocus=source&&document.activeElement===source;
    const status=panel.querySelector(':scope > .computer-drive-status')||document.createElement('p');
    status.className='computer-drive-status';status.setAttribute('role','status');setExplorerCopy(status,'正在读取文件夹…');
    status.removeAttribute('title');source?.remove();panel.append(status);
    panel.setAttribute('aria-busy','true');
    let nextAction,firstNewFolder;
    const addAction=(label,next)=>{const action=explorerAction(label,()=>loadFolders(next,action),'computer-branch-action');panel.append(action);return action};
    try{
      const data=await readExplorerFolderPage(entry.Path,'',offset,controller.signal);
      if(controller.signal.aborted||!branch.isConnected)return;
      const entries=data.Entries||[],folders=entries.filter(item=>item.Dir&&item.Path);
      for(const folder of folders){
        const child=createExplorerDriveBranch(folder,depth+1);
        firstNewFolder??=child.querySelector('.computer-folder');
        panel.append(child);
      }
      const next=offset+entries.length;
      if(next>offset&&next<data.Total)nextAction=addAction('显示更多文件夹',next);
      if(!offset&&!folders.length){setExplorerCopy(status,'没有子文件夹');return}
      status.remove();
    }catch(error){
      if(!controller.signal.aborted&&branch.isConnected&&error.status!==401){
        if(entry.Kind==='drive')checkFailedDrive(entry.Path,revision,tab);
        setExplorerCopy(status,'无法读取文件夹');explorerCopyAttribute(status,'title',error.message);
        nextAction=addAction('重试',offset);
      }
    }finally{
      if(request===controller){
        request=null;panel.removeAttribute('aria-busy');
        if(restoreFocus&&document.activeElement===document.body)(firstNewFolder||nextAction||toggle).focus({preventScroll:true});
      }
    }
  }
  return branch;
}
function showSidebarSpace(open,usage,title){
  open.classList.toggle('has-disk-usage',Boolean(usage));
  if(usage){
    let space=open.querySelector('.computer-drive-space');
    if(!space){
      space=document.createElement('span');space.className='computer-drive-space';space.setAttribute('aria-hidden','true');
      open.append(space,usage.bar);
    }else{
      const bar=open.querySelector('.disk-usage-bar');
      bar.value=usage.bar.value;bar.className=usage.bar.className;
    }
    space.textContent=usage.available;
  }
  explorerHint(open,usage?'{name} · {space}':'{name}',{name:title,space:()=>explorerText(usage.label,usage.values)});
}
function renderExplorerDrives(){
  const list=$('roots');
  if(!explorerDrives?.length){
    const status=document.createElement('p');
    status.className='computer-drive-status';setExplorerCopy(status,explorerDrives?'未找到可用磁盘':'正在读取磁盘…');
    list.replaceChildren(status);
    return;
  }
  const focus=document.activeElement,restoreFocus=list.contains(focus);
  const existing=new Map([...list.children].map(branch=>[branch.dataset.path,branch]));
  const branches=explorerDrives.map(drive=>{
    const prior=existing.get(drive.Path);
    const branch=prior&&prior.classList.contains('locked-drive')===Boolean(drive.Locked)?prior:createExplorerDriveBranch(drive);
    branch.classList.toggle('locked-drive',Boolean(drive.Locked));
    const open=branch.querySelector('.computer-drive'),toggle=branch.querySelector('.computer-branch-toggle');
    const name=drive.Name||drive.Path,usage=explorerDiskUsage(drive.Disk);
    const title=name===drive.Path?name:name+' · '+drive.Path;
    labelLocation(open,{name,title});
    open.prepend(explorerIcon(explorerIconKind(drive)));
    if(drive.Locked){
      toggle.disabled=true;toggle.style.visibility='hidden';
      delete open.dataset.dropFolder;delete open.dataset.dropRoot;
      const badge=document.createElement('span');badge.className='drive-lock-label';setExplorerCopy(badge,'已锁定');open.append(badge);
      explorerHint(open,'{drive} 已被 BitLocker 锁定',{drive:title});
      open.oncontextmenu=event=>showContextMenu(event,drive);
      return branch;
    }
    open.classList.toggle('active',sidebarMatches(drive.Path));
    showSidebarSpace(open,usage,title);
    explorerCopyAttribute(toggle,'title','展开或折叠 {name}',{name});
    explorerCopyAttribute(toggle,'aria-label','子文件夹 · {name}',{name});
    return branch;
  });
  list.replaceChildren(...branches);
  if(restoreFocus&&list.contains(focus))focus.focus({preventScroll:true});
}
function setExplorerDrives(entries){
  explorerDrives=entries.filter(entry=>entry.Kind==='drive'&&entry.Path).sort((a,b)=>a.Path.localeCompare(b.Path,undefined,{numeric:true}));
  renderExplorerDrives();
  detectDriveLocks(explorerDrives);
}
async function loadExplorerDrives(){
  if(!local||explorerDrivesLoading)return;
  const list=$('roots'),previous=explorerDrives;
  explorerDrivesLoading=true;list.setAttribute('aria-busy','true');
  if(!previous)renderExplorerDrives();
  try{
    const data=await api('list',{Path:'',Sort:'name',Order:'asc',PageSize:50});
    if(explorerDrives===previous){
      const drives=data.Entries||[];
      if(!path&&rows.some(row=>row.Kind==='drive'&&row.Locked)){
        for(const item of rows){
          const fresh=drives.find(d=>d.Path===item.Path);
          if(item.Locked&&fresh?.Disk){item.Name=fresh.Name;item.Disk=fresh.Disk}
        }
        markDriveLocks(new Map(drives.filter(d=>d.Disk).map(d=>[d.Path,'ready'])));
      }
      setExplorerDrives(drives);
    }
  }catch(error){
    if(explorerDrives===previous&&!previous&&error.status!==401){
      list.replaceChildren(explorerAction('读取磁盘失败，重试',loadExplorerDrives,'computer-drive-retry'));
    }
  }finally{explorerDrivesLoading=false;list.removeAttribute('aria-busy')}
}
function applyDriveSpace(spaces){
  if(!explorerDrives)return;
  const changedRoots=explorerDrives.length!==Object.keys(spaces).length||explorerDrives.some(d=>!Object.hasOwn(spaces,d.Path));
  if(changedRoots){
    if(!path&&!displayedSearch&&!viewingRecycleBin()&&!liveDirectoryBlocked()){
      navigate('',{remember:false,force:true,selectionSnapshot:captureDirectorySelection({})});
    }else loadExplorerDrives();
    return;
  }
  if(explorerDrives.some(d=>d.Locked&&spaces[d.Path]))loadExplorerDrives();
  const changed=new Set();
  for(const item of [...explorerDrives,...(!path?rows:[])]){
    const disk=spaces[item.Path];
    if(item.Kind!=='drive'||!disk||item.Locked||disk.Total===item.Disk?.Total&&disk.Free===item.Disk?.Free)continue;
    item.Disk=disk;changed.add(item.Path);
  }
  if(!changed.size)return;
  for(const open of $('roots').querySelectorAll('.computer-drive')){
    if(!changed.has(open.dataset.path))continue;
    const drive=explorerDrives.find(d=>d.Path===open.dataset.path);
    const title=drive.Name&&drive.Name!==drive.Path?drive.Name+' · '+drive.Path:drive.Path;
    showSidebarSpace(open,explorerDiskUsage(drive.Disk),title);
  }
  if(!path)for(const {card,open,meta} of selectionCards){
    const item=card.explorerEntry;
    if(item.Kind!=='drive'||!changed.has(item.Path)||!meta)continue;
    showExplorerDiskUsage(open,meta,explorerDiskUsage(item.Disk));
    syncEntryOpenHint({card,open});
    if(detailsItem===item)updateExplorerDetailFields(item);
  }
}
let driveSpaceTimer,driveSpaceDue=0,driveSpaceBusy=false,driveSpacePending=false,lastDriveSpace=0;
function scheduleDriveSpace(progress=false){
  if(!windowsShellEnabled()||document.hidden||$('app').hidden)return;
  if(window.explorerPanes?.child){window.explorerPanes.notify('driveSpace',progress);return}
  const now=Date.now(),due=progress?Math.max(now+250,lastDriveSpace+4000):now+250;
  if(driveSpaceTimer&&driveSpaceDue<=due)return;
  if(driveSpaceBusy){if(!progress)driveSpacePending=true;return}
  clearTimeout(driveSpaceTimer);driveSpaceDue=due;
  driveSpaceTimer=setTimeout(async()=>{
    driveSpaceTimer=null;
    if(document.hidden||!explorerDrives||explorerDrivesLoading)return;
    const previous=explorerDrives;
    driveSpaceBusy=true;lastDriveSpace=Date.now();
    try{
      const spaces=await api('drive-space');
      if(previous===explorerDrives){
        applyDriveSpace(spaces);
        window.explorerPanes?.notify('applySpace',spaces);
      }
    }catch{/* Preserve the last known values when a drive is unavailable. */}
    finally{
      driveSpaceBusy=false;
      if(driveSpacePending){driveSpacePending=false;scheduleDriveSpace()}
    }
  },due-now);
}
window.addEventListener('focus',()=>{
  scheduleDriveSpace();
  if(!windowsShellEnabled()||loading||mutating||viewingRecycleBin()||explorerBlockingDialog()||!$('contextMenu').hidden)return;
  if(explorerDrives?.some(d=>d.Locked))loadExplorerDrives();
});
window.addEventListener('hamster-explorer-ready',()=>{
  if(local&&!explorerDrives&&!$('roots').hidden)loadExplorerDrives();
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleDriveSpace()});
function focusedExplorerLocation(){
  const id=window.explorerPanes?.focusedID?.();
  const secondary=id&&id!==activeFileTab&&fileTabs.find(tab=>tab.id===id);
  return secondary||{root,path};
}
function openSidebarLocation(folder,options){
  const open=window.explorerPanes?.navigateSidebar||navigate;
  return open(folder,options);
}
function sidebarMatches(folder,current=focusedExplorerLocation().path){
  return Boolean(current)&&sameBrowserPath(current,folder);
}
function syncExplorerSidebarSelection(){
  const current=focusedExplorerLocation();
  if(local){
    $('computerHome').classList.toggle('active',!current.path&&!viewingRecycleBin());
    for(const location of $('explorerRoots').querySelectorAll('.computer-drive,.computer-folder'))location.classList.toggle('active',sidebarMatches(location.dataset.path,current.path));
    for(const location of $('systemFavorites').children)location.classList.toggle('active',sidebarMatches(location.dataset.path,current.path));
    for(const row of $('favorites').children)row.querySelector('.location-button')?.classList.toggle('active',sidebarMatches(row.dataset.path,current.path));
    updateExplorerPlaceSelection();
  }else{
    for(const location of $('roots').children)location.classList.toggle('active',location.dataset.root===current.root);
  }
  updateQuickAccessButton();
}
function side(){
  const list=$('roots');
  if(!local){
    list.replaceChildren();
    for(const share of boot.Roots||[]){
      const name=sharedLocationName(share.ID),open=button('',()=>{openSidebarLocation('',{targetRoot:share.ID});closeNav()});
      labelLocation(open,{name,title:name});open.prepend(explorerIcon('shared'));
      open.dataset.root=share.ID;if(share.Writable)setExplorerDropFolder(open,'',share.ID);list.append(open);
    }
  }
  $('favorites').replaceChildren();const locations=favorites.filter(item=>typeof item==='string').slice(0,20).map(path=>({root:'',path}));
  for(const favorite of locations){
    const row=document.createElement('div'),b=button('',()=>{if(navigationSortClickBlocked())return;openSidebarLocation(favorite.path);closeNav()},'location-button');row.className='quick-access-row';row.dataset.path=favorite.path;labelLocation(b,locationDisplay(favorite,locations));b.prepend(explorerIcon('folder'));explorerCopyAttribute(b,'aria-label','打开快速访问目录 {path}',{path:favorite.path});
    setExplorerDropFolder(b,favorite.path,'');
    bindNavigationSort(row,'favorites',favorite.path,'y',moveQuickAccess,()=>!local||mutating||quickAccessSaving);
    row.oncontextmenu=event=>showQuickAccessContext(event,favorite.path,b);b.onkeydown=event=>{if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')showQuickAccessContext(event,favorite.path,b)};
    const more=button('···',event=>showQuickAccessContext(event,favorite.path,b),'quick-access-more');explorerCopyAttribute(more,'aria-label','快速访问操作 {path}',{path:favorite.path});explorerCopyAttribute(more,'title','快速访问操作');row.append(b,more);$('favorites').append(row)
  }
  $('quickAccess').hidden=!local;syncExplorerSidebarSelection();
}
async function loadSystemFavorites(){
  if(!canUseNativePrograms()||window.toolboxDesktopMedia?.standalone)return;
  const section=$('systemLocations'),list=$('systemFavorites'),refresh=$('refreshSystemFavorites');
  if(refresh.disabled)return;
  refresh.disabled=true;section.setAttribute('aria-busy','true');
  try{
    const entries=await api('system-favorites');
    if(!Array.isArray(entries))return;
    list.replaceChildren();
    for(const item of entries){
      const name=document.createElement('span');
      if(item.BuiltIn&&window.hamsterPresentation)window.hamsterPresentation.setText(name,item.Name);
      else name.textContent=item.Name;
      const open=button('',()=>{openSidebarLocation(item.Path);closeNav()},'system-favorite');open.append(explorerIcon(item.Kind),name);open.title=item.BuiltIn?item.Path:item.Name+' · '+item.Path;open.dataset.path=item.Path;
      setExplorerDropFolder(open,item.Path,'');
      open.classList.toggle('active',sidebarMatches(item.Path));
      open.onauxclick=event=>{if(event.button===1){event.preventDefault();openFileTab({root:'',path:item.Path})}};
      list.append(open);
    }
    section.hidden=entries.length===0;
    explorerHomePage.favorites(entries);
  }catch(e){if(!section.hidden&&e.status!==401)say('无法读取系统收藏夹：{error}',true,false,{error:()=>explorerText(e.message)})}
  finally{refresh.disabled=false;section.removeAttribute('aria-busy')}
}
$('refreshSystemFavorites').onclick=loadSystemFavorites;
window.addEventListener('hamster-explorer-ready',loadSystemFavorites);
const explorerHomePage=(()=>{
  const listing=$('listingScroll').parentElement,drives=$('homeDrives'),favorites=$('homeFavorites'),recent=$('homeRecent');
  let active=false,request=null,lastRead=0,changing=false;
  const recentEvent='hamster.files.home.recentChanged';
  const supported=()=>local&&!boot?.Remote&&boot?.Platform==='windows'&&!window.toolboxDesktopMedia?.standalone;
  const collapsed=heading=>heading.getAttribute('aria-expanded')==='false';
  function fold(heading,closed){
    heading.setAttribute('aria-expanded',String(!closed));
    if(heading===drives)listing.classList.toggle('home-drives-closed',active&&closed);
    else $(heading.getAttribute('aria-controls')).hidden=closed;
  }
  for(const heading of listing.querySelectorAll('.home-heading')){
    const key='hamster.files.home.folded.'+heading.getAttribute('aria-controls');
    try{fold(heading,localStorage.getItem(key)==='1')}catch{}
    heading.onclick=()=>{
      const closed=!collapsed(heading);
      fold(heading,closed);
      if(heading===drives&&closed)$('clearSelection').click();
      try{localStorage.setItem(key,closed?'1':'0')}catch{}
    };
  }
  function showFavorites(items){
    const grid=$('homeFolders');
    grid.replaceChildren();
    for(const item of items){
      const label=document.createElement('span');
      if(item.BuiltIn)setExplorerCopy(label,item.Name);else label.textContent=item.Name;
      const card=button('',()=>navigate(item.Path,{targetRoot:'',searchOverride:''}),'home-place');
      card.append(explorerIcon(item.Kind),label);card.title=item.Path;
      card.onauxclick=event=>{if(event.button===1){event.preventDefault();openFileTab({root:'',path:item.Path})}};
      setExplorerDropFolder(card,item.Path,'');
      grid.append(card);
    }
    favorites.hidden=!active||!items.length;
  }
  async function locate(file,open){
    if(!active||loading||mutating)return;
    const folder=editorParentPath(file.Path),tab=activeFileTab;
    const ok=await navigate(folder,{searchOverride:'',revealName:file.Name,selectionSnapshot:{
      [directorySelectionMemory]:{paths:[file.Path],anchor:file.Path,focused:file.Path}
    }});
    if(!ok||tab!==activeFileTab||!sameBrowserPath(path,folder))return;
    const item=rows.find(row=>!row.Dir&&sameBrowserPath(row.Path,file.Path));
    if(!item){say('文件已变化，请刷新后重新选择',true);return}
    if(open)activateResource(item);
  }
  function recentMenu(event,target,file){
    event.preventDefault();event.stopPropagation();closeContextMenu();
    if(!active||recent.hidden||changing||explorerBlockingDialog()||!recent.querySelector('.recent-file'))return;
    contextReturnFocus=target;
    const menu=$('contextMenu');
    const add=(label,run,icon)=>menu.append(contextMenuButton(label,()=>{closeContextMenu();run()},true,icon));
    if(file){
      add('打开',()=>locate(file,true),'external');
      add('打开所在文件夹',()=>locate(file,false),'folderOpen');
      add('复制完整路径',()=>copyResourcePath(file.Path),'copy');
      menu.append(document.createElement('hr'));
      add('从最近使用中移除',()=>changeRecent(file),'close');
    }
    add('清空最近记录',()=>changeRecent(null),'trash');
    presentContextMenu(event,target);
  }
  function bindRecentMenu(node,target,file=null){
    node.oncontextmenu=event=>recentMenu(event,target,file);
    node.onkeydown=event=>{
      if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')recentMenu(event,target,file);
    };
  }
  bindRecentMenu(recent,recent.querySelector('.home-heading'));
  function renderRecent(files){
    const list=$('homeRecentList'),time=new Intl.RelativeTimeFormat(document.documentElement.lang||'zh-CN',{numeric:'auto'});
    const focused=document.activeElement?.closest('.recent-file')?.dataset.path;
    list.replaceChildren();
    if(!files.length){
      const empty=document.createElement('p');setExplorerCopy(empty,'暂无最近使用的文件');list.append(empty);
    }
    for(const file of files){
      const row=document.createElement('div'),info=document.createElement('span'),name=document.createElement('span'),location=document.createElement('span');
      row.className='recent-file';row.dataset.path=file.Path;
      const folder=editorParentPath(file.Path),parts=folder.split(/[\\/]/).filter(Boolean);
      location.textContent=(parts.length>4?[parts[0],'…',...parts.slice(-2)]:parts).join('  ›  ');
      name.textContent=file.Name;info.append(name,location);
      const date=new Date(file.Used),used=document.createElement('time'),age=Math.max(0,(Date.now()-date)/1000);
      const [unit,scale]=age<60?['second',1]:age<3600?['minute',60]:age<86400?['hour',3600]:['day',86400];
      used.textContent=time.format(-Math.floor(age/scale),unit);used.title=date.toLocaleString();used.dateTime=file.Used;
      const open=button('',event=>{
        if(selection.size)$('clearSelection').click();
        if(event.detail===0||event.pointerType==='touch'||optionOn('single')&&event.detail===1)locate(file,true);
      },'recent-open');
      open.title=file.Path;open.append(explorerIcon(explorerIconKind(file)),info,used);
      open.ondblclick=()=>{if(!optionOn('single'))locate(file,true)};
      const reveal=button('',()=>locate(file,false),'recent-reveal');
      explorerHint(reveal,'打开所在文件夹');reveal.append(controlIcon('folderOpen'));
      bindRecentMenu(row,open,file);
      row.append(open,reveal);list.append(row);
      if(file.Path===focused)open.focus({preventScroll:true});
    }
  }
  function cancelRead(){
    request?.abort();request=null;lastRead=0;
  }
  function hideRecent(){
    cancelRead();
    if(recent.contains(contextReturnFocus))closeContextMenu();
    recent.hidden=true;$('homeRecentList').replaceChildren();
  }
  function showRecent(data){
    if(!active||!optionOn('recent')||!data?.Enabled){hideRecent();return}
    lastRead=Date.now();recent.hidden=false;
    renderRecent(data.Files||[]);
  }
  // Other panes and windows need only an invalidation, never filenames.
  function notifyRecent(value){
    try{localStorage.setItem(recentEvent,value+':'+Date.now())}catch{}
  }
  window.addEventListener('storage',event=>{
    if(event.key!==recentEvent||!windowsShellEnabled())return;
    const value=event.newValue?.split(':')[0];
    if(value==='on'||value==='off'){explorerOptions.recent=value;syncExplorerOptions()}
    hideRecent();refresh();
  });
  async function setVisible(enabled){
    const el=$('option-recent'),value=enabled?'on':'off',previous=explorerOptions.recent;
    el.disabled=true;explorerOptions.recent=value;
    if(!enabled)hideRecent();
    if(await savePreferences({display:{recent:value}}))notifyRecent(value);
    else explorerOptions.recent=previous;
    el.disabled=false;syncExplorerOptions();
    if(optionOn('recent'))refresh();else hideRecent();
  }
  async function changeRecent(file){
    if(changing||!windowsShellEnabled()||!optionOn('recent'))return;
    if(!file&&!await window.hamsterConfirm(explorerText('清空工具箱和 Windows 中所有本地文件的最近记录？原文件和文件夹记录会保留。'),{confirmText:'清空最近记录',danger:true}))return;
    if(!active||recent.hidden||changing)return;
    changing=true;cancelRead();
    const list=$('homeRecentList');
    list.setAttribute('aria-busy','true');
    if(file)Array.from(list.children).find(row=>row.dataset.path===file.Path)?.remove();
    const progress=setTimeout(()=>say('正在更新最近记录…'),400);
    try{
      const result=await api('recent-files',file?{Action:'remove',Path:file.Path}:{Action:'clear',Confirm:true},'');
      showRecent(result);
      say(result.Enabled?(file?'已移除最近记录':'已清空最近记录'):'');
    }catch(e){say(e.message,true);lastRead=0}
    finally{
      clearTimeout(progress);changing=false;list.removeAttribute('aria-busy');notifyRecent('refresh');
      if(!lastRead)refresh();
    }
  }
  async function refresh(){
    if(!active||request||changing||!optionOn('recent')||!windowsShellEnabled()||document.hidden||viewingRecycleBin())return;
    const controller=request=new AbortController();
    try{
      const data=await api('recent-files',{},'',controller.signal);
      if(!active||controller.signal.aborted)return;
      showRecent(data);
    }catch(e){if(!controller.signal.aborted)recent.hidden=true}
    finally{if(request===controller)request=null}
  }
  const resume=()=>{if(Date.now()-lastRead>1500)refresh()};
  window.addEventListener('focus',resume);
  document.addEventListener('visibilitychange',resume);
  return {
    get active(){return active},
    setVisible,
    favorites:showFavorites,
    visit(item){
      if(optionOn('recent')&&windowsShellEnabled()&&item?.Path&&!item.Dir)api('recent-files',{Path:item.Path},'').catch(()=>{});
    },
    sync(){
      const next=supported()&&!path&&!displayedSearch;
      if(next===active){if(next)resume();return}
      active=next;listing.classList.toggle('computer-home',active);
      favorites.hidden=!active||!$('homeFolders').childElementCount;
      drives.hidden=!active;fold(drives,collapsed(drives));
      if(active)refresh();
      else hideRecent();
    }
  };
})();
function inQuickAccess(folder){
  if(window.explorerPanes?.child)return window.explorerPanes.pinned(folder);
  return favorites.some(value=>sameBrowserPath(value,folder));
}
function updateQuickAccessButton(){const folder=focusedExplorerLocation().path,added=Boolean(folder)&&inQuickAccess(folder);$('favorite').disabled=!local||!folder||isExplorerNetworkServer(folder)||quickAccessSaving||added;setExplorerCopy($('favorite'),added?'已添加到快速访问':'添加到快速访问');explorerCopyAttribute($('favorite'),'title',added?'已添加；可在左侧快速访问项目上右键取消固定':'将当前目录添加到快速访问，重启后仍会保留')}
async function setQuickAccess(folder,add=true){
  if(window.explorerPanes?.child)return window.explorerPanes.pin(folder,add);
  if(!local||!folder||quickAccessSaving)return;
  if(add&&inQuickAccess(folder))return;
  if(add&&favorites.length>=20){say('快速访问最多添加20个目录，请先取消不需要的项目',true);return}
  const previous=[...favorites];quickAccessSaving=true;favorites=add?[folder,...favorites]:favorites.filter(value=>!sameBrowserPath(value,folder));side();
  const saved=await savePreferences({favorites:[...favorites]});quickAccessSaving=false;
  if(!saved){favorites=previous;side();return}
  side();try{localStorage.setItem('hamster.files.favorites',JSON.stringify(favorites))}catch{}say(add?'已添加到快速访问，重启后仍会保留':'已从快速访问取消固定，原目录不会删除');
}
$('favorite').onclick=()=>setQuickAccess(focusedExplorerLocation().path);
function applyExplorerSizing(){
  cancelFileMarquee?.();
  const entries=$('entries'),gap=view==='photos'?photoGap:tileGap;
  entries.style.setProperty('--tile-width',tileSize+'px');entries.style.setProperty('--tile-height',Math.round(tileSize*.65)+'px');entries.style.setProperty('--tile-gap',gap+'px');
  entries.style.setProperty('--row-scale',1+(tileSize-180)/320);
  $('tileGap').value=gap;$('tileGapValue').textContent=gap+'px';$('tileGapControl').hidden=view!=='grid'&&view!=='photos';
  $('sizingSummary').textContent=$('tileGapControl').hidden?String(tileSize):tileSize+' / '+gap+'px';
  $('tileSize').value=tileSize;$('tileSizeValue').textContent=tileSize;cacheExplorerView();queuePhotoLayout();
  refreshOrdinaryThumbnails();
  listingWindow?.schedule();
}
function setView(){
  const entries=$('entries');
  listingWindow?.finishGrid();
  if(listingNeedsRebuild()){
    render();return;
  }
  if(view!=='photos'&&photoWall){
    stopPhotoReads();
    for(const {card} of selectionCards)if(card.photoMedia){
      if(!card.photoMedia.meta)mountExplorerCard(card.photoMedia);
      else{
        card.photoLoadedKey=null;card.photoLoadedSize=0;
        loadOrdinaryThumbnail(card);
      }
    }
  }
  entries.className='entries '+(view==='compact'?'list compact':view==='photos'?'grid photos':view)+(selectionMode||optionOn('checks')?' selecting':'');
  entries.classList.toggle('drive-grid',view==='grid'&&local&&!path&&!displayedSearch&&boot?.Platform==='windows');
  explorerHomePage.sync();
  const layout=explorerLayouts[view];
  $('view').querySelector('.current-layout-icon')?.remove();
  const icon=controlIcon(layout.icon);icon.classList.add('current-layout-icon');$('view').append(icon);
  explorerHint($('view'),'布局与显示选项 · {layout}',{layout:()=>explorerText(layout.label)});
  for(const action of document.querySelectorAll('[data-layout]'))action.setAttribute('aria-pressed',String(action.dataset.layout===(isListLayout()?'list':view)));
  syncExplorerColumns();updateExplorerSort();syncLayoutMemory();applyExplorerSizing();syncExplorerDisplayOptions();
  if(listingWindow){entries.classList.add(listingWindow.photos?'photo-window':'windowed');listingWindow.refresh()}
}
function shouldGroupEntries(){return sortGroup?sortGroup!=='none':groupEntries??(view==='photos'&&sortKey==='modified')}
function groupPageEntries(items){
  if(!sortGroup||sortGroup==='none'||sortGroup==='sort')return items;
  // Preserve the order within each group and use the same order for keyboard navigation.
  const groups=new Map();
  for(const item of items){
    const label=entryGroupName(item);
    if(!groups.has(label))groups.set(label,[]);
    groups.get(label).push(item);
  }
  return [...groups.values()].flat();
}
function syncExplorerDisplayOptions(){
  const entries=$('entries'),list=isListLayout();
  $('recycleList').dataset.density=defaultSizing.listDensity;
  entries.classList.toggle('persistent-checks',optionOn('checks')&&!selectionMode);
  entries.classList.toggle('spacious',list&&listDensity==='spacious');
  entries.classList.toggle('inline-folders',list&&inlineFolders&&!$('search').value.trim());
  entries.classList.toggle('hide-extensions',!showExtensions);
  $('listDensitySettings').hidden=$('layoutInlineSetting').hidden=!list;
  for(const action of document.querySelectorAll('[data-list-density]'))action.setAttribute('aria-pressed',String(action.dataset.listDensity===listDensity));
  $('layoutGroupEntries').checked=shouldGroupEntries();$('layoutInlineFolders').checked=inlineFolders;
  $('layoutShowHidden').checked=showHidden;$('layoutShowExtensions').checked=showExtensions;
  $('browseShowHidden').checked=showHidden;$('browseShowExtensions').checked=showExtensions;
  syncExplorerOptions();
  $('browseShowThumbnails').checked=showThumbnails;$('browseDoubleClickUp').checked=doubleClickUp;
}
function entryGroupName(item){
  const key=sortGroup&&sortGroup!=='sort'?sortGroup:sortKey;
  if(item.Kind==='drive')return '磁盘';
  if(item.Kind==='network-share')return '共享目录';
  if(item.Dir)return '文件夹';
  if(key==='type')return explorerTypeLabel(item);
  if(key==='extension')return explorerExtension(item)||'无扩展名';
  const metadata=item.SortMetadata;
  if(key==='duration')return metadata?.Duration?mediaTime(metadata.Duration):'未知';
  if(key==='bitrate')return metadata?.Bitrate?Math.round(metadata.Bitrate/1000)+' kb/s':'未知';
  if(key==='attributes')return explorerAttributeLabel(metadata?.Attributes);
  if(key==='image-size')return metadata?.Width&&metadata?.Height?metadata.Width+' × '+metadata.Height+' 像素':'无图像尺寸';
  if(key==='modified'||key==='created'){
    const stamp=key==='created'?metadata?.Created:item.Modified,date=new Date(stamp);
    return stamp&&Number.isFinite(date.getTime())&&date.getUTCFullYear()>1?date.toLocaleDateString('zh-CN'):key==='created'?'创建日期未知':'修改日期未知';
  }
  if(key==='size'){
    if(item.Size===0)return '空文件';
    const {base,groups}=explorerSizeScale();
    return groups[item.Size<base**2?0:item.Size<base**3?1:2];
  }
  const first=item.Name.charAt(0).toUpperCase();
  return /^[A-Z]$/.test(first)?first:/^[0-9]$/.test(first)?'数字':'其他名称';
}
function explorerGroupHeading(label){
  const heading=document.createElement('h3');
  heading.className=view==='photos'?'entry-group-heading photo-date-heading':'entry-group-heading';
  setExplorerCopy(heading,'{label}',{label:()=>label.split(' · ').map(v=>v.endsWith(' 像素')?explorerText('{size} 像素',{size:v.slice(0,-3)}):explorerText(v)).join(' · ')});
  return heading;
}
function groupExplorerEntries(){
  if(listingNeedsRebuild()){render();return}
  if(listingWindow){listingWindow.regroup();return}
  const entries=$('entries');for(const heading of entries.querySelectorAll('.entry-group-heading'))heading.remove();
  if(shouldGroupEntries()){
    let previous='';
    for(const [index,card] of [...entries.querySelectorAll(':scope > .entry')].entries()){
      const label=entryGroupName(rows[index]);
      if(label===previous)continue;
      card.before(explorerGroupHeading(label));previous=label;
    }
  }
  if(view==='photos')preparePhotoWall(entries);
  layoutExplorerPhotos();
}
function appendDisplayName(target,item){
  // Only the volume label may truncate in the drive grid, never the drive letter.
  const letter=item.Kind==='drive'&&item.Name.match(/ \([A-Z]:\)$/i);
  if(letter){
    const label=document.createElement('span');label.className='drive-label';label.textContent=item.Name.slice(0,letter.index);
    target.append(label,letter[0]);return;
  }
  const dot=item.Name.lastIndexOf('.');
  if(item.Dir||dot<=0||dot===item.Name.length-1){target.append(item.Name);return}
  const extension=document.createElement('span');extension.className='file-extension';extension.textContent=item.Name.slice(dot);
  target.append(item.Name.slice(0,dot),extension);
}
function closeInlineFolder(){
  if(!expandedFolder)return;
  const {controller,toggle,panel}=expandedFolder;expandedFolder=null;
  controller.abort();toggle.setAttribute('aria-expanded','false');toggle.removeAttribute('aria-controls');panel.remove();
}
function addInlineFolderToggle(card,item,itemRoot){
  const toggle=button('',()=>toggleInlineFolder(card,item,itemRoot,toggle),'entry-folder-expand');
  explorerHint(toggle,'展开或收起文件夹：{name}',{name:item.Name});
  toggle.setAttribute('aria-expanded','false');toggle.append(controlIcon('forward'));card.append(toggle);
}
async function toggleInlineFolder(card,item,itemRoot,toggle){
  if(loading||mutating||selectionMode||!isListLayout()||!inlineFolders)return;
  const closing=expandedFolder?.toggle===toggle;closeInlineFolder();if(closing)return;
  const panel=document.createElement('section'),status=document.createElement('p');
  panel.id='expandedFolder';panel.className='entry-inline';explorerCopyAttribute(panel,'aria-label','{name} 的内容',{name:item.Name});
  status.setAttribute('role','status');setExplorerCopy(status,'正在读取文件夹…');panel.append(status);card.after(panel);
  toggle.setAttribute('aria-controls',panel.id);toggle.setAttribute('aria-expanded','true');
  const controller=new AbortController(),request={controller,toggle,panel};expandedFolder=request;
  try{
    const result=await api('list',{Path:item.Path,Sort:sortKey,Order:sortOrder,PageSize:50,...(!showHidden&&{HideHidden:true})},itemRoot,controller.signal);
    if(expandedFolder!==request)return;
    const children=result.Entries||[];
    if(!children.length){setExplorerCopy(status,'文件夹为空');return}
    panel.replaceChildren();
    for(const child of children){
      const action=button('',async()=>{
        if(loading||mutating||expandedFolder!==request)return;
        if(child.Dir){navigate(child.Path,{targetRoot:itemRoot});return}
        if(!await navigate(item.Path,{targetRoot:itemRoot}))return;
        const current=rows.find(row=>sameBrowserPath(row.Path,child.Path));
        if(current)activateResource(current,itemRoot);else say('该文件已移动或当前不可见',true);
      });
      action.title=child.Name;explorerCopyAttribute(action,'aria-label',child.Dir?'进入 {name}':'打开 {name}',{name:child.Name});
      const label=document.createElement('span');appendDisplayName(label,child);action.append(explorerIcon(explorerIconKind(child)),label);panel.append(action);
    }
    if(result.Total<=children.length)panel.prepend(explorerMessage('{count} 项',{count:result.Total}));
    if(result.Total>children.length)panel.append(explorerAction('打开文件夹查看全部 {count} 项',()=>navigate(item.Path,{targetRoot:itemRoot}),null,{count:result.Total}));
  }catch(error){if(expandedFolder===request){setExplorerCopy(status,error.message);panel.append(explorerAction('重试',()=>{closeInlineFolder();toggle.focus();toggleInlineFolder(card,item,itemRoot,toggle)}))}}
}
// Listing tokens change even for unchanged files. Reuse the same identity
// as the thumbnail cache and include the share to scope relative paths.
function photoKey(item,itemRoot){
  return JSON.stringify([itemRoot,item.Path,item.Size,item.Modified]);
}
function setPhotoAspect(card,width,height){
  if(!(width>0&&height>0)||card.photoAspect)return;
  // Bound pathological headers without squeezing ordinary portraits or panoramas.
  const ratio=Math.max(.05,Math.min(20,width/height));
  card.photoAspect=ratio;card.style.setProperty('--photo-aspect',ratio);
  photoWall?.measured?.(card,ratio);
  const key=photoKey(card.explorerEntry,card.photoMedia.itemRoot);
  photoAspects.delete(key);photoAspects.set(key,ratio);
  if(photoAspects.size>4096)photoAspects.delete(photoAspects.keys().next().value);
}
function stopPhotoReads(){
  photoSizeRead?.controller.abort();photoSizeRead=null;
  if(photoViewportFrame)cancelAnimationFrame(photoViewportFrame);
  photoViewportFrame=0;
  if(!photoWall)return;
  stopPhotoThumbnails();
  for(const card of photoWall.tiles)card.classList.remove('photo-pending');
  photoWall=null;
}
// Masonry positions belong to the listing, not the DOM. Each column is
// ordered by both item index and vertical position. An image header only
// invalidates the suffix starting at that image, even after scrolling away.
function createPhotoWindow(entries){
  entries.classList.add('photo-window');
  const aspects=new WeakMap(),heads=new Map();
  const wall={photos:true,tiles:[],aspects,direction:1,scroll:window.scrollY,
    layout,paint,measured,marquee,adjacent,ensure,refresh,regroup:refresh,
    schedule:queuePhotoLayout,finishGrid(){},dispose(){heads.clear()}};
  let indexed,groups,columns,positions,heights,lanes,metrics,dirty,cardHeight,headingHeight;

  function refresh(){
    photoWall=wall;
    if(indexed!==rows){
      indexed=rows;
      positions=new Float64Array(rows.length);
      heights=new Float64Array(rows.length);
      lanes=new Uint16Array(rows.length);
      // Reopening an album should use known dimensions before the first
      // paint, including the prefix above a restored scroll position.
      if(photoAspects.size&&showThumbnails)for(const item of rows){
        if(aspects.has(item)||item.Dir||item.Kind!=='image'&&item.Kind!=='video')continue;
        const ratio=photoAspects.get(photoKey(item,root));
        if(ratio)aspects.set(item,ratio);
      }
    }
    groups=shouldGroupEntries()?listingGroups(rows):[];
    metrics=null;
    layoutExplorerPhotos();
  }
  function measured(card,ratio){
    const item=card.explorerEntry;
    if(aspects.get(item)===ratio)return;
    aspects.set(item,ratio);
    if(rows[card.listingIndex]===item)dirty=Math.min(dirty,card.listingIndex);
  }
  function first(array,skip){
    let low=0,high=array.length;
    while(low<high){
      const mid=(low+high)>>>1;
      if(skip(array[mid]))low=mid+1;else high=mid;
    }
    return low;
  }
  // Folder and document tiles have one caption and one metadata row.
  // Measure a single inert sample at the current font, zoom and column width.
  function measure(zoom){
    const sample=createExplorerCard(),heading=explorerGroupHeading('A');
    const title=document.createElement('span'),meta=document.createElement('span');
    title.className='entry-title';meta.className='entry-meta';
    title.textContent=meta.textContent='A';
    sample.open.append(title,meta);sample.card.dataset.kind='folder';
    entries.append(sample.card,heading);
    cardHeight=sample.card.getBoundingClientRect().height/zoom;
    headingHeight=heading.getBoundingClientRect().height/zoom;
    sample.card.remove();heading.remove();
  }
  function layout(next,keepPosition){
    const {columnWidth,count,wallLeft,gap}=next,zoom=explorerZoom();
    const style=getComputedStyle(entries);
    const key=[columnWidth,count,wallLeft,gap,zoom,style.font,style.getPropertyValue('--user-font-scale')].join('/');
    if(metrics?.key!==key){
      measure(zoom);columns=Array.from({length:count},()=>[]);dirty=0;
      metrics={...next,key};wall.columnWidth=columnWidth;
    }
    if(dirty>=rows.length)return;
    const origin=entries.getBoundingClientRect().top;
    const hold=keepPosition&&window.scrollY>0&&!scrollRestorePending;
    const atEnd=hold&&document.documentElement.scrollHeight-innerHeight-window.scrollY<=1;
    const focused=document.activeElement?.closest('.entry');
    const anchor=hold&&(focused&&rows[focused.listingIndex]===focused.explorerEntry&&
      origin+focused.photoTop*zoom<innerHeight&&origin+(focused.photoTop+focused.photoHeight)*zoom>0?
      focused:selectionCards.find(({card})=>{
      const y=origin+card.photoTop*zoom;
      return y>=0&&y<innerHeight&&rows[card.listingIndex]===card.explorerEntry;
    })?.card);
    const oldTop=anchor?.photoTop;
    let group=first(groups,g=>g.start<dirty);
    const floor=group?groups[group-1].top+headingHeight+gap:0;
    const ends=columns.map(col=>{
      col.length=first(col,i=>i<dirty);
      const last=col.at(-1);
      return last===undefined?floor:Math.max(floor,positions[last]+heights[last]+gap);
    });
    for(let i=dirty;i<rows.length;i++){
      if(groups[group]?.start===i){
        const y=groups[group++].top=Math.max(...ends);
        ends.fill(y+headingHeight+gap);
      }
      const item=rows[i];
      let lane=0;
      for(let j=1;j<count;j++)if(ends[j]<ends[lane])lane=j;
      const media=!item.Dir&&(item.Kind==='image'||item.Kind==='video');
      const ratio=aspects.get(item)||(item.Kind==='video'?16/9:4/3);
      positions[i]=ends[lane];lanes[i]=lane;
      heights[i]=media?columnWidth/ratio:cardHeight;
      ends[lane]+=heights[i]+gap;columns[lane].push(i);
    }
    dirty=rows.length;
    entries.style.setProperty('--photo-wall-height',Math.max(0,Math.max(...ends)-gap)+'px');
    if(atEnd)window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'});
    else if(anchor&&positions[anchor.listingIndex]!==oldTop)
      window.scrollBy({top:(positions[anchor.listingIndex]-oldTop)*zoom,behavior:'instant'});
  }
  function left(lane){return metrics.wallLeft+lane*(metrics.columnWidth+metrics.gap)}
  function range(top,bottom,visit,x0=-Infinity,x1=Infinity){
    for(let lane=0;lane<columns.length;lane++){
      const x=left(lane);
      if(x>=x1||x+metrics.columnWidth<=x0)continue;
      const col=columns[lane];
      for(let n=first(col,i=>positions[i]+heights[i]<=top);n<col.length&&positions[col[n]]<bottom;n++)
        visit(col[n]);
    }
  }
  function marquee(rect,leftEdge){
    const box=entries.getBoundingClientRect(),zoom=explorerZoom(),x=box.left-leftEdge,y=box.top-rect.top;
    return (x0,y0,x1,y1,hit)=>{
      const matches=[];
      range((y0-y)/zoom,(y1-y)/zoom,i=>matches.push(i),(x0-x)/zoom,(x1-x)/zoom);
      for(const i of matches.sort((a,b)=>a-b))hit(rows[i].Path);
    };
  }
  function adjacent(index,key){
    const vertical=key==='ArrowUp'||key==='ArrowDown',sign=key==='ArrowDown'||key==='ArrowRight'?1:-1;
    const y=positions[index],h=heights[index],center=y+h/2;
    let nearest=index,score=Infinity;
    // Centers too are monotone in each column. Check both sides of the
    // target center; a tall tile can overlap a short tile in the next lane.
    for(let lane=0;lane<columns.length;lane++){
      const dx=(lane-lanes[index])*(metrics.columnWidth+metrics.gap);
      if(!vertical&&dx*sign<=0)continue;
      const col=columns[lane],n=first(col,i=>positions[i]+heights[i]/2<center);
      for(let j=Math.max(0,n-1);j<=Math.min(n+1,col.length-1);j++){
        const i=col[j],dy=positions[i]+heights[i]/2-center;
        if(vertical&&dy*sign<=2)continue;
        const cost=vertical?Math.abs(dy)+Math.abs(dx)*3:Math.abs(dx)+
          Math.max(0,y-positions[i]-heights[i],positions[i]-y-h)*3+Math.abs(dy)*.25;
        if(cost<score||cost===score&&i<nearest){nearest=i;score=cost}
      }
    }
    return nearest;
  }
  function paint(start,end,reveal){
    const wanted=new Set();
    range(start,end,i=>wanted.add(i));
    if(reveal>=0)wanted.add(reveal);
    for(const pin of [document.activeElement?.closest('.entry'),inlineRename?.card,explorerResourceDrag?.sourceCard,
        explorerTouchPress?.handle?.closest('.entry'),listingDirectorySizeJob&&!listingDirectorySizeJob.auto&&listingDirectorySizeJob.row.card]){
      if(!pin||!entries.contains(pin))continue;
      const index=rows[pin.listingIndex]===pin.explorerEntry?pin.listingIndex:rows.indexOf(pin.explorerEntry);
      if(index>=0)wanted.add(index);
    }
    const labels=new Map();
    for(let i=first(groups,g=>g.top+headingHeight<=start);i<groups.length&&groups[i].top<end;i++){
      const g=groups[i];labels.set(g.start,g);
    }
    for(const [index,node] of heads)if(labels.get(index)?.label!==node.groupLabel){
      node.remove();heads.delete(index);
    }
    const indices=[...wanted].sort((a,b)=>a-b),keep=new Set(indices.map(i=>rows[i]));
    const mounted=new Map();
    for(const c of selectionCards){
      if(keep.has(c.card.explorerEntry))mounted.set(c.card.explorerEntry,c);
      else releaseExplorerCard(c);
    }
    selectionCards.length=0;
    const missing=indices.filter(i=>!mounted.has(rows[i]));
    if(missing.length)appendExplorerCards(document.createDocumentFragment(),missing.map(i=>rows[i]));
    for(const c of selectionCards){
      const card=c.card,item=card.explorerEntry;
      mounted.set(item,c);
      if(card.photoMedia&&item.Kind==='image'&&!card.photoAspect&&item.Version)card.classList.add('photo-pending');
    }
    const added=selectionCards.slice();
    selectionCards.length=0;wall.tiles.length=0;
    let cursor=entries.firstElementChild;
    function place(node,x,y){
      if(node.photoLeft!==x){node.photoLeft=x;node.style.setProperty('--photo-left',x+'px')}
      if(node.photoTop!==y){node.photoTop=y;node.style.setProperty('--photo-top',y+'px')}
      if(node!==cursor)entries.insertBefore(node,cursor);
      cursor=node.nextElementSibling;
    }
    const headings=labels.values();
    let group=headings.next().value;
    function placeHeadings(before){
      while(group&&group.start<=before){
        let node=heads.get(group.start);
        if(!node){
          node=explorerGroupHeading(group.label);node.groupLabel=group.label;
          heads.set(group.start,node);
        }
        place(node,metrics.wallLeft,group.top);
        group=headings.next().value;
      }
    }
    for(const i of indices){
      placeHeadings(i);
      const c=mounted.get(rows[i]),card=c.card;
      card.listingIndex=i;card.photoHeight=heights[i];selectionCards.push(c);
      if(card.photoMedia){
        wall.tiles.push(card);
        if(card.photoAspect&&Math.abs(heights[i]-metrics.columnWidth/card.photoAspect)>.01)dirty=Math.min(dirty,i);
      }
      place(card,left(lanes[i]),positions[i]);
    }
    placeHeadings(Infinity);
    if(added.length){
      syncCardSelection(added,selectionMode||optionOn('checks'),loading||mutating,true,true);
      syncCutMarks(resourceClipboard);
    }
    if(dirty<rows.length)queuePhotoLayout();
  }
  function ensure(index){
    if(!metrics)return;
    if(!selectionCards.some(c=>c.card.listingIndex===index))refreshPhotoViewport(index);
    return selectionCards.find(c=>c.card.listingIndex===index);
  }
  return wall;
}
function preparePhotoWall(entries){
  const nodes=[...entries.querySelectorAll('.entry,.photo-date-heading')],tiles=nodes.filter(node=>node.photoMedia);
  photoWall={nodes,tiles,direction:1,scroll:window.scrollY};
  for(const card of tiles){
    // Leave the grid thumbnail in place until a sharper tile is ready.
    if(card.ordinarySize){
      const img=card.photoImage;
      img.onload=img.onerror=null;
      if(img.naturalWidth){
        card.photoLoadedSize=card.ordinarySize;
        card.photoLoadedKey=photoKey(card.explorerEntry,card.photoMedia.itemRoot)+'/'+card.ordinarySize;
      }
      card.ordinarySize=0;
    }
    if(card.explorerEntry.Kind==='image'&&!card.photoChecked&&!card.photoAspect&&card.explorerEntry.Version)
      card.classList.add('photo-pending');
  }
}
function refreshPhotoViewport(reveal=-1){
  const wall=photoWall;
  if(!wall?.columnWidth||view!=='photos')return;
  const zoom=explorerZoom(),origin=$('entries').getBoundingClientRect().top;
  const top=Math.max(0,document.querySelector('.sticky-navigation').getBoundingClientRect().bottom);
  const bottom=Math.min(innerHeight,document.querySelector('.explorer-footer').getBoundingClientRect().top||innerHeight);
  const start=(top-origin)/zoom,end=(bottom-origin)/zoom,span=Math.max(end-start,wall.columnWidth);
  if(wall.scroll!==window.scrollY)wall.direction=Math.sign(window.scrollY-wall.scroll);
  wall.scroll=window.scrollY;
  wall.paint?.(start-span*(wall.direction>0 ? .4 : .85),end+span*(wall.direction>0 ? .85 : .4),reveal);
  const visible=[],ahead=[],behind=[];
  // Positions were computed by the masonry layout. Scrolling should never have
  // to measure a DOM rectangle for each photo, even with pagination disabled.
  for(const card of wall.tiles){
    const y=card.photoTop,tail=y+card.photoHeight;
    if(y<end&&tail>start){visible.push(card);continue}
    const forward=(y>=end)===(wall.direction>0);
    if((y>=end?y-end:start-tail)<span*(forward ? .85 : .4))(forward?ahead:behind).push(card);
  }
  if(wall.direction<0)ahead.reverse();else behind.reverse();
  const ordered=visible.concat(ahead,behind),live=new Set(ordered);
  if(photoSizeRead&&!photoSizeRead.batch.some(card=>live.has(card))){
    photoSizeRead.controller.abort();photoSizeRead=null;
  }
  if(!photoSizeRead){
    // A header above the viewport can change every following column. Resolve
    // that short prefix first, independently of the thumbnail decode priority.
    const batch=ordered.filter(card=>card.classList.contains('photo-pending'))
      .sort((a,b)=>a.photoTop-b.photoTop).slice(0,64);
    if(batch.length)readPhotoSizes(batch);
  }
  syncPhotoThumbnails(ordered,visible.length,wall.columnWidth,zoom);
}
window.addEventListener('scroll',()=>{
  if(!photoWall||photoViewportFrame)return;
  photoViewportFrame=requestAnimationFrame(()=>{photoViewportFrame=0;refreshPhotoViewport()});
},{passive:true});
async function readPhotoSizes(batch){
  const controller=new AbortController(),ticket={controller,batch};photoSizeRead=ticket;
  const timer=setTimeout(()=>controller.abort(),1500);
  const Items=batch.map(({explorerEntry:{Path,Version}})=>({Path,Version}));
  let sizes;
  try{sizes=await api('photo-sizes',{Items},root,controller.signal)}
  catch{/* Missing headers and offline shares fall back to the thumbnail. */}
  finally{clearTimeout(timer)}
  if(photoSizeRead!==ticket)return;
  photoSizeRead=null;
  for(const [index,card] of batch.entries()){
    if(!card.isConnected)continue;
    const size=sizes?.[index];
    setPhotoAspect(card,size?.Width,size?.Height);
    card.photoChecked=true;card.classList.remove('photo-pending');
  }
  layoutExplorerPhotos(true);
}
function queuePhotoLayout(){
  if(view!=='photos'||photoLayoutFrame)return;
  photoLayoutFrame=requestAnimationFrame(()=>{photoLayoutFrame=0;layoutExplorerPhotos(true)});
}
function layoutExplorerPhotos(keepPosition=false,checkWidth=true){
  if(view!=='photos'||!photoWall)return;
  const entries=$('entries'),width=entries.clientWidth,{nodes}=photoWall;
  photoLayoutWidth=width;if(!width||!rows.length){entries.style.removeProperty('--photo-wall-height');return}
  const mobile=getComputedStyle(entries).getPropertyValue('--mobile-photo-wall').trim()==='1';
  const gap=mobile?Math.min(photoGap,12):photoGap;
  const target=mobile?Math.max(96,tileSize*.72):tileSize;
  // On phones the slider sets a preferred size. Share the remaining width
  // between columns so the two outside gutters stay constant at any zoom.
  const columns=(width+gap)/(target+gap);
  const count=Math.max(1,mobile?Math.round(columns):Math.floor(columns));
  const wallWidth=mobile?width:Math.min(width,count*target+(count-1)*gap);
  const columnWidth=(wallWidth-(count-1)*gap)/count,wallLeft=(width-wallWidth)/2;
  entries.style.setProperty('--photo-column-width',columnWidth+'px');entries.style.setProperty('--photo-wall-width',wallWidth+'px');
  if(photoWall.photos){
    photoWall.layout({columnWidth,count,wallLeft,gap},keepPosition);
    if(checkWidth&&entries.clientWidth!==width)return layoutExplorerPhotos(keepPosition,false);
    refreshPhotoViewport();return;
  }
  // Keep the first visible card in place when headers arrive above the viewport.
  const zoom=explorerZoom(),origin=entries.getBoundingClientRect().top;
  const focused=document.activeElement.closest('.entry');
  const inView=node=>origin+node.photoTop*zoom<innerHeight&&origin+(node.photoTop+node.photoHeight)*zoom>0;
  const anchor=keepPosition&&window.scrollY>0&&!scrollRestorePending&&(focused?.photoMedia&&inView(focused)?focused:nodes.find(node=>{
    const y=origin+node.photoTop*zoom;
    return y>=0&&y<innerHeight;
  }));
  const oldTop=anchor?.photoTop;
  // Read heights before writing any positions. Absolute thumbnails cannot
  // change the height of a media card once its source ratio is known.
  // Offsets are in layout pixels. Client rectangles already include CSS zoom.
  const ends=Array(count).fill(0);
  photoWall.columnWidth=columnWidth;
  const heights=nodes.map(node=>node.photoMedia
    ?columnWidth/(node.photoAspect||(node.explorerEntry.Kind==='video'?16/9:4/3))
    :node.getBoundingClientRect().height/zoom);
  nodes.forEach((node,index)=>{
    node.photoHeight=heights[index];
    const heading=node.classList.contains('photo-date-heading');
    const column=heading?0:ends.indexOf(Math.min(...ends)),y=heading?Math.max(...ends):ends[column];
    const x=wallLeft+column*(columnWidth+gap);
    if(node.photoLeft!==x){node.photoLeft=x;node.style.setProperty('--photo-left',x+'px')}
    if(node.photoTop!==y){node.photoTop=y;node.style.setProperty('--photo-top',y+'px')}
    if(heading)ends.fill(y+heights[index]+gap);else ends[column]=y+heights[index]+gap;
  });
  entries.style.setProperty('--photo-wall-height',Math.max(0,Math.max(...ends)-gap)+'px');
  if(anchor&&anchor.photoTop!==oldTop)window.scrollBy({top:(anchor.photoTop-oldTop)*zoom,behavior:'instant'});
  // Showing or removing the window scrollbar can change the available width.
  // Recenter once before the first paint instead of waiting for ResizeObserver.
  if(checkWidth&&entries.clientWidth!==width)return layoutExplorerPhotos(keepPosition,false);
  refreshPhotoViewport();
}
if(window.ResizeObserver)new ResizeObserver(()=>{if($('entries').clientWidth!==photoLayoutWidth)queuePhotoLayout()}).observe($('entries'));
window.addEventListener('resize',queuePhotoLayout,{passive:true});
document.fonts?.ready?.then(queuePhotoLayout);
function cancelDetailRead(){
  clearTimeout(detailsDelay);
  detailsRead?.abort();detailsRead=null;
  $('detailsFields').removeAttribute('aria-busy');
}
function directoryCountText(count){
  return explorerText('{total} 项 · {files} 个文件 · {dirs} 个文件夹',{total:count.Files+count.Directories,files:count.Files,dirs:count.Directories});
}
// The listing's size scan already walks the subtree. Keep that count distinct
// from the visible direct entries, and never turn an incomplete scan into zero.
function setFolderFileTotal(node,stat){
  if(stat?.Files==null){setExplorerCopy(node,'未统计');return}
  setExplorerCopy(node,stat.Complete&&!stat.Skipped?'{count} 个文件':'至少 {count} 个文件',
    {count:locale=>Number(stat.Files).toLocaleString(locale)});
}
function updateDetailsFileTotal(row){
  if(!row||detailsItem!==row.item)return;
  const total=$('detailsFileTotal');if(!total)return;
  const stat=row.result||row.item.FolderSize,busy=listingDirectorySizeJob?.row===row;
  const value=document.createElement('span');
  if(stat?.Files==null&&(busy||row.automatic&&Number.isFinite(row.due)))setExplorerCopy(value,'计算中…');
  else setFolderFileTotal(value,stat);
  total.replaceChildren(value);
  if(row.button&&(!stat?.Complete||stat.Skipped||busy)){
    const action=busy?'停止':stat||row.due===Infinity?'重试':'计算';
    total.append(explorerAction(action,()=>calculateListingDirectorySize(row),'details-calculate'));
  }
}
function renderDetailsContents(item,count){
  const panel=$('detailsContents');panel.replaceChildren();panel.hidden=!count?.Preview?.length;
  if(panel.hidden)return;
  const itemRoot=detailsRoot;
  panel.append(explorerMessage('目录内容'));
  for(const child of count.Preview){
    const action=button('',()=>{
      if(item!==detailsItem||loading||mutating)return;
      const target=join(item.Path,child.Name);
      navigate(item.Path,{targetRoot:itemRoot,revealName:child.Name,selectionSnapshot:{[directorySelectionMemory]:{paths:[target],anchor:target,focused:target}}});
    });
    const label=document.createElement('span');label.textContent=child.Name;action.title=child.Name;
    const icon=explorerIcon(explorerIconKind(child));
    action.append(icon,label);panel.append(action);
    if(showThumbnails&&!child.Dir&&child.Kind==='image'&&(!item.Network||optionOn('network'))){
      const thumb=new Image();thumb.alt='';thumb.decoding='async';thumb.loading='lazy';thumb.fetchPriority='low';
      thumb.onerror=()=>thumb.replaceWith(icon);icon.replaceWith(thumb);
      thumb.src=endpoint('thumb',{path:join(item.Path,child.Name)},itemRoot);
    }
  }
  const total=count.Files+count.Directories;
  if(total>count.Preview.length)panel.append(explorerAction('打开文件夹查看全部 {count} 项',()=>$('detailsOpen').click(),null,{count:total}));
}
function scheduleDetailRead(){
  cancelDetailRead();
  const item=detailsItem,itemRoot=detailsRoot;
  if(!item?.Version||detailsMetadata||!$('detailsInfo').open||item.Kind==='drive'||item.Kind==='network-share'||item.Locked||
     (item.Network&&!optionOn('network')))return;
  // Arrow-key navigation should not start a media probe for each crossed row.
  const current=()=>detailsPaneOpen&&item===detailsItem&&root===itemRoot&&selection.has(item.Path)&&!viewingRecycleBin();
  detailsDelay=setTimeout(async()=>{
    if(!current())return;
    const controller=new AbortController();detailsRead=controller;
    $('detailsFields').setAttribute('aria-busy','true');
    try{
      const data=await api('properties',{Path:item.Path,Version:item.Version,...(item.Dir&&{IncludeContents:true,HideHidden:!showHidden})},itemRoot,controller.signal);
      if(detailsRead!==controller||!current())return;
      detailsMetadata=data;
      renderDetailsContents(item,data.Count);
      updateExplorerDetailFields(item);
    }catch{
      // A locked, changed or unreadable resource can still show its listing data.
    }finally{
      if(detailsRead===controller){detailsRead=null;$('detailsFields').removeAttribute('aria-busy')}
    }
  },120);
}
function updateDetailsPane(){
  const pane=$('detailsPane'),toggle=$('detailsToggle');
  $('detailsFrame').hidden=!detailsPaneOpen;
  pane.hidden=!detailsPaneOpen;toggle.setAttribute('aria-expanded',String(detailsPaneOpen));
  const paneLabel=detailsPaneOpen?'关闭预览与详情':'打开预览与详情';explorerCopyAttribute(toggle,'title',paneLabel);explorerCopyAttribute(toggle,'aria-label',paneLabel);
  const item=detailsPaneOpen&&selection.size===1?selected()[0]:null;
  $('detailsPreview').disabled=$('detailsOpen').disabled=$('detailsProperties').disabled=loading||mutating;
  const batch=detailsPaneOpen&&selection.size>1&&selected().every(canEditFileAttributes);
  $('detailsActions').hidden=!item&&!batch;
  $('detailsOpen').hidden=$('detailsCopy').hidden=$('detailsPreview').hidden=$('detailsInfo').hidden=!item;
  if(item&&item===detailsItem&&root===detailsRoot)return;
  cancelDetailRead();
  detailsItem=item;detailsRoot=root;detailsMetadata=null;
  renderDetailsContents(item,null);
  updateExplorerDetailFields(item);
  const preview=$('detailsPreview');
  shortcutIcons.release(preview.firstElementChild);
  shortcutIcons.release($('detailsSymbol').firstElementChild);
  preview.querySelector('img')?.removeAttribute('src');
  preview.replaceChildren();$('detailsSymbol').replaceChildren();
  // Writing scrollTop forces layout of the entire listing, even for a hidden pane.
  if(detailsPaneOpen)pane.scrollTop=0;
  setExplorerCopy($('detailsName'),item?'{name}':selection.size>1?'已选 {count} 项':'选择文件或文件夹查看详情',{name:item?.Name,count:selection.size});
  if(!item){
    if(detailsPaneOpen)$('detailsSymbol').append(controlIcon(selection.size>1?'copy':'detailsView'));
    return;
  }
  explorerHint($('detailsCopy'),local?'复制完整路径':'复制共享内路径');
  const icon=explorerIcon(explorerIconKind(item));preview.append(icon);
  $('detailsSymbol').append(icon.cloneNode(true));
  if(item.Kind==='shortcut'||localInternetShortcut(item)){
    shortcutIcons.watch(icon,item);
    shortcutIcons.watch($('detailsSymbol').firstElementChild,item);
  }
  if(showThumbnails&&(!item.Network||optionOn('network'))&&['image','video'].includes(item.Kind)){
    const img=document.createElement('img');img.alt='';img.decoding='async';
    img.onerror=()=>{if(img.parentNode===preview)img.replaceWith(icon)};
    img.src=endpoint('thumb',{path:item.Path},detailsRoot);preview.replaceChildren(img);
  }
  scheduleDetailRead();
}
function updateExplorerDetailFields(item){
  const fields=$('detailsFields');fields.replaceChildren();
  if(!item)return;
  const add=(label,icon,value,values)=>{
    if(!value)return;
    const row=document.createElement('div'),term=document.createElement('dt'),text=document.createElement('span'),description=document.createElement('dd');
    setExplorerCopy(text,label);term.append(controlIcon(icon),text);
    if(values)setExplorerCopy(description,value,values);else description.textContent=value;
    row.append(term,description);fields.append(row);return description;
  };
  const data={...item.SortMetadata,...detailsMetadata};
  if(item.Tags?.length&&window.explorerSearch?.enabled()){
    const links=add('标签','tag',item.Tags.join(', '));
    window.explorerSearch.tagLinks(links,item.Tags);
  }
  if(item.Dir&&data.Count)add('项目数','folder','{label}',{label:()=>directoryCountText(data.Count)});
  const sizeRow=directorySizeRows.get(item);
  if(item.Dir&&sizeRow){
    const total=add('文件总数（含子目录）','file','—');
    total.id='detailsFileTotal';updateDetailsFileTotal(sizeRow);
  }
  const extension=explorerExtension(item).slice(1).toUpperCase();
  add('类型','file',extension&&item.Kind!=='shortcut'?'{extension} 文件':explorerTypeLabel(item),{extension});
  if(!item.Dir)add('大小','drive',bytes(item.Size));
  else if(item.Disk){
    add('总容量','drive',bytes(item.Disk.Total));
    add('可用空间','drive',bytes(item.Disk.Free));
  }else{
    const stat=sizeRow?.result||item.FolderSize;
    if(stat?.Size!=null)add('大小','drive',stat.Complete&&!stat.Skipped?'{size}':'至少 {size}',{size:bytes(stat.Size)});
  }
  if(data.Width>0&&data.Height>0)add('分辨率','dimensions','{width} × {height} 像素',{width:data.Width,height:data.Height});
  if(data.Duration>0)add('时长','history',mediaTime(data.Duration));
  add('创建时间','calendar',formatExplorerDate(data.Created));
  add('修改时间','calendar',formatExplorerDate(item.Modified||data.Modified));
  // Paths shown or copied in a share always come from the scoped listing.
  add('位置','folder',item.Path||'/');
  add('图片编码','image',data.ImageFormat?.toUpperCase());
  add('视频编码','video',data.VideoCodec);
  add('音频编码','audio',data.AudioCodec);
  add('封装格式','archive',data.Container);
  add('访问时间','history',formatExplorerDate(data.Accessed));
  const flags=[data.ReadOnly&&'只读',data.Hidden&&'隐藏'].filter(Boolean);
  if(flags.length)add('属性','info','{label}',{label:()=>flags.map(flag=>explorerText(flag)).join(' · ')});
}
// Save proportions, not the temporarily constrained size of a narrow window.
// Each handle changes only its own preference, including in split panes.
const detailsSizing=(()=>{
  const frame=$('detailsFrame'),content=frame.parentElement,preview=$('detailsPreview');
  const outer=$('detailsResize'),inner=$('previewResize');
  const values={detailsWidth:0,detailsHeight:0,previewHeight:0};
  const properties={detailsWidth:'--details-width',detailsHeight:'--details-stack-height',previewHeight:'--details-preview-height'};
  let cancelDrag;
  function apply(key,value){
    const property=properties[key];
    if(!value)content.style.removeProperty(property);
    else if(key==='detailsWidth')content.style.setProperty(property,value/100+'%');
    else content.style.setProperty(property,'clamp(96px,calc('+value/100+'dvh / var(--explorer-zoom,1)),calc('+(key==='detailsHeight'?55:70)+'dvh / var(--explorer-zoom,1)))');
  }
  function commit(key,value){
    apply(key,value);
    if(values[key]===value)return;
    values[key]=value;cacheExplorerView();savePreferences({[key]:value});
  }
  function measure(handle){
    const zoom=explorerZoom(),image=handle===inner;
    const width=!image&&getComputedStyle(frame).getPropertyValue('--details-stacked').trim()==='0';
    const box=(image?preview:frame).getBoundingClientRect();
    const room=(width?content.getBoundingClientRect().width:innerHeight)/zoom;
    const max=width?Math.min(960,Math.max(room*.4,room-334)):room*(image ? .7 : .55);
    const min=Math.min(max,width?Math.min(220,room*.4):96);
    const size=(width?box.width:box.height)/zoom;
    return {key:width?'detailsWidth':image?'previewHeight':'detailsHeight',width,zoom,min,max,size,
      share:delta=>Math.round(Math.max(min,Math.min(max,size+delta))*10000/room)};
  }
  function sync(){
    if(frame.hidden)return;
    for(const handle of [outer,inner]){
      if(!handle.getClientRects().length)continue;
      const {width,min,max,size}=measure(handle);
      handle.setAttribute('aria-orientation',width?'vertical':'horizontal');
      handle.setAttribute('aria-valuemin',Math.round(Math.min(min,size)));
      handle.setAttribute('aria-valuemax',Math.round(Math.max(max,size)));
      handle.setAttribute('aria-valuenow',Math.round(size));
    }
  }
  if(window.ResizeObserver){
    const observer=new ResizeObserver(sync);
    for(const node of [content,frame,preview])observer.observe(node);
  }
  for(const handle of [outer,inner]){
    handle.ondblclick=event=>{
      event.preventDefault();event.stopPropagation();commit(measure(handle).key,0);
    };
    handle.onkeydown=event=>{
      if(cancelDrag||event.ctrlKey||event.altKey||event.metaKey)return;
      const {key,width,share}=measure(handle);
      const delta=(width?{ArrowLeft:1,ArrowRight:-1}:{ArrowUp:-1,ArrowDown:1})[event.key];
      if(!delta&&event.key!=='Home')return;
      event.preventDefault();event.stopPropagation();
      commit(key,delta?share(delta*(event.shiftKey?32:8)):0);
    };
    handle.onpointerdown=event=>{
      if(event.button!==0||!event.isPrimary||cancelDrag)return;
      event.preventDefault();event.stopPropagation();
      handle.focus({preventScroll:true});
      const {key,width,share,zoom}=measure(handle);
      const id=event.pointerId,controller=new AbortController(),options={signal:controller.signal};
      let tick=0,delta=0;
      const move=e=>{
        if(e.pointerId!==id)return;
        delta=(width?event.clientX-e.clientX:e.clientY-event.clientY)/zoom;
        if(!tick)tick=requestAnimationFrame(()=>{tick=0;apply(key,delta?share(delta):values[key])});
      };
      const finish=save=>{
        controller.abort();cancelAnimationFrame(tick);cancelDrag=null;
        handle.classList.remove('resizing');
        if(handle.hasPointerCapture(id))handle.releasePointerCapture(id);
        if(save&&Math.abs(delta)>=1)commit(key,share(delta));else apply(key,values[key]);
      };
      cancelDrag=()=>finish(false);
      handle.setPointerCapture(id);handle.classList.add('resizing');
      handle.addEventListener('pointermove',move,options);
      handle.addEventListener('pointerup',e=>{if(e.pointerId===id){move(e);finish(true)}},options);
      handle.addEventListener('lostpointercapture',cancelDrag,options);
      handle.addEventListener('pointercancel',cancelDrag,options);
      window.addEventListener('blur',cancelDrag,options);
      window.addEventListener('resize',cancelDrag,options);
      window.addEventListener('keydown',e=>{
        if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();cancelDrag()}
      },{...options,capture:true});
    };
  }
  return {values,load(saved){
    for(const key of Object.keys(values)){
      const value=saved[key],limit=key==='detailsWidth'?10000:key==='detailsHeight'?5500:7000;
      values[key]=Number.isInteger(value)&&value>0&&value<=limit?value:0;
      apply(key,values[key]);
    }
  }};
})();
function toggleDetailsPane(){
  detailsPaneOpen=!detailsPaneOpen;updateDetailsPane();cacheExplorerView();savePreferences({detailsPane:detailsPaneOpen});
}
$('detailsToggle').onclick=toggleDetailsPane;
$('detailsInfo').ontoggle=scheduleDetailRead;
for(const [id,icon] of [['detailsOpen','external'],['detailsCopy','copy'],['detailsProperties','info']])$(id).append(controlIcon(icon));
$('detailsClose').onclick=()=>{toggleDetailsPane();$('detailsToggle').focus()};
$('detailsPreview').onclick=$('detailsOpen').onclick=()=>activateResource(detailsItem,detailsRoot);
$('detailsCopy').onclick=()=>{if(detailsItem&&root===detailsRoot)copyResourcePath(detailsItem.Path)};
$('detailsProperties').onclick=()=>{if(!loading&&!mutating)showSelectionProperties(selected())};
function saveExplorerSize(){clearTimeout(sizeSaveTimer);sizeSaveTimer=0;persistExplorerLayout()}
$('tileSize').oninput=()=>{tileSize=Number($('tileSize').value);applyExplorerSizing()};
$('tileSize').onchange=saveExplorerSize;
$('tileGap').oninput=()=>{
  const value=Number($('tileGap').value);
  if(view==='photos')photoGap=value;else tileGap=value;
  applyExplorerSizing();
};
$('tileGap').onchange=()=>persistExplorerLayout();
$('entries').parentElement.addEventListener('wheel',event=>{
  if(!event.ctrlKey||event.altKey||!event.deltaY||explorerBlockingDialog())return;
  event.preventDefault();
  if(loading)return;
  const now=performance.now();
  if(now-lastSizeWheel>180||Math.sign(wheelDelta)!==Math.sign(event.deltaY))wheelDelta=0;
  lastSizeWheel=now;wheelDelta+=event.deltaY;
  if(event.deltaMode===0&&Math.abs(wheelDelta)<32)return;
  const size=Math.max(140,Math.min(420,tileSize-Math.sign(wheelDelta)*20));wheelDelta=0;
  if(size===tileSize)return;
  const anchor=event.target.closest('.entry'),box=anchor?.getBoundingClientRect(),y=event.clientY;
  tileSize=size;applyExplorerSizing();clearTimeout(sizeSaveTimer);sizeSaveTimer=setTimeout(saveExplorerSize,200);
  if(sizeAnchorFrame)cancelAnimationFrame(sizeAnchorFrame);
  if(box?.height){
    const fraction=Math.max(0,Math.min(1,(y-box.top)/box.height));
    sizeAnchorFrame=requestAnimationFrame(()=>{
      sizeAnchorFrame=0;
      if(!anchor.isConnected)return;
      const after=anchor.getBoundingClientRect(),delta=after.top+after.height*fraction-y;
      if(Math.abs(delta)>2)window.scrollTo({top:Math.max(0,window.scrollY+delta),behavior:'instant'});
    });
  }
},{passive:false});
window.addEventListener('pagehide',()=>{if(sizeSaveTimer)saveExplorerSize()});
for(const action of document.querySelectorAll('[data-layout]'))action.onclick=()=>{
  if($('layoutOptions').contains(action))$('view').focus();
  const next=listViewForDensity(action.dataset.layout,listDensity);
  if(view===next)return;
  closeInlineFolder();stopVideoHover();view=next;setView();groupExplorerEntries();rememberTab();persistTabs();persistExplorerLayout();
};
for(const action of document.querySelectorAll('[data-list-density]'))action.onclick=()=>{
  if(!isListLayout())return;
  listDensity=action.dataset.listDensity;
  view=listViewForDensity(view,listDensity);
  setView();rememberTab();persistTabs();persistExplorerLayout(listDensity);
};
function saveDisplayOption(change){cacheExplorerView();savePreferences(change)}
$('layoutGroupEntries').onchange=()=>{
  groupEntries=$('layoutGroupEntries').checked;saveDisplayOption({groupEntries});
  if(sortGroup){changeExplorerArrangement('',sortFolders);return}
  groupExplorerEntries();updateExplorerSort();
};
$('layoutInlineFolders').onchange=()=>{inlineFolders=$('layoutInlineFolders').checked;if(!inlineFolders)closeInlineFolder();syncExplorerDisplayOptions();saveDisplayOption({inlineFolders})};
function setExplorerExtensions(event){showExtensions=event.target.checked;syncExplorerDisplayOptions();syncRecycleDisplay();saveDisplayOption({showExtensions})}
$('layoutShowExtensions').onchange=$('browseShowExtensions').onchange=setExplorerExtensions;
function setHiddenItems(value){
  if(loading||mutating){syncExplorerDisplayOptions();return}
  showHidden=value;syncExplorerDisplayOptions();saveDisplayOption({showHidden});
  if(path||root)navigate(path,{remember:false});
}
$('layoutShowHidden').onchange=$('browseShowHidden').onchange=event=>setHiddenItems(event.target.checked);
$('browseShowThumbnails').onchange=event=>{
  showThumbnails=event.target.checked;detailsItem=null;syncExplorerOptions();syncRecycleDisplay();
  if(!loading&&!mutating)render();
  saveDisplayOption({showThumbnails});
};
$('browseDoubleClickUp').onchange=event=>{doubleClickUp=event.target.checked;saveDisplayOption({doubleClickUp})};
$('browseDefaultView').onchange=event=>{
  const next=event.target.value;
  if(!validExplorerLayout(next))return;
  defaultView=next;
  const density=next==='compact'?'compact':next==='list'&&defaultSizing.listDensity==='compact'?'standard':defaultSizing.listDensity;
  defaultSizing.listDensity=density;
  if(!loading&&!mutating&&!rememberedLayout(root,path)){
    closeInlineFolder();stopVideoHover();view=folderDefaultView();listDensity=density;setView();groupExplorerEntries();rememberTab();persistTabs();
  }else if(!savedListDensity(rememberedLayout(root,path))){
    listDensity=density;view=listViewForDensity(view,density);setView();
  }
  saveDisplayOption({view:defaultView,listDensity:density});
};
function separator(){return local?(boot?.Separator||'\\'):'/'}

// Keep the current directory live without turning a change into a navigation.
// The watch is scoped to this exact listing, including the tab and share.
let liveDirectory=null;
// Keep the watch bounded even in a large grid. Send opaque references only
// for automatic sizes; manual, remote and hidden columns stay idle.
function liveFolderVersions(){
  const versions=[];
  for(const meta of visibleDirectorySizes){
    if(meta.isConnected&&meta.sizeRow?.automatic)versions.push(meta.sizeRow.item.Version);
    if(versions.length===48)break;
  }
  return versions;
}
// Keep the last complete total visible. A burst while measuring schedules
// one more pass instead of cancelling the walk and starting from scratch.
function dirtyFolderSize(row){
  if(!row?.automatic)return;
  row.changed=true;
  row.due=Math.min(row.due,Date.now()+100);
  scheduleDirectorySizes(100);
}
function refreshLiveFolderWatch(){
  const state=liveDirectory;
  if(!state?.controller||state.dirty)return;
  clearTimeout(state.folderTimer);
  state.folderTimer=setTimeout(()=>{
    if(liveDirectory===state&&!state.dirty&&state.controller&&state.watched!==liveFolderVersions().join(','))
      scheduleLiveDirectory();
  },200);
}
function pauseLiveDirectory(){
  const state=liveDirectory;
  if(!state)return;
  clearTimeout(state.timer);clearTimeout(state.folderTimer);
  state.controller?.abort();
  state.controller=null;
}
function scheduleLiveDirectory(recheck=false,delay=0){
  const state=liveDirectory;
  if(!state)return;
  pauseLiveDirectory();
  state.dirty||=recheck;
  if(!document.hidden&&!viewingRecycleBin()&&!$('app').hidden)
    state.timer=setTimeout(()=>updateLiveDirectory(state),delay);
}
function trackLiveDirectory(data,search,recursive){
  pauseLiveDirectory();
  liveDirectory=data.WatchStamp&&!window.toolboxDesktopMedia?.standalone?
    {stamp:data.WatchStamp,tab:activeFileTab,folder:path,root,search,recursive,dirty:false}:null;
  scheduleLiveDirectory();
}
function liveDirectoryBlocked(){
  return loading||mutating||inlineRename||explorerResourceDrag||document.body.classList.contains('explorer-marquee-active')||listingDirectorySizeJob&&!listingDirectorySizeJob.auto||
    !$('contextMenu').hidden||explorerBlockingDialog()||document.body.classList.contains('nav-open');
}
function sameListingEntry(item,old){
  return ['Path','Name','Dir','Kind','Size','Modified','Network','ManualSize'].every(key=>item[key]===old[key])&&
    Boolean(item.Version)===Boolean(old.Version)&&JSON.stringify(item.SortMetadata)===JSON.stringify(old.SortMetadata)&&
    (item.Tags===old.Tags||JSON.stringify(item.Tags)===JSON.stringify(old.Tags));
}
function releaseExplorerCard({card,meta,icon}){
  listVideoPreviews.release(card);
  if(icon?.firstElementChild?.shortcutRead)shortcutIcons.release(icon.firstElementChild);
  if(entryHover?.card===card)hideEntryTooltip();
  if(card.ordinarySize&&card.photoImage)card.photoImage.onerror=null;
  if(card.photoMedia)releasePhotoThumbnail(card);
  if(meta&&listingDirectorySizeJob?.row.meta===meta&&(!listingDirectorySizeJob.auto||!selection.has(card.dataset.path)))cancelListingDirectorySize();
  if(meta){directorySizeObserver?.unobserve(meta.sizeRow?.observed||meta);visibleDirectorySizes.delete(meta)}
  if(meta&&meta.sizeRow?.meta===meta){
    const row=meta.sizeRow;
    row.meta=row.card=row.observed=row.button=null;
  }
  columnObserver?.unobserve(card);leaveExplorerColumn(card);
  if(videoHover?.card===card)stopVideoHover();
  releaseListingVideo(card);
  const stack=card.querySelector('.folder-stack');
  if(stack){
    folderPreviewObserver?.unobserve(stack);folderPreviewQueue.delete(stack.previewTask);
    activeFolderPreviews.get(stack.previewTask)?.abort();
  }
  if(expandedFolder&&card.contains(expandedFolder.toggle))closeInlineFolder();
  card.remove();
}
// Watch notifications often mean just one growing archive. Keep the item
// objects captured by event handlers, their visible cells and pending reads.
function reconcileLiveCards(next){
  if(!rows.length||!next.length||listingWindow&&!canWindowListing(next))return false;
  const remaining=new Map(selectionCards.map(c=>[c.path,c]));
  const previous=listingWindow?new Map(rows.map(item=>[item.Path,item])):null;
  if((previous||remaining).size!==rows.length||new Set(next.map(item=>item.Path)).size!==next.length)return false;
  const kept=new Map(),added=[];
  let ordered=next.map(fresh=>{
    const controls=remaining.get(fresh.Path),old=controls?.card.explorerEntry||previous?.get(fresh.Path);
    const changedDirectory=old?.Dir&&fresh.Dir&&fresh.Modified!==old.Modified&&sameListingEntry(fresh,{...old,Modified:fresh.Modified});
    if(changedDirectory){
      old.Modified=fresh.Modified;
      const date=controls?.card.querySelector('.entry-date');
      if(date)date.textContent=formatExplorerDate(old.Modified);
      dirtyFolderSize(directorySizeRows.get(old));
    }
    if(!old||!sameListingEntry(fresh,old)){added.push(fresh);return fresh}
    remaining.delete(fresh.Path);kept.set(fresh.Path,controls);
    old.Version=fresh.Version;
    if(changedDirectory&&controls)refreshExplorerCount(controls.card);
    const row=directorySizeRows.get(old),stat=fresh.FolderSize;
    if(!row&&stat)old.FolderSize=stat;
    // An omitted cache entry is not a zero or a reason to restart a scan.
    // Do not extend the normal refresh deadline on each watch notification.
    if(row?.automatic&&stat&&listingDirectorySizeJob?.row!==row&&!sameDirectorySize(row.result,stat)){
      old.FolderSize=stat;
      showListingDirectorySize(row,stat);
      const delay=stat.RefreshMS??30000;
      row.due=Date.now()+delay;
      scheduleDirectorySizes(delay);
    }
    return old;
  });
  if(measuredSort(sortKey))orderByMeasuredSize(ordered);
  ordered=groupPageEntries(ordered);
  if(ordered.length===rows.length&&ordered.every((item,i)=>item===rows[i]))return true;
  if(listingWindow){rows=ordered;listingWindow.refresh();scheduleDirectorySizes();return true}
  const entries=$('entries');
  for(const stale of remaining.values())releaseExplorerCard(stale);
  rows=ordered;
  if(added.length){
    const start=selectionCards.length;
    appendExplorerCards(entries,added);
    const created=selectionCards.slice(start);
    for(const controls of created)kept.set(controls.path,controls);
  }
  selectionCards.length=0;
  for(const heading of entries.querySelectorAll('.entry-group-heading'))heading.remove();
  let cursor=entries.firstElementChild;
  for(const item of rows){
    const controls=kept.get(item.Path),{card}=controls;
    selectionCards.push(controls);
    if(card!==cursor)entries.insertBefore(card,cursor);
    cursor=card.nextElementSibling;
    if(expandedFolder&&card.contains(expandedFolder.toggle)){
      if(cursor!==expandedFolder.panel)card.after(expandedFolder.panel);
      cursor=expandedFolder.panel.nextElementSibling;
    }
  }
  groupExplorerEntries();scheduleDirectorySizes();
  return true;
}
function applyLiveDirectory(data){
  holdListingReferences(data);
  const next=data.Entries||[];
  if(!rows.length&&!next.length&&total===data.Total&&offset===data.Offset)return;
  const expandedPath=expandedFolder?.toggle.closest(".entry")?.dataset.path;
  const saved=captureDirectorySelection({}),scroll=window.scrollY,left=$('listingScroll').scrollLeft;
  const active=document.activeElement,hadFocus=$('entries').contains(active);
  const previous=rows,preserved=reconcileLiveCards(next);
  if(preserved&&rows===previous&&total===data.Total&&offset===data.Offset)return;
  if(!preserved)rows=next;
  total=data.Total;offset=data.Offset||0;selection.clear();
  const focused=restoreDirectorySelection(saved);
  if(!preserved)render();
  actions();
  if(expandedPath&&!expandedFolder)selectionCards.find(card=>card.path===expandedPath)?.card.querySelector('.entry-folder-expand')?.click();
  syncExplorerPagination();
  if(hadFocus&&focused&&active!==document.activeElement)selectionCards.find(c=>c.path===focused)?.open.focus({preventScroll:true});
  if($('listingScroll').scrollLeft!==left)$('listingScroll').scrollLeft=left;
  if(window.scrollY!==scroll)window.scrollTo({top:scroll,behavior:'instant'});
}
async function updateLiveDirectory(state){
  const current=()=>state===liveDirectory&&state.tab===activeFileTab&&state.folder===path&&state.root===root&&!document.hidden&&!viewingRecycleBin()&&!$('app').hidden;
  if(!current())return;
  if(state.dirty&&(liveDirectoryBlocked()||transferTouchesListing(state))){scheduleLiveDirectory(true,400);return}
  const controller=new AbortController(),{signal}=controller;
  state.controller=controller;
  let delay=0;
  try{
    if(!state.dirty){
      const versions=liveFolderVersions();
      state.watched=versions.join(',');
      const result=await api('directory-watch',{Path:path,Stamp:state.stamp,...(versions.length&&{FolderVersions:versions})},root,signal);
      if(signal.aborted||!current())return;
      if(result.Dirty||result.Changed)scheduleDriveSpace(true);
      if(result.Dirty){
        const affected=new Set(versions.filter((_,i)=>Math.floor(result.Dirty/2**i)%2));
        for(const meta of visibleDirectorySizes){
          if(affected.has(meta.sizeRow?.item.Version))dirtyFolderSize(meta.sizeRow);
        }
      }
      state.dirty=result.Changed||result.Unavailable;
      if(result.Unavailable)delay=12000;
    }else{
      const data=await api('list',{Path:path,...folderTracking(activeTab()),Search:state.search,Recursive:state.recursive,Sort:sortKey,Order:sortOrder,Offset:offset,
        PageSize:pageSize,...(showAll&&{ShowAll:true}),HideHidden:!showHidden,Force:true,ReuseFolderSizes:true,Live:true},root,signal);
      if(signal.aborted||!current())return;
      if(liveDirectoryBlocked()||transferTouchesListing(state))delay=400;
      else if(data.Redirect){
        await followFolderRedirect(data,captureDirectorySelection({}),{from:path,search:state.search,page:offset,scroll:window.scrollY});
        return;
      }
      else{
        if(data.FolderRef&&activeTab())activeTab()[directoryIdentity]=data.FolderRef;
        applyLiveDirectory(data);
        state.stamp=data.WatchStamp;
        state.dirty=false;
      }
    }
  }catch(error){
    if(signal.aborted||error.status===401||error.status===403)return;
    state.dirty=true;delay=8000;
  }
  if(!signal.aborted&&current())scheduleLiveDirectory(false,delay);
}
document.addEventListener('visibilitychange',()=>document.hidden?pauseLiveDirectory():scheduleLiveDirectory(true,180));
window.addEventListener('pagehide',pauseLiveDirectory);
window.addEventListener('pageshow',event=>{if(event.persisted)scheduleLiveDirectory(true,180)});
window.addEventListener('focus',()=>{if(!loading)scheduleLiveDirectory(true,200)});

// Reuse surviving cards only if the fresh, sorted page still starts with
// exactly those entries. Following pages may supply new cards at the end.
function retainAfterDelete(data,deleted){
  if(listingWindow)return reconcileLiveCards(data.Entries||[]);
  const next=data.Entries||[],kept=rows.filter(item=>!deleted.has(item));
  if(!kept.length||data.Offset!==offset||data.Total!==total-deleted.size||kept.length>next.length||
     rows.length!==kept.length+deleted.size||selectionCards.length!==rows.length)return false;
  if(!next.slice(0,kept.length).every((item,i)=>sameListingEntry(item,kept[i])&&
    (!item.FolderSize||sameDirectorySize(item.FolderSize,directorySizeRows.get(kept[i])?.result||kept[i].FolderSize))))return false;
  // Event handlers close over the original row. Update its server reference
  // in place rather than leaving it bound to an expired version.
  kept.forEach((item,i)=>{item.Version=next[i].Version});
  for(let i=selectionCards.length-1;i>=0;i--){
    if(!deleted.has(selectionCards[i].card.explorerEntry))continue;
    releaseExplorerCard(selectionCards[i]);selectionCards.splice(i,1);
  }
  const refill=next.slice(kept.length);
  rows=kept.concat(refill);
  if(refill.length){
    appendExplorerCards($('entries'),refill);
    renderedSelectionMode=renderedSelectionBlocked=undefined;
  }
  groupExplorerEntries();scheduleDirectorySizes();
  return true;
}

// Report the write as soon as it completes. The following directory read can
// be slow, fail, or be superseded, and must not clear the operation result.
function refreshAfterOperation(label,values,options={},bad=false,details=false){
  scheduleDriveSpace();
  say(label,bad,false,values);
  if(details)$('noticeDetails').hidden=false;
  return navigate(path,{remember:false,force:true,reuseFolderSizes:true,...options,operation:()=>explorerText(label,values)});
}
async function navigate(next,{remember=true,searchOverride,page=0,targetRoot=root,mode='',scroll,force=false,reuseFolderSizes=false,selectionSnapshot=null,revealName='',followSelection=false,deleted=null,operation=null,restoreLayout=false,followed='',previousFolder=''}={}){
  if(viewingRecycleBin()){
    if(!remember)return false;
    const existing=fileTabs.find(tab=>!tab.bin&&tab.root===targetRoot&&sameBrowserPath(tab.path,next)&&!tab.search);
    if(existing)await switchFileTab(existing.id);else await openFileTab({root:targetRoot,path:next});
    return !viewingRecycleBin()&&root===targetRoot&&sameBrowserPath(path,next);
  }
  const drive=explorerDriveRoot(next);
  if(!mutating&&drive&&explorerDrives?.some(item=>item.Path===drive&&item.Locked)){
    showLockedDrive(next);return false;
  }
  if(mutating){say('请等待当前文件操作结束',true);return false}
  closeExplorerPathMenu();
  cancelExplorerResourceDrag();
  if(sizeSaveTimer)saveExplorerSize();
  clearTimeout(searchTimer);
  closeInlineFolder();stopVideoHover();closeContextMenu();closeExplorerColumnsMenu();
  if(deleted)cancelListingDirectorySize();
  else{stopListingMedia();stopListingDirectorySize();stopExplorerColumnReads()}
  pauseLiveDirectory();
  const tabID=activeFileTab,id=++requestID,previousLocation={root,path,offset,scroll:scrollRestorePending?.value??Math.max(0,window.scrollY||0),search:$('search').value,recursive:$('searchRecursive').checked,sort:sortKey,order:sortOrder,view};
  captureDirectorySelection(previousLocation);
  previousLocation[directoryIdentity]=activeTab()?.[directoryIdentity];
  const ascending=remember&&!mode&&targetRoot===root&&next===parent&&path!==next;
  const destination=mode==='back'?history.at(-1):mode==='forward'?future.at(-1):ascending?history.findLast(item=>item.root===targetRoot&&sameBrowserPath(item.path,next)):null;
  if(destination){page=destination.offset||0;scroll=destination.scroll||0}
  scroll??=next===path&&targetRoot===root&&page===offset&&!remember?previousLocation.scroll:0;
  scrollRestorePending=null;
  navigationAbort?.abort();const controller=new AbortController();navigationAbort=controller;
  const changesFolder=targetRoot!==root||Boolean(path)!==Boolean(next)||!sameBrowserPath(path,next),useLayout=(changesFolder||restoreLayout)&&!window.toolboxDesktopMedia?.standalone;
  // A filter belongs to the directory where it was entered. Travel through
  // history restores it, while a new path starts with an unfiltered listing.
  const travel=mode==='back'||mode==='forward';
  const search=searchOverride??(travel?destination?.search||'':changesFolder?'':$('search').value);
  // Up returns to the full parent listing. A search page has unrelated offsets,
  // and a recursive result's actual parent may never have been visited.
  const upPath=ascending&&(!local||parent)&&!search&&!selectionSnapshot&&!revealName?path:'';
  if(upPath)selectionSnapshot={[directorySelectionMemory]:{paths:[upPath],anchor:upPath,focused:upPath}};
  // Clearing a filter, like sorting, can move the selection to another page.
  // The filtered total tells us nothing about the size of the full directory.
  const relaxingSearch=displayedSearch.length>search.length&&displayedSearch.includes(search)&&!changesFolder&&!destination&&!selectionSnapshot&&!revealName;
  const clearingSearch=relaxingSearch&&!search;
  const searchTab=activeTab();
  // Don't force a full result sort on every Backspace. Keep only the missing
  // path until we return to the unfiltered folder, never a stale file object.
  const pendingFocus=relaxingSearch&&!selection.size&&pendingSearchFocus.get(searchTab);
  const saved=previousLocation[directorySelectionMemory];
  if(pendingFocus){
    saved.paths=[pendingFocus];saved.anchor=saved.focused=pendingFocus;
    selectionSnapshot=previousLocation;
    followSelection=clearingSearch;
  }else if((followSelection||relaxingSearch)&&selection.size){
    if(!search||showAll)followSelection=true;
    saved.focused=selection.has(saved.focused)?saved.focused:selection.has(saved.anchor)?saved.anchor:saved.paths[0];
    selectionSnapshot=previousLocation;
  }
  window.explorerSearch?.hide();window.explorerSearch?.pending();
  const recursive=travel?destination?.recursive??$('searchRecursive').checked:$('searchRecursive').checked;
  let layout=useLayout?rememberedLayout(targetRoot,next):null;
  if(useLayout&&!layout&&followed==='move')layout=rememberedLayout(targetRoot,previousFolder);
  // This PC lists volumes. A default such as newest file first belongs to
  // folders, while an explicit sort on the open drive page still works.
  if(useLayout&&local&&!next&&boot.Platform==='windows'){
    layout={...defaultExplorerLayout(),sort:destination?.sort||'name',order:destination?.order||'asc'};
  }
  const inherited=useLayout&&!layout?inheritedExplorerSort(targetRoot,next):null;
  let sort=useLayout?layout?.sort??inherited?.sort??defaultSort:destination?.sort??sortKey,order=useLayout?layout?.order??inherited?.order??defaultOrder:destination?.order??sortOrder;
  // Page size is a browsing preference. A history entry only restores its
  // position within the current layout, never an older pagination mode.
  page=showAll?0:Math.floor(page/pageSize)*pageSize;
  loading=true;actions();
  if(!deleted)$('cancelSearch').hidden=false;
  if(!operation)say(sort==='count'||sort==='total-count'?'正在统计文件数量并排序…':sort==='image-size'?'正在读取图像尺寸并排序…':'正在读取目录…');
  try{
    const query={Path:next,Stream:!!search&&!!window.explorerSearch?.enabled(),Live:!window.toolboxDesktopMedia?.standalone,Search:search,Sort:sort,Order:order,...(measuredSort(sort)&&pendingExplorerSort&&{MeasureFolders:true}),PageSize:pageSize,...(showAll&&{ShowAll:true}),Offset:page,Recursive:recursive,Force:force,...(reuseFolderSizes&&{ReuseFolderSizes:true}),...(!showHidden&&{HideHidden:true})};
    if(autoPhotoFolders&&!search&&(next||targetRoot)&&!window.toolboxDesktopMedia?.standalone)query.DetectMedia=true;
    if(useLayout)query.FolderOrder=layout?.sortFolders||inherited?.sortFolders||explorerOptions.folders;
    if(!followed&&query.Live&&(travel||!changesFolder))Object.assign(query,folderTracking(travel?destination:activeTab()));
    if(revealName)query.RevealName=revealName;
    if(upPath)query.RevealPath=upPath;
    else if(followSelection&&saved.focused&&!showAll&&(clearingSearch||total>pageSize))query.RevealPath=saved.focused;
    const moved=revealName||query.RevealPath?null:movedSelectionFor(targetRoot,next);
    if(moved){query.RevealName=moved.names[0];query.Force=true;if(!force)query.ReuseFolderSizes=true}
    let data=await api('list',query,targetRoot,controller.signal);
    if(id!==requestID||tabID!==activeFileTab)return false;
    if(data.Redirect&&!followed){
      return await followFolderRedirect(data,destination||selectionSnapshot||previousLocation,{from:next,search,page,scroll,mode,operation});
    }
    const canonical=useLayout?rememberedLayout(targetRoot,data.Path):null;
    if(canonical&&canonical!==layout){
      layout=canonical;
      if(sort!==layout.sort||order!==layout.order||query.FolderOrder!==(layout.sortFolders||explorerOptions.folders)){
        sort=layout.sort;order=layout.order;
        data=await api('list',{...query,Path:data.Path,Sort:sort,Order:order,FolderOrder:layout.sortFolders||explorerOptions.folders},targetRoot,controller.signal);
      }
    }
    if(id!==requestID||tabID!==activeFileTab)return false;
    const changed=targetRoot!==root||data.Path!==path;
    if(mode==='back'){history.pop();future.push(previousLocation)}
    else if(mode==='forward'){future.pop();history.push(previousLocation)}
    else if(remember&&changed){history.push(previousLocation);future=[]}
    history=history.slice(-maxTabHistory);future=future.slice(-maxTabHistory);
    const anchor=deleted&&!changed&&window.scrollY>0?[...$('entries').querySelectorAll(':scope > .entry')].find(card=>{
      if(deleted.has(card.explorerEntry))return false;
      const box=card.getBoundingClientRect();
      return box.bottom>0&&box.top<window.innerHeight;
    }):null;
    const anchorTop=anchor?.getBoundingClientRect().top;
    const preserved=deleted&&!changed&&retainAfterDelete(data,deleted);
    holdListingReferences(data);
    root=targetRoot;path=data.Path;parent=data.Parent;total=data.Total;offset=data.Offset||0;selection.clear();selectionMode=followSelection&&selectionMode;selectionAnchor='';
    if(!preserved)rows=data.Entries||[];
    displayedSearch=search;
    if(changesFolder||destination||searchOverride!==undefined){$('search').value=search;$('searchRecursive').checked=recursive;updateExplorerSearchScope()}
    if(useLayout||!search)mediaMajority=query.DetectMedia?data.MediaMajority:undefined;
    if(useLayout)applyLayoutSnapshot(layout||{...folderDefaultLayout(),...inherited});
    else if(destination){view=destination.view||view;sortKey=sort;sortOrder=order}
    if(followed==='move'&&layout&&!rememberedLayout(root,path))persistExplorerLayout(savedListDensity(layout));
    if(!preserved)rows=groupPageEntries(rows);
    $('location').value=local?path:(boot.Roots.find(item=>item.ID===root)?.Name||'共享目录')+(path?'/'+path:'');
    closeExplorerPathEditor();
    $('heading').textContent=path.split(/[\\/]/).filter(Boolean).pop()||(local?'此电脑':'共享目录');
    if(local&&!path&&!search)setExplorerDrives(rows);
    window.explorerSearch?.complete(data.SearchInfo);
    const movedFocus=restoreMovedSelection(moved);
    const restoreFrom=followed||upPath?selectionSnapshot:
      destination||selectionSnapshot||(!changed&&offset===previousLocation.offset?previousLocation:null);
    const restoredFocus=movedFocus||restoreDirectorySelection(restoreFrom);
    if(searchTab&&relaxingSearch&&search&&!restoredFocus&&saved.paths.includes(saved.focused))
      pendingSearchFocus.set(searchTab,saved.focused);
    else pendingSearchFocus.delete(searchTab);
    if(!preserved)render();
    else if(anchor)scroll=Math.max(0,window.scrollY+anchor.getBoundingClientRect().top-anchorTop);
    breadcrumb();side();
    const tab=activeTab();if(tab)Object.assign(tab,{root,path,[directoryIdentity]:data.FolderRef,back:[...history],forward:[...future],search:$('search').value.slice(0,256),recursive:$('searchRecursive').checked,sort,order,view,offset,scroll});
    renderTabs();persistTabs();
    if(!operation&&followed==='parent')say('原目录已不存在，已打开上级目录。');
    else if(!operation)showExplorerOpenHint(false,data.Truncated);
    syncExplorerPagination();closeNav();
    trackLiveDirectory(data,search,recursive);
    scrollRestorePending={tab:tabID,value:scroll};
    requestAnimationFrame(()=>{
      if(id!==requestID||tabID!==activeFileTab)return;
      window.scrollTo({top:scroll,behavior:'auto'});scrollRestorePending=null;
      listingWindow?.refresh();
      if(!restoredFocus)return;
      const open=ensureListingCard(rows.findIndex(item=>item.Path===restoredFocus))?.open;
      if(!document.activeElement.matches('input,textarea,select,[contenteditable]'))open?.focus({preventScroll:true});
      if(movedFocus||upPath||revealName||followSelection)open?.scrollIntoView?.({block:'nearest',inline:'nearest',behavior:'instant'});
    });
    return true;
  }catch(e){
    if(id===requestID&&tabID===activeFileTab){
      if(view==='photos'&&!photoWall)groupExplorerEntries();
      scheduleLiveDirectory(true,500);
      if(e.name!=='AbortError'){
        if(operation)say('{result}。目录刷新失败：{error}',true,false,{result:operation,error:()=>explorerText(e.message)});
        else say(e.message,true);
        if(!search&&e.status!==401&&e.status!==403)checkFailedDrive(next,id,tabID);
      }
    }
    return false;
  }
  finally{if(id===requestID&&tabID===activeFileTab){loading=false;navigationAbort=null;window.explorerSearch?.pending();$('cancelSearch').hidden=true;actions()}}
}
function listingNeedsRebuild(){
  if(!listingWindow&&!selectionCards.length)return false;
  if(Boolean(listingWindow)!==canWindowListing())return true;
  return listingWindow?Boolean(listingWindow.photos)!==(view==='photos'):false;
}
function canWindowListing(items=rows){
  if(typeof ResizeObserver!=='function'||explorerHomePage.active)return false;
  if(view==='photos')return items.length>=120;
  return items.length>=160&&(isListLayout()||view==='grid');
}
function ensureListingCard(index){
  if(index<0||index>=rows.length)return;
  if(!listingWindow)return selectionCards.find(c=>c.card.explorerEntry===rows[index]);
  return listingWindow.ensure(index);
}
// Each group starts a fresh grid row. Only group boundaries are indexed;
// headings and partial final rows are included in the virtual scroll extent.
function listingGroups(items){
  const groups=[];
  for(let i=0;i<items.length;i++){
    const label=entryGroupName(items[i]),previous=groups.at(-1);
    if(previous?.label===label)previous.end++;
    else groups.push({label,start:i,end:i+1});
  }
  return groups;
}
function listingLines(length,groups,columns,step,heading){
  if(!groups)groups=[{start:0,end:length}];
  let count=0;
  for(let i=0;i<groups.length;i++){
    const group=groups[i];
    group.line=count;
    group.top=count*step+(i+1)*heading;
    count+=Math.ceil((group.end-group.start)/columns);
  }
  const extent=count*step+groups.length*heading;
  function find(key,value){
    let low=0,high=groups.length;
    while(low+1<high){
      const mid=(low+high)>>>1;
      if(groups[mid][key]<=value)low=mid;else high=mid;
    }
    return groups[low];
  }
  function lineFor(index){
    const g=find('start',index);
    return g.line+Math.floor((index-g.start)/columns);
  }
  function lineAt(y,round){
    const g=find('top',y);
    return g.line+Math.max(0,Math.min(Math.ceil((g.end-g.start)/columns),round((y-g.top)/step)));
  }
  function bounds(line){
    const g=find('line',line),offset=line-g.line;
    const start=g.start+offset*columns,top=g.top+offset*step;
    return {start,end:Math.min(g.end,start+columns),top:offset?top:top-heading,bottom:top+step,label:offset?undefined:g.label};
  }
  function adjacent(index,direction){
    const line=lineFor(index),target=line+direction;
    if(target<0||target>=count)return index;
    const dest=bounds(target);
    return Math.min(dest.end-1,dest.start+index-bounds(line).start);
  }
  return {count,extent,lineFor,lineAt,bounds,adjacent};
}
function createListingWindow(entries){
  entries.classList.add('windowed');
  let frame=0,observed,range='',spacers=[],lastTop,settle;
  let measure,groups,indexed,model,layoutKey;
  const headings=new Map();
  const observer=new ResizeObserver(schedule);
  observer.observe(entries);
  window.addEventListener('resize',schedule);
  window.addEventListener('scroll',schedule,{passive:true});
  // During a scrollbar jump render just the visible grid. On settling, fill
  // the buffer and finish controls in place so a pointer never changes target.
  function finishGrid(){
    if(!settle)return;
    clearTimeout(settle);settle=0;
    for(const controls of selectionCards)if(controls.quickTitle)mountExplorerCard(controls);
    schedule();
  }
  const wake=['pointerdown','focusin','click','auxclick','dblclick','contextmenu','dragstart'];
  for(const name of wake)entries.addEventListener(name,finishGrid,true);
  function schedule(){
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;draw()});
  }
  function indexGroups(){
    if(shouldGroupEntries()){
      if(indexed===rows&&groups)return;
      groups=listingGroups(rows);
      if(!measure){
        measure=document.createElement('div');measure.className='listing-heading-measure';
        measure.setAttribute('aria-hidden','true');entries.prepend(measure);observer.observe(measure);
      }
    }else{
      if(!groups)return;
      groups=null;observer.unobserve(measure);measure.remove();measure=null;
    }
    indexed=rows;model=null;range='';
  }
  function geometry(){
    indexGroups();
    const box=entries.getBoundingClientRect(),sample=selectionCards[0]?.card.getBoundingClientRect();
    const style=getComputedStyle(entries),zoom=explorerZoom();
    const columns=isListLayout()?1:Math.max(1,style.gridTemplateColumns.split(' ').length);
    const width=sample?.width||box.width,height=sample?.height||0;
    const gap=(parseFloat(style.rowGap)||0)*zoom,stepY=height+gap;
    const heading=measure?measure.getBoundingClientRect().height+gap:0;
    const key=[rows.length,columns,stepY,heading].join(',');
    if(!model||key!==layoutKey){
      model=listingLines(rows.length,groups,columns,stepY,heading);layoutKey=key;range='';
    }
    return {left:box.left,top:box.top,width,height,columns,groups,stepY,stepX:(box.width+(parseFloat(style.columnGap)||0)*zoom)/columns};
  }
  function draw(force=false,reveal=-1){
    if(!selectionCards.length)appendExplorerCards(entries,[rows[0]]);
    const {top,stepY,height,columns}=geometry();
    if(!observed){
      observed=selectionCards[0].card;observer.observe(observed);
    }
    if(!height)return;
    const fastGrid=!force&&view==='grid'&&!selectionMode&&!optionOn('checks')&&
      !(optionOn('single')&&optionOn('hover'))&&Math.abs(top-lastTop)>=stepY;
    if(fastGrid){
      clearTimeout(settle);
      settle=setTimeout(finishGrid,85);
    }
    lastTop=top;
    const panel=expandedFolder?.panel,expanded=panel?.getBoundingClientRect();
    const extra=expanded?(panel.nextElementSibling?.getBoundingClientRect().top??expanded.bottom)-expanded.top:0;
    const inset=y=>expanded?Math.max(0,Math.min(extra,y-expanded.top)):0;
    const buffer=settle?0:columns>1?1:Math.max(2,Math.ceil(innerHeight*.45/stepY));
    const first=Math.max(0,Math.min(model.count-1,model.lineAt(-top-inset(0),Math.floor))-buffer);
    const end=Math.min(model.count,Math.max(first+1,model.lineAt(innerHeight-top-inset(innerHeight),Math.ceil)+buffer+(groups&&settle?1:0)));
    const lines=new Set();
    for(let i=first;i<end;i++)lines.add(i);
    // Focus, touch, inline edits and drag sources can be far from the viewport.
    if(reveal>=0)lines.add(model.lineFor(reveal));
    const pins=[document.activeElement?.closest('.entry'),inlineRename?.card,expandedFolder?.toggle.closest('.entry'),
      explorerResourceDrag?.sourceCard,explorerTouchPress?.handle?.closest('.entry'),
      listingDirectorySizeJob&&!listingDirectorySizeJob.auto&&listingDirectorySizeJob.row.card];
    for(const card of pins){
      if(!card||!entries.contains(card))continue;
      const index=force?rows.indexOf(card.explorerEntry):card.listingIndex;
      if(index>=0)lines.add(model.lineFor(index));
    }
    const ordered=[...lines].sort((a,b)=>a-b);
    const nextRange=[stepY,height,explorerZoom(),...ordered].join(',');
    if(!force&&range===nextRange)return;
    range=nextRange;
    const spans=ordered.map(model.bounds);
    const mounted=new Map(),reusable=[];
    for(const controls of selectionCards){
      // Reassign in visual order. Rotating surviving nodes to the front on
      // every jump needlessly invalidates the whole grid's style and layout.
      if(fastGrid&&controls.quickTitle&&!controls.cutMark&&!controls.checked)reusable.push(controls);
      else mounted.set(controls.card.explorerEntry,controls);
    }
    const keep=new Set(),missing=[],visibleHeadings=new Map();
    for(const {start,end,label} of spans){
      if(label!==undefined)visibleHeadings.set(start,label);
      for(let i=start;i<end;i++){
        keep.add(rows[i]);
        if(!mounted.has(rows[i]))missing.push(rows[i]);
      }
    }
    for(const [start,heading] of headings)if(visibleHeadings.get(start)!==heading.groupLabel){
      heading.remove();headings.delete(start);
    }
    for(const [item,controls] of mounted)if(!keep.has(item)){
      if(!controls.quickTitle)releaseExplorerCard(controls);
      else controls.card.remove();
    }
    for(let i=missing.length;i<reusable.length;i++)reusable[i].card.remove();
    let added;
    if(fastGrid)added=missing.map((item,i)=>quickGridCard(item,reusable[i]));
    else{
      const start=selectionCards.length;
      if(missing.length)appendExplorerCards(document.createDocumentFragment(),missing);
      added=selectionCards.slice(start);
    }
    for(const controls of added)mounted.set(controls.card.explorerEntry,controls);
    selectionCards.length=0;
    // A leading spacer can become a trailing one after Home, a sort or a
    // resize. Moving a focused button in front of it would blur the button.
    if(!fastGrid||pins.some(card=>card&&entries.contains(card))){
      for(const spacer of spacers)spacer.remove();
      spacers=[];
    }
    let used=0;
    let cursor=measure?measure.nextElementSibling:entries.firstElementChild,previous=0;
    function place(node){
      if(node!==cursor)entries.insertBefore(node,cursor);
      cursor=node.nextElementSibling;
    }
    function skip(distance){
      if(distance<height/2)return;
      let spacer=spacers[used++];
      if(!spacer){
        spacer=document.createElement('div');spacers.push(spacer);
        spacer.className='listing-spacer';spacer.setAttribute('aria-hidden','true');
      }
      spacer.style.height=(distance-stepY+height)/explorerZoom()+'px';
      place(spacer);
    }
    for(const {start,end,top,bottom,label} of spans){
      skip(top-previous);previous=bottom;
      if(label!==undefined){
        let heading=headings.get(start);
        if(!heading){heading=explorerGroupHeading(label);heading.groupLabel=label;headings.set(start,heading)}
        place(heading);
      }
      for(let i=start;i<end;i++){
        const controls=mounted.get(rows[i]),card=controls.card;
        card.listingIndex=i;
        selectionCards.push(controls);
        place(card);
        if(expandedFolder&&card.contains(expandedFolder.toggle))place(expandedFolder.panel);
      }
    }
    skip(model.extent-previous);
    while(spacers.length>used)spacers.pop().remove();
    if(added.length){
      syncCardSelection(added,selectionMode||optionOn('checks'),loading||mutating,true,true);
      syncCutMarks(resourceClipboard);
    }
    if(!observed.isConnected){
      observer.unobserve(observed);observed=selectionCards[0].card;
      observer.observe(observed);
    }
  }
  return {
    geometry,schedule,finishGrid,refresh:()=>draw(true),
    regroup(){indexed=null;draw()},
    adjacent(index,direction){geometry();return model.adjacent(index,direction)},
    ensure(index){
      finishGrid();
      if(!selectionCards.some(c=>c.card.listingIndex===index))draw(true,index);
      return selectionCards.find(c=>c.card.explorerEntry===rows[index]);
    },
    dispose(){
      cancelAnimationFrame(frame);clearTimeout(settle);observer.disconnect();
      for(const name of wake)entries.removeEventListener(name,finishGrid,true);
      window.removeEventListener('resize',schedule);window.removeEventListener('scroll',schedule);
    }
  };
}
function render(){
  hideEntryTooltip();
  listingWindow?.dispose();listingWindow=null;
  endInlineRename();
  cancelExplorerResourceDrag();
  closeInlineFolder();stopVideoHover();stopListingMedia();stopListingDirectorySize();stopExplorerColumnReads();
  directorySizeRows=new WeakMap();
  for(const {card} of selectionCards)if(card.photoLoadedKey)releasePhotoThumbnail(card);
  selectionCards.length=0;renderedSelectionMode=renderedSelectionBlocked=undefined;
  const entries=$('entries');entries.replaceChildren();setView();
  if(!rows.length){const empty=document.createElement('p');empty.className='empty';empty.textContent=local&&!path&&!displayedSearch?'没有找到可读取的磁盘，可在地址栏粘贴目录路径。':'目录为空，或没有匹配项目。';entries.append(empty);syncSelection();return}
  if(canWindowListing()){
    listingWindow=view==='photos'?createPhotoWindow(entries):createListingWindow(entries);
    listingWindow.refresh();
  }else{
    appendExplorerCards(entries,rows);
    groupExplorerEntries();
  }
  syncSelection();
}
function bindExplorerCard(controls){
  const {card,open,itemRoot}=controls,item=card.explorerEntry;
  if(item.SortMetadata&&metadataExplorerColumns.includes(sortKey))card.columnFields=new Set([sortKey]);
  let touchInput=false,lastTap=0;
  open.onclick=event=>{
    if(loading||mutating)return;
    if(selectionMode||event.ctrlKey||event.metaKey||event.shiftKey){event.preventDefault();lastTap=0;selectItem(item,event);return}
    selection.clear();selectItem(item,{},true);
    if(optionOn('single')){if(event.detail<2)activateResource(item,itemRoot);return}
    if(touchInput||event.pointerType==='touch'){const now=Date.now();if(lastTap&&now-lastTap<400){lastTap=0;activateResource(item,itemRoot)}else lastTap=now}
  };
  open.addEventListener('pointerdown',event=>{touchInput=event.pointerType==='touch'});
  bindExplorerPointSelection(open,item);
  open.ondblclick=event=>{event.preventDefault();if(!optionOn('single')&&!touchInput&&!selectionMode&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey)activateResource(item,itemRoot)};
  open.onauxclick=event=>{if(event.button===1&&!loading&&!mutating){if(item.Dir){event.preventDefault();openFileTab({root:itemRoot,path:item.Path})}else if(item.Kind==='shortcut'){event.preventDefault();openDirectoryShortcut(item,true)}}};
  open.entryValues={name:item.Name,drive:item.Path};
  card.oncontextmenu=event=>showContextMenu(event,item);open.onkeydown=event=>{if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10'))showContextMenu(event,item)};
  if(showThumbnails&&(!item.Network||optionOn('network'))&&!item.Dir&&['image','video'].includes(item.Kind)){
    card.photoMedia=controls;
    const cached=photoWall?.aspects?.get(item)||photoAspects.get(photoKey(item,itemRoot));
    if(cached)setPhotoAspect(card,cached,1);
  }
}
function createExplorerCard(){
  const card=document.createElement('article');card.className='entry';
  const open=button('',null,'entry-open');
  const icon=document.createElement('span');icon.className='entry-icon';
  open.append(icon);card.append(open);
  return {card,open,icon,itemRoot:root};
}
function assignExplorerCard(controls,item){
  const {card,open,itemRoot}=controls;
  controls.path=card.dataset.path=item.Path;
  card.explorerEntry=item;
  const draggable=writable()&&Boolean(item.Version)&&!['drive','network-share'].includes(item.Kind);
  if(open.draggable!==draggable)open.draggable=draggable;
  if(item.Dir&&!item.Locked)setExplorerDropFolder(card,item.Path,itemRoot);
  if(!controls.quickTitle||card.dataset.kind!==(item.Dir?'folder':item.Kind))card.dataset.kind=item.Dir?'folder':item.Kind;
  const kind=explorerIconKind(item);
  if(card.dataset.iconKind!==kind)card.dataset.iconKind=kind;
}
// Only an unbound placeholder may change identity. Real cards own event
// handlers, pending reads and per-file state and are never recycled.
function quickGridCard(item,reuse){
  const controls=reuse||createExplorerCard(),{card,open,icon}=controls;
  const old=card.explorerEntry,kind=card.dataset.iconKind;
  if(old===item)return controls;
  if(old?.Dir&&(!item.Dir||item.Locked||isExplorerNetworkServer(item.Path))){
    delete card.dataset.dropFolder;delete card.dataset.dropRoot;
  }
  controls.cutPath=undefined;
  assignExplorerCard(controls,item);
  if(kind!==card.dataset.iconKind)icon.replaceChildren(explorerIcon(card.dataset.iconKind));
  if(old?.Dir&&item.Dir&&!displayedSearch&&!old.Tags?.length&&!item.Tags?.length){
    controls.quickTitle.firstChild.data=item.Name;
  }else{
    controls.quickTitle?.remove();
    controls.quickTitle=explorerCardTitle(item);open.append(controls.quickTitle);
  }
  if(open.title)open.title=item.Name;
  return controls;
}
function appendExplorerCards(entries,items){
  const added=[];
  for(const item of items){
    const controls=createExplorerCard(),{card}=controls;
    assignExplorerCard(controls,item);bindExplorerCard(controls);
    selectionCards.push(controls);
    mountExplorerCard(controls);
    entries.append(card);added.push(card);
  }
  if(isListLayout())configureExplorerCards(added);
}
function explorerCardTitle(item){
  const title=document.createElement('span');title.className='entry-title';appendDisplayName(title,item);window.explorerSearch?.highlight(title,item);
  if(item.Tags?.length)window.explorerSearch?.badge(title,item);
  return title;
}
function mountExplorerCard(controls){
  const {card,open,icon,itemRoot}=controls,item=card.explorerEntry;
  if(controls.meta)return;
  if(controls.quickTitle){
    bindExplorerCard(controls);
    syncEntryOpenHint({card,open});
  }
  card.classList.remove('photo-empty');
  const allowMedia=!item.Network||optionOn('network');
  if(card.photoMedia){
    if(controls.quickTitle)icon.firstElementChild?.remove();
    const img=document.createElement('img');img.alt='';img.draggable=false;
    card.photoImage=img;icon.prepend(img);
    if(view!=='photos')loadOrdinaryThumbnail(card);
  }else{
    if(!controls.quickTitle)icon.append(explorerIcon(card.dataset.iconKind));
    if(item.Kind==='shortcut'||localInternetShortcut(item))shortcutIcons.watch(icon.firstElementChild,item);
    if(showThumbnails&&allowMedia&&card.dataset.iconKind==='folder'&&item.Version)watchFolderPreview(icon,item,itemRoot);
  }
  const title=controls.quickTitle||explorerCardTitle(item);controls.quickTitle=null;
  const meta=document.createElement('span');meta.className='entry-meta';meta.dataset.listColumn='size';
  const usage=item.Kind==='drive'?explorerDiskUsage(item.Disk):null;
  if(usage)showExplorerDiskUsage(open,meta,usage);
  if(!usage&&(item.Dir||item.Kind==='shortcut'))setExplorerCopy(meta,explorerTypeLabel(item));const date=document.createElement('span');date.className='entry-date';date.dataset.listColumn='modified';date.textContent=item.Modified&&item.Kind!=='network-share'?formatExplorerDate(item.Modified):'';
  if(!item.Dir&&item.Kind!=='shortcut')setExplorerFileSize(item,meta,title,date);
  const duration=document.createElement('span');duration.className='entry-duration';duration.dataset.listColumn='duration';duration.textContent='';
  open.append(title,duration,meta,date);
  if(item.Dir&&item.Kind!=='drive'){
    addInlineFolderToggle(card,item,itemRoot);
  }
  if(item.Dir&&item.Kind!=='drive'&&item.Kind!=='network-share'){
    watchDirectorySize({item,itemRoot,card,meta});
  }
  if(item.Kind==='video'){const play=document.createElement('span');play.className='entry-play';play.textContent='▶';play.setAttribute('aria-hidden','true');icon.append(play);if(allowMedia&&!card.hoverBound){installVideoHover(open,icon,card,item,itemRoot);card.hoverBound=true}if(allowMedia)listVideoPreviews.watch(controls)}
  const more=button('···',event=>showContextMenu(event,item),'entry-more');explorerHint(more,'更多操作：{name}',{name:item.Name});card.append(more);
  {
    const label=document.createElement('label');label.className='entry-check';label.hidden=!selectionMode&&!optionOn('checks');
    const check=document.createElement('input');check.type='checkbox';explorerCopyAttribute(check,'aria-label','选择 {name}',{name:item.Name});
    check.onchange=()=>{if(selectionMode||optionOn('checks'))selectItem(item,{},check.checked);else check.checked=selection.has(item.Path)};
    label.append(check);card.append(label);
    Object.assign(controls,{meta,label,check,more});
    check.disabled=loading||mutating;check.checked=!label.hidden&&selection.has(item.Path);
  }
  if(item.SortMetadata?.Duration)duration.textContent=mediaTime(item.SortMetadata.Duration);
  else if(item.Kind==='video')watchListingVideo(card,duration,item,itemRoot);
}
let displayedSearch="";
function showDirectorySearch(open){
  $('directorySearch').hidden=!open;
  $('openSearch').setAttribute('aria-expanded',String(open));
  if(!open){window.explorerSearch?.close();fitExplorerPath()}
}
function exitDirectorySearch(){
  const field=$('search'),filtered=!!field.value||!!displayedSearch;
  clearTimeout(searchTimer);field.value='';showDirectorySearch(false);$('openSearch').focus();
  if(filtered){rememberTab();persistTabs();navigate(path,{remember:false})}
}
$('openSearch').onclick=focusExplorerSearch;
$('exitSearch').onclick=exitDirectorySearch;
$('directorySearch').addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.isComposing||event.keyCode===229)return;
  event.preventDefault();event.stopPropagation();exitDirectorySearch();
});
function updateExplorerSearchScope(){
  showDirectorySearch(!!$('search').value||$('directorySearch').contains(document.activeElement));
  const recursive=$('searchRecursive').checked;
  explorerCopyAttribute($('search'),'placeholder',recursive?'搜索含子目录':'搜索当前目录');
}
function scheduleExplorerSearch(){
  clearTimeout(searchTimer);rememberTab();persistTabs();
  searchTimer=setTimeout(()=>window.explorerSearch?.enabled()?window.explorerSearch.run():navigate(path,{remember:false}),250);
}
$('search').oninput=event=>{if(!event.isComposing){if(window.explorerSearch?.enabled())navigationAbort?.abort();scheduleExplorerSearch()}};
$('search').oncompositionstart=()=>clearTimeout(searchTimer);
$('search').oncompositionend=scheduleExplorerSearch;
$('search').onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing&&event.keyCode!==229){event.preventDefault();clearTimeout(searchTimer);navigate(path,{remember:false})}};
$('searchRecursive').onchange=()=>{updateExplorerSearchScope();rememberTab();persistTabs();if($('search').value.trim()){clearTimeout(searchTimer);navigate(path,{remember:false})}};
$('cancelSearch').onclick=()=>{clearTimeout(searchTimer);navigationAbort?.abort();if(!$('directorySearch').hidden)$('search').focus();say('已取消读取；当前目录保留。')};
$('up').onclick=()=>navigate(parent);$('refresh').onclick=()=>navigate(path,{remember:false,page:offset,force:true});$('previous').onclick=()=>navigate(path,{remember:false,page:Math.max(0,offset-pageSize)});$('next').onclick=()=>navigate(path,{remember:false,page:offset+pageSize});
function download(item){if(!item||item.Dir)return;const a=document.createElement('a');a.href=endpoint('raw',{path:item.Path,download:'1'});a.download=item.Name;a.rel='noreferrer';a.click()}
$('download').onclick=()=>download(selected()[0]);$('viewerDownload').onclick=()=>download(rows[previewIndex]);
$('viewerNative').onclick=async()=>{
  const item=rows[previewIndex];if(!canUseNativePrograms()||!['image','video'].includes(item?.Kind)||$('viewerNative').disabled)return;
  const id=previewRequest,source={...item};$('viewerNative').disabled=true;$('viewerBody').querySelector('video')?.pause();
  const opened=await openNativeMedia(source);
  if(id!==previewRequest)return;
  if(opened&&$('viewer').open)$('viewer').close();else $('viewerNative').disabled=false;
};
function clearViewer(keepFilmstrip=false,nextItem=null){
  window.toolboxDesktopMedia?.beforeSwitch();
  const keepMediaLayout=keepFilmstrip&&['image','video'].includes(nextItem?.Kind)&&$('viewer').open&&$('viewer').dataset.kind===nextItem.Kind;
  if(!keepFilmstrip)stopViewerImagePrefetch();
  clearTextPreview();previewPagingAbort?.abort();previewPagingAbort=null;disposeVideoPlayback();
  if(!keepFilmstrip){clearViewerFilmstrip();clearViewerQueue()}
  disposeImageViewer();
  if(!keepMediaLayout){$('viewerTools').hidden=true;$('imageTools').hidden=true;$('videoTools').hidden=true;configureImagePreview(null);$('viewerNative').hidden=true;document.body.classList.remove('viewer-open')}
  $('viewerNative').disabled=false;textBytes=null;previewRequest++;
  for(const media of $('viewerBody').querySelectorAll('video,audio')){media.pause();media.removeAttribute('src');media.load()}
  $('viewerBody').replaceChildren();
}
async function preview(index,{direct=false}={}){
  stopVideoHover();
  const item=rows[index];if(!item||item.Dir)return;
  if(!$('viewer').open)explorerHomePage.visit(item);
  // Switching within an explicitly opened viewer keeps that viewing method.
  direct=direct||$('viewer').open;
  window.toolboxDesktopMedia?.beforeSwitch();
  if(!direct&&!window.toolboxDesktopMedia?.standalone&&['image','video'].includes(item.Kind)){
    const saved=window.toolboxSettings?.[item.Kind==='image'?'ImagePreviewMode':'VideoPreviewMode'];
    const mode=['current','floating','desktop','mpv'].includes(saved)?saved:window.hamsterDesktop?.mediaSettings?'desktop':'current';
    if(mode==='floating'){openFloatingMedia(item,root);return}
    if(mode==='desktop'&&canUseNativePrograms()&&window.toolboxDesktopMedia?.openWindow&&await window.toolboxDesktopMedia.openWindow(item))return;
    if(mode==='mpv'&&canUseNativePrograms()&&await openNativeMedia(item,{quiet:true}))return;
    direct=true;
  }
  clearViewer(true,item);const id=previewRequest;previewIndex=index;
  $('viewerNative').hidden=!canUseNativePrograms()||!['image','video'].includes(item.Kind);setExplorerCopy($('viewerNativeLabel'),item.Kind==='image'?'原生查看':'mpv 播放');
  $('viewer').dataset.kind=item.Kind;configureImagePreview(item);configureTextPreview(item);$('textEncoding').hidden=item.Kind!=='text';$('textEncoding').value='auto';
  if(item.Kind==='image')showImagePreviewHint();
  else viewerNotice('当前目录同类文件，可用两侧按钮切换');
  $('viewerPrevious').disabled=previewNeighbor(-1)<0&&!canPreviewPage(-1);$('viewerNext').disabled=previewNeighbor(1)<0&&!canPreviewPage(1);
  $('viewerTitle').textContent=item.Name;$('viewerTitle').title=item.Name;
  $('viewerInfo').textContent=bytes(item.Size)+(item.Modified?' · '+formatExplorerDate(item.Modified):'');
  $('viewerMore').open=false;configureCompactViewer();
  const body=$('viewerBody'),url=endpoint('raw',{path:item.Path});
  document.body.classList.add('viewer-open');
  if(!$('viewer').open&&!window.explorerPanes?.openPrimaryPreview?.())$('viewer').showModal();
  updateViewerHeaderGeometry();
  updateViewerFilmstrip();updateViewerQueue();
  if(item.Kind==='image'){
    const img=document.createElement('img');img.alt=item.Name;img.draggable=false;img.decoding='async';
    img.onerror=()=>{
      if(id!==previewRequest)return;
      if(!img.dataset.compatible){imageViewer?.loading();img.dataset.compatible='1';img.src=endpoint('image-preview',{path:item.Path});viewerNotice('正在生成兼容预览；原图不变。');return}
      disposeImageViewer();$('viewerTools').hidden=true;body.replaceChildren();const p=document.createElement('p');setExplorerCopy(p,'设备无法预览此图片，可下载原文件查看。');body.append(p);
    };
    $('viewerTools').hidden=false;$('imageTools').hidden=false;installImageViewer(img);installViewerImageSource(img,item,root,()=>id===previewRequest);
  }else if(['video','audio'].includes(item.Kind)){
    const wrap=document.createElement('div');wrap.className='media-wrap';const media=document.createElement(item.Kind);media.controls=true;
    $('viewerTools').hidden=false;$('videoTools').hidden=false;media.defaultPlaybackRate=media.playbackRate=Number($('videoSpeed').value)||1;$('videoSpeed').onchange=()=>{media.defaultPlaybackRate=media.playbackRate=Number($('videoSpeed').value);try{localStorage.setItem('hamster.files.video-speed.v1',$('videoSpeed').value)}catch{}};
    if(item.Kind==='video')media.poster=endpoint('thumb',{path:item.Path});
    media.preload='metadata';media.setAttribute('playsinline','');media.muted=Boolean(window.toolboxSettings?.BrowserMuted);media.src=url;
    const help=document.createElement('p');setExplorerCopy(help,'使用原始画质播放；打不开时可尝试兼容播放。');
    media.onerror=()=>setExplorerCopy(help,'当前浏览器无法播放此编码，请下载原文件用播放器打开。');
    wrap.append(media,help);body.append(wrap);if(item.Kind==='video'){const playback=installVideoPlayback(media,wrap,help,item,root,id);installPlaybackBookmark(media,playback,item,root,id);if(window.toolboxSettings?.BrowserAutoPlay!==false)playback.play();}
  }else if(item.Kind==='pdf'){
    const frame=document.createElement('iframe');frame.title=item.Name;frame.src=url;body.append(frame);
  }else if(item.Kind==='text'){
    const panel=document.createElement('div');panel.className='text-preview-panel';const mount=document.createElement('div');mount.id='textPreviewMount';mount.className='text-preview-code';mount.hidden=true;
    const pre=document.createElement('pre');pre.className='text-preview-fallback';pre.textContent='正在读取…';panel.append(mount,pre);body.append(panel);
    const controller=new AbortController();textPreviewAbort=controller;viewerNotice('正在读取文本…');
    try{const response=await fetch(endpoint('text',{path:item.Path}),{signal:controller.signal});if(!response.ok){const value=await response.text();if(id===previewRequest){pre.replaceChildren(explorerMessage('无法预览：{error}',{error:()=>explorerText(value.trim())}));viewerNotice('预览未能加载，可下载原文件查看')}}else{const value=await response.arrayBuffer();if(id===previewRequest&&!controller.signal.aborted){textBytes=new Uint8Array(value);decodeText()}}}catch(e){if(id===previewRequest&&!controller.signal.aborted){pre.replaceChildren(explorerMessage('无法预览：{error}',{error:()=>explorerText(e.message)}));viewerNotice('文本读取失败')}}

  }else{
    const p=document.createElement('p');setExplorerCopy(p,'此文件没有内置预览，可点击“下载原文件”后用对应软件打开。Office 文档和压缩包不会上传到第三方服务。');body.append(p);
  }
  window.dispatchEvent(new CustomEvent('hamster-media-view',{detail:item}));
}

function clearTextPreview(){
 textPreviewAbort?.abort();textPreviewAbort=null;textPreviewCode?.destroy();textPreviewCode=null;textPreviewValue=null;
 $('viewerTextActions').hidden=true;$('viewerTextCopy').disabled=true;$('viewerTextCopy').textContent='复制';$('viewerEdit').hidden=true;
 const main=$('viewerBody').parentElement;for(const id of ['viewerPrevious','viewerNext'])if($(id).parentElement!==main)main.append($(id));
}
function configureTextPreview(item){
 if(item.Kind!=='text')return;
 $('viewerTextActions').hidden=false;$('viewerEdit').hidden=!writable();$('viewerTextActions').append($('viewerPrevious'),$('viewerNext'));
 $('viewerTextWrap').setAttribute('aria-pressed',String(textPreviewWrap));$('viewer').dataset.textWrap=String(textPreviewWrap);
 $('viewerTools').hidden=false;
}
function decodeText(){
 if(!textBytes||rows[previewIndex]?.Kind!=='text')return;let encoding=$('textEncoding').value,decoded;
 if(encoding==='auto'){if(textBytes[0]===255&&textBytes[1]===254)encoding='utf-16le';else if(textBytes[0]===254&&textBytes[1]===255)encoding='utf-16be';else{try{decoded=new TextDecoder('utf-8',{fatal:true}).decode(textBytes);encoding='utf-8'}catch{encoding='gb18030'}}}
 const pre=$('viewerBody').querySelector('pre'),mount=$('textPreviewMount');if(!pre||!mount)return;
 try{
  const value=decoded??new TextDecoder(encoding).decode(textBytes);textPreviewValue=value;
  if(window.hamsterCodeEditor?.preview){try{if(textPreviewCode)textPreviewCode.setText(value);else textPreviewCode=window.hamsterCodeEditor.preview({parent:mount,text:value,name:rows[previewIndex].Name,nonce:document.querySelector('meta[name="file-editor-nonce"]')?.content,wrap:textPreviewWrap});mount.hidden=false;pre.hidden=true;pre.textContent=''}catch{textPreviewCode?.destroy();textPreviewCode=null;mount.replaceChildren();mount.hidden=true;pre.hidden=false;pre.textContent=value}}else pre.textContent=value;
  let count=textPreviewCode?.view.state.doc.lines;if(!count){count=1;for(let i=0;i<value.length;i++){if(value.charCodeAt(i)===13){count++;if(value.charCodeAt(i+1)===10)i++}else if(value.charCodeAt(i)===10)count++}}viewerNotice('只读预览 · {encoding} · {lines} 行',{encoding:encoding.toUpperCase(),lines:locale=>count.toLocaleString(locale)});$('viewerTextCopy').disabled=false;
 }catch{pre.replaceChildren(explorerMessage('当前设备不支持此编码，请下载查看'));pre.hidden=false;mount.hidden=true;textPreviewValue=null;$('viewerTextCopy').disabled=true;viewerNotice('编码解码失败')}
}
$('viewerEdit').onclick=()=>{const item=rows[previewIndex];if(item?.Kind==='text'&&writable())openTextEditor(item)};
$('viewerTextWrap').onclick=()=>{textPreviewWrap=!textPreviewWrap;$('viewer').dataset.textWrap=String(textPreviewWrap);$('viewerTextWrap').setAttribute('aria-pressed',String(textPreviewWrap));textPreviewCode?.setWrap(textPreviewWrap);try{localStorage.setItem('hamster.files.preview.wrap',String(textPreviewWrap))}catch{}};
$('viewerTextCopy').onclick=async()=>{if(textPreviewValue===null)return;const id=previewRequest,value=textPreviewValue;try{await navigator.clipboard.writeText(value);if(id===previewRequest)$('viewerTextCopy').textContent='已复制'}catch{if(id===previewRequest)viewerNotice('复制失败，请选中文字后手动复制')}};
$('textEncoding').onchange=decodeText;
function previewNeighbor(step){let next=previewIndex+step;const kind=rows[previewIndex]?.Kind;const media=['image','video','audio'].includes(kind);while(rows[next]&&(rows[next].Dir||(media&&rows[next].Kind!==kind)))next+=step;return rows[next]?next:-1}
function advance(step){const next=previewNeighbor(step);if(next>=0)return preview(next);return previewBeyondPage(step)}$('viewerPrevious').onclick=()=>advance(-1);$('viewerNext').onclick=()=>advance(1);$('viewerClose').onclick=()=>$('viewer').close();$('viewer').addEventListener('close',()=>{if(document.fullscreenElement===$('viewerSurface')){const exiting=document.exitFullscreen?.();exiting?.catch?.(()=>{})}clearViewer()});
function join(dir,name){return local?dir.replace(/[\\/]$/,'')+separator()+name:(dir?dir.replace(/\/$/,'')+'/':'')+name}
function endInlineRename(restoreFocus=false){
 const edit=inlineRename;if(!edit)return;
 inlineRename=null;
 edit.observer?.disconnect();
 edit.box.remove();
 edit.card.classList.remove('entry-renaming');
 if(edit.batch)updateSelectionSummary();
 if(pendingPagination)queueMicrotask(applyPendingPagination);
 if(restoreFocus&&edit.open.isConnected)edit.open.focus({preventScroll:true});
}
function beginInlineRename(){
 if(loading||mutating||$('rename').disabled||explorerBlockingDialog())return;
 const items=selected(),focused=document.activeElement.closest('.entry')?.explorerEntry;
 const item=items.includes(focused)?focused:items[0],row=ensureListingCard(rows.indexOf(item));
 if(!row||!item?.Version)return;
 const batch=items.length>1?items.map(({Path,Version})=>({Path,Version})):null;
 if(inlineRename?.item===item){inlineRename.input.focus();return}
 endInlineRename();stopVideoHover();hideEntryTooltip();
 if(!row.meta)mountExplorerCard(row);
 const {card,open}=row,title=open.querySelector('.entry-title');
 // Keep the input outside the draggable open button. Measure the actual
 // label so reordered columns, zoom, and tile layouts share one editor.
 // A one-line textarea uses the label's line box instead of vertically
 // centring text in a native text field. Paint the frame outside that box.
 const contained=getComputedStyle(open).contentVisibility==='auto';
 const box=document.createElement('div'),input=document.createElement('textarea'),error=document.createElement('div');
 box.className='entry-rename-box';
 input.id='inlineRenameInput';input.rows=1;input.wrap='off';input.maxLength=255;input.autocomplete='off';
 input.setAttribute('aria-multiline','false');
 input.spellcheck=false;input.autocapitalize='off';input.value=item.Name;
 explorerCopyAttribute(input,'aria-label',batch?'批量重命名 {count} 项 · Enter 确认，Esc 取消':'修改名称',{count:items.length});
 error.id='inlineRenameError';error.setAttribute('role','alert');input.setAttribute('aria-describedby',error.id);
 box.append(input,error);card.append(box);card.classList.add('entry-renaming');
 const edit=inlineRename={item,batch,card,open,input,box,error,root,tab:activeFileTab,revision:requestID};
 if(batch)updateSelectionSummary(items);
 function place(){
  const area=card.getBoundingClientRect(),label=title.getBoundingClientRect(),scale=explorerZoom();
  const style=getComputedStyle(title),px=value=>parseFloat(value)||0;
  const line=px(style.lineHeight)||px(style.fontSize)*1.4;
  const left=(label.left-area.left)/scale-card.clientLeft+px(style.paddingLeft);
  const width=label.width/scale-px(style.paddingLeft)-px(style.paddingRight);
  // Anchor the first text line, including photo captions and centred grid labels.
  // Paint-contained rows snap their origin separately from their contents.
  const snap=contained?Math.round(area.top)-area.top:0;
  const x=Math.max(0,left-6),y=(label.top-area.top+snap)/scale-card.clientTop+px(style.paddingTop);
  box.style.left=x+'px';
  box.style.width=Math.min(card.clientWidth-x,width+12)+'px';
  box.style.top=y+'px';
  Object.assign(input.style,{fontSize:style.fontSize,fontFamily:style.fontFamily,fontWeight:style.fontWeight,
    letterSpacing:style.letterSpacing,lineHeight:line+'px',height:line+'px',textAlign:style.textAlign});
 }
 place();
 if(window.ResizeObserver){edit.observer=new ResizeObserver(place);edit.observer.observe(title);edit.observer.observe(card)}
 box.oncontextmenu=event=>event.stopPropagation();
 input.oninput=()=>{
  edit.typed=true;
  if(/[\r\n]/.test(input.value)){
   const caret=input.value.slice(0,input.selectionStart).replace(/[\r\n]/g,'').length;
   input.value=input.value.replace(/[\r\n]/g,'');input.setSelectionRange(caret,caret);
  }
  input.removeAttribute('aria-invalid');setExplorerCopy(error,'');
 };
 input.onkeydown=event=>{
  event.stopPropagation();
  if(event.isComposing||event.keyCode===229||input.readOnly)return;
  if(event.key==='Escape'){event.preventDefault();endInlineRename(true)}
  if(event.key==='Enter'){event.preventDefault();if(!event.repeat)submitName(edit)}
 };
 input.onblur=()=>{
  if(inlineRename!==edit||input.readOnly)return;
  if(batch||input.hasAttribute('aria-invalid'))endInlineRename();
  else submitName(edit);
 };
 open.scrollIntoView?.({block:'nearest',inline:'nearest'});
 input.focus({preventScroll:true});
 const dot=item.Name.lastIndexOf('.');
 input.setSelectionRange(0,!item.Dir&&dot>0?dot:item.Name.length);
}
async function createExplorerItem(action,type=null){
 const folder=path,itemRoot=root,tab=activeFileTab,revision=requestID;
 if(loading||mutating||viewingRecycleBin()||!writable()||!(folder||itemRoot)||explorerBlockingDialog())return;
 if(inlineRename){inlineRename.input.focus();return}
 if(transferPathBusy(folder,false)){say(transferConflictNotice,true);return}
 const directory=action==='mkdir',label=directory?'新建文件夹':'新建文件';
 const base=type?.Label||explorerText(directory?'新建文件夹':'新建文件.txt');
 preserveMutationSelection();mutating=true;actions();
 const operation=explorerOperations.begin(label,base,1);
 let result;
 try{
  result=await api('mutate',{Action:action,...(type?{NewType:type.Key}:{Name:base}),Path:folder,Version:'',AutoName:true},itemRoot);
  explorerOperations.finish(operation,{done:1});
  if(result.Launched){say('已交给 Windows 处理：{name}',false,false,{name:base});return}
 }catch(e){
  explorerOperations.finish(operation,{failed:true,done:0,error:e.message});say(e.message,true);return;
 }finally{mutating=false;actions()}
 if(tab!==activeFileTab||itemRoot!==root||folder!==path||revision!==requestID)return;
 const name=result.Name||base,target=result.Path||join(folder,name);
 const options={searchOverride:'',revealName:name,selectionSnapshot:{[directorySelectionMemory]:{paths:[target],anchor:target,focused:target}}};
 if(!await refreshAfterOperation(directory?'已新建文件夹：{name}':'已新建文件：{name}',{name},options))return;
 // Never start renaming an old selection if the directory changed during refresh.
 if(tab===activeFileTab&&itemRoot===root&&sameBrowserPath(folder,path)&&selection.size===1&&selection.has(target))beginInlineRename();
}
$('newFile').onclick=()=>createExplorerItem('create');
$('newFolder').onclick=()=>createExplorerItem('mkdir');
$('rename').onclick=beginInlineRename;
async function submitName(edit){
 if(mutating||edit!==inlineRename)return;
 const itemRoot=root,name=edit.input.value,batch=edit.batch;
 if(edit.tab!==activeFileTab||edit.root!==root||edit.revision!==requestID||loading||!writable()||!edit.card.isConnected)return endInlineRename();
 if(name===edit.item.Name&&!(batch&&edit.typed))return endInlineRename(document.activeElement===edit.input);
 const target=batch?null:join(explorerDragParent(edit.item.Path),name);
 const busy=batch?batch.some(item=>transferPathBusy(item.Path)):transferPathBusy(target)||transferPathBusy(edit.item.Path);
 if(busy){
  setExplorerCopy(edit.error,transferConflictNotice);
  edit.input.setAttribute('aria-invalid','true');
  edit.input.focus({preventScroll:true});return;
 }
 edit.input.readOnly=true;
 preserveMutationSelection();
 mutating=true;actions();
 const operationLabel=batch?'批量重命名':'重命名';
 const operation=explorerOperations.begin(operationLabel,name,batch?.length||1);
 try{
  let result;
  if(batch){
   // The editor selects just the stem. Keep the original extension of every
   // member, even when the user selects all text and replaces it.
   const dot=edit.item.Name.lastIndexOf('.');
   const ext=!edit.item.Dir&&dot>0?edit.item.Name.slice(dot):'';
   const stem=ext&&name.endsWith(ext)?name.slice(0,-ext.length):name;
   result=await api('rename-batch',{Name:stem,Items:batch},itemRoot);
  }else result=await api('mutate',{Action:'rename',Path:edit.item.Path,Name:name,Version:edit.item.Version},itemRoot);
  const tokens=result.History?[result.History]:[];
  rememberFileChange(tokens);
  const error=result.PartialError;
  explorerOperations.finish(operation,{tokens,failed:!!error,error,done:error?result.Changed:operation.total});
  const paths=batch?result.Paths:[target],anchor=batch?paths[batch.findIndex(it=>it.Path===edit.item.Path)]:target;
  const options={page:offset,selectionSnapshot:{[directorySelectionMemory]:{paths,anchor,focused:anchor}}};
  if(!batch&&!displayedSearch)options.revealName=name;
  endInlineRename();
  mutating=false;
  if(batch){
   await refreshAfterOperation(error?'已重命名 {count} 项，未全部完成：{error}':'已重命名 {count} 项',{count:result.Changed,error},options,!!error);
   return;
  }
  await refreshAfterOperation('已重命名为：{name}',{name},options);
 }catch(e){
  explorerOperations.finish(operation,{failed:true,done:0,error:e.message});
  if(inlineRename===edit&&!$('app').hidden){
   setExplorerCopy(edit.error,e.message);edit.input.readOnly=false;
   edit.input.setAttribute('aria-invalid','true');edit.input.focus({preventScroll:true});
   edit.error.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }else say(e.message,true);
 }
 finally{mutating=false;actions()}
}
let moveRequest=0,moveAbort=null,moveOffset=0,moveTotal=0,moveReady=false;
async function browseMove(next,page=0){
 const id=++moveRequest,currentRoot=root;moveAbort?.abort();const controller=new AbortController();moveAbort=controller;moveReady=false;$('moveSave').disabled=true;setExplorerCopy($('moveError'),'正在读取目录…');
 try{
  const data=await api('list',{Path:next,Sort:'name',Offset:page,DirectoriesOnly:true},currentRoot,controller.signal);
  if(id!==moveRequest||currentRoot!==root||!$('moveDialog').open)return;
  movePath=data.Path;moveParent=data.Parent;moveOffset=data.Offset||0;moveTotal=data.Total||0;$('movePath').value=local?movePath:'/'+movePath;$('moveFolders').replaceChildren();
  for(const item of data.Entries||[])if(item.Dir)$('moveFolders').append(button('📁 '+item.Name,()=>browseMove(item.Path)));
  moveReady=true;$('moveSave').disabled=local&&!movePath;$('movePrevious').disabled=moveOffset===0;$('moveNext').disabled=moveOffset+200>=moveTotal;$('movePage').textContent=Math.floor(moveOffset/200)+1+' / '+Math.max(1,Math.ceil(moveTotal/200));setExplorerCopy($('moveError'),data.Truncated?'目录超过20000项，可输入具体子目录路径。':'');
 }catch(e){if(id===moveRequest&&e.name!=='AbortError')setExplorerCopy($('moveError'),e.message)}
 finally{if(id===moveRequest)moveAbort=null}
}
$('movePath').oninput=()=>{moveRequest++;moveAbort?.abort();moveAbort=null;moveReady=false;$('moveSave').disabled=true;setExplorerCopy($('moveError'),'请点击前往或按 Enter，确认目标目录。')};
$('movePrevious').onclick=()=>browseMove(movePath,Math.max(0,moveOffset-200));$('moveNext').onclick=()=>browseMove(movePath,moveOffset+200);
$('moveDialog').addEventListener('close',()=>{moveRequest++;moveAbort?.abort();moveAbort=null;moveReady=false});
$('move').onclick=()=>{$('moveDialog').showModal();browseMove(path)};$('moveHome').onclick=()=>browseMove('');$('moveGo').onclick=()=>browseMove(local?$('movePath').value:$('movePath').value.replace(/^\//,''));$('movePath').onkeydown=e=>{if(e.key==='Enter')$('moveGo').click()};$('moveUp').onclick=()=>browseMove(moveParent);$('moveCancel').onclick=()=>$('moveDialog').close();$('moveSave').onclick=async()=>{if(mutating||!moveReady)return;const items=selected();mutating=true;actions();$('moveSave').disabled=true;try{for(const item of items)await api('mutate',{Action:'move',Path:item.Path,Target:join(movePath,item.Name),Version:item.Version});$('moveDialog').close();mutating=false;await refreshAfterOperation('已移动 {count} 项',{count:items.length})}catch(e){$('moveDialog').close();mutating=false;await navigate(path,{remember:false});say('移动未全部完成：{error}。目录已刷新，请核对后重新选择剩余项目。',true,false,{error:()=>explorerText(e.message)})}finally{mutating=false;$('moveSave').disabled=false;actions()}};
// Ordinary delete never consults dialog state or retries with a permanent delete.
$('remove').onclick=()=>deleteSelection(false);
let pendingPermanentDelete=null;
$('removePermanent').onclick=()=>{
  if($('removePermanent').disabled||$('deleteDialog').open)return;
  const items=selected();
  if(!items.length)return;
  pendingPermanentDelete={root,versions:new Map(items.map(item=>[item.Path,item.Version]))};
  setExplorerCopy($('deleteHeading'),items.length===1?'永久删除此项目？此操作无法撤销。':'永久删除这 {count} 项？此操作无法撤销。',{count:items.length});
  $('deleteNames').textContent=items.map(item=>item.Name).join('、');
  $('deleteError').textContent='';
  $('deleteDialog').showModal();
};
$('deleteDialog').addEventListener('close',()=>{if(!$('deleteDialog').open)pendingPermanentDelete=null});
$('deleteCancel').onclick=()=>$('deleteDialog').close();
$('deleteSave').onclick=()=>deleteSelection(true);
async function deleteSelection(permanent){
  if(mutating||loading||!writable()||viewingRecycleBin()||inlineRename)return;
  const items=selected();
  if(permanent){
    const pending=pendingPermanentDelete;
    if(!$('deleteDialog').open||!pending)return;
    if(root!==pending.root||items.length!==pending.versions.size||items.some(item=>pending.versions.get(item.Path)!==item.Version)){
      setExplorerCopy($('deleteError'),'文件已变化，请刷新后重新选择');return;
    }
  }else if($('deleteDialog').open)return;
  if(!items.length||items.some(item=>!item.Version||item.Kind==='drive'))return;
  if(items.some(item=>transferPathBusy(item.Path))){
    if(permanent)setExplorerCopy($('deleteError'),transferConflictNotice);else say(transferConflictNotice,true);
    return;
  }
  if($('remove').disabled)return;
  preserveMutationSelection();
  mutating=true;actions();$('deleteSave').disabled=true;
  if(permanent){pendingPermanentDelete=null;$('deleteDialog').close()}
  const task=explorerOperations.begin(permanent?'永久删除':'移入回收站',items[0].Name,items.length);
  const progress=startExplorerProgress(permanent?'正在永久删除… {done}/{total}':'正在移入回收站… {done}/{total}',items.length);
  let failure;
  try{
    for(const item of items){
      await api('mutate',{Action:'delete',Path:item.Path,Permanent:permanent,Version:item.Version});
      progress.advance();
      explorerOperations.update(task,task.done+1);
    }
  }catch(e){failure=e}
  mutating=false;
  if(!permanent)recycleTab?.invalidate();
  try{
    progress.stop();
    explorerOperations.finish(task,{failed:!!failure,done:task.done,error:failure?.message});
    if(failure)await refreshAfterOperation('删除未全部完成：{error}',{error:()=>explorerText(failure.message)},{page:offset},true);
    else await refreshAfterOperation(permanent?'已永久删除 {count} 项':'已移入回收站 {count} 项',{count:items.length},{page:offset,deleted:new Set(items)});
  }finally{$('deleteSave').disabled=false;actions()}
}
$('upload').onclick=()=>$('uploadInput').click();$('cancelUpload').onclick=()=>uploadRequest?.abort();$('uploadInput').onchange=async()=>{if(mutating)return;const files=[...$('uploadInput').files];if(!files.length)return;mutating=true;actions();$('uploadProgress').hidden=false;try{for(const file of files){if(file.size>32*1024**3)throw Object.assign(Error('单文件不能超过32GiB：{name}'),{values:{name:file.name}});say('正在上传 {name}；同名文件不会覆盖。',false,false,{name:file.name});await new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();uploadRequest=xhr;xhr.open('POST',endpoint('api/upload',{path,name:file.name}));xhr.setRequestHeader('X-Hamster-Browser','1');xhr.upload.onprogress=e=>{if(e.lengthComputable)$('uploadBar').value=e.loaded/e.total*100};xhr.onload=()=>xhr.status===200?resolve():reject(Error(xhr.responseText||'上传失败'));xhr.onerror=()=>reject(Error('网络连接失败'));xhr.onabort=()=>reject(Error('上传已取消，已完成文件保留'));xhr.send(file)})}mutating=false;await navigate(path,{remember:false});say('上传完成')}catch(e){mutating=false;await navigate(path,{remember:false});say(e.message,true,false,e.values)}finally{mutating=false;uploadRequest=null;$('uploadProgress').hidden=true;$('uploadInput').value='';actions()}};
$('toggleCode').onclick=()=>{const hidden=$('accessCode').dataset.hidden==='true';$('accessCode').dataset.hidden=String(!hidden);setExplorerCopy($('toggleCode'),hidden?'隐藏':'显示')};$('login').onclick=async()=>{$('login').disabled=true;setExplorerCopy($('loginError'),'');try{await api('login',{Password:$('accessCode').value});$('accessCode').value='';await initializeExplorer(true)}catch(e){setExplorerCopy($('loginError'),e.message)}finally{$('login').disabled=false}};$('accessCode').onkeydown=e=>{if(e.key==='Enter')$('login').click()};$('logout').onclick=async()=>{if(editorTabs.some(tabDirty)||savingEditor()){restoreEditorWindow();editorBatchMessage='请先保存或关闭编辑器，再退出共享';updateFileEditor();return}if(editorTabs.length)disposeFileEditorWorkspace();try{discardExplorerTransfers();forgetTabs();clearViewerImageCache();await api('logout')}finally{location.reload()}};
function setExplorerModeLabel(label){
  if(window.hamsterPresentation)window.hamsterPresentation.setText($('modeLabel'),label);
  else $('modeLabel').textContent=label;
}
const initializeExplorer=async(afterLogin=false)=>{try{boot=await api('boot');if(afterLogin){explorerOperations.reset();lastTransferDetails=null;$('lastTransferDetails').hidden=$('noticeDetails').hidden=true;}local=boot.Local;window.explorerSearch?.ready();$('app').hidden=false;$('loginPanel').hidden=true;$('favorite').hidden=!local;$('logout').hidden=local;setExplorerModeLabel(boot.Remote?'远程文件':local?'本机文件':'内网共享');if(boot.Remote)setExplorerCopy($('permission'),'远程管理');$('location').readOnly=!local;$('go').hidden=!local;if(local){$('backToolbox').href=boot.ToolboxURL;$('backToolbox').hidden=false}else{$('backToolbox').removeAttribute('href');$('backToolbox').hidden=true;root=boot.Roots[0]?.ID||''}if(local&&window.toolboxFeedback?.connect){try{await window.toolboxFeedback.connect(boot.ToolboxURL,{observeTasks:!window.explorerPanes?.child&&!window.toolboxDesktopMedia?.standalone})}catch(e){say('通用设置暂不可用：{error}',true,false,{error:()=>explorerText(e.message)})}}await loadPreferences();initializeExplorerShell();if(typeof initializeExplorerUpgrades==='function')initializeExplorerUpgrades();initializeMediaTools();side();if(!local&&!root){say('当前没有共享目录，请联系这台电脑的使用者');actions();return}initializeTabs();await switchFileTab(activeFileTab,{remember:false});if(preferenceLoadError)say(preferenceLoadError,true);window.dispatchEvent(new Event('hamster-explorer-ready'))}catch(e){if(window.toolboxDesktopMedia?.standalone)window.dispatchEvent(new CustomEvent('hamster-explorer-error',{detail:e}));if(!local&&base==='/'){$('loginPanel').hidden=false;$('app').hidden=true;if(e.status!==401)setExplorerCopy($('loginError'),'共享页面加载失败：{error}',{error:()=>explorerText(e.message)});else if(afterLogin)setExplorerCopy($('loginError'),'登录状态未保存，请允许本站 Cookie 后重试。')}else{$('app').hidden=false;say(e.message,true)}}};
initializeExplorer();

let fileEdit=null,fileCode=null,pendingEditorAction=null,pendingEditorTabs=[],editorTree=null;
let editorTabs=[],editorSavingAll=false,editorTabCounter=0,editorBatchMessage='';
function editorErrorText(message){return message?explorerText(message.label||message,message.values):''}
function editorTabKey(item,itemRoot){const value=item.Path.replace(/\\/g,'/');return itemRoot+'\0'+(boot?.Separator==='\\'?value.toLowerCase():value)}
function editorDirty(){return Boolean(fileEdit&&(fileCode?!fileCode.isClean(fileEdit.saved):$('fileEditorContent').value!==fileEdit.saved))}
function tabDirty(tab){return tab===fileEdit?editorDirty():tab.dirty??tab.text!==tab.saved}
function savingEditor(){return editorSavingAll||editorTabs.some(tab=>tab.busy&&!tab.loading)}
function syncEditorText(){const value=fileCode?fileCode.getText():$('fileEditorContent').value;if($('fileEditorContent').value!==value)$('fileEditorContent').value=value;if(fileEdit)fileEdit.text=value;return value}
function captureEditorTab(){if(!fileEdit)return;syncEditorText();fileEdit.dirty=editorDirty();fileEdit.language=$('fileEditorLanguage').value;fileEdit.session=fileCode?.snapshot()||null;fileEdit.selection=editorSelection();fileEdit.scrollTop=$('fileEditorContent').scrollTop;fileEdit.scrollLeft=$('fileEditorContent').scrollLeft}
function setEditorText(value,history=false){$('fileEditorContent').value=value;fileCode?.setText(value,history);if(fileEdit)fileEdit.text=value}
function editorSelection(){return fileCode?.selection()||{start:$('fileEditorContent').selectionStart,end:$('fileEditorContent').selectionEnd}}
function selectEditorText(start,end){if(fileCode)fileCode.select(start,end);else{$('fileEditorContent').focus();$('fileEditorContent').setSelectionRange(start,end)}updateEditorCursor()}
function replaceEditorText(value){if(fileCode)fileCode.replace(value);else{const input=$('fileEditorContent');input.setRangeText(value,input.selectionStart,input.selectionEnd,'end')}updateFileEditor()}
function setEditorLabel(node,value){if(node.textContent!==value)node.textContent=value}
function setEditorAttribute(node,name,value){value=String(value);if(node.getAttribute(name)!==value)node.setAttribute(name,value)}
function renderEditorTabs(){
 const list=$('fileEditorTabs'),names=new Map();for(const tab of editorTabs)names.set(tab.item.Name,(names.get(tab.item.Name)||0)+1);
 for(const tab of editorTabs){
  if(!tab.ui){
   const wrap=document.createElement('div');wrap.className='file-editor-tab';
   const label=document.createElement('span'),trigger=button('',()=>activateEditorTab(tab));trigger.className='file-editor-tab-open';trigger.setAttribute('role','tab');trigger.setAttribute('aria-controls','fileCodeMount');trigger.dataset.editorTab=tab.id;trigger.append(controlIcon(explorerIconKind(tab.item)),label);
   const marker=document.createElement('span');marker.className='editor-marker';trigger.append(marker);
   const close=button('×',()=>closeEditorTab(tab));close.className='file-editor-tab-close';wrap.append(trigger,close);tab.ui={wrap,trigger,label,marker,close};list.append(wrap);
  }
  const {wrap,trigger,label,close}=tab.ui,active=tab===fileEdit,scope=local?'':(boot?.Roots?.find(entry=>entry.ID===tab.root)?.Name||'共享目录');
  const name=tab.item.Name+(names.get(tab.item.Name)>1?' · '+[scope,editorParentPath(tab.item.Path)].filter(Boolean).join('/'):'');
  wrap.classList.toggle('active',active);
  setEditorLabel(label,name);setEditorLabel(tab.ui.marker,(tabDirty(tab)?'●':'')+(tab.error?' !':''));
  wrap.classList.toggle('has-error',Boolean(tab.error));
  setEditorAttribute(trigger,'aria-selected',active);if(trigger.editorError!==tab.error||trigger.editorPath!==tab.item.Path){trigger.editorError=tab.error;trigger.editorPath=tab.item.Path;explorerCopyAttribute(trigger,'title',tab.error?'{path}\n{error}':'{path}',{path:tab.item.Path,error:()=>editorErrorText(tab.error)})}if(trigger.tabIndex!==(active?0:-1))trigger.tabIndex=active?0:-1;
  explorerCopyAttribute(close,'title','关闭 {name}',{name:tab.item.Name});explorerCopyAttribute(close,'aria-label','关闭文件 {name}',{name});if(close.disabled!==(tab.busy&&!tab.loading))close.disabled=tab.busy&&!tab.loading;
 }
}
function updateEditorCursor(){
 let position;if(fileCode)position=fileCode.cursor();else{const value=$('fileEditorContent').value,at=$('fileEditorContent').selectionStart,prefix=value.slice(0,at);position={line:prefix.split('\n').length,column:at-(prefix.lastIndexOf('\n')+1)+1}}
 setExplorerCopy($('fileEditorCursor'),'行 {line}，列 {column}',{line:position.line,column:position.column});
}
function updateFileEditor(){
 if(fileEdit&&!fileCode)fileEdit.text=$('fileEditorContent').value;
 const dirty=editorDirty(),disabled=!fileEdit||fileEdit.loading||!fileEdit.revision;
 $('fileEditorSave').disabled=disabled||editorSavingAll||Boolean(fileEdit?.busy)||!dirty;$('fileEditorSaveAll').disabled=savingEditor()||!editorTabs.some(tab=>tabDirty(tab)&&!tab.busy&&tab.revision);
 $('fileEditorContent').disabled=disabled;fileCode?.setDisabled(disabled);$('fileEditorComplete').disabled=disabled||!fileCode;
 $('fileEditorClose').disabled=savingEditor();$('fileEditorReload').disabled=!fileEdit||fileEdit.busy;
 for(const id of ['fileEditorKeep','fileEditorSaveContinue','fileEditorDiscardConfirm'])$(id).disabled=savingEditor();
 $('fileEditorStatus').classList.toggle('dirty',dirty);
 const state=fileEdit?.busy?'正在处理…':dirty?'未保存':fileEdit?.savedAt?'已保存 · {time}':'已载入';setExplorerCopy($('fileEditorStatus'),state,{time:fileEdit?.savedAt});
 setEditorLabel($('fileEditorName'),fileEdit?.item.Name||'');setEditorLabel($('fileEditorPath'),fileEdit?.item.Path||'');setEditorAttribute($('fileEditorPath'),'title',fileEdit?.item.Path||'');
 setEditorLabel($('fileEditorFormat'),fileEdit?.format||'');explorerCopyAttribute($('fileEditorFormat'),'title',fileEdit?.backup?'备份位置：{path}':'',{path:fileEdit?.backup});
 const message=fileEdit?.error||'';setExplorerCopy($('fileEditorError'),message.label||message,message.values);setExplorerCopy($('fileEditorBatchStatus'),editorBatchMessage.label||editorBatchMessage,editorBatchMessage.values);
 renderEditorTabs();updateEditorCursor();updateEditorDock();
}
function ensureEditorView(name){
 if(fileCode||!window.hamsterCodeEditor)return;
 try{fileCode=window.hamsterCodeEditor.mount({parent:$('fileCodeMount'),source:$('fileEditorContent'),name,syncSource:false,themeMode:$('fileEditorTheme').value,indentSize:Number($('fileEditorIndent').value),nonce:document.querySelector('meta[name="file-editor-nonce"]')?.content,onChange:updateFileEditor,onSelection:updateEditorCursor,onSave:saveFileEditor,onSaveAll:saveAllFileEditors,onSearch:openEditorSearch})}catch{if(fileEdit)fileEdit.error='代码编辑器未能启动，当前使用纯文本模式。'}
}
function activateEditorTab(tab){
 if(!editorTabs.includes(tab))return;captureEditorTab();fileEdit=tab;
 $('fileEditorContent').value=tab.text;$('fileEditorLanguage').value=tab.language||'auto';ensureEditorView(tab.item.Name);
 if(fileCode){if(tab.session)fileCode.restore(tab.session);else fileCode.reset(tab.text,tab.item.Name,tab.language||'auto');fileCode.setTheme($('fileEditorTheme').value);fileCode.setIndent($('fileEditorIndent').value)}
 else{const selection=tab.selection||{start:0,end:0};$('fileEditorContent').setSelectionRange(selection.start,selection.end);$('fileEditorContent').scrollTop=tab.scrollTop||0;$('fileEditorContent').scrollLeft=tab.scrollLeft||0}
 if(editorTree&&editorTree.root!==tab.root)initializeEditorTree(tab.item);
 if(editorTreeOverlays())setEditorTreeVisible(false);
 updateFileEditor();markEditorTreeSelection();revealEditorTab();fileCode?.resize();
}
async function readEditorTab(tab){
 tab.controller?.abort();const controller=new AbortController();tab.controller=controller;tab.busy=true;tab.loading=true;tab.error='';if(tab===fileEdit)updateFileEditor();
 try{
  const data=await api('text-open',{Path:tab.item.Path},tab.root,controller.signal);
  if(!editorTabs.includes(tab)||tab.controller!==controller)return;
  tab.revision=data.Revision;tab.saved=data.Text;tab.text=data.Text;tab.dirty=false;tab.session=null;tab.selection={start:0,end:0};tab.savedAt='';tab.backup='';tab.format=data.Encoding+(data.BOM?' · BOM':'')+' · '+data.Newline;
  if(tab===fileEdit){$('fileEditorContent').value=data.Text;if(fileCode)fileCode.reset(data.Text,tab.item.Name,tab.language||'auto')}
 }catch(error){if(editorTabs.includes(tab)&&tab.controller===controller&&error.name!=='AbortError')tab.error=error.message}
 finally{if(editorTabs.includes(tab)&&tab.controller===controller){tab.busy=false;tab.loading=false;updateFileEditor()}}
}
async function openTextEditor(item,keepTree=false,itemRoot=root){
 if(!(local||boot?.Roots?.find(entry=>entry.ID===itemRoot)?.Writable)||!item||item.Dir)return;
 if($('viewer').open)$('viewer').close();restoreEditorWindow();
 const key=editorTabKey(item,itemRoot),existing=editorTabs.find(tab=>tab.key===key);
 if(existing){activateEditorTab(existing);if(fileCode)fileCode.view.focus();else $('fileEditorContent').focus({preventScroll:true});return existing.pending}
 const first=!$('fileEditor').open;
 if(!first&&!$('fileEditor').contains(document.activeElement))$('fileEditorTitlebar').focus({preventScroll:true});
 if(first){editorBatchMessage='';try{const font=localStorage.getItem('hamster.files.editor.font');if(['14','16','18','20'].includes(font))$('fileEditorFont').value=font;const indent=localStorage.getItem('hamster.files.editor.indent');if(['2','4'].includes(indent))$('fileEditorIndent').value=indent;const theme=localStorage.getItem('hamster.files.editor.theme');if(['light','dark'].includes(theme))$('fileEditorTheme').value=theme}catch{}$('fileEditor').dataset.editorTheme=$('fileEditorTheme').value;$('fileEditor').style.setProperty('--editor-font',$('fileEditorFont').value+'px');$('fileEditor').classList.add('editor-expanded');setExplorerCopy($('fileEditorFullscreen'),'还原');$('fileEditor').showModal()}
 const tab={id:'edit-'+(++editorTabCounter),key,item:{...item},root:itemRoot,text:'',saved:'',busy:true,loading:true,revision:'',error:'',format:'',language:'auto'};editorTabs.push(tab);activateEditorTab(tab);
 if(first||!editorTree)initializeEditorTree(item);resizeFileEditor();
 tab.pending=readEditorTab(tab);await tab.pending;
 if(tab.revision)explorerHomePage.visit(item);
 if(tab===fileEdit&&tab.revision&&document.activeElement===$('fileEditorTitlebar')&&!editorTreeOverlays()){
  if(fileCode)fileCode.view.focus();else $('fileEditorContent').focus({preventScroll:true});
 }
}
async function saveEditorTab(tab){
 if(tab===fileEdit)captureEditorTab();if(!editorTabs.includes(tab)||tab.busy||!tab.revision||!tabDirty(tab))return !tabDirty(tab);
 const value=tab.text;tab.busy=true;tab.error='';updateFileEditor();
 try{
  const data=await api('text-save',{Path:tab.item.Path,Revision:tab.revision,Text:value},tab.root);
  scheduleDriveSpace();
  if(!editorTabs.includes(tab))return false;
  tab.revision=data.Revision;tab.saved=value;tab.dirty=tab.text!==value;tab.savedAt=new Date().toLocaleTimeString();tab.backup=data.Backup||'';tab.format=data.Encoding+(data.BOM?' · BOM':'')+' · '+data.Newline;
  return true;
 }catch(error){if(editorTabs.includes(tab))tab.error={label:'{error}；当前编辑内容仍保留，可复制后重新读取对比。',values:{error:()=>explorerText(error.message)}};return false}
 finally{if(editorTabs.includes(tab)){tab.busy=false;updateFileEditor()}}
}
async function refreshEditorListing(){try{await navigate(path,{remember:false,force:true,reuseFolderSizes:true,page:offset})}catch{editorBatchMessage='文件已保存；目录刷新失败，可稍后刷新。';updateFileEditor()}}
async function saveFileEditor(){const tab=fileEdit;if(!tab||editorSavingAll)return false;const result=await saveEditorTab(tab);if(result)await refreshEditorListing();return result}
async function saveAllFileEditors(){
 if(savingEditor())return false;captureEditorTab();editorSavingAll=true;editorBatchMessage='正在保存全部文件…';updateFileEditor();let saved=0,failed=0;
 try{for(const tab of [...editorTabs])if(tabDirty(tab)){if(await saveEditorTab(tab))saved++;else failed++}}
 finally{editorSavingAll=false;const remaining=editorTabs.filter(tabDirty).length;editorBatchMessage={label:'已保存 {count} 个{remaining}{failed}',values:{count:saved,remaining:()=>remaining?explorerText('；{count} 个仍未保存',{count:remaining}):'',failed:()=>failed?explorerText('（{count} 个保存失败）',{count:failed}):''}};updateFileEditor()}
 if(saved)await refreshEditorListing();return !editorTabs.some(tab=>tabDirty(tab)||tab.busy&&!tab.loading);
}
function removeEditorTab(tab){
 if(tab.busy&&!tab.loading)return;const index=editorTabs.indexOf(tab);if(index<0)return;
 tab.controller?.abort();const active=tab===fileEdit;if(active){captureEditorTab();fileEdit=null}editorTabs.splice(index,1);tab.ui?.wrap.remove();tab.ui=null;tab.session=null;tab.text='';tab.saved='';
 if(!editorTabs.length){$('fileEditor').close();return}
 if(active)activateEditorTab(editorTabs[Math.min(index,editorTabs.length-1)]);else updateFileEditor();
}
function showEditorDecision(action,tabs,description,values){pendingEditorAction=action;pendingEditorTabs=tabs;setExplorerCopy($('fileEditorDiscardMessage'),description||'有未保存的修改。',values);setExplorerCopy($('fileEditorSaveContinue'),'保存后继续');setExplorerCopy($('fileEditorDiscardConfirm'),'放弃修改并继续');if(!$('fileEditorDiscard').open)$('fileEditorDiscard').showModal()}
function closeEditorTab(tab){if(tab.busy&&!tab.loading)return;captureEditorTab();if(tabDirty(tab))showEditorDecision(()=>removeEditorTab(tab),[tab],'关闭 {name} 前，请先保存或确认放弃此文件的修改。',{name:tab.item.Name});else removeEditorTab(tab)}
function closeFileEditor(){if(savingEditor())return;captureEditorTab();const dirty=editorTabs.filter(tabDirty);if(dirty.length)showEditorDecision(()=>$('fileEditor').close(),dirty,'有 {count} 个文件未保存，关闭编辑器将丢弃这些修改。',{count:dirty.length});else $('fileEditor').close()}
function reloadEditorFile(){const tab=fileEdit;if(!tab||tab.busy)return;captureEditorTab();const load=()=>readEditorTab(tab);if(tabDirty(tab))showEditorDecision(load,[tab],'重新读取 {name} 会替换当前草稿。',{name:tab.item.Name});else load()}
function findInFileEditor(){syncEditorText();const input=$('fileEditorContent'),term=$('fileEditorFind').value;if(!term||!fileEdit)return false;let index=input.value.indexOf(term,editorSelection().end);if(index<0)index=input.value.indexOf(term);if(index<0){fileEdit.error='没有找到匹配文字';updateFileEditor();return false}fileEdit.error='';setExplorerCopy($('fileEditorError'),'');selectEditorText(index,index+term.length);return true}
function openEditorSearch(){ $('fileEditorSettings').open=false;if(editorTreeOverlays())setEditorTreeVisible(false);$('fileEditorSearchPanel').hidden=false;$('fileEditorSearchToggle').setAttribute('aria-expanded','true');resizeFileEditor();$('fileEditorFind').focus() }
function closeEditorSearch(){ $('fileEditorSearchPanel').hidden=true;$('fileEditorSearchToggle').setAttribute('aria-expanded','false');resizeFileEditor() }
$('fileEditorContent').oninput=updateFileEditor;$('fileEditorContent').addEventListener('keyup',updateEditorCursor);$('fileEditorContent').addEventListener('click',updateEditorCursor);
$('fileEditorSave').onclick=saveFileEditor;$('fileEditorSaveAll').onclick=saveAllFileEditors;$('fileEditorClose').onclick=closeFileEditor;$('fileEditorReload').onclick=reloadEditorFile;
$('fileEditor').addEventListener('cancel',event=>{event.preventDefault();closeFileEditor()});
function disposeFileEditorWorkspace(){disposeEditorWindow();for(const tab of editorTabs){tab.controller?.abort();tab.ui=null;tab.session=null;tab.text='';tab.saved=''}editorTabs=[];fileEdit=null;fileCode?.destroy();fileCode=null;disposeEditorTree();pendingEditorAction=null;pendingEditorTabs=[];editorBatchMessage='';$('fileEditorContent').value='';$('fileEditorFind').value='';$('fileEditorReplacement').value='';$('fileEditorTabs').replaceChildren();$('fileEditorFormat').title='';$('fileEditor').classList.remove('editor-expanded');closeEditorSearch()}
$('fileEditor').addEventListener('close',()=>{if(editorSuspendedCloses){editorSuspendedCloses--;return}disposeFileEditorWorkspace()});
$('fileEditorKeep').onclick=()=>{pendingEditorAction=null;pendingEditorTabs=[];$('fileEditorDiscard').close()};
$('fileEditorDiscard').addEventListener('cancel',event=>{if(savingEditor())event.preventDefault()});
$('fileEditorSaveContinue').onclick=async()=>{if(!pendingEditorAction||savingEditor())return;const action=pendingEditorAction,targets=[...pendingEditorTabs];for(const tab of targets)if(!await saveEditorTab(tab)){setExplorerCopy($('fileEditorDiscardMessage'),'未能保存 {name}，草稿仍保留。{error}',{name:tab.item.Name,error:()=>editorErrorText(tab.error)});return}if(targets.some(tabDirty))return;pendingEditorAction=null;pendingEditorTabs=[];$('fileEditorDiscard').close();action()};
$('fileEditorDiscardConfirm').onclick=()=>{if(savingEditor())return;const action=pendingEditorAction;pendingEditorAction=null;pendingEditorTabs=[];$('fileEditorDiscard').close();if(action)action();else $('fileEditor').close()};
$('fileEditorFindNext').onclick=findInFileEditor;$('fileEditorFind').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();findInFileEditor()}};
$('fileEditorSearchToggle').onclick=()=>{$('fileEditorSearchPanel').hidden?openEditorSearch():closeEditorSearch()};$('fileEditorSearchClose').onclick=closeEditorSearch;
$('fileEditorReplace').onclick=()=>{if(!fileEdit||fileEdit.loading||!fileEdit.revision)return;syncEditorText();const input=$('fileEditorContent'),term=$('fileEditorFind').value;if(!term)return;const selection=editorSelection();if(input.value.slice(selection.start,selection.end)!==term&&!findInFileEditor())return;replaceEditorText($('fileEditorReplacement').value)};
$('fileEditorReplaceAll').onclick=()=>{if(!fileEdit||fileEdit.loading||!fileEdit.revision)return;const term=$('fileEditorFind').value;if(!term)return;setEditorText(syncEditorText().split(term).join($('fileEditorReplacement').value),true);updateFileEditor()};
$('fileEditorFont').onchange=()=>{$('fileEditor').style.setProperty('--editor-font',$('fileEditorFont').value+'px');fileCode?.resize();try{localStorage.setItem('hamster.files.editor.font',$('fileEditorFont').value)}catch{}};
$('fileEditorComplete').onclick=()=>fileCode?.complete();
$('fileEditorIndent').onchange=()=>{fileCode?.setIndent($('fileEditorIndent').value);try{localStorage.setItem('hamster.files.editor.indent',$('fileEditorIndent').value)}catch{}};
$('fileEditorLanguage').onchange=()=>{if(fileEdit)fileEdit.language=$('fileEditorLanguage').value;fileCode?.setLanguage($('fileEditorLanguage').value)};
$('fileEditorTheme').onchange=()=>{$('fileEditor').dataset.editorTheme=$('fileEditorTheme').value;fileCode?.setTheme($('fileEditorTheme').value);try{localStorage.setItem('hamster.files.editor.theme',$('fileEditorTheme').value)}catch{}};
$('fileEditorFullscreen').onclick=toggleEditorMaximize;
$('fileEditor').addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();event.shiftKey?saveAllFileEditors():saveFileEditor()}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();openEditorSearch()}if(event.key==='Tab'&&event.target===$('fileEditorContent')&&!event.shiftKey&&fileEdit?.revision&&!fileEdit.loading){event.preventDefault();event.target.setRangeText(' '.repeat(Number($('fileEditorIndent').value)),event.target.selectionStart,event.target.selectionEnd,'end');updateFileEditor()}});
$('fileEditorTabs').addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;const index=editorTabs.indexOf(fileEdit);let next=event.key==='Home'?0:event.key==='End'?editorTabs.length-1:(index+(event.key==='ArrowLeft'?-1:1)+editorTabs.length)%editorTabs.length;event.preventDefault();activateEditorTab(editorTabs[next]);$('fileEditorTabs').querySelector('[aria-selected=true]')?.focus()});
window.hamsterRemoteLogoutBlocker=()=>editorTabs.some(tabDirty)||savingEditor()?'unsaved':null;
window.hamsterUpdateBlocker=()=>transferBusy()||!!window.hamsterRemoteLogoutBlocker();
window.addEventListener('beforeunload',event=>{if(transferBusy()||editorTabs.some(tabDirty)||savingEditor()){event.preventDefault();event.returnValue=''}});
function resizeFileEditor(){resizeEditorWindow()}
window.visualViewport?.addEventListener('resize',resizeFileEditor);window.visualViewport?.addEventListener('scroll',resizeFileEditor);window.addEventListener('resize',resizeFileEditor);

function editorParentPath(value){const index=local&&boot?.Separator==='/'?value.lastIndexOf('/'):Math.max(value.lastIndexOf('/'),value.lastIndexOf('\\'));if(index<0)return '';let parent=value.slice(0,index);if(local&&/^[a-z]:$/i.test(parent))parent+='\\';if(local&&!parent&&value.startsWith('/'))parent='/';return parent}
function disposeEditorTree(){if(editorTree)for(const controller of editorTree.controllers)controller.abort();editorTree=null;$('fileEditorTree').replaceChildren()}
function markEditorTreeSelection(){for(const row of $('fileEditorTree').querySelectorAll('[data-file-path]')){const active=Boolean(fileEdit&&sameBrowserPath(row.dataset.filePath,fileEdit.item.Path));row.classList.toggle('active',active);row.setAttribute('aria-current',active?'true':'false')}}
function requestEditorFile(item){return openTextEditor(item,true,editorTree?.root||root)}
function initializeEditorTree(item){
 const initial=editorParentPath(item.Path);loadEditorRoot(initial);
 setEditorTreeVisible(!editorTreeOverlays());
}
function loadEditorRoot(folder){
 if(!fileEdit)return;const shareRoot=fileEdit.root;disposeEditorTree();
 editorTree={root:shareRoot,folder,controllers:new Set()};
 $('fileEditorDirectory').textContent=folder.split(/[\\/]/).filter(Boolean).at(-1)||'共享目录';$('fileEditorDirectory').title=folder||'共享目录';$('fileEditorTreeUp').disabled=true;
 loadEditorDirectory(editorTree,$('fileEditorTree'),folder,0,true);
}
async function loadEditorDirectory(tree,container,folder,offset=0,isRoot=false){
 if(editorTree!==tree)return;
 const controller=new AbortController();tree.controllers.add(controller);
 const pending=document.createElement('p');pending.className='file-tree-message';setExplorerCopy(pending,'正在读取…');container.append(pending);
 try{
  const data=await api('list',{Path:folder,Offset:offset,PageSize:200,Sort:'name',Order:'asc'},tree.root,controller.signal);
  if(editorTree!==tree||!$('fileEditor').open)return;
  if(isRoot){tree.parent=data.Parent;$('fileEditorTreeUp').disabled=local?!data.Parent:!folder}
  for(const item of data.Entries||[]){
   if(item.Kind==='drive')continue;
   if(item.Dir){
    const details=document.createElement('details'),summary=document.createElement('summary'),children=document.createElement('div');details.className='file-tree-folder';children.className='file-tree-children';const label=document.createElement('span');label.textContent=item.Name;summary.append(controlIcon('folder'),label);summary.title=item.Name;details.append(summary,children);let loaded=false;
    details.addEventListener('toggle',()=>{if(details.open&&!loaded){loaded=true;loadEditorDirectory(tree,children,item.Path)}});container.append(details);
   }else{
    const editable=['text','file'].includes(item.Kind),row=button(item.Name,()=>requestEditorFile(item));row.className='file-tree-file';row.dataset.filePath=item.Path;if(!editable)explorerCopyAttribute(row,'title','此类型不能作为文本编辑');row.disabled=!editable;const label=document.createElement('span');label.textContent=item.Name;row.replaceChildren(controlIcon(explorerIconKind(item)),label);if(editable)row.title=item.Name;container.append(row);
   }
  }
  const next=offset+200;
  if(next<data.Total&&next>offset){const more=explorerAction('加载更多（{count} / {total}）',()=>{more.remove();loadEditorDirectory(tree,container,folder,next,isRoot)},null,{count:next,total:data.Total});more.className='file-tree-more';container.append(more)}
  if(!offset&&!data.Entries?.length){setExplorerCopy(pending,'此目录为空');return}
  markEditorTreeSelection();
 }catch(error){if(editorTree===tree&&error.name!=='AbortError'){setExplorerCopy(pending,'读取失败：{error}',{error:()=>explorerText(error.message)});const retry=explorerAction('重试',()=>{pending.remove();retry.remove();loadEditorDirectory(tree,container,folder,offset,isRoot)});retry.className='file-tree-more';container.append(retry);return}}
 finally{tree.controllers.delete(controller)}
 pending.remove();
}
$('fileEditorTreeToggle').onclick=()=>setEditorTreeVisible(!$('fileEditor').classList.contains('tree-visible'));
$('fileEditorTreeRefresh').onclick=()=>{if(editorTree)loadEditorRoot(editorTree.folder)};
$('fileEditorTreeUp').onclick=()=>{if(editorTree&&!$('fileEditorTreeUp').disabled)loadEditorRoot(editorTree.parent)};
if(window.hamsterDesktop){
 window.toolboxDesktopWorkspace={
  capture(){
   if(!canUseNativePrograms()||!activeFileTab)return null;rememberTab();
   return{tabs:{version:1,active:activeFileTab,tabs:fileTabs.map(workspaceTab)},editorPaths:editorTabs.map(tab=>tab.item.Path),activeEditorPath:fileEdit?.item.Path||'',editorOpen:$('fileEditor').open};
  },
  async restore(saved){
   if(!canUseNativePrograms()||!saved?.editorOpen||!Array.isArray(saved.editorPaths))return;
   for(const file of saved.editorPaths){await openTextEditor({Path:file,Name:file.split(/[\\/]/).pop(),Dir:false},false,'')}
   const active=editorTabs.find(tab=>tab.item.Path===saved.activeEditorPath);if(active)activateEditorTab(active);
  }
 };
 const desktopWorkspaceChanged=()=>window.dispatchEvent(new Event('hamster-desktop-workspace'));
 const desktopWorkspaceObserver=new MutationObserver(desktopWorkspaceChanged);
 desktopWorkspaceObserver.observe($('fileEditorTabs'),{childList:true});desktopWorkspaceObserver.observe($('fileEditor'),{attributes:true,attributeFilter:['open']});
 window.addEventListener('hamster-desktop-background',()=>{stopVideoHover();stopViewerImagePrefetch()});
 window.addEventListener('hamster-desktop-drop',async event=>{
  if(!canUseNativePrograms()||!writable()||!path||loading||mutating){say('请先打开可以写入的本机目标目录，再拖入文件。',true);return}
  const target=path,requestRoot=root,items=event.detail?.items||[];if(!items.length)return;
  let action='copy';
  const accepted=await new Promise(resolve=>{
   const dialog=document.createElement('dialog');dialog.className='transfer-conflict-dialog explorer-dialog';explorerCopyAttribute(dialog,'aria-label','拖入本地文件');
   const title=document.createElement('h2');setExplorerCopy(title,'将 {count} 项放入当前目录',{count:items.length});const destination=document.createElement('p');destination.textContent=target;
   const label=document.createElement('label');setExplorerCopy(label,'处理方式');const select=document.createElement('select');select.id='desktopDropAction';for(const [value,caption]of [['copy','复制（保留原文件）'],['move','移动（完成后移走原文件）']]){const option=new Option('',value);setExplorerCopy(option,caption);select.append(option)}select.value=event.detail.shiftKey?'move':'copy';label.append(select);
   const hint=document.createElement('p');setExplorerCopy(hint,'同名项目会单独询问；移动支持跨磁盘，校验成功后才删除源文件。');
   let confirmed=false;const controls=document.createElement('div');controls.className='dialog-actions';controls.append(explorerAction('取消',()=>dialog.close()),explorerAction('确认',()=>{confirmed=true;action=select.value;dialog.close()},'primary'));
   dialog.append(title,destination,label,hint,controls);dialog.addEventListener('close',()=>{dialog.remove();resolve(confirmed)},{once:true});document.body.append(dialog);dialog.showModal();
  });
  if(!accepted)return;if(path!==target||root!==requestRoot||loading||mutating){say('目标目录已变化，请重新拖入文件。',true);return}
  try{
   const token=new URL(boot.ToolboxURL,location.href).searchParams.get('session');const response=await fetch('/api/desktop-client',{method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':token},body:JSON.stringify({Action:'drop-items',Paths:items.map(item=>item.Path)})});
   if(!response.ok)throw Error((await response.text()).trim());const prepared=await response.json();
   if(path!==target||root!==requestRoot||loading||mutating)throw Error('目标目录已变化，请重新拖入文件。');
   await transferResources(prepared,target,action,requestRoot);
  }catch(error){say('拖入失败：{error}',true,false,{error:()=>explorerText(error.message)})}
 });
}
