const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),{EventEmitter}=require('node:events'),policy=require('../desktop-client/policy.cjs');
const tick=()=>new Promise(r=>setImmediate(r));
async function harness(backendTray=false,options={}){let updatePoll,now=10000,canExit=true,ready,choice=2,discard=0,quit=0,browserError=false;const windows=[],trays=[],calls=[],messages=[],failures=new Map(options.failures||[]),intervals=new Map();const app=new EventEmitter();Object.assign(app,{setPath(){},commandLine:{appendSwitch(){}},enableSandbox(){},requestSingleInstanceLock:()=>true,whenReady:()=>new Promise(r=>ready=r),quit(){quit++;app.emit('before-quit')},exit(){}});const session=new EventEmitter();session.setPermissionRequestHandler=()=>{};session.setPermissionCheckHandler=()=>{};
class W extends EventEmitter{constructor(){super();this.webContents=new EventEmitter();Object.assign(this.webContents,{getURL:()=>this.url,setWindowOpenHandler(){},isLoadingMainFrame:()=>!!this.loading,send:(channel,value)=>{(this.commands??=[]).push({channel,value})}});windows.push(this);app.emit('web-contents-created',{},this.webContents)}loadURL(u){this.url=u;return Promise.resolve()}isDestroyed(){return !!this.dead}isVisible(){return !this.hidden}isMinimized(){return false}show(){this.hidden=false}focus(){}hide(){this.hidden=true}maximize(){}getNormalBounds(){return{width:800,height:600}}isMaximized(){return false}close(){const event={blocked:false,preventDefault(){this.blocked=true}};this.emit('close',event);if(event.blocked)return;if(this.dirty){let allowed=false;this.webContents.emit('will-prevent-unload',{preventDefault(){allowed=true}});if(!allowed)return}this.dead=true;this.emit('closed');if(!W.getAllWindows().length)app.emit('window-all-closed')}static getAllWindows(){return windows.filter(w=>!w.dead)}static fromWebContents(c){return windows.find(w=>w.webContents===c)}}
class T extends EventEmitter{constructor(){super();if(options.trayFailure)throw Error("tray unavailable");trays.push(this)}setToolTip(){}setContextMenu(menu){this.menu=menu}destroy(){this.destroyed=true}}
const electron={app,BrowserWindow:W,Tray:T,Menu:{setApplicationMenu(){},buildFromTemplate:x=>x},screen:{getPrimaryDisplay:()=>({workArea:{width:1280,height:900}})},session:{defaultSession:session},shell:{openExternal:async()=>{}},dialog:{showErrorBox(){},showMessageBoxSync:()=>discard,showMessageBox:async(...args)=>{messages.push(args.at(-1));return{response:choice}}}};
const trayOwned=options.trayOwned!==false;const http={request(url,options,cb){assert.equal(url.hostname,'127.0.0.1');assert.equal(options.headers['X-Toolbox-Token'],'a'.repeat(48));const req=new EventEmitter();req.setTimeout=()=>{};req.end=body=>{const action=JSON.parse(body).Action;calls.push(action);if(failures.has(action)){queueMicrotask(()=>req.emit('error',Object.assign(Error('connect '+failures.get(action)+' 127.0.0.1:1234'),{code:failures.get(action)})));return}const res=new EventEmitter();res.setEncoding=()=>{};res.statusCode=action==='exit'&&!canExit||action==='browser'&&browserError?400:200;cb(res);queueMicrotask(()=>{res.emit('data',action==='tray-claim'?JSON.stringify({Owned:trayOwned}):action==='exit-check'?JSON.stringify({CanExit:canExit}):action==='reserve-update'?JSON.stringify({Lease:'reserved'}):res.statusCode===200?'{}':'任务仍在执行');res.emit('end')})};return req}};
vm.runInNewContext(fs.readFileSync('desktop-client/main.cjs','utf8'),{require:n=>n==='electron'?electron:n==='node:http'?http:n==='./media.cjs'?require('../desktop-client/media.cjs'):n==='./experience.cjs'?{createExperience(opts){updatePoll=opts.onUpdatePoll;return require('../desktop-client/experience.cjs').createExperience(opts)}}:n==='./policy.cjs'?policy:n==='node:fs'?{readFileSync:name=>name.endsWith('native_locales.tsv')?fs.readFileSync('cmd/hamster-toolbox/native_locales.tsv','utf8'):name.endsWith('workspace.json')?JSON.stringify(options.workspace||[]):name.endsWith('desktop-settings.json')?JSON.stringify({closeAction:options.closeAction||'ask'}):'{}',mkdirSync(){},writeFileSync(){}}:require(n),process:{argv:['--toolbox-url='+(options.address||'http://127.0.0.1:1234/?session='+'a'.repeat(48)),'--toolbox-profile='+require('node:path').resolve('synthetic'),...(backendTray?['--toolbox-tray']:[]),...(options.language?['--toolbox-language='+options.language]:[])]},setTimeout,clearTimeout,Date:{now:()=>now},setInterval:fn=>{const key={unref(){}};intervals.set(key,fn);return key},clearInterval:key=>intervals.delete(key),__dirname:'E:\\client',WeakMap,WeakSet,Map,URL,Boolean,Buffer});ready();await tick();return{app,windows,trays,calls,messages,intervals,poll:async(intent,advance=0)=>{now+=advance;updatePoll(intent);await tick();await tick()},setFailure:(action,code)=>code?failures.set(action,code):failures.delete(action),setBrowserFailure:v=>browserError=v,setChoice:n=>choice=n,setBusy:v=>canExit=!v,setDiscard:n=>discard=n,get quit(){return quit}}}
(async()=>{
// A scheduled install must wait for both the backend and each renderer.
{
 const u=await harness(true),win=u.windows[0];let safe=false;
 win.webContents.executeJavaScript=async()=>safe;
 u.setBusy(true);await u.poll('scheduled');assert(!win.dead);assert(!u.calls.includes('reserve-update'));
 u.setBusy(false);await u.poll('scheduled');assert(!win.dead);assert(!u.messages.length);
 safe=true;win._toolboxDownloads=new Map([['ongoing',{}]]);await u.poll('scheduled');assert(!win.dead);
 win._toolboxDownloads.clear();win.dirty=true;await u.poll('scheduled');assert(!win.dead);assert(u.calls.includes('cancel-update-exit'));assert(!u.calls.includes('exit'));
 win.dirty=false;await u.poll('scheduled');assert.equal(u.quit,1);assert(u.calls.includes('exit'));
}
{
 const u=await harness(true),win=u.windows[0];win.webContents.executeJavaScript=async()=>true;
 await u.poll('idle');await u.poll('idle',61000);assert(!win.dead,'never replace a visible window');
 win.hide();await u.poll('idle');await u.poll('idle',59000);assert(!win.dead);
 win.show();await u.poll('idle',1000);win.hide();await u.poll('idle',1000);assert(!win.dead);
 await u.poll('idle',60100);assert.equal(u.quit,1);
}
// Closing a detached workspace must never act on the primary window or stop
// the backend. Its own beforeunload can still veto the close.
for(const closeAction of ['ask','tray','exit']){
 const h=await harness(false,{closeAction});
 const parent=h.windows[0],child=new parent.constructor();
 child.url=parent.url.replace('/?','/files/?');
 parent.webContents.emit('did-create-window',child,{url:child.url});
 assert(child._toolboxWorkspaceWindow);
 h.setChoice(1);child.dirty=true;h.setDiscard(0);child.close();await tick();
 assert(!child.dead);h.setDiscard(1);child.close();await tick();
 assert(child.dead&&!parent.dead&&!parent.hidden);assert.equal(h.quit,0);
 assert(!h.calls.includes('exit')&&!h.calls.includes('background'));assert.equal(h.messages.length,0);
 h.app.emit('before-quit');
}
// Switching languages must preserve tray routing, close choices and unsaved data.
const localized=await harness(true,{language:'ko'});
assert.equal(localized.trays[0].menu[0].label,'도구 상자 열기');
const storedProfile=require('node:path').resolve('synthetic');
localized.app.emit('second-instance',{},['--toolbox-url='+localized.windows[0].url,'--toolbox-profile='+storedProfile,'--toolbox-tray','--toolbox-language=en']);
assert.equal(localized.trays[0].menu[0].label,'Open Toolbox');
localized.windows[0].close();await tick();
assert.equal(localized.messages.at(-1).message,'What should happen when you close the window?');
assert.deepEqual([...localized.messages.at(-1).buttons],['Minimize to tray','Quit Toolbox','Cancel']);
assert(!localized.windows[0].dead);
localized.app.emit('before-quit');
let h=await harness();h.setChoice(0);h.windows[0].dirty=true;h.windows[0].close();await tick();assert(h.windows[0].hidden);assert(!h.windows[0].dead);assert.equal(h.trays.length,1);assert.equal(h.quit,0);assert.deepEqual(h.calls,['background']);h.trays[0].emit('click');assert(!h.windows[0].hidden);
h.setChoice(2);h.windows[0].close();await tick();assert(!h.windows[0].hidden);assert(!h.windows[0].dead);
h.setBusy(true);h.setChoice(1);h.windows[0].close();await tick();await tick();assert(!h.windows[0].dead);assert.equal(h.quit,0);assert(!h.calls.includes('exit'));
h.setBusy(false);h.setDiscard(0);h.windows[0].close();await tick();await tick();assert(!h.windows[0].dead);assert(!h.calls.includes('exit'),'cancelled draft must not stop service');
h.setDiscard(1);h.windows[0].close();await tick();await tick();assert(h.windows[0].dead);assert(h.calls.includes('exit'));assert.equal(h.quit,1);assert(h.trays[0].destroyed);
// Both explicit browser launch and workspace shortcuts leave existing drafts intact.
h=await harness();h.setChoice(0);const original=h.windows[0];original.dirty=true;original.close();await tick();const menu=h.trays[0].menu,entry=label=>menu.find(item=>item.label===label);assert.deepEqual(Array.from(menu).filter(item=>item.label).map(item=>item.label),['打开工具箱','在浏览器中打开','资源管理器','私密笔记','计划任务','通用设置','退出工具箱']);
for(const [label,route]of [['资源管理器','/files/'],['私密笔记','/notes/'],['计划任务','/schedules.html']]){entry(label).click();assert.equal(new URL(h.windows.at(-1).url).pathname,route);assert.equal(new URL(h.windows.at(-1).url).searchParams.get('session'),'a'.repeat(48));assert(original.dirty&&!original.dead);}
const count=h.windows.length;entry('在浏览器中打开').click();await tick();assert(h.calls.includes('browser'));assert(!h.calls.includes('mode'),'browser launch must not change the default');assert.equal(h.windows.length,count);h.setBrowserFailure(true);entry('在浏览器中打开').click();await tick();assert(h.messages.some(message=>message.message.includes('无法在浏览器中打开')));h.setBrowserFailure(false);
entry('打开工具箱').click();assert.equal(h.windows.length,count,'existing toolbox window is reused');assert(!original.hidden);original.loading=true;entry('通用设置').click();assert(!original.commands?.some(item=>item.value.action==='settings'),'settings wait for scripts to load');original.loading=false;original.webContents.emit('did-finish-load');assert(original.commands.some(item=>item.value.action==='settings'));assert.equal(h.windows.length,count);assert(original.dirty&&!original.dead);for(const win of h.windows)win.dead=true;
h=await harness(false,{address:'http://127.0.0.1:1234/?session='+'a'.repeat(48)+'#settings',workspace:[{pathname:'/notes/',state:{},bounds:{}}]});assert.equal(h.windows.length,1,'cold settings launch must not restore an extra notes window');assert.equal(new URL(h.windows[0].url).hash,'#settings');for(const win of h.windows)win.dead=true;
h=await harness(false,{address:'http://127.0.0.1:1234/files/?session='+'a'.repeat(48),workspace:[{pathname:'/notes/',state:{},bounds:{}}]});assert.equal(h.windows.length,1);assert.equal(new URL(h.windows[0].url).pathname,'/files/');for(const win of h.windows)win.dead=true;
h=await harness(true);h.setChoice(0);h.windows[0].close();await tick();assert(h.windows[0].hidden);assert.equal(h.trays.length,1,'installed desktop must use the same Electron menu');assert(!h.trays[0].destroyed);assert(h.calls.includes('tray-claim'));assert.equal(h.intervals.size,1);assert.equal(h.quit,0);
// Failed creation/ownership leaves the native fallback in control.
for(const options of [{trayFailure:true},{trayOwned:false},{failures:[['tray-claim','ETIMEDOUT']]}]){h=await harness(true,options);h.setChoice(0);h.windows[0].close();await tick();await tick();assert(h.trays.every(t=>t.destroyed),JSON.stringify({options,calls:h.calls,trays:h.trays.map(t=>t.destroyed)}));assert(h.windows[0].hidden,'native fallback must keep background mode available');assert.equal(h.intervals.size,0);}
// A broken heartbeat releases the lease and brings back the window safely.
h=await harness(true);h.setChoice(0);h.windows[0].close();await tick();assert(h.windows[0].hidden);h.setFailure('tray-claim','ETIMEDOUT');[...h.intervals.values()][0]();await tick();await tick();assert(h.trays[0].destroyed);assert(h.calls.includes('tray-release'));assert(!h.windows[0].hidden);assert.equal(h.intervals.size,0);
// A stopped console means there is no service to approve desktop shutdown.
for(const backendTray of [false,true]){
 h=await harness(backendTray);h.setFailure('exit-check','ECONNREFUSED');h.setChoice(1);h.windows[0].close();await tick();await tick();
 assert(h.windows[0].dead);assert.equal(h.quit,1);assert(!h.calls.includes('exit'),'offline exit must not require a stopped service');assert(!h.messages.some(m=>m.message.includes('ECONNREFUSED')));
}
// Dirty editors still get the normal discard/cancel protection during offline exit.
h=await harness();h.setFailure('exit-check','ECONNREFUSED');h.setChoice(1);h.windows[0].dirty=true;h.setDiscard(0);h.windows[0].close();await tick();await tick();assert(!h.windows[0].dead);assert.equal(h.quit,0);
h.setDiscard(1);h.windows[0].close();await tick();await tick();assert(h.windows[0].dead);assert.equal(h.quit,1);
// Losing the service between the check and the exit request is also safe.
h=await harness();h.setFailure('exit','ECONNREFUSED');h.setChoice(1);h.windows[0].close();await tick();await tick();assert(h.windows[0].dead);assert.equal(h.quit,1);assert.equal(h.windows.length,1,'a failed final handshake must not recreate a broken window');
// The remembered tray choice must explain a stopped service and allow local exit.
for(const backendTray of [false,true]){
 h=await harness(backendTray,{closeAction:'tray'});h.setFailure('background','ECONNREFUSED');h.setFailure('exit-check','ECONNREFUSED');h.setChoice(1);h.windows[0].close();h.windows[0].close();await tick();await tick();
 assert(!h.windows[0].dead&&!h.windows[0].hidden);assert.equal(h.messages.length,1,'repeat close must not stack disconnected prompts');assert(h.messages[0].message.includes('后台服务已停止'));assert(!h.messages.some(m=>m.message.includes('无法创建系统托盘')));
 h.setChoice(0);h.windows[0].close();await tick();await tick();await tick();assert(h.windows[0].dead);assert.equal(h.quit,1);
}
// A connection timeout does not prove the service stopped; never bypass the exit guard.
h=await harness(false,{closeAction:'exit'});h.setFailure('exit-check','ETIMEDOUT');h.windows[0].close();await tick();await tick();assert(!h.windows[0].dead);assert.equal(h.quit,0);assert(!h.calls.includes('exit'));
// Multiple desktop windows all close, with no fallback tray left behind.
h=await harness();h.setChoice(0);h.windows[0].close();await tick();h.trays[0].menu.find(m=>m.label==='资源管理器').click();h.setChoice(1);h.setFailure('exit-check','ECONNREFUSED');h.windows[0].close();await tick();await tick();assert(h.windows.every(w=>w.dead));assert.equal(h.quit,1);assert(h.trays[0].destroyed);
console.log('PASS desktop close choice: console fallback tray/restore, installed tray handoff/lease failure recovery, cancel, busy exit refusal, draft cancellation, confirmed backend shutdown, offline exit, disconnect race, offline draft protection and tray cleanup');})().catch(e=>{console.error(e);process.exit(1)});
