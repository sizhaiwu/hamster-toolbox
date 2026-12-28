'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const {createExperience,cleanWorkspace,sanitizeSettings}=require('../desktop-client/experience.cjs'),policy=require('../desktop-client/policy.cjs');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'hamster-desktop-experience-'));
const token='b'.repeat(48),origin='http://127.0.0.1:1234',launch={url:origin+'/?session='+token,origin},windows=[],notices=[],opened=[],handlers=new Map(),events=new Map(),timed=new Map();let timerID=0,state={Tasks:[],Completed:[]},sound=false,backendFailure=false,writeFailure=false;
class Window extends EventEmitter{
 constructor(url){super();this.url=url;this.visible=false;this.focused=false;this.bounds={x:1400,y:100,width:900,height:700};this.webContents=new EventEmitter();Object.assign(this.webContents,{mainFrame:{url},getURL:()=>this.url,send:(channel,value)=>{(this.messages??=[]).push({channel,value})},setZoomFactor:n=>this.zoom=n,findInPage:(text,options)=>{this.found={text,options};return this.findRequest=(this.findRequest||0)+1},stopFindInPage:()=>this.stoppedFind=true});windows.push(this)}
 isDestroyed(){return !!this.dead}getNormalBounds(){return this.bounds}isMaximized(){return false}setProgressBar(n){this.progress=n}isVisible(){return this.visible}isMinimized(){return false}isFocused(){return this.focused}
 static getAllWindows(){return windows.filter(w=>!w.dead)}static fromWebContents(contents){return windows.find(w=>w.webContents===contents)}
}
class Notice extends EventEmitter{constructor(options){super();this.options=options;notices.push(this)}show(){this.shown=true}close(){this.closed=true}static isSupported(){return true}}
const ipcMain={handle:(name,handler)=>handlers.set(name,handler),on:(name,handler)=>events.set(name,handler)};
const timers={setTimeout(fn,ms){timed.set(++timerID,{fn,ms});return timerID},clearTimeout(id){timed.delete(id)}};
const clientFS={...fs,writeFileSync(...args){if(writeFailure)throw Error('disk full');return fs.writeFileSync(...args)}};
const options={BrowserWindow:Window,ipcMain,Notification:Notice,screen:{getAllDisplays:()=>[{workArea:{x:0,y:0,width:1280,height:900}},{workArea:{x:1280,y:0,width:1920,height:1080}}]},fs:clientFS,profile:root,launch:()=>launch,open:url=>opened.push(url),openTerminal:url=>opened.push(url),clipboard:{readText:()=> 'synthetic clipboard',writeText:value=>events.set('clipboard',value)},startFileDrag:(contents,paths)=>events.set('native-drag',{contents,paths}),timers,request:async(route,body)=>{if(backendFailure)throw Error('offline');if(route==='/api/desktop-client'){assert.equal(body.Action,'file-drag-paths');return body.Items.map(item=>item.Path)}return route==='/api/settings'?{TaskSound:sound}:state}};
let experience;
const event=w=>({sender:w.webContents,senderFrame:w.webContents.mainFrame});
const call=(w,action,value)=>handlers.get('hamster:desktop')(event(w),action,value);
async function main(){
 assert.deepEqual(sanitizeSettings({zoom:999,closeAction:'bad'}),{closeAction:'ask',zoom:100,restoreWorkspace:true,restoreWindows:false,notifications:true,backgroundSaving:true});
 assert(policy.trustedPage(origin+'/files/',origin));assert(!policy.trustedPage(origin+'/files/raw?path=x.html',origin));assert(!policy.trustedPage('https://evil.example/',origin));
 assert.deepEqual(policy.displayBounds({x:9999,y:-9999,width:900,height:700},[{x:0,y:0,width:1280,height:900}]),{width:900,height:700,x:380,y:0});
 assert.deepEqual(policy.displayBounds({x:-1300,y:90,width:800,height:600},[{x:0,y:0,width:1280,height:900},{x:-1920,y:0,width:1920,height:1080}]),{width:800,height:600,x:-1300,y:90});
 let focused;
 options.focus=win=>{focused=win};
 const first=new Window(launch.url),second=new Window(origin+'/files/?session='+token);experience=createExperience(options);experience.attach(first);experience.attach(second);
 await assert.rejects(call(first,'show-toolbox'));
 first.url=launch.url+'&tool=archive';
 await call(second,'show-toolbox');
 assert.equal(focused,first);
 assert.equal(opened.length,0);
 first.url=origin+'/notes/';
 await call(second,'show-toolbox','https://example.invalid');
 assert.equal(opened.pop(),launch.url);
 first.url=launch.url;
 await assert.rejects(call(first,'terminal-window','c'.repeat(48)),/无效/);
 assert.equal(await call(second,'terminal-window','c'.repeat(48)),true);
 assert.equal(opened.pop(),origin+'/servers.html?session='+token+'&terminal='+'c'.repeat(48));
 await call(first,'settings-save',{closeAction:'tray',zoom:125});assert.equal(first.zoom,1.25);assert.equal(second.zoom,1.25);assert.equal(JSON.parse(fs.readFileSync(path.join(root,'desktop-settings.json'))).closeAction,'tray');
 await assert.rejects(call(first,'settings-save',{zoom:999}),/无效/);await assert.rejects(call(first,'settings-save',{shell:'run'}),/无效/);writeFailure=true;await assert.rejects(call(first,'settings-save',{zoom:150}),/disk full/);writeFailure=false;assert.equal(experience.settings.zoom,125);
 const ssh=new Window(origin+'/servers.html?session='+token);experience.attach(ssh);await call(ssh,'terminal-clipboard-write','synthetic selection');assert.equal(events.get('clipboard'),'synthetic selection');assert.equal(await call(ssh,'terminal-clipboard-read'),'synthetic clipboard');await assert.rejects(call(first,'terminal-clipboard-read'),/终端/);await assert.rejects(call(ssh,'terminal-window','bad-id'),/无效/);await call(ssh,'terminal-window','a'.repeat(48));assert(opened.at(-1).includes('terminal='+('a'.repeat(48))));opened.pop();await assert.rejects(call(ssh,'terminal-pin',true),/小窗/);ssh._toolboxTerminalWindow=true;ssh.setAlwaysOnTop=value=>ssh.pinned=value;ssh.isAlwaysOnTop=()=>!!ssh.pinned;assert.equal(await call(ssh,'terminal-pin',true),true);ssh.dead=true;
 const docker=new Window(origin+'/docker.html?session='+token);experience.attach(docker);assert(policy.trustedPage(docker.url,origin));assert.equal(await call(docker,'terminal-clipboard-read'),'synthetic clipboard');await call(docker,'terminal-focus',true);assert(docker._toolboxTerminalFocused);await call(docker,'terminal-focus',false);assert(!docker._toolboxTerminalFocused);docker.dead=true;
 await call(first,'zoom','reset');assert.equal(first.zoom,1);await call(first,'zoom','out');assert.equal(experience.settings.zoom,90);await call(first,'zoom','in');assert.equal(experience.settings.zoom,100);
 const sub={...event(first),senderFrame:{url:first.url}};await assert.rejects(handlers.get('hamster:desktop')(sub,'settings'),/不能/);
 const raw=new Window(origin+'/files/raw?path=test.html');await assert.rejects(call(raw,'settings'),/不能/);raw.dead=true;
 await call(first,'find',{text:'test',forward:false});assert.equal(first.found.text,'test');assert.equal(first.found.options.forward,false);assert.equal(first.found.options.findNext,true);const oldRequest=first.findRequest;await call(first,'find',{text:'test',revision:2});assert.equal(first.found.options.findNext,false);await call(first,'find',{text:'testing',revision:3});assert.equal(first.found.options.findNext,true);const resultCount=()=>first.messages?.filter(m=>m.value.action==='find-result').length||0;const beforeResults=resultCount();first.webContents.emit('found-in-page',{}, {requestId:oldRequest,matches:99});assert.equal(resultCount(),beforeResults);first.webContents.emit('found-in-page',{}, {requestId:first.findRequest,matches:3,activeMatchOrdinal:1});assert.equal(resultCount(),beforeResults+1);assert.equal(first.messages.at(-1).value.revision,3);await call(first,'find-stop');assert(first.stoppedFind);await assert.rejects(call(first,'find',{text:''}),/请输入/);
 const file=path.join(root,'demo.txt');fs.writeFileSync(file,'synthetic');const dropped=await call(first,'drop-paths',[file,root]);assert.equal(dropped[0].Name,'demo.txt');assert.equal(dropped[0].Dir,false);assert.equal(dropped[1].Dir,true);await assert.rejects(call(first,'drop-paths',['relative.txt']),/无效/);
 const drag=[{Path:file,Version:'a'.repeat(48)},{Path:root,Version:'b'.repeat(48)}];
 await assert.rejects(call(first,'file-drag',drag),/本机资源管理器/);
 await assert.rejects(call(second,'file-drag',[{Path:file,Version:''}]),/选择无效/);
 assert.equal(await call(second,'file-drag',drag),true);
 assert.deepEqual(events.get('native-drag'),{contents:second.webContents,paths:[file,root]});
 await assert.rejects(handlers.get('hamster:desktop')({...event(second),senderFrame:{url:second.url}},'file-drag',drag),/不能/);
 const workspace={tabs:{active:'a',tabs:[{id:'a',path:root,root:'',view:'photos',sort:'created',recursive:true}]},editorPaths:[file,file],activeEditorPath:file,editorOpen:true,password:'secret',body:'private note'};
 const cleaned=cleanWorkspace(workspace);assert(!JSON.stringify(cleaned).includes('secret'));assert.equal(cleaned.editorPaths.length,1);assert.equal(cleaned.tabs.tabs[0].view,'photos');assert.equal(cleaned.tabs.tabs[0].sort,'created');assert.equal(cleaned.tabs.tabs[0].recursive,true);experience.seed(second,workspace);
 const bootstrap=event(second);events.get('hamster:desktop-bootstrap')(bootstrap);assert.equal(bootstrap.returnValue.workspace.editorPaths[0],file);
 const bin={id:'bin',bin:true,root:'',path:'',search:'',recursive:false,sort:'name',order:'asc',view:'grid',offset:0,scroll:0};
 const withBin={...workspace,tabs:{active:bin.id,tabs:[...workspace.tabs.tabs,{...bin,items:['private bin name'],selection:['private bin path']}]}};
 const savedTabs=cleanWorkspace(withBin).tabs;
 assert.deepEqual(savedTabs.tabs,[cleaned.tabs.tabs[0],bin]);
 assert.equal(savedTabs.active,bin.id);
 const cleanTabs=tabs=>cleanWorkspace({tabs:{tabs}}).tabs.tabs;
 const homeTab={id:'home',root:'',path:'',group:'pair'};
 assert.deepEqual(cleanTabs([homeTab,{...homeTab,id:'other',path:root}]).map(t=>t.group),['pair','pair']);
 assert.deepEqual(cleanTabs([bin,{...bin,id:'second'}]),[bin]);
 for(const invalid of [{root:'share'},{path:root},{search:'private'},{recursive:true},{offset:1},{scroll:3}]){
  assert.deepEqual(cleanTabs([{...bin,...invalid}]),[],'invalid bin navigation must be rejected');
 }
 assert.deepEqual(cleanTabs([{...bin,view:'details',sort:'DeletedAt',order:'invalid'}]),[bin]);
 await call(second,'workspace',withBin);
 const updatedBootstrap=event(second);events.get('hamster:desktop-bootstrap')(updatedBootstrap);
 assert.equal(updatedBootstrap.returnValue.workspace.editorPaths[0],file,'reload uses current workspace');
 assert.deepEqual(updatedBootstrap.returnValue.workspace.tabs,savedTabs);
 second.webContents.executeJavaScript=async script=>{assert(script.includes('capture()'));return{...withBin,activeEditorPath:file}};
 await experience.captureAll();experience.freeze();
 const persisted=fs.readFileSync(path.join(root,'workspace.json'),'utf8');
 assert(!persisted.includes(token));assert(!persisted.includes('private note'));assert(!persisted.includes('secret'));assert(!persisted.includes('private bin'));
 experience.unfreeze();second.emit('hide');assert(second.messages.some(m=>m.value.action==='background'));second.emit('show');assert(second.messages.some(m=>m.value.action==='foreground'));
 state={Completed:[{TaskID:'old',Tool:'image',Status:'finished',Result:{Success:1}}]};await experience.start();assert.equal(notices.length,0,'old completions must not replay');
 state={Tasks:[{TaskID:'a',Tool:'image',Status:'running',Done:25,Total:100},{TaskID:'b',Tool:'video',Status:'running',Done:0,Total:1,Operation:{PercentKnown:true,Percent:50}}]};await experience.start();assert.equal(first.progress,25.5/101);
 first._toolboxDownloads=new Map([['download',{received:50,total:100}]]);experience.progress(first);assert.equal(first.progress,(50+(25.5/101)*100)/200);first._toolboxDownloads.clear();
 state={Tasks:[{TaskID:'a',Tool:'image',Status:'finished',Result:{Success:100}},{TaskID:'b',Tool:'video',Status:'error',Result:{Failed:1}}]};await experience.start();assert.equal(notices.length,1);assert(notices[0].options.body.includes('2 个任务'));assert.equal(notices[0].options.silent,true);assert.equal(first.progress,-1);await experience.start();assert.equal(notices.length,1,'multiple windows/polls must not duplicate native notices');
 state={Completed:[{TaskID:'fast',Tool:'image',Status:'finished',Result:{Success:1}}]};await experience.start();assert.equal(notices.length,2,'short tasks finishing between polls still notify');notices[1].emit('click');assert.equal(new URL(opened[0]).searchParams.get('tool'),'image');assert.equal(new URL(opened[0]).searchParams.get('session'),token);
 first.visible=first.focused=true;state={Completed:[{TaskID:'foreground',Status:'finished'}]};await experience.start();assert.equal(notices.length,2,'foreground uses page notices');first.visible=first.focused=false;
 await call(first,'settings-save',{notifications:false});state={Completed:[{TaskID:'disabled',Status:'finished'}]};await experience.start();assert.equal(notices.length,2);await call(first,'settings-save',{notifications:true});state={Tasks:[{TaskID:'unknown',Status:'scanning'}]};await experience.start();assert.equal(first.progress,2);backendFailure=true;await experience.start();assert.equal(first.progress,-1);backendFailure=false;
 // Hidden desktop windows must follow a stopped backend through normal guarded exit.
 let offlineExits=0;let failureCode='ECONNREFUSED';const offline=createExperience({...options,onBackendStopped:()=>{offlineExits++},request:async()=>{throw Object.assign(Error('offline'),{code:failureCode})}});
 first.visible=true;await offline.start();assert.equal(offlineExits,0,'visible editors must remain available');first.visible=false;await offline.start();await offline.start();assert.equal(offlineExits,1,'hidden orphan desktop requests one guarded exit');offline.stop();
 failureCode='ETIMEDOUT';const timeout=createExperience({...options,onBackendStopped:()=>{offlineExits++},request:async()=>{throw Object.assign(Error('timeout'),{code:failureCode})}});await timeout.start();assert.equal(offlineExits,1,'timeout must not trigger shutdown');timeout.stop();
 // Legacy multi-window records restore only one window unless explicitly opted in.
 const defaultRestored=createExperience(options);assert.equal(defaultRestored.restoreEntries().length,1);defaultRestored.stop();
 second.emit('focus');await experience.captureAll();experience.freeze();experience.unfreeze();const activeRestored=createExperience(options);const activeEntry=activeRestored.restoreEntries();assert.equal(activeEntry.length,1);assert.equal(new URL(activeEntry[0].url).pathname,'/files/');assert.equal(activeEntry[0].state.editorPaths[0],file);activeRestored.stop();
 assert.deepEqual(activeEntry[0].state.tabs,savedTabs,'restore the active bin without storing its contents');
 experience.saveSettings({restoreWindows:true});
 experience.freeze();experience.stop();const reopened=createExperience({...options,launch:()=>({...launch,url:origin+'/?session='+'c'.repeat(48)})});const entries=reopened.restoreEntries();assert.equal(entries.length,2);assert(entries.every(e=>!e.url.includes(token)));assert.equal(entries[1].state.editorPaths[0],file);assert.equal(reopened.settings.zoom,100);assert.equal(reopened.bounds({x:1400,y:100,width:900,height:700}).x,1400);
 reopened.saveSettings({restoreWorkspace:false});assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'workspace.json'))),[]);assert.deepEqual(reopened.restoreEntries(),[]);reopened.stop();
 fs.writeFileSync(path.join(root,'desktop-settings.json'),'{}');fs.writeFileSync(path.join(root,'workspace.json'),JSON.stringify([{pathname:'http://evil.example/'},{pathname:null},{pathname:'/?session=secret'},{pathname:'/notes/',state:{password:'secret'}}]));const corrupt=createExperience(options);assert.equal(corrupt.restoreEntries().length,1);corrupt.stop();
 fs.writeFileSync(path.join(root,'desktop-settings.json'),'{}');fs.writeFileSync(path.join(root,'workspace.json'),JSON.stringify([{pathname:'/'},...Array.from({length:3},()=>({pathname:'/files/',state:workspace}))]));const legacyFour=createExperience(options);assert.equal(legacyFour.restoreEntries().length,1,'four legacy saved windows must default to one');legacyFour.saveSettings({restoreWindows:true});assert.equal(legacyFour.restoreEntries().length,4,'explicit multi-window restore must preserve workspaces');legacyFour.saveSettings({restoreWindows:false});assert.equal(legacyFour.restoreEntries().length,1);legacyFour.stop();const singleRestart=createExperience(options);assert.equal(singleRestart.restoreEntries().length,1,'single-window setting must survive restart');singleRestart.stop();
 console.log('PASS desktop experience: durable settings, write rollback, multi-display bounds/zoom, restricted main-frame IPC, drop paths, content-free workspace restore, current-token rebinding, aggregate task/download progress, short-task notification deduplication, foreground/silent/disabled notices, background commands and recovery');
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>{experience?.stop();assert(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));assert(path.basename(root).startsWith('hamster-desktop-experience-'));fs.rmSync(root,{recursive:true,force:true})});
