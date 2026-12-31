'use strict';
const path=require('node:path'),policy=require('./policy.cjs');
const defaults={closeAction:'ask',zoom:100,restoreWorkspace:true,restoreWindows:false,notifications:true,backgroundSaving:true};
const toolNames={format:'目录统计命名',rename:'批量重命名',number:'目录批量编号',describe:'媒体信息命名',exif:'清理元数据',pdf:'PDF 图册索引',image:'压缩图片',video:'压缩视频',thumbnail:'视频缩略图',archive:'打包资源',extract:'解压资源'};
function sanitizeSettings(value={}){
 return{closeAction:['ask','tray','exit'].includes(value.closeAction)?value.closeAction:'ask',zoom:[75,80,90,100,110,125,150,175,200].includes(value.zoom)?value.zoom:100,...Object.fromEntries(['restoreWorkspace','restoreWindows','notifications','backgroundSaving'].map(key=>[key,typeof value[key]==='boolean'?value[key]:defaults[key]]))};
}
function cleanWorkspace(value){
 const validPath=p=>typeof p==='string'&&p.length>0&&p.length<=32768&&!/[\x00-\x1f]/.test(p)&&path.isAbsolute(p);
 const result={};if(!value||typeof value!=='object')return result;
 if(Array.isArray(value.editorPaths))result.editorPaths=[...new Set(value.editorPaths.filter(validPath))].slice(0,100);
 if(validPath(value.activeEditorPath))result.activeEditorPath=value.activeEditorPath;
 if(typeof value.editorOpen==='boolean')result.editorOpen=value.editorOpen;
 // Directory state contains navigation only, no file contents or credentials.
 if(value.tabs&&Array.isArray(value.tabs.tabs)){
  const tabs=[];
  let hasBin=false;
  for(const t of value.tabs.tabs){
   if(tabs.length>=20)break;
   if(!t||t.root!=='')continue;
   const bin=t.bin===true;
   if(bin){
    // The virtual bin has no folder, query or persisted items. Keep only one per window.
    if(hasBin||t.path!==''||(t.search??'')!==''||(t.recursive??false)!==false||(t.offset??0)!==0||(t.scroll??0)!==0)continue;
    hasBin=true;
   }else if(t.path!==''&&!validPath(t.path))continue;
   const group=!bin&&typeof t.group==='string'&&/^[a-z0-9_-]{1,80}$/i.test(t.group)&&tabs.filter(tab=>tab.group===t.group).length<4?t.group:'';
   tabs.push({
    ...(group?{group}:{}),
    id:typeof t.id==='string'?t.id.slice(0,80):'',...(bin?{bin:true}:{}),root:'',path:t.path,
    search:typeof t.search==='string'?t.search.slice(0,256):'',recursive:t.recursive===true,
    sort:policy.validExplorerSort(t.sort)?t.sort:'name',order:t.order==='desc'?'desc':'asc',
    view:['grid','list','compact','columns','photos'].includes(t.view)?t.view:'grid',
    offset:Math.max(0,Math.min(10000000,Number(t.offset)||0)),scroll:Math.max(0,Math.min(20000000,Number(t.scroll)||0))
   });
  }
  result.tabs={version:1,active:typeof value.tabs.active==='string'?value.tabs.active.slice(0,80):'',tabs};
 }
 return result;
}
function route(address,origin){
 if(!policy.trustedPage(address,origin))return null;const u=new URL(address);if(u.searchParams.get('desktop-media')==='1'||u.searchParams.has('terminal'))return null;const entry={pathname:u.pathname};
 if(toolNames[u.searchParams.get('tool')])entry.tool=u.searchParams.get('tool');return entry;
}
function createExperience({app,BrowserWindow,ipcMain,Notification,dialog,screen,fs,profile,launch,request,focus,open,openTerminal,clipboard,startFileDrag,onBackendStopped,onInstallUpdate,onUpdatePoll,timers=globalThis,t=policy.createLocale('').text,updateLanguage}){
 const {setTimeout,clearTimeout}=timers;
 const read=(name,fallback)=>{try{const text=fs.readFileSync(path.join(profile,name),'utf8');return text.length<=2*1024*1024?JSON.parse(text):fallback}catch{return fallback}};
 const write=(name,value)=>{fs.mkdirSync(profile,{recursive:true});const dest=path.join(profile,name),temp=dest+'.tmp';fs.writeFileSync(temp,JSON.stringify(value));fs.renameSync(temp,dest)};
 let settings=sanitizeSettings(read('desktop-settings.json',{})),saved=read('workspace.json',[]),frozen=false,timer,pollTimer,polling=false,stopped=false,bootstrapped=false,lastSound=true,backendStopHandled=false,lastFocused;
 const finds=new WeakMap(),workspace=new WeakMap(),completed=new Set(),notes=new Set();
 let fileDragBusy=false;
 const windows=()=>BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed());
 const notifyState=()=>{for(const win of windows())win.webContents.send?.('hamster:desktop-state',{...settings})};
 const command=(win,value)=>{if(!win.isDestroyed())win.webContents.send?.('hamster:desktop-command',value)};
 // Only the native host owns the reminder. A split pane, preview or second
 // workspace must never display a second copy of the same prompt.
 const promptHosts=new WeakSet();
 let promptOwner,promptID='',deferred=read('update-reminder.json',null);
 function updatePrompt(id){
  const eligible=w=>w&&!w.isDestroyed()&&promptHosts.has(w)&&w.isVisible()&&!w.isMinimized()&&
    !w.webContents.isLoadingMainFrame?.()&&route(w.webContents.getURL(),launch().origin);
  if(deferred?.id===id&&deferred.until>Date.now())id='';
  if(promptOwner&&(!eligible(promptOwner)||promptID!==id)){
   command(promptOwner,{action:'update-prompt',id:''});
   promptOwner=null;
  }
  if(!id)return;
  if(!promptOwner)promptOwner=windows().find(w=>eligible(w)&&w.isFocused());
  if(!promptOwner)return;
  promptID=id;
  command(promptOwner,{action:'update-prompt',id});
 }
 function snapshot(){if(frozen||!settings.restoreWorkspace)return;const entries=windows().map(win=>{const entry=route(win.webContents.getURL(),launch().origin);if(!entry)return null;return{...entry,active:win===lastFocused||win.isFocused?.()===true,bounds:{...win.getNormalBounds(),maximized:win.isMaximized()},state:cleanWorkspace(workspace.get(win))}}).filter(Boolean);if(entries.length){saved=entries;write('workspace.json',entries)}}
 function scheduleSave(){clearTimeout(timer);timer=setTimeout(()=>{try{snapshot()}catch{}},500);timer.unref?.()}
 function applyZoom(){for(const win of windows())win.webContents.setZoomFactor?.(settings.zoom/100)}
 function saveSettings(change){
  if(!change||typeof change!=='object'||Array.isArray(change)||Object.keys(change).some(k=>!Object.keys(defaults).includes(k)))throw Error(t('桌面设置无效'));
  const next=sanitizeSettings({...settings,...change});for(const key of Object.keys(change))if(next[key]!==change[key])throw Error(t('桌面设置值无效'));
  write('desktop-settings.json',next);settings=next;
  if(!settings.restoreWorkspace){saved=[];write('workspace.json',[])}else{frozen=false;scheduleSave()}
  applyZoom();notifyState();return{...settings};
 }
 function progress(win){
  if(win.isDestroyed())return;const downloading=[...(win._toolboxDownloads?.values()||[])];let done=0,total=0,unknown=false;
  for(const item of downloading){done+=item.received||0;total+=item.total||0;unknown||=!item.total}
  const task=win._toolboxTaskProgress;
  if(task!==undefined&&task!==-1){if(task===2)unknown=true;else{done+=task*100;total+=100}}
  const value=unknown?2:total?Math.min(1,done/total):-1;
  if(win._toolboxShownProgress!==value){win._toolboxShownProgress=value;win.setProgressBar?.(value)}
 }
 async function poll(){
  if(stopped||polling)return;clearTimeout(pollTimer);polling=true;let idle=false;
  try{
   const state=await request('/api/state',{Summary:true,NativeLanguage:true});if(stopped)return;backendStopHandled=false;
   updateLanguage?.(state.UILanguage);
   const tasks=[...new Map([state,...(state.Tasks||[]),...(state.Completed||[])].filter(t=>t.PlanID||t.TaskID).map(t=>[t.TaskID||t.PlanID,t])).values()];
   const running=tasks.filter(t=>['running','scanning'].includes(t.Status));let total=0,done=0,unknown=false;
   for(const task of running){if(task.Total>0){total+=task.Total;const fraction=task.Operation?.PercentKnown?Math.max(0,Math.min(0.99,task.Operation.Percent/100)):0;done+=Math.max(0,Math.min((task.Done||0)+fraction,task.Total))}else unknown=true}
   idle=!running.length;
   onUpdatePoll?.(idle ? state.UpdateIntent : null);
   updatePrompt(state.UpdatePrompt||'');
   for(const win of windows()){win._toolboxTaskProgress=running.length?(unknown?2:total?done/total:2):-1;progress(win)}
   const ended=tasks.filter(t=>['finished','error','cancelled'].includes(t.Status)&&!completed.has(t.TaskID||t.PlanID));
   for(const task of ended)completed.add(task.TaskID||task.PlanID);
   if(completed.size>1024){const kept=[...completed].slice(-512);completed.clear();for(const id of kept)completed.add(id)}
   const fresh=bootstrapped?ended:[];bootstrapped=true;
   if(fresh.length&&settings.notifications&&Notification?.isSupported?.()&&!windows().some(w=>w.isFocused?.()&&w.isVisible?.()&&!w.isMinimized())){
    try{lastSound=(await request('/api/settings',{})).TaskSound!==false}catch{}
    if(stopped)return;
    const failed=fresh.some(t=>t.Status==='error'||t.Result?.Failed),single=fresh.length===1?fresh[0]:null;
    const title=t(failed?'工具箱任务完成，请检查结果':'工具箱任务已完成');
    const body=single?t('{tool} · 成功 {ok} 项，失败 {failed} 项',{tool:t(toolNames[single.Tool]||'文件处理'),ok:single.Result?.Success||0,failed:single.Result?.Failed||0}):t('{count} 个任务已结束，点击查看处理结果。',{count:fresh.length});
    const notice=new Notification({title,body,silent:!lastSound,icon:path.join(__dirname,'favicon.ico')});notes.add(notice);
    notice.once('click',()=>{const u=new URL('/',launch().url);u.searchParams.set('session',new URL(launch().url).searchParams.get('session'));if(single?.Tool&&toolNames[single.Tool])u.searchParams.set('tool',single.Tool);open(u.href)});
    for(const event of ['close','failed'])notice.once(event,()=>notes.delete(notice));notice.show();
   }
  }catch(error){for(const win of windows()){win._toolboxTaskProgress=-1;progress(win)}if(error?.code==='ECONNREFUSED'&&!backendStopHandled&&windows().every(win=>!win.isVisible?.())){backendStopHandled=true;Promise.resolve(onBackendStopped?.()).catch(()=>{})}}
  finally{polling=false;if(!stopped){const visible=windows().some(w=>w.isVisible?.()&&!w.isMinimized());pollTimer=setTimeout(poll,idle?(visible?4000:6000):(visible?2000:4000));pollTimer.unref?.()}}
 }
 const senderWindow=event=>{
  const win=BrowserWindow.fromWebContents(event.sender);
  if(!win||win.isDestroyed()||event.senderFrame!==event.sender.mainFrame||!policy.trustedPage(event.senderFrame?.url,launch().origin))throw Error(t('此页面不能管理桌面功能'));return win;
 };
 if(ipcMain){
  ipcMain.on('hamster:desktop-bootstrap',event=>{try{const win=senderWindow(event);event.returnValue={settings:{...settings},workspaceWindow:!!win._toolboxWorkspaceWindow,workspace:settings.restoreWorkspace?workspace.get(win)||{}:{}}}catch{event.returnValue={}}});
  ipcMain.handle('hamster:desktop',async(event,action,value)=>{
   const win=senderWindow(event);
   switch(action){
    case 'settings':return{...settings};
    case 'show-toolbox':{
     if(new URL(event.senderFrame.url).pathname!=='/files/')throw Error(t('此页面不能管理桌面功能'));
     // Do not navigate the renderer that owns the transfer, or reload an
     // existing tool's form. Only the host chooses the session and URL.
     const current=launch(),session=new URL(current.url).searchParams.get('session');
     const home=windows().find(other=>{
      const address=other.webContents.getURL();
      if(!policy.trustedPage(address,current.origin))return false;
      const url=new URL(address);
      return ['/', '/index.html'].includes(url.pathname)&&url.searchParams.get('session')===session;
     });
     if(home)focus(home);
     else{
      const url=new URL('/',current.url);
      url.searchParams.set('session',session);
      open(url.href);
     }
     return true;
    }
    case 'caption-theme':
     if(process.platform!=='win32'||typeof value!=='boolean'||win._toolboxMedia||win._toolboxTerminalWindow)return false;
     win.setTitleBarOverlay?.({symbolColor:value?'#e4edf4':'#25323d'});return true;
    case 'settings-save':return saveSettings(value);
    case 'update-host':promptHosts.add(win);return true;
    case 'defer-update':
     if(win!==promptOwner||value!==promptID)return false;
     deferred={id:promptID,until:Date.now()+3600000};
     try{write('update-reminder.json',deferred)}catch{} // Still defer for this process.
     updatePrompt('');
     return true;
    case 'install-update':if(!onInstallUpdate)throw Error(t('桌面升级不可用'));await onInstallUpdate();return true;
    case 'zoom':{let zoom=typeof value==='number'?value:settings.zoom;if(value==='in')zoom=[75,80,90,100,110,125,150,175,200].find(n=>n>settings.zoom)||200;if(value==='out')zoom=[200,175,150,125,110,100,90,80,75].find(n=>n<settings.zoom)||75;if(value==='reset')zoom=100;return saveSettings({zoom})}
    case 'find':{if(typeof value?.text!=='string'||!value.text.trim()||value.text.length>2000)throw Error(t('请输入查找文字'));const previous=finds.get(win),revision=Number.isSafeInteger(value.revision)&&value.revision>=0?value.revision:0;const id=win.webContents.findInPage(value.text,{forward:value.forward!==false,findNext:previous?.text!==value.text});finds.set(win,{id,text:value.text,revision});return id}
    case 'find-stop':finds.delete(win);win.webContents.stopFindInPage('clearSelection');return true;
    case 'terminal-window':{if(!['/servers.html','/files/'].includes(new URL(event.senderFrame.url).pathname)||typeof value!=='string'||!/^[a-f0-9]{48}$/.test(value)||!openTerminal)throw Error(t('终端窗口请求无效'));const u=new URL('/servers.html',launch().url);u.searchParams.set('session',new URL(launch().url).searchParams.get('session'));u.searchParams.set('terminal',value);openTerminal(u.href);return true}
    case 'terminal-pin':if(!win._toolboxTerminalWindow||typeof value!=='boolean')throw Error(t('仅能置顶终端小窗'));win.setAlwaysOnTop(value);return win.isAlwaysOnTop();
    case 'terminal-clipboard-read':{if(!['/servers.html','/docker.html'].includes(new URL(event.senderFrame.url).pathname)||!clipboard)throw Error(t('仅限终端页面读取剪贴板'));const text=clipboard.readText();if(text.length>128*1024)throw Error(t('剪贴板文字过长，请分批粘贴'));return text}
    case 'terminal-clipboard-write':if(!['/servers.html','/docker.html'].includes(new URL(event.senderFrame.url).pathname)||!clipboard||typeof value!=='string'||value.length>2*1024*1024)throw Error(t('复制内容无效或过长'));clipboard.writeText(value);return true;
    case 'terminal-focus':if(typeof value!=='boolean')throw Error(t('终端焦点无效'));win._toolboxTerminalFocused=value;return true;
    case 'workspace':{const clean=cleanWorkspace(value);workspace.set(win,clean);scheduleSave();return true}
    case 'workspace-get':return settings.restoreWorkspace?workspace.get(win)||{}:{};
    case 'file-drag':{
     const address=event.senderFrame.url,url=new URL(address);
     if(!startFileDrag||url.pathname!=='/files/'||url.searchParams.has('desktop-media'))throw Error(t('请从 Windows 本机资源管理器拖出文件'));
     if(fileDragBusy)throw Error(t('正在拖放文件，请先完成当前操作'));
     const valid=item=>item&&typeof item.Path==='string'&&item.Path.length<=32768&&path.isAbsolute(item.Path)&&!/[\x00-\x1f]/.test(item.Path)&&typeof item.Version==='string'&&/^[a-f0-9]{48}$/.test(item.Version);
     if(!Array.isArray(value)||!value.length||value.length>1000||!value.every(valid))throw Error(t('文件选择无效，请刷新目录后重新选择'));
     fileDragBusy=true;
     try{
      const files=await request('/api/desktop-client',{Action:'file-drag-paths',Items:value.map(({Path,Version})=>({Path,Version}))});
      if(win.isDestroyed()||event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==address)return false;
      if(!Array.isArray(files)||files.length!==value.length||!files.every(file=>typeof file==='string'&&path.isAbsolute(file)))throw Error(t('无法读取所选文件'));
      startFileDrag(win.webContents,files);
      return true;
     }finally{fileDragBusy=false}
    }
    case 'drop-paths':{
     if(!Array.isArray(value)||!value.length||value.length>1000)throw Error(t('请拖入文件或文件夹（单次最多 1000 项）'));
     const items=[];
     for(const p of value){if(typeof p!=='string'||!path.isAbsolute(p)||p.length>32768||/[\x00-\x1f]/.test(p))throw Error(t('拖入路径无效'));const st=await fs.promises.stat(p);if(!st.isDirectory()&&!st.isFile())throw Error(t('仅支持普通文件和目录'));items.push({Path:p,Name:path.basename(p),Dir:st.isDirectory()})}
     return items;
    }
    default:throw Error(t('桌面操作无效'));
   }
  });
 }
 return{
  get settings(){return settings},saveSettings,progress,command,
  attach(win){
   const captionState=full=>command(win,{action:'window-fullscreen',full});
   win.on('enter-full-screen',()=>captionState(true));
   win.on('leave-full-screen',()=>captionState(false));
   win.webContents.on('did-finish-load',()=>{
    win.webContents.setZoomFactor?.(settings.zoom/100);
    if(win.isFullScreen?.())captionState(true);
    scheduleSave();
   });
   win.on('focus',()=>{if(route(win.webContents.getURL(),launch().origin)){lastFocused=win;scheduleSave()}});
   win.on('move',scheduleSave);win.on('resize',scheduleSave);win.on('closed',()=>{if(lastFocused===win)lastFocused=null;if(!frozen)scheduleSave()});
   const background=()=>{command(win,{action:'background',saving:settings.backgroundSaving});try{snapshot()}catch{}};
   win.on('hide',background);win.on('minimize',background);
   win.on('show',()=>command(win,{action:'foreground'}));win.on('restore',()=>command(win,{action:'foreground'}));
   win.webContents.on('found-in-page',(_event,result)=>{const pending=finds.get(win);if(pending&&result.requestId===pending.id)command(win,{action:'find-result',revision:pending.revision,matches:result.matches,activeMatchOrdinal:result.activeMatchOrdinal})});
  },
  bounds(state){return policy.displayBounds(state,screen.getAllDisplays?.().map(d=>d.workArea)||[screen.getPrimaryDisplay().workArea])},
  restoreEntries(){if(!settings.restoreWorkspace||!Array.isArray(saved))return[];if(new URL(launch().url).pathname!=='/'||new URL(launch().url).searchParams.has('tool')||new URL(launch().url).hash)return[];const entries=saved.slice(0,32).flatMap(e=>{try{if(!e||typeof e.pathname!=='string')return[];const url=new URL(e.pathname,launch().url);if(!policy.trustedPage(url.href,launch().origin)||url.search||url.hash)return[];url.searchParams.set('session',new URL(launch().url).searchParams.get('session'));if(toolNames[e.tool])url.searchParams.set('tool',e.tool);return[{url:url.href,active:e.active===true,bounds:e.bounds&&typeof e.bounds==='object'?e.bounds:{},state:cleanWorkspace(e.state)}]}catch{return[]}});return settings.restoreWindows?entries:[entries.find(e=>e.active)||entries[0]].filter(Boolean)},
  seed(win,state){workspace.set(win,cleanWorkspace(state))},
  async captureAll(){
   if(!settings.restoreWorkspace)return;
   await Promise.all(windows().map(async win=>{if(!policy.trustedPage(win.webContents.getURL(),launch().origin)||!win.webContents.executeJavaScript)return;let timeout;try{const state=await Promise.race([win.webContents.executeJavaScript('window.toolboxDesktopWorkspace ? window.toolboxDesktopWorkspace.capture() : null'),new Promise(resolve=>{timeout=setTimeout(()=>resolve(null),1500)})]);if(state&&!win.isDestroyed())workspace.set(win,cleanWorkspace(state))}catch{}finally{clearTimeout(timeout)}}));
  },
  freeze(){try{snapshot()}catch{}frozen=true;clearTimeout(timer)},
  unfreeze(){frozen=false},
  start(){return ipcMain?poll():Promise.resolve()},
  stop(){stopped=true;clearTimeout(timer);clearTimeout(pollTimer);for(const notice of notes)notice.close();notes.clear()}
 };
}
module.exports={defaults,sanitizeSettings,cleanWorkspace,route,createExperience};
