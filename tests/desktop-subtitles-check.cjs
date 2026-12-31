'use strict';
// Local audio is substituted at the authenticated request boundary.
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {EventEmitter}=require('node:events');
const policy=require('../desktop-client/policy.cjs');
const source=fs.readFileSync('desktop-client/main.cjs','utf8');
const preload=fs.readFileSync('desktop-client/preload.cjs','utf8');
const table=fs.readFileSync('cmd/hamster-toolbox/native_locales.tsv','utf8');
const token='b'.repeat(48),origin='http://127.0.0.1:3456',url=origin+'/?session='+token;
const app={setPath(){},enableSandbox(){},requestSingleInstanceLock:()=>false,quit(){}};
const context={URL,Buffer,__dirname:path.resolve('desktop-client'),process:{argv:['--toolbox-url='+url,'--toolbox-profile='+path.resolve('fixture')]},
 require:key=>key==='electron'?{app}:key==='./policy.cjs'?policy:require(key)};
vm.runInNewContext(source,context);
assert.match(source,/route==='\/api\/desktop-subtitles'&&\{'X-Hamster-Desktop':'subtitles'\}/);
const tick=()=>new Promise(r=>setImmediate(r));
const event=win=>({sender:win.webContents,senderFrame:win.webContents.mainFrame});
const frame=url=>Object.assign(new EventEmitter(),{mainFrame:{url},setWindowOpenHandler(fn){this.popup=fn},
 send(channel,model){assert.equal(channel,'hamster:subtitles-view');this.model=model}});
const host={webContents:frame(url),isDestroyed:()=>false,getBounds:()=>({x:1920,y:0,width:1160,height:860})};
const ipcMain=new EventEmitter(),handlers={},calls=[],windows=[],pending=new Map();
ipcMain.handle=(key,fn)=>{handlers[key]=fn};
class Window extends EventEmitter {
 constructor(options){
  super();this.options=options;this.rect={x:options.x,y:options.y,width:options.width,height:options.height};
  this.webContents=frame('about:blank');this.isDead=false;windows.push(this);
 }
 static fromWebContents(sender){return sender===host.webContents?host:windows.find(win=>win.webContents===sender)}
 getBounds(){return this.rect}
 setBounds(b){this.rect=b}
 setSize(width,height){this.rect={...this.rect,width,height}}
 isDestroyed(){return this.isDead}
 close(){this.destroy()}
 destroy(){if(this.isDead)return;this.isDead=true;this.emit('closed')}
 setAlwaysOnTop(flag){this.pinned=flag}
 setIgnoreMouseEvents(flag){this.passthrough=flag}
 setFocusable(flag){this.focusable=flag}
 async loadURL(url){
  assert(url.startsWith('data:text/html'));assert(!url.includes(token));
  this.webContents.mainFrame.url=url;
  ipcMain.emit('hamster:subtitles-action',event(this),'ready');
 }
 showInactive(){this.shown=true}
}
let next=0,actionHook=null,allow=true;
const timers={setTimeout(fn,delay){pending.set(++next,{fn,delay});return next},clearTimeout(id){pending.delete(id)}};
const language=policy.createLocale(table,'en');
const state={ID:'mock-id',Main:'Test',Secondary:'原文',Running:true,View:{Position:'top'},Status:'listening'};
async function request(route,body,address){
 assert.equal(route,'/api/desktop-subtitles');assert.equal(address,url);calls.push(body.Action);
 if(body.Action==='start')assert.equal(body.DeviceID,'output');else assert.equal(body.ID,state.ID);
 if(actionHook)return actionHook(body.Action);
 if(body.Action==='pause')state.Status='paused';
 if(body.Action==='resume')state.Status='listening';
 return {...state};
}
const controller=context.createDesktopSubtitles({ipcMain,BrowserWindow:Window,request,screen:{getDisplayMatching:()=>({workArea:{x:1920,y:0,width:1440,height:900}})},
 launch:()=>({url,origin}),t:language.text,updateLanguage:language.select,canOpen:w=>allow&&w===host,
 focus:win=>{win.focused=true},timers});
const open=(e=event(host))=>handlers['hamster:open-desktop-subtitles'](e,'output','Test speakers');
const action=(w,name,value)=>ipcMain.emit('hamster:subtitles-action',event(w),name,value);
async function poll(delay=250){
 assert.equal(pending.size,1,'expected exactly one pending poll');
 const [[id,timer]]=[...pending];
 assert.equal(timer.delay,delay,'poll interval must track the last status');
 const index=calls.length;
 pending.delete(id);timer.fn();await tick();
 assert.equal(calls[index],'poll');
}
(async()=>{
 assert.deepEqual(calls,[]);
 assert.equal(await open({...event(host),senderFrame:{url}}),false);
 for(const bad of [origin+'/files/?session=bad',url.replace('127.0.0.1','localhost'),origin+'/files/api/video?session='+token]){
  host.webContents.mainFrame.url=bad;assert.equal(await open(),false);
 }
 host.webContents.mainFrame.url=url;
 allow=false;assert.equal(await open(),false);allow=true;assert.deepEqual(calls,[]);
 const [a,b]=await Promise.all([open(),open()]);
 assert(a&&b);assert.equal(windows.length,1);assert.deepEqual(calls,['start']);
 const w=windows[0],view=()=>w.webContents.model;
 assert(w.shown&&w.pinned&&view().recording&&w.options.transparent&&!w.options.frame);
 assert.equal(w.rect.y,40);assert(w.rect.x>=1920);
 assert.equal(w.options.webPreferences.sandbox,true);assert.equal(w.options.webPreferences.nodeIntegration,false);
 assert.equal(w.webContents.popup().action,'deny');
 assert(!JSON.stringify(view()).includes(state.ID));assert(!JSON.stringify(view()).includes(token));
 action(host,'close');assert.equal(w.isDestroyed(),false);
 action(w,'resize',{width:800,height:202});assert.equal(w.rect.width,800);
 action(w,'lock');assert(w.passthrough&&!w.focusable&&view().locked);
 action(w,'toggle');assert.deepEqual(calls,['start']);
 assert(await open());assert(!w.passthrough&&w.focusable&&w.focused&&!view().locked);
 const initial=view();
 await poll();assert.equal(view(),initial,'unchanged snapshots must not resend the overlay model');
 state.Status='recognizing';await poll();
 state.Status='translating';await poll(110);
 assert.equal(view(),initial,'phase changes behind a caption do not need IPC');
 state.Main='Translated';await poll(110);
 assert.equal(view().main,'Translated');
 const translated=view();
 await poll(110);assert.equal(view(),translated,'inference polling must also deduplicate IPC');
 let late;
 actionHook=op=>{assert.equal(op,'poll');return new Promise(resolve=>late=resolve)};
 await poll(110);
 assert.equal(pending.size,0,'do not stack polls while waiting on the backend');
 actionHook=null;
 action(w,'toggle');await tick();assert(view().paused&&!view().recording);
 const paused=view();
 late({...state,Status:'recognizing',Main:'Late result'});await tick();
 assert.equal(view(),paused,'a late poll cannot overwrite a newer pause');
 await poll(1000);assert.equal(view(),paused,'paused lease renewal should not redraw');
 action(w,'toggle');await tick();assert(view().recording);
 const live=new Set();
 for(const lang of table.split(/\r?\n/)[0].split('\t')){
  state.UILanguage=lang;await poll();live.add(view().live);assert(view().unlock&&view().source==='Test speakers');
 }
 assert.equal(live.size,8);
 action(w,'lock');state.Error='device';await poll();
 assert(view().failed&&!view().recording&&!view().locked);assert.equal(calls.at(-1),'stop');
 action(w,'close');assert(!controller.active());assert.equal(pending.size,0);
 delete state.Error;
 assert(await open());
 const expired=windows.at(-1);
 action(expired,'lock');
 actionHook=op=>op==='poll'?{Status:'error',Error:'expired',Running:false}:{};
 await poll();
 assert(expired.webContents.model.failed&&!expired.webContents.model.recording&&!expired.passthrough);
 assert.equal(expired.webContents.model.main,'');
 assert.equal(pending.size,0,'an expired lease cannot be renewed');
 assert.equal(calls.at(-1),'stop');
 expired.close();
 let finish;
 actionHook=action=>action==='start'?new Promise(r=>finish=r):{};
 const opening=open();await tick();
 windows.at(-1).close();finish({...state});assert.equal(await opening,false);
 assert.deepEqual(calls.slice(-2),['start','stop'],'closed during start must release the returned session');
 actionHook=null;assert(await open());
 windows.at(-1).webContents.emit('render-process-gone');
 assert(!controller.active());assert.equal(calls.at(-1),'stop');assert.equal(pending.size,0);
 assert(await open());await controller.shutdown();
 assert.equal(calls.at(-1),'stop');assert(!controller.active());assert.equal(pending.size,0);
 const api={},invoke=[];
 const loadBridge=platform=>vm.runInNewContext(preload,{process:{isMainFrame:true,platform},require:()=>({
  contextBridge:{exposeInMainWorld:(key,v)=>api[key]=v},
  ipcRenderer:{sendSync:()=>({}),invoke:(...args)=>{invoke.push(args);return Promise.resolve(true)}}
 })});
 for(const platform of ['linux','darwin']){
  loadBridge(platform);
  assert(!('openDesktopSubtitles' in api.hamsterDesktop));
 }
 loadBridge('win32');
 assert(await api.hamsterDesktop.openDesktopSubtitles('foo','Speakers'));
 assert.deepEqual(invoke,[['hamster:open-desktop-subtitles','foo','Speakers']]);
 console.log('PASS desktop captions: isolated overlay, trusted local host, explicit start, single window, adaptive polling, IPC deduplication, pause races, lock, re-entry, locale, device loss, lease expiry, close and crash cleanup');
})().catch(error=>{console.error(error);process.exitCode=1});
