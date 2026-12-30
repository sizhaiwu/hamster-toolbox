(()=>{
 'use strict';
 // Keep native document scrolling (focus, keyboard, history and virtual rows).
 // Give the draggable scrollbar its own bounds so even its hit area stops at
 // the header. Explorer also uses this in each pane without a desktop bridge.
 window.createWorkspaceScrollTrack=(host,content,id)=>{
  if(!window.ResizeObserver||!window.matchMedia?.('(any-pointer:fine)').matches)return;
  const track=document.createElement('div'),range=document.createElement('div');
  track.id=id;track.tabIndex=-1;track.hidden=true;track.setAttribute('aria-hidden','true');
  track.append(range);host.append(track);
  let mirroredY=0;
  function sync(){
   if(track.hidden)return;
   if(Math.abs(track.scrollTop-window.scrollY)>.5)track.scrollTop=window.scrollY;
   mirroredY=track.scrollTop;
  }
  function update(){
   const doc=document.scrollingElement,extent=doc.scrollHeight-doc.clientHeight;
   track.hidden=extent<=0;
   range.style.height='calc(100% + '+Math.max(0,extent)+'px)';
   sync();
  }
  track.addEventListener('scroll',()=>{
   if(track.hidden||track.scrollTop===mirroredY)return;
   mirroredY=track.scrollTop;
   window.scrollTo({top:mirroredY,behavior:'instant'});
  },{passive:true});
  // A delayed document event must not undo a newer thumb movement.
  window.addEventListener('scroll',()=>{
   if(Math.abs(window.scrollY-mirroredY)>.5)sync();
  },{passive:true});
  // Observing the track itself would feed its own size changes back into layout.
  // F11 can change just the caption padding without resizing the content box.
  new ResizeObserver(update).observe(content,{box:'border-box'});
  window.addEventListener('resize',update);
  return {track,update};
 };
 const bridge=window.hamsterDesktop;if(!bridge)return;
 // Overlay geometry is in viewport CSS pixels. Explorer's own zoom is
 // additional to the desktop zoom, so convert to row units only in CSS.
 const windowControls=window.navigator.windowControlsOverlay;
 const preview=document.getElementById('viewer');
 const previewHeader=preview?.querySelector('.viewer-header');
 let nativeFullscreen=false,captionDark;
 function initWorkspaceScroll(){
  // Explorer has one track per pane. The terminal only scrolls inside its panes.
  if(document.body.matches('.workspace-explorer,.workspace-terminal'))return;
  const header=document.querySelector('body>main>header,body>header');
  if(!header)return;
  const scroll=window.createWorkspaceScrollTrack(document.body,document.body,'workspaceScroll');
  if(!scroll)return;
  document.documentElement.classList.add('workspace-scroll');
  const measure=()=>{
   const sticky=getComputedStyle(header).position==='sticky';
   scroll.track.style.setProperty('--workspace-header',sticky?Math.ceil(header.getBoundingClientRect().height)+'px':'0px');
  };
  new ResizeObserver(measure).observe(header,{box:'border-box'});
 }
 // Switching to a native drag region can itself end DOM hover. Keep the
 // toolbar visible until the mouse actually moves onto other content.
 function releasePreviewHeader(){
  previewHeader?.classList.remove('desktop-pointer-inside');
  document.removeEventListener('pointermove',trackPreviewPointer,true);
 }
 function trackPreviewPointer(event){
  if(event.pointerType==='mouse'&&!previewHeader.contains(event.target))releasePreviewHeader();
 }
 function enterPreviewHeader(event){
  if(event.pointerType!=='mouse'||event.buttons||!preview.open||!document.documentElement.dataset.desktopCaption)return;
  if(!preview.matches('[data-kind=image],[data-kind=video]')||!window.matchMedia('(hover:hover) and (pointer:fine)').matches)return;
  previewHeader.classList.add('desktop-pointer-inside');
  document.addEventListener('pointermove',trackPreviewPointer,true);
 }
 function syncTheme(){
  if(!windowControls?.visible||nativeFullscreen||document.fullscreenElement){
   captionDark=undefined;
   return;
  }
  const dark=document.body.classList.contains('terminal-view-open')||
    Boolean(preview?.open&&!preview.classList.contains('pane-preview'))||document.documentElement.dataset.uiTheme==='dark';
  if(captionDark===dark)return;
  captionDark=dark;
  bridge.captionTheme?.(dark).catch(()=>{captionDark=undefined});
 }
 function layoutCaption(){
  const root=document.documentElement;
  syncTheme();
  if(!windowControls?.visible||nativeFullscreen||document.fullscreenElement){
   releasePreviewHeader();
   delete root.dataset.desktopCaption;
   return;
  }
  const rect=windowControls.getTitlebarAreaRect();
  const reserved=Math.max(0,Math.ceil(innerWidth-rect.right));
  const navigation=document.querySelector('#app .sticky-navigation');
  const tabs=navigation?.querySelector('.tabs-row:not([hidden])');
  let layout='bar';
  if(tabs&&getComputedStyle(navigation).position==='sticky'){
   const zoom=Number(getComputedStyle(navigation.closest('main')).zoom)||1;
   const strip=document.body.classList.contains('explorer-split')?tabs:navigation;
   // The explorer's page gutter and vertical scrollbar already keep part
   // of the strip clear of the Windows caption buttons.
   const box=strip.getBoundingClientRect();
   const inset=Math.max(0,Math.ceil((box.right??innerWidth)-rect.right+8));
   root.style.setProperty('--caption-tab-inset',inset+'px');
   if(box.width-reserved>=320*zoom)layout='tabs';
  }else if(document.querySelector('#toolboxSidebar')&&innerWidth-reserved>=940){
   layout='header';
  }
  root.style.setProperty('--caption-height',Math.ceil(rect.height)+'px');
  root.style.setProperty('--caption-buttons',reserved+'px');
  if(root.dataset.desktopCaption!==layout){
   root.dataset.desktopCaption=layout;
   if(!root.classList.contains('workspace-scroll'))initWorkspaceScroll();
  }
 }
 if(windowControls){
  const caption=document.createElement('div');
  caption.className='desktop-caption';caption.setAttribute('aria-hidden','true');
  document.body.append(caption);
  const syncTitle=()=>{caption.textContent=document.title};
  const title=document.querySelector('title'),tabs=document.querySelector('#app .tabs-row');
  if(title)new MutationObserver(syncTitle).observe(title,{childList:true,characterData:true,subtree:true});
  new MutationObserver(syncTheme).observe(document.documentElement,{attributes:true,attributeFilter:['data-ui-theme']});
  if(document.getElementById('toolboxSidebar'))new MutationObserver(syncTheme).observe(document.body,{attributes:true,attributeFilter:['class']});
  if(preview)new MutationObserver(syncTheme).observe(preview,{attributes:true,attributeFilter:['open']});
  if(previewHeader){
   previewHeader.addEventListener('pointerenter',enterPreviewHeader);
   preview.addEventListener('close',releasePreviewHeader);
   window.addEventListener('blur',releasePreviewHeader);
  }
  if(tabs){
   new ResizeObserver(layoutCaption).observe(tabs.parentElement);
   new MutationObserver(layoutCaption).observe(tabs,{attributes:true,attributeFilter:['hidden']});
  }
  windowControls.addEventListener('geometrychange',layoutCaption);
  window.addEventListener('resize',layoutCaption);
  document.addEventListener('fullscreenchange',layoutCaption);
  syncTitle();layoutCaption();
 }
 bridge.terminalFocus?.(false).catch(()=>{});
 let settings={},saving=false,lastWorkspace='',workspaceTimer,findOpen=false,foreground=true;
 function copy(node,source,values={}){
  if(window.hamsterPresentation)window.hamsterPresentation.setText(node,source,values);
  else node.textContent=source.replace(/\{([a-z]+)\}/g,(token,key)=>values[key]??token);
 }
 function copyAttribute(node,name,source){
  if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(node,name,source);
  else node.setAttribute(name,source);
 }
 const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text)copy(n,text);if(cls)n.className=cls;return n};
 const button=(text,action)=>{const b=node('button',text);b.type='button';b.onclick=action;return b};

 const panel=node('section',undefined,'desktop-options');panel.id='desktopExperienceSettings';panel.append(node('strong','桌面窗口'));
 const controls={};
 function select(key,label,options){const row=node('label',label),input=node('select');input.id='desktop-'+key;for(const [v,t]of options){const option=node('option',t);option.value=v;input.append(option)}row.append(input);panel.append(row);controls[key]=input;input.onchange=()=>save({[key]:key==='zoom'?Number(input.value):input.value})}
 function toggle(key,label){const row=node('label',label),input=node('input');input.id='desktop-'+key;input.type='checkbox';row.append(input);panel.append(row);controls[key]=input;input.onchange=()=>save({[key]:input.checked})}
 select('closeAction','点击窗口关闭按钮',[['ask','每次询问'],['tray','退出到系统托盘'],['exit','退出工具箱']]);
 select('zoom','桌面界面缩放',[75,80,90,100,110,125,150,175,200].map(n=>[String(n),n+'%']));
 toggle('restoreWorkspace','启动时恢复上次工作区');toggle('restoreWindows','恢复多个窗口（默认只恢复一个）');toggle('notifications','后台任务系统通知');toggle('backgroundSaving','窗口隐藏后减少刷新与预加载');
 panel.append(node('small','工作区只记住页面、目录和编辑文件位置。笔记仍需解锁；未保存内容请先保存。'));
 const settingsMessage=node('small');settingsMessage.setAttribute('role','status');panel.append(settingsMessage,button('桌面快捷键',showHelp));
 function sync(value){settings=value;for(const [key,input]of Object.entries(controls)){if(input.type==='checkbox')input.checked=Boolean(value[key]);else input.value=String(value[key]);input.disabled=saving}window.toolboxDesktopBackgroundSaving=settings.backgroundSaving&&(!foreground||document.hidden)}
 async function save(change){if(saving)return;const before=settings;saving=true;sync(before);copy(settingsMessage,'正在保存…');try{sync(await bridge.saveSettings(change));copy(settingsMessage,'已自动保存')}catch(error){sync(before);copy(settingsMessage,'保存失败：{error}',{error:error.message})}finally{saving=false;sync(settings)}}
 let helper;
 const explorer=!!document.getElementById('fileTabs')&&!window.toolboxDesktopMedia?.standalone;
 const defaultExplorerKeys=[
   ['搜索当前目录','Ctrl + F'],['刷新标签页','F5 / Ctrl + R'],
   ['新建标签页','Ctrl + T'],['关闭标签页','Ctrl + W / Ctrl + F4'],['重新打开关闭的标签页','Ctrl + Shift + T'],
   ['按顺序切换标签页','Ctrl + Tab / Ctrl + Shift + Tab'],['按位置切换标签页','Ctrl + 1–8'],['最后一个标签页','Ctrl + 9'],
   ['新建文件夹','Ctrl + Shift + N'],['重命名','F2'],['切换标签页分栏','Ctrl + Shift + S']
 ];
 const shortcuts=()=>[
  ['放大界面','Ctrl + +'],['缩小界面','Ctrl + -'],['恢复默认缩放','Ctrl + 0'],
  ...(explorer?window.explorerShortcuts?.help?.()||defaultExplorerKeys:[['查找当前页面','Ctrl + F'],['刷新页面','F5 / Ctrl + R']]),
  ['全屏 / 退出全屏','F11'],['快捷键说明','F1'],
  ['图片和视频：上一项 / 下一项','← ↑ / → ↓'],
  ['视频：暂停 / 快进退','空格 / J L'],['视频：前后跳转 1 秒','Shift + ← →'],
  ['视频：音量 / 静音 / 全屏','Shift + ↑ ↓ / M / F'],
  ['图片：旋转 / 适应窗口','R / Shift+R / 0'],['关闭查找栏 / 弹窗','Esc']
 ];
 function showHelp(){
  if(!helper){
   helper=node('dialog',undefined,'desktop-help');helper.append(node('h2','桌面快捷键'));
   const table=node('table');
   for(const [label,key]of shortcuts()){
    const row=node('tr');row.append(node('td',label),node('td',key));table.append(row);
   }
   helper.append(table,button('关闭',()=>helper.close()));document.body.append(helper);
  }
  if(!helper.open)helper.showModal();
 }
 window.addEventListener('hamster-explorer-shortcuts',()=>{if(helper&&!helper.open){helper.remove();helper=null}});
 const find=node('div',undefined,'desktop-find');find.hidden=true;find.setAttribute('role','search');const term=node('input');term.type='text';term.autocomplete='off';term.spellcheck=false;
 copyAttribute(term,'placeholder','查找当前页面，Enter 查找');copyAttribute(term,'aria-label','查找当前页面');
 const count=node('small','Enter 查找');
 let findRevision=0,findComposing=false,findWantedFocus=false;
 const cancelSearch=()=>{findRevision++};
 const retainFindFocus=()=>{if(findOpen&&findWantedFocus&&!findComposing&&document.activeElement!==term){const start=term.selectionStart,end=term.selectionEnd;term.focus({preventScroll:true});if(start!==null&&end!==null)term.setSelectionRange(start,end)}};
 const search=async forward=>{
  if(!findOpen||findComposing)return;const revision=++findRevision,text=term.value;
  try{if(text.trim()){await bridge.find(text,forward,revision)}else{await bridge.stopFind();if(revision===findRevision)copy(count,'0 / 0')}}
  catch(error){if(findOpen&&revision===findRevision)copy(count,error.message)}
  if(revision===findRevision)retainFindFocus();
 };
 // Native find moves Chromium's selection/focus. Never call it (including
 // stopFindInPage) while the user is typing or selecting an IME candidate.
 // Enter/buttons explicitly submit the completed query instead.
 const queryChanged=()=>{cancelSearch();copy(count,'Enter 查找')};
 const closeFind=()=>{cancelSearch();find.hidden=true;findOpen=false;findComposing=false;findWantedFocus=false;bridge.stopFind().catch(()=>{})};
 find.append(term,count,button('查找',()=>search(true)),button('上一处',()=>search(false)),button('下一处',()=>search(true)),button('关闭',closeFind));document.body.append(find);
 term.onfocus=()=>{findWantedFocus=true};
 term.oninput=queryChanged;
 term.addEventListener('compositionstart',()=>{findComposing=true;queryChanged()});
 term.addEventListener('compositionend',()=>{findComposing=false;queryChanged()});
 term.onkeydown=event=>{event.stopPropagation();if(event.isComposing||findComposing||event.keyCode===229)return;if(event.key==='Tab')findWantedFocus=false;if(event.key==='Enter'){event.preventDefault();search(!event.shiftKey)}if(event.key==='Escape'){event.preventDefault();closeFind()}};
 document.addEventListener('pointerdown',event=>{if(!find.contains(event.target))findWantedFocus=false},true);
 window.addEventListener('blur',()=>{findWantedFocus=false});
 function showFind(){const editor=document.getElementById('fileEditor');if(editor?.open&&(editor.classList.contains("editor-expanded")||editor.contains(document.activeElement))){if(document.getElementById('fileEditorSearchPanel')?.hidden)document.getElementById('fileEditorSearchToggle')?.click();document.getElementById('fileEditorFind')?.focus();return}const modal=[...document.querySelectorAll('dialog[open]:not(#propertiesDialog):not(#fileEditor:not(.editor-expanded))')].at(-1);if(!modal&&!window.dispatchEvent(new Event('hamster-explorer-find',{cancelable:true}))){if(findOpen)closeFind();return}(modal||document.body).append(find);const selectText=!findOpen||document.activeElement!==term;find.hidden=false;findOpen=true;findWantedFocus=true;term.focus();if(selectText)term.select()}
 bridge.onChange(sync);bridge.onCommand(command=>{
  if(command.action==='window-fullscreen'){nativeFullscreen=command.full;layoutCaption()}
 if(command.action==='settings')document.getElementById('openGeneralSettings')?.click();
  if(command.action==='find'&&!window.explorerShortcuts?.desktopFind?.())showFind();if(command.action==='shortcuts')showHelp();
  if(command.action==='find-result'&&findOpen&&!findComposing&&(command.revision===undefined||command.revision===findRevision)){copy(count,'{match} / {total}',{match:command.activeMatchOrdinal,total:command.matches});retainFindFocus()}
  if(command.action==='background'){foreground=false;window.toolboxDesktopBackgroundSaving=Boolean(command.saving);window.dispatchEvent(new Event('hamster-desktop-background'));captureWorkspace()}
  if(command.action==='foreground'){foreground=true;window.toolboxDesktopBackgroundSaving=false;window.dispatchEvent(new Event('hamster-desktop-foreground'))}
 });
 document.addEventListener('keydown',event=>{if(event.key==='Escape'&&findOpen&&!findComposing&&!event.isComposing&&event.keyCode!==229){event.preventDefault();closeFind()}},true);
 function captureWorkspace(){if(!settings.restoreWorkspace||!window.toolboxDesktopWorkspace)return;try{const value=window.toolboxDesktopWorkspace.capture();if(!value)return;const text=JSON.stringify(value);if(text!==lastWorkspace){lastWorkspace=text;bridge.workspace(value).catch(()=>{lastWorkspace=''})}}catch{}}
 function queueWorkspace(){clearTimeout(workspaceTimer);workspaceTimer=setTimeout(captureWorkspace,350)}
 window.addEventListener('hamster-desktop-workspace',queueWorkspace);window.addEventListener('blur',captureWorkspace);window.addEventListener('pagehide',captureWorkspace);
 document.addEventListener('visibilitychange',()=>{window.toolboxDesktopBackgroundSaving=settings.backgroundSaving&&document.hidden;if(!document.hidden)window.dispatchEvent(new Event('hamster-desktop-foreground'))});
 window.addEventListener('hamster-explorer-ready',()=>{window.toolboxDesktopWorkspace?.restore(bridge.initialWorkspace).catch(()=>{});queueWorkspace()},{once:true});
 // Capture is based on navigation/editor events, never on the note body.
 let dragTarget;
 const targetFor=event=>event.target.closest?.('#entries,#Root,#ArchiveExtras,#form');
 document.addEventListener('dragover',event=>{if(!event.dataTransfer?.types?.includes('Files'))return;const target=targetFor(event);if(!target)return;if(target.closest('#entries')&&!window.toolboxDesktopWorkspace)return;event.preventDefault();event.dataTransfer.dropEffect=event.shiftKey?'move':'copy';dragTarget?.classList.remove('desktop-drop-target');dragTarget=target;target.classList.add('desktop-drop-target')},true);
 document.addEventListener('dragleave',event=>{if(!event.relatedTarget){dragTarget?.classList.remove('desktop-drop-target');dragTarget=null}},true);
 document.addEventListener('drop',async event=>{dragTarget?.classList.remove('desktop-drop-target');dragTarget=null;if(!event.dataTransfer?.files?.length)return;const target=targetFor(event);if(!target)return;event.preventDefault();event.stopImmediatePropagation();const files=Array.from(event.dataTransfer.files),shiftKey=event.shiftKey;try{const items=await bridge.droppedPaths(files);if(target.closest('#entries'))window.dispatchEvent(new CustomEvent('hamster-desktop-drop',{detail:{items,shiftKey}}));else{const input=target.closest('#ArchiveExtras')||document.getElementById('Root');if(!input||input.disabled)throw Error('当前工具暂不能修改路径');if(input.id==='ArchiveExtras')input.value=[input.value,...items.filter(i=>!i.Dir).map(i=>i.Path)].filter(Boolean).join('\n');else{if(items.length!==1)throw Error('输入目录一次只接收一个文件夹或文件');const item=items[0];input.value=item.Dir?item.Path:item.Path.slice(0,Math.max(item.Path.lastIndexOf('\\'),item.Path.lastIndexOf('/'))+1)}input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();copy(settingsMessage,'已填写拖入路径，请扫描预览后执行。');window.dispatchEvent(new CustomEvent('hamster-desktop-path',{detail:input.id==='ArchiveExtras'?'已加入附加文件。':'已填写输入目录；拖入文件时使用其所在目录，请扫描预览核对范围。'}))}}catch(error){showError(error.message)}},true);
 function showError(message){const d=node('dialog',undefined,'desktop-help'),detail=node('p');copy(detail,message);d.append(node('h3','拖入文件'),detail,button('关闭',()=>d.close()));d.addEventListener('close',()=>d.remove(),{once:true});document.body.append(d);d.showModal()}
 bridge.settings().then(value=>{sync(value);const host=document.getElementById('generalWindow');if(host)host.append(panel);queueWorkspace()}).catch(()=>{});
})();
