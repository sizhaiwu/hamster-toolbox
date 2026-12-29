'use strict';

const editorUI=id=>document.getElementById(id);
let editorMinimized=false,editorSuspendedCloses=0,editorWindowRect=null,editorWindowGesture=null;

// Keep the original text and translated tooltips when the toolbar collapses to icons.
for(const [id,icon] of Object.entries({
 TreeToggle:'sidebar',Save:'save',SaveAll:'saveAll',Reload:'refresh',SearchToggle:'search',
 Complete:'completion',Minimize:'minimize',Close:'close'
}))editorUI('fileEditor'+id).prepend(controlIcon(icon));
editorUI('fileEditorSettings').querySelector('summary').prepend(controlIcon('adjust'));
editorUI('fileEditorTitlebar').prepend(controlIcon('text'));
editorUI('fileEditorTreeUp').replaceChildren(controlIcon('up'));
editorUI('fileEditorTreeRefresh').replaceChildren(controlIcon('refresh'));

function editorTreeOverlays(){
 return (editorUI('fileEditor').clientWidth||innerWidth)<=700;
}
function setEditorTreeVisible(visible){
 editorUI('fileEditor').classList.toggle('tree-visible',visible);
 editorUI('fileEditorTreeToggle').setAttribute('aria-expanded',String(visible));
 fileCode?.resize();
}
function revealEditorTab(){
 editorUI('fileEditorTabs').querySelector('.active')?.scrollIntoView?.({block:'nearest',inline:'nearest'});
}
// A restored window can be much narrower than its host pane.
if(typeof ResizeObserver==='function'){
 let overlay=false;
 new ResizeObserver(revealEditorTab).observe(editorUI('fileEditorTabs'));
 new ResizeObserver(([entry])=>{
  if(!entry.contentRect.width)return;
  const narrow=editorTreeOverlays();
  if(narrow&&!overlay)setEditorTreeVisible(false);
  overlay=narrow;
 }).observe(editorUI('fileEditor'));
}
editorUI('fileEditor').addEventListener('pointerdown',event=>{
 if(!event.target.closest('#fileEditorSettings'))editorUI('fileEditorSettings').open=false;
 if(event.target.closest('.file-editor-main')&&editorTreeOverlays()&&editorUI('fileEditor').classList.contains('tree-visible'))setEditorTreeVisible(false);
});
editorUI('fileEditor').addEventListener('keydown',event=>{
 // A key in the editor must never operate on the directory selection behind it.
 event.stopPropagation();
 if(event.key!=='Escape'||event.defaultPrevented||event.isComposing)return;
 if(editorUI('fileEditorSettings').open){
  editorUI('fileEditorSettings').open=false;
  editorUI('fileEditorSettings').querySelector('summary').focus();
 }else if(editorTreeOverlays()&&editorUI('fileEditor').classList.contains('tree-visible')){
  setEditorTreeVisible(false);editorUI('fileEditorTreeToggle').focus();
 }else if(!editorUI('fileEditorSearchPanel').hidden){
  closeEditorSearch();editorUI('fileEditorSearchToggle').focus();
 }else if(!editorUI('fileEditor').classList.contains('editor-expanded'))closeFileEditor();
 else return;
 event.preventDefault();event.stopPropagation();
});
editorUI('fileEditorTabs').addEventListener('wheel',event=>{
 const tabs=event.currentTarget;
 if(event.ctrlKey||event.metaKey||event.deltaX||!event.deltaY||tabs.scrollWidth<=tabs.clientWidth)return;
 event.preventDefault();
 tabs.scrollLeft+=event.deltaY*(event.deltaMode===1?16:1);
},{passive:false});

function editorWindowViewport(){
 const viewport=window.visualViewport;
 const caption=parseFloat(document.documentElement.style.getPropertyValue('--caption-height'))||0;
 return {x:viewport?.offsetLeft||0,y:(viewport?.offsetTop||0)+caption,w:viewport?.width||innerWidth,h:(viewport?.height||innerHeight)-caption};
}
function clampEditorWindow(rect){
 const v=editorWindowViewport(),maxW=Math.max(1,v.w-12),maxH=Math.max(1,v.h-12);
 const w=Math.min(maxW,Math.max(Math.min(520,maxW),rect.w)),h=Math.min(maxH,Math.max(Math.min(260,maxH),rect.h));
 // Leave enough of the caption to retrieve the window. Keep compact touch layouts fully on screen.
 const visibleW=v.w<=700?w:Math.min(w,240),visibleH=v.w<=700?h:Math.min(h,96);
 return {w,h,x:Math.max(v.x+6+visibleW-w,Math.min(rect.x,v.x+v.w-visibleW-6)),y:Math.max(v.y+6,Math.min(rect.y,v.y+v.h-visibleH-6))};
}
function resizeEditorEdges(rect,edge,dx,dy){
 const v=editorWindowViewport(),next={...rect};
 // Resize around the opposite edge instead of moving the whole window at a limit.
 function length(size,delta,min,max){
  return Math.max(Math.min(size,min),Math.min(size+delta,Math.max(size,max)));
 }
 if(edge.includes('w')){
  next.w=length(rect.w,-dx,520,rect.x+rect.w-v.x-6);next.x+=rect.w-next.w;
 }else if(edge.includes('e'))next.w=length(rect.w,dx,520,v.x+v.w-rect.x-6);
 if(edge.includes('n')){
  next.h=length(rect.h,-dy,260,rect.y+rect.h-v.y-6);next.y+=rect.h-next.h;
 }else if(edge.includes('s'))next.h=length(rect.h,dy,260,v.y+v.h-rect.y-6);
 return next;
}
function defaultEditorWindowRect(){
 const v=editorWindowViewport(),w=Math.min(1040,v.w-32),h=Math.min(720,v.h-48);
 return clampEditorWindow({w,h,x:v.x+(v.w-w)/2,y:v.y+(v.h-h)/2});
}
function applyEditorWindowRect(rect,remember=true){
 const dialog=editorUI('fileEditor'),value=clampEditorWindow(rect);
 if(remember)editorWindowRect={...value};
 dialog.classList.add('editor-positioned');
 for(const [name,amount]of Object.entries({left:value.x,top:value.y,width:value.w,height:value.h}))dialog.style.setProperty('--editor-'+name,amount+'px');
 if(editorWindowGesture?.resize)fileCode?.resize();
 return value;
}
function updateEditorDock(){
 const dock=editorUI('fileEditorDock');dock.hidden=!editorMinimized||!editorTabs.length;
 const dirty=editorTabs.filter(tabDirty).length;

 const source=dirty?(savingEditor()?'编辑器 · {count} 个文件 · {dirty} 未保存 · 正在保存':'编辑器 · {count} 个文件 · {dirty} 未保存'):(savingEditor()?'编辑器 · {count} 个文件 · 正在保存':'编辑器 · {count} 个文件');
 setExplorerCopy(editorUI('fileEditorDockLabel'),source,{count:editorTabs.length,dirty});
 const name=fileEdit?.item.Name;
 explorerCopyAttribute(dock,'title',name?'恢复文件编辑器：{name}':'恢复文件编辑器',{name});
 setExplorerCopy(editorUI('fileEditorWindowTitle'),name?'{name}':'文件编辑器',{name});

}
function minimizeEditorWindow(){
 const dialog=editorUI('fileEditor');if(!dialog.open||editorUI('fileEditorDiscard').open)return;
 finishEditorWindowGesture();captureEditorTab();editorUI('fileEditorSettings').open=false;
 editorMinimized=true;editorSuspendedCloses++;dialog.close();updateEditorDock();editorUI('fileEditorDock').focus({preventScroll:true});
}
function restoreEditorWindow(){
 if(!editorMinimized||!editorTabs.length)return;
 editorMinimized=false;showEditorWindow();updateEditorDock();resizeEditorWindow();
 if(fileEdit?.session&&fileCode)fileCode.restore(fileEdit.session);
 fileCode?.view.focus();if(!fileCode)editorUI('fileEditorContent').focus({preventScroll:true});
}
function showEditorWindow(){
 const dialog=editorUI('fileEditor'),expanded=dialog.classList.contains('editor-expanded');
 // Switching dialog modes requires a close. Consume that close just like minimization,
 // retaining the same editor instance, undo history and unsaved tabs.
 const focus=dialog.contains(document.activeElement)?document.activeElement:null;
 if(dialog.open){editorSuspendedCloses++;dialog.close()}
 if(expanded)dialog.showModal();else dialog.show();
 focus?.focus({preventScroll:true});
}
function toggleEditorMaximize(){
 finishEditorWindowGesture();const dialog=editorUI('fileEditor');
 dialog.classList.toggle('editor-expanded');setExplorerCopy(editorUI('fileEditorFullscreen'),dialog.classList.contains('editor-expanded')?'还原':'最大化');
 showEditorWindow();
 resizeEditorWindow();
}
function resizeEditorWindow(){
 const dialog=editorUI('fileEditor');if(!dialog.open)return;
 const v=editorWindowViewport();dialog.classList.toggle('editor-short',v.h<600);dialog.style.setProperty('--editor-vh',v.h+'px');dialog.style.setProperty('--editor-vw',v.w+'px');dialog.style.setProperty('--editor-expanded-left',(v.x+6)+'px');
 if(dialog.classList.contains('editor-expanded'))dialog.style.setProperty('--editor-top',(v.y+6)+'px');
 else applyEditorWindowRect(editorWindowRect||defaultEditorWindowRect(),false);
 fileCode?.resize();
}
function disposeEditorWindow(){
 finishEditorWindowGesture();editorMinimized=false;editorWindowRect=null;editorUI('fileEditorDock').hidden=true;
 editorUI('fileEditorSettings').open=false;editorUI('fileEditor').classList.remove('editor-positioned');
}
function startEditorWindowGesture(event,resize=''){
 const dialog=editorUI('fileEditor');if(event.button!==0||!dialog.open||editorWindowGesture)return;
 if(!resize&&event.target.closest('button,a,input,select,textarea,details,label'))return;
 if(resize&&resize!=='tree'&&dialog.classList.contains('editor-expanded'))return;
 if(!dialog.contains(document.activeElement))editorTitlebar.focus({preventScroll:true});
 const expanded=dialog.classList.contains('editor-expanded'),box=dialog.getBoundingClientRect(),v=editorWindowViewport();
 const rect=expanded?{x:v.x+6,y:v.y+6,w:v.w-12,h:v.h-12}:clampEditorWindow(editorWindowRect||defaultEditorWindowRect());
 editorWindowGesture={pointer:event.pointerId,target:event.currentTarget,startX:event.clientX,startY:event.clientY,rect,expanded,resize,started:false,previous:editorWindowRect?{...editorWindowRect}:null,ratio:Math.max(0,Math.min(1,(event.clientX-box.left)/(box.width||rect.w)))};
 if(resize==='tree'){
  editorWindowGesture.treeWidth=editorUI('fileEditorSidebar').offsetWidth;
  editorWindowGesture.previousTree=dialog.style.getPropertyValue('--tree-width');
 }
 event.preventDefault();try{event.currentTarget.setPointerCapture?.(event.pointerId)}catch{}
}
function moveEditorWindowGesture(event){
 const gesture=editorWindowGesture;if(!gesture||event.pointerId!==gesture.pointer)return;
 const dx=event.clientX-gesture.startX,dy=event.clientY-gesture.startY;if(!gesture.started&&Math.hypot(dx,dy)<4)return;
 event.preventDefault();const dialog=editorUI('fileEditor');
 if(!gesture.started){
  gesture.started=true;document.body.classList.add('editor-window-dragging');
  document.body.style.setProperty('--editor-gesture-cursor',gesture.resize==='tree'?'col-resize':gesture.resize?gesture.resize+'-resize':'default');
  if(gesture.expanded&&!gesture.resize){
   dialog.classList.remove('editor-expanded');setExplorerCopy(editorUI('fileEditorFullscreen'),'最大化');
   const restored=clampEditorWindow(editorWindowRect||defaultEditorWindowRect());
   gesture.rect={...restored,x:gesture.startX-restored.w*gesture.ratio,y:gesture.rect.y};
  }
 }
 if(gesture.resize==='tree'){setEditorTreeWidth(gesture.treeWidth+dx);return}
 const value=gesture.resize?resizeEditorEdges(gesture.rect,gesture.resize,dx,dy):{...gesture.rect,x:gesture.rect.x+dx,y:gesture.rect.y+dy};
 applyEditorWindowRect(value);
}
function finishEditorWindowGesture(cancel=false){
 const gesture=editorWindowGesture;if(!gesture)return;editorWindowGesture=null;document.body.classList.remove('editor-window-dragging');
 document.body.style.removeProperty('--editor-gesture-cursor');
 try{gesture.target.releasePointerCapture?.(gesture.pointer)}catch{}
 if(cancel&&gesture.started){
  if(gesture.resize==='tree'){editorUI('fileEditor').style.setProperty('--tree-width',gesture.previousTree);fileCode?.resize();return}
  editorWindowRect=gesture.previous;editorUI('fileEditor').classList.toggle('editor-expanded',gesture.expanded);
  setExplorerCopy(editorUI('fileEditorFullscreen'),gesture.expanded?'还原':'最大化');resizeEditorWindow();
 }else if(gesture.expanded&&gesture.started&&!gesture.resize&&editorUI('fileEditor').open){
  showEditorWindow();resizeEditorWindow();
 }
}
const editorTitlebar=editorUI('fileEditorTitlebar'),editorResizeHandle=editorUI('fileEditorResize');
const editorChrome=editorTitlebar.closest('.file-editor-chrome'),treeDivider=editorUI('fileTreeDivider');
if(typeof ResizeObserver==='function'){
 new ResizeObserver(()=>{
  const sidebar=editorUI('fileEditorSidebar'),dialog=editorUI('fileEditor');
  if(!sidebar.offsetWidth||editorTreeOverlays())return;
  treeDivider.setAttribute('aria-valuemin','160');
  treeDivider.setAttribute('aria-valuemax',String(Math.round(dialog.clientWidth*.42)));
  treeDivider.setAttribute('aria-valuenow',String(sidebar.offsetWidth));
 }).observe(editorUI('fileEditorSidebar'));
}
function setEditorTreeWidth(width){
 const dialog=editorUI('fileEditor');
 dialog.style.setProperty('--tree-width',Math.max(160,Math.min(width,Math.floor(dialog.clientWidth*.42)))+'px');
 fileCode?.resize();
}
treeDivider.addEventListener('keydown',event=>{
 if(!['ArrowLeft','ArrowRight'].includes(event.key))return;
 event.preventDefault();event.stopPropagation();
 setEditorTreeWidth(editorUI('fileEditorSidebar').offsetWidth+(event.key==='ArrowRight'?16:-16));
});
treeDivider.addEventListener('dblclick',()=>setEditorTreeWidth(230));
editorChrome.addEventListener('pointerdown',event=>startEditorWindowGesture(event));
treeDivider.addEventListener('pointerdown',event=>startEditorWindowGesture(event,'tree'));
editorResizeHandle.addEventListener('pointerdown',event=>startEditorWindowGesture(event,'se'));
for(const edge of ['n','e','s','w','ne','nw','sw']){
 const handle=document.createElement('div');
 handle.className='editor-edge';handle.dataset.edge=edge;handle.style.cursor=edge+'-resize';
 handle.setAttribute('aria-hidden','true');
 handle.addEventListener('pointerdown',event=>startEditorWindowGesture(event,edge));
 editorUI('fileEditor').append(handle);
}
document.addEventListener('pointermove',moveEditorWindowGesture,{passive:false});
document.addEventListener('pointerup',event=>{if(event.pointerId===editorWindowGesture?.pointer)finishEditorWindowGesture()});
document.addEventListener('pointercancel',event=>{if(event.pointerId===editorWindowGesture?.pointer)finishEditorWindowGesture(true)});
window.addEventListener('blur',()=>finishEditorWindowGesture(true));
document.addEventListener('keydown',event=>{if(editorWindowGesture&&event.key==='Escape'){event.preventDefault();event.stopPropagation();finishEditorWindowGesture(true)}},true);
editorUI('fileEditor').addEventListener('lostpointercapture',event=>{if(event.pointerId===editorWindowGesture?.pointer)finishEditorWindowGesture(true)});
editorChrome.addEventListener('dblclick',event=>{if(!event.target.closest('button,a,input,select,textarea,details,label'))toggleEditorMaximize()});
for(const handle of [editorTitlebar,editorResizeHandle])handle.addEventListener('keydown',event=>{
 if(event.target!==handle||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
 event.preventDefault();event.stopPropagation();const dialog=editorUI('fileEditor');
 if(dialog.classList.contains('editor-expanded')){if(handle===editorResizeHandle)return;toggleEditorMaximize()}
 const rect=clampEditorWindow(editorWindowRect||defaultEditorWindowRect()),amount=event.shiftKey?64:16;
 if(handle===editorResizeHandle){
  applyEditorWindowRect(resizeEditorEdges(rect,'se',event.key==='ArrowLeft'?-amount:event.key==='ArrowRight'?amount:0,event.key==='ArrowUp'?-amount:event.key==='ArrowDown'?amount:0));
  fileCode?.resize();return;
 }
 else{if(event.key==='ArrowLeft')rect.x-=amount;if(event.key==='ArrowRight')rect.x+=amount;if(event.key==='ArrowUp')rect.y-=amount;if(event.key==='ArrowDown')rect.y+=amount}
 applyEditorWindowRect(rect);
});
editorUI('fileEditorMinimize').onclick=minimizeEditorWindow;editorUI('fileEditorDock').onclick=restoreEditorWindow;
