// Offline action icons shared by workspaces and general settings.
(()=>{
 'use strict';
 const paths={
  help:'M9 8a3 3 0 0 1 6 0c0 2-3 2-3 5m0 3v1M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20',
  cube:'m12 3 9 5v8l-9 5-9-5V8Zm-9 5 9 5 9-5m-9 5v8',image:'M3 3h18v18H3Zm0 13 6-6 5 5 3-3 4 4M16 7h.01',disk:'M5 4h14l3 11v5H2v-5Zm-3 11h20M16 18h.01M19 18h.01',
  menu:'M4 6h16M4 12h16M4 18h16',connect:'m9 4 11 8-11 8Z',terminal:'m4 6 6 6-6 6m9 0h7',layers:'m12 3 10 5-10 5L2 8Zm-9 10 9 5 9-5M3 18l9 4 9-4',link:'M9 8h-2a4 4 0 0 0 0 8h2m6-8h2a4 4 0 0 1 0 8h-2M8 12h8',
  settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1Z',
  add:'M12 5v14M5 12h14',edit:'m15 4 5 5M4 20l4-1L20 7l-3-3L5 16Z',trash:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7',
  save:'M5 3h12l4 4v14H3V3Zm2 0v6h10V3M7 21v-8h10v8',close:'m6 6 12 12M6 18 18 6',check:'m5 12 4 4L19 6',unlock:'M6 10h12v11H6Zm2 0V6a4 4 0 0 1 8 0m-4 9v2',
  shield:'m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6Zm-4 9 3 3 5-6',lock:'M6 10h12v11H6Zm2 0V6a4 4 0 0 1 8 0v4m-4 5v2',
  key:'M14 10a5 5 0 1 0-3 4L5 20H2v-3l7-7m8-5h.01',eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  history:'M3 10V4m0 6h6M3 10a9 9 0 1 1 1 8m8-13v7l4 2',file:'M14 3H5v18h14V8Zm0 0v5h5M8 12h8M8 16h8',
  upload:'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5',download:'M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5',
  folder:'M3 6h7l2 3h9v11H3Z',search:'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14m5 12 6 6',refresh:'M20 7V3l-4 4a8 8 0 1 0 3 10M20 3h-5',
  play:'m8 4 12 8-12 8Z',stop:'M5 5h14v14H5Z',pause:'M7 4v16M17 4v16',copy:'M8 8h13v13H8ZM16 8V3H3v13h5',
  expand:'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',collapse:'M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5',split:'M3 4h18v16H3Zm9 0v16',book:'M12 5v16M12 5C8 2 3 3 3 3v16s5-1 9 2c4-3 9-2 9-2V3s-5-1-9 2',
  calendar:'M3 6h18v15H3ZM3 10h18M8 3v5M16 3v5M7 14h3M14 14h3M7 17h3',select:'M4 4h6v6H4Zm10 0h6v6h-6ZM4 14h6v6H4Zm10 3 2 2 5-6',
  volume:'m3 9 4 0 5-5v16l-5-5H3Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',mute:'m3 9 4 0 5-5v16l-5-5H3Zm13 0 6 6m0-6-6 6',network:'M9 3h6v5H9ZM2 16h6v5H2Zm14 0h6v5h-6M12 8v4M5 16v-4h14v4',
  zoomIn:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6M7 10h6m-3-3v6',
  zoomOut:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6M7 10h6',
  fitImage:'M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4M7 8h10v8H7Z',
  actualPixels:'M3 3h18v18H3ZM6 10l2-2v8m4-6h.01m-.01 4h.01M15 10l2-2v8',
  power:'M12 2v10M6 5a9 9 0 1 0 12 0',desktop:'M3 3h18v14H3ZM12 17v4M7 21h10',globe:'M2 12h20M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 0c6 6 6 14 0 20-6-6-6-14 0-20',
  attachment:'m8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2',tag:'m3 3 8 0 10 10-8 8L3 11Zm4 4h.01',left:'m14 5-7 7 7 7',right:'m10 5 7 7-7 7',up:'m5 14 7-7 7 7',disk:'M4 3h16v18H4ZM7 7h10M7 16h.01M12 16h5',
  code:'m8 5-7 7 7 7m8-14 7 7-7 7m-3-17-2 20',pin:'m15 3 6 6-3 1-3 4v3L7 9h3l4-3 1-3ZM3 21l8-8'
 };
 const observed=new WeakSet();
 function icon(kind){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS('http://www.w3.org/2000/svg','path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('class','ui-action-icon');path.setAttribute('d',paths[kind]);svg.append(path);
  return svg;
 }
 function decorate(button){
  let kind=button.dataset.actionIcon;if(kind==='lock'&&button.textContent.trim().startsWith('解锁'))kind='unlock';if(!paths[kind])return;
  button.classList.add('ui-action-button');
  if(button.querySelector('svg'))return;
  const text=button.textContent.trim();
  if(/^[‹✕×]$/.test(text)){button.setAttribute('aria-label',button.getAttribute('aria-label')||button.title||'关闭');button.textContent=''}
  else if(/^[＋⚙]\s*/.test(text))button.textContent=text.replace(/^[＋⚙]\s*/,'');
  button.prepend(icon(kind));
 }
 const observer=new MutationObserver(records=>{const pending=new Set();for(const record of records){if(record.target.matches?.('button[data-action-icon]'))pending.add(record.target);for(const element of record.addedNodes)if(element.nodeType===1){if(element.matches('button[data-action-icon]'))pending.add(element);element.querySelectorAll('button[data-action-icon]').forEach(b=>pending.add(b))}}pending.forEach(watch)});
 function watch(button){decorate(button);if(!observed.has(button)){observed.add(button);observer.observe(button,{childList:true})}}
 document.querySelectorAll('button[data-action-icon]').forEach(watch);
 // Watch only small action lists, never editor contents, note titles or terminal output.
 for(const id of ['jobs','libraryCards']){const container=document.getElementById(id);if(container)observer.observe(container,{childList:true,subtree:true})}
 window.toolboxActions={decorate:watch,icon};
})();

// The caller formats the message (which may include private user data).
// Closing the dialog in any way other than pressing Accept means cancellation.
window.hamsterConfirm=function(message,{confirmText='确认',danger=false}={}){
 if(document.getElementById('toolboxConfirmDialog'))return Promise.resolve(false);
 const dialog=document.createElement('dialog'),prompt=document.createElement('p'),actions=document.createElement('div');
 dialog.id='toolboxConfirmDialog';dialog.setAttribute('role','alertdialog');
 prompt.id='toolboxConfirmMessage';prompt.textContent=message;
 dialog.setAttribute('aria-labelledby',prompt.id);
 function button(id,text){
  const node=document.createElement('button');
  node.type='button';node.id=id;node.textContent=window.hamsterPresentation?.text(text)||text;
  actions.append(node);
  return node;
 }
 const cancel=button('toolboxConfirmCancel','取消'),accept=button('toolboxConfirmAccept',confirmText);
 cancel.autofocus=true;
 accept.className=danger?'danger':'primary';
 dialog.append(prompt,actions);document.body.append(dialog);
 return new Promise(resolve=>{
  let accepted=false;
  cancel.onclick=()=>dialog.close();
  accept.onclick=()=>{if(dialog.open){accepted=true;dialog.close()}};
  dialog.addEventListener('close',()=>{dialog.remove();resolve(accepted)},{once:true});
  dialog.showModal();
  if(prompt.scrollHeight>prompt.clientHeight)prompt.tabIndex=0;
 });
};
