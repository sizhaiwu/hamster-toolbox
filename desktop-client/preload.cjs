'use strict';
const {contextBridge,ipcRenderer,webUtils}=require('electron');
// Each operation has its own fixed channel. Never expose ipcRenderer or Node APIs.
if(process.isMainFrame&&process.platform==='win32'&&process.argv?.includes('--hamster-subtitles-overlay')){
 if(location.protocol==='data:')window.addEventListener('DOMContentLoaded',renderSubtitles,{once:true});
}else if(process.isMainFrame){
 let bootstrap={};
 try{bootstrap=ipcRenderer.sendSync('hamster:desktop-bootstrap')||{};if(bootstrap.settings?.restoreWorkspace&&bootstrap.workspace?.tabs)sessionStorage.setItem('hamster.files.tabs.v1.local',JSON.stringify(bootstrap.workspace.tabs))}catch{}
 const call=(action,value)=>ipcRenderer.invoke('hamster:desktop',action,value);
 contextBridge.exposeInMainWorld('hamsterDesktop',{
  initialWorkspace:bootstrap.workspace||{},
  workspaceWindow:bootstrap.workspaceWindow===true,
  showToolbox:()=>call('show-toolbox'),
  ...(process.platform==='win32'&&{openDesktopSubtitles:(deviceID='',deviceName='')=>ipcRenderer.invoke('hamster:open-desktop-subtitles',deviceID,deviceName)}),
  mediaSettings:()=>ipcRenderer.invoke('hamster:media','settings'),saveMediaSettings:value=>ipcRenderer.invoke('hamster:media','settings-save',value),
  openMedia:value=>ipcRenderer.invoke('hamster:media','open',value),pinMedia:value=>ipcRenderer.invoke('hamster:media','pin',value),
  mediaReady:()=>ipcRenderer.invoke('hamster:media','ready'),
  getMediaHistory:value=>ipcRenderer.invoke('hamster:media','history-get',value),setMediaHistory:value=>ipcRenderer.invoke('hamster:media','history-set',value),clearMediaHistory:()=>ipcRenderer.invoke('hamster:media','history-clear'),focusMedia:()=>ipcRenderer.invoke('hamster:media','focus'),
  settings:()=>call('settings'),saveSettings:value=>call('settings-save',value),
  captionTheme:dark=>call('caption-theme',dark===true),
  installUpdate:()=>call('install-update'),
  registerUpdateHost:()=>call('update-host'),
  deferUpdate:id=>call('defer-update',id),
  terminalFocus:value=>call('terminal-focus',value),
  openTerminalWindow:id=>call('terminal-window',id),pinTerminalWindow:value=>call('terminal-pin',value),
  readTerminalClipboard:()=>call('terminal-clipboard-read'),writeTerminalClipboard:value=>call('terminal-clipboard-write',value),
  zoom:value=>call('zoom',value),find:(text,forward=true,revision=0)=>call('find',{text,forward,revision}),stopFind:()=>call('find-stop'),
  droppedPaths:files=>call('drop-paths',Array.from(files).map(file=>webUtils.getPathForFile(file)).filter(Boolean)),
  ...(process.platform==='win32'&&{startFileDrag:items=>call('file-drag',items)}),
  workspace:state=>call('workspace',state),restoreWorkspace:()=>call('workspace-get'),
  onChange:callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('hamster:desktop-state',listener);return()=>ipcRenderer.removeListener('hamster:desktop-state',listener)},
  onCommand:callback=>{const listener=(_event,command)=>callback(command);ipcRenderer.on('hamster:desktop-command',listener);return()=>ipcRenderer.removeListener('hamster:desktop-command',listener)}
 });
}

// This view is a static data document with no page scripts, network access
// or general desktop bridge. Render captions as text, including filenames
// and phrases that look like HTML.
function renderSubtitles(){
 const style=document.createElement('style');
 style.textContent=`
  *{box-sizing:border-box}
  html,body{height:100%;margin:0;background:transparent;overflow:hidden}
  body{color:#fff;font:13px "Segoe UI","Microsoft YaHei UI",sans-serif;user-select:none;padding:3px}
  main{height:100%;display:grid;grid-template-rows:34px minmax(0,1fr);padding:6px 10px 9px;
    border:1px solid transparent;border-radius:17px;transition:background .15s,border .15s;
    -webkit-app-region:drag;--ink:white;--scale:1}
  main:not(.locked){background:rgba(15,19,26,.01)}
  main:not(.locked):is(:hover,:has(:focus-visible)),main.idle,main.failed{background:rgba(15,19,26,.88);border-color:#ffffff2e}
  header{display:flex;gap:8px;align-items:center;min-width:0}
  .tag,nav,.note{background:#111820db;border:1px solid #ffffff24;display:flex;align-items:center;border-radius:16px}
  .tag{padding:4px 10px;gap:7px;max-width:75%;min-width:0;line-height:16px;font-size:12px}
  .dot{height:8px;width:8px;flex:none;border-radius:50%;background:#ffc86e}
  .recording .dot{background:#ff747f;box-shadow:0 0 0 3px #ff747f20}
  .failed .dot{background:#ffad7b}
  #status{white-space:nowrap;font-weight:600}
  #source{color:#c8d0dc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;
    padding-left:7px;border-left:1px solid #ffffff3d}
  nav{gap:2px;padding:2px;margin-left:auto;flex:none;opacity:0;transition:opacity .13s;-webkit-app-region:no-drag}
  main:hover nav,nav:has(:focus-visible),.idle nav,.paused nav{opacity:1}
  button{color:#eff6ff;display:grid;place-items:center;border:0;background:none;cursor:pointer;
    border-radius:12px;width:30px;height:26px;padding:0;-webkit-app-region:no-drag}
  button:disabled{opacity:.38;cursor:default}
  button:hover:enabled,button:focus-visible{background:#ffffff26;outline:none}
  #close:hover{background:#be3c4c}
  svg{height:16px;width:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round}
  .note{margin-left:auto;max-width:65%;color:#cceee4;padding:5px 9px;font-size:12px;line-height:16px}
  section{display:grid;grid-template-rows:minmax(0,1fr) auto;justify-items:center;align-items:end;
    text-align:center;font-size:calc(clamp(18px,3.1vw,46px)*var(--scale));margin:0 7px;
    text-shadow:0 1px 4px #000,0 0 3px #000,0 1px 8px #000;line-height:1.32;min-height:0;min-width:0}
  .idle section{display:flex;align-items:center;justify-content:center}
  #previous{grid-row:1;max-width:100%;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
    margin-bottom:4px;font-size:max(14px,.73em);font-weight:500;color:#d1dae4;opacity:.86}
  #current{grid-row:2;display:flex;flex-direction:column;align-items:center;gap:.14em;width:100%;min-width:0}
  #current div{overflow-wrap:anywhere;max-width:100%;white-space:pre-line;overflow:hidden;
    display:-webkit-box;-webkit-box-orient:vertical}
  #previous,#current div{border-radius:.24em}
  #primary{color:var(--ink);font-weight:650}
  #secondary{font-size:max(12px,.77em);color:#ecf1fa;font-weight:500}
  [data-bg=dark] :is(#previous,#current div){background:#000a;padding:0 .35em}
  [data-bg=none] section{text-shadow:none}
  .idle #primary{font-weight:500;color:#ced7e2;font-size:clamp(15px,2.3vw,23px);text-shadow:none;background:none}
  .failed #primary{color:#ffdbac}
  #resize{position:absolute;right:7px;bottom:7px;opacity:0;cursor:nwse-resize;color:#e7edf5;
    width:26px;height:26px;touch-action:none}
  main:hover #resize{opacity:.65}
  .locked nav,.locked #resize,[hidden]{display:none!important}
  @media(max-width:530px){main{padding:4px 6px 6px}.tag{gap:5px}.locked #source{display:none}.note{font-size:11px;padding:4px 7px}}
 `;
 document.head.appendChild(style);
 document.body.innerHTML=`
  <main class="idle">
   <header>
    <div class="tag"><i class="dot"></i><span id="status"></span><span dir="auto" id="source"></span></div>
    <div class="note" id="note" hidden></div>
    <nav>
     <button id="toggle" disabled><svg viewBox="0 0 20 20"><path id="symbol" d="M7 4v12M13 4v12"/></svg></button>
     <button id="lock" disabled><svg viewBox="0 0 20 20"><rect x="4" y="8" width="12" height="9" rx="2"/><path d="M7 8V6a3 3 0 016 0v2M10 12v1"/></svg></button>
     <button id="close"><svg viewBox="0 0 20 20"><path d="M5 5l10 10M5 15L15 5"/></svg></button>
    </nav>
   </header>
   <section>
    <div id="previous" dir="auto" aria-hidden="true" hidden></div>
    <div id="current" aria-live="polite" aria-atomic="true">
     <div id="primary" dir="auto"></div><div id="secondary" dir="auto" hidden></div>
    </div>
   </section>
   <button id="resize" tabindex="-1"><svg viewBox="0 0 18 18"><path d="M5 15L15 5M11 15L15 11"/></svg></button>
  </main>`;
 const el=id=>document.getElementById(id),main=document.querySelector('main'),lines=document.querySelector('section');
 const send=(op,value)=>ipcRenderer.send('hamster:subtitles-action',op,value);
 for(const name of ['close','toggle','lock'])el(name).onclick=()=>send(name);
 window.addEventListener('keydown',e=>{if(e.key==='Escape')send('close')});
 const grip=el('resize');
 let drag;
 grip.onpointerdown=e=>{
  if(e.button!==0)return;
  drag={x:e.screenX,y:e.screenY,width:innerWidth,height:innerHeight};
  grip.setPointerCapture(e.pointerId);
 };
 grip.onpointermove=e=>{
  if(!drag)return;
  send('resize',{width:drag.width+e.screenX-drag.x,height:drag.height+e.screenY-drag.y});
 };
 grip.onlostpointercapture=()=>{drag=null};
 const label=(id,value)=>{el(id).title=value;el(id).setAttribute('aria-label',value)};
 const previous=el('previous'),current=el('current'),primary=el('primary'),secondary=el('secondary');
 const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
 let expiry,roll,last='',track;
 function remember(value){
  clearTimeout(expiry);
  roll?.cancel();
  previous.textContent=value;
  previous.hidden=!value;
  if(!value)return;
  if(!reducedMotion.matches)roll=previous.animate([{transform:'translateY(4px)',opacity:.5},{transform:'none'}],{duration:140,easing:'ease-out'});
  expiry=setTimeout(()=>remember(''),3000);
 }
 // Keep the current pair anchored when context appears or expires. Only
 // shrink for the live text, never to squeeze in the previous sentence.
 function fit(){
  if(main.classList.contains('idle'))return;
  lines.style.fontSize='';
  primary.style.webkitLineClamp=secondary.style.webkitLineClamp='';
  secondary.hidden=!secondary.textContent;
  previous.hidden=!previous.textContent;
  const height=lines.clientHeight;
  if(current.offsetHeight>height){
   let low=14,high=Math.ceil(parseFloat(getComputedStyle(lines).fontSize));
   while(high-low>1){
    const mid=Math.floor((low+high)/2);
    lines.style.fontSize=mid+'px';
    if(current.offsetHeight<=height)low=mid;
    else high=mid;
   }
   lines.style.fontSize=low+'px';
   // At minimum size, truncate on whole lines instead of cutting glyphs
   // in half. Keep both strings intact for a subsequent resize.
   if(current.offsetHeight>height){
    const count=Math.floor(height/parseFloat(getComputedStyle(primary).lineHeight));
    primary.style.webkitLineClamp=Math.max(1,count);
    if(!secondary.hidden){
     const space=height-primary.offsetHeight-parseFloat(getComputedStyle(current).rowGap);
     const left=Math.floor(space/parseFloat(getComputedStyle(secondary).lineHeight));
     if(left>0)secondary.style.webkitLineClamp=left;
     else secondary.hidden=true;
    }
   }
  }
  if(!previous.hidden&&current.offsetHeight+previous.offsetHeight+4>height)previous.hidden=true;
 }
 window.addEventListener('resize',fit);
 ipcRenderer.on('hamster:subtitles-view',(_event,v)=>{
  const paused=v.paused;
  const line=v.recording&&!paused&&!v.failed?v.main.trim():'';
  const sub=line?v.secondary.trim():'',caption=line||v.statusText;
  const scale=String([80,100,125,150].includes(Number(v.size))?Number(v.size)/100:1);
  const background=v.background||'shadow';
  const changed=!last||primary.textContent!==caption||secondary.textContent!==sub||
   main.style.getPropertyValue('--scale')!==scale||main.dataset.bg!==background;
  // A burst of short utterances may arrive as one combined snapshot.
  // In that case the preceding text is already on screen.
  if(!line||track!==v.track){
   if(previous.textContent)remember('');
  }else if(last&&line!==last&&!line.startsWith(last+' ')&&(!sub||sub!==secondary.textContent)){
   remember(last);
  }
  // Settings may update one poll before the new language's first cue.
  // Keep the old text associated with its original track until replaced.
  if(!line||last!==line)track=v.track;
  last=line;
  main.classList.toggle('idle',!line);
  for(const key of ['recording','paused','failed','locked'])main.classList.toggle(key,v[key]);
  main.style.setProperty('--ink',v.color==='yellow'?'#ffe990':v.color==='cyan'?'#a0efff':'#fff');
  main.style.setProperty('--scale',scale);
  main.dataset.bg=background;
  el('source').textContent=v.source;
  el('source').title=v.source;
  el('status').textContent=v.recording?v.live:v.failed?'!':v.statusText;
  el('note').textContent=v.unlock;
  el('note').hidden=!v.locked;
  if(primary.textContent!==caption)primary.textContent=caption;
  if(secondary.textContent!==sub)secondary.textContent=sub;
  el('symbol').setAttribute('d',paused?'M6 4l10 6-10 6z':'M7 4v12M13 4v12');
  label('toggle',v.pause);label('lock',v.lock);label('close',v.close);label('resize',v.resize);
  el('toggle').disabled=el('lock').disabled=v.busy;
  if(!line){
   secondary.hidden=true;
   lines.style.fontSize='';
   primary.style.webkitLineClamp='';
  }else if(changed)fit();
 });
 send('ready');
}
