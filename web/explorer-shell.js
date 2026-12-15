'use strict';

// Navigation controls and menus share the same actions and permission checks as the toolbar.
let contextReturnFocus=null,contextSubmenu=null,shellInitialized=false;
let openWithItem=null,nativeFileOpening=false;
let shortcutRevision=0,shortcutAbort=null;
let propertyRevision=0,propertyAbort=null,propertySizeAbort=null;
async function showResourceProperties(item={Path:path,Name:path.split(/[\\/]/).filter(Boolean).pop()||'根目录'}){
  propertyAbort?.abort();propertySizeAbort?.abort();propertySizeAbort=null;const controller=new AbortController(),revision=++propertyRevision,propertyRoot=root;propertyAbort=controller;
  const dialog=$('propertiesDialog'),list=$('propertiesList');list.replaceChildren();setExplorerCopy($('propertiesError'),'');setExplorerCopy($('propertiesStatus'),'正在读取属性…');if(!dialog.open)dialog.showModal();
  try{const data=await api('properties',{Path:item.Path,Version:item.Version||''},root,controller.signal);if(revision!==propertyRevision||!dialog.open)return;
    const type=data.Dir?'文件夹':({image:'图片',video:'视频',audio:'音频',text:'文本',pdf:'PDF 文档',shortcut:'Windows 快捷方式'}[data.Kind]||'文件');
    const fields=[['名称',data.Name],['类型',type],['位置',local?data.Path:(boot.Roots.find(x=>x.ID===root)?.Name||'共享目录')+(data.Path?'/'+data.Path:'')],['大小',data.Dir?'未统计':'{size}（{bytes} 字节）'],['修改时间',formatExplorerDate(data.Modified)]];
    if(data.Created)fields.push(['创建时间',formatExplorerDate(data.Created)]);if(data.Accessed)fields.push(['访问时间',formatExplorerDate(data.Accessed)]);
    if(data.Width>0&&data.Height>0)fields.push(['分辨率','{width} × {height} 像素']);
    if(data.Kind==='video'||data.Kind==='audio')fields.push(['时长',data.Duration>0?mediaTime(data.Duration):'未知']);
    if(data.ImageFormat)fields.push(['图片编码',data.ImageFormat.toUpperCase()]);
    if(data.VideoCodec)fields.push(['视频编码',data.VideoCodec]);if(data.AudioCodec)fields.push(['音频编码',data.AudioCodec]);if(data.Container)fields.push(['封装格式',data.Container]);
    if(typeof data.ReadOnly==='boolean')fields.push(['只读',data.ReadOnly?'是':'否']);if(typeof data.Hidden==='boolean')fields.push(['隐藏',data.Hidden?'是':'否']);if(boot.Platform!=='windows'&&data.Permissions)fields.push(['权限',data.Permissions]);
    for(const [label,value] of fields){const term=document.createElement('dt'),description=document.createElement('dd');setExplorerCopy(term,label);
      if(['类型','只读','隐藏'].includes(label)||label==='时长'&&value==='未知')setExplorerCopy(description,value);
      else if(label==='分辨率')setExplorerCopy(description,value,{width:data.Width,height:data.Height});
      else if(label==='大小'&&!data.Dir)setExplorerCopy(description,value,{size:bytes(data.Size),bytes:locale=>Number(data.Size).toLocaleString(locale)});
      else description.textContent=value||'—';
      if(label==='大小'&&data.Dir){
        const size=document.createElement('span');setExplorerCopy(size,'未统计');description.replaceChildren(size);description.className='property-size';
        const calculate=button('计算',async()=>{
          if(propertySizeAbort){propertySizeAbort.abort();return}
          const sizeController=new AbortController();propertySizeAbort=sizeController;setExplorerCopy(calculate,'停止');explorerCopyAttribute(calculate,'title','停止计算目录大小');setExplorerCopy($('propertiesError'),'');setExplorerCopy($('propertiesStatus'),'正在计算目录大小… 大目录可能需要一些时间，关闭属性可取消。');
          try{const result=await api('properties-size',{Path:item.Path,Version:item.Version||''},propertyRoot,sizeController.signal);if(revision!==propertyRevision||!dialog.open)return;
            setExplorerCopy(size,result.Complete?'{size}（{bytes} 字节）':'至少 {size}（{bytes} 字节）',{size:bytes(result.Size),bytes:locale=>Number(result.Size).toLocaleString(locale)});
            const summary=result.Skipped?'{files} 个文件，{dirs} 个子目录，跳过 {skipped} 项。{note}':'{files} 个文件，{dirs} 个子目录。{note}';
            const note=result.Note||'按文件大小统计，非磁盘占用；统计期间文件变化可能影响结果。';
            setExplorerCopy($('propertiesStatus'),summary,{files:result.Files,dirs:result.Directories,skipped:result.Skipped,note:()=>window.hamsterPresentation?.text(note)||note});
          }catch(e){if(revision===propertyRevision&&dialog.open){setExplorerCopy($('propertiesStatus'),e.name==='AbortError'?'已停止计算。':'');if(e.name!=='AbortError')setExplorerCopy($('propertiesError'),e.message)}}
          finally{if(propertySizeAbort===sizeController)propertySizeAbort=null;if(revision===propertyRevision&&dialog.open){setExplorerCopy(calculate,'重新计算');explorerCopyAttribute(calculate,'title','重新计算目录大小')}}
        });calculate.className='property-size-button';setExplorerCopy(calculate,'计算');explorerCopyAttribute(calculate,'title','递归计算文件夹内文件大小，不读取文件内容');description.append(calculate)
      }
      list.append(term,description)}setExplorerCopy($('propertiesStatus'),data.MediaError||'');
  }catch(e){if(revision===propertyRevision&&e.name!=='AbortError'){setExplorerCopy($('propertiesStatus'),'');setExplorerCopy($('propertiesError'),e.message)}}
}
async function openDirectoryShortcut(item,newTab=false,showTarget=false){
  if(!item||item.Kind!=='shortcut'||loading||mutating)return;
  if(!item.Version){say('选择已过期，请刷新目录后重新选择',true);return}
  const revision=++shortcutRevision,tabID=activeFileTab,itemRoot=root,itemPath=path,navigationRevision=requestID;
  shortcutAbort?.abort();const controller=new AbortController();shortcutAbort=controller;
  const current=()=>revision===shortcutRevision&&tabID===activeFileTab&&itemRoot===root&&itemPath===path&&navigationRevision===requestID&&!mutating;
  stopVideoHover();say('正在读取快捷方式目标…');
  try{
    const result=await api('shortcut',{Path:item.Path,Version:item.Version},itemRoot,controller.signal);if(!current())return;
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
function formatExplorerDate(value){const date=new Date(value);return Number.isFinite(date.getTime())&&date.getUTCFullYear()>1?explorerDateFormatter.format(date):''}
const explorerDocumentOutline='M6 3h8l4 4v14H6Z';
const explorerIconPaths={
  back:['m14.5 5-7 7 7 7'],forward:['m9.5 5 7 7-7 7'],up:['M12 20V4m-7 7 7-7 7 7'],refresh:['M20 7v5h-5','M20 12a8 8 0 1 0-2.3 5.7M20 7l-2.3-2.4'],
  plus:['M12 5v14M5 12h14'],sidebar:['M4 4h16v16H4Z','M9 4v16m7-11-3 3 3 3'],menu:['M4 6h16M4 12h16M4 18h16'],
  folderOpen:['M3 8V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2','M3 11h18l-3 9H5l-2-9Z'],
  folderShortcut:['M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z','M5 18v-2a3 3 0 0 1 3-3h5m-3-3 3 3-3 3'],
  upload:['M12 16V3m-5 5 5-5 5 5','M4 15v5h16v-5'],download:['M12 3v13m-5-5 5 5 5-5','M4 16v4h16v-4'],
  info:['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z','M12 11v6M12 7h.01'],edit:['m4 16-1 5 5-1L20 8l-4-4L4 16Z','m13 7 4 4'],
  trash:['M4 7h16M9 3h6l1 4M6 7l1 14h10l1-14','M10 11v6M14 11v6'],copy:['M9 9h12v12H9Z','M15 9V3H3v12h6'],external:['M14 3h7v7M21 3 10 14','M10 5H4v15h15v-6'],
  cut:['M9 8 20 19M9 16 20 5','M8 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM8 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
  paste:['M9 5H5v16h14V5h-4','M9 3h6v4H9ZM9 12h6M9 16h6'],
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
  network:['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z','M2 12h20M12 2c5 5 5 15 0 20-5-5-5-15 0-20Z'],
  computer:['M3 4h18v13H3Z','M8 21h8M12 17v4M3 14h18'],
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
  archive:'7z zip rar tar gz bz2 xz zst tgz tbz2 txz cab iso',
  document:'doc docx odt rtf pages epub mobi azw azw3',
  spreadsheet:'xls xlsx xlsm xlsb ods csv tsv numbers',
  presentation:'ppt pptx pps ppsx odp key',
  code:'go py js jsx ts tsx java c h cpp hpp cs rs php rb sh bash bat cmd ps1 json xml html htm css scss sql yaml yml toml ini conf cfg',
  application:'exe msi msix app appimage apk dmg pkg deb rpm',
  shortcut:'lnk url webloc desktop',font:'ttf otf woff woff2',text:'txt log md markdown srt ass ssa vtt nfo',pdf:'pdf'
}))for(const extension of extensions.split(' '))explorerExtensionIcons.set(extension,kind);
function explorerIconKind(item){
  if(item.Kind==='drive')return 'drive';
  if(item.Kind==='network-share')return 'shared';
  if(item.Dir)return 'folder';
  if(item.Kind==='shortcut')return 'folderShortcut';
  // File kinds still control preview/playback; this classification only changes artwork.
  if(['image','video','audio'].includes(item.Kind))return item.Kind;
  const name=String(item.Name||'').toLowerCase();
  if(/\.(?:7z|zip)\.\d{3,}$|\.(?:r|z)\d{2,}$/.test(name))return 'archive';
  const extension=/\.([^.]+)$/.exec(name)?.[1]||'';
  return explorerExtensionIcons.get(extension)||(Object.hasOwn(explorerIconPaths,item.Kind)?item.Kind:'file');
}
function explorerIcon(kind){
  if(!Object.hasOwn(explorerIconPaths,kind))kind='file';
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.5');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');svg.classList.add('file-symbol','symbol-'+kind);svg.dataset.icon=kind;
  for(const [index,d] of explorerIconPaths[kind].entries()){const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',d);if(index===0&&kind!=='audio')path.classList.add('symbol-body');svg.append(path)}
  const badge={pdf:'PDF',document:'W'}[kind];
  if(badge){const text=document.createElementNS(svg.namespaceURI,'text');text.setAttribute('x','12');text.setAttribute('y','17');text.setAttribute('text-anchor','middle');text.setAttribute('stroke','none');text.setAttribute('fill','currentColor');text.setAttribute('font-size',kind==='pdf'?'4.6':'7');text.setAttribute('font-family','Segoe UI, sans-serif');text.setAttribute('font-weight','700');text.textContent=badge;svg.append(text)}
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
function closeContextSubmenu(restoreFocus=false){
  if(!contextSubmenu)return;contextSubmenu.panel.hidden=true;contextSubmenu.trigger.setAttribute('aria-expanded','false');
  if(restoreFocus&&contextSubmenu.trigger.isConnected)contextSubmenu.trigger.focus();
}
function openContextSubmenu(focus=false){
  if(!contextSubmenu||contextSubmenu.trigger.disabled||$('contextMenu').hidden)return;
  const {panel,trigger}=contextSubmenu;panel.hidden=false;trigger.setAttribute('aria-expanded','true');
  const anchor=trigger.getBoundingClientRect(),parent=$('contextMenu').getBoundingClientRect(),box=panel.getBoundingClientRect();
  const beside=innerWidth>760&&innerWidth>=parent.width+box.width+24;
  const x=beside?(parent.right+box.width+8<=innerWidth?parent.right-1:parent.left-box.width+1):parent.left;
  panel.style.left=Math.max(8,Math.min(x,innerWidth-box.width-8))+'px';panel.style.top=Math.max(8,Math.min(anchor.top,innerHeight-box.height-8))+'px';
  if(focus)panel.querySelector('button:not(:disabled):not([hidden])')?.focus();
}
function addContextSubmenu(label,items,enabled=true){
  const trigger=contextMenuButton(label,()=>{if(contextSubmenu?.panel.hidden)openContextSubmenu(true);else closeContextSubmenu(true)},enabled,'external');
  trigger.classList.add('context-submenu-trigger');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');trigger.setAttribute('aria-controls','contextSubmenu');explorerCopyAttribute(trigger,'aria-label',label+'，展开子菜单');
  const arrow=controlIcon('forward');arrow.classList.add('context-submenu-arrow');trigger.append(arrow);
  const panel=document.createElement('div');panel.id='contextSubmenu';panel.className='context-menu context-submenu';panel.hidden=true;panel.setAttribute('role','menu');explorerCopyAttribute(panel,'aria-label',label);
  const back=contextMenuButton('返回',()=>closeContextSubmenu(true),true,'back');back.hidden=innerWidth>760;panel.append(back);
  for(const [text,run,active=true,kind=contextMenuIcon(text)]of items)panel.append(contextMenuButton(text,()=>{closeContextMenu();run()},active,kind));
  panel.addEventListener('keydown',event=>contextMenuKeydown(event,panel));trigger.addEventListener('pointerenter',event=>{if(event.pointerType==='mouse')openContextSubmenu()});
  contextSubmenu={trigger,panel};$('contextMenu').append(trigger);document.body.append(panel);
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
  for(const [id,kind] of [['openSelected','folderOpen'],['openLocal','external'],['newFolder','folder'],['upload','upload'],['paste','paste'],['copy','copy'],['cut','cut'],['uploadFolder','upload'],['copyTo','copy'],['move','move'],['rename','edit'],['remove','trash'],['download','download'],['openFolderTab','plus'],['selectAll','select'],['clearSelection','close'],['browserHelp','info']]){const element=$(id),text=element.textContent.replace(/^[＋↑]\s*/,'');element.replaceChildren(controlIcon(kind),document.createTextNode(text));element.classList.add('icon-label-button')}
  $('newFile').replaceChildren(controlIcon('text'),document.createTextNode('新建文件'));$('newFile').classList.add('icon-label-button');
  $('selectMode').prepend(controlIcon('select'));$('selectMode').classList.add('icon-label-button');
  $('moreActions').querySelector('summary').prepend(controlIcon('more'));
}
function updateExplorerSort(){
  const text=(source,values)=>window.hamsterPresentation?.text(source,values)||source.replace(/\{([a-z]+)\}/g,(token,key)=>values?.[key]??token);
  const direction=text(sortOrder==='asc'?'升序':'降序');let label='';
  for(const action of $('sortOptions').querySelectorAll('button')){
    const active=action.dataset.sortValue===sortKey||action.dataset.orderValue===sortOrder;
    action.setAttribute('aria-pressed',String(active));if(action.dataset.sortValue===sortKey)label=action.textContent;
  }
  $('sortTrigger').title=text('排序 · {column} · {direction}',{column:label.trim(),direction});$('sortTrigger').setAttribute('aria-label',$('sortTrigger').title);
  for(const b of document.querySelectorAll('[data-sort-key]')){
    const active=b.dataset.sortKey===sortKey;b.classList.toggle('active',active);
    const column=text(explorerColumns[b.dataset.sortKey]?.[0]||'名称');
    b.title=text('按{column}排序',{column});
    b.setAttribute('aria-label',active?text('按{column}排序，当前{direction}',{column,direction}):b.title);
    b.querySelector('.sort-mark').textContent=active?(sortOrder==='asc'?'↑':'↓'):'';
  }
  for(const handle of $('listHeader').querySelectorAll('[data-resize-column]')){
    const column=text(explorerColumns[handle.dataset.resizeColumn]?.[0]||'名称');
    handle.title=text('拖动调整{column}列宽，双击恢复默认',{column});
    handle.setAttribute('aria-label',text('调整{column}列宽',{column}));
  }
}
window.addEventListener('hamster-presentation-change',()=>{
  updateExplorerSort();
  const menu=$('listColumnsMenu');
  if(menu.hidden)return;
  const box=menu.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(box.left,innerWidth-box.width-8))+'px';
  menu.style.top=Math.max(8,Math.min(box.top,innerHeight-box.height-8))+'px';
});
let pendingExplorerSort=null;
async function applyExplorerSort(key,order){
  if(mutating||key===sortKey&&order===sortOrder)return;
  const change={before:pendingExplorerSort?.before||{key:sortKey,order:sortOrder}};
  pendingExplorerSort=change;
  sortKey=key;sortOrder=order;updateExplorerSort();
  clearTimeout(searchTimer);
  const listing=navigate(path,{remember:false}),revision=requestID;
  const ok=await listing;
  if(pendingExplorerSort!==change)return;
  pendingExplorerSort=null;
  if(revision!==requestID)return;
  if(!ok){sortKey=change.before.key;sortOrder=change.before.order;updateExplorerSort();return}
  defaultSort=key;defaultOrder=order;persistExplorerLayout({sort:key,order});
}
function cacheExplorerView(){try{localStorage.setItem('hamster.files.view',JSON.stringify({...defaultExplorerLayout(),rememberLayouts,pageSize,sidebarCollapsed,sidebarGroups,detailsPane:detailsPaneOpen,hoverPreview:hoverPreviewEnabled,groupEntries,inlineFolders,showHidden,showExtensions,showThumbnails,doubleClickUp,listColumns,listColumnWidths}));return true}catch{return false}}

const explorerColumns={duration:['时长',56],size:['大小',86],modified:['修改时间',136],created:['创建时间',136],type:['类型',102],extension:['扩展名',72],attributes:['属性',122],target:['链接目标',180],'image-size':['图像尺寸',110]};
const defaultExplorerColumns=['duration','size','modified'];
const metadataExplorerColumns=['created','attributes','image-size'];
let listColumns=[...defaultExplorerColumns],columnObserver=null,columnReads=new Map(),columnQueue=[];
let listColumnWidths={},cancelExplorerColumnResize=null;

function readExplorerColumns(value){return Array.isArray(value)?[...new Set(value.filter(key=>Object.hasOwn(explorerColumns,key)))]:[...defaultExplorerColumns]}
function explorerColumnMinWidth(key){return key==='name'?116:52}
function readExplorerColumnWidths(value){
  return Object.fromEntries(Object.entries(value||{}).filter(([key,width])=>(key==='name'||Object.hasOwn(explorerColumns,key))&&Number.isInteger(width)&&width>=explorerColumnMinWidth(key)&&width<=1200));
}
function explorerTypeLabel(item){return item.Dir?(item.Kind==='drive'?'磁盘':item.Kind==='network-share'?'共享目录':'文件夹'):({image:'图像',video:'视频',audio:'音频',text:'文本文档',pdf:'PDF 文档',archive:'压缩包',shortcut:'快捷方式'})[item.Kind]||'其他文件'}
function explorerExtension(item){const dot=item.Name.lastIndexOf('.');return !item.Dir&&dot>0&&dot<item.Name.length-1?item.Name.slice(dot).toLowerCase():''}
function explorerAttributeLabel(flags=0){return ['只读','隐藏','系统','存档','可执行'].filter((_,index)=>flags&(1<<index)).join(' · ')||'普通文件'}
function explorerColumnText(card,key){
  const item=card.explorerEntry,metadata=card.columnDetails||item.SortMetadata||{};
  switch(key){
    case 'type':return explorerTypeLabel(item);
    case 'extension':return explorerExtension(item)||'—';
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
  for(const controller of columnReads.values())controller.abort();columnReads.clear();
}
function enqueueExplorerColumnReads(cards){
  if(!isListLayout()||!listColumns.some(key=>metadataExplorerColumns.includes(key)))return;
  const wanted=cards.filter(card=>card.explorerEntry.Kind!=='drive'&&listColumns.some(key=>metadataExplorerColumns.includes(key)&&(key!=='image-size'||card.explorerEntry.Kind==='image')&&!card.columnFields?.has(key)));
  if(typeof IntersectionObserver!=='function'){columnQueue=wanted.slice(0,30);pumpExplorerColumnReads();return}
  columnObserver=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting){columnQueue=columnQueue.filter(card=>card!==target);columnReads.get(target)?.abort();continue}
      if(!columnReads.has(target)&&!columnQueue.includes(target))columnQueue.push(target);
    }
    pumpExplorerColumnReads();
  },{rootMargin:'100px 0px'});
  for(const card of wanted)columnObserver.observe(card);
}
function pumpExplorerColumnReads(){
  while(columnReads.size<2&&columnQueue.length){
    const card=columnQueue.shift();if(!card.isConnected)continue;
    const item=card.explorerEntry,fields=listColumns.filter(key=>metadataExplorerColumns.includes(key)&&(key!=='image-size'||item.Kind==='image')&&!card.columnFields?.has(key));
    if(!fields.length)continue;
    const controller=new AbortController();columnReads.set(card,controller);
    const complete=data=>{
      if(controller.signal.aborted||!card.isConnected)return;
      card.columnFields??=new Set();for(const key of fields)card.columnFields.add(key);
      card.columnDetails={...item.SortMetadata,...card.columnDetails,...data};
      for(const key of fields){const cell=card.querySelector('[data-list-column="'+key+'"]');if(cell)updateColumnCell(card,cell,key)}
      columnObserver?.unobserve(card);
    };
    api('properties',{Path:item.Path,Version:item.Version||'',Columns:fields},root,controller.signal).then(complete,()=>complete({})).finally(()=>{
      if(columnReads.get(card)===controller){columnReads.delete(card);pumpExplorerColumnReads()}
    });
  }
}
function applyExplorerColumnWidths(announce=true){
  const listing=$('listingScroll').parentElement,widths=listColumns.map(key=>listColumnWidths[key]??explorerColumns[key][1]);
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
    const width=handle.columnHeading.getBoundingClientRect().width;
    handle.setAttribute('aria-valuenow',String(Math.round(width||listColumnWidths[handle.dataset.resizeColumn]||explorerColumnMinWidth(handle.dataset.resizeColumn))));
  }
}
function saveExplorerColumnWidths(){
  cacheExplorerView();savePreferences({listColumnWidths:{...listColumnWidths}});
}
function addExplorerColumnResizer(heading,key){
  const handle=document.createElement('span'),minimum=explorerColumnMinWidth(key);
  handle.className='list-column-resizer';handle.dataset.resizeColumn=key;handle.columnHeading=heading;handle.tabIndex=0;
  handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','vertical');
  handle.setAttribute('aria-valuemin',String(minimum));handle.setAttribute('aria-valuemax','1200');
  const measure=()=>heading.getBoundingClientRect().width||listColumnWidths[key]||explorerColumns[key]?.[1]||minimum;
  const resize=(value,dragging=false)=>{
    listColumnWidths[key]=Math.max(minimum,Math.min(1200,Math.round(value)));
    applyExplorerColumnWidths(!dragging);
    if(dragging)handle.setAttribute('aria-valuenow',String(listColumnWidths[key]));
  };
  const reset=()=>{if(!Object.hasOwn(listColumnWidths,key))return;delete listColumnWidths[key];applyExplorerColumnWidths();saveExplorerColumnWidths()};
  handle.ondblclick=event=>{event.preventDefault();event.stopPropagation();reset()};
  handle.onkeydown=event=>{
    if(!['ArrowLeft','ArrowRight','Home'].includes(event.key)||event.altKey||event.ctrlKey||event.metaKey||cancelExplorerColumnResize)return;
    event.preventDefault();event.stopPropagation();
    if(event.key==='Home')reset();else{resize(measure()+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?32:8));saveExplorerColumnWidths()}
  };
  handle.addEventListener('pointerdown',event=>{
    if(event.button!==0||handle.hidden)return;
    event.preventDefault();event.stopPropagation();cancelExplorerColumnResize?.();
    handle.focus({preventScroll:true});
    const scroller=$('listingScroll'),startX=event.clientX,pointer=event.pointerId,startLeft=scroller.scrollLeft,startWidth=measure(),previous=listColumnWidths[key];
    handle.setPointerCapture?.(pointer);
    document.body.classList.add('resizing-list-column');
    const move=e=>{if(e.pointerId===pointer){e.preventDefault();resize(startWidth+e.clientX-startX+scroller.scrollLeft-startLeft,true)}};
    const finish=commit=>{
      window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',cancel);window.removeEventListener('keydown',escape,true);
      handle.removeEventListener('lostpointercapture',cancel);window.removeEventListener('blur',abort);
      cancelExplorerColumnResize=null;document.body.classList.remove('resizing-list-column');
      if(handle.hasPointerCapture?.(pointer))handle.releasePointerCapture(pointer);
      if(commit&&listColumnWidths[key]!==previous)saveExplorerColumnWidths();
      if(!commit){if(previous===undefined)delete listColumnWidths[key];else listColumnWidths[key]=previous}
      applyExplorerColumnWidths();
    };
    const up=e=>{if(e.pointerId===pointer)finish(true)},cancel=e=>{if(e.pointerId===pointer)finish(false)},abort=()=>finish(false);
    const escape=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();abort()}};
    cancelExplorerColumnResize=abort;
    window.addEventListener('pointermove',move,{passive:false});window.addEventListener('pointerup',up);window.addEventListener('pointercancel',cancel);
    handle.addEventListener('lostpointercapture',cancel);window.addEventListener('keydown',escape,true);window.addEventListener('blur',abort);
  });
  heading.after(handle);return handle;
}
function syncExplorerColumns(){
  const list=isListLayout(),header=$('listHeader'),scroller=$('listingScroll');
  cancelExplorerColumnResize?.();
  header.hidden=$('listHeadingBar').hidden=$('listColumnsButton').hidden=!list;
  stopExplorerColumnReads();
  if(!list){closeExplorerColumnsMenu();return}
  const position=new Map(listColumns.map((key,index)=>[key,index+3]));
  const configure=(cell,key)=>{cell.dataset.listColumnVisible=String(position.has(key));cell.style.setProperty('--list-track',position.get(key)||'auto')};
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
    configure(cell,key);
    const handle=header.querySelector('[data-resize-column="'+key+'"]')||addExplorerColumnResizer(cell,key);
    handle.hidden=!position.has(key);handle.style.setProperty('--list-track',position.get(key)||'auto');
  }
  applyExplorerColumnWidths();
  $('listHeadingScroll').scrollLeft=scroller.scrollLeft;
  const cards=[...$('entries').querySelectorAll(':scope > .entry')];
  for(const card of cards){
    const open=card.querySelector('.entry-open');
    for(const key of listColumns){
      if(open.querySelector('[data-list-column="'+key+'"]'))continue;
      const cell=document.createElement('span');cell.className='entry-column-extra';cell.dataset.listColumn=key;open.append(cell);updateColumnCell(card,cell,key);
    }
    for(const cell of open.querySelectorAll('[data-list-column]'))configure(cell,cell.dataset.listColumn);
  }
  updateExplorerSort();enqueueExplorerColumnReads(cards);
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
  document.body.classList.toggle('sidebar-collapsed',sidebarCollapsed);
  const expanded=mobile?document.body.classList.contains('nav-open'):!sidebarCollapsed;
  $('sidebar').inert=!expanded;
  const label=expanded?'收起左侧导航':'展开左侧导航';
  explorerHint($('sidebarToggle'),label);$('sidebarToggle').setAttribute('aria-expanded',String(expanded));
}
function closeContextMenu(restoreFocus=false){
  if(contextSubmenu){contextSubmenu.panel.remove();contextSubmenu=null}
  const menu=$('contextMenu');if(!menu||menu.hidden)return;
  menu.hidden=true;menu.classList.remove('resource-context-menu');menu.replaceChildren();
  if(restoreFocus&&contextReturnFocus?.isConnected)contextReturnFocus.focus();contextReturnFocus=null;
}

let explorerPathMenu=null;
function closeExplorerPathMenu(restoreFocus=false){
  const state=explorerPathMenu;if(!state)return;
  explorerPathMenu=null;state.controller?.abort();state.anchor.setAttribute('aria-expanded','false');
  const menu=$('explorerPathMenu');menu.hidden=true;menu.replaceChildren();
  if(restoreFocus&&state.anchor.isConnected)state.anchor.focus();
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
  if(mutating||document.querySelector('dialog[open]'))return null;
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
  const crumbs=$('crumbs'),width=crumbs.clientWidth;if(!width)return;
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
  $('explorerPathTrail').hidden=true;$('explorerPathEditor').hidden=false;
  const field=$('location');field.value=path;field.focus();field.select();
}
function closeExplorerPathEditor(restoreFocus=false){
  if($('explorerPathEditor').hidden)return;
  $('explorerPathEditor').hidden=true;$('explorerPathTrail').hidden=false;
  if(local)$('location').value=path;
  fitExplorerPath();
  if(restoreFocus)$('explorerPathEdit').focus();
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
    if(!bar.contains(event.target)&&!menu.contains(event.target)){closeExplorerPathMenu();closeExplorerPathEditor()}
  },true);
  document.addEventListener('keydown',event=>{
    if($('app').hidden||document.querySelector('dialog[open]')||event.isComposing)return;
    const key=event.key.toLowerCase();
    if(local&&(((event.ctrlKey||event.metaKey)&&key==='l')||(event.altKey&&key==='d'))){
      event.preventDefault();startExplorerPathEditor();
    }else if(key==='f4'||event.altKey&&key==='arrowdown'&&bar.contains(document.activeElement)){
      event.preventDefault();openExplorerPathRecent();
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
  if(window.ResizeObserver)new ResizeObserver(fitExplorerPath).observe($('crumbs'));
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
  const box=menu.getBoundingClientRect();menu.style.left=Math.max(8,Math.min(x,innerWidth-box.width-8))+'px';menu.style.top=Math.max(8,Math.min(y,innerHeight-box.height-8))+'px';menu.querySelector('button:not(:disabled)')?.focus();
}
function showQuickAccessContext(event,folder,target){
  event.preventDefault();event.stopPropagation();closeContextMenu();if(!local||document.querySelector('dialog[open]'))return;
  contextReturnFocus=target;const menu=$('contextMenu');
  const index=favorites.indexOf(folder),movable=!mutating&&!quickAccessSaving&&index>=0;
  for(const [label,run,enabled] of [['打开目录',()=>navigate(folder),!loading&&!mutating],['在新标签页打开',()=>openFileTab({root:'',path:folder}),!mutating],['移到顶部',()=>moveQuickAccess(folder,favorites[0]),movable&&index>0],['上移一位',()=>moveQuickAccess(folder,favorites[index-1]),movable&&index>0],['下移一位',()=>moveQuickAccess(folder,favorites[index+1],true),movable&&index<favorites.length-1],['移到底部',()=>moveQuickAccess(folder,favorites.at(-1),true),movable&&index<favorites.length-1],['从快速访问取消固定',()=>setQuickAccess(folder,false),!quickAccessSaving]])menu.append(contextMenuButton(label,()=>{closeContextMenu();run()},enabled));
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
  event.preventDefault();event.stopPropagation();closeContextMenu();if(document.querySelector('dialog[open]'))return;
  const tab=fileTabs.find(item=>item.id===id),index=fileTabs.indexOf(tab);if(!tab)return;
  contextReturnFocus=target;const menu=$('contextMenu'),ready=!mutating;
  const refresh=async()=>{if(id!==activeFileTab)await switchFileTab(id);else await navigate(path,{remember:false,page:offset})};
  for(const [label,run,enabled]of [['新建标签页',()=>openFileTab({root:tab.root,path:tab.path}),ready&&fileTabs.length<maxFileTabs],['复制标签页',()=>duplicateFileTab(id),ready&&fileTabs.length<maxFileTabs],['刷新标签页',refresh,ready&&!loading],['向左移动',()=>moveFileTab(id,fileTabs[index-1]?.id),ready&&index>0],['向右移动',()=>moveFileTab(id,fileTabs[index+1]?.id,true),ready&&index<fileTabs.length-1],['关闭标签页',()=>closeFileTab(id),ready&&fileTabs.length>1],['关闭其他标签页',()=>closeRelatedFileTabs(id),ready&&fileTabs.length>1],['关闭右侧标签页',()=>closeRelatedFileTabs(id,true),ready&&index<fileTabs.length-1]]){
    menu.append(contextMenuButton(label,()=>{closeContextMenu();run()},enabled));
  }
  presentContextMenu(event,target);
}
let explorerPlaces={WSL:[],Mapped:[],Saved:[]},explorerPlacesBusy=false,explorerNetworkSaving=false,explorerNetworkRevision=0;
function isExplorerNetworkServer(folder){
  return local&&boot?.Platform==='windows'&&/^(?:\\\\|\/\/)[\w][\w.-]*[\\/]*$/.test(folder);
}
function updateExplorerPlaceSelection(){
  for(const location of document.querySelectorAll('.explorer-place-open'))location.classList.toggle('active',Boolean(path)&&sameBrowserPath(location.dataset.path,path));
}
function renderExplorerPlaces(){
  const lists=[$('explorerWSLList'),$('explorerNetworkList')];
  for(const list of lists)list.replaceChildren();
  const add=(list,{Path,Name,Kind},saved=false)=>{
    const row=document.createElement('div'),label=document.createElement('span');
    row.className='explorer-place-row';label.textContent=Name;
    const open=button('',()=>navigate(Path),'explorer-place-open');
    open.append(explorerIcon(Kind),label);open.title=Name===Path?Path:Name+' · '+Path;open.dataset.path=Path;
    setExplorerDropFolder(open,Path,'');
    open.onauxclick=event=>{if(event.button===1){event.preventDefault();openFileTab({root:'',path:Path})}};
    row.append(open);
    if(saved){
      const remove=button('',()=>updateExplorerNetworkLocation('remove',Path),'explorer-place-remove');
      remove.append(controlIcon('close'));explorerCopyAttribute(remove,'title','移除网络位置');explorerCopyAttribute(remove,'aria-label','移除网络位置 {path}',{path:Path});remove.disabled=explorerNetworkSaving;
      row.append(remove);
    }
    list.append(row);
  };
  for(const entry of explorerPlaces.WSL)add(lists[0],entry);
  for(const entry of explorerPlaces.Mapped)add(lists[1],entry);
  for(const folder of explorerPlaces.Saved)add(lists[1],{Path:folder,Name:folder,Kind:'network'},true);
  if(!lists[1].children.length){
    const empty=document.createElement('p');empty.className='explorer-network-empty';setExplorerCopy(empty,'可添加 SMB 服务器或共享目录');lists[1].append(empty);
  }
  $('explorerWSL').hidden=!explorerPlaces.WSL.length;
  updateExplorerPlaceSelection();
}
async function refreshExplorerPlaces(){
  if(!canUseNativePrograms()||boot.Platform!=='windows'||window.toolboxDesktopMedia?.standalone||explorerPlacesBusy)return;
  const revision=explorerNetworkRevision;
  explorerPlacesBusy=true;$('explorerNetwork').hidden=false;$('explorerPlacesRefresh').disabled=true;
  try{
    const data=await api('windows-locations',{Action:'list'});
    for(const key of ['WSL','Mapped'])explorerPlaces[key]=Array.isArray(data[key])?data[key]:[];
    if(revision===explorerNetworkRevision&&!explorerNetworkSaving)explorerPlaces.Saved=Array.isArray(data.Saved)?data.Saved:[];
    renderExplorerPlaces();
  }catch(error){if(error.status!==401)say('读取 Windows 位置失败：{error}',true,false,{error:()=>explorerText(error.message)})}
  finally{explorerPlacesBusy=false;$('explorerPlacesRefresh').disabled=false}
}
function applyExplorerSidebarGroups(){
  for(const trigger of document.querySelectorAll('[data-sidebar-group]')){
    const group=trigger.dataset.sidebarGroup,expanded=sidebarGroups[group]??(group!=='network');
    trigger.setAttribute('aria-expanded',String(expanded));
    $(trigger.getAttribute('aria-controls')).hidden=!expanded;
  }
}
function setExplorerSidebarGroup(trigger,expanded){
  if(trigger.getAttribute('aria-expanded')===String(expanded))return;
  const group=trigger.dataset.sidebarGroup;
  sidebarGroups[group]=expanded;
  applyExplorerSidebarGroups();cacheExplorerView();savePreferences({sidebarGroups:{[group]:expanded}});
}
async function updateExplorerNetworkLocation(action,folder){
  if(!canUseNativePrograms()||explorerNetworkSaving)return;
  const dialog=$('explorerNetworkDialog'),status=$('explorerNetworkError');
  explorerNetworkSaving=true;explorerNetworkRevision++;$('explorerNetworkSave').disabled=true;$('explorerNetworkCancel').disabled=true;
  for(const remove of $('explorerNetworkList').querySelectorAll('.explorer-place-remove'))remove.disabled=true;
  status.hidden=true;
  try{
    const result=await api('windows-locations',{Action:action,Path:folder});
    explorerPlaces.Saved=Array.isArray(result)?result:[];
    setExplorerSidebarGroup($('explorerNetworkToggle'),true);
    if(dialog.open)dialog.close();
  }catch(error){
    if(dialog.open){status.textContent=error.message;status.hidden=false}
    else if(error.status!==401)say(error.message,true);
  }finally{
    explorerNetworkSaving=false;$('explorerNetworkSave').disabled=false;$('explorerNetworkCancel').disabled=false;renderExplorerPlaces();
  }
}
function initializeExplorerPlaces(){
  const dialog=$('explorerNetworkDialog'),input=$('explorerNetworkPath'),add=$('explorerNetworkAdd');
  add.append(controlIcon('plus'));$('explorerPlacesRefresh').append(controlIcon('refresh'));
  $('explorerPlacesRefresh').onclick=refreshExplorerPlaces;
  add.onclick=()=>{input.value='';$('explorerNetworkError').hidden=true;dialog.showModal();input.focus()};
  $('explorerNetworkCancel').onclick=()=>dialog.close();
  dialog.addEventListener('cancel',event=>{if(explorerNetworkSaving)event.preventDefault()});
  dialog.addEventListener('close',()=>add.focus());
  $('explorerNetworkForm').onsubmit=event=>{event.preventDefault();updateExplorerNetworkLocation('add',input.value)};
}
window.addEventListener('hamster-explorer-ready',refreshExplorerPlaces);
let explorerTerminalOpening=false;
async function openExplorerTerminal(folder){
  if(!canUseNativePrograms()||!folder||loading||mutating||explorerTerminalOpening)return;
  explorerTerminalOpening=true;
  try{
    const token=new URL(boot.ToolboxURL,location.href).searchParams.get('session');
    if(!token)throw Error('无法验证本机工具箱会话，请重新打开资源管理器');
    const response=await fetch('/api/servers',{
      method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':token},
      body:JSON.stringify({Action:'local-connect',Path:folder})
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
  add(containing?'使用工具箱处理所在文件夹…':'使用工具箱处理…',()=>showToolboxLauncher(folder),enabled,'toolbox');
  const pinLabel=containing?(pinned?'所在文件夹已在快速访问中':'将所在文件夹添加到快速访问'):(pinned?'已在快速访问中':'添加到快速访问');
  add(pinLabel,()=>setQuickAccess(folder),enabled&&!quickAccessSaving&&!pinned,'plus');
  if(canUseNativePrograms()){
    add(containing?'在本地文件管理器打开所在文件夹':'在本地文件管理器打开',()=>openExplorerLocalFolder(folder),enabled&&!nativeOpening,'external');
    add(containing?'在终端打开所在文件夹':'在终端打开',()=>openExplorerTerminal(folder),enabled&&!explorerTerminalOpening,'terminal');
  }
}
function showContextMenu(event,item=null){
  stopVideoHover();
  event.preventDefault();closeContextMenu();closeExplorerColumnsMenu();
  if(loading||mutating||document.querySelector('dialog[open]'))return;
  const target=event.target.closest?.('.entry-open')||event.target.closest?.('.entry')?.querySelector('.entry-open');
  contextReturnFocus=event.target.closest?.('button')||target||document.activeElement;
  if(item&&!selection.has(item.Path)){selection.clear();if(item.Kind!=='drive'){selection.add(item.Path);selectionAnchor=item.Path}actions()}
  const menu=$('contextMenu'),add=(label,run,enabled=true,kind=contextMenuIcon(label),target=menu)=>{
    const entry=contextMenuButton(label,()=>{closeContextMenu();run()},enabled,kind);target.append(entry);return entry;
  };
  if(item){
    menu.classList.add('resource-context-menu');
    const items=selected(),one=items.length<=1;
    const mediaItem=!item.Dir&&['image','video'].includes(item.Kind);
    const open=add(item.Dir?'打开目录':item.Kind==='shortcut'?'打开目标文件夹':mediaItem?'按默认方式打开':'预览文件',()=>activateResource(item),one,explorerIconKind(item));
    open.dataset.keyHint='Enter';
    if(writable()&&item.Kind!=='drive'){
      const quick=document.createElement('div');quick.className='context-quick-actions';quick.setAttribute('role','group');explorerCopyAttribute(quick,'aria-label','常用文件操作');
      explorerCopyAttribute(add('剪切',()=>copySelectedResources('move'),Boolean(items.length),'cut',quick),'title','剪切（Ctrl+X）');
      explorerCopyAttribute(add('复制',()=>copySelectedResources('copy'),Boolean(items.length),'copy',quick),'title','复制（Ctrl+C）');
      explorerCopyAttribute(add('重命名',()=>$('rename').click(),!$('rename').disabled,'edit',quick),'title','重命名（F2）');
      explorerCopyAttribute(add('删除…',()=>$('remove').click(),!$('remove').disabled,'trash',quick),'title','删除（Delete）');
      menu.append(quick);
    }
    if(item.Dir)addExplorerFolderActions(add,item.Path,{enabled:one});
    else if(one&&local)addExplorerFolderActions(add,editorParentPath(item.Path),{containing:true});
    if(mediaItem){
      const ways=[['在当前页预览',()=>preview(rows.indexOf(item),{direct:true}),one,explorerIconKind(item)]];
      if(window.toolboxDesktopMedia&&canUseNativePrograms())ways.push(['仓鼠预览窗口打开',()=>window.toolboxDesktopMedia.openWindow(item),one,'floating']);
      ways.push([item.Kind==='image'?'悬浮查看':local?'浏览器悬浮播放':'悬浮播放',()=>openFloatingMedia(item,root),one,'floating']);
      if(canUseNativePrograms()){
        ways.push(['使用 mpv 原生播放器打开',()=>openNativeMedia(item),one&&Boolean(item.Version),item.Kind]);
        ways.push(['其他播放器／程序…',()=>chooseFileApplication(item),one&&!nativeFileOpening&&Boolean(item.Version),'application']);
      }
      if(local)ways.push(['设置默认预览方式…',()=>{$('openGeneralSettings').click();$('generalTabPlayback').click();if(innerWidth>760)$(item.Kind==='image'?'ImagePreviewMode':'VideoPreviewMode')?.focus()},true,'info']);
      addContextSubmenu('打开方式',ways,one);
    }
    if(!item.Dir&&writable()&&!['image','video','audio','pdf','archive','shortcut','drive'].includes(item.Kind))add('编辑文件',()=>openTextEditor(item),one&&!mutating,'text');
    if(local&&!item.Dir&&item.Kind==='archive'&&typeof openArchiveExtraction==='function')add('解压资源…',()=>openArchiveExtraction(item),one&&Boolean(item.Version));
    if(writable()&&item.Kind!=='drive'&&typeof copySelectedResources==='function')add('复制到…',()=>openTransferPicker('copy'));
    if(item.Kind==='shortcut'){
      add('在新标签页打开目标文件夹',()=>openDirectoryShortcut(item,true),one&&Boolean(item.Version));
      add('查看链接目标',()=>openDirectoryShortcut(item,false,true),one&&Boolean(item.Version),'info');
    }
    if(item.Dir)add('在新标签页打开',()=>openFileTab({root,path:item.Path}),one);
    else {if(canUseNativePrograms()&&!mediaItem)add('打开方式…',()=>chooseFileApplication(item),one&&!nativeFileOpening&&Boolean(item.Version));add('下载原文件',()=>download(item),one)}
    if(item.Dir&&writable())add('粘贴到此目录',()=>pasteSelectedResources(item.Path),one&&canPasteResources(item.Path));
    if(item.Kind!=='drive'&&writable())add('移动到…',()=>$('move').click(),!$('move').disabled);
    if(menu.childElementCount>2){const separator=document.createElement('div');separator.className='context-divider';separator.setAttribute('role','separator');menu.append(separator)}
    add(local?'复制完整路径':'复制共享内路径',()=>copyResourcePath(item.Path),one);
    add('属性',()=>showResourceProperties(item),one);
  }else{
    if(writable()){add('新建文件',()=>$('newFile').click(),!$('newFile').disabled,'text');add('新建文件夹',()=>$('newFolder').click(),!$('newFolder').disabled);add('上传文件',()=>$('upload').click(),!$('upload').disabled)}
    addExplorerFolderActions(add,path);
    if(writable()&&typeof pasteSelectedResources==='function')add('粘贴',()=>pasteSelectedResources(),canPasteResources());
    add('刷新当前目录',()=>$('refresh').click());add('选择本页项目',selectPage,rows.some(row=>row.Kind!=='drive'));
    if(path&&!isExplorerNetworkServer(path)||!local&&root)add('当前目录属性',()=>showResourceProperties());
  }
  presentContextMenu(event,target);
}
function initializeToolbarMenus(){
  const menus=[$('moreActions'),$('layoutOptions'),$('sortOptions')];
  const close=()=>{for(const details of menus)details.open=false};
  const place=details=>{
    if(!details.open)return;
    const panel=details.querySelector('.toolbar-menu'),anchor=details.querySelector('summary').getBoundingClientRect(),width=panel.getBoundingClientRect().width||Math.min(300,innerWidth-28);
    const maxLeft=innerWidth-width-14;
    const minLeft=details.id==='layoutOptions'?Math.min(maxLeft,details.closest('.toolbar').getBoundingClientRect().left):14;
    const left=Math.max(14,minLeft,Math.min(details.id==='moreActions'?anchor.left:anchor.right-width,maxLeft));
    const below=innerHeight-anchor.bottom-14,above=anchor.top-14,up=below<180&&above>below;
    const height=Math.min(420,Math.max(80,up?above:below));
    panel.style.setProperty('--toolbar-menu-left',left+'px');panel.style.setProperty('--toolbar-menu-top',(up?Math.max(8,anchor.top-Math.min(panel.scrollHeight,height)-6):anchor.bottom+6)+'px');panel.style.setProperty('--toolbar-menu-height',height+'px');
  };
  for(const details of menus){
    details.querySelector('summary').addEventListener('click',()=>{if(!details.open)for(const other of menus)if(other!==details)other.open=false});
    details.addEventListener('toggle',()=>{if(details.open){for(const other of menus)if(other!==details)other.open=false;place(details)}});
    details.addEventListener('keydown',event=>{if(event.key==='Escape'&&details.open){event.preventDefault();event.stopPropagation();details.open=false;details.querySelector('summary').focus()}});
    details.addEventListener('click',event=>{const action=event.target.closest('button');if(action&&!action.disabled&&!action.hasAttribute('data-keep-open')){if(details.contains(document.activeElement))details.querySelector('summary').focus();details.open=false}});
  }
  $('viewOptions').addEventListener('toggle',()=>place($('layoutOptions')));
  document.addEventListener('pointerdown',event=>{for(const details of menus)if(!details.contains(event.target))details.open=false});
  addEventListener('scroll',event=>{if(event.target===document||event.target===window)close()},{passive:true});
  addEventListener('resize',close);
}
function initializeExplorerShell(){
  if(shellInitialized)return;shellInitialized=true;
  initializeExplorerIcons();
  initializeToolbarMenus();
  const navigation=document.querySelector('.sticky-navigation'),heading=$('listHeadingBar');
  const updateStickyOffsets=()=>{
    const main=navigation.closest('main');
    main.style.setProperty('--explorer-top-height',navigation.getBoundingClientRect().height+'px');
    main.style.setProperty('--explorer-heading-height',heading.getBoundingClientRect().height+'px');
  };
  if(window.ResizeObserver){
    const observer=new ResizeObserver(updateStickyOffsets);
    observer.observe(navigation);observer.observe(heading);
  }
  updateStickyOffsets();
  const rows=$('listingScroll'),head=$('listHeadingScroll');
  // Both surfaces can scroll horizontally, including when a column gets keyboard focus.
  rows.addEventListener('scroll',()=>{if(!heading.hidden&&head.scrollLeft!==rows.scrollLeft)head.scrollLeft=rows.scrollLeft},{passive:true});
  head.addEventListener('scroll',()=>{if(!heading.hidden&&rows.scrollLeft!==head.scrollLeft)rows.scrollLeft=head.scrollLeft},{passive:true});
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
  initializeExplorerPlaces();
  if(local){
    const computer=$('computerHome'),toggle=$('rootsToggle');
    $('explorerRoots').classList.add('computer-locations');
    $('rootLabel').hidden=true;computer.hidden=false;
    explorerCopyAttribute(toggle,'aria-label','磁盘列表');explorerCopyAttribute(toggle,'title','展开或折叠磁盘列表');
    computer.prepend(explorerIcon('computer'));explorerCopyAttribute(computer,'title','打开此电脑');
    computer.onclick=()=>navigate('');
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
  $('sortTrigger').prepend(controlIcon('sort'));$('searchIcon').append(controlIcon('search'));$('cancelSearch').append(controlIcon('close'));
  $('searchScopeIcon').append(controlIcon('folderOpen'));
  for(const action of $('sortOptions').querySelectorAll('button'))action.onclick=()=>{ $('sortTrigger').focus();applyExplorerSort(action.dataset.sortValue||sortKey,action.dataset.orderValue||sortOrder) };
  $('propertiesClose').onclick=()=>$('propertiesDialog').close();$('propertiesDialog').addEventListener('close',()=>{propertyRevision++;propertyAbort?.abort();propertyAbort=null;propertySizeAbort?.abort();propertySizeAbort=null});
  const sideButton=event=>{
    if(![3,4].includes(event.button)||$('app').hidden)return;
    event.preventDefault();event.stopPropagation();
    const activate=event.type==='pointerup'||event.type==='mouseup'&&!window.PointerEvent;
    if(activate&&!document.querySelector('dialog[open]')&&!loading&&!mutating)(event.button===3?$('back'):$('forward')).click();
  };
  for(const type of ['pointerdown','pointerup','mousedown','mouseup','auxclick'])document.addEventListener(type,sideButton,{capture:true,passive:false});
  document.addEventListener('keydown',event=>{if(event.key==='ArrowUp'&&document.activeElement.matches('input,textarea,select,[contenteditable]'))return;if(!event.altKey||event.ctrlKey||event.metaKey||!['ArrowLeft','ArrowRight','ArrowUp'].includes(event.key)||$('app').hidden)return;event.preventDefault();event.stopPropagation();if(!document.querySelector('dialog[open]')&&!loading&&!mutating)(event.key==='ArrowLeft'?$('back'):event.key==='ArrowUp'?$('up'):$('forward')).click()},{capture:true});
  $('openWithNative').onclick=()=>requestOpenWith(openWithItem);
  $('openWithCancel').onclick=()=>$('openWithDialog').close();$('openWithSave').onclick=async()=>{const program=$('openWithProgram').value.trim();if(!program){setExplorerCopy($('openWithError'),'请填写本机程序的完整路径');return}if(await requestOpenWith(openWithItem,program))$('openWithDialog').close()};$('openWithProgram').onkeydown=event=>{if(event.key==='Enter'){$('openWithSave').click();event.preventDefault()}};
  $('sidebarToggle').onclick=()=>{
    if(innerWidth<=760){$('toggleNav').click();applySidebar();return}
    sidebarCollapsed=!sidebarCollapsed;applySidebar();cacheExplorerView();savePreferences({sidebarCollapsed});requestAnimationFrame(revealActiveFileTab);
  };
  $('navBackdrop').addEventListener('click',applySidebar);
  $('pageSize').onchange=()=>{const size=Number($('pageSize').value);if(![50,100,200,500,1000].includes(size))return;pageSize=size;cacheExplorerView();savePreferences({pageSize});navigate(path,{remember:false,page:Math.floor(offset/pageSize)*pageSize})};
  for(const b of document.querySelectorAll('[data-sort-key]'))b.onclick=()=>{const key=b.dataset.sortKey;applyExplorerSort(key,sortKey===key?(sortOrder==='asc'?'desc':'asc'):defaultExplorerSortOrder(key))};
  document.addEventListener('pointerdown',event=>{if(!$('viewOptions').contains(event.target))$('viewOptions').open=false});
  $('viewOptions').addEventListener('keydown',event=>{if(event.key==='Escape'){$('viewOptions').open=false;$('viewOptions').querySelector('summary').focus();event.stopPropagation()}});
  $('backTop').onclick=()=>window.scrollTo({top:0,behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  $('entries').addEventListener('contextmenu',event=>{if(!event.target.closest('.entry,.entry-inline'))showContextMenu(event)});
  document.addEventListener('pointerdown',event=>{if(!$('contextMenu').contains(event.target)&&!contextSubmenu?.panel.contains(event.target))closeContextMenu()});
  $('contextMenu').addEventListener('keydown',event=>contextMenuKeydown(event,$('contextMenu')));
  $('contextMenu').addEventListener('pointerover',event=>{if(contextSubmenu&&!contextSubmenu.trigger.contains(event.target)&&event.target.closest('button'))closeContextSubmenu()});
  $('contextMenu').addEventListener('focusin',event=>{if(contextSubmenu&&!contextSubmenu.trigger.contains(event.target))closeContextSubmenu()});
  $('contextMenu').addEventListener('scroll',()=>closeContextSubmenu(),{passive:true});
  addEventListener('scroll',()=>{$('backTop').hidden=window.scrollY<400;closeContextMenu()},{passive:true});
  addEventListener('resize',()=>{closeContextMenu();applySidebar()});
  const tips={back:'返回上一个已浏览目录',forward:'前进到下一个已浏览目录',up:'打开当前目录的上一级',refresh:'重新读取当前目录（F5）',go:'打开地址栏中的目录',favorite:'将当前目录添加到快速访问，重启后仍会保留',newFolder:'在当前目录新建文件夹',upload:'上传文件到当前目录，同名文件不会覆盖',rename:'修改所选文件或文件夹的名称（F2）',move:'把所选项目移动到其他目录；同名时选择处理方式',remove:'删除所选项目，默认移入回收站，操作前需要确认（Delete）',download:'下载所选文件的原文件',openFolderTab:'在工具箱新标签页打开所选目录',selectAll:'选择当前页全部项目',clearSelection:'取消当前所有选择',previous:'显示上一页项目',next:'显示下一页项目',pageSize:'选择每页显示条数；自动记忆，大图标较多时可选较小数量',backToolbox:'返回仓鼠工具箱的批处理工具',openGeneralSettings:'通用设置：播放、界面、任务提醒、共享与远程访问及启动'};
  for(const [id,text]of Object.entries(tips)){const control=$(id);if(control)explorerCopyAttribute(control,'title',text);}
  initializeExplorerLayoutSettings();
  const decorate=node=>{if(node.nodeType!==1)return;for(const b of [node,...node.querySelectorAll('button,[role=button],select')])if(b.matches('button,[role=button],select')&&!b.title)b.title=b.getAttribute('aria-label')||b.textContent.trim()};
  decorate(document.body);new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes)decorate(node)}).observe(document.body,{subtree:true,childList:true});
}
