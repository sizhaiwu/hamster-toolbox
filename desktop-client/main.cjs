'use strict';
const {app,BrowserWindow,Menu,dialog,shell,session,screen,Tray,ipcMain,Notification,clipboard,nativeImage}=require('electron');
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),policy=require('./policy.cjs');
let launch,main,ready=false,tray,quitting=false,exiting=false,closePrompt=false,exitWithoutBackend=false,installOnExit=false;
let trayPending=null,trayLease=null,trayHeartbeat=null;
const allowedClose=new WeakSet();
const scopes=new WeakMap(),managed=new WeakSet(),backgroundWindows=new WeakSet();
let messages='';
try{messages=fs.readFileSync(path.join(__dirname,'native_locales.tsv'),'utf8')}catch{}
const locale=policy.createLocale(messages),t=locale.text;
try{launch=policy.launchArguments(process.argv);locale.select(launch.language);if(!path.isAbsolute(launch.profile))throw Error(t('客户端配置路径无效。'));app.setPath('userData',launch.profile)}catch(e){dialog.showErrorBox(t('仓鼠工具箱'),t(e.message));app.exit(1)}
if(launch){
 app.setName?.(t('仓鼠工具箱'));app.setAppUserModelId?.('HamsterToolbox');
 app.enableSandbox();
 // Avoid separate GPU tile and compositor pools for Windows file lists.
 // Leave the hardware video decoder available.
 if(process.platform==='win32'){
  app.commandLine?.appendSwitch('disable-gpu-rasterization');
  app.commandLine?.appendSwitch('disable-gpu-compositing');
  app.commandLine?.appendSwitch('js-flags','--optimize-for-size');
 }
 if(!app.requestSingleInstanceLock())app.quit();else{
 const originFor=contents=>scopes.get(contents)||launch.origin;
 const focus=win=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus()}};
 const external=(url,contents)=>{if(policy.externalAllowed(url)||(contents&&policy.dockerExternalAllowed(url,contents.getURL(),originFor(contents))))shell.openExternal(url).catch(error=>{const parent=contents&&BrowserWindow.fromWebContents(contents);void dialog.showMessageBox(parent||main,{type:'error',message:t('无法在浏览器中打开链接'),detail:error.message+'\n'+t('可复制应用地址后手动打开。')}).catch(()=>{})})};
 const stateFile=path.join(launch.profile,'window.json');
 function request(route,payload,address=launch.url){return new Promise((resolve,reject)=>{const u=new URL(route,address),token=new URL(address).searchParams.get('session'),body=JSON.stringify(payload);const req=http.request(u,{method:'POST',headers:{...(route==='/api/desktop-subtitles'&&{'X-Hamster-Desktop':'subtitles'}),'Content-Type':'application/json','X-Toolbox-Token':token,'Content-Length':Buffer.byteLength(body)}},res=>{let data='';res.setEncoding('utf8');res.on('data',part=>{data+=part;if(data.length>2*1024*1024)req.destroy(Error(t('服务响应过大')))});res.on('end',()=>{if(res.statusCode!==200){reject(Error(t(data.trim())||t('服务请求失败')));return}try{resolve(JSON.parse(data))}catch{reject(Error(t('服务响应无效')))}})});req.setTimeout(5000,()=>req.destroy(Error(t('无法连接工具箱，请检查启动终端'))));req.on('error',reject);req.end(body)})}
 const backend=(action,extra={},address)=>request('/api/desktop-client',{Action:action,...extra},address);
 const startFileDrag=process.platform==='win32'?((contents,files)=>{
  const icon=nativeImage.createFromPath(path.join(__dirname,'favicon-32.png'));
  if(icon.isEmpty())throw Error(t('无法加载文件拖放图标'));
  contents.startDrag({files,icon});
 }):undefined;
 const experience=require('./experience.cjs').createExperience({t,updateLanguage,app,BrowserWindow,ipcMain,Notification,dialog,screen,fs,profile:launch.profile,launch:()=>launch,request,focus,clipboard,startFileDrag,openTerminal:address=>{const found=BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()&&policy.samePage(w.webContents.getURL()||w._toolboxAddress,address));if(found){focus(found);return}let bounds={width:860,height:560};try{bounds=JSON.parse(fs.readFileSync(path.join(launch.profile,'terminal-window.json'),'utf8'))}catch{};const terminal=create(address,false,{bounds,state:{},terminal:true});terminal.on('close',()=>{try{fs.writeFileSync(path.join(launch.profile,'terminal-window.json'),JSON.stringify(terminal.getNormalBounds()))}catch{}})},open:address=>open({...launch,url:address}),onBackendStopped:()=>requestExit(),onUpdatePoll,onInstallUpdate:()=>requestExit(true)});
 const mediaDesktop=require('./media.cjs').createMediaDesktop({t,BrowserWindow,ipcMain,fs,profile:launch.profile,launch:()=>launch,screen,create:(address,kind,bounds)=>create(address,false,{bounds,state:{},media:kind})});
 const subtitles=createDesktopSubtitles({
  BrowserWindow,ipcMain,screen,t,request,focus,updateLanguage,
  launch:()=>launch,canOpen:win=>process.platform==='win32'&&managed.has(win)&&!exiting&&!quitting&&!updateLease
 });
 function restore(){if(updateLease)cancelUpdateExit();const win=main&&!main.isDestroyed()?main:BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()&&!subtitles.owns(w.webContents));if(win)focus(win);else create(launch.url,true)}
 function stopTray(release=true){
  if(trayHeartbeat){clearInterval(trayHeartbeat);trayHeartbeat=null}
  const lease=trayLease;trayLease=null;tray?.destroy();tray=null;
  if(lease&&release)backend('tray-release',{ClientID:lease.id},lease.address).catch(()=>{});
 }
 function updateLanguage(language){
  if(!locale.select(language))return;
  app.setName?.(t('仓鼠工具箱'));
  if(tray)renderTray();
 }
 function renderTray(){
  tray.setToolTip(t('仓鼠工具箱 · 点击重新打开'));
  const entry=(label,destination)=>({label,click:()=>open({...launch,url:policy.trayAddress(launch.url,destination)})});
  tray.setContextMenu(Menu.buildFromTemplate([
   entry(t('打开工具箱'),'toolbox'),
   {label:t('在浏览器中打开'),click:()=>backend('browser').catch(error=>dialog.showMessageBox({type:'error',message:t('无法在浏览器中打开工具箱：')+error.message}).catch(()=>{}))},
   {type:'separator'},entry(t('资源管理器'),'files'),entry(t('私密笔记'),'notes'),entry(t('计划任务'),'schedules'),entry(t('通用设置'),'settings'),
   {type:'separator'},{label:t('退出工具箱'),click:()=>requestExit()}
  ]));
 }
 function ensureTray(){
  if(trayPending)return trayPending;if(tray&&(!launch.backendTray||trayLease))return Promise.resolve(true);
  if(!tray){try{tray=new Tray(path.join(__dirname,'favicon.ico'));tray.on('click',restore);tray.on('double-click',restore);renderTray()}catch(error){stopTray();throw error}}
  if(!launch.backendTray)return Promise.resolve(true);
  const lease={id:require('node:crypto').randomBytes(24).toString('hex'),address:launch.url,renewing:false};trayLease=lease;
  trayPending=backend('tray-claim',{ClientID:lease.id},lease.address).then(result=>{
   if(!result.Owned)throw Error(t('后台未确认托盘接管'));
   if(trayLease!==lease||quitting){backend('tray-release',{ClientID:lease.id},lease.address).catch(()=>{});return false}
   trayHeartbeat=setInterval(()=>{if(lease.renewing||trayLease!==lease)return;lease.renewing=true;backend('tray-claim',{ClientID:lease.id},lease.address).then(value=>{if(!value.Owned)throw Error(t('托盘接管已失效'))}).catch(()=>{if(trayLease===lease){stopTray();if(!quitting&&!exiting)restore()}}).finally(()=>{lease.renewing=false})},3000);trayHeartbeat.unref?.();return true;
  }).catch(()=>{if(trayLease===lease)stopTray();return false}).finally(()=>{trayPending=null});return trayPending;
 }
 // A refused loopback connection means the service is gone. A timeout or a
 // failed HTTP response must still respect its task/authorization checks.
 const backendStopped=error=>error?.code==='ECONNREFUSED';
 let updateLease='',backgroundUpdate=false,quietSince=0;
 function onUpdatePoll(intent){
  if(!intent||exiting||quitting||closePrompt){quietSince=0;return}
  if(intent==='idle'){
   if(!launch.backendTray||BrowserWindow.getAllWindows().some(win=>win.isVisible())){quietSince=0;return}
   if(!quietSince)quietSince=Date.now();
   if(Date.now()-quietSince<60000)return;
  }
  quietSince=0;
  void requestExit(true,intent);
 }
 function cancelUpdateExit(){
  if(updateLease)void backend('cancel-update-exit',{UpdateLease:updateLease}).catch(()=>{});
  updateLease='';backgroundUpdate=false;exiting=false;installOnExit=false;experience.unfreeze();
  for(const win of BrowserWindow.getAllWindows())allowedClose.delete(win);
 }
 async function safeForUpdate(win){
  if(win.isDestroyed()||win._toolboxDownloads?.size||win._toolboxTerminalWindow||win.webContents.isLoadingMainFrame?.())return false;
  if(!policy.trustedPage(win.webContents.getURL(),launch.origin))return false;
  // Include the other Explorer pane, whose pending queue may not have an HTTP request yet.
  const probe=`(()=>{function busy(w){return w.hamsterUpdateBlocker?.()||w.hamsterRemoteLogoutBlocker?.()||Array.from(w.document.querySelectorAll('audio,video')).some(m=>!m.paused&&!m.ended)||Array.from(w.frames).some(busy)}return !busy(window)})()`;
  let timeout;
  try{return await Promise.race([win.webContents.executeJavaScript(probe),new Promise(resolve=>{timeout=setTimeout(()=>resolve(false),2000)})])===true}
  catch{return false}finally{clearTimeout(timeout)}
 }
 async function requestExit(install=false,intent=''){
  if(exiting||quitting)return;exiting=true;exitWithoutBackend=false;installOnExit=install===true;
  try{
   // An explicit quit ends capture. Update checks must never interrupt it.
   if(!installOnExit&&subtitles.active())await subtitles.shutdown();
   let state;try{state=await backend('exit-check',installOnExit?{InstallUpdate:true}:{})}catch(error){if(installOnExit||!backendStopped(error))throw error;exitWithoutBackend=true}
   if(state&&!state.CanExit)throw Error(t('任务仍在执行，请等待完成或取消。也可以先退出到系统托盘。'));
   await experience.captureAll();
   const windows=BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed());
   if(installOnExit||state?.Updating){
    if(!(await Promise.all(windows.map(safeForUpdate))).every(Boolean))throw Error(t('请先保存编辑内容，等待文件操作完成并关闭正在播放的媒体。'));
    const reserved=await backend('reserve-update',{UpdateIntent:intent});
    updateLease=reserved.Lease;
    backgroundUpdate=intent==='idle';
    if(!updateLease||BrowserWindow.getAllWindows().some(w=>!windows.includes(w)||w._toolboxDownloads?.size||backgroundUpdate&&w.isVisible()))throw Error(t('仍有活动任务，请稍后再试。'));
   }
   experience.freeze();
   if(!windows.length){await finishExit();return}
   for(const win of windows){if(!exiting)break;allowedClose.add(win);win.close()}
  }catch(error){cancelUpdateExit();exitWithoutBackend=false;if(intent)return;restore();dialog.showMessageBox({type:'info',message:error.message}).catch(()=>{})}
 }
 async function finishExit(){
  try{
   if(!exitWithoutBackend)try{await backend('exit',{ClientPID:process.pid,...(updateLease?{UpdateLease:updateLease,BackgroundUpdate:backgroundUpdate}:{}),...(installOnExit?{InstallUpdate:true}:{})})}catch(error){if(installOnExit||!backendStopped(error))throw error}
   quitting=true;stopTray(false);app.quit();
  }catch(error){cancelUpdateExit();exitWithoutBackend=false;restore();dialog.showMessageBox({type:'info',message:error.message}).catch(()=>{})}
 }

 function attach(win,origin,workspaceWindow=false){
  if(process.platform==='win32')win.setAppDetails?.({appId:'HamsterToolbox',appIconPath:path.join(__dirname,'favicon.ico'),appIconIndex:0,relaunchDisplayName:t('仓鼠工具箱'),relaunchCommand:'"'+path.resolve(__dirname,'../../..','hamster-toolbox-desktop.exe')+'" -data "'+path.dirname(launch.profile)+'"'});
  scopes.set(win.webContents,origin);if(managed.has(win))return;managed.add(win);
  win._toolboxWorkspaceWindow=workspaceWindow;
  win.on('show',()=>{quietSince=0;if(updateLease&&backgroundUpdate)cancelUpdateExit()});
  experience.attach(win);
  mediaDesktop.attach(win);
  const background=async()=>{
   if(backgroundWindows.has(win)||exiting||quitting)return;backgroundWindows.add(win);
   try{
    try{if(!await ensureTray()&&!launch.backendTray)throw Error(t('托盘不可用'))}catch{if(!launch.backendTray){if(!win.isDestroyed())await dialog.showMessageBox(win,{type:'error',message:t('无法创建系统托盘，请保留窗口或选择退出工具箱。')});return}}
    try{await backend('background');if(!win.isDestroyed()&&!exiting&&!quitting)win.hide()}
    catch(error){
     if(win.isDestroyed()||exiting||quitting)return;
     if(backendStopped(error)){
      const {response}=await dialog.showMessageBox(win,{type:'info',title:t('后台服务已停止'),message:t('工具箱后台服务已停止，无法继续在托盘运行。'),detail:t('可关闭桌面端，或保留当前窗口。关闭时仍会检查未保存内容；需要继续使用，请重新启动工具箱。'),buttons:[t('关闭桌面端'),t('保留窗口')],defaultId:0,cancelId:1,noLink:true});
      if(response===0)await requestExit();
     }else await dialog.showMessageBox(win,{type:'error',message:t('无法转入后台：')+error.message});
    }
   }finally{backgroundWindows.delete(win)}
  };
  win.on('close',event=>{if(quitting||allowedClose.has(win)){allowedClose.delete(win);return}if(win._toolboxTerminalWindow)return;if(mediaDesktop.isMediaWindow(win)){mediaDesktop.rememberWindow(win);return}
   // A detached workspace closes like an ordinary secondary window. Chromium
   // still runs beforeunload so an unsaved draft can veto this close.
   if(win._toolboxWorkspaceWindow&&main&&!main.isDestroyed()&&win!==main)return;
   event.preventDefault();if(closePrompt||exiting)return;if(experience.settings.closeAction==='tray'){background();return}if(experience.settings.closeAction==='exit'){requestExit();return}closePrompt=true;dialog.showMessageBox(win,{type:'question',title:t('关闭仓鼠工具箱'),message:t('关闭后希望如何处理？'),detail:t('退出到托盘会保留页面、播放和未保存内容，后台任务继续。退出工具箱会停止共享与网页播放。'),buttons:[t('退出到系统托盘'),t('退出工具箱'),t('取消')],checkboxLabel:t('记住选择（可在通用设置中修改）'),defaultId:0,cancelId:2,noLink:true}).then(async({response,checkboxChecked})=>{if(win.isDestroyed())return;if(checkboxChecked&&response<2)experience.saveSettings({closeAction:response===0?'tray':'exit'});if(response===0)await background();else if(response===1)requestExit()}).catch(error=>{if(!win.isDestroyed())dialog.showMessageBox(win,{type:'error',message:t('未能保存关闭设置：')+error.message})}).finally(()=>{closePrompt=false})});
  win.webContents.on('will-prevent-unload',event=>{if(updateLease){cancelUpdateExit();return}if(!win.isDestroyed()&&dialog.showMessageBoxSync(win,{type:'question',buttons:[t('继续编辑'),t('放弃未保存内容')],defaultId:0,cancelId:0,message:t('页面有尚未保存的内容，确定离开吗？')})===1)event.preventDefault();else{exiting=false;experience.unfreeze();allowedClose.delete(win);if(exitWithoutBackend)focus(win)}});
  let recovering=false;
  win.webContents.on('render-process-gone',()=>{if(win.isDestroyed()||recovering)return;recovering=true;dialog.showMessageBox(win,{type:'error',message:t('页面进程已退出，后台任务仍在工具箱服务中运行。'),buttons:[t('重新加载'),t('关闭窗口')],defaultId:0,cancelId:1}).then(({response})=>{if(!win.isDestroyed()){if(response===0)win.reload();else win.close()}}).catch(()=>{}).finally(()=>{recovering=false})});
  win.webContents.on('before-input-event',(event,input)=>{if(input.type!=='keyDown'||input.isComposing||input.key==='Process'||input.keyCode===229||win._toolboxTerminalFocused&&(input.control||input.meta))return;const modifier=input.control||input.meta,key=input.key.toLowerCase();if(key==='f11'){event.preventDefault();win.setFullScreen(!win.isFullScreen());return}if(key==='f5'||modifier&&key==='r'){
    // Let Explorer refresh only its active folder, keeping tabs and transfers.
    if(!input.shift&&!input.alt&&!win._toolboxMedia&&policy.trustedPage(win.webContents.getURL(),origin)&&new URL(win.webContents.getURL()).pathname==='/files/')return;
    event.preventDefault();win.webContents.reload();return
   }if(modifier&&['+','=','-','0'].includes(key)){event.preventDefault();experience.saveSettings({zoom:key==='0'?100:key==='-'?Math.max(75,[75,80,90,100,110,125,150,175,200].filter(n=>n<experience.settings.zoom).at(-1)||75):[75,80,90,100,110,125,150,175,200].find(n=>n>experience.settings.zoom)||200});return}if(modifier&&key==='f'){event.preventDefault();experience.command(win,{action:'find'});return}if(key==='f1'){event.preventDefault();experience.command(win,{action:'shortcuts'})}});
 }
 // Keep Windows caption buttons and native hit testing. Standalone viewers
 // and terminals have their own full-window toolbars and use a normal frame.
 function captionOptions(address,restored){
  if(process.platform!=='win32'||restored?.media||restored?.terminal||!policy.trustedPage(address,launch.origin))return {};
  return {titleBarStyle:'hidden',titleBarOverlay:{height:34,color:'#00000000',symbolColor:'#25323d'}};
 }
 function create(address,primary=false,restored){
  const origin=new URL(address).origin;let state=restored?.bounds||{};if(primary&&!restored)try{state=JSON.parse(fs.readFileSync(stateFile,'utf8'))}catch{}
  const bounds=experience.bounds(state);
  const win=new BrowserWindow({...bounds,...captionOptions(address,restored),minWidth:Math.min(390,bounds.width),minHeight:Math.min(400,bounds.height),show:false,title:t('仓鼠工具箱'),icon:path.join(__dirname,'favicon.ico'),autoHideMenuBar:true,backgroundColor:restored?.media?'#090e14':'#f5f7fa',webPreferences:{...policy.webPreferences(),preload:path.join(__dirname,'preload.cjs')}});win._toolboxAddress=address;win._toolboxTerminalWindow=Boolean(restored?.terminal);win._toolboxMedia=restored?.media||false;attach(win,origin,!primary&&!restored?.terminal&&!restored?.media);if(primary)main=win;if(restored)experience.seed(win,restored.state);
  // The first paint may still contain the shared Explorer shell. Media windows
  // wait until the renderer has painted its standalone preview/loading view.
  let painted=false,shown=false,previewTimeout;
  const reveal=()=>{if(shown||!painted||win.isDestroyed()||win._toolboxMedia&&!win._toolboxMediaReady)return;shown=true;if(previewTimeout)clearTimeout(previewTimeout);if(state.maximized===true)win.maximize();focus(win)};
  if(win._toolboxMedia){
   win.on('toolbox-media-ready',reveal);
   previewTimeout=setTimeout(()=>{if(shown||win.isDestroyed())return;win.close();dialog.showMessageBox({type:'error',title:t('仓鼠预览'),message:t('预览页面未能加载，请重新打开文件。如果仍然失败，请重启工具箱。')}).catch(()=>{})},20000);
   win.once('closed',()=>clearTimeout(previewTimeout));
  }
  win.once('ready-to-show',()=>{painted=true;reveal()});
  if(primary)win.on('close',()=>{try{const b=win.getNormalBounds();fs.mkdirSync(launch.profile,{recursive:true});fs.writeFileSync(stateFile,JSON.stringify({...b,maximized:win.isMaximized()}))}catch{}});
  win.loadURL(address).catch(()=>{if(win.isDestroyed())return;focus(win);dialog.showMessageBox(win,{type:'error',message:t('无法连接本机工具箱。请从托盘重新打开；后台任务状态由工具箱服务保存。'),buttons:[t('重试'),t('关闭窗口')],defaultId:0,cancelId:1}).then(({response})=>{if(!win.isDestroyed()){if(response===0)win.loadURL(address).catch(()=>{});else win.close()}})});return win;
 }
 function open(next){
  if(updateLease)cancelUpdateExit();
  if(!ready){launch=next;return}
  const settings=new URL(next.url).hash==='#settings',entry=address=>{if(!settings||!address)return address||'';const u=new URL(address);u.hash='';return u.href};
  const match=BrowserWindow.getAllWindows().find(win=>{if(win.isDestroyed())return false;const current=win.webContents.getURL();return policy.samePage(entry(!current||current==='about:blank'?win._toolboxAddress:current),entry(next.url))});
  if(match){focus(match);if(settings){const show=()=>{if(!match.isDestroyed())experience.command(match,{action:'settings'})};if(match.webContents.isLoadingMainFrame?.())match.webContents.once('did-finish-load',show);else show()}return}
  // A new entry gets its own window: existing editors and notes keep their drafts.
  create(next.url,!main||main.isDestroyed());
 }
 app.on('web-contents-created',(_event,contents)=>{
  contents.on('will-attach-webview',event=>event.preventDefault());
  contents.on('will-navigate',(event,url)=>{if(subtitles.owns(contents)){event.preventDefault();return}if(!policy.navigationAllowed(url,originFor(contents))){event.preventDefault();external(url,contents)}});
  contents.on('will-redirect',(event,url)=>{if(subtitles.owns(contents)||!policy.navigationAllowed(url,originFor(contents)))event.preventDefault()});
  contents.setWindowOpenHandler(({url})=>{if(policy.navigationAllowed(url,originFor(contents)))return {action:'allow',overrideBrowserWindowOptions:{...experience.bounds({}),...captionOptions(url),icon:path.join(__dirname,'favicon.ico'),autoHideMenuBar:true,webPreferences:{...policy.webPreferences(),preload:path.join(__dirname,'preload.cjs')}}};external(url,contents);return {action:'deny'}});
  contents.on('did-create-window',(win,details)=>{
   const origin=originFor(contents);
   attach(win,origin,policy.trustedPage(details?.url||win.webContents.getURL(),origin));
  });
 });
 app.on('second-instance',(_event,args)=>{try{const next=policy.launchArguments(args);if(next.profile===launch.profile){const changed=next.origin!==launch.origin||new URL(next.url).searchParams.get('session')!==new URL(launch.url).searchParams.get('session');if(changed){void subtitles.shutdown();stopTray()}launch=next;updateLanguage(next.language);if(launch.backendTray){if(changed&&trayPending)void trayPending.then(()=>ensureTray()).catch(()=>{});else void ensureTray().catch(()=>{})}open(next)}}catch{}});
 app.whenReady().then(()=>{
  Menu.setApplicationMenu(null);const ses=session.defaultSession;
  ses.setPermissionRequestHandler((contents,p,callback,details)=>callback(policy.permissionAllowed(p,details?.requestingUrl||contents.getURL(),originFor(contents))));
  ses.setPermissionCheckHandler((contents,p,origin)=>Boolean(contents)&&policy.permissionAllowed(p,origin||contents.getURL(),originFor(contents)));
  ses.on('will-download',(_event,item,contents)=>{
   const win=BrowserWindow.fromWebContents(contents);if(!win)return;let finished=false;const downloads=win._toolboxDownloads||(win._toolboxDownloads=new Map());downloads.set(item,{});
   const update=()=>experience.progress(win);
   item.on('updated',()=>{if(finished)return;downloads.set(item,{received:item.getReceivedBytes(),total:item.getTotalBytes()});update()});
   item.once('done',(_event,state)=>{finished=true;downloads.delete(item);update();if(state!=='completed'&&state!=='cancelled'&&!win.isDestroyed())dialog.showMessageBox(win,{type:'warning',message:t('文件下载未完成，请检查磁盘空间和连接后重试。'),detail:item.getFilename()})});update();
  });
  ready=true;const entries=experience.restoreEntries();if(entries.length){entries.forEach((entry,index)=>create(entry.url,index===0,entry));if(new URL(launch.url).pathname!=='/'||new URL(launch.url).hash==='#settings')open(launch)}else create(launch.url,true);experience.start();if(launch.backendTray)try{void ensureTray().catch(()=>{})}catch{/* The native tray remains the fallback. */}
 });
 app.on('window-all-closed',()=>{if(exiting){finishExit();return}if(!quitting){try{void ensureTray().then(ok=>{if(!ok)app.quit()}).catch(()=>app.quit())}catch{app.quit()}}});
 app.on('before-quit',()=>{quitting=true;void subtitles.shutdown();experience.stop();stopTray()});
 }
}

// Keep the overlay separate from ordinary workspace windows. Only this
// process knows the session token and capture ID. The sandboxed view gets
// display strings and a fixed set of controls, never a generic HTTP bridge.
function createDesktopSubtitles({BrowserWindow,ipcMain,screen,t,request,focus,updateLanguage,launch,canOpen,timers=globalThis}){
 const route='/api/desktop-subtitles';
 const page='data:text/html;charset=utf-8,'+encodeURIComponent(
  '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><body></body>'
 );
 let current=null,previousStop=Promise.resolve();
 const active=s=>s===current&&!s.win.isDestroyed();
 const owns=contents=>current?.win.webContents===contents;
 const text=(value,n=1800)=>typeof value==='string'?value.slice(0,n):'';
 function display(s){
  if(!active(s))return;
  const v=s.view,status=v.Status;
  const errors={
   models:t('请先在媒体设置中安装并检测字幕模型。'),device:t('音源不可用，请重新选择播放设备。'),
   recognition:t('语音识别失败，请检查字幕组件。'),busy:t('字幕服务正忙，请稍后重试。'),
   expired:t('字幕会话已结束，请重新打开。'),connection:t('无法连接工具箱，请重新打开桌面字幕。')
  };
  const labels={loading:t('正在准备字幕…'),listening:t('等待语音…'),recognizing:t('正在识别语音…'),
   translating:t('正在翻译…'),paused:t('字幕已暂停'),stopped:t('音频采集已停止')};
  const failed=Boolean(v.Error)||status==='error';
  const paused=status==='paused';
  const statusText=failed?(Object.hasOwn(errors,v.Error)?errors[v.Error]:errors.recognition):labels[status]||labels.listening;
  const model={
   source:s.name||t('系统默认输出'),statusText,failed,paused,locked:s.locked,
   recording:!!s.id&&v.Running!==false&&!paused&&!failed&&status!=='stopped',
   busy:!s.id||s.busy,main:failed?'':text(v.Main),secondary:failed?'':text(v.Secondary),
   track:[v.View?.Language,v.View?.Target,v.View?.Display].join(':'),
   size:v.View?.Size,color:v.View?.Color,background:v.View?.Background,
   live:t('正在采集'),pause:paused?t('继续采集'):t('暂停采集'),close:t('关闭并停止采集'),
   lock:t('锁定并允许鼠标穿透'),unlock:t('已锁定 · 再次打开桌面字幕即可解锁'),resize:t('拖动调整字幕大小')
  };
  // During speech the status badge always shows "Live". Internal phase
  // changes alone should not make the transparent overlay redraw.
  if(model.recording&&model.main.trim())model.statusText=model.live;
  const key=JSON.stringify(model);
  if(key!==s.last){
   s.last=key;
   s.win.webContents.send('hamster:subtitles-view',model);
  }
 }
 function stop(s){
  if(!s.id)return;
  const id=s.id;s.id='';
  s.stopping=request(route,{Action:'stop',ID:id},s.address).catch(()=>{});
 }
 function detach(s){
  if(s!==current)return;
  current=null;
  s.ready?.(false);
  timers.clearTimeout(s.timer);
  // A window can be closed during start. Stop the newly returned ID as
  // well, before letting another window begin a separate capture.
  stop(s);
  previousStop=Promise.all([previousStop,Promise.resolve(s.starting).then(()=>s.stopping)]).then(()=>{}).catch(()=>{});
 }
 function unlock(s){
  s.locked=false;
  s.win.setIgnoreMouseEvents(false);
  s.win.setFocusable(true);
 }
 async function command(s,action){
  const revision=++s.revision;
  timers.clearTimeout(s.timer);
  if(action==='pause'||action==='resume'){s.busy=true;display(s)}
  let view;
  try{
   view=await request(route,action==='start'?{Action:action,DeviceID:s.device}:{Action:action,ID:s.id},s.address);
   if(!view||typeof view!=='object')throw Error();
   if(action==='start')s.id=text(view.ID,256);
   else if(view.ID&&view.ID!==s.id)throw Error();
  }catch{view={Status:'error',Error:'connection'}}
  if(!active(s)){if(action==='start')stop(s);return}
  if(s.revision!==revision)return;
  if(view.UILanguage)updateLanguage(view.UILanguage);
  if(!s.id&&!view.Error)view={Status:'error',Error:'expired'};
  s.busy=false;
  s.view=view;
  if(view.Error||view.Status==='error'||view.Status==='stopped'||view.Running===false){
   stop(s);
   if(s.locked)unlock(s);
  }else{
   // Read results promptly during inference. Paused sessions only need to
   // renew the six-second lease. Schedule after the reply to avoid overlap.
   const delay=view.Status==='paused'?1000:
    view.Status==='recognizing'||view.Status==='translating'?110:250;
   s.timer=timers.setTimeout(()=>{if(active(s))void command(s,'poll')},delay);
   s.timer.unref?.();
  }
  display(s);
 }
 function place(s,position){
  const a=s.area;
  const width=Math.min(a.width,Math.max(340,Math.min(920,Math.round(a.width*.68))));
  const height=Math.min(a.height,Math.max(150,Math.min(194,Math.round(width*.21))));
  const pad=Math.min(40,Math.round((a.height-height)/2));
  const x=a.x+Math.round((a.width-width)/2);
  const y=position==='top'?a.y+pad:position==='middle'?a.y+Math.round((a.height-height)/2):a.y+a.height-height-pad;
  return {x,y,width,height};
 }
 async function open(event,device,name){
  const {sender,senderFrame}=event,owner=BrowserWindow.fromWebContents(sender);
  const host=launch();
  if(!owner||owner.isDestroyed()||!canOpen(owner)||!senderFrame||senderFrame!==sender.mainFrame||
     !policy.trustedPage(senderFrame.url,host.origin)||
     new URL(senderFrame.url).searchParams.get('session')!==new URL(host.url).searchParams.get('session')||
     typeof device!=='string'||device.length>2048||typeof name!=='string'||name.length>500)return false;
  if(current&&active(current)){
   const s=current;
   if(s.ready)return true;
   if(s.id||!s.view.Error&&s.view.Status!=='stopped'){
    unlock(s);focus(s.win);display(s);
    return true;
   }
   s.win.destroy();
  }
  const s={area:screen.getDisplayMatching(owner.getBounds()).workArea,device,name,address:host.url,
   id:'',view:{Status:'loading'},locked:false,busy:false,revision:0};
  try{
   const win=s.win=new BrowserWindow({
    ...place(s),minWidth:Math.min(340,s.area.width),minHeight:Math.min(132,s.area.height),
    frame:false,show:false,transparent:true,backgroundColor:'#00000000',hasShadow:false,alwaysOnTop:true,
    fullscreenable:false,maximizable:false,minimizable:false,skipTaskbar:true,resizable:true,
    title:t('桌面实时字幕'),webPreferences:{...policy.webPreferences(),preload:path.join(__dirname,'preload.cjs'),
     additionalArguments:['--hamster-subtitles-overlay']}
   });
   current=s;
   const initialized=new Promise(resolve=>{s.ready=resolve});
   win.once('closed',()=>detach(s));
   win.webContents.once('render-process-gone',()=>{if(active(s))win.destroy()});
   win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
   win.setAlwaysOnTop(true,'screen-saver');
   await win.loadURL(page);
   if(!active(s))return false;
   const timeout=timers.setTimeout(()=>s.ready?.(false),2000);
   const loaded=await initialized;
   timers.clearTimeout(timeout);
   s.ready=null;
   if(!loaded||!active(s)){if(active(s))win.destroy();return false}
   win.showInactive();
   display(s);
   await previousStop;
   if(!active(s))return false;
   const initial=win.getBounds();
   s.starting=command(s,'start');
   await s.starting;
   if(!active(s))return false;
   if(s.view.View?.Position&&s.view.View.Position!=='bottom'){
    const b=win.getBounds();
    if(['x','y','width','height'].every(k=>b[k]===initial[k]))win.setBounds(place(s,s.view.View.Position));
   }
   return true;
  }catch{
   if(s.win&&!s.win.isDestroyed())s.win.destroy();
   return false;
  }
 }
 function action(event,op,value){
  const s=current;
  if(!s||!active(s)||!owns(event.sender)||event.senderFrame!==event.sender.mainFrame||event.senderFrame?.url!==page)return;
  if(op==='ready'){s.ready?.(true);return}
  if(op==='close'){s.win.close();return}
  if(s.locked)return;
  if(op==='resize'&&Number.isFinite(value?.width)&&Number.isFinite(value?.height)){
   const area=screen.getDisplayMatching(s.win.getBounds()).workArea;
   s.win.setSize(Math.min(area.width,Math.max(340,Math.round(value.width))),
    Math.min(area.height,Math.max(132,Math.round(value.height))));
   return;
  }
  if(!s.id||s.busy)return;
  if(op==='lock'){
   s.locked=true;
   s.win.setFocusable(false);
   s.win.setIgnoreMouseEvents(true,{forward:true});
   display(s);
  }else if(op==='toggle')void command(s,s.view.Status==='paused'?'resume':'pause');
 }
 ipcMain?.handle('hamster:open-desktop-subtitles',open);
 ipcMain?.on('hamster:subtitles-action',action);
 return {owns,active:()=>!!current,async shutdown(){
  if(!current)return;
  const s=current;
  detach(s);
  if(!s.win.isDestroyed())s.win.destroy();
  let timeout;
  try{await Promise.race([previousStop,new Promise(resolve=>{timeout=timers.setTimeout(resolve,1000);timeout.unref?.()})])}
  finally{timers.clearTimeout(timeout)}
 }};
}
