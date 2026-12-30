'use strict';

// Navigation controls and menus share the same actions and permission checks as the toolbar.
let contextReturnFocus=null,contextSubmenu=null,shellInitialized=false;
let openWithItem=null,nativeFileOpening=false;
let shortcutRevision=0,shortcutAbort=null;
let propertyRevision=0,propertyAbort=null,propertySizeAbort=null;
function cancelPropertyReads(){
  propertyRevision++;
  propertyAbort?.abort();propertyAbort=null;
  propertySizeAbort?.abort();propertySizeAbort=null;
}
function openPropertyPanel(){
  const dialog=$('propertiesDialog');
  // A panel holds the original targets even if the directory selection
  // changes. Never replace those targets in the middle of a batch write.
  if($('propertiesClose').disabled)return false;
  cancelPropertyReads();
  $('propertiesList').replaceChildren();
  setExplorerCopy($('propertiesError'),'');setExplorerCopy($('propertiesStatus'),'');
  dialog.querySelector('.properties-body').scrollTop=0;
  if(!dialog.open){
    dialog.style.removeProperty('--prop-x');dialog.style.removeProperty('--prop-y');
    dialog.show();
  }else $('propertiesClose').focus({preventScroll:true});
  return true;
}
function dismissProperties(event){
  if(event.key!=='Escape'||event.isComposing||event.defaultPrevented||!$('propertiesDialog').open)return false;
  event.preventDefault();
  if(!event.repeat)$('propertiesClose').click();
  return true;
}
function initializePropertyPanel(){
  const dialog=$('propertiesDialog'),heading=dialog.querySelector('.dialog-heading');
  $('propertiesClose').onclick=()=>dialog.close();
  dialog.addEventListener('cancel',event=>{if($('propertiesClose').disabled)event.preventDefault()});
  // Native close events are queued. A newer panel may already be open.
  dialog.addEventListener('close',()=>{if(!dialog.open)cancelPropertyReads()});
  dialog.addEventListener('keydown',event=>{event.stopPropagation();dismissProperties(event)});
  heading.addEventListener('pointerdown',event=>{
    if(event.button!==0||!event.isPrimary||event.target.closest('button'))return;
    event.preventDefault();
    $('propertiesClose').focus({preventScroll:true});
    const {pointerId,clientX,clientY}=event;
    const offset=new DOMMatrixReadOnly(getComputedStyle(dialog).transform);
    heading.setPointerCapture(pointerId);
    const move=e=>{
      if(e.pointerId!==pointerId)return;
      dialog.style.setProperty('--prop-x',(offset.e+e.clientX-clientX)+'px');
      dialog.style.setProperty('--prop-y',(offset.f+e.clientY-clientY)+'px');
    };
    heading.addEventListener('pointermove',move);
    heading.addEventListener('lostpointercapture',()=>heading.removeEventListener('pointermove',move),{once:true});
  });
}
function setPropertyIdentity(item){
  $('propertiesIcon').replaceChildren(explorerIcon(explorerIconKind(item)));
  $('propertiesName').textContent=item.Name||item.Path;
  const copy=$('propertiesCopy');
  copy.hidden=!item.Path;
  copy.onclick=copy.hidden?null:()=>copyResourcePath(item.Path);
  explorerHint(copy,local?'复制完整路径':'复制共享内路径');
  // The same dialog also shows Recycle Bin items. Never reuse a previous target.
  $('propertiesNative').hidden=true;
  $('propertyAttributes').hidden=true;
  $('propertyReadOnly').onchange=$('propertyHidden').onchange=null;
  for(const button of [$('windowsProperties'),$('windowsPermissions')]){
    button.onclick=null;button.disabled=false;
  }
}
function enablePropertySheets(item,revision){
  if(!windowsShellEnabled()||!item.Version||item.Network||!explorerDriveRoot(item.Path))return;
  const target={Path:item.Path,Version:item.Version};
  $('propertiesNative').hidden=false;
  for(const [id,action] of [['windowsProperties','properties'],['windowsPermissions','permissions']]){
    const button=$(id);
    button.onclick=async()=>{
      if(revision!==propertyRevision||!$('propertiesDialog').open||button.disabled)return;
      button.disabled=true;
      setExplorerCopy($('propertiesError'),'');
      try{await api('explorer-shell',{Action:action,Items:[target]})}
      catch(error){
        if(revision===propertyRevision)setExplorerCopy($('propertiesError'),error.message);
      }finally{if(revision===propertyRevision)button.disabled=false}
    };
  }
}
function canEditFileAttributes(item){
  return windowsShellEnabled()&&!!item.Version&&!item.Network&&!item.Locked&&
    item.Kind!=='drive'&&item.Kind!=='network-share'&&!!explorerDriveRoot(item.Path)&&item.Path.length>3;
}
function showSelectionProperties(items){
  if(items.length===1)return showResourceProperties(items[0]);
  if(items.length>1&&items.every(canEditFileAttributes))showResourceProperties(items[0],items);
}
function syncAttributeChanges(changed){
  for(const [item,state] of changed){
    forgetExplorerColumns(item);
    const meta=item.SortMetadata;
    if(meta?.Attributes!=null)meta.Attributes=(meta.Attributes&~3)|(state.ReadOnly?1:0)|(state.Hidden?2:0);
  }
  for(const {card} of selectionCards){
    const item=card.explorerEntry,state=changed.get(item);
    if(!state)continue;
    if(item===detailsItem&&detailsMetadata){
      Object.assign(detailsMetadata,state);updateExplorerDetailFields(item);
    }
    const flags=card.columnDetails?.Attributes??item.SortMetadata?.Attributes;
    if(flags==null)continue;
    const Attributes=(flags&~3)|(state.ReadOnly?1:0)|(state.Hidden?2:0);
    card.columnDetails={...item.SortMetadata,...card.columnDetails,Attributes};
    const cell=card.querySelector('[data-list-column="attributes"]');
    if(cell)updateColumnCell(card,cell,'attributes');
  }
  // Reconcile hidden items and sort order without changing the panel's targets.
  scheduleLiveDirectory(true);
}
function editFileAttributes(items,revision,signal,initial){
  const dialog=$('propertiesDialog'),panel=$('propertyAttributes'),status=$('propertyAttributeStatus');
  const controls=[['ReadOnly',$('propertyReadOnly')],['Hidden',$('propertyHidden')]];
  const states=initial?[initial]:new Array(items.length).fill(null);
  const current=()=>dialog.open&&revision===propertyRevision;
  const targets=items.map(({Path,Version})=>({Path,Version}));
  panel.hidden=false;
  $('propertyFolderNote').hidden=!items.some(item=>item.Dir);
  $('propertyFailures').hidden=true;$('propertyFailures').open=false;
  setExplorerCopy(status,'');
  function render(busy){
    const known=states.filter(Boolean);
    for(const [key,box] of controls){
      const count=known.filter(state=>state[key]).length;
      box.checked=count>0&&count===known.length;
      box.indeterminate=count>0&&count<known.length;
      box.disabled=busy||!known.length;
      box.parentElement.querySelector('small').textContent=items.length>1?count+' / '+known.length:'';
    }
  }
  async function request(attribute,value){
    const writing=!!attribute,changed=new Map(),failures=[];
    render(true);
    if(writing){
      // Do not dismiss a batch halfway through a write or race the native sheet.
      $('propertiesClose').disabled=true;
      $('propertiesNative').inert=true;
    }
    $('propertyFailures').hidden=true;$('propertyFailures').querySelector('ul').replaceChildren();
    try{
      for(let start=0;start<targets.length;start+=256){
        const batch=targets.slice(start,start+256);
        setExplorerCopy(status,writing?'正在修改属性… {done} / {total}':'正在读取属性…',{done:start,total:targets.length});
        let results;
        try{
          results=await api('attributes',{Items:batch,...(writing&&{Attribute:attribute,Value:value})},'',signal);
          if(!Array.isArray(results)||results.length!==batch.length)throw Error(explorerText('系统操作未完成'));
        }catch(error){
          if(current()){
            const message=writing?explorerText('已修改 {count} 项',{count:changed.size})+' · ':'';
            setExplorerCopy(status,'{error}',{error:message+error.message});
          }
          return;
        }
        if(!current())return;
        results.forEach((result,i)=>{
          const index=start+i,item=items[index];
          if(result.Error){
            // A rejected snapshot no longer represents a known checkbox state.
            states[index]=null;failures.push({item,error:result.Error});return;
          }
          states[index]=result;
          if(writing)changed.set(item,result);
        });
      }
      if(failures.length){
        const details=$('propertyFailures');
        details.hidden=false;
        setExplorerCopy(details.querySelector('summary'),'失败 {count} 项',{count:failures.length});
        details.querySelector('ul').replaceChildren(...failures.map(({item,error})=>{
          const row=document.createElement('li');row.textContent=item.Name+' · '+explorerText(error);return row;
        }));
      }
      setExplorerCopy(status,writing?'已修改 {count} 项':'',{count:changed.size});
    }finally{
      if(current()){
        $('propertiesClose').disabled=false;$('propertiesNative').inert=false;
        render(false);
      }
      if(changed.size)syncAttributeChanges(changed);
    }
  }
  for(const [key,box] of controls)box.onchange=()=>request(key,box.checked);
  if(initial)render(false);else request();
}
function showBatchProperties(items,list){
  const dirs=items.filter(item=>item.Dir).length;
  $('propertiesIcon').replaceChildren(controlIcon('copy'));
  $('propertiesName').textContent=explorerText('已选 {count} 项',{count:items.length});
  $('propertiesCopy').hidden=true;
  const fields=[['项目数',directoryCountText({Directories:dirs,Files:items.length-dirs})]];
  if(!dirs)fields.push(['大小',bytes(items.reduce((size,item)=>size+item.Size,0))]);
  fields.push(['名称',items.slice(0,3).map(item=>item.Name).join('、')+(items.length>3?'…':'')]);
  for(const [label,value] of fields){
    const term=document.createElement('dt'),description=document.createElement('dd');
    setExplorerCopy(term,label);description.textContent=value;list.append(term,description);
  }
}
async function showResourceProperties(item={Path:path,Name:path.split(/[\\/]/).filter(Boolean).pop()||'根目录'},batch=null){
  if(!openPropertyPanel())return;
  if(listingDirectorySizeJob?.auto){cancelListingDirectorySize();scheduleDirectorySizes()}
  const controller=new AbortController(),revision=propertyRevision,propertyRoot=root;propertyAbort=controller;
  setPropertyIdentity(item);if(!batch)enablePropertySheets(item,revision);
  const dialog=$('propertiesDialog'),list=$('propertiesList');setExplorerCopy($('propertiesStatus'),'正在读取属性…');
  if(batch){
    setExplorerCopy($('propertiesStatus'),'');showBatchProperties(batch,list);
    editFileAttributes(batch,revision,controller.signal);return;
  }
  try{const data=await api('properties',{Path:item.Path,Version:item.Version||'',...(item.Dir!==false&&item.Kind!=='drive'&&item.Kind!=='network-share'&&{IncludeContents:true,HideHidden:!showHidden})},root,controller.signal);if(revision!==propertyRevision||!dialog.open)return;
    if(data.NativeVersion)enablePropertySheets({...item,Version:data.NativeVersion},revision);
    $('propertiesIcon').replaceChildren(explorerIcon(explorerIconKind({...data,Kind:item.Kind||data.Kind})));
    $('propertiesName').textContent=item.Kind==='drive'?item.Name:data.Name||item.Name;
    const type=item.Kind==='drive'?'驱动器':data.Dir?'文件夹':({image:'图片',video:'视频',audio:'音频',text:'文本',pdf:'PDF 文档',shortcut:'Windows 快捷方式'}[data.Kind]||'文件');
    const fields=[['类型',type],['位置',local?data.Path:(boot.Roots.find(x=>x.ID===propertyRoot)?.Name||'共享目录')+(data.Path?'/'+data.Path:'')],['大小',data.Dir?'未统计':'{size}（{bytes} 字节）'],['修改时间',formatExplorerDate(data.Modified)]];
    const fileTotal=data.Dir?document.createElement('span'):null;
    if(data.Dir){
      setFolderFileTotal(fileTotal,null);
      fields.splice(3,0,['文件总数（含子目录）',fileTotal]);
      if(data.Count)fields.splice(3,0,['项目数',directoryCountText(data.Count)]);
    }
    if(data.Created)fields.push(['创建时间',formatExplorerDate(data.Created)]);if(data.Accessed)fields.push(['访问时间',formatExplorerDate(data.Accessed)]);
    if(data.Width>0&&data.Height>0)fields.push(['分辨率','{width} × {height} 像素']);
    if(data.Kind==='video'||data.Kind==='audio')fields.push(['时长',data.Duration>0?mediaTime(data.Duration):'未知']);
    if(data.ImageFormat)fields.push(['图片编码',data.ImageFormat.toUpperCase()]);
    if(data.VideoCodec)fields.push(['视频编码',data.VideoCodec]);if(data.AudioCodec)fields.push(['音频编码',data.AudioCodec]);if(data.Container)fields.push(['封装格式',data.Container]);
    const target=data.NativeVersion?{...item,Dir:data.Dir,Version:data.NativeVersion}:item;
    if(canEditFileAttributes(target)&&typeof data.ReadOnly==='boolean'&&typeof data.Hidden==='boolean'){
      editFileAttributes([target],revision,controller.signal,{ReadOnly:data.ReadOnly,Hidden:data.Hidden});
    }else{
      if(typeof data.ReadOnly==='boolean')fields.push(['只读',data.ReadOnly?'是':'否']);
      if(typeof data.Hidden==='boolean')fields.push(['隐藏',data.Hidden?'是':'否']);
      if(boot.Platform!=='windows'&&data.Permissions)fields.push(['权限',data.Permissions]);
    }
    setExplorerCopy($('propertiesStatus'),data.MediaError||'');
    for(const [label,value] of fields){const term=document.createElement('dt'),description=document.createElement('dd');setExplorerCopy(term,label);
      if(value===fileTotal&&fileTotal)description.append(fileTotal);
      else if(['类型','只读','隐藏'].includes(label)||label==='时长'&&value==='未知')setExplorerCopy(description,value);
      else if(label==='分辨率')setExplorerCopy(description,value,{width:data.Width,height:data.Height});
      else if(label==='大小'&&!data.Dir)setExplorerCopy(description,value,{size:bytes(data.Size),bytes:locale=>Number(data.Size).toLocaleString(locale)});
      else description.textContent=value||'—';
      if(label==='大小'&&data.Dir){
        const size=document.createElement('span');setExplorerCopy(size,'未统计');description.replaceChildren(size);description.className='property-size';
        const row=directorySizeRows.get(item);
        const displaySize=result=>{
          setFolderFileTotal(fileTotal,result);
          setExplorerCopy(size,result.Complete?'{size}（{bytes} 字节）':'至少 {size}（{bytes} 字节）',{size:bytes(result.Size),bytes:locale=>Number(result.Size).toLocaleString(locale)});
          const summary=result.Skipped?'{files} 个文件，{dirs} 个子目录，跳过 {skipped} 项。{note}':'{files} 个文件，{dirs} 个子目录。{note}';
          const note=result.Note||'按文件大小统计，非磁盘占用；统计期间文件变化可能影响结果。';
          setExplorerCopy($('propertiesStatus'),summary,{files:result.Files,dirs:result.Directories,skipped:result.Skipped,note:()=>window.hamsterPresentation?.text(note)||note});
        };
        const calculate=button('计算',async()=>{
          if(propertySizeAbort){propertySizeAbort.abort();return}
          const sizeController=new AbortController();propertySizeAbort=sizeController;setExplorerCopy(calculate,'停止');explorerCopyAttribute(calculate,'title','停止计算目录大小');setExplorerCopy($('propertiesError'),'');setExplorerCopy($('propertiesStatus'),'正在计算目录大小… 大目录可能需要一些时间，关闭属性可取消。');
          try{const result=await api('properties-size',{Path:item.Path,Version:item.Version||''},propertyRoot,sizeController.signal);if(revision!==propertyRevision||!dialog.open)return;
            displaySize(result);
            if(row?.meta.isConnected){showListingDirectorySize(row,result);row.due=result.Complete?Date.now()+30000:Infinity}
          }catch(e){if(revision===propertyRevision&&dialog.open){setExplorerCopy($('propertiesStatus'),e.name==='AbortError'?'已停止计算。':'');if(e.name!=='AbortError')setExplorerCopy($('propertiesError'),e.message)}}
          finally{if(propertySizeAbort===sizeController)propertySizeAbort=null;if(revision===propertyRevision&&dialog.open){setExplorerCopy(calculate,'重新计算');explorerCopyAttribute(calculate,'title','重新计算目录大小')}}
        });calculate.className='property-size-button';setExplorerCopy(calculate,row?.result?'重新计算':'计算');explorerCopyAttribute(calculate,'title','递归计算文件夹内文件大小，不读取文件内容');description.append(calculate);
        const stat=row?.result||item.FolderSize;
        if(stat)displaySize(stat);
      }
      if(label==='修改时间'||label==='只读'||label==='权限'||label==='分辨率'||label==='时长'&&!data.Width){
        term.classList.add('property-section');description.classList.add('property-section');
      }
      list.append(term,description)}
  }catch(e){if(revision===propertyRevision&&e.name!=='AbortError'){setExplorerCopy($('propertiesStatus'),'');setExplorerCopy($('propertiesError'),e.message)}}
}
function localInternetShortcut(item){
  return !item.Dir&&item.Kind==='file'&&/\.url$/i.test(item.Name)&&windowsShellEnabled()&&!item.Network;
}
async function openDirectoryShortcut(item,newTab=false,showTarget=false){
  if(!item||(item.Kind!=='shortcut'&&!localInternetShortcut(item))||loading||mutating)return;
  if(!item.Version){say('选择已过期，请刷新目录后重新选择',true);return}
  const revision=++shortcutRevision,tabID=activeFileTab,itemRoot=root,itemPath=path,navigationRevision=requestID;
  shortcutAbort?.abort();const controller=new AbortController();shortcutAbort=controller;
  const current=()=>revision===shortcutRevision&&tabID===activeFileTab&&itemRoot===root&&itemPath===path&&navigationRevision===requestID&&!mutating;
  stopVideoHover();say('正在读取快捷方式目标…');
  try{
    const action=windowsShellEnabled()&&!newTab?(showTarget?'target':'open'):'';
    const result=await api('shortcut',{Path:item.Path,Version:item.Version,...(action&&{Action:action})},itemRoot,controller.signal);if(!current())return;
    if(result.Launched){say('');return}
    if(result.Preview){await preview(rows.indexOf(item),{direct:true});return}
    if(showTarget){
      const card=[...$('entries').querySelectorAll('.entry')].find(entry=>entry.explorerEntry===item);
      if(card){card.shortcutTarget=result.Path||'共享根目录';const cell=card.querySelector('[data-list-column=target]');if(cell)updateColumnCell(card,cell,'target')}
      if(result.Path)say('{path}',false,false,{path:result.Path});else say('共享根目录');return;
    }
    if(newTab)await openFileTab({root:itemRoot,path:result.Path});else await navigate(result.Path,{targetRoot:itemRoot});
  }
  catch(e){if(current()&&e.name!=='AbortError')say(e.message,true)}
  finally{if(shortcutAbort===controller)shortcutAbort=null}
}
async function requestOpenWith(item,program=''){
  if(!canUseNativePrograms()||!item||item.Dir||loading||mutating||nativeFileOpening)return false;
  nativeFileOpening=true;$('openWithSave').disabled=$('openWithNative').disabled=true;setExplorerCopy($('openWithMessage'),'');setExplorerCopy($('openWithError'),'');
  say(program?'正在将文件交给本机程序…':'请在这台电脑的系统窗口中选择程序；可选择看图、播放或编辑软件。');
  try{const result=await api('open-with',{Path:item.Path,Version:item.Version,Program:program});const message=result.Cancelled?'已取消选择程序':program?'已交给本机程序打开：{name}；编辑保存后可刷新目录。':'已请求系统选择应用；如果没有出现窗口，可在下方指定程序文件。';say(message,false,false,{name:item.Name});setExplorerCopy($('openWithMessage'),message,{name:item.Name});return true}
  catch(e){if($('openWithDialog').open)setExplorerCopy($('openWithError'),e.message);else say(e.message,true);return false}
  finally{nativeFileOpening=false;$('openWithSave').disabled=$('openWithNative').disabled=false}
}
function chooseFileApplication(item){
  if(!canUseNativePrograms()||!item||item.Dir||loading||mutating||nativeFileOpening)return;
  const native=['windows','darwin'].includes(boot.Platform);openWithItem=item;$('openWithName').textContent=item.Name;setExplorerCopy($('openWithError'),'');setExplorerCopy($('openWithMessage'),'');$('openWithNative').hidden=!native;$('openWithCustom').open=!native;
  explorerCopyAttribute($('openWithProgram'),'placeholder',boot.Platform==='windows'?'例如 C:\\Windows\\System32\\notepad.exe':boot.Platform==='darwin'?'例如 /Applications/Preview.app':'例如 /usr/bin/vlc 或 /usr/bin/gedit');$('openWithDialog').showModal();if(native)$('openWithNative').focus();else $('openWithProgram').focus();
}
const explorerDateFormatter=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const explorerFullDateFormatter=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
function formatExplorerDate(value){const date=new Date(value);return Number.isFinite(date.getTime())&&date.getUTCFullYear()>1?(explorerOptions.dates==='full'?explorerFullDateFormatter:explorerDateFormatter).format(date):''}
const explorerDocumentOutline='M6 3h8l4 4v14H6Z';
const explorerIconPaths={
  check:['M5 12l4 4L19 6'],
  tag:['M3 3h9l9 9-9 9-9-9Z','M8 8h.01'],
  save:['M4 3h12l5 5v13H3V3Z','M8 3v6h8V3M7 21v-8h10v8'],
  saveAll:['M7 3h10l4 4v10H7Z','M11 3v5h5V3M11 17v-5h6v5M3 7v14h14'],
  completion:['m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16'],
  minimize:['M4 12h16'],
  calendar:['M4 5h16v16H4Z','M4 10h16M8 3v4m8-4v4M8 14h2m4 0h2m-8 3h2'],
  dimensions:['M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5','M4 4l5 5m6 6 5 5'],
  restoreAll:['M3 4v5h5','M3 9a9 9 0 1 1 2 9','m9 13 3-3 3 3m-3-3v7'],
  emptyBin:['m3 7 15-4m-11 3 1-3 5-1 2 2','M6 9l1 12h11l1-12M10 12v5m4-5v5'],
  shield:['M12 3 4 6v5q0 6 8 10 8-4 8-10V6Z','m9 12 2 2 4-5'],
  adjust:['M3 7h3m5 0h10M3 17h10m5 0h3','M6 5h5v4H6zM13 15h5v4h-5z'],
  history:['M4 5v5h5','M4 10a8 8 0 1 1 1 7','M12 8v5l3 2'],back:['m14.5 5-7 7 7 7'],forward:['m9.5 5 7 7-7 7'],up:['M12 20V4m-7 7 7-7 7 7'],refresh:['M20 7v5h-5','M20 12a8 8 0 1 0-2.3 5.7M20 7l-2.3-2.4'],
  plus:['M12 5v14M5 12h14'],sidebar:['M4 4h16v16H4Z','M9 4v16m7-11-3 3 3 3'],menu:['M4 6h16M4 12h16M4 18h16'],
  folderOpen:['M3 8V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2','M3 11h18l-3 9H5l-2-9Z'],
  undo:['M4 5v6h6','M4 11l3-3a8 8 0 0 1 13 6v4'],
  redo:['M20 5v6h-6','M20 11l-3-3a8 8 0 0 0-13 6v4'],
  uploadFolder:['M3 19V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v10H3Z','M12 16v-6m-3 3 3-3 3 3'],
  folderShortcut:['M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z','M5 18v-2a3 3 0 0 1 3-3h5m-3-3 3 3-3 3'],
  upload:['M12 16V3m-5 5 5-5 5 5','M4 15v5h16v-5'],download:['M12 3v13m-5-5 5 5 5-5','M4 16v4h16v-4'],
  info:['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z','M12 11v6M12 7h.01'],edit:['m4 16-1 5 5-1L20 8l-4-4L4 16Z','m13 7 4 4'],
  trash:['M4 7h16M9 3h6l1 4M6 7l1 14h10l1-14','M10 11v6M14 11v6'],copy:['M9 9h12v12H9Z','M15 9V3H3v12h6'],external:['M14 3h7v7M21 3 10 14','M10 5H4v15h15v-6'],
  cut:['M9 8 20 19M9 16 20 5','M8 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM8 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
  paste:['M9 5H5v16h14V5h-4','M9 3h6v4H9ZM9 12h6M9 16h6'],
  user:['M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a8 6 0 0 1 16 0v2Z'],
  pin:['m8 3 8 0-1 6 4 4H5l4-4-1-6Z','M12 13v8'],unpin:['M3 3l18 18M10 3h6l-1 6 4 4h-5M5 13h4M12 16v5'],
  toolbox:['M8 7V3h8v4M3 7h18v14H3Z','M3 12h18M10 11v4h4v-4'],
  terminal:['M3 4h18v16H3Z','m7 8 4 4-4 4m6 0h4'],
  floating:['M3 4h18v16H3Z','M11 11h8v7h-8Z'],
  move:['M3 12h18m-4-4 4 4-4 4','M7 8l-4 4 4 4'],select:['M4 4h16v16H4Z','m8 12 3 3 5-6'],
  close:['M6 6l12 12M18 6 6 18'],closeOthers:['M8 5H3v14h5M11 7l10 10M21 7 11 17'],
  search:['M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-1.7 4.3L20 20'],
  more:['M5 12h.01M12 12h.01M19 12h.01'],
  sort:['M8 20V4m-4 4 4-4 4 4M16 4v16m-4-4 4 4 4-4'],
  toTop:['M5 3h14M12 21V7m-5 5 5-5 5 5'],toBottom:['M5 21h14M12 3v14m-5-5 5 5 5-5'],down:['M12 3v18m-7-7 7 7 7-7'],
  folder:['M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z','M3 10h18'],
  shared:['M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z','M8 17v-2h8v2M12 12v3'],
  eject:['M4 15 12 5l8 10H4Z','M4 19h16'],
  network:['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z','M2 12h20M12 2c5 5 5 15 0 20-5-5-5-15 0-20Z'],
  computer:['M3 4h18v13H3Z','M8 21h8M12 17v4M3 14h18'],
  lockedDrive:['M5 4h13l1 5M3 15h8M3 15l2-11M3 15v4h8M6 17h1','M13 14h9v8h-9zM15 14v-2.5a2.5 2.5 0 0 1 5 0V14M17.5 17v2'],
  drive:['M5 4h14l2 15H3L5 4Z','M3 15h18M16 18h2M6 18h.01'],
  image:['M4 4h16v16H4Z','m4 16 5-5 4 4 3-3 4 4','M8 8h.01'],
  listView:['M4 5h3v3H4ZM4 11h3v3H4ZM4 17h3v3H4Z','M11 6h9M11 12h9M11 18h9'],
  gridView:['M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z'],
  compactView:['M4 6h2m3 0h11M4 10h2m3 0h11M4 14h2m3 0h11M4 18h2m3 0h11'],
  columnsView:['M3 5h18v14H3ZM9 5v14m6-14v14'],
  photosView:['M3 4h18v16H3Z','m3 17 6-5 4 4 3-3 5 4M16 8h.1'],
  detailsView:['M3 4h18v16H3ZM13 4v16m3-11h2m-2 4h2m-2 4h2'],
  video:['M4 5h16v14H4Z','m10 9 5 3-5 3Z'],
  audio:['M9 17V5l11-2v12','M9 17c0 4-6 4-6 0s6-4 6 0ZM20 15c0 4-6 4-6 0s6-4 6 0Z'],
  file:[explorerDocumentOutline,'M14 3v5h4'],
  archive:[explorerDocumentOutline,'M14 3v5h4M10 3v3h2v3h-2v3h2v3h-2v3h3v-3'],
  text:[explorerDocumentOutline,'M14 3v5h4M9 11h6M9 14h6M9 17h4'],
  document:[explorerDocumentOutline,'M14 3v5h4'],
  pdf:[explorerDocumentOutline,'M14 3v5h4'],
  spreadsheet:[explorerDocumentOutline,'M14 3v5h4M9 11h6v7H9ZM9 14h6M12 11v7'],
  presentation:[explorerDocumentOutline,'M14 3v5h4M9 11h6v6H9ZM12 17v2'],
  code:[explorerDocumentOutline,'M14 3v5h4m-8 4-2 2 2 2m4-4 2 2-2 2'],
  application:['M3 4h18v16H3Z','M3 9h18M6 6.5h.01M9 6.5h.01m-1 6 2 2-2 2m5 0h3'],
  shortcut:[explorerDocumentOutline,'M14 3v5h4M4 19v-3a3 3 0 0 1 3-3h5m-3-3 3 3-3 3'],
  font:[explorerDocumentOutline,'M14 3v5h4m-9 10 3-7 3 7m-5-2h4']
};
const explorerExtensionIcons=new Map();
for(const [kind,extensions] of Object.entries({
  image:'jpg jpeg png gif webp bmp avif heic heif jxl tif tiff',
  video:'mp4 webm mkv avi mov m4v flv wmv ts mpeg mpg',
  audio:'mp3 wav aac flac ogg m4a opus wma',
  archive:'7z zip rar tar gz bz2 xz zst tgz tbz2 txz cab iso',
  document:'doc docx odt rtf pages epub mobi azw azw3',
  spreadsheet:'xls xlsx xlsm xlsb ods csv tsv numbers',
  presentation:'ppt pptx pps ppsx odp key',
  code:'go py js jsx ts tsx java c h cpp hpp cs rs php rb sh bash bat cmd ps1 json xml html htm css scss sql yaml yml toml ini conf cfg',
  application:'exe msi msix app appimage apk dmg pkg deb rpm',
  shortcut:'lnk url webloc desktop',font:'ttf otf woff woff2',text:'txt log md markdown srt ass ssa vtt nfo',pdf:'pdf'
}))for(const extension of extensions.split(' '))explorerExtensionIcons.set(extension,kind);
function explorerIconKind(item){
  if(item.Kind==='drive')return item.Locked?'lockedDrive':'drive';
  if(item.Kind==='network-share')return 'shared';
  if(item.Dir)return 'folder';
  if(item.Kind==='shortcut')return windowsShellEnabled()?'shortcut':'folderShortcut';
  // File kinds still control preview/playback; this classification only changes artwork.
  if(['image','video','audio'].includes(item.Kind))return item.Kind;
  const name=String(item.Name||'').toLowerCase();
  if(/\.(?:7z|zip)\.\d{3,}$|\.(?:r|z)\d{2,}$/.test(name))return 'archive';
  const extension=/\.([^.]+)$/.exec(name)?.[1]||'';
  return explorerExtensionIcons.get(extension)||(Object.hasOwn(explorerIconPaths,item.Kind)?item.Kind:'file');
}
// Keep shell reads off the listing path. Only request visible links and
// preserve the SVG's size so an arriving icon cannot shift a row or caption.
const shortcutIcons=(()=>{
  const pending=new Set(),cache=new Map();
  let observer,busy=false,frame=0;
  function paint(svg,src){
    if(!src?.startsWith('data:image/png;base64,'))return;
    const image=document.createElementNS(svg.namespaceURI,'image');
    image.setAttribute('href',src);image.setAttribute('width','24');image.setAttribute('height','24');
    const badge=document.createElementNS(svg.namespaceURI,'path');
    badge.setAttribute('d','M1 23v-4q0-3 3-3h4m-3-3 3 3-3 3');
    badge.setAttribute('stroke','white');badge.setAttribute('stroke-width','3');
    const arrow=badge.cloneNode();arrow.setAttribute('stroke','#2263a3');arrow.setAttribute('stroke-width','1.6');
    svg.replaceChildren(image,badge,arrow);
  }
  function schedule(){if(!busy&&!frame&&pending.size)frame=requestAnimationFrame(load)}
  async function load(){
    frame=0;
    const batch=new Map();
    for(const svg of pending){
      pending.delete(svg);observer?.unobserve(svg);
      if(!svg.isConnected)continue;
      const {item,key}=svg.shortcutRead;
      if(cache.has(key)){paint(svg,cache.get(key));continue}
      if(!batch.has(key))batch.set(key,{key,Path:item.Path,Version:item.Version,nodes:[]});
      batch.get(key).nodes.push(svg);
      if(batch.size===16)break;
    }
    if(!batch.size)return;
    busy=true;
    const tasks=[...batch.values()];
    try{
      const result=await api('explorer-shell',{Action:'shortcut-icons',Items:tasks.map(({Path,Version})=>({Path,Version}))},'');
      tasks.forEach(({key,nodes},i)=>{
        const src=result.Icons?.[i];
        if(!src)return;
        cache.set(key,src);
        if(cache.size>128)cache.delete(cache.keys().next().value);
        for(const svg of nodes)if(svg.isConnected&&svg.shortcutRead?.key===key)paint(svg,src);
      });
    }catch{/* Keep the generic icon if a provider fails. */}
    finally{busy=false;schedule()}
  }
  function watch(svg,item){
    if(!svg||!item.Version||item.Dir||item.Network||!windowsShellEnabled()||typeof IntersectionObserver!=='function')return;
    const key=JSON.stringify([item.Path,item.Modified,item.Size]);
    if(cache.has(key)){paint(svg,cache.get(key));return}
    svg.shortcutRead={item,key};
    if(!observer)observer=new IntersectionObserver(entries=>{
      for(const {target,isIntersecting} of entries){
        if(isIntersecting)pending.add(target);else pending.delete(target);
      }
      schedule();
    },{rootMargin:'80px'});
    observer.observe(svg);
  }
  function release(svg){if(svg){observer?.unobserve(svg);pending.delete(svg)}}
  function reset(){observer?.disconnect();observer=null;pending.clear()}
  return {watch,release,reset};
})();
const explorerIconTemplates=new Map();
function explorerIcon(kind){
  if(!Object.hasOwn(explorerIconPaths,kind))kind='file';
  const template=explorerIconTemplates.get(kind);
  if(template)return template.cloneNode(true);
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.5');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');svg.classList.add('file-symbol','symbol-'+kind);svg.dataset.icon=kind;
  for(const [index,d] of explorerIconPaths[kind].entries()){const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',d);if(index===0&&kind!=='audio')path.classList.add('symbol-body');svg.append(path)}
  const badge={pdf:'PDF',document:'W'}[kind];
  if(badge){const text=document.createElementNS(svg.namespaceURI,'text');text.setAttribute('x','12');text.setAttribute('y','17');text.setAttribute('text-anchor','middle');text.setAttribute('stroke','none');text.setAttribute('fill','currentColor');text.setAttribute('font-size',kind==='pdf'?'4.6':'7');text.setAttribute('font-family','Segoe UI, sans-serif');text.setAttribute('font-weight','700');text.textContent=badge;svg.append(text)}
  explorerIconTemplates.set(kind,svg.cloneNode(true));
  return svg;
}
function controlIcon(kind){const svg=explorerIcon(kind);svg.classList.add('control-icon');svg.setAttribute('stroke-width','1.8');return svg}
function contextMenuIcon(label){
  if(label.includes('取消固定'))return 'unpin';if(label.includes('快速访问'))return 'pin';
  if(label.includes('解压'))return 'archive';if(label.includes('属性'))return 'info';if(label.includes('工具箱'))return 'toolbox';
  if(label.includes('剪切'))return 'cut';if(label.includes('粘贴'))return 'paste';
  if(label.includes('复制'))return 'copy';if(label.includes('下载'))return 'download';if(label.includes('删除'))return 'trash';
  if(label.includes('重命名'))return 'edit';if(label.includes('关闭其他')||label.includes('关闭右侧'))return 'closeOthers';if(label.includes('关闭'))return 'close';
  if(label.includes('顶部'))return 'toTop';if(label.includes('底部'))return 'toBottom';if(label.includes('上移'))return 'up';if(label.includes('下移'))return 'down';
  if(label.includes('向左'))return 'back';if(label.includes('向右'))return 'forward';if(label.includes('刷新'))return 'refresh';
  if(label.includes('上传'))return 'upload';if(label.includes('移动'))return 'move';if(label.includes('选择'))return 'select';
  if(label.includes('新标签')||label.includes('新建标签'))return 'plus';if(label.includes('mpv')||label.includes('原生'))return label.includes('查看')?'image':'video';if(label.includes('悬浮'))return 'floating';
  if(label.includes('打开方式')||label.includes('本地文件管理器'))return 'external';if(label.includes('文件夹')||label.includes('目录'))return 'folderOpen';
  if(label.includes('预览'))return 'image';return 'application';
}
function explorerText(label,values={}){
  return window.hamsterPresentation?.text(label,values)??label.replace(/\{([a-z]+)\}/g,(token,key)=>Object.hasOwn(values,key)?(typeof values[key]==='function'?values[key]():values[key]):token);
}
function explorerHint(node,label,values={}){
  explorerCopyAttribute(node,'title',label,values);
  explorerCopyAttribute(node,'aria-label',label,values);
}
function setExplorerCopy(node,label,values={}){
  if(window.hamsterPresentation)window.hamsterPresentation.setText(node,label,values);
  else node.textContent=explorerText(label,values);
}
function explorerCopyAttribute(node,name,label,values={}){
  if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(node,name,label,values);
  else node.setAttribute(name,explorerText(label,values));
}
function explorerMessage(label,values){
  const span=document.createElement('span');
  setExplorerCopy(span,label,values);
  return span;
}
function explorerAction(label,run,cls,values){
  const action=button('',run,cls);
  setExplorerCopy(action,label,values);
  explorerCopyAttribute(action,'title',label,values);
  return action;
}
function contextMenuButton(label,run,enabled=true,kind=contextMenuIcon(label)){
  const b=button('',run,'menu-icon-button'),caption=document.createElement('span');
  caption.className='context-menu-caption';
  setExplorerCopy(caption,label);
  explorerCopyAttribute(b,'title',label);
  b.append(controlIcon(kind),caption);
  b.setAttribute('role','menuitem');b.disabled=!enabled;
  return b;
}
let contextHoverTimer;
function cancelContextHover(){clearTimeout(contextHoverTimer)}
function closeContextSubmenu(restoreFocus=false){
  cancelContextHover();
  if(!contextSubmenu)return;contextSubmenu.cleanup?.();contextSubmenu.panel.hidden=true;contextSubmenu.trigger.setAttribute('aria-expanded','false');
  if(restoreFocus&&contextSubmenu.trigger.isConnected)contextSubmenu.trigger.focus();
}
function placeExplorerMenu(panel,x,y){
  const box=panel.getBoundingClientRect(),zoom=explorerZoom();
  panel.style.left=Math.max(8,Math.min(x,innerWidth-box.width-8))/zoom+'px';
  panel.style.top=Math.max(8,Math.min(y,innerHeight-box.height-8))/zoom+'px';
}
function openContextSubmenu(focus=false){
  if(!contextSubmenu||contextSubmenu.trigger.disabled||$('contextMenu').hidden)return;
  const {panel,trigger}=contextSubmenu;
  const opening=panel.hidden;
  if(opening){contextSubmenu.render?.();panel.scrollTop=0}
  panel.hidden=false;trigger.setAttribute('aria-expanded','true');
  const anchor=trigger.getBoundingClientRect(),parent=$('contextMenu').getBoundingClientRect(),box=panel.getBoundingClientRect();
  const right=parent.right+box.width+8<=innerWidth,left=parent.left>=box.width+8;
  const beside=innerWidth>760&&(right||left);
  // A replacement menu must wait for a click. Hover alone would put a
  // different command under the pointer before the click lands.
  if(opening&&!beside&&!focus){closeContextSubmenu();return}
  const x=beside?(right?parent.right-1:parent.left-box.width+1):parent.left;
  if(contextSubmenu.render)panel.firstElementChild.hidden=beside;
  placeExplorerMenu(panel,x,beside?anchor.top:parent.top);
  if(focus)panel.querySelector('button:not(:disabled):not([hidden])')?.focus();
}
function contextDivider(menu,before=null){
  const line=document.createElement('div');line.className='context-divider';line.setAttribute('role','separator');menu.insertBefore(line,before);
}
function contextSection(menu,build){
  const previous=menu.lastElementChild;
  build();
  if(previous?.nextElementSibling)contextDivider(menu,previous.nextElementSibling);
}
function addContextSubmenu(label,items,enabled=true,icon='external'){
  // The flyout belongs to the current menu. Only build the branch being opened.
  let panel=$('contextSubmenu');
  if(!panel){
    panel=document.createElement('div');panel.id='contextSubmenu';panel.className='context-menu context-submenu';panel.hidden=true;panel.setAttribute('role','menu');
    panel.addEventListener('keydown',event=>contextMenuKeydown(event,panel));
    panel.addEventListener('pointerenter',cancelContextHover);
    $('app').append(panel);
  }
  const render=()=>{
    explorerCopyAttribute(panel,'aria-label',label);
    const back=contextMenuButton('返回',()=>closeContextSubmenu(true),true,'back');back.hidden=innerWidth>760;
    panel.replaceChildren(back);
    const add=(text,run,active=true,kind=contextMenuIcon(text))=>{
      const action=contextMenuButton(text,()=>{closeContextMenu();run()},active,kind);
      panel.append(action);return action;
    };
    if(typeof items==='function')items(add,panel);
    else for(const args of items)add(...args);
  };
  const activate=()=>{cancelContextHover();if(contextSubmenu?.trigger!==trigger){closeContextSubmenu();contextSubmenu={trigger,panel,render}}};
  const trigger=contextMenuButton(label,()=>{activate();openContextSubmenu(true)},enabled,icon);
  trigger.classList.add('context-submenu-trigger');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');trigger.setAttribute('aria-controls','contextSubmenu');explorerCopyAttribute(trigger,'aria-label',label+'，展开子菜单');
  const arrow=controlIcon('forward');arrow.classList.add('context-submenu-arrow');trigger.append(arrow);
  trigger.addEventListener('pointerenter',event=>{
    if(event.pointerType!=='mouse'||innerWidth<=760||trigger.disabled)return;
    const show=()=>{activate();openContextSubmenu()};
    cancelContextHover();
    if(panel.hidden||contextSubmenu?.trigger===trigger)show();
    else contextHoverTimer=setTimeout(show,180);
  });
  trigger.addEventListener('focus',activate);
  $('contextMenu').append(trigger);
}
function contextMenuKeydown(event,menu){
  const nested=menu===contextSubmenu?.panel;
  if(event.key==='ArrowRight'&&!nested&&document.activeElement===contextSubmenu?.trigger){event.preventDefault();event.stopPropagation();openContextSubmenu(true);return}
  if(nested&&(event.key==='ArrowLeft'||event.key==='Escape')||event.key==='Escape'&&contextSubmenu&&!contextSubmenu.panel.hidden){event.preventDefault();event.stopPropagation();closeContextSubmenu(true);return}
  const buttons=[...menu.querySelectorAll('button:not(:disabled):not([hidden])')],index=buttons.indexOf(document.activeElement);let next;
  const quick=document.activeElement?.closest('.context-quick-actions');
  if(quick&&['ArrowLeft','ArrowRight'].includes(event.key)){
    const siblings=[...quick.querySelectorAll('button:not(:disabled)')],step=event.key==='ArrowLeft'?-1:1;
    next=siblings[(siblings.indexOf(document.activeElement)+step+siblings.length)%siblings.length];
  }
  if(event.key==='ArrowDown')next=buttons[(index+1)%buttons.length];if(event.key==='ArrowUp')next=buttons[(index+buttons.length-1)%buttons.length];if(event.key==='Home')next=buttons[0];if(event.key==='End')next=buttons.at(-1);
  if(next){event.preventDefault();next.focus()}if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeContextMenu(true)}if(event.key==='Tab')closeContextMenu();
}
function initializeExplorerIcons(){
  for(const [id,kind] of [['back','back'],['forward','forward'],['up','up'],['refresh','refresh'],['newTab','plus'],['sidebarToggle','sidebar'],['toggleNav','menu']])$(id).replaceChildren(controlIcon(kind));
  for(const [id,kind] of [['openSelected','folderOpen'],['openLocal','external'],['newFolder','folder'],['upload','upload'],['paste','paste'],['copy','copy'],['cut','cut'],['uploadFolder','uploadFolder'],['copyTo','copy'],['move','move'],['rename','edit'],['remove','trash'],['download','download'],['openFolderTab','plus'],['selectAll','select'],['clearSelection','close'],['browserHelp','info']]){const element=$(id),text=element.textContent.replace(/^[＋↑]\s*/,'');element.replaceChildren(controlIcon(kind),document.createTextNode(text));element.classList.add('icon-label-button')}
  $('newFile').replaceChildren(controlIcon('text'),document.createTextNode('新建文件'));$('newFile').classList.add('icon-label-button');
  $('selectMode').prepend(controlIcon('select'));$('selectMode').classList.add('icon-label-button');
  for(const [id,kind] of [['undoFile','undo'],['redoFile','redo'],['lastTransferDetails','history']])$(id).prepend(controlIcon(kind));
  $('moreActions').querySelector('summary').prepend(controlIcon('more'));
}
function updateExplorerSort(){
  const text=(source,values)=>window.hamsterPresentation?.text(source,values)||source.replace(/\{([a-z]+)\}/g,(token,key)=>values?.[key]??token);
  const direction=text(sortOrder==='asc'?'升序':'降序');let label='';
  const group=sortGroup||(shouldGroupEntries()?'sort':'none');
  const other=group!=='none'&&group!=='sort';
  for(const action of $('sortOptions').querySelectorAll('[data-group-value]'))action.setAttribute('aria-pressed',String(action.dataset.groupValue===group));
  $('sortGroupOther').setAttribute('aria-pressed',String(other));
  const groupLabel=other?$('sortGroupFields').querySelector('[aria-pressed=true]')?.textContent:'';
  $('sortGroupOther').querySelector('span').textContent=groupLabel||text('其他');
  for(const action of $('sortOptions').querySelectorAll('[data-folder-order]'))action.setAttribute('aria-pressed',String(action.dataset.folderOrder===(sortFolders||explorerOptions.folders)));
  $('sortChildren').checked=sortChildren;
  $('sortChildren').parentElement.hidden=!rememberLayouts||!folderLayoutKey(root,path);
  for(const action of $('sortOptions').querySelectorAll('[data-sort-value],[data-order-value]')){
    if(['duration','bitrate'].includes(action.dataset.sortValue))action.hidden=!local;
    const active=action.dataset.sortValue===sortKey||action.dataset.orderValue===sortOrder;
    action.setAttribute('aria-pressed',String(active));if(action.dataset.sortValue===sortKey)label=action.textContent;
  }
  $('sortTrigger').dataset.order=sortOrder;
  $('sortTrigger').title=text('排序 · {column} · {direction}',{column:label.trim(),direction});$('sortTrigger').setAttribute('aria-label',$('sortTrigger').title);
  for(const b of document.querySelectorAll('[data-sort-key]')){
    const active=b.dataset.sortKey===sortKey;b.classList.toggle('active',active);
    const column=text(explorerColumns[b.dataset.sortKey]?.[0]||'名称');
    b.title=text('按{column}排序',{column});
    if(b.dataset.sortKey==='count')b.title+=' · '+text('仅统计当前目录下的文件，不含子目录');
    if(b.dataset.sortKey==='total-count')b.title+=' · '+text('文件总数（含子目录）');
    b.setAttribute('aria-label',active?text('按{column}排序，当前{direction}',{column,direction}):b.title);
    b.querySelector('.sort-mark').textContent=active?(sortOrder==='asc'?'↑':'↓'):'';
  }
  for(const handle of document.querySelectorAll('#listHeader [data-resize-column],#binColumns [data-resize-column]')){
    const column=handle.columnHeading.dataset.column?handle.columnHeading.textContent:text(explorerColumns[handle.dataset.resizeColumn]?.[0]||'名称');
    handle.title=text('拖动调整{column}列宽，双击恢复默认',{column});
    handle.setAttribute('aria-label',text('调整{column}列宽',{column}));
  }
}
window.addEventListener('hamster-presentation-change',()=>{
  updateExplorerSort();
  if(!$('listHeader').hidden)applyExplorerColumnWidths();
  const menu=$('listColumnsMenu');
  if(menu.hidden)return;
  const box=menu.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(box.left,innerWidth-box.width-8))+'px';
  menu.style.top=Math.max(8,Math.min(box.top,innerHeight-box.height-8))+'px';
});
let pendingExplorerSort=null;
async function changeExplorerArrangement(group,folders){
  if(loading||mutating||group===sortGroup&&folders===sortFolders)return;
  const before={group:sortGroup,folders:sortFolders};
  sortGroup=group;sortFolders=folders;updateExplorerSort();
  const listing=navigate(path,{remember:false,page:offset,followSelection:true}),revision=requestID;
  const ok=await listing;
  if(revision!==requestID)return;
  if(!ok){sortGroup=before.group;sortFolders=before.folders;updateExplorerSort();return}
  persistExplorerLayout();
}
async function applyExplorerSort(key,order){
  if(mutating||key===sortKey&&order===sortOrder)return;
  const change={before:pendingExplorerSort?.before||{key:sortKey,order:sortOrder}};
  pendingExplorerSort=change;
  window.explorerSearch?.useSort();sortKey=key;sortOrder=order;updateExplorerSort();
  clearTimeout(searchTimer);
  const listing=navigate(path,{remember:false,followSelection:true}),revision=requestID;
  const ok=await listing;
  if(pendingExplorerSort!==change)return;
  pendingExplorerSort=null;
  if(revision!==requestID)return;
  if(!ok){sortKey=change.before.key;sortOrder=change.before.order;updateExplorerSort();return}
  persistExplorerLayout();
}
function cacheExplorerView(){try{localStorage.setItem('hamster.files.view',JSON.stringify({...defaultExplorerLayout(),rememberLayouts,autoPhotoFolders,pageSize,showAll,sidebarCollapsed,sidebarGroups,detailsPane:detailsPaneOpen,...detailsSizing.values,hoverPreview:hoverPreviewEnabled,groupEntries,inlineFolders,showHidden,showExtensions,showThumbnails,doubleClickUp,listColumns,listColumnWidths}));return true}catch{return false}}

const explorerColumns={location:['所在目录',220],duration:['时长',56],size:['大小',86],count:['数量',76],'total-count':['总数量',92],modified:['修改时间',136],created:['创建时间',136],type:['类型',102],extension:['扩展名',72],attributes:['属性',122],target:['链接目标',180],'image-size':['图像尺寸',110]};
const defaultExplorerColumns=['duration','size','modified'];
const metadataExplorerColumns=['created','attributes','image-size','count'];
let listColumns=[...defaultExplorerColumns],columnObserver=null,columnReads=new Map(),columnQueue=[];
let listColumnWidths={},cancelExplorerColumnResize=null;

// The card is disposable. Keep a bounded working set on the logical entries.
const columnCache=new Map();
function countVisibility(){
  return Number(showHidden)+2*Number(optionOn('dotfiles'))+4*Number(optionOn('protected'));
}
function currentColumnRead(scope,item){
  return scope.version===item.Version&&scope.modified===item.Modified&&scope.root===root&&scope.visibility===countVisibility();
}
function forgetExplorerColumns(item){
  columnCache.delete(item);
  const read=columnReads.get(item);
  if(read){clearTimeout(read.cancel);read.controller.abort();columnReads.delete(item)}
}
function refreshExplorerCount(card){
  forgetExplorerColumns(card.explorerEntry);
  if(sortKey!=='count'||!card.explorerEntry.SortMetadata){
    card.columnFields?.delete('count');
    if(card.columnDetails)delete card.columnDetails.Count;
  }
  columnObserver?.unobserve(card);
  enqueueExplorerColumnReads([card]);
}
function cachedExplorerColumns(item){
  const cached=columnCache.get(item);
  if(!cached)return;
  columnCache.delete(item);
  if(!currentColumnRead(cached,item))return;
  columnCache.set(item,cached);
  return cached;
}
function applyExplorerColumns(card,cached){
  card.columnFields??=new Set();
  card.columnDetails={...card.explorerEntry.SortMetadata,...card.columnDetails,...cached.data};
  for(const key of cached.fields){
    card.columnFields.add(key);
    const cell=card.querySelector('[data-list-column="'+key+'"]');
    if(cell)updateColumnCell(card,cell,key);
  }
}

function readExplorerColumns(value){return Array.isArray(value)?[...new Set(value.filter(key=>Object.hasOwn(explorerColumns,key)))]:[...defaultExplorerColumns]}
function explorerColumnMinWidth(key){return key==='name'?116:52}
function readExplorerColumnWidths(value){
  return Object.fromEntries(Object.entries(value||{}).filter(([key,width])=>(key==='name'||Object.hasOwn(explorerColumns,key))&&Number.isInteger(width)&&width>=explorerColumnMinWidth(key)&&width<=1200));
}
function explorerTypeLabel(item){if(item.Kind==='drive'&&item.Locked)return 'BitLocker 已锁定';return item.Dir?(item.Kind==='drive'?'磁盘':item.Kind==='network-share'?'共享目录':'文件夹'):({image:'图像',video:'视频',audio:'音频',text:'文本文档',pdf:'PDF 文档',archive:'压缩包',shortcut:'快捷方式'})[item.Kind]||'其他文件'}
function explorerExtension(item){const dot=item.Name.lastIndexOf('.');return !item.Dir&&dot>0&&dot<item.Name.length-1?item.Name.slice(dot).toLowerCase():''}
function explorerAttributeLabel(flags=0){return ['只读','隐藏','系统','存档','可执行'].filter((_,index)=>flags&(1<<index)).join(' · ')||'普通文件'}
function explorerColumnText(card,key){
  const item=card.explorerEntry,metadata=card.columnDetails||item.SortMetadata||{};
  switch(key){
    case 'location':return item.Path.slice(0,-item.Name.length)||'/';
    case 'type':return explorerTypeLabel(item);
    case 'extension':return explorerExtension(item)||'—';
    case 'count':return metadata.Count?.Files?.toString()??'—';
    case 'total-count':{
      const row=directorySizeRows.get(item),stat=row?.result||item.FolderSize;
      if(stat?.Files==null)return row?.automatic&&Number.isFinite(row.due)?'…':'—';
      return (stat.Complete&&!stat.Skipped?'':'≥ ')+stat.Files;
    }
    case 'created':return metadata.Created?formatExplorerDate(metadata.Created):'—';
    case 'attributes':return typeof metadata.Attributes==='number'||sortKey==='attributes'&&item.SortMetadata?explorerAttributeLabel(metadata.Attributes):'—';
    case 'image-size':return metadata.Width&&metadata.Height?metadata.Width+' × '+metadata.Height:'—';
    case 'target':return item.Kind==='shortcut'?card.shortcutTarget||'右键查看目标':'—';
    default:return '';
  }
}
function updateColumnCell(card,cell,key){const text=explorerColumnText(card,key);if(key==='type'||key==='attributes'||key==='target'&&!card.shortcutTarget){const values={label:()=>text.split(' · ').map(x=>explorerText(x)).join(' · ')};setExplorerCopy(cell,'{label}',values);explorerCopyAttribute(cell,'title','{label}',values)}else if(key==='target'){setExplorerCopy(cell,'{path}',{path:text});explorerCopyAttribute(cell,'title','{path}',{path:text})}else{cell.textContent=text;cell.title=text}}
function stopExplorerColumnReads(){
  columnObserver?.disconnect();columnObserver=null;columnQueue=[];
  for(const read of columnReads.values()){clearTimeout(read.cancel);read.controller.abort()}
  columnReads.clear();
}
function leaveExplorerColumn(card){
  const read=columnReads.get(card.explorerEntry);
  if(read?.card!==card)return;
  // A small grace period lets a quick scroll back reuse a pending request.
  read.card=null;
  read.cancel=setTimeout(()=>read.controller.abort(),120);
}
function needsColumnRead(card,key){
  const item=card.explorerEntry;
  if(!metadataExplorerColumns.includes(key)||card.columnFields?.has(key))return false;
  if(key==='count')return item.Dir&&item.Kind!=='network-share'&&!item.Locked;
  return key!=='image-size'||item.Kind==='image';
}
function enqueueExplorerColumnReads(cards){
  if(!isListLayout()||!listColumns.some(key=>metadataExplorerColumns.includes(key)))return;
  const wanted=cards.filter(card=>card.explorerEntry.Kind!=='drive'&&listColumns.some(key=>needsColumnRead(card,key)));
  if(typeof IntersectionObserver!=='function'){columnQueue=columnQueue.concat(wanted).slice(0,30);pumpExplorerColumnReads();return}
  columnObserver??=new IntersectionObserver((entries,observer)=>{
    if(observer&&columnObserver!==observer)return;
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting){columnQueue=columnQueue.filter(card=>card!==target);leaveExplorerColumn(target);continue}
      const read=columnReads.get(target.explorerEntry);
      if(read&&!read.controller.signal.aborted){clearTimeout(read.cancel);read.card=target;continue}
      if(!columnQueue.includes(target))columnQueue.push(target);
    }
    pumpExplorerColumnReads();
  },{rootMargin:'100px 0px'});
  for(const card of wanted)columnObserver.observe(card);
}
function pumpExplorerColumnReads(){
  while(columnReads.size<2&&columnQueue.length){
    const card=columnQueue.shift();if(!card.isConnected)continue;
    const item=card.explorerEntry,cached=cachedExplorerColumns(item);
    if(cached)applyExplorerColumns(card,cached);
    const fields=listColumns.filter(key=>needsColumnRead(card,key));
    if(!fields.length)continue;
    const controller=new AbortController(),read={controller,card};
    columnReads.set(item,read);
    const scope={version:item.Version,modified:item.Modified,root,visibility:countVisibility()};
    api('properties',{Path:item.Path,Version:item.Version||'',Columns:fields,...(fields.includes('count')&&{HideHidden:!showHidden})},root,controller.signal).then(data=>{
      if(controller.signal.aborted)return;
      const target=read.card;
      if(!currentColumnRead(scope,item)){
        if(target?.isConnected)columnQueue.push(target);
        return;
      }
      const result={...scope,fields:[...(cached?.fields||[]),...fields],data:{...cached?.data,...data}};
      columnCache.set(item,result);
      if(columnCache.size>1024)columnCache.delete(columnCache.keys().next().value);
      if(!target?.isConnected)return;
      applyExplorerColumns(target,result);
      columnObserver?.unobserve(target);
    },()=>{/* Keep failures out of the cache. Retry on the next intersection. */}).finally(()=>{
      clearTimeout(read.cancel);
      if(columnReads.get(item)===read)columnReads.delete(item);
      pumpExplorerColumnReads();
    });
  }
}
function applyExplorerColumnWidths(announce=true){
  const listing=$('listingScroll').parentElement;
  // Zoom already scales the grid. Expand only automatic tracks for larger text,
  // keeping a user's dragged widths in the same units as the resize handles.
  const fontScale=(Number(document.documentElement.dataset.uiFontScale)||100)/100;
  const widths=visibleExplorerColumns().map((key,index)=>{
    // Moving columns only changes the grid. Keep the rows and their pending metadata reads.
    listing.style.setProperty('--list-position-'+key,index+3);
    const base=explorerOptions.dates==='full'&&['created','modified'].includes(key)?164:explorerColumns[key][1];
    return listColumnWidths[key]??Math.round(base*fontScale);
  });
  const nameWidth=listColumnWidths.name??explorerColumnMinWidth('name');
  listing.style.setProperty('--list-name-width',nameWidth+'px');
  listing.style.setProperty('--list-name-track',listColumnWidths.name?nameWidth+'px':'minmax('+nameWidth+'px,1fr)');
  listing.style.setProperty('--list-track-columns',widths.map(width=>width+'px').join(' ')||'');
  listing.style.setProperty('--list-extra-width',widths.reduce((sum,width)=>sum+width,0)+'px');
  listing.style.setProperty('--list-extra-gaps',widths.length+1);
  const sizeAt=listColumns.indexOf('size'),afterSize=sizeAt<0?[]:widths.slice(sizeAt+1);
  const beforeSize=sizeAt<0?[]:widths.slice(0,sizeAt);
  listing.style.setProperty('--list-size-width',(widths[sizeAt]??explorerColumns.size[1])+'px');
  listing.style.setProperty('--list-before-size',beforeSize.reduce((sum,width)=>sum+width,0)+'px');
  listing.style.setProperty('--list-before-size-gaps',beforeSize.length+2);
  listing.style.setProperty('--list-after-size',afterSize.reduce((sum,width)=>sum+width,0)+'px');
  listing.style.setProperty('--list-after-size-gaps',afterSize.length);
  listing.classList.toggle('fixed-name-width',Boolean(listColumnWidths.name));
  listing.classList.toggle('list-no-size',sizeAt<0);
  if(!announce)return;
  for(const handle of $('listHeader').querySelectorAll('.list-column-resizer:not([hidden])')){
    const width=handle.columnHeading.getBoundingClientRect().width/explorerZoom();
    handle.setAttribute('aria-valuenow',String(Math.round(width||listColumnWidths[handle.dataset.resizeColumn]||explorerColumnMinWidth(handle.dataset.resizeColumn))));
  }
}
function saveExplorerColumnWidths(){
  cacheExplorerView();savePreferences({listColumnWidths:{...listColumnWidths}});
}
function syncColumnScroll(rows,head,heading){
  // Keyboard focus can also scroll the header independently of the rows.
  const sync=(from,to)=>from.addEventListener('scroll',()=>{
    if(!heading.hidden&&to.scrollLeft!==from.scrollLeft)to.scrollLeft=from.scrollLeft;
  },{passive:true});
  sync(rows,head);sync(head,rows);
}
function bindExplorerColumnOrder(header,read,save){
  const scroller=header.parentElement;
  let suppressClick=false;
  header.addEventListener('click',event=>{
    if(suppressClick&&event.detail){event.preventDefault();event.stopImmediatePropagation()}
    suppressClick=false;
  },true);
  header.addEventListener('pointerdown',event=>{
    suppressClick=false;
    if(event.button!==0||!event.isPrimary||event.pointerType==='touch'||cancelExplorerColumnResize)return;
    const source=event.target.closest('button,[data-list-column]');
    const key=source?.nextElementSibling?.dataset.resizeColumn,order=read(),from=order.indexOf(key);
    if(from<0)return;
    const pointer=event.pointerId,controller=new AbortController(),options={capture:true,signal:controller.signal};
    const handles=order.map(id=>header.querySelector('[data-resize-column="'+id+'"]'));
    let ghost,mark,to=-1,frame=0,x=event.clientX,y=event.clientY;
    function locate(){
      const box=scroller.getBoundingClientRect();
      to=-1;
      if(x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom){
        // The first column is pinned. Dropping on Name means immediately after it.
        to=handles.findIndex(handle=>{
          const rect=handle.getBoundingClientRect();
          return x<=rect.left+rect.width/2;
        });
        if(to<0)to=order.length-1;
        const step=x<box.left+24?-12:x>box.right-24?12:0;
        if(step&&!frame&&scroller.scrollWidth>scroller.clientWidth){
          frame=requestAnimationFrame(()=>{
            frame=0;
            const old=scroller.scrollLeft;
            scroller.scrollLeft+=step;
            if(old!==scroller.scrollLeft)locate();
          });
        }
      }
      const next=to<0||to===from?null:to===0?header.querySelector('[data-resize-column]'):handles[to<from?to-1:to];
      if(mark!==next){
        mark?.classList.remove('column-drop');
        mark=next;mark?.classList.add('column-drop');
      }
    }
    function move(e){
      if(e.pointerId!==pointer)return;
      x=e.clientX;y=e.clientY;
      if(!ghost){
        if(Math.abs(x-event.clientX)<6)return;
        source.setPointerCapture(pointer);
        source.classList.add('column-moving');
        ghost=document.createElement('div');ghost.className='column-ghost';
        ghost.textContent=source.textContent.trim();ghost.setAttribute('aria-hidden','true');
        document.body.append(ghost);
      }
      e.preventDefault();
      ghost.style.transform='translate('+(x+12)+'px,'+(y+14)+'px)';
      locate();
    }
    function finish(commit){
      controller.abort();cancelAnimationFrame(frame);
      if(!ghost)return;
      suppressClick=true;
      if(source.hasPointerCapture(pointer))source.releasePointerCapture(pointer);
      source.classList.remove('column-moving');ghost.remove();mark?.classList.remove('column-drop');
      if(!commit||to<0||to===from||header.hidden||order!==read())return;
      const next=order.slice();next.splice(from,1);next.splice(to,0,key);save(next);
    }
    window.addEventListener('pointermove',move,options);
    window.addEventListener('pointerup',e=>{if(e.pointerId===pointer)finish(true)},options);
    const cancel=e=>{if(e.pointerId===pointer)finish(false)};
    window.addEventListener('pointercancel',cancel,options);
    source.addEventListener('lostpointercapture',cancel,options);
    window.addEventListener('blur',()=>finish(false),{signal:controller.signal});
    window.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&ghost){e.preventDefault();e.stopPropagation();finish(false)}
    },options);
  });
}
function addExplorerColumnResizer(heading,key,columns={
  get widths(){return listColumnWidths},scroller:$('listingScroll'),apply:applyExplorerColumnWidths,save:saveExplorerColumnWidths
}){
  const handle=document.createElement('span'),minimum=columns.minimum?.[key]??explorerColumnMinWidth(key);
  handle.className='list-column-resizer';handle.dataset.resizeColumn=key;handle.columnHeading=heading;handle.tabIndex=0;
  handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','vertical');
  handle.setAttribute('aria-valuemin',String(minimum));handle.setAttribute('aria-valuemax','1200');
  const measure=()=>heading.getBoundingClientRect().width/explorerZoom()||columns.widths[key]||explorerColumns[key]?.[1]||minimum;
  const resize=(value,dragging=false)=>{
    columns.widths[key]=Math.max(minimum,Math.min(1200,Math.round(value)));
    columns.apply(!dragging);
    if(dragging)handle.setAttribute('aria-valuenow',String(columns.widths[key]));
  };
  const reset=()=>{if(!Object.hasOwn(columns.widths,key))return;delete columns.widths[key];columns.apply();columns.save()};
  handle.ondblclick=event=>{event.preventDefault();event.stopPropagation();reset()};
  handle.onkeydown=event=>{
    if(!['ArrowLeft','ArrowRight','Home'].includes(event.key)||event.altKey||event.ctrlKey||event.metaKey||cancelExplorerColumnResize)return;
    event.preventDefault();event.stopPropagation();
    if(event.key==='Home')reset();else{resize(measure()+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?32:8));columns.save()}
  };
  handle.addEventListener('pointerdown',event=>{
    if(event.button!==0||handle.hidden)return;
    event.preventDefault();event.stopPropagation();cancelExplorerColumnResize?.();
    handle.focus({preventScroll:true});
    const scroller=columns.scroller,startX=event.clientX,pointer=event.pointerId,startLeft=scroller.scrollLeft,startWidth=measure(),previous=columns.widths[key];
    handle.setPointerCapture?.(pointer);
    document.body.classList.add('resizing-list-column');
    const move=e=>{if(e.pointerId===pointer){e.preventDefault();resize(startWidth+(e.clientX-startX)/explorerZoom()+scroller.scrollLeft-startLeft,true)}};
    const finish=commit=>{
      window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',cancel);window.removeEventListener('keydown',escape,true);
      handle.removeEventListener('lostpointercapture',cancel);window.removeEventListener('blur',abort);
      cancelExplorerColumnResize=null;document.body.classList.remove('resizing-list-column');
      if(handle.hasPointerCapture?.(pointer))handle.releasePointerCapture(pointer);
      if(commit&&columns.widths[key]!==previous)columns.save();
      if(!commit){if(previous===undefined)delete columns.widths[key];else columns.widths[key]=previous}
      columns.apply();
    };
    const up=e=>{if(e.pointerId===pointer)finish(true)},cancel=e=>{if(e.pointerId===pointer)finish(false)},abort=()=>finish(false);
    const escape=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();abort()}};
    cancelExplorerColumnResize=abort;
    window.addEventListener('pointermove',move,{passive:false});window.addEventListener('pointerup',up);window.addEventListener('pointercancel',cancel);
    handle.addEventListener('lostpointercapture',cancel);window.addEventListener('keydown',escape,true);window.addEventListener('blur',abort);
  });
  heading.after(handle);return handle;
}
function configureExplorerColumn(cell,key,position){
  cell.dataset.listColumnVisible=String(position.has(key));
  cell.style.setProperty('--list-track','var(--list-position-'+key+')');
}
function visibleExplorerColumns(){return displayedSearch&&(path===''||$('searchRecursive').checked)&&!listColumns.includes('location')?[...listColumns,'location']:listColumns}
function syncExplorerColumns(){
  const list=isListLayout(),header=$('listHeader'),scroller=$('listingScroll');
  cancelExplorerColumnResize?.();
  header.hidden=$('listHeadingBar').hidden=$('listColumnsButton').hidden=!list;
  stopExplorerColumnReads();
  if(!list){closeExplorerColumnsMenu();return}
  const position=new Map(visibleExplorerColumns().map((key,index)=>[key,index+3]));
  if(!header.querySelector('[data-resize-column=name]')){
    addExplorerColumnResizer(header.querySelector('[data-sort-key=name]'),'name').style.setProperty('--list-track',2);
  }
  for(const [key,[label]] of Object.entries(explorerColumns)){
    let cell=header.querySelector('[data-list-column="'+key+'"]');
    if(!cell){
      cell=validExplorerSort(key)?button('',()=>applyExplorerSort(key,sortKey===key?(sortOrder==='asc'?'desc':'asc'):defaultExplorerSortOrder(key))):document.createElement('span');
      cell.dataset.listColumn=key;
      setExplorerCopy(cell,label);
      if(cell.tagName==='BUTTON'){cell.dataset.sortKey=key;const mark=document.createElement('span');mark.className='sort-mark';cell.append(mark)}
      header.append(cell);
    }
    configureExplorerColumn(cell,key,position);
    const handle=header.querySelector('[data-resize-column="'+key+'"]')||addExplorerColumnResizer(cell,key);
    handle.hidden=!position.has(key);handle.style.setProperty('--list-track','var(--list-position-'+key+')');
  }
  applyExplorerColumnWidths();
  $('listHeadingScroll').scrollLeft=scroller.scrollLeft;
  configureExplorerCards([...$('entries').querySelectorAll(':scope > .entry')],position);
  updateExplorerSort();
}
function configureExplorerCards(cards,position=new Map(visibleExplorerColumns().map((key,index)=>[key,index+3]))){
  if(!isListLayout()||!cards.length)return;
  for(const card of cards){
    const cached=cachedExplorerColumns(card.explorerEntry);
    if(cached)applyExplorerColumns(card,cached);
    const open=card.querySelector('.entry-open');
    for(const key of visibleExplorerColumns()){
      if(open.querySelector('[data-list-column="'+key+'"]'))continue;
      const cell=document.createElement('span');cell.className='entry-column-extra';cell.dataset.listColumn=key;open.append(cell);updateColumnCell(card,cell,key);
    }
    for(const cell of open.querySelectorAll('[data-list-column]')){
      configureExplorerColumn(cell,cell.dataset.listColumn,position);
    }
    // Both columns use the same walk. Keep observing a visible cell even if Size is hidden.
    const row=directorySizeRows.get(card.explorerEntry);
    if(row?.automatic)observeDirectorySize(row,!position.has("size")&&position.has("total-count")?open.querySelector('[data-list-column="total-count"]'):row.meta);
  }
  enqueueExplorerColumnReads(cards);
}
function closeExplorerColumnsMenu(focus=false){
  $('listColumnsMenu').hidden=true;$('listColumnsButton').setAttribute('aria-expanded','false');if(focus)$('listColumnsButton').focus();
}
function showExplorerColumnsMenu(event){
  event.preventDefault();event.stopPropagation();if(!isListLayout())return;closeContextMenu();
  const menu=$('listColumnsMenu'),trigger=$('listColumnsButton');
  if(event.currentTarget===trigger&&!menu.hidden){closeExplorerColumnsMenu(true);return}
  menu.replaceChildren();
  const save=()=>{syncExplorerColumns();cacheExplorerView();savePreferences({listColumns})};
  for(const [key,[label]] of Object.entries(explorerColumns)){
    const option=button(label,()=>{
      listColumns=listColumns.includes(key)?listColumns.filter(value=>value!==key):[...listColumns,key];
      option.setAttribute('aria-checked',String(listColumns.includes(key)));save();
    });
    setExplorerCopy(option,label);
    if(key==='total-count')explorerCopyAttribute(option,'title','文件总数（含子目录）');
    if(key==='count')explorerCopyAttribute(option,'title','仅统计当前目录下的文件，不含子目录');
    option.setAttribute('role','menuitemcheckbox');option.setAttribute('aria-checked',String(listColumns.includes(key)));menu.append(option);
  }
  const reset=contextMenuButton('恢复默认列',()=>{listColumns=[...defaultExplorerColumns];save();closeExplorerColumnsMenu(true)},true,'refresh');reset.classList.add('list-columns-reset');menu.append(reset);
  if(Object.keys(listColumnWidths).length)menu.append(contextMenuButton('恢复默认列宽',()=>{listColumnWidths={};applyExplorerColumnWidths();saveExplorerColumnWidths();closeExplorerColumnsMenu(true)},true,'refresh'));
  menu.hidden=false;trigger.setAttribute('aria-expanded','true');
  const anchor=trigger.getBoundingClientRect(),box=menu.getBoundingClientRect(),pointer=event.type==='contextmenu'&&(event.clientX||event.clientY);
  menu.style.left=Math.max(8,Math.min(pointer?event.clientX:anchor.right-box.width,innerWidth-box.width-8))+'px';
  menu.style.top=Math.max(8,Math.min(pointer?event.clientY:anchor.bottom+4,innerHeight-box.height-8))+'px';
  menu.firstElementChild.focus();
}
function applySidebar(){
  const mobile=window.innerWidth<=760;
  if(!mobile&&document.body.classList.contains('nav-open')){
    document.body.classList.remove('nav-open');$('navBackdrop').hidden=true;
    $('toggleNav').setAttribute('aria-expanded','false');
  }
  document.body.classList.toggle('sidebar-collapsed',sidebarCollapsed);
  const expanded=mobile?document.body.classList.contains('nav-open'):!sidebarCollapsed;
  $('sidebar').inert=!expanded;
  const label=expanded?'收起左侧导航':'展开左侧导航';
  explorerHint($('sidebarToggle'),label);$('sidebarToggle').setAttribute('aria-expanded',String(expanded));
}
function closeContextMenu(restoreFocus=false){
  cancelContextHover();
  $('contextMenu')?.cleanupShell?.();
  if($('contextMenu'))delete $('contextMenu').cleanupShell;
  $('contextSubmenu')?.remove();contextSubmenu=null;
  const menu=$('contextMenu');if(!menu||menu.hidden)return;
  menu.hidden=true;menu.classList.remove('resource-context-menu');menu.replaceChildren();
  if(restoreFocus&&contextReturnFocus?.isConnected)contextReturnFocus.focus();contextReturnFocus=null;
}

let explorerPathMenu=null;
function closeExplorerPathMenu(restoreFocus=false){
  const state=explorerPathMenu;if(!state)return;
  explorerPathMenu=null;state.controller?.abort();state.anchor.setAttribute('aria-expanded','false');
  const menu=$('explorerPathMenu');menu.hidden=true;menu.replaceChildren();
  if($('search').value&&$('explorerPathEditor').hidden)showDirectorySearch(true);
  if(restoreFocus&&state.anchor.isConnected)($('directorySearch').hidden?state.anchor:$('search')).focus();
}
function placeExplorerPathMenu(){
  if(!explorerPathMenu)return;
  const {anchor}=explorerPathMenu;
  if(!anchor.isConnected||anchor.closest('[hidden]')){closeExplorerPathMenu();return}
  const menu=$('explorerPathMenu'),box=anchor.getBoundingClientRect(),width=menu.getBoundingClientRect().width;
  const below=innerHeight-box.bottom-12,above=box.top-12,opensUp=below<Math.min(above,200);
  const height=Math.max(44,Math.min(320,opensUp?above:below));
  menu.style.setProperty('--path-menu-height',height+'px');
  menu.style.left=Math.max(8,Math.min(box.left,innerWidth-width-8))+'px';
  menu.style.top=(opensUp?Math.max(8,box.top-menu.getBoundingClientRect().height-4):box.bottom+4)+'px';
}
function openExplorerPathMenu(anchor){
  if(mutating||explorerBlockingDialog())return null;
  if(explorerPathMenu?.anchor===anchor){closeExplorerPathMenu(true);return null}
  closeContextMenu();closeExplorerPathMenu();
  const state={anchor,controller:null};explorerPathMenu=state;
  anchor.setAttribute('aria-expanded','true');$('explorerPathMenu').hidden=false;
  return state;
}
function renderExplorerPathMenu(state,items,notice=''){
  if(state!==explorerPathMenu)return;
  const menu=$('explorerPathMenu');menu.replaceChildren();
  if(notice){
    const status=document.createElement('div');status.className='path-menu-status';status.setAttribute('role','status');setExplorerCopy(status,notice);menu.append(status);
  }
  for(const item of items){
    const row=contextMenuButton(item.name,()=>{
      if(item.run)item.run();else{closeExplorerPathMenu();navigate(item.path,{targetRoot:item.root})}
    },true,item.icon||'folder');
    const label=document.createElement('span');label.className='path-menu-label';if(item.run||item.icon==='computer')setExplorerCopy(label,item.name);else label.textContent=item.name;
    row.replaceChildren(row.firstElementChild,label);
    if(item.run||item.icon==='computer')explorerCopyAttribute(row,'title',item.name);else row.title=item.title||item.path||item.name;
    if(item.current)row.setAttribute('aria-current','location');
    menu.append(row);
  }
  placeExplorerPathMenu();(menu.querySelector('[aria-current=location]')||menu.querySelector('button')||menu).focus();
}
function readExplorerFolderPage(path,requestRoot,offset,signal){
  return api('list',{Path:path,DirectoriesOnly:true,Sort:'name',Order:'asc',PageSize:50,Offset:offset,...(!showHidden&&{HideHidden:true})},requestRoot,signal);
}
async function readExplorerPathFolders(state,location,offset=0){
  if(state!==explorerPathMenu)return;
  state.controller?.abort();const controller=new AbortController();state.controller=controller;
  renderExplorerPathMenu(state,[],'正在读取文件夹…');
  try{
    const data=await readExplorerFolderPage(location.path,location.root,offset,controller.signal);
    if(controller.signal.aborted||state!==explorerPathMenu)return;
    const entries=(data.Entries||[]).filter(entry=>entry.Dir),items=entries.map(entry=>({
      name:entry.Name,path:entry.Path,root:location.root,icon:explorerIconKind(entry),
      current:location.current!==undefined&&sameBrowserPath(location.current,entry.Path)
    }));
    if(location.roots&&offset===0)items.unshift({name:'此电脑',path:'',root:'',icon:'computer'});
    if(offset>0)items.push({name:'上一页文件夹',icon:'back',run:()=>readExplorerPathFolders(state,location,offset-50)});
    if(offset+(data.Entries||[]).length<data.Total)items.push({name:'下一页文件夹',icon:'forward',run:()=>readExplorerPathFolders(state,location,offset+50)});
    renderExplorerPathMenu(state,items,items.length?'':'暂无子目录');
  }catch(error){
    if(error.name!=='AbortError')renderExplorerPathMenu(state,[{name:'重试',icon:'refresh',run:()=>readExplorerPathFolders(state,location,offset)}],error.message||'无法读取目录');
  }
}
function openExplorerPathFolderMenu(anchor,location){
  const state=openExplorerPathMenu(anchor);
  if(state)readExplorerPathFolders(state,location);
}
function openExplorerPathRoots(){
  if(local){openExplorerPathFolderMenu($('explorerPathRoots'),{path:'',root:'',roots:true});return}
  const state=openExplorerPathMenu($('explorerPathRoots'));
  if(state)renderExplorerPathMenu(state,(boot.Roots||[]).map(share=>({name:sharedLocationName(share.ID),path:'',root:share.ID,icon:'shared',current:share.ID===root})),'');
}
function openExplorerPathRecent(){
  const state=openExplorerPathMenu($('explorerPathRecent'));if(!state)return;
  const items=[];
  if(local&&!$('explorerPathEdit').offsetWidth)items.push({name:'编辑路径',icon:'edit',run:startExplorerPathEditor});
  for(const location of [{path,root},...history.slice().reverse(),...future.slice().reverse()]){
    if(items.some(item=>item.root===location.root&&Boolean(item.path)===Boolean(location.path)&&sameBrowserPath(item.path,location.path)))continue;
    const name=local?(location.path||'此电脑'):sharedLocationName(location.root)+(location.path?'/'+location.path:'');
    items.push({...location,name,icon:location.path?'folder':local?'computer':'shared',current:items.length===0});
    if(items.length===20)break;
  }
  renderExplorerPathMenu(state,items);
}
function explorerPathChevron(name,run){
  const chevron=button('',run,'path-chevron');chevron.append(controlIcon('forward'));
  explorerHint(chevron,'查看 {name} 的子文件夹',{name});chevron.setAttribute('aria-haspopup','menu');
  chevron.setAttribute('aria-expanded','false');chevron.setAttribute('aria-controls','explorerPathMenu');
  return chevron;
}
function explorerPathLocations(){
  if(local&&!path)return [{name:'此电脑',path:'',root:''}];
  const windows=local&&separator()==='\\',parts=(windows?path.split(/[\\/]/):path.split('/')).filter(Boolean);
  const unc=windows&&/^(\\\\|\/\/)/.test(path),start=unc&&(!canUseNativePrograms()||/^wsl(?:\.localhost|\$)$/i.test(parts[0]))?1:0;
  const locations=local?(windows?[]:[{name:'/',path:'/',root:''}]):[{name:sharedLocationName(root),path:'',root}];
  for(let index=start;index<parts.length;index++){
    const names=parts.slice(0,index+1);
    const target=unc?'\\\\'+names.join('\\'):!local?names.join('/'):windows?names.join('\\')+(index===0?'\\':''):'/'+names.join('/');
    locations.push({name:parts[index],path:target,root});
  }
  return locations;
}
function fitExplorerPath(){
  const crumbs=$('crumbs'),width=crumbs.clientWidth*explorerZoom();if(!width)return;
  const segments=[...crumbs.querySelectorAll('.path-segment')],overflow=$('explorerPathOverflow');
  if(!segments.length||!overflow)return;
  crumbs.classList.remove('path-fit-current');overflow.hidden=false;
  for(const segment of segments)segment.hidden=false;
  const widths=segments.map(segment=>segment.getBoundingClientRect().width);
  let total=widths.reduce((sum,value)=>sum+value,0);
  const overflowWidth=overflow.getBoundingClientRect().width;
  overflow.hidden=true;
  if(total>width&&segments.length>2){
    overflow.hidden=false;total+=overflowWidth;
    for(let index=1;index<segments.length-1&&total>width;index++){
      segments[index].hidden=true;total-=widths[index];
    }
  }
  // At narrow widths even the root and the current folder may not fit.
  // Keep every omitted segment accessible through the overflow menu.
  if(total>width&&segments.length>1&&width<Math.max(168*explorerZoom(),widths[0]+overflowWidth+74*explorerZoom())){
    if(overflow.hidden){overflow.hidden=false;total+=overflowWidth}
    segments[0].hidden=true;total-=widths[0];
  }
  // Keep the current folder visible until even one character would be clipped.
  if(total>width&&width<overflowWidth+22*explorerZoom()){
    overflow.hidden=false;segments.at(-1).hidden=true;
  }
  crumbs.classList.toggle('path-fit-current',total>width);
  placeExplorerPathMenu();
}
function breadcrumb(){
  $('explorerPathEdit').hidden=!local;
  const crumbs=$('crumbs'),locations=explorerPathLocations(),nodes=[];
  for(const [index,location] of locations.entries()){
    const segment=document.createElement('div');segment.className='path-segment';
    const link=button(location.name,()=>navigate(location.path,{targetRoot:location.root}),'path-segment-link');
    if(local&&!location.path){setExplorerCopy(link,'此电脑');explorerCopyAttribute(link,'title','此电脑')}else link.title=location.path||location.name;
    if(index===locations.length-1)link.setAttribute('aria-current','location');
    if(local||writable())setExplorerDropFolder(link,location.path,location.root);
    segment.append(link);
    if(location.path||!local)segment.append(explorerPathChevron(location.name,event=>{
      openExplorerPathFolderMenu(event.currentTarget,{...location,current:locations[index+1]?.path});
    }));
    nodes.push(segment);
  }
  const overflow=button('…',event=>{
    const state=openExplorerPathMenu(event.currentTarget);
    if(state)renderExplorerPathMenu(state,locations.filter((_,index)=>nodes[index].hidden));
  },'path-chevron path-overflow');
  overflow.id='explorerPathOverflow';overflow.hidden=true;explorerHint(overflow,'显示省略的上级目录');
  overflow.setAttribute('aria-haspopup','menu');
  overflow.setAttribute('aria-expanded','false');overflow.setAttribute('aria-controls','explorerPathMenu');
  crumbs.replaceChildren(...nodes);nodes[0]?.after(overflow);
  fitExplorerPath();
}
function startExplorerPathEditor(){
  if(!local||mutating)return;
  closeExplorerPathMenu();closeContextMenu();
  showDirectorySearch(false);
  $('explorerPathTrail').hidden=true;$('explorerPathEditor').hidden=false;
  const field=$('location');field.value=path;field.focus();field.select();
}
function closeExplorerPathEditor(restoreFocus=false){
  if($('explorerPathEditor').hidden)return;
  $('explorerPathEditor').hidden=true;$('explorerPathTrail').hidden=false;
  if(local)$('location').value=path;
  showDirectorySearch(!!$('search').value);
  if(restoreFocus)($('directorySearch').hidden?$('explorerPathEdit'):$('search')).focus();
}
function initializeExplorerPathBar(){
  const bar=$('explorerPathBar'),menu=$('explorerPathMenu'),field=$('location');
  $('explorerPathRoots').append(controlIcon('forward'));$('explorerPathRoots').onclick=openExplorerPathRoots;
  $('explorerPathRecent').append(controlIcon('forward'));$('explorerPathRecent').onclick=openExplorerPathRecent;
  $('explorerPathEdit').append(controlIcon('edit'));$('explorerPathEdit').onclick=startExplorerPathEditor;
  $('explorerPathTrail').onclick=event=>{
    if(event.target===$('explorerPathTrail')||event.target===$('crumbs'))startExplorerPathEditor();
  };
  $('go').onclick=async()=>{
    if(!local)return;
    const editing=!$('explorerPathEditor').hidden,tab=activeFileTab;
    const opened=await navigate(field.value);
    if(editing&&opened&&activeFileTab===tab)$('explorerPathEdit').focus();
  };
  field.onkeydown=event=>{
    if(event.key==='Enter'&&!event.isComposing&&event.keyCode!==229){event.preventDefault();$('go').click()}
  };
  document.addEventListener('pointerdown',event=>{
    if(!bar.contains(event.target)&&!menu.contains(event.target)&&!event.target.closest?.('#findPanel,#findPreview')){
      closeExplorerPathMenu();closeExplorerPathEditor();
      if(!$('directorySearch').hidden&&!$('search').value)showDirectorySearch(false);
    }
  },true);
  document.addEventListener('keydown',event=>{
    if($('app').hidden||viewingRecycleBin()||explorerBlockingDialog()||event.isComposing)return;
    const key=event.key.toLowerCase(),action=explorerShortcuts.match(event);
    if(local&&action==='location'){
      event.preventDefault();startExplorerPathEditor();
    }else if(action==='recent'||event.altKey&&key==='arrowdown'&&bar.contains(document.activeElement)){
      event.preventDefault();closeExplorerPathEditor();showDirectorySearch(false);openExplorerPathRecent();
    }else if(key==='escape'&&(explorerPathMenu||!$('explorerPathEditor').hidden)){
      event.preventDefault();event.stopImmediatePropagation();
      if(explorerPathMenu)closeExplorerPathMenu(true);else closeExplorerPathEditor(true);
    }
  },true);
  menu.onkeydown=event=>{
    if(event.key==='Tab'){closeExplorerPathMenu(true);return}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();
    const rows=[...menu.querySelectorAll('button')],index=rows.indexOf(document.activeElement);
    if(!rows.length)return;
    const next=event.key==='Home'?0:event.key==='End'?rows.length-1:index<0?(event.key==='ArrowDown'?0:rows.length-1):
      (index+(event.key==='ArrowDown'?1:rows.length-1))%rows.length;
    rows[next].focus();
  };
  if(window.ResizeObserver){
    // Fitting changes the visible segments and can change the trail's height.
    // Only a new available width requires another pass.
    let lastWidth,frame;
    new ResizeObserver(([entry])=>{
      if(entry.contentRect.width===lastWidth)return;
      lastWidth=entry.contentRect.width;
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(fitExplorerPath);
    }).observe($('crumbs'));
  }
  window.addEventListener('resize',fitExplorerPath);
  window.addEventListener('scroll',placeExplorerPathMenu,{passive:true});
  window.addEventListener('pagehide',()=>closeExplorerPathMenu());
}

async function copyResourcePath(value){
  try{if(!navigator.clipboard?.writeText)throw Error();await navigator.clipboard.writeText(value);say('已复制路径')}
  catch{$('copyValue').value=value;setExplorerCopy($('copyDialog').querySelector('h2'),'复制路径');setExplorerCopy($('copyDialog').querySelector('p'),'可选中并复制下面的路径。');$('copyDialog').showModal();$('copyValue').select()}
}
function presentContextMenu(event,target){
  const menu=$('contextMenu');menu.hidden=false;
  const anchor=(event.target.closest?.('.entry-more,.quick-access-more')||target)?.getBoundingClientRect(),keyboard=event.type==='keydown'||event.type==='click',x=keyboard?(anchor?.left||12):event.clientX,y=keyboard?(anchor?.bottom||12):event.clientY;
  placeExplorerMenu(menu,x,y);menu.querySelector('button:not(:disabled)')?.focus();
}
function showQuickAccessContext(event,folder,target){
  event.preventDefault();event.stopPropagation();closeContextMenu();if(!local||explorerBlockingDialog())return;
  contextReturnFocus=target;const menu=$('contextMenu');
  const index=favorites.indexOf(folder),movable=!mutating&&!quickAccessSaving&&index>=0;
  for(const [label,run,enabled] of [['打开目录',()=>openSidebarLocation(folder),!loading&&!mutating],['在新标签页打开',()=>openFileTab({root:'',path:folder}),!mutating],['移到顶部',()=>moveQuickAccess(folder,favorites[0]),movable&&index>0],['上移一位',()=>moveQuickAccess(folder,favorites[index-1]),movable&&index>0],['下移一位',()=>moveQuickAccess(folder,favorites[index+1],true),movable&&index<favorites.length-1],['移到底部',()=>moveQuickAccess(folder,favorites.at(-1),true),movable&&index<favorites.length-1],['从快速访问取消固定',()=>setQuickAccess(folder,false),!quickAccessSaving]])menu.append(contextMenuButton(label,()=>{closeContextMenu();run()},enabled));
  presentContextMenu(event,target);
}

let navigationSortClickUntil=0,navigationPointerCleanup=null;
function navigationSortClickBlocked(){return Date.now()<navigationSortClickUntil}
function reorderNavigation(values,source,target,after=false,key=value=>value){
  if(source===target)return null;
  const from=values.findIndex(value=>key(value)===source);if(from<0||!values.some(value=>key(value)===target))return null;
  const next=[...values],item=next.splice(from,1)[0],to=next.findIndex(value=>key(value)===target)+(after?1:0);next.splice(to,0,item);
  return next.every((value,index)=>value===values[index])?null:next;
}
function clearNavigationSortMarks(){for(const row of document.querySelectorAll('.sort-before,.sort-after'))row.classList.remove('sort-before','sort-after')}
function bindNavigationSort(row,kind,key,axis,move,busy){
  // Pointer dragging also works on button-based tabs where native HTML drag
  // may be swallowed by the browser. Touch keeps normal scrolling + menus.
  row.draggable=false;row.dataset.sortAxis=axis;row.dataset.navigationSortKind=kind;row.navigationSortKey=key;
  row.addEventListener('click',event=>{if(navigationSortClickBlocked()){event.preventDefault();event.stopImmediatePropagation()}},{capture:true});
  row.addEventListener('pointerdown',event=>{
    if(event.button!==0||event.pointerType==='touch'||busy()||event.target.closest?.('.tab-close,.tab-more,.quick-access-more'))return;
    navigationPointerCleanup?.();const pointer=event.pointerId,startX=event.clientX,startY=event.clientY;let dragging=false,target=null,after=false;
    const finish=commit=>{
      document.removeEventListener('pointermove',onMove,true);document.removeEventListener('pointerup',onUp,true);document.removeEventListener('pointercancel',onCancel,true);document.removeEventListener('keydown',onKey,true);navigationPointerCleanup=null;
      if(row.hasPointerCapture?.(pointer))row.releasePointerCapture(pointer);
      row.classList.remove('navigation-dragging');clearNavigationSortMarks();
      if(dragging){navigationSortClickUntil=Date.now()+250;if(commit&&row.isConnected&&target?.isConnected&&!busy())move(key,target.navigationSortKey,after)}
    };
    const onMove=e=>{
      if(e.pointerId!==pointer)return;if(busy()){finish(false);return}
      if(!dragging&&Math.hypot(e.clientX-startX,e.clientY-startY)<7)return;
      if(!dragging){dragging=true;closeContextMenu();row.classList.add('navigation-dragging');row.setPointerCapture?.(pointer)}
      e.preventDefault();clearNavigationSortMarks();target=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-navigation-sort-kind]');
      if(target?.dataset.navigationSortKind!==kind||target===row){target=null;return}
      const box=target.getBoundingClientRect();after=axis==='x'?e.clientX>box.left+box.width/2:e.clientY>box.top+box.height/2;target.classList.add(after?'sort-after':'sort-before');
      const scroller=axis==='x'?$('fileTabs'):$('sidebar'),area=scroller.getBoundingClientRect(),position=axis==='x'?e.clientX:e.clientY,start=axis==='x'?area.left:area.top,end=axis==='x'?area.right:area.bottom;
      const step=position<start+28?-18:position>end-28?18:0;if(axis==='x')scroller.scrollLeft+=step;else scroller.scrollTop+=step;
    };
    const onUp=e=>{if(e.pointerId===pointer)finish(true)},onCancel=e=>{if(e.pointerId===pointer)finish(false)},onKey=e=>{if(e.key==='Escape'){e.preventDefault();finish(false)}};
    navigationPointerCleanup=()=>finish(false);document.addEventListener('pointermove',onMove,{capture:true,passive:false});document.addEventListener('pointerup',onUp,true);document.addEventListener('pointercancel',onCancel,true);document.addEventListener('keydown',onKey,true);
  });

}
async function moveQuickAccess(source,target,after=false){
  if(!local||mutating||quickAccessSaving)return;
  const next=reorderNavigation(favorites,source,target,after);if(!next)return;
  const previous=[...favorites];quickAccessSaving=true;favorites=next;side();
  const saved=await savePreferences({favorites:[...favorites]});quickAccessSaving=false;
  if(!saved){favorites=previous;side();return}
  side();try{localStorage.setItem('hamster.files.favorites',JSON.stringify(favorites))}catch{}say('快速访问顺序已保存');
}
function showFileTabContext(event,id,target){
  event.preventDefault();event.stopPropagation();closeContextMenu();if(explorerBlockingDialog())return;
  const tab=fileTabs.find(item=>item.id===id),index=fileTabs.indexOf(tab);if(!tab)return;
  contextReturnFocus=target;const menu=$('contextMenu'),ready=!mutating;
  const refresh=async()=>{
    if(window.explorerPanes?.refresh(id))return;
    if(id!==activeFileTab)await switchFileTab(id);
    else if(tab.bin)$('recycleRefresh').click();
    else await navigate(path,{remember:false,page:offset});
  };
  for(const [label,run,enabled]of [['新建标签页',()=>openFileTab({root:tab.root,path:tab.path}),ready&&fileTabs.length<maxFileTabs],['复制标签页',()=>duplicateFileTab(id),ready&&!tab.bin&&fileTabs.length<maxFileTabs],['刷新标签页',refresh,ready&&!loading],['向左移动',()=>moveFileTab(id,fileTabs[index-1]?.id),ready&&index>0],['向右移动',()=>moveFileTab(id,fileTabs[index+1]?.id,true),ready&&index<fileTabs.length-1],['关闭标签页',()=>closeFileTab(id),ready&&fileTabs.length>1],['关闭其他标签页',()=>closeRelatedFileTabs(id),ready&&fileTabs.length>1],['关闭右侧标签页',()=>closeRelatedFileTabs(id,true),ready&&index<fileTabs.length-1]]){
    menu.append(contextMenuButton(label,()=>{closeContextMenu();run()},enabled));
  }
  window.explorerPanes?.menu(menu,tab);
  presentContextMenu(event,target);
}
let explorerPlaces={Home:null,WSL:[],Mapped:[],Saved:[],Available:[]},explorerPlacesBusy=false,explorerNetworkSaving=false,explorerNetworkRevision=0;
function isExplorerNetworkServer(folder){
  return local&&boot?.Platform==='windows'&&/^(?:\\\\|\/\/)[\w][\w.-]*[\\/]*$/.test(folder);
}
function updateExplorerPlaceSelection(){
  for(const location of document.querySelectorAll('.explorer-place-open'))location.classList.toggle('active',sidebarMatches(location.dataset.path));
}
function renderExplorerPlaces(){
  const renderBranches=(list,entries)=>{
    const existing=new Map([...list.children].map(branch=>[branch.dataset.path,branch]));
    const branches=entries.map(entry=>existing.get(entry.Path)||createExplorerDriveBranch(entry));
    if(branches.length!==list.children.length||branches.some((branch,i)=>branch!==list.children[i]))list.replaceChildren(...branches);
    list.hidden=!branches.length||$('roots').hidden;
  };
  renderBranches($('explorerUserFolder'),explorerPlaces.Home?[explorerPlaces.Home]:[]);
  renderBranches($('explorerWSLList'),explorerPlaces.WSL);
  const network=$('explorerNetworkList');
  network.replaceChildren();
  const add=(list,{Path,Name,Kind,Drive,Remote},saved=false)=>{
    const row=document.createElement('div'),label=document.createElement('span');
    row.className='explorer-place-row';label.textContent=Name;
    const open=button('',()=>openSidebarLocation(Path),'explorer-place-open');
    open.append(explorerIcon(Kind),label);open.title=Name===Path?Path:Name+' · '+Path;open.dataset.path=Path;
    setExplorerDropFolder(open,Path,'');
    open.onauxclick=event=>{if(event.button===1){event.preventDefault();openFileTab({root:'',path:Path})}};
    row.append(open);
    if(Drive&&Remote){
      const disconnect=button('',async()=>{
        const message=explorerText('断开 {drive} 与 {path} 的连接？这也会移除该盘符的自动重连设置。',{drive:Drive,path:Remote});
        if(await window.hamsterConfirm(message,{confirmText:'断开连接',danger:true}))
          updateExplorerNetworkLocation({Action:'disconnect',Drive,Path:Remote});
      },'explorer-place-remove network-disconnect');
      disconnect.append(controlIcon('eject'));explorerHint(disconnect,'断开网络驱动器 {drive}',{drive:Drive});
      disconnect.disabled=explorerNetworkSaving;row.append(disconnect);
    }
    if(saved){
      const remove=button('',()=>updateExplorerNetworkLocation({Action:'remove',Path}),'explorer-place-remove');
      remove.append(controlIcon('close'));explorerCopyAttribute(remove,'title','移除网络位置');explorerCopyAttribute(remove,'aria-label','移除网络位置 {path}',{path:Path});remove.disabled=explorerNetworkSaving;
      row.append(remove);
    }
    list.append(row);
  };
  for(const entry of explorerPlaces.Mapped)add(network,entry);
  for(const folder of explorerPlaces.Saved)add(network,{Path:folder,Name:folder,Kind:'network'},true);
  if(!network.children.length){
    const empty=document.createElement('p');empty.className='explorer-network-empty';setExplorerCopy(empty,'可添加共享文件夹、SFTP、WebDAV 或 FTP');network.append(empty);
  }
  updateExplorerPlaceSelection();
}
let explorerPlacesRefreshPending=false;
async function refreshExplorerPlaces(){
  if(!canUseNativePrograms()||boot.Platform!=='windows'||window.toolboxDesktopMedia?.standalone)return;
  if(explorerPlacesBusy){explorerPlacesRefreshPending=true;return}
  const revision=explorerNetworkRevision;
  $('explorerPlacesRefresh').hidden=false;
  explorerPlacesBusy=true;$('explorerNetwork').hidden=false;$('explorerPlacesRefresh').disabled=true;
  try{
    const data=await api('windows-locations',{Action:'list'});
    if(revision!==explorerNetworkRevision)return;
    explorerPlaces.Home=data.Home?.Path?data.Home:null;
    for(const key of ['WSL','Mapped','Available'])explorerPlaces[key]=Array.isArray(data[key])?data[key]:[];
    explorerPlaces.Saved=Array.isArray(data.Saved)?data.Saved:[];
    if($('explorerNetworkDialog').open){renderNetworkDrives();syncNetworkControls()}
    renderExplorerPlaces();
  }catch(error){if(error.status!==401)say('读取 Windows 位置失败：{error}',true,false,{error:()=>explorerText(error.message)})}
  finally{
    explorerPlacesBusy=false;$('explorerPlacesRefresh').disabled=false;
    if(explorerPlacesRefreshPending){explorerPlacesRefreshPending=false;refreshExplorerPlaces()}
  }
}
function applyExplorerSidebarGroups(){
  for(const trigger of document.querySelectorAll('[data-sidebar-group]')){
    const group=trigger.dataset.sidebarGroup,expanded=sidebarGroups[group]??(group!=='network');
    trigger.setAttribute('aria-expanded',String(expanded));
    for(const id of trigger.getAttribute('aria-controls').split(' ')){
      const list=$(id);
      list.hidden=!expanded||(group==='roots'&&id!=='roots'&&!list.childElementCount);
    }
  }
}
function setExplorerSidebarGroup(trigger,expanded){
  if(trigger.getAttribute('aria-expanded')===String(expanded))return;
  const group=trigger.dataset.sidebarGroup;
  sidebarGroups[group]=expanded;
  applyExplorerSidebarGroups();cacheExplorerView();savePreferences({sidebarGroups:{[group]:expanded}});
}
function explorerSFTPToken(){
  const token=canUseNativePrograms()&&boot?.ToolboxURL&&new URL(boot.ToolboxURL,location.href).searchParams.get('session');
  if(!token)throw Error('无法验证本机工具箱会话，请重新打开资源管理器');
  return token;
}
let explorerSFTPRequest=0;
async function loadExplorerSFTPProfiles(){
  const select=$('explorerSFTPProfile'),revision=++explorerSFTPRequest;
  select.disabled=true;
  select.replaceChildren(new Option(explorerText('正在加载…'),''));
  try{
    const response=await fetch('/api/servers',{
      method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':explorerSFTPToken()},
      body:JSON.stringify({Action:'list'})
    });
    if(!response.ok)throw Error((await response.text()).trim()||'读取失败，可重试');
    const {Profiles}=await response.json();
    if(revision!==explorerSFTPRequest)return;
    const add=new Option('','new');
    setExplorerCopy(add,'添加服务器');
    const options=(Profiles||[]).filter(p=>/^[a-f0-9]{48}$/.test(p.ID))
      .map(p=>new Option(p.Name+' · '+p.User+'@'+p.Host+':'+p.Port,p.ID));
    select.replaceChildren(...options,add);
    select.disabled=false;
  }catch(error){
    if(revision!==explorerSFTPRequest)return;
    select.replaceChildren(new Option(explorerText('读取失败，可重试'),''));
    throw error;
  }
}
function openExplorerSFTP(){
  const select=$('explorerSFTPProfile'),id=select.value;
  if(select.disabled||!id)throw Error('读取失败，可重试');
  if(id!=='new'&&!/^[a-f0-9]{48}$/.test(id))throw Error('服务器已不存在，请刷新列表');
  const url=new URL('/servers.html',location.href);
  url.searchParams.set('session',explorerSFTPToken());
  url.searchParams.set('sftp',id);
  location.assign(url.href);
}
function networkDialogError(message){
  const status=$('explorerNetworkError');
  setExplorerCopy(status,message);status.hidden=!message;
}
function syncNetworkControls(){
  const form=$('explorerNetworkForm'),mode=form.dataset.protocol,save=$('explorerNetworkSave');
  const busy=explorerNetworkSaving;
  form.setAttribute('aria-busy',String(busy));
  for(const control of form.elements)control.disabled=busy||!!control.closest('[hidden]');
  $('explorerNetworkCancel').disabled=false;
  setExplorerCopy($('explorerNetworkCancel'),busy?'关闭':'取消');
  $('explorerNetworkPending').hidden=!busy;
  const credentials=Boolean($('explorerNetworkUser').value.trim()&&$('explorerNetworkPassword').value);
  const remember=$('explorerNetworkRemember');
  remember.disabled=busy||mode!=='smb'||!credentials;
  if(!credentials||mode!=='smb')remember.checked=false;
  if(mode==='sftp'&&!$('explorerSFTPProfile').value)$('explorerSFTPProfile').disabled=save.disabled=true;
  const drive=$('explorerNetworkDrive');
  if((mode==='dav'&&!drive.value)||drive.selectedOptions[0]?.disabled)save.disabled=true;
  if(mode==='smb'&&($('explorerNetworkDrive').value||$('explorerNetworkUser').value||$('explorerNetworkPassword').value))$('explorerNetworkBookmark').disabled=true;
  setExplorerCopy(save,busy?'正在处理…':mode==='sftp'?'前往终端':mode==='ftp'?'在 Windows 中打开':'连接');
  $('explorerNetworkAdd').disabled=busy;
}
function renderNetworkDrives(){
  const drive=$('explorerNetworkDrive'),selected=drive.value,optional=$('explorerNetworkForm').dataset.protocol==='smb';
  const options=explorerPlaces.Available.map(letter=>new Option(letter,letter));
  if(optional||!options.length){
    const empty=new Option('','');
    setExplorerCopy(empty,optional?'不分配盘符':'无可用盘符');options.unshift(empty);
  }
  if(selected&&!explorerPlaces.Available.includes(selected)){
    const missing=new Option(selected,selected);missing.disabled=true;options.unshift(missing);
    networkDialogError('该盘符已被占用，请刷新后重新选择');
  }
  drive.replaceChildren(...options);
  if(selected)drive.value=selected;
}
async function selectNetworkProtocol(mode){
  const form=$('explorerNetworkForm'),input=$('explorerNetworkPath');
  const smb=mode==='smb',sftp=mode==='sftp',dav=mode==='dav';
  const hints={
    smb:'输入服务器可查看共享目录。分配盘符时请填写完整的共享路径。',
    sftp:'选择 SSH 配置或添加服务器，确认连接后打开远程文件。',
    dav:'使用 HTTPS 地址映射网络驱动器，需要 Windows WebClient 服务。',
    ftp:'FTP 将在 Windows 文件资源管理器中打开。FTP 不加密，请勿在地址中填写账号或密码。'
  };
  if(explorerNetworkSaving)return;
  networkDialogError('');
  form.dataset.protocol=mode;
  for(const tab of form.querySelectorAll('[data-protocol]'))tab.setAttribute('aria-pressed',String(tab.dataset.protocol===mode));
  $('explorerNetworkFields').hidden=sftp;
  $('explorerSFTPFields').hidden=!sftp;
  $('explorerNetworkDriveField').hidden=$('explorerNetworkCredentials').hidden=!smb&&!dav;
  $('explorerNetworkRememberRow').hidden=$('explorerNetworkBookmark').hidden=$('explorerNetworkNative').hidden=!smb;
  setExplorerCopy($('explorerNetworkHint'),hints[mode]);
  setExplorerCopy($('explorerNetworkPathLabel'),smb?'服务器或共享路径':'服务器地址');
  input.value=$('explorerNetworkUser').value=$('explorerNetworkPassword').value='';
  $('explorerNetworkDrive').value='';
  explorerCopyAttribute(input,'placeholder',smb?'\\\\NAS 或 \\\\NAS\\共享目录':dav?'https://server.example.com/dav/':'ftp://server.example.com/');
  renderNetworkDrives();
  if(sftp){
    const ready=loadExplorerSFTPProfiles();
    syncNetworkControls();
    try{await ready}
    catch(error){if(form.dataset.protocol===mode&&$('explorerNetworkDialog').open)networkDialogError(error.message)}
  }
  syncNetworkControls();
}
async function updateExplorerNetworkLocation(request){
  if(!canUseNativePrograms()||boot?.Platform!=='windows'||explorerNetworkSaving)return;
  const dialog=$('explorerNetworkDialog'),action=request.Action;
  explorerNetworkSaving=true;explorerNetworkRevision++;
  syncNetworkControls();networkDialogError('');
  for(const remove of $('explorerNetworkList').querySelectorAll('.explorer-place-remove'))remove.disabled=true;
  try{
    const result=await api('windows-locations',request);
    if(result?.Cancelled)return;
    const foreground=dialog.open;
    if(foreground)dialog.close();
    if(action==='open-ftp'){say('已请求在 Windows 中打开 FTP');return}
    setExplorerSidebarGroup($('explorerNetworkToggle'),true);
    if(action==='add'||action==='remove'){
      explorerPlaces.Saved=Array.isArray(result)?result:[];
      return;
    }
    if(action==='connect'&&foreground&&result.Path)await openSidebarLocation(result.Path,{force:true});
    else if((action==='dialog'||action==='connect')&&!path)await navigate('',{force:true,remember:false});
    if(action==='connect'&&!foreground)say('已连接');
    if(action==='disconnect'){
      if(!path||path.slice(0,2).toUpperCase()===request.Drive)await navigate('',{force:true});
      say('已断开网络驱动器 {drive}',false,false,{drive:request.Drive});
    }
    if(result.Warning)say(result.Warning,true);
    refreshExplorerPlaces();loadExplorerDrives();
  }catch(error){
    if(dialog.open)networkDialogError(error.message);
    else if(error.status!==401)say(error.message,true);
    if(action==='connect'||action==='disconnect')refreshExplorerPlaces();
  }finally{
    explorerNetworkSaving=false;syncNetworkControls();renderExplorerPlaces();
  }
}
function initializeExplorerPlaces(){
  const dialog=$('explorerNetworkDialog'),form=$('explorerNetworkForm'),input=$('explorerNetworkPath'),add=$('explorerNetworkAdd');
  add.append(controlIcon('plus'));$('explorerPlacesRefresh').append(controlIcon('refresh'));
  $('explorerPlacesRefresh').onclick=()=>{refreshExplorerPlaces();if(!$('roots').hidden)loadExplorerDrives()};
  add.onclick=()=>{
    if(!canUseNativePrograms()||boot?.Platform!=='windows'||explorerNetworkSaving)return;
    form.reset();selectNetworkProtocol('smb');dialog.showModal();input.focus();refreshExplorerPlaces();
  };
  for(const tab of form.querySelectorAll('[data-protocol]'))tab.onclick=()=>{
    if(tab.dataset.protocol!==form.dataset.protocol||tab.dataset.protocol==='sftp'&&$('explorerSFTPProfile').disabled)selectNetworkProtocol(tab.dataset.protocol);
  };
  form.addEventListener('input',syncNetworkControls);
  $('explorerNetworkCancel').onclick=()=>dialog.close();
  $('explorerNetworkNative').onclick=()=>updateExplorerNetworkLocation({Action:'dialog'});
  $('explorerNetworkBookmark').onclick=()=>{if(input.reportValidity())updateExplorerNetworkLocation({Action:'add',Path:input.value.trim()})};
  $('explorerNetworkDrive').addEventListener('change',()=>{networkDialogError('');syncNetworkControls()});
  dialog.addEventListener('close',()=>{
    explorerSFTPRequest++;form.reset();$('explorerSFTPProfile').replaceChildren();add.focus();
  });
  form.onsubmit=event=>{
    event.preventDefault();
    if(explorerNetworkSaving||$('explorerNetworkSave').disabled)return;
    const mode=form.dataset.protocol,Path=input.value.trim();
    if(mode==='sftp'){
      try{openExplorerSFTP()}catch(error){networkDialogError(error.message)}
      return;
    }
    if(mode==='ftp'){updateExplorerNetworkLocation({Action:'open-ftp',Path});return}
    if(mode==='smb'&&!/^(?:\\\\|\/\/)/.test(Path)){networkDialogError('请输入 Windows 网络路径，例如 \\\\NAS 或 \\\\NAS\\共享目录');return}
    if(mode==='dav'&&!/^https:\/\//i.test(Path)){networkDialogError('请输入以 https:// 开头的 WebDAV 地址');return}
    const Drive=$('explorerNetworkDrive').value,Username=$('explorerNetworkUser').value.trim();
    updateExplorerNetworkLocation({Action:'connect',Path,Drive,Username,Password:$('explorerNetworkPassword').value,
      Remember:mode==='smb'&&$('explorerNetworkRemember').checked});
  };
}
window.addEventListener('hamster-explorer-ready',refreshExplorerPlaces);
let explorerTerminalOpening=false;
async function openExplorerTerminal(folder){
  if(!canUseNativePrograms()||!folder||loading||mutating||explorerTerminalOpening)return;
  explorerTerminalOpening=true;
  try{
    const token=new URL(boot.ToolboxURL,location.href).searchParams.get('session');
    if(!token)throw Error('无法验证本机工具箱会话，请重新打开资源管理器');
    // CMD cannot use a UNC path as its working directory. Leave network
    // shares and WSL paths to the existing Windows shell selection.
    const shell=boot.Platform==='windows'&&/^[A-Za-z]:[\\/]/.test(folder)?'cmd':undefined;
    const response=await fetch('/api/servers',{
      method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':token},
      body:JSON.stringify({Action:'local-connect',Path:folder,Shell:shell})
    });
    if(!response.ok)throw Error((await response.text()).trim()||'无法启动本机终端');
    const session=await response.json();
    if(!session.Local||!/^[a-f0-9]{48}$/.test(session.ID))throw Error('无法打开本机终端会话');
    if(window.hamsterDesktop?.openTerminalWindow){
      try{await window.hamsterDesktop.openTerminalWindow(session.ID);return}catch{}
    }
    const url=new URL('/servers.html',location.href);
    url.searchParams.set('session',token);
    url.searchParams.set('terminal',session.ID);
    location.assign(url.href);
  }catch(error){say(error.message,true)}finally{explorerTerminalOpening=false}
}
function addExplorerFolderActions(add,folder,{enabled=true,containing=false}={}){
  if(!local||!folder||isExplorerNetworkServer(folder))return;
  const pinned=inQuickAccess(folder);
  add(containing?'使用工具箱处理所在文件夹':'使用工具箱处理',()=>showToolboxLauncher(folder),enabled,'toolbox');
  const pinLabel=containing?(pinned?'所在文件夹已在快速访问中':'将所在文件夹添加到快速访问'):(pinned?'已在快速访问中':'添加到快速访问');
  add(pinLabel,()=>setQuickAccess(folder),enabled&&!quickAccessSaving&&!pinned,'plus');
  if(canUseNativePrograms()){
    add(containing?'在本地文件管理器打开所在文件夹':'在本地文件管理器打开',()=>openExplorerLocalFolder(folder),enabled&&!nativeOpening,'external');
    add(containing?'在终端打开所在文件夹':'在终端打开',()=>openExplorerTerminal(folder),enabled&&!explorerTerminalOpening,'terminal');
  }
}
let shellPins=[],shellPinHints=[];
function windowsShellEnabled(){
  return canUseNativePrograms()&&boot?.WindowsShell===true&&!window.toolboxDesktopMedia?.standalone;
}
// Ask the isolated Windows Shell worker only about drives with no capacity
// information, or a drive we just failed to open. Never infer a lock from I/O errors.
function explorerDriveRoot(folder){
  return windowsShellEnabled()&&/^[A-Za-z]:[\\/]/.test(folder)?folder[0].toUpperCase()+':\\':'';
}
async function queryExplorerDrives(paths,action='drive-status',signal){
  const data=await api('explorer-shell',{Action:action,Items:paths.map(Path=>({Path}))},'',signal);
  return new Map((data.Drives||[]).map(d=>[d.Path,d.State]));
}
function markDriveLocks(states){
  let repaint=false,sidebar=false;
  for(const drive of new Set([...(explorerDrives||[]),...(!path?rows:[])])){
    if(drive.Kind!=='drive'||!states.has(drive.Path))continue;
    const locked=states.get(drive.Path)==='locked';
    if(Boolean(drive.Locked)===locked)continue;
    drive.Locked=locked;
    if(locked)delete drive.Disk;
    sidebar=true;
    if(!path&&rows.includes(drive))repaint=true;
  }
  if(sidebar)renderExplorerDrives();
  if(repaint){detailsItem=null;render();actions()}
}
async function detectDriveLocks(drives){
  if(!windowsShellEnabled())return;
  const candidates=drives.filter(d=>!d.Disk&&explorerDriveRoot(d.Path)===d.Path);
  if(!candidates.length)return;
  try{
    const states=await queryExplorerDrives(candidates.map(d=>d.Path));
    if(explorerDrives===drives)markDriveLocks(states);
  }catch{/* Keep normal drive navigation when the Shell cannot answer. */}
}
async function checkFailedDrive(folder,revision,tab){
  const drive=explorerDriveRoot(folder);
  if(!drive)return;
  try{
    const states=await queryExplorerDrives([drive]);
    if(requestID!==revision||activeFileTab!==tab||states.get(drive)!=='locked'||viewingRecycleBin()||$('app').hidden)return;
    markDriveLocks(states);
    showLockedDrive(folder);
  }catch{/* Preserve the original navigation error. */}
}
function showLockedDrive(folder){
  const drive=explorerDriveRoot(folder),dialog=$('driveLockDialog');
  if(!drive||explorerBlockingDialog())return;
  closeNav();closeContextMenu();
  const tab=activeFileTab,revision=requestID,controller=new AbortController();
  const unlock=$('driveUnlock'),retry=$('driveRetry'),status=$('driveLockStatus');
  let timer,deadline=0;
  const current=()=>dialog.open&&!controller.signal.aborted&&activeFileTab===tab&&requestID===revision;
  const stop=()=>{clearTimeout(timer);controller.abort()};
  dialog.addEventListener('close',stop,{once:true});
  $('driveCancel').onclick=()=>{stop();dialog.close()};
  setExplorerCopy($('driveLockTitle'),'{drive} 已被 BitLocker 锁定',{drive});
  status.textContent='';
  async function check(launch){
    if(!current())return;
    clearTimeout(timer);
    unlock.disabled=retry.disabled=true;
    if(launch){
      deadline=Date.now()+180000;
      setExplorerCopy(status,'请在 Windows 中完成解锁。解锁后会自动打开。');
    }
    try{
      const states=await queryExplorerDrives([drive],launch?'drive-unlock':deadline?'drive-check':'drive-status',controller.signal);
      if(!current())return;
      const state=states.get(drive);
      if(state==='ready'){
        stop();dialog.close();markDriveLocks(states);
        loadExplorerDrives();navigate(folder,{force:true});return;
      }
      if((state!=='locked'&&state!=='waiting')||(deadline&&Date.now()>=deadline)){
        deadline=0;setExplorerCopy(status,'尚未确认解锁，请检查磁盘后重试。');
      }else if(deadline)timer=setTimeout(()=>check(false),1500);
      else setExplorerCopy(status,'此驱动器仍处于锁定状态。');
    }catch{
      if(current()){deadline=0;setExplorerCopy(status,'请在 Windows 文件资源管理器中解锁，然后重新检测。')}
    }finally{
      if(current()){unlock.disabled=Boolean(deadline);retry.disabled=false}
    }
  }
  unlock.disabled=retry.disabled=false;
  unlock.onclick=()=>check(true);
  retry.onclick=()=>{deadline=0;check(false)};
  $('app').append(dialog);
  dialog.showModal();unlock.focus();
}

// Exact reads are short-lived and shared by More and pinned commands. A
// different selection cancels unfinished branches, never an invocation.
const shellMenuCache=new Map();
let shellMenuRead=null;
function clearShellMenuCache(){
  shellMenuRead?.controller.abort();shellMenuRead=null;shellMenuCache.clear();
}
window.addEventListener('pagehide',clearShellMenuCache);
function systemMenuReader(request){
  const key=JSON.stringify(request),now=Date.now(),requestRoot=root;
  if(shellMenuRead?.key!==key)shellMenuRead?.controller.abort();
  for(const [id,entry] of shellMenuCache)if(entry.expires<=now)shellMenuCache.delete(id);
  if(shellMenuRead?.key===key&&shellMenuRead.pending.size)return shellMenuRead.read;
  const cache=shellMenuCache.get(key)||{rows:new Map(),expires:0};
  const controller=new AbortController(),pending=new Map();
  function read(branch=''){
    if(cache.rows.has(branch))return cache.rows.get(branch);
    if(pending.has(branch))return pending.get(branch);
    const body={Action:'menu',Items:request};
    if(branch)body.Key=branch;
    const promise=api('explorer-shell',body,requestRoot,controller.signal).then(result=>{
      const rows=result.Menu||[];
      if(!controller.signal.aborted){
        if(!shellMenuCache.has(key)&&shellMenuCache.size>=8)shellMenuCache.delete(shellMenuCache.keys().next().value);
        if(!branch)cache.expires=Date.now()+20000;
        cache.rows.set(branch,rows);shellMenuCache.set(key,cache);
      }
      return rows;
    }).finally(()=>pending.delete(branch));
    pending.set(branch,promise);
    return promise;
  }
  shellMenuRead={key,controller,pending,read};
  return read;
}

// Remember presentation only. Do not show another directory's names or
// carry paths, versions or native command offsets into a new selection.
const shellLayouts=new Map();
function shellMenuKind(items){
  const kind=x=>x.Dir?'folder':(/\.[^.\\/]+$/.exec(x.Name)?.[0]||'').toLowerCase();
  const type=kind(items[0]);
  return type&&items.every(x=>kind(x)===type)?type:'';
}
function shellMenuLayout(items,parent){
  const type=shellMenuKind(items);
  if(!type)return null;
  const multi=items.length>1,key=(multi?'many:':'one:')+type;
  if(!shellLayouts.has(key)){
    if(shellLayouts.size>=16)shellLayouts.delete(shellLayouts.keys().next().value);
    const initial=new Map();
    shellLayouts.set(key,initial);
    // Restored pins contain only label paths verified by the local server.
    function add(branch,entry){
      if(!initial.has(branch))initial.set(branch,[]);
      const list=initial.get(branch);
      if(!list.some(x=>x.Key===entry.Key))list.push(entry);
    }
    if(multi)for(const hint of shellPinHints){
      if(hint.Type!==type)continue;
      if(hint.ParentKey)add('',{Key:hint.ParentKey,Label:hint.Parent,Deferred:true});
      add(hint.ParentKey||'',{Key:hint.Key,Label:hint.Label,Deferred:!!hint.Deferred});
    }
  }
  const rows=shellLayouts.get(key);
  const other=multi?shellLayouts.get('one:'+type):null;
  const names=new Set();
  for(const name of [parent.split(/[\\/]/).pop(),...items.map(x=>x.Name)]){
    if(!name)continue;
    names.add(name.toLowerCase());
    if(name.length>4)names.add(name.replace(/\.[^.]+$/,'').toLowerCase());
  }
  const safe=entry=>{
    if(entry.Label.length>80||/["“”«»「」'‘’『』\\/:]|\.\.\.\S/.test(entry.Label))return false;
    const label=entry.Label.toLowerCase();
    for(const name of names)if(name&&label.includes(name))return false;
    return true;
  };
  function remember(branch,entries){
    // Only a root group can be requested independently. Never turn a nested
    // submenu into a top-level branch when restoring the display.
    rows.set(branch,entries.filter(x=>(!branch||!x.Children?.length)&&safe(x)).map(({Key,Label,Icon,Disabled,Deferred,Children})=>({
      Key,Label,Icon,Disabled,Deferred:!!(Deferred||Children?.length)
    })));
    if(!branch){
      const live=new Set(rows.get('').filter(x=>x.Deferred).map(x=>x.Key));
      for(const k of rows.keys())if(k&&!live.has(k))rows.delete(k);
      for(const entry of entries)if(live.has(entry.Key)&&entry.Children?.length)remember(entry.Key,entry.Children);
    }
  }
  function recalled(branch){
    if(rows.has(branch))return rows.get(branch);
    if(!other)return [];
    // A group pinned on a single archive is often the first interaction.
    // Reuse only the pinned group and its generic actions, never dynamic names.
    if(!branch)return (other.get('')||[]).filter(x=>x.Deferred&&
      (shellPins.includes(x.Key)||other.get(x.Key)?.some(c=>shellPins.includes(c.Key))));
    return (other.get(branch)||[]).filter(x=>shellPins.includes(branch)||shellPins.includes(x.Key));
  }
  function savePins(changed=false){
    const change=changed?{shellPins:[...shellPins]}:{};
    shellPinHints=shellPinHints.filter(h=>shellPins.includes(h.Key)||shellPins.includes(h.ParentKey));
    if(multi&&/^\.[a-z0-9_-]{1,16}$/.test(type)){
      const added=[];
      function collect(entry,group){
        if(entry.Disabled||!shellPins.includes(entry.Key)&&!shellPins.includes(group?.Key))return;
        if(shellPinHints.some(h=>h.Type===type&&h.Key===entry.Key))return;
        added.push({Type:type,Key:entry.Key,Label:entry.Label,Deferred:entry.Deferred,Parent:group?.Label,ParentKey:group?.Key});
      }
      for(const entry of rows.get('')||[]){
        collect(entry);
        if(entry.Deferred&&!entry.Disabled)for(const child of rows.get(entry.Key)||[])collect(child,entry);
      }
      if(added.length){
        shellPinHints=[...added,...shellPinHints].slice(0,32);
        change.shellPinHints=added.slice(0,32);
      }
    }
    if(changed||change.shellPinHints)savePreferences(change);
  }
  return {remember,recalled,savePins};
}

function attachSystemMenu(items){
  if(!windowsShellEnabled()||!items.length)return;
  const parent=editorParentPath(items[0].Path);
  if(items.some(x=>!x.Version||x.Network||x.Kind==='drive'||editorParentPath(x.Path)!==parent))return;
  // A Shell extension needs the entire selection for both menu lookup and execution.
  const maxShellSelection=20000;
  if(items.length>maxShellSelection){
    const disabled=contextMenuButton('更多选项',()=>{},false,'more');
    explorerCopyAttribute(disabled,'title','每次最多处理 {count} 项',{count:maxShellSelection});
    $('contextMenu').append(disabled);
    return;
  }
  const menu=$('contextMenu'),controller=new AbortController(),signal=controller.signal;
  const request=items.map(({Path,Version})=>({Path,Version}));
  const read=systemMenuReader(request),layout=shellMenuLayout(items,parent);
  const extra=contextMenuButton('更多选项',()=>show(extra,null,true),true,'more');
  extra.id='nativeMore';extra.setAttribute('aria-haspopup','menu');extra.setAttribute('aria-expanded','false');
  extra.append(controlIcon('forward'));extra.lastElementChild.classList.add('context-submenu-arrow');
  const direct=document.createElement('div');direct.className='native-pinned';
  const panel=document.createElement('div');panel.className='context-menu context-submenu native-panel';panel.id='nativeMenu';panel.hidden=true;panel.setAttribute('role','menu');
  explorerCopyAttribute(panel,'aria-label','更多选项');
  menu.append(direct,extra);$('app').append(panel);
  let commands=[],pending=null,loaded=false,failed=false,group=null,current=null;
  const all=new Map(),owners=new Map(),fills=new Map(),filled=new Map();
  const expandable=entry=>entry.Deferred||!!entry.Children?.length;
  function index(rows,owner){
    for(const entry of rows){
      all.set(entry.Key,entry);
      if(owner)owners.set(entry.Key,owner);
      if(entry.Children)index(entry.Children,owner||entry.Key);
    }
  }
  function reindex(){
    all.clear();owners.clear();
    index(commands);
    for(const entry of commands)if(entry.Deferred){
      index(filled.get(entry.Key)||layout?.recalled(entry.Key)||[],entry.Key);
    }
  }
  // Resolve only the submenu the user needs. A pin and its counterpart in
  // More share the same read, including while an extension is still busy.
  function fill(entry){
    if(filled.has(entry.Key))return filled.get(entry.Key);
    if(fills.has(entry.Key))return fills.get(entry.Key);
    const finish=rows=>{
      if(signal.aborted)return rows;
      filled.set(entry.Key,rows);layout?.remember(entry.Key,rows);
      reindex();renderPinned();layout?.savePins();
      return rows;
    };
    const result=read(entry.Key);
    if(Array.isArray(result))return finish(result);
    const promise=result.then(finish).finally(()=>fills.delete(entry.Key));
    fills.set(entry.Key,promise);return promise;
  }
  function populate(container,entry,depth,focus,place){
    const ticket={};container.shellTicket=ticket;
    const active=()=>!signal.aborted&&container.shellTicket===ticket&&!container.hidden&&container.isConnected;
    const insert=rows=>{
      for(const option of rows)container.append(renderRow(option,false,depth));
      if(!rows.length)container.append(explorerMessage('没有可用的系统选项'));
    };
    if(!entry.Deferred){insert(entry.Children);return}
    const result=fill(entry);
    if(Array.isArray(result)){insert(result);return}
    const hints=layout?.recalled(entry.Key);
    if(hints?.length)insert(hints);
    const waiting=explorerMessage('正在读取系统选项…');
    container.append(waiting);
    result.then(rows=>{
      if(!active())return;
      waiting.remove();
      updateRows(container,rows,depth,()=>place(focus&&!hints?.length));
    },()=>{
      if(!active())return;
      clearRows(container);
      container.append(explorerAction('重试',()=>{
        clearRows(container);populate(container,entry,depth,true,place);place(false);
      }));
      place(false);
    });
  }
  // A submenu and its pin share a row. Keep the row active while the pointer
  // crosses the pin or moves diagonally to the next panel.
  const branches=[];
  let hoverTimer;
  function cancelHover(){clearTimeout(hoverTimer)}
  function trim(depth){
    cancelHover();
    while(branches.length>depth){
      const branch=branches.pop();
      branch.trigger.setAttribute('aria-expanded','false');
      branch.panel.remove();
    }
  }
  function childMenu(trigger,entry,depth,focus){
    cancelHover();
    entry=all.get(entry.Key);
    if(signal.aborted||!trigger.isConnected||trigger.disabled||panel.hidden||!entry||!expandable(entry))return;
    if(branches[depth]?.trigger===trigger){
      if(focus)branches[depth].panel.querySelector('button:not(:disabled):not([hidden])')?.focus();
      return;
    }
    trim(depth);
    const source=trigger.closest('.native-panel'),child=document.createElement('div');
    child.className='context-menu context-submenu native-panel native-child';
    child.setAttribute('role','menu');child.setAttribute('aria-label',entry.Label);
    trigger.setAttribute('aria-expanded','true');
    const back=()=>{trim(depth);trigger.focus({preventScroll:true})};
    const returnButton=contextMenuButton('返回',back,true,'back');
    returnButton.classList.add('shell-back');
    returnButton.append(document.createTextNode(' · '+entry.Label));
    child.append(returnButton);
    branches.push({trigger,panel:child});$('app').append(child);
    function place(moveFocus){
      const parent=source.getBoundingClientRect(),box=child.getBoundingClientRect();
      const right=parent.right+box.width<=innerWidth-8,left=parent.left-box.width>=8;
      const beside=innerWidth>760&&(right||left);
      returnButton.hidden=beside;
      const extendLeft=left&&(!right||parent.left<(depth?branches[depth-1].trigger.closest('.native-panel'):menu).getBoundingClientRect().left);
      const x=beside?(extendLeft?parent.left-box.width+1:parent.right-1):parent.left;
      placeExplorerMenu(child,x,trigger.getBoundingClientRect().top);
      if(moveFocus)child.querySelector('button:not(:disabled):not([hidden])')?.focus({preventScroll:true});
    }
    populate(child,entry,depth+1,focus,place);place(focus);
    child.addEventListener('pointerenter',cancelHover);
    child.addEventListener('scroll',()=>trim(depth+1),{passive:true});
    child.addEventListener('keydown',e=>{
      if(e.key==='Escape'||e.key==='ArrowLeft'){e.preventDefault();e.stopPropagation();back()}
      else if(e.key==='ArrowRight'&&e.target.hasAttribute('aria-haspopup')){e.preventDefault();e.target.click()}
      else contextMenuKeydown(e,child);
    });
  }
  function watchRow(row,run,entry,depth){
    row.addEventListener('pointerenter',e=>{
      if(e.pointerType!=='mouse')return;
      cancelHover();
      if(branches[depth]?.trigger===run)return;
      if(expandable(entry)&&!run.disabled)hoverTimer=setTimeout(()=>childMenu(run,entry,depth,false),branches[depth]?260:140);
      else if(branches[depth])hoverTimer=setTimeout(()=>trim(depth),260);
    });
    row.addEventListener('pointerleave',e=>{
      if(e.pointerType==='mouse'&&expandable(entry))cancelHover();
    });
  }
  panel.addEventListener('pointerenter',cancelHover);
  panel.addEventListener('scroll',()=>trim(0),{passive:true});
  menu.cleanupShell=()=>{controller.abort();trim(0);panel.remove()};
  async function invoke(command){
    if(signal.aborted||mutating||loading||all.get(command.Key)?.Disabled||!all.has(command.Key))return;
    const body={Action:'invoke',Key:command.Key,Items:request};
    if(items.length>1)body.Group=owners.get(command.Key)||command.Key;
    closeContextMenu();
    mutating=true;actions();
    let error='';
    clearShellMenuCache();
    const waiting=setTimeout(()=>say('正在读取系统选项…'),400);
    try{await api('explorer-shell',body)}
    catch(e){error=e.message}
    finally{clearTimeout(waiting);mutating=false;actions()}
    // A Shell extension can still show a dialog or let the user cancel.
    if(error)await refreshAfterOperation(error,{}, {page:offset},true);
    else await refreshAfterOperation('已交给 Windows 处理：{name}',{name:command.Label},{page:offset});
  }
  function shellIcon(entry){
    if(!entry.Icon?.startsWith('data:image/png;base64,'))return controlIcon(expandable(entry)?'folder':'application');
    const icon=document.createElement('img');
    icon.width=icon.height=16;icon.alt='';icon.src=entry.Icon;icon.draggable=false;
    return icon;
  }
  function syncRow(row,entry){
    const run=row.querySelector('.menu-icon-button');
    run.disabled=!entry||!!entry.Disabled||expandable(entry)!==run.hasAttribute('aria-haspopup');
    if(entry?.Icon&&run.firstElementChild?.tagName!=='IMG')run.firstElementChild?.replaceWith(shellIcon(entry));
    return run;
  }
  function renderRow(entry,pinned=false,depth=0){
    const row=document.createElement('div');row.className='shell-command';
    row.dataset.command=entry.Key;
    const run=button('',()=>{
      if(expandable(entry)){
        if(pinned)show(run,entry,true);
        else childMenu(run,entry,depth,true);
      }else invoke(entry);
    },'menu-icon-button');
    run.disabled=!!entry.Disabled;run.setAttribute('role','menuitem');run.title=entry.Label;
    const caption=document.createElement('span');caption.className='context-menu-caption';caption.textContent=entry.Label;
    run.append(shellIcon(entry),caption);
    if(expandable(entry)){run.append(controlIcon('forward'));run.lastElementChild.classList.add('context-submenu-arrow');run.setAttribute('aria-haspopup','menu')}
    if(!pinned)watchRow(row,run,entry,depth);
    const pin=button('',()=>{
      const chosen=shellPins.includes(entry.Key);
      if(!chosen&&shellPins.length>=12){say('最多固定 12 个系统选项',true);return}
      shellPins=chosen?shellPins.filter(k=>k!==entry.Key):[...shellPins,entry.Key];
      if(layout)layout.savePins(true);
      else savePreferences({shellPins:[...shellPins]});
      if(pinned)closeContextSubmenu();
      renderPinned();
      for(const container of [panel,...branches.map(b=>b.panel)])for(const node of container.querySelectorAll('.shell-pin'))updatePin(node);
      if(pinned)extra.focus();else pin.focus({preventScroll:true});
    },'shell-pin');
    pin.dataset.pin=entry.Key;updatePin(pin);row.append(run,pin);
    if(pinned&&expandable(entry))bind(run,entry);
    return row;
  }
  function clearRows(container){
    for(const node of Array.from(container.children))if(!node.classList.contains('shell-back'))node.remove();
  }
  // Keep rows under the pointer still during reconciliation. Unavailable
  // commands are disabled, and new ones go after the already visible rows.
  function updateRows(container,entries,depth,place){
    const rows=container.querySelectorAll('.shell-command');
    const hovered=container.querySelector('.shell-command:hover');
    if(!rows.length)clearRows(container);
    const remaining=new Map(entries.map(entry=>[entry.Key,entry]));
    for(const row of rows){
      const key=row.dataset.command,entry=remaining.get(key);
      const button=syncRow(row,entry);
      if(button.disabled&&branches[depth]?.trigger===button)trim(depth);
      row.querySelector('.shell-pin').disabled=!entry;
      remaining.delete(key);
    }
    for(const entry of remaining.values())container.append(renderRow(entry,false,depth));
    if(!entries.length&&!rows.length)container.append(explorerMessage('没有可用的系统选项'));
    if(!branches[depth])place();
    // The viewport edge can force a growing popup to move upwards. Don't
    // let a click meant for the original command reach its new neighbour.
    if(hovered){
      const moved=container.querySelector('.shell-command:hover');
      if(moved&&moved!==hovered){
        const guard=e=>{if(e.detail){e.stopImmediatePropagation();e.preventDefault()}};
        moved.addEventListener('click',guard,true);
        setTimeout(()=>moved.removeEventListener('click',guard,true),350);
      }
    }
  }
  function updatePin(pin){
    const chosen=shellPins.includes(pin.dataset.pin);
    pin.setAttribute('aria-pressed',String(chosen));pin.replaceChildren(controlIcon(chosen?'unpin':'pin'));
    explorerHint(pin,chosen?'取消固定':'固定到右键菜单');
  }
  function renderPinned(){
    // Loading pins above an open More button can put a different command
    // under a stationary pointer and immediately switch the submenu.
    const anchor=current===extra&&!panel.hidden?extra.getBoundingClientRect().top:null;
    const existing=new Map(Array.from(direct.children,row=>[row.dataset.command,row]));
    for(const [key,row] of existing)if(!shellPins.includes(key))row.remove();
    for(const key of shellPins){
      const entry=all.get(key),row=existing.get(key);
      if(!row){if(entry)direct.append(renderRow(entry,true));continue}
      const button=syncRow(row,entry);
      if(button.disabled&&current===button)closeContextSubmenu();
    }
    const box=menu.getBoundingClientRect();
    let shift=anchor===null?0:extra.getBoundingClientRect().top-anchor;
    if(shift>0&&box.top-shift<8){
      // No room above the trigger near the viewport edge.
      extra.after(direct);shift=0;
    }
    if(shift||box.bottom>innerHeight-8||box.right>innerWidth-8)placeExplorerMenu(menu,box.left,box.top-shift);
  }
  function paint(focus){
    if(signal.aborted||contextSubmenu?.panel!==panel||panel.hidden)return;
    panel.shellTicket=null;panel.replaceChildren();
    if(group||innerWidth<=760){
      const back=contextMenuButton('返回',backLevel,true,'back');
      back.classList.add('shell-back');
      if(group)back.append(document.createTextNode(' · '+group.Label));
      panel.append(back);
    }
    if(group)populate(panel,group,0,focus,openContextSubmenu);
    else if(!loaded&&!commands.length)panel.append(explorerMessage('正在读取系统选项…'));
    else if(failed)panel.append(explorerAction('重试',()=>{loaded=false;failed=false;load();paint(false)}));
    else if(!commands.length)panel.append(explorerMessage('没有可用的系统选项'));
    else for(const entry of commands)panel.append(renderRow(entry));
    panel.scrollTop=0;openContextSubmenu(focus);
  }
  function backLevel(){
    closeContextSubmenu(true);
  }
  async function load(){
    if(pending||loaded)return;
    try{
      pending=read();
      const result=Array.isArray(pending)?pending:await pending;
      if(signal.aborted)return;
      commands=result;layout?.remember('',commands);
      reindex();renderPinned();layout?.savePins();
      if(items.length>1)resolveUnknownPins();
    }catch(e){if(!signal.aborted){failed=true;if(!panel.hidden)say(e.message,true)}}
    finally{
      pending=null;loaded=true;
      if(!signal.aborted&&contextSubmenu?.panel===panel&&!panel.hidden&&!group){
        if(!failed&&panel.querySelector('.shell-command')){
          updateRows(panel,commands,0,()=>openContextSubmenu(false));
        }
        else paint(document.activeElement===current);
      }
    }
  }
  async function resolveUnknownPins(){
    // Earlier versions stored just a hash. When the parent is known from
    // another file type, never scan unrelated extensions to find that pin.
    const missing=shellPins.filter(key=>!all.has(key));
    if(!missing.length)return;
    const parents=new Map(shellPinHints.map(h=>[h.Key,h.ParentKey||'']));
    for(const rows of shellLayouts.values())for(const [branch,list] of rows){
      for(const item of list)if(missing.includes(item.Key))parents.set(item.Key,branch);
    }
    const groups=commands.filter(x=>x.Deferred&&!filled.has(x.Key));
    const shouldRead=entry=>missing.some(key=>!all.has(key)&&(!parents.has(key)||parents.get(key)===entry.Key));
    // A slow archive extension must not block discovery of an old pin
    // owned by another handler. Leave a worker slot for user interaction.
    async function discover(){
      while(!signal.aborted&&groups.length){
        const entry=groups.shift();
        if(shouldRead(entry))try{await fill(entry)}catch{/* Retry on hover. */}
      }
    }
    await Promise.all([discover(),discover()]);
  }
  function show(trigger,entry,focus){
    if(signal.aborted||trigger.disabled)return;
    if(entry){
      entry=all.get(entry.Key);
      if(!entry||!expandable(entry))return;
    }
    if(contextSubmenu?.trigger!==trigger)closeContextSubmenu();
    cancelHover();
    if(current===trigger&&!panel.hidden){if(focus)panel.querySelector('button:not(:disabled):not([hidden])')?.focus();return}
    current=trigger;
    contextSubmenu={trigger,panel,cleanup:()=>trim(0),contains:target=>branches.some(b=>b.panel.contains(target)),
      hover:target=>{
        if(target.closest('button[aria-controls=nativeMenu]')&&target.closest('button')!==trigger)return;
        cancelHover();
        if(!(trigger.closest('.shell-command')||trigger).contains(target)&&target.closest('button')){
          hoverTimer=setTimeout(()=>{if(contextSubmenu?.trigger===trigger)closeContextSubmenu()},300);
        }
      }};
    group=entry;
    panel.hidden=false;paint(focus);load();
  }
  function bind(trigger,entry){
    trigger.setAttribute('aria-controls',panel.id);
    trigger.addEventListener('pointerenter',e=>{
      if(e.pointerType!=='mouse')return;
      cancelHover();
      if(contextSubmenu?.panel===panel&&!panel.hidden&&current!==trigger)hoverTimer=setTimeout(()=>show(trigger,entry,false),240);
      else show(trigger,entry,false);
    });
    trigger.addEventListener('pointerleave',()=>{if(current!==trigger)cancelHover()});
    trigger.addEventListener('keydown',e=>{if(e.key==='ArrowRight'){e.preventDefault();e.stopPropagation();show(trigger,entry,true)}});
  }
  panel.addEventListener('keydown',e=>{
    if(e.key==='ArrowLeft'||e.key==='Escape'){e.preventDefault();e.stopPropagation();backLevel()}
    else if(e.key==='ArrowRight'&&e.target.hasAttribute('aria-haspopup')){e.preventDefault();e.target.click()}
    else contextMenuKeydown(e,panel);
  });
  bind(extra,null);
  if(layout&&items.length>1){
    commands=layout.recalled('');
    reindex();renderPinned();
  }
  load();
}
let recycleTab=null,syncRecycleDisplay=()=>{};
function viewingRecycleBin(){return $('recyclePage')?.hidden===false}
function initRecycleBin(){
  const toggle=$('recycleBin'),page=$('recyclePage'),list=$('recycleList'),notice=$('recycleStatus'),search=$('recycleSearch');
  toggle.hidden=!windowsShellEnabled();
  if(toggle.hidden)return;
  toggle.prepend(controlIcon('trash'));
  toggle.setAttribute('aria-haspopup','menu');
  const saved=boot.Preferences?.binLayout;
  const layout={View:saved?.View==='icons'?'icons':'details',Size:[1,2,3,4].includes(saved?.Size)?saved.Size:2,
    Sort:['Name','Location','DeletedAt','Bytes'].includes(saved?.Sort)?saved.Sort:'DeletedAt',Order:saved?.Order==='asc'?'asc':'desc'};
  let items=[],filtered=[],start=0,busy=false,writing=false,revision=0,scroll=0,saveTimer;
  let loaded=false,needsDraw=false,renderedPageSize=0;
  let binWindow=null,focusedItem=null,binReader=null;
  const searchText=new WeakMap();
  let freshUntil=0,refreshTimer,refresh=null,invalidated=false,binChannel;
  try{binChannel=new BroadcastChannel('hamster-explorer-bin')}catch{/* Optional across windows. */}
  if(binChannel)binChannel.onmessage=invalidateBin;
  const chosen=new Set();
  let anchor=null;
  const binBar=page.querySelector('.bin-bar');
  const cancelBinMarquee=bindExplorerMarquee(page,{
    enabled:()=>!page.hidden&&!busy&&!writing&&list.childElementCount>0,
    blank:event=>event.target===page||event.target===list||
      (layout.View==='details'&&event.target.matches('#recycleList .bin-row,#recycleList .bin-file')),
    items:()=>Array.from(list.children,card=>({card,path:card.binItem})),
    bounds:binMarqueeBounds,
    top:()=>binBar.getBoundingClientRect().bottom,
    selection:()=>chosen,
    apply(next,last,final){
      chosen.clear();
      for(const item of next)chosen.add(item);
      if(final&&last!==null)anchor=last||null;
      updateChoice();
      if(final&&last)Array.from(list.children).find(row=>row.binItem===last)?.focus({preventScroll:true});
    }
  });
  const maxBatch=20000;
  const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
  for(const [id,icon,label] of [
    ['recycleNav','menu'],['recycleClose','back'],['recycleDetails','listView'],['recycleIcons','gridView'],
    ['recycleRefresh','refresh','刷新'],['recycleSystem','external','在 Windows 中打开'],
    ['binPrev','back','上一页'],['binNext','forward','下一页'],
    ['restoreSelected','history','还原'],['deleteRecycled','trash','永久删除'],
    ['restoreAll','restoreAll','全部还原'],['emptyRecycleBin','emptyBin','清空回收站']
  ]){
    $(id).prepend(controlIcon(icon));
    if(label)explorerHint($(id),label);
  }
  search.parentElement.prepend(controlIcon('search'));
  // The bin shares two thumbnail workers with the ordinary listing. Only
  // request visible previews, and keep a loaded small image during an upgrade.
  const binQueue=new Set(),binLoading=new Map(),binRetries=new Map();
  let binObserver=null;
  function cancelBinThumbnail(media){
    binQueue.delete(media);
    clearTimeout(binRetries.get(media));binRetries.delete(media);
    const image=binLoading.get(media);
    if(!image)return;
    binLoading.delete(media);image.onload=image.onerror=null;
    image.removeAttribute('src');image.remove();
  }
  function pauseBinThumbnails(){
    binObserver?.disconnect();binObserver=null;
    binQueue.clear();
    for(const media of binRetries.keys())cancelBinThumbnail(media);
    for(const media of binLoading.keys())cancelBinThumbnail(media);
  }
  function pumpBinThumbnails(){
    if(page.hidden||!showThumbnails||document.visibilityState==='hidden')return;
    const small=layout.View==='details';
    for(const media of binQueue){
      if(binObserver&&binLoading.size>=2)break;
      binQueue.delete(media);
      const state=media.binThumb;
      if(!media.isConnected||binLoading.has(media)||binRetries.has(media))continue;
      if(state.full||small&&state.small||state.failures>=2)continue;
      const image=document.createElement('img');
      image.alt='';image.decoding='async';image.draggable=false;image.hidden=!!state.small;
      if(!binObserver)image.loading='lazy';
      binLoading.set(media,image);
      const finish=ok=>{
        if(binLoading.get(media)!==image)return;
        binLoading.delete(media);image.onload=image.onerror=null;
        if(ok){
          state.small?.remove();state.small=small?image:null;state.full=!small;
          image.hidden=false;media.classList.add('ready');
          binObserver?.unobserve(media);
        }else{
          image.remove();
          if(++state.failures<2){
            binRetries.set(media,setTimeout(()=>{
              binRetries.delete(media);binQueue.add(media);pumpBinThumbnails();
            },450));
          }
        }
        pumpBinThumbnails();
      };
      image.onload=()=>finish(true);image.onerror=()=>finish(false);
      media.append(image);
      image.src=endpoint('bin-thumb',small?{key:state.key,small:1}:{key:state.key});
    }
  }
  function resumeBinThumbnails(){
    pauseBinThumbnails();
    if(page.hidden||!showThumbnails||document.visibilityState==='hidden')return;
    if(typeof IntersectionObserver==='function'){
      const observer=new IntersectionObserver(entries=>{
        if(binObserver!==observer)return;
        for(const {target,isIntersecting} of entries){
          if(isIntersecting)binQueue.add(target);else cancelBinThumbnail(target);
        }
        pumpBinThumbnails();
      });
      binObserver=observer;
    }
    for(const media of list.querySelectorAll('.bin-preview')){
      const state=media.binThumb;
      if(!state||state.full||layout.View==='details'&&state.small)continue;
      if(state.view!==layout.View){state.view=layout.View;state.failures=0}
      if(binObserver)binObserver.observe(media);else binQueue.add(media);
    }
    pumpBinThumbnails();
  }
  document.addEventListener('visibilitychange',()=>document.hidden?pauseBinThumbnails():resumeBinThumbnails());
  function display(){
    const icons=layout.View==='icons';
    $('recycleIcons').setAttribute('aria-pressed',String(icons));
    $('recycleDetails').setAttribute('aria-pressed',String(!icons));
    $('recycleSize').hidden=!icons;
    $('recycleSize').value=layout.Size;
    $('recycleSort').value=layout.Sort;
    $('recycleOrder').textContent=layout.Order==='asc'?'↑':'↓';
    explorerHint($('recycleOrder'),layout.Order==='asc'?'升序':'降序');
    $('binColumns').hidden=icons;
    for(const button of $('binColumns').querySelectorAll('button')){
      button.dataset.order=layout.Sort===button.dataset.column?layout.Order:'';
      button.setAttribute('aria-pressed',String(!!button.dataset.order));
    }
    list.classList.toggle('bin-icons',icons);
    list.style.setProperty('--bin-tile',[0,96,132,174,232][layout.Size]+'px');
    list.style.setProperty('--bin-image',[0,68,102,140,192][layout.Size]+'px');
  }
  function changeView(view,size=layout.Size){
    cancelBinMarquee();
    const changed=layout.View!==view;
    layout.View=view;layout.Size=size;display();remember();
    if(binWindow)renderBinWindow(true,filtered.indexOf(anchor));
    list.querySelector('[aria-selected=true]')?.scrollIntoView?.({block:'nearest'});
    if(changed)resumeBinThumbnails();
  }
  function remember(){
    clearTimeout(saveTimer);
    const binLayout={...layout,Widths:{...widths}};
    saveTimer=setTimeout(()=>savePreferences({binLayout}),100);
  }
  function sort(column){
    if(layout.Sort===column)layout.Order=layout.Order==='asc'?'desc':'asc';
    else{layout.Sort=column;layout.Order=column==='DeletedAt'||column==='Bytes'?'desc':'asc'}
    sortItems();
    display();remember();start=0;filter(true,chosen.has(anchor)?anchor:chosen.values().next().value);
  }
  // Sort the snapshot once. A search preserves this order, even as it is cleared.
  function sortItems(){
    const key=layout.Sort,dir=layout.Order==='asc'?1:-1;
    items.sort((a,b)=>{
      const x=a[key],y=b[key];
      if((x==null)!==(y==null))return x==null?1:-1;
      const value=typeof x==='number'?x-y:collator.compare(x??'',y??'');
      return value*dir||collator.compare(a.Name,b.Name)||collator.compare(a.Location,b.Location);
    });
  }
  function filter(resetScroll=true,reveal=null){
    const term=search.value.trim().toLocaleLowerCase();
    filtered=term?items.filter(item=>{
      let text=searchText.get(item);
      if(text===undefined){
        text=(item.Name+'\0'+(item.Location||'')).toLocaleLowerCase();
        searchText.set(item,text);
      }
      return text.includes(term);
    }):items;
    if(reveal)start=Math.max(0,filtered.indexOf(reveal));
    draw(resetScroll,reveal);
    if(reveal){
      const row=[...list.children].find(node=>node.binItem===reveal);
      row?.scrollIntoView?.({block:'nearest',inline:'nearest',behavior:'instant'});
    }
  }
  function clearChoice(){chosen.clear();anchor=null}
  function syncBinRows(){
    let focused=null,selected=null;
    for(const row of list.children){
      const active=chosen.has(row.binItem);
      if(row.binItem===focusedItem)focused=row;
      if(active&&!selected)selected=row;
      if(row.getAttribute('aria-selected')!==String(active))row.setAttribute('aria-selected',String(active));
      if(!row.hasAttribute('tabindex')||row.tabIndex!==-1)row.tabIndex=-1;
    }
    const focus=focused||selected||list.firstElementChild;
    if(focus)focus.tabIndex=0;
    if(focused&&document.activeElement===list)focused.focus({preventScroll:true});
  }
  function updateChoice(){
    const count=filtered.length,selected=chosen.size;
    const oversized=selected>maxBatch;
    const disabled=busy||!selected||oversized||[...chosen].some(item=>!item.Key);
    $('restoreSelected').disabled=$('deleteRecycled').disabled=disabled;
    $('emptyRecycleBin').disabled=busy||!items.length||!!search.value.trim();
    $('restoreAll').disabled=$('emptyRecycleBin').disabled||items.length>maxBatch||items.some(item=>!item.Key);
    syncBinRows();
    if(busy&&!loaded)return;
    if(oversized){setExplorerCopy(notice,'每次最多处理 {count} 项',{count:maxBatch});return}
    if(!selected){setExplorerCopy(notice,count?'{count} 项':search.value.trim()?'没有匹配项目':'回收站为空',{count});return}
    let total=0,known=0;
    for(const item of chosen)if(Number.isFinite(item.Bytes)){total+=item.Bytes;known++}
    setExplorerCopy(notice,known?'{count} 项 · 已选 {selected} 项 · {size}':'{count} 项 · 已选 {selected} 项',
      {count,selected,size:()=>known===selected?bytes(total):explorerText('至少 {size}',{size:bytes(total)})});
  }
  function choose(item,event){
    const add=event.ctrlKey||event.metaKey||event.pointerType==='touch';
    if(event.shiftKey&&anchor){
      const a=filtered.indexOf(anchor),b=filtered.indexOf(item);
      if(!add)chosen.clear();
      for(const entry of filtered.slice(Math.min(a,b),Math.max(a,b)+1))chosen.add(entry);
    }else{
      if(!add)chosen.clear();
      if(chosen.has(item))chosen.delete(item);else chosen.add(item);
      anchor=item;
    }
    updateChoice();
  }
  syncRecycleDisplay=()=>{needsDraw=true;draw(false)};
  // When the focused row scrolls out, park keyboard focus on the listbox.
  // Keep the logical cursor separate from the range-selection anchor.
  list.tabIndex=-1;
  list.addEventListener('focusin',event=>{
    if(event.target.binItem)focusedItem=event.target.binItem;
  });
  list.addEventListener('keydown',event=>{
    if(event.isComposing||event.defaultPrevented)return;
    const item=event.target.binItem||focusedItem||list.firstElementChild?.binItem;
    if(!item)return;
    const count=binWindow?.count??list.children.length;
    const index=event.target.binItem?(binWindow?.first||0)+Array.prototype.indexOf.call(list.children,event.target):filtered.indexOf(item)-start;
    if(index<0||index>=count)return;
    if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10'){
      if(event.target===list&&binWindow)renderBinWindow(false,start+index);
      const row=list.children[index-(binWindow?.first||0)];
      if(row){row.scrollIntoView?.({block:'nearest'});binMenu(event,item,row)}
    }else if(event.key===' '){event.preventDefault();choose(item,{ctrlKey:true})}
    else if(explorerShortcuts.match(event)==='properties'||event.key==='Enter'&&!event.altKey&&!event.ctrlKey&&!event.shiftKey){event.preventDefault();if(!event.repeat)binProperties(item)}
    else if(['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
      const cols=binWindow?.cols||(layout.View==='icons'?getComputedStyle(list).gridTemplateColumns.split(' ').length:1);
      const offset={ArrowDown:cols,ArrowUp:-cols,ArrowRight:1,ArrowLeft:-1,Home:-index,End:count-index-1};
      const target=index+offset[event.key];
      event.preventDefault();
      if(target<0||target>=count)return;
      if(binWindow&&(target<binWindow.first||target>=binWindow.end))renderBinWindow(false,start+target);
      const next=list.children[target-(binWindow?.first||0)];
      if(next){choose(next.binItem,{shiftKey:event.shiftKey});next.focus({preventScroll:true});next.scrollIntoView?.({block:'nearest'})}
    }
  });
  function createBinRow(item){
    const row=document.createElement('article');row.className='bin-row';row.binItem=item;
    row.setAttribute('role','option');
    const file=document.createElement('div'),name=document.createElement('b'),location=document.createElement('span');
    appendDisplayName(name,item);location.textContent=item.Location;
    file.className='bin-file';
    const media=document.createElement('div');
    media.className='bin-preview';media.append(explorerIcon(explorerIconKind(item)));
    file.append(media,name);
    if(showThumbnails&&item.Key&&['image','video'].includes(item.Kind))media.binThumb={key:item.Key,view:layout.View,failures:0};
    row.addEventListener('click',event=>choose(item,event));
    row.addEventListener('contextmenu',event=>binMenu(event,item,row));
    const date=document.createElement('span'),size=document.createElement('span');
    date.textContent=binDate(item);size.textContent=item.Bytes==null?item.Size:bytes(item.Bytes);
    row.title=[item.Name,item.Location,date.textContent,size.textContent].filter(Boolean).join('\n');
    row.setAttribute('aria-label',row.title);
    row.append(file,location,date,size);
    return row;
  }
  // Reconcile the current page in place. In particular, removing a row
  // must not detach the neighbouring images or restart pending decodes.
  function patchBinRows(visible){
    const keep=new Set(visible),rows=new Map();
    for(const row of Array.from(list.children)){
      if(keep.has(row.binItem)){rows.set(row.binItem,row);continue}
      const media=row.querySelector('.bin-preview');
      binObserver?.unobserve(media);cancelBinThumbnail(media);
      if(row===document.activeElement)list.focus({preventScroll:true});
      row.remove();
    }
    let cursor=list.firstElementChild;
    for(const item of visible){
      const row=rows.get(item)||createBinRow(item);
      if(row!==cursor)list.insertBefore(row,cursor);
      if(!rows.has(item)&&binObserver&&showThumbnails){
        const media=row.querySelector('.bin-preview');
        if(media.binThumb)binObserver.observe(media);
      }
      cursor=row.nextElementSibling;
    }
    if(!binObserver)resumeBinThumbnails();
    else pumpBinThumbnails();
  }
  // Keep the full logical page for selection and filtering. Only mount the
  // viewport and a small buffer, measured in the current view and UI scale.
  function renderBinWindow(force=false,reveal=-1){
    const win=binWindow;
    if(!win||page.hidden||!list.firstElementChild)return;
    const box=list.getBoundingClientRect(),sample=list.firstElementChild.getBoundingClientRect();
    const zoom=list.currentCSSZoom||explorerZoom(),icons=layout.View==='icons';
    const style=getComputedStyle(list);
    const cols=icons?style.gridTemplateColumns.split(' ').length:1;
    const gap=icons?parseFloat(style.rowGap)*zoom:0;
    const pitch=sample.height+gap;
    if(!pitch)return;
    const height=Math.ceil(win.count/cols),buffer=Math.ceil(innerHeight/pitch)+1;
    const row=reveal>=start&&reveal<start+win.count?Math.floor((reveal-start)/cols):Math.floor(-box.top/pitch);
    const firstRow=Math.max(0,Math.min(height-2*buffer,row-buffer));
    const endRow=Math.min(height,firstRow+3*buffer);
    const first=firstRow*cols,end=Math.min(endRow*cols,win.count);
    if(!force&&first===win.first&&end===win.end&&pitch===win.pitch&&cols===win.cols&&zoom===win.zoom)return;
    Object.assign(win,{first,end,cols,pitch,zoom});
    list.style.paddingTop=((icons?6:0)+firstRow*pitch/zoom)+'px';
    list.style.paddingBottom=((height-endRow)*pitch/zoom)+'px';
    patchBinRows(filtered.slice(start+first,start+end));
    for(let i=0;i<list.children.length;i++){
      const card=list.children[i];
      card.setAttribute('aria-posinset',String(first+i+1));
      card.setAttribute('aria-setsize',String(win.count));
    }
    syncBinRows();
  }
  function binMarqueeBounds(rect,left){
    if(!binWindow)return;
    const {first,cols,pitch,count}=binWindow;
    const cell=list.firstElementChild.getBoundingClientRect();
    const stepX=cols>1?list.children[1].getBoundingClientRect().left-cell.left:cell.width;
    return explorerMarqueeGrid({
      left:cell.left-left,top:cell.top-rect.top-first/cols*pitch,width:cell.width,height:cell.height,
      stepX,stepY:pitch,columns:cols
    },count,i=>filtered[start+i]);
  }
  const adjustBinWindow=()=>{if(binWindow)renderBinWindow()};
  window.addEventListener('scroll',adjustBinWindow,{passive:true});
  window.addEventListener('resize',adjustBinWindow);
  // Changing the number of virtual rows also resizes the observed list.
  // Reconcile the new geometry after resize delivery, outside that cycle.
  if(typeof ResizeObserver==='function')new ResizeObserver(()=>{
    if(binWindow&&!page.hidden)requestAnimationFrame(adjustBinWindow);
  }).observe(list);
  function resetBinWindow(){
    if(!binWindow)return;
    binWindow=null;
    list.style.paddingTop=list.style.paddingBottom='';
    list.style.overflowAnchor='';
  }
  function draw(resetScroll=true,reveal=null){
    cancelBinMarquee();
    if(page.hidden){needsDraw=true;return}
    const top=resetScroll?0:window.scrollY;
    renderedPageSize=showAll?0:pageSize;
    list.classList.toggle('hide-extensions',!showExtensions);
    closeContextMenu();
    const count=filtered.length;
    const limit=showAll?Math.max(1,count):pageSize;
    start=Math.min(Math.floor(start/limit),Math.max(0,Math.ceil(count/limit)-1))*limit;
    $('binPager').hidden=count<=limit;
    $('binPrev').disabled=start===0;$('binNext').disabled=start+limit>=count;
    $('binPage').textContent=count?(1+start/limit)+' / '+Math.ceil(count/limit):'0 / 0';
    const length=Math.min(limit,count-start);
    if(focusedItem){
      const index=filtered.indexOf(focusedItem);
      if(index<start||index>=start+length)focusedItem=null;
    }
    if(needsDraw&&list.contains(document.activeElement))list.focus({preventScroll:true});
    const virtual=length>400&&list.clientWidth>0;
    if(!virtual&&binWindow){resetBinWindow();needsDraw=true}
    if(virtual){
      binWindow={count:length};
      list.style.overflowAnchor='none';
      if(needsDraw||!list.childElementCount){
        pauseBinThumbnails();needsDraw=false;
        list.replaceChildren(createBinRow(filtered[start]));
      }
      renderBinWindow(true,reveal?filtered.indexOf(reveal):resetScroll?start:-1);
    }else if(needsDraw||!list.childElementCount){
      needsDraw=false;
      const fragment=document.createDocumentFragment();
      for(const item of filtered.slice(start,start+length))fragment.append(createBinRow(item));
      list.replaceChildren(fragment);resumeBinThumbnails();
    }else patchBinRows(filtered.slice(start,start+length));
    updateChoice();
    window.scrollTo({top,behavior:'instant'});
  }
  function acceptBinSnapshot(next,background=false){
    // Reuse unchanged rows. Shell keys include the original name, location
    // and deletion time, so a namesake cannot inherit the selection.
    const old=new Map(items.map(item=>[item.Key,item]));
    let changed=next.length!==items.length;
    const current=next.map(item=>{
      const prev=item.Key&&old.get(item.Key);
      old.delete(item.Key);
      if(prev&&prev.Bytes===item.Bytes&&prev.Size===item.Size&&prev.DeletedAt===item.DeletedAt&&
         prev.Kind===item.Kind&&prev.Dir===item.Dir)return prev;
      changed=true;
      return item;
    });
    if(background&&!changed)return;
    // Cancel against the old rows before mapping the selection to the new snapshot.
    cancelBinMarquee();
    const selectedKeys=new Set([...chosen].map(item=>item.Key).filter(Boolean)),anchorKey=anchor?.Key;
    items=current;sortItems();clearChoice();
    for(const item of items){
      if(selectedKeys.has(item.Key))chosen.add(item);
      if(item.Key&&item.Key===anchorKey)anchor=item;
    }
    filter(false);
  }
  function retryBinThumbnails(){
    if(!showThumbnails)return;
    for(const media of list.querySelectorAll('.bin-preview')){
      if(media.binThumb?.failures>=2){
        media.binThumb.failures=0;
        if(binObserver){binObserver.unobserve(media);binObserver.observe(media)}
        else binQueue.add(media);
      }
    }
    pumpBinThumbnails();
  }
  async function readBin(){
    const reader=new AbortController();
    binReader=reader;
    try{return (await api('explorer-shell',{Action:'bin'},root,reader.signal)).Bin||[]}
    finally{if(binReader===reader)binReader=null}
  }
  async function reload(action='bin',targets=[]){
    if(busy)return;
    if(action==='bin'&&refresh?.id===revision){
      // A manual refresh can use the in-flight snapshot, including its errors.
      refresh.manual=true;$('recycleRefresh').disabled=true;
      return;
    }
    binReader?.abort();
    clearTimeout(refreshTimer);freshUntil=0;invalidated=false;
    cancelBinMarquee();
    closeContextMenu();
    const id=++revision,keys=targets.map(item=>item.Key);
    busy=true;writing=action!=='bin';$('recycleRefresh').disabled=true;
    list.setAttribute('aria-busy','true');updateChoice();
    if(!loaded)setExplorerCopy(notice,'正在读取回收站…');
    const count=keys.length;
    const task=count?explorerOperations.begin(action==='restore'?'还原':action==='clear'?'清空回收站':'永久删除',action==='clear'?'':targets[0].Name,count):null;
    const progress=count?startExplorerProgress(action==='restore'?'正在还原… {done}/{total}':
      action==='clear'?'正在清空回收站… {done}/{total}':'正在永久删除… {done}/{total}',count):null;
    let error,verifying=false;
    try{
      // Empty only the confirmed snapshot. Never ask Windows to delete
      // everything currently in the bin, including arrivals after the prompt.
      const operation=action==='clear'?'bin-delete':action;
      for(let offset=0;offset<keys.length;offset+=maxBatch){
        const batch=keys.slice(offset,offset+maxBatch);
        const params=batch.length===1?{Key:batch[0]}:{Keys:batch};
        if(operation==='bin-delete')params.Confirmed=true;
        await api('explorer-shell',{Action:operation,...params});
        if(id!==revision)return;
        progress.advance(batch.length);
        explorerOperations.update(task,task.done+batch.length);
      }
      if(action==='bin-delete'){
        // A completed, non-aborted native batch has already verified these keys.
        // Preserve the current sort, query and page without a second enumeration.
        const removed=new Set(keys);
        items=items.filter(item=>!removed.has(item.Key));
        filtered=filtered.filter(item=>!removed.has(item.Key));
        for(const item of chosen)if(removed.has(item.Key))chosen.delete(item);
        if(removed.has(anchor?.Key))anchor=null;
        draw(false);
        say('已永久删除 {count} 项',false,false,{count});
      }else{
        verifying=!!count;
        // Include new arrivals after clearing and reconcile any restore conflicts.
        const next=await readBin();
        if(id!==revision)return;
        if(action!=='bin')clearChoice();
        // An icon-only clear need not populate a closed tab or cache its contents.
        if(action!=='clear'||loaded||!page.hidden){
          loaded=true;acceptBinSnapshot(next);freshUntil=performance.now()+2500;
        }
        if(action==='restore'){
          // Shell can accept an undelete command without restoring every
          // item (e.g. a cancelled name conflict). Check the original keys.
          const requested=new Set(keys);
          const remaining=items.filter(item=>requested.has(item.Key)).length;
          if(remaining)explorerOperations.finish(task,{done:count-remaining,failed:true});
          if(remaining)say('已还原 {done} 项，另有 {remaining} 项仍在回收站',true,false,{done:count-remaining,remaining});
          else say('已还原 {count} 项',false,false,{count});
        }else if(action==='clear'){
          say(next.length?'已永久删除 {count} 项，新增项目已保留':'已清空回收站，共删除 {count} 项',false,false,{count});
        }
        if(action==='bin')retryBinThumbnails();
      }
    }catch(e){error=e}
    finally{
      progress?.stop();
      if(count)binChannel?.postMessage('changed');
      if(task)explorerOperations.finish(task,{failed:!!error||id!==revision,done:task.done,error:error?.message});
      if(id===revision){
        busy=false;writing=false;$('recycleRefresh').disabled=false;
        list.removeAttribute('aria-busy');updateChoice();
        if(invalidated)scheduleBinRefresh();
        if(error){
          setExplorerCopy(notice,error.message);
          if(action!=='bin'){
            if(verifying)say(action==='restore'?'无法核实还原结果，请刷新回收站：{error}':'操作已完成，但刷新失败：{error}',true,false,{error:()=>explorerText(error.message)});
            else say(error.message,true);
            if(!page.hidden)refreshBinInBackground(error.message);
          }
        }
      }
    }
  }
  function binDate(item){
    return item.DeletedAt>0?formatExplorerDate(item.DeletedAt)||item.Deleted:item.Deleted;
  }
  function binProperties(item){
    if(!openPropertyPanel())return;
    setPropertyIdentity({Name:item.Name,Kind:item.Kind,Dir:item.Dir});
    const list=$('propertiesList');
    for(const [label,value] of [['原位置',item.Location],['删除时间',binDate(item)],['大小',item.Bytes==null?item.Size:bytes(item.Bytes)]]){
      const dt=document.createElement('dt'),dd=document.createElement('dd');
      setExplorerCopy(dt,label);dd.textContent=value||'—';list.append(dt,dd);
    }
  }
  function binMenu(event,item,target){
    event.preventDefault();event.stopPropagation();closeContextMenu();
    if(page.hidden||busy||explorerBlockingDialog())return;
    contextReturnFocus=target;
    const menu=$('contextMenu');
    const add=(label,run,icon,enabled=true)=>menu.append(contextMenuButton(label,()=>{closeContextMenu();run()},enabled,icon));
    if(item){
      if(!chosen.has(item))choose(item,{});
      add('还原',()=>confirmItems([...chosen]),'history',!$('restoreSelected').disabled);
      if(chosen.size===1){
        add('复制原始路径',()=>copyResourcePath(join(item.Location,item.Name)),'copy',!!item.Location);
        add('属性',()=>binProperties(item),'info');
      }
      add('永久删除',()=>confirmItems([...chosen],'bin-delete'),'trash',!$('deleteRecycled').disabled);
    }else{
      clearChoice();updateChoice();
      add('刷新',()=>reload(),'refresh');
      add('详细列表',()=>changeView('details'),'listView');
      add('图标视图',()=>changeView('icons'),'gridView');
      add('在 Windows 中打开',()=>$('recycleSystem').click(),'external');
    }
    presentContextMenu(event,target);
  }
  page.addEventListener('contextmenu',e=>{
    if(!e.target.closest('.bin-bar,.bin-row'))binMenu(e,null,page);
  });
  page.addEventListener('click',e=>{
    if(chosen.size&&!e.target.closest('.bin-bar,.bin-row')){clearChoice();updateChoice()}
  });
  function binShortcutMenu(event){
    event.preventDefault();event.stopPropagation();closeContextMenu();
    if(explorerBlockingDialog())return;
    contextReturnFocus=toggle;
    const menu=$('contextMenu');
    const open=contextMenuButton('打开',()=>{closeContextMenu();toggle.click()},!mutating,'folder');
    const empty=contextMenuButton('清空回收站',async()=>{
      if(busy||mutating||empty.hasAttribute('aria-busy'))return;
      empty.setAttribute('aria-busy','true');
      setExplorerCopy(empty.querySelector('.context-menu-caption'),'正在读取回收站…');
      // A closed menu cancels the request to confirm, even if the Shell responds later.
      const controller=new AbortController();
      menu.cleanupShell=()=>controller.abort();
      let snapshot;
      try{
        const result=await api('explorer-shell',{Action:'bin-snapshot'},root,controller.signal);
        snapshot=result.BinKeys?.map(Key=>({Key}))||result.Bin||[];
      }
      catch(error){
        if(empty.isConnected){closeContextMenu(true);say(error.message,true)}
        return;
      }
      if(!empty.isConnected)return;
      closeContextMenu(true);closeNav();
      if(mutating||busy||explorerBlockingDialog())return;
      if(!snapshot.length){say('回收站为空');return}
      confirmItems(snapshot,'clear',true);
    },!busy&&!mutating&&(page.hidden||!search.value.trim()),'emptyBin');
    menu.append(open,empty);
    presentContextMenu(event,toggle);
  }
  let stopPathWindow;
  // Keep the complete reviewed selection for the write, but only render
  // nearby paths. Measure blocks since long paths may wrap onto many lines.
  function showBinPaths(paths,details,targets){
    const size=48,count=targets.length;
    const render=(from,to)=>{
      const fragment=document.createDocumentFragment();
      for(let i=from;i<to;i++){
        const item=targets[i],entry=document.createElement('li');
        entry.textContent=item.Location?join(item.Location,item.Name):item.Name;
        entry.setAttribute('aria-posinset',String(i+1));
        entry.setAttribute('aria-setsize',String(count));
        fragment.append(entry);
      }
      paths.replaceChildren(fragment);
    };
    if(count<=size*3){render(0,count);return}
    const heights=Array.from({length:Math.ceil(count/size)},(_,i)=>Math.min(size,count-i*size)*32);
    const top=i=>heights.slice(0,i).reduce((sum,h)=>sum+h,0);
    const blockAt=y=>{
      let i=0;
      while(i+1<heights.length&&y>=heights[i])y-=heights[i++];
      return i;
    };
    let first=-1,end=0;
    function update(resize=false){
      if(!$('restoreDialog').open)return;
      const pos=details.scrollTop,viewport=details.clientHeight;
      const bottom=first!==-1&&pos+viewport>=details.scrollHeight-1;
      const y=details.getBoundingClientRect().top-paths.getBoundingClientRect().top;
      const current=blockAt(y);
      const start=Math.max(0,current-1),stop=Math.min(heights.length,blockAt(y+viewport)+2);
      if(!resize&&start===first&&stop===end)return;
      first=start;end=stop;
      const anchor=top(current);
      render(start*size,Math.min(count,stop*size));
      const rows=paths.children;
      for(let block=start;block<stop;block++){
        const index=(block-start)*size;
        const last=rows[Math.min(index+size,rows.length)-1];
        heights[block]=last.getBoundingClientRect().bottom-rows[index].getBoundingClientRect().top;
      }
      paths.style.paddingTop=top(start)+'px';
      paths.style.paddingBottom=top(heights.length)-top(stop)+'px';
      details.scrollTop=bottom?details.scrollHeight:pos+top(current)-anchor;
    }
    paths.style.paddingBottom=top(heights.length)+'px';
    const scroll=()=>update();
    const observer=window.ResizeObserver&&new ResizeObserver(()=>update(true));
    details.addEventListener('scroll',scroll,{passive:true});
    observer?.observe(details);
    update();
    stopPathWindow=()=>{
      details.removeEventListener('scroll',scroll);
      observer?.disconnect();
      paths.style.paddingTop=paths.style.paddingBottom='';
      stopPathWindow=null;
    };
  }
  function confirmItems(targets,action='restore',fromShortcut=false){
    const clear=action==='clear',permanent=action!=='restore';
    if(busy||(page.hidden&&!(clear&&fromShortcut))||$('restoreDialog').open||!targets.length)return;
    if(clear?(!page.hidden&&search.value.trim()):targets.length>maxBatch)return;
    const keys=new Set(targets.map(item=>item.Key));
    if(keys.size!==targets.length||targets.some(item=>!item.Key)){
      const message='无法核对回收站中的所有项目，请刷新后重试。';
      if(fromShortcut)say(message,true);
      else setExplorerCopy(notice,message);
      return;
    }
    const multiple=targets.length>1;
    const heading=clear?'清空回收站？将永久删除全部 {count} 项，无法撤销。':multiple
      ?(permanent?'永久删除这 {count} 项？此操作无法撤销。':'将这 {count} 项还原到原位置？')
      :(permanent?'永久删除此项目？此操作无法撤销。':'还原到原位置？');
    setExplorerCopy($('restoreHeading'),heading,{count:targets.length});
    setExplorerCopy($('restoreConfirm'),clear?'清空回收站':permanent?'永久删除':'还原');
    $('restoreConfirm').className=permanent?'danger':'primary';
    $('restoreName').hidden=$('restoreLocation').hidden=multiple;
    $('restoreName').textContent=multiple?'':targets[0].Name;
    $('restoreLocation').textContent=multiple?'':targets[0].Location;
    stopPathWindow?.();
    const paths=$('restoreItems');
    paths.hidden=!multiple||clear;paths.replaceChildren();
    $('restoreConfirm').onclick=()=>{
      if(!$('restoreDialog').open)return;
      $('restoreDialog').close();
      reload(action,targets);
    };
    $('restoreDialog').showModal();
    const details=$('restoreDetails');
    details.scrollTop=0;
    if(!paths.hidden)showBinPaths(paths,details,targets);
    details.tabIndex=details.scrollHeight>details.clientHeight?0:-1;
  }
  // Coalesce rapid tab switches. A short, trailing read still picks up changes
  // made in Windows. Explicit refresh and confirmed writes bypass this delay.
  function scheduleBinRefresh(){
    clearTimeout(refreshTimer);
    if(page.hidden||busy||!loaded||refresh?.id===revision||$('restoreDialog').open)return;
    const wait=invalidated?0:freshUntil-performance.now();
    if(wait>0)refreshTimer=setTimeout(()=>refreshBinInBackground(),wait);
    else refreshBinInBackground();
  }
  function invalidateBin(){
    invalidated=true;
    scheduleBinRefresh();
  }
  async function refreshBinInBackground(operationError){
    if(busy||!loaded||refresh?.id===revision)return;
    const id=++revision;
    refresh={id,manual:false};invalidated=false;
    list.setAttribute('aria-busy','true');
    try{
      const next=await readBin();
      if(id!==revision)return;
      if($('restoreDialog').open){invalidated=true;return}
      const {manual}=refresh;
      acceptBinSnapshot(next,!manual);
      if(manual)retryBinThumbnails();
      freshUntil=performance.now()+2500;
      if(operationError)setExplorerCopy(notice,operationError);
    }catch(e){if(id===revision&&!page.hidden)setExplorerCopy(notice,operationError||e.message)}
    finally{
      if(refresh?.id===id)refresh=null;
      if(id===revision){
        list.removeAttribute('aria-busy');$('recycleRefresh').disabled=false;
        if(invalidated)scheduleBinRefresh();
      }
    }
  }
  function hide(){
    if(page.hidden)return;
    clearTimeout(refreshTimer);
    cancelBinMarquee();
    scroll=window.scrollY||0;pauseBinThumbnails();closeContextMenu();
    page.hidden=true;page.parentElement.classList.remove('bin-active');toggle.removeAttribute('aria-current');
    explorerOperations.placeEntry();
  }
  recycleTab={
    hide,
    invalidate(){invalidateBin();binChannel?.postMessage('changed')},
    close(){
      // A read may be discarded. A write must finish all batches and report
      // the result, including any restore conflicts found during verification.
      if(writing){
        if(page.hidden)say('请等待当前文件操作结束');
        else setExplorerCopy(notice,'请等待当前文件操作结束');
        return false;
      }
      hide();revision++;binReader?.abort();$('recycleRefresh').disabled=false;
      busy=false;loaded=false;focusedItem=null;clearChoice();items=[];filtered=[];resetBinWindow();list.replaceChildren();
      list.removeAttribute('aria-busy');start=0;scroll=0;search.value='';
      return true;
    },
    show(){
      closeContextMenu();closeExplorerColumnsMenu();stopVideoHover();closeInlineFolder();
      stopListingMedia();stopListingDirectorySize();stopExplorerColumnReads();pauseLiveDirectory();
      page.hidden=false;page.parentElement.classList.add('bin-active');toggle.setAttribute('aria-current','page');
      explorerOperations.placeEntry();
      display();
      if(loaded&&(needsDraw||renderedPageSize!==(showAll?0:pageSize)))draw(false);
      window.scrollTo({top:scroll,behavior:'instant'});
      if(!loaded){if(!busy)reload();return}
      resumeBinThumbnails();
      scheduleBinRefresh();
    }
  };
  toggle.onclick=()=>{
    if(!page.hidden){closeNav();search.focus();return}
    openRecycleTab();
  };
  toggle.addEventListener('contextmenu',binShortcutMenu);
  toggle.addEventListener('keydown',event=>{
    if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')binShortcutMenu(event);
  });
  search.oninput=()=>{cancelBinMarquee();clearChoice();start=0;if(loaded)filter()};
  $('restoreSelected').onclick=()=>confirmItems([...chosen]);
  $('deleteRecycled').onclick=()=>confirmItems([...chosen],'bin-delete');
  $('restoreAll').onclick=()=>confirmItems([...filtered]);
  $('restoreDialog').addEventListener('close',()=>{
    if($('restoreDialog').open)return;
    stopPathWindow?.();
    $('restoreConfirm').onclick=null;$('restoreItems').replaceChildren();
    if(invalidated)scheduleBinRefresh();
  });
  $('recycleRefresh').onclick=()=>reload();
  $('recycleSystem').onclick=()=>api('explorer-shell',{Action:'open-bin'}).catch(e=>setExplorerCopy(notice,e.message));
  $('emptyRecycleBin').onclick=()=>confirmItems([...filtered],'clear');
  $('recycleNav').onclick=()=>$('sidebarToggle').click();
  $('recycleClose').onclick=leaveRecyclePage;
  $('restoreCancel').onclick=()=>$('restoreDialog').close();
  $('binPrev').onclick=()=>{start=Math.max(0,start-pageSize);draw()};
  $('binNext').onclick=()=>{start+=pageSize;draw()};
  $('recycleSort').onchange=event=>sort(event.target.value);
  $('recycleOrder').onclick=()=>sort(layout.Sort);
  const binHeading=$('binHeadingScroll'),minimum={Name:116,Location:90,DeletedAt:96,Bytes:64};
  const widths={};
  const headers=[...$('binColumns').querySelectorAll('button')];
  const defaults=headers.slice(1).map(column=>column.dataset.column);
  layout.Columns=Array.isArray(saved?.Columns)&&saved.Columns.length===defaults.length&&
    defaults.every(key=>saved.Columns.includes(key))?saved.Columns:defaults;
  function positionBinColumns(order){
    layout.Columns=order;
    const tracks=['Name',...order];
    for(const column of headers){
      const key=column.dataset.column,index=tracks.indexOf(key)+1;
      column.style.setProperty('--list-track',index);
      column.nextElementSibling.style.setProperty('--list-track',index);
      column.nextElementSibling.classList.toggle('bin-last',index===tracks.length);
      list.style.setProperty('--bin-position-'+key,index);
    }
    const template=tracks.map(key=>'var(--bin-'+key+',var(--default-'+key+'))').join(' ');
    for(const surface of [binHeading,list])surface.style.setProperty('--bin-tracks',template);
  }
  const columns={widths,minimum,scroller:list,save:remember,apply(){
    for(const key of Object.keys(minimum)){
      if(widths[key])page.style.setProperty('--bin-'+key,widths[key]+'px');
      else page.style.removeProperty('--bin-'+key);
    }
  }};
  const observer=window.ResizeObserver&&new ResizeObserver(entries=>{
    for(const {target,borderBoxSize} of entries){
      const width=borderBoxSize?.[0]?.inlineSize||target.getBoundingClientRect().width/explorerZoom();
      if(width)target.nextElementSibling.setAttribute('aria-valuenow',String(Math.round(width)));
    }
  });
  headers.forEach(column=>{
    const key=column.dataset.column,width=saved?.Widths?.[key];
    if(Number.isInteger(width)&&width>=minimum[key]&&width<=1200)widths[key]=width;
    column.onclick=()=>sort(key);
    addExplorerColumnResizer(column,key,columns);
    observer?.observe(column);
  });
  positionBinColumns(layout.Columns);columns.apply();updateExplorerSort();
  syncColumnScroll(list,binHeading,$('binColumns'));
  bindExplorerColumnOrder($('binColumns'),()=>layout.Columns,next=>{positionBinColumns(next);remember()});
  $('recycleDetails').onclick=()=>changeView('details');
  $('recycleIcons').onclick=()=>changeView('icons');
  $('recycleSize').onchange=e=>changeView('icons',Number(e.target.value));
  page.addEventListener('wheel',event=>{
    if(!event.ctrlKey&&!event.metaKey)return;
    event.preventDefault();
    const size=Math.min(4,Math.max(0,(layout.View==='details'?0:layout.Size)+(event.deltaY<0?1:-1)));
    if(size)changeView('icons',size);else changeView('details');
  },{passive:false});
  document.addEventListener('keydown',event=>{
    if(page.hidden||explorerBlockingDialog()||event.isComposing||event.defaultPrevented)return;
    const modifier=event.ctrlKey||event.metaKey;
    const digit=event.code?.replace(/^Digit/,'')||event.key;
    if(modifier&&event.shiftKey&&/^[12346]$/.test(digit)){
      event.preventDefault();if(digit==='6')changeView('details');else changeView('icons',5-Number(digit));
    }else if(event.key==='Escape'&&$('contextMenu').hidden){
      if(dismissProperties(event))return;
      event.preventDefault();
      if(chosen.size){clearChoice();updateChoice()}
      else if(search.value){search.value='';start=0;filter()}
      else leaveRecyclePage();
    }else if(!event.target.closest?.('input,textarea,select')&&$('contextMenu').hidden){
      const action=explorerShortcuts.match(event);
      if(action==='selectAll'){
        event.preventDefault();for(const item of filtered)chosen.add(item);updateChoice();
      }else if((action==='remove'||action==='removePermanent')&&chosen.size){event.preventDefault();if(!event.repeat)$('deleteRecycled').click()}
    }
  });
}
function contextChoice(button,checked,type='radio'){
  button.setAttribute('role','menuitem'+type);button.setAttribute('aria-checked',String(checked));
  return button;
}
function contextViewChoices(add,panel){
  for(const action of document.querySelectorAll('.layout-shortcut[data-layout]')){
    const layout=explorerLayouts[action.dataset.layout];
    contextChoice(add(layout.label,()=>action.click(),!action.disabled,layout.icon),action.getAttribute('aria-pressed')==='true');
  }
  contextDivider(panel);
  for(const [id,label,icon] of [['layoutGroupEntries','分组显示','compactView'],['layoutShowHidden','显示隐藏的项目','folderOpen'],['layoutShowExtensions','显示文件扩展名','text']]){
    const input=$(id);
    const entry=contextChoice(add(label,()=>input.click(),!input.disabled,icon),input.checked,'checkbox');
    if(id==='layoutShowHidden')entry.dataset.keyHint=explorerShortcuts.label('hidden');
  }
  if($('detailsToggle').getClientRects().length)contextChoice(add('预览与详情',toggleDetailsPane,true,'detailsView'),detailsPaneOpen,'checkbox');
}
function contextSortChoices(add,panel){
  const choices=selector=>{
    for(const action of $('sortOptions').querySelectorAll(selector)){
      if(action.hidden)continue;
      const label=action.getAttribute('aria-label')||action.textContent.trim();
      contextChoice(add(label,()=>action.click(),!action.disabled,'check'),action.getAttribute('aria-pressed')==='true');
    }
  };
  choices('[data-sort-value]');
  contextDivider(panel);choices('[data-order-value]');
  contextDivider(panel);
  const heading=explorerMessage('文件夹');heading.className='context-section-label';panel.append(heading);
  choices('[data-folder-order]');
  const children=$('sortChildren');
  if(!children.parentElement.hidden){
    contextDivider(panel);
    contextChoice(add('也应用到子文件夹',()=>children.click(),!children.disabled,'check'),children.checked,'checkbox');
  }
}
let systemNewTypes=[],systemNewRefresh=0,systemNewPending=null;
function loadSystemNewTypes(){
  if(!windowsShellEnabled()||Date.now()<systemNewRefresh)return;
  if(!systemNewPending){
    systemNewPending=api('explorer-shell',{Action:'new-types'},'').then(result=>{
      systemNewTypes=result.Types||[];
      systemNewRefresh=Date.now()+10*60*1000;
    }).catch(()=>{systemNewRefresh=Date.now()+15000}).finally(()=>{systemNewPending=null});
  }
  return systemNewPending;
}
function contextNewChoices(create,panel){
  const disabled=$('newFile').disabled;
  create('新建文件夹',()=>$('newFolder').click(),!$('newFolder').disabled,'folder').dataset.keyHint=explorerShortcuts.label('newFolder');
  const text=create('新建文件',()=>$('newFile').click(),!disabled,'text');
  text.dataset.keyHint='.txt';
  if(!windowsShellEnabled()||disabled)return;
  const appendTypes=()=>{
    const addType=type=>{
      const icon=({'.1_tdoc':'document','.2_tsheet':'spreadsheet','.3_tslide':'presentation','.4_tmind':'gridView','.5_tflowchart':'columnsView','.pdfwpsshellnew':'pdf'})[type.Extension]||explorerIconKind({Name:type.Extension});
      const entry=create(type.Label,()=>createExplorerItem('create',type),true,icon);
      entry.dataset.newExtension=type.Extension;
      if(!type.Application)entry.dataset.keyHint=type.Extension;
    };
    const link=systemNewTypes.find(type=>type.Extension==='.lnk');
    if(link)addType(link);
    contextSection(panel,()=>{
      for(const type of systemNewTypes)if(type!==link)addType(type);
    });
  };
  if(systemNewTypes.length)appendTypes();
  else loadSystemNewTypes()?.then(()=>{
    // The other submenus reuse this panel. Never update a newer branch.
    if(!text.isConnected||panel.hidden||panel!==contextSubmenu?.panel)return;
    appendTypes();openContextSubmenu();
  });
}
function backgroundContextActions(menu,add){
  if(writable()){
    if(!$('newFile').disabled)loadSystemNewTypes();
    addContextSubmenu('新建',contextNewChoices,!$('newFolder').disabled||!$('newFile').disabled,'plus');
    add('上传文件',()=>$('upload').click(),!$('upload').disabled);
    contextSection(menu,()=>{
      if(typeof pasteSelectedResources==='function')add('粘贴',()=>pasteSelectedResources(),canPasteResources()).dataset.keyHint=explorerShortcuts.label('paste');
      for(const [id,label,icon] of [['undoFile','撤销文件操作','undo'],['redoFile','重做文件操作','redo']]){
        if(!$(id).hidden)add(label,()=>$(id).click(),!$(id).disabled,icon).dataset.keyHint=explorerShortcuts.label(icon);
      }
    });
  }
  contextSection(menu,()=>{
    addContextSubmenu('查看',contextViewChoices,true,'gridView');
    addContextSubmenu('排序方式',contextSortChoices,true,'sort');
    add('刷新当前目录',()=>$('refresh').click()).dataset.keyHint=explorerShortcuts.label('refresh');
    add('选择本页项目',selectPage,rows.some(row=>row.Kind!=='drive')).dataset.keyHint=explorerShortcuts.label('selectAll');
  });
  contextSection(menu,()=>{
    if(path)add(local?'复制完整路径':'复制共享内路径',()=>copyResourcePath(path));
    addExplorerFolderActions(add,path);
  });
  if(path&&!isExplorerNetworkServer(path)||!local&&root)contextSection(menu,()=>add('当前目录属性',()=>showResourceProperties()));
}
function showContextMenu(event,item=null){
  stopVideoHover();
  event.preventDefault();closeContextMenu();closeExplorerColumnsMenu();
  if(loading||mutating||explorerBlockingDialog())return;
  const target=event.target.closest?.('.entry-open')||event.target.closest?.('.entry')?.querySelector('.entry-open');
  contextReturnFocus=event.target.closest?.('button')||target||document.activeElement;
  if(item&&!selection.has(item.Path)){selection.clear();if(item.Kind!=='drive'){selection.add(item.Path);selectionAnchor=item.Path}actions()}
  const menu=$('contextMenu'),add=(label,run,enabled=true,kind=contextMenuIcon(label),target=menu)=>{
    const entry=contextMenuButton(label,()=>{closeContextMenu();run()},enabled,kind);target.append(entry);return entry;
  };
  if(item?.Locked&&windowsShellEnabled()){
    add('在 Windows 中解锁',()=>showLockedDrive(item.Path),true,'lockedDrive');
    add('复制完整路径',()=>copyResourcePath(item.Path));
  }else if(item){
    menu.classList.add('resource-context-menu');
    const items=selected(),one=items.length<=1;
    const mediaItem=!item.Dir&&['image','video'].includes(item.Kind);
    const open=add(item.Dir?'打开目录':item.Kind==='shortcut'?'打开':mediaItem||usesSystemApplication(item)||usesFileEditor(item)?'按默认方式打开':'预览文件',()=>activateResource(item),one,explorerIconKind(item));
    open.dataset.keyHint='Enter';
    if(!mediaItem&&(usesSystemApplication(item)||usesFileEditor(item)))add('在当前页预览',()=>preview(rows.indexOf(item),{direct:true}),one,'detailsView').dataset.keyHint='Space';
    if(writable()&&item.Kind!=='drive'){
      const quick=document.createElement('div');quick.className='context-quick-actions';quick.setAttribute('role','group');explorerCopyAttribute(quick,'aria-label','常用文件操作');
      explorerShortcuts.hint(add('剪切',()=>copySelectedResources('move'),Boolean(items.length),'cut',quick),'剪切','cut');
      explorerShortcuts.hint(add('复制',()=>copySelectedResources('copy'),Boolean(items.length),'copy',quick),'复制','copy');
      const busy=items.some(entry=>transferPathBusy(entry.Path));
      explorerShortcuts.hint(add('重命名',()=>$('rename').click(),!$('rename').disabled,'edit',quick),busy?transferConflictNotice:'重命名','rename');
      explorerShortcuts.hint(add('删除',()=>$('remove').click(),!$('remove').disabled,'trash',quick),busy?transferConflictNotice:'移入回收站','remove');
      menu.append(quick);
    }
    if(mediaItem){
      const ways=[['在当前页预览',()=>preview(rows.indexOf(item),{direct:true}),one,explorerIconKind(item)]];
      if(windowsShellEnabled())ways.push(['系统默认应用',()=>openSystemApplication(item),one&&Boolean(item.Version),'external']);
      if(window.toolboxDesktopMedia&&canUseNativePrograms())ways.push(['仓鼠预览窗口打开',()=>window.toolboxDesktopMedia.openWindow(item),one,'floating']);
      ways.push([item.Kind==='image'?'悬浮查看':local?'浏览器悬浮播放':'悬浮播放',()=>openFloatingMedia(item,root),one,'floating']);
      if(canUseNativePrograms()){
        ways.push(['使用 mpv 原生播放器打开',()=>openNativeMedia(item),one&&Boolean(item.Version),item.Kind]);
        ways.push(['其他播放器／程序',()=>chooseFileApplication(item),one&&!nativeFileOpening&&Boolean(item.Version),'application']);
      }
      if(local)ways.push(['设置默认预览方式',()=>{$('openGeneralSettings').click();$('generalTabPlayback').click();if(innerWidth>760)$(item.Kind==='image'?'ImagePreviewMode':'VideoPreviewMode')?.focus()},true,'info']);
      addContextSubmenu('打开方式',ways,one);
    }
    if(!item.Dir&&writable()&&!['image','video','audio','pdf','archive','shortcut','drive'].includes(item.Kind))add('编辑文件',()=>openTextEditor(item),one&&!mutating,'text');
    if(local&&!item.Dir&&item.Kind==='archive'&&typeof openArchiveExtraction==='function')add('解压资源',()=>openArchiveExtraction(item),one&&Boolean(item.Version));
    if(item.Kind==='shortcut'){
      add('在新标签页打开目标文件夹',()=>openDirectoryShortcut(item,true),one&&Boolean(item.Version));
      add('查看链接目标',()=>openDirectoryShortcut(item,false,true),one&&Boolean(item.Version),'info');
    }
    if(item.Dir)add('在新标签页打开',()=>openFileTab({root,path:item.Path}),one);
    else {if(canUseNativePrograms()&&!mediaItem)add('打开方式',()=>chooseFileApplication(item),one&&!nativeFileOpening&&Boolean(item.Version));add('下载原文件',()=>download(item),one)}
    if(one&&displayedSearch&&window.explorerSearch?.enabled()&&item.Version)add('打开所在文件夹',()=>window.explorerSearch.reveal(item),true,'folder');
    contextSection(menu,()=>{
      if(writable()&&item.Kind!=='drive'&&typeof copySelectedResources==='function')add('复制到',()=>openTransferPicker('copy'));
      if(item.Dir&&writable())add('粘贴到此目录',()=>pasteSelectedResources(item.Path),one&&canPasteResources(item.Path));
      if(item.Kind!=='drive'&&writable())add('移动到',()=>$('move').click(),!$('move').disabled);
    });
    contextDivider(menu);
    add(local?'复制完整路径':'复制共享内路径',()=>copyResourcePath(item.Path),one);
    if(item.Dir)addExplorerFolderActions(add,item.Path,{enabled:one});
    else if(one&&local)addExplorerFolderActions(add,editorParentPath(item.Path),{containing:true});
    contextDivider(menu);
    if(window.explorerSearch?.enabled()&&items.every(x=>x.Version))add('设置标签',()=>window.explorerSearch.tag(items),true,'tag');
    if(writable()&&item.Kind!=='drive'){
      const permanent=add('永久删除',()=>$('removePermanent').click(),!$('removePermanent').disabled,'trash');
      permanent.dataset.keyHint=explorerShortcuts.label('removePermanent');
    }
    add('属性',()=>one?showResourceProperties(item):showSelectionProperties(items),one||items.every(canEditFileAttributes)).dataset.keyHint=explorerShortcuts.label('properties');
    contextSection(menu,()=>attachSystemMenu(items));
  }else{
    menu.classList.add('resource-context-menu');
    backgroundContextActions(menu,add);
  }
  presentContextMenu(event,target);
}
// Reserve space for the address before showing optional commands. Use the pane
// width, never the rendered path, so changing folders cannot trigger a reflow loop.
let updateCommandBar=()=>{};
function initializeCommandBar(){
  const bar=document.querySelector('.explorer-command-bar'),nav=bar.querySelector('.nav-buttons');
  const more=$('moreActions'),menu=more.querySelector('.toolbar-menu'),actions=more.parentElement;
  const toolbar=more.closest('.toolbar'),commands=['cut','copy','rename','remove'],standard=['paste','newFolder'];
  const navigationCommands=['back','forward','refresh'];
  $('moreSelection').prepend($('selectMode'));
  $('uploadFolder').before($('upload'));
  more.addEventListener('toggle',()=>{
    if(!more.open)return;
    menu.scrollTop=0;
    for(const button of menu.querySelectorAll('button')){
      const id=({undoFile:'undo',redoFile:'redo'})[button.id]||button.id;
      button.dataset.keyHint=id==='openSelected'?'Enter':window.explorerShortcuts?.bindings[id]?.[0]||'';
    }
  });
  more.addEventListener('keydown',event=>{
    if(!more.open||!['ArrowUp','ArrowDown','Home','End'].includes(event.key)||event.altKey||event.ctrlKey||event.metaKey)return;
    const buttons=[...menu.querySelectorAll('button:enabled:not([hidden])')].filter(button=>button.getClientRects().length);
    if(!buttons.length)return;
    event.preventDefault();event.stopPropagation();
    const current=buttons.indexOf(document.activeElement);
    const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:
      event.key==='ArrowUp'?(current<=0?buttons.length-1:current-1):(current+1)%buttons.length;
    buttons[next].focus();
  });
  const sortItem=$('moreSort');
  sortItem.prepend(controlIcon('sort'));
  sortItem.onclick=()=>{$('sortOptions').open=true;$('sortOptions').querySelector('button[aria-pressed=true]')?.focus()};
  let width=0,selected=false,previous='',labelWidth=0;
  function arrange(){
    const available=width-['sidebarToggle','operationsButton'].reduce((used,id)=>{
      const button=$(id);return used+(button.parentElement===nav&&button.offsetWidth?button.offsetWidth+1:0);
    },0);
    const separate=toolbar.nextElementSibling!==null;
    const historyCount=toolbar.hidden||available>=530?3:available>=400?2:available>=365?1:0;
    const navWidth=34+30*historyCount;
    const room=separate?width:available-navWidth-Math.min(520,Math.max(240,available*.4));
    const expanded=room>=402;
    const labels=!selected&&room>=Math.max(330,labelWidth+(expanded?252:154));
    const visible=selected?commands.slice(0,Math.max(0,Math.floor((room-136)/32))):
      room>=200?standard:room>=168?['paste']:[];
    const key=[historyCount,expanded,labels,visible.join(),available<365].join(':');
    if(key===previous)return;
    previous=key;
    bar.classList.toggle('compact-views',!expanded);
    bar.classList.toggle('icon-actions',!labels);
    bar.classList.toggle('compact-sort',available<365);
    sortItem.hidden=available>=365;
    // Keep folded commands in their own groups, in the same order at every width.
    const folded=[];
    for(const [index,id] of navigationCommands.entries()){
      if(index>=historyCount)folded.push(id);
      else if(id==='refresh')$('up').after($(id));
      else nav.insertBefore($(id),$('up'));
    }
    for(const id of visible)actions.insertBefore($(id),more);
    $('moreNavigation').append(...folded.map(id=>$(id)));
    if(!visible.includes('paste'))$('moreSelected').append($('paste'));
    if(!visible.includes('newFolder'))$('moreCreate').prepend($('newFolder'));
    $('copyTo').before(...commands.slice(0,3).filter(id=>!visible.includes(id)).map(id=>$(id)));
    if(!visible.includes('remove'))$('moreDelete').prepend($('remove'));
    // Large fonts and longer translations may need the icon-only variant too.
    if(labels){
      labelWidth=$('paste').offsetWidth+$('newFolder').offsetWidth;
      if(toolbar.offsetWidth>room)bar.classList.add('icon-actions');
    }
    fitExplorerPath();
  }
  updateCommandBar=hasSelection=>{
    if(selected===hasSelection)return;
    selected=hasSelection;arrange();
  };
  const resize=()=>{width=bar.clientWidth;arrange()};
  if(typeof ResizeObserver!=='undefined'){
    // Folding commands moves buttons out of the observed nav. Apply the
    // latest width once per frame, outside the resize delivery loop.
    let frame;
    const observer=new ResizeObserver(()=>{
      if(frame==null)frame=requestAnimationFrame(()=>{frame=null;resize()});
    });
    observer.observe(bar);observer.observe(nav);
  }else addEventListener('resize',resize);
  if(typeof MutationObserver!=='undefined'){
    const observer=new MutationObserver(resize);
    observer.observe(toolbar,{attributes:true,attributeFilter:['hidden']});observer.observe(bar,{childList:true});
  }
  resize();
}
function initializeToolbarMenus(){
  const menus=[$('moreActions'),$('layoutOptions'),$('sortOptions')];
  const close=()=>{for(const details of menus)if(details.open)details.open=false};
  const trigger=details=>(details.id==='sortOptions'&&!$('moreSort').hidden?$('moreActions'):details).querySelector('summary');
  const place=details=>{
    if(!details.open)return;
    const panel=details.querySelector('.toolbar-menu'),anchor=trigger(details).getBoundingClientRect(),width=panel.getBoundingClientRect().width||Math.min(300,innerWidth-28);
    const maxLeft=innerWidth-width-14;
    const minLeft=details.id==='layoutOptions'?Math.min(maxLeft,details.closest('.toolbar').getBoundingClientRect().left):14;
    const left=Math.max(14,minLeft,Math.min(details.id==='moreActions'?anchor.left:anchor.right-width,maxLeft));
    const below=innerHeight-anchor.bottom-14,above=anchor.top-14,up=below<180&&above>below;
    const height=Math.min(details.id==='moreActions'?680:560,Math.max(80,up?above:below));
    panel.style.setProperty('--toolbar-menu-left',left+'px');panel.style.setProperty('--toolbar-menu-top',(up?Math.max(8,anchor.top-Math.min(panel.scrollHeight,height)-6):anchor.bottom+6)+'px');panel.style.setProperty('--toolbar-menu-height',height+'px');
  };
  const other=$('sortGroupOther'),fields=$('sortGroupFields');
  function expandGroups(open){
    fields.hidden=!open;other.setAttribute('aria-expanded',String(open));place($('sortOptions'));
  }
  other.onclick=()=>expandGroups(fields.hidden);
  $('sortOptions').addEventListener('toggle',()=>{
    if(!$('sortOptions').open){expandGroups(false);$('sortOptions').querySelector('.sort-menu').scrollTop=0}
    else updateExplorerSort();
  });
  $('sortOptions').addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!fields.hidden){event.preventDefault();event.stopImmediatePropagation();expandGroups(false);other.focus()}
  });
  for(const details of menus){
    details.querySelector('summary').addEventListener('click',()=>{if(!details.open)for(const other of menus)if(other!==details)other.open=false});
    details.addEventListener('toggle',()=>{if(details.open){for(const other of menus)if(other!==details)other.open=false;place(details)}});
    details.addEventListener('keydown',event=>{if(event.key==='Escape'&&details.open){event.preventDefault();event.stopPropagation();details.open=false;trigger(details).focus()}});
    details.addEventListener('click',event=>{const action=event.target.closest('button');if(action&&!action.disabled&&!action.hasAttribute('data-keep-open')){if(details.contains(document.activeElement))trigger(details).focus();details.open=false}});
  }
  $('viewOptions').addEventListener('toggle',()=>place($('layoutOptions')));
  document.addEventListener('pointerdown',event=>{for(const details of menus)if(!details.contains(event.target))details.open=false});
  addEventListener('scroll',event=>{if(event.target===document||event.target===window)close()},{passive:true});
  addEventListener('resize',close);
}
function initializeExplorerShell(){
  if(shellInitialized)return;shellInitialized=true;
  if(windowsShellEnabled())setTimeout(loadSystemNewTypes,600);
  initializeExplorerIcons();
  initRecycleBin();
  initializeToolbarMenus();
  initializeCommandBar();
  const navigation=document.querySelector('.sticky-navigation'),heading=$('listHeadingBar'),footer=document.querySelector('.explorer-footer');
  const binBar=document.querySelector('.bin-bar'),scrollBounds=window.explorerPanes?.createPrimaryScroll?.();
  const updateStickyOffsets=()=>{
    const main=navigation.closest('main');
    const navBox=navigation.getBoundingClientRect();
    const headingHeight=heading.getBoundingClientRect().height,footerHeight=footer.getBoundingClientRect().height;
    if(scrollBounds){
      const top=getComputedStyle(navigation).position==='sticky'?navBox.bottom:0;
      scrollBounds(top+headingHeight+binBar.getBoundingClientRect().height,footerHeight);
    }
    main.style.setProperty('--explorer-top-height',navBox.height/explorerZoom()+'px');
    $('propertiesDialog').style.setProperty('--prop-nav',navBox.bottom+'px');
    main.style.setProperty('--explorer-heading-height',headingHeight/explorerZoom()+'px');
    $('app').style.setProperty('--footer-height',Math.ceil(footerHeight)+'px');
  };
  if(window.ResizeObserver){
    const observer=new ResizeObserver(updateStickyOffsets);
    observer.observe(navigation);observer.observe(heading);observer.observe(footer);observer.observe(binBar);
  }
  addEventListener('resize',updateStickyOffsets);
  updateStickyOffsets();
  syncColumnScroll($('listingScroll'),$('listHeadingScroll'),heading);
  bindExplorerColumnOrder($('listHeader'),()=>listColumns,next=>{
    listColumns=next;applyExplorerColumnWidths();syncExplorerOptions();saveDisplayOption({listColumns});
  });
  initializeExplorerPathBar();
  new MutationObserver(()=>{
    fitExplorerPath();queuePhotoLayout();requestAnimationFrame(revealActiveFileTab);
  }).observe(document.body,{attributeFilter:['data-font-scale']});
  $('listColumnsButton').append(controlIcon('columnsView'));
  $('listColumnsButton').onclick=showExplorerColumnsMenu;$('listHeader').oncontextmenu=showExplorerColumnsMenu;
  $('listHeader').addEventListener('keydown',event=>{if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')showExplorerColumnsMenu(event)});
  $('listColumnsMenu').addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeExplorerColumnsMenu(true);return}
    if(event.key==='Tab'){closeExplorerColumnsMenu();return}
    const items=[...$('listColumnsMenu').querySelectorAll('button')],index=items.indexOf(document.activeElement);
    let next;if(event.key==='ArrowDown')next=items[(index+1)%items.length];if(event.key==='ArrowUp')next=items[(index+items.length-1)%items.length];
    if(event.key==='Home')next=items[0];if(event.key==='End')next=items.at(-1);if(next){event.preventDefault();next.focus()}
  });
  document.addEventListener('pointerdown',event=>{if(!$('listColumnsMenu').contains(event.target)&&!$('listColumnsButton').contains(event.target))closeExplorerColumnsMenu()});
  addEventListener('resize',()=>closeExplorerColumnsMenu());
  addEventListener('pagehide',stopExplorerColumnReads);
  $('view').append(controlIcon('forward'));
  for(const action of document.querySelectorAll('[data-layout]'))action.prepend(controlIcon(explorerLayouts[action.dataset.layout].icon));
  $('detailsToggle').append(controlIcon('detailsView'));
  $('refreshSystemFavorites').append(controlIcon('refresh'));
  $('systemLocationsHeading').querySelector('button').prepend(controlIcon('pin'));
  $('explorerNetworkToggle').prepend(controlIcon('network'));
  initializeExplorerPlaces();
  if(local){
    const computer=$('computerHome'),toggle=$('rootsToggle');
    $('explorerRoots').classList.add('computer-locations');
    $('rootLabel').hidden=true;computer.hidden=false;
    explorerCopyAttribute(toggle,'aria-label','磁盘列表');explorerCopyAttribute(toggle,'title','展开或折叠磁盘列表');
    computer.prepend(explorerIcon('computer'));explorerCopyAttribute(computer,'title','打开此电脑');
    computer.onclick=()=>openSidebarLocation('');
    renderExplorerDrives();
  }
  for(const trigger of document.querySelectorAll('[data-sidebar-group]')){
    const chevron=controlIcon('forward');chevron.classList.add('sidebar-group-chevron');trigger.append(chevron);
    trigger.onclick=()=>{
      const expanded=trigger.getAttribute('aria-expanded')!=='true';
      setExplorerSidebarGroup(trigger,expanded);
      if(expanded&&trigger.dataset.sidebarGroup==='network')refreshExplorerPlaces();
      if(expanded&&trigger.dataset.sidebarGroup==='roots'&&local)loadExplorerDrives();
    };
  }
  $('sortTrigger').prepend(controlIcon('sort'));$('searchIcon').append(controlIcon('search'));
  $('openSearch').append(controlIcon('search'));$('exitSearch').append(controlIcon('close'));
  $('searchScopeIcon').append(controlIcon('folderOpen'));
  for(const action of $('sortOptions').querySelectorAll('[data-sort-value],[data-order-value]'))action.onclick=()=>{ $('sortTrigger').focus();applyExplorerSort(action.dataset.sortValue||sortKey,action.dataset.orderValue||sortOrder) };
  for(const action of $('sortOptions').querySelectorAll('[data-group-value],[data-folder-order]'))action.onclick=()=>changeExplorerArrangement(action.dataset.groupValue||sortGroup,action.dataset.folderOrder||sortFolders);
  $('sortChildren').onchange=()=>{
    sortChildren=$('sortChildren').checked;persistExplorerLayout();
  };
  $('propertiesCopy').append(controlIcon('copy'));
  $('windowsProperties').prepend(controlIcon('external'));
  $('windowsPermissions').prepend(controlIcon('shield'));
  $('viewOptions').querySelector('summary').prepend(controlIcon('adjust'));
  initializePropertyPanel();
  const sideButton=event=>{
    if(![3,4].includes(event.button)||$('app').hidden)return;
    event.preventDefault();event.stopPropagation();
    const activate=event.type==='pointerup'||event.type==='mouseup'&&!window.PointerEvent;
    if(viewingRecycleBin()){if(activate&&event.button===3&&!explorerBlockingDialog())leaveRecyclePage();return}
    if(activate&&!explorerBlockingDialog()&&!loading&&!mutating)(event.button===3?$('back'):$('forward')).click();
  };
  for(const type of ['pointerdown','pointerup','mousedown','mouseup','auxclick'])document.addEventListener(type,sideButton,{capture:true,passive:false});
  document.addEventListener('keydown',event=>{
    const action=explorerShortcuts.match(event);
    if(!['back','forward','up'].includes(action)||$('app').hidden||explorerBlockingDialog())return;
    if(document.activeElement.closest('.floating-window,video,audio,textarea,select,[contenteditable],#inlineRenameInput'))return;
    if(document.activeElement.matches('input')&&!['Alt+ArrowLeft','Alt+ArrowRight'].includes(explorerShortcutKey(event)))return;
    if(event.key==='Backspace'&&!$('contextMenu').hidden)return;
    event.preventDefault();event.stopPropagation();
    if(event.repeat)return;
    if(viewingRecycleBin()){if(action!=='forward')leaveRecyclePage();return}
    if(!loading&&!mutating)$(action).click();
  },{capture:true});
  $('openWithNative').onclick=()=>requestOpenWith(openWithItem);
  $('openWithCancel').onclick=()=>$('openWithDialog').close();$('openWithSave').onclick=async()=>{const program=$('openWithProgram').value.trim();if(!program){setExplorerCopy($('openWithError'),'请填写本机程序的完整路径');return}if(await requestOpenWith(openWithItem,program))$('openWithDialog').close()};$('openWithProgram').onkeydown=event=>{if(event.key==='Enter'){$('openWithSave').click();event.preventDefault()}};
  $('sidebarToggle').onclick=()=>{
    if(innerWidth<=760){$('toggleNav').click();applySidebar();return}
    sidebarCollapsed=!sidebarCollapsed;applySidebar();cacheExplorerView();savePreferences({sidebarCollapsed});requestAnimationFrame(revealActiveFileTab);
  };
  $('navBackdrop').addEventListener('click',applySidebar);
  $('pageSize').onchange=()=>setExplorerPagination(Number($('pageSize').value),false);
  for(const b of document.querySelectorAll('[data-sort-key]'))b.onclick=()=>{const key=b.dataset.sortKey;applyExplorerSort(key,sortKey===key?(sortOrder==='asc'?'desc':'asc'):defaultExplorerSortOrder(key))};
  document.addEventListener('pointerdown',event=>{if(!$('viewOptions').contains(event.target))$('viewOptions').open=false});
  $('viewOptions').addEventListener('keydown',event=>{if(event.key==='Escape'&&$('viewOptions').open){event.preventDefault();$('viewOptions').open=false;$('viewOptions').querySelector('summary').focus();event.stopPropagation()}});
  $('backTop').onclick=()=>window.scrollTo({top:0,behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  $('entries').addEventListener('contextmenu',event=>{if(!event.target.closest('.entry,.entry-inline'))showContextMenu(event)});
  document.addEventListener('pointerdown',event=>{if(!$('contextMenu').contains(event.target)&&!contextSubmenu?.panel.contains(event.target)&&!contextSubmenu?.contains?.(event.target))closeContextMenu()});
  $('contextMenu').addEventListener('keydown',event=>contextMenuKeydown(event,$('contextMenu')));
  $('contextMenu').addEventListener('pointerover',event=>{
    if(contextSubmenu?.hover){contextSubmenu.hover(event.target);return}
    if(!contextSubmenu||contextSubmenu.panel.hidden||contextSubmenu.trigger.contains(event.target))return;
    const button=event.target.closest('button');
    if(!button||button.matches('.context-submenu-trigger:enabled'))return;
    // Let the pointer travel diagonally into a tall flyout across other rows.
    cancelContextHover();
    if(event.pointerType==='mouse')contextHoverTimer=setTimeout(()=>closeContextSubmenu(),180);
    else closeContextSubmenu();
  });
  $('contextMenu').addEventListener('focusin',event=>{if(contextSubmenu&&!(contextSubmenu.trigger.closest('.shell-command')||contextSubmenu.trigger).contains(event.target))closeContextSubmenu()});
  $('contextMenu').addEventListener('scroll',()=>closeContextSubmenu(),{passive:true});
  addEventListener('scroll',()=>{const back=$('backTop'),hide=window.scrollY<400;if(back.hidden!==hide)back.hidden=hide;if(!$('contextMenu').hidden)closeContextMenu()},{passive:true});
  addEventListener('resize',()=>{
    closeContextMenu();applySidebar();
    const dialog=$('generalSettingsDialog');
    if(dialog.open)dialog.querySelector('[role=tab][aria-selected=true]')?.scrollIntoView?.({block:'nearest',inline:'nearest'});
  });
  const tips={back:'返回上一个已浏览目录',forward:'前进到下一个已浏览目录',up:'打开当前目录的上一级',refresh:'重新读取当前目录（F5）',go:'打开地址栏中的目录',favorite:'将当前目录添加到快速访问，重启后仍会保留',newFolder:'在当前目录新建文件夹',upload:'上传文件到当前目录，同名文件不会覆盖',rename:'修改所选文件或文件夹的名称（F2）',move:'把所选项目移动到其他目录；同名时选择处理方式',remove:'将所选项目直接移入回收站（Delete）',download:'下载所选文件的原文件',openFolderTab:'在工具箱新标签页打开所选目录',selectAll:'选择当前页全部项目',clearSelection:'取消当前所有选择',previous:'显示上一页项目',next:'显示下一页项目',pageSize:'选择每页显示条数；自动记忆，大图标较多时可选较小数量',backToolbox:'返回仓鼠工具箱的批处理工具',openGeneralSettings:'通用设置：播放、界面、任务提醒、共享与远程访问及启动'};
  for(const [id,text]of Object.entries(tips)){const control=$(id);if(control)explorerCopyAttribute(control,'title',text);}
  explorerShortcuts.tips=tips;
  initializeExplorerLayoutSettings();
  const decorate=node=>{if(node.nodeType!==1)return;for(const b of [node,...node.querySelectorAll('button,[role=button],select')])if(b.matches('button,[role=button],select')&&!b.title)b.title=b.getAttribute('aria-label')||b.textContent.trim()};
  decorate(document.body);new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes)decorate(node)}).observe(document.body,{subtree:true,childList:true});
}
