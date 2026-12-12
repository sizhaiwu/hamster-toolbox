const assert=require('node:assert/strict');
const fs=require('node:fs');
const {setup,wait}=require('./explorer-check.cjs');
const ready=async t=>{await wait(()=>t.calls.some(c=>c.route==='list')&&t.$('notice').textContent!=='正在读取目录…','listing ready');await new Promise(resolve=>setTimeout(resolve,20))};
const go=async(t,path)=>{t.$('location').value=path;t.$('go').click();await wait(()=>t.$('location').value===path&&!t.$('newFolder').disabled,'directory ready')};
const change=(t,id,value)=>{t.$(id).value=value;t.$(id).dispatchEvent(new t.w.Event('change'))};
const context=(t,index)=>t.d.querySelectorAll('.entry-open')[index].dispatchEvent(new t.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:100,clientY:120}));
const item=(t,text)=>[...t.$('contextMenu').querySelectorAll('button')].find(b=>b.textContent===text);
(async()=>{
 const store={value:null},t=setup(true,{preferencesStore:store});await ready(t);await go(t,'E:\\demo');
 for(const id of ['back','forward','up','refresh','rename','move','remove','pageSize','sortTrigger','viewerClose','zoomIn','newTab','sidebarToggle'])assert(t.$(id).title,id+' must explain its purpose');
 t.$('sidebarToggle').click();assert(t.d.body.classList.contains('sidebar-collapsed'));assert.equal(t.$('sidebar').inert,true);
 change(t,'pageSize','50');await wait(()=>store.value?.pageSize===50,'page size saved');await ready(t);
 assert.equal(t.calls.filter(c=>c.route==='list').at(-1).body.PageSize,50);
 t.$('sortTrigger').click();t.$('sortOptions').querySelector('[data-order-value=desc]').click();await wait(()=>store.value?.order==='desc','direction saved');await ready(t);
 assert.equal(t.calls.filter(c=>c.route==='list').at(-1).body.Order,'desc');
 const saved=t.w.sessionStorage.getItem('hamster.files.tabs.v1.local');
 context(t,1);assert.equal(t.$('contextMenu').hidden,false);assert(item(t,'下载原文件'));assert(item(t,'重命名'));assert.equal(t.$('nameDialog').open,false);
 item(t,'重命名').click();assert.equal(t.$('nameDialog').open,true);assert.equal(t.$('newName').value,'演示.jpg');t.$('nameCancel').click();
 context(t,1);item(t,'删除…').click();assert.equal(t.$('deleteDialog').open,true);assert.equal(t.$('permanent').checked,false);assert(!t.calls.some(c=>c.route==='mutate'),'menu opens confirmation without deleting');t.$('deleteCancel').click();
 context(t,0);item(t,'在本地文件管理器打开').click();await wait(()=>t.calls.some(c=>c.route==='open-local'&&c.body.Path==='E:\\demo\\相册')&&t.$('notice').textContent.includes('本机系统文件管理器'),'context native folder action');
 context(t,1);t.$('contextMenu').dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert(t.$('contextMenu').hidden);
 const second=t.d.querySelectorAll('.entry-open')[2];second.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}));assert(!t.$('contextMenu').hidden);assert.equal(t.d.activeElement.getAttribute('role'),'menuitem');
 // Right-click on one of multiple selected files keeps the group for safe bulk actions.
 t.$('contextMenu').dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 t.d.querySelectorAll('.entry-open')[1].dispatchEvent(new t.w.MouseEvent('click',{bubbles:true,ctrlKey:true}));context(t,2);
 assert.equal(item(t,'重命名').disabled,true);assert.equal(item(t,'移动到…').disabled,false);assert(t.$('summary').textContent.includes('已选 2'));
 let top;Object.defineProperty(t.w,'scrollY',{value:800,configurable:true});t.w.scrollTo=value=>top=value;t.w.dispatchEvent(new t.w.Event('scroll'));assert.equal(t.$('backTop').hidden,false);t.$('backTop').click();assert.equal(top.top,0);assert(t.$('contextMenu').hidden);
 assert.equal(t.errors.length,0,t.errors.join('\n'));t.dom.window.close();
 const restarted=setup(true,{url:'http://localhost:9999/files/?session=new',preferencesStore:store,workspace:saved});await ready(restarted);assert.equal(restarted.$('pageSize').value,'50');assert.equal(restarted.$('sortOptions').querySelector('[data-order-value=desc]').getAttribute('aria-pressed'),'true');assert(restarted.d.body.classList.contains('sidebar-collapsed'));restarted.dom.window.close();
 const guest=setup(false);await ready(guest);context(guest,1);assert(item(guest,'下载原文件'));assert(!item(guest,'重命名'));assert(!item(guest,'删除…'));assert(!item(guest,'在本地文件管理器打开'));change(guest,'pageSize','100');await ready(guest);assert(!guest.calls.some(c=>c.route==='preferences'));assert.equal(JSON.parse(guest.w.localStorage.getItem('hamster.files.view')).pageSize,100);assert.equal(guest.errors.length,0);guest.dom.window.close();
 const host='\\\\NAS',share=host+'\\团队',wsl='\\\\wsl$\\Ubuntu-22.04',mapped='Z:\\';
 const firstFolder='C:\\项目',secondFolder='C:\\资料';
 let retryDrive=false;
 const places={WSL:[{Name:'Ubuntu-22.04',Path:wsl,Kind:'terminal'}],Mapped:[{Name:'Z: · '+share,Path:mapped,Kind:'drive'}],Saved:[]};
 const windows=setup(true,{requestHook:({route,body})=>{
   if(route==='windows-locations'){
     if(body.Action==='list')return {ok:true,json:async()=>structuredClone(places)};
     if(body.Action==='add'&&body.Path!==host)return {ok:false,status:400,text:async()=> '请输入有效的网络路径'};
     places.Saved=body.Action==='add'?[host]:[];
     return {ok:true,json:async()=>places.Saved};
   }
   if(route==='list'&&body.Path==='')return {ok:true,json:async()=>({Path:'',Parent:'',Entries:[
     {Name:'系统 (C:)',Path:'C:\\',Dir:true,Kind:'drive',Disk:{Total:100,Free:5}},
     {Name:'D:\\',Path:'D:\\',Dir:true,Kind:'drive'},
   ],Total:2})};
   if(route==='list'&&body.DirectoriesOnly&&body.Path==='C:\\'){
     const next=body.Offset>0,Path=next?secondFolder:firstFolder,Name=next?'资料':'项目';
     return {ok:true,json:async()=>({Entries:[{Name,Path,Dir:true}],Total:2})};
   }
   if(route==='list'&&body.DirectoriesOnly&&body.Path===firstFolder)
     return {ok:true,json:async()=>({Entries:[{Name:'归档',Path:firstFolder+'\\归档',Dir:true}],Total:1})};
   if(route==='list'&&body.DirectoriesOnly&&body.Path==='D:\\'){
     if(!retryDrive){retryDrive=true;return {ok:false,status:403,text:async()=> '没有读取权限'};}
     return {ok:true,json:async()=>({Entries:[],Total:0})};
   }
   if(route==='list'&&body.Path===host)return {ok:true,json:async()=>({Path:host,Parent:'',Entries:[{Name:'团队',Path:share,Dir:true,Kind:'network-share'}],Total:1})};
   if(route==='list'&&body.Path===share)return {ok:true,json:async()=>({Path:share,Parent:host,Entries:[],Total:0})};
 }});
 await wait(()=>!windows.$('explorerWSL').hidden,'read Windows locations');
 assert.deepEqual([...windows.d.querySelectorAll('.sidebar-locations > section')].map(section=>section.id),['explorerRoots','systemLocations','quickAccess','explorerWSL','explorerNetwork']);
 assert.equal(windows.$('computerHome').textContent,'此电脑');
 const drive=windows.$('roots').querySelector('.computer-drive');
 assert.equal(drive.querySelector('.location-name').textContent,'系统 (C:)');
 assert.equal(drive.querySelector('progress').value,95);
 assert.match(drive.title,/5 B 可用 \/ 100 B/);
 assert(!windows.$('roots').lastElementChild.querySelector('progress'));
 const controls=button=>windows.$(button.getAttribute('aria-controls'));
 const diskToggle=drive.previousElementSibling,diskFolders=controls(diskToggle);
 assert(diskFolders.hidden);
 assert(!windows.calls.some(c=>c.route==='list'&&c.body.DirectoriesOnly&&c.body.Path==='C:\\'),'no disk reads before expansion');
 diskToggle.click();await wait(()=>diskFolders.querySelector('.computer-folder'),'expanded disk lists folders');
 assert.equal(diskToggle.getAttribute('aria-expanded'),'true');
 const child=diskFolders.querySelector('.computer-folder');
 child.previousElementSibling.click();
 await wait(()=>controls(child.previousElementSibling).querySelector('.computer-folder')?.textContent==='归档','nested folder expands on demand');
 diskFolders.querySelector('.computer-branch-action').click();
 await wait(()=>[...diskFolders.querySelectorAll('.computer-folder')].some(folder=>folder.dataset.path===secondFolder),'folder list supports further pages');
 child.click();await wait(()=>windows.$('location').value===firstFolder,'sidebar folder opens in the main pane');
 const secondToggle=windows.$('roots').lastElementChild.querySelector('.computer-branch-toggle');
 secondToggle.click();await wait(()=>controls(secondToggle).querySelector('.computer-branch-action')?.textContent==='重试','unavailable disk can be retried');
 controls(secondToggle).querySelector('.computer-branch-action').click();
 await wait(()=>controls(secondToggle).textContent==='没有子文件夹','empty disk shows an empty state');
 secondToggle.click();assert(controls(secondToggle).hidden);
 windows.$('rootsToggle').click();assert(windows.$('roots').hidden);
 windows.$('rootsToggle').click();assert(!windows.$('roots').hidden);
 await wait(()=>!windows.$('roots').hasAttribute('aria-busy'),'reopened disk list refreshes');
 assert(!diskFolders.hidden&&diskFolders.isConnected,'refresh preserves the expanded branch');
 windows.$('roots').querySelector('.computer-drive').click();
 await wait(()=>windows.$('location').value==='C:\\','sidebar drive opens its root');
 windows.$('computerHome').click();
 await wait(()=>windows.$('computerHome').classList.contains('active'),'computer label opens the drive overview');
 const wslToggle=windows.d.querySelector('[data-sidebar-group=wsl]');wslToggle.click();assert(windows.$('explorerWSLList').hidden);
 wslToggle.click();assert(!windows.$('explorerWSLList').hidden);
 assert(windows.$('explorerNetworkList').hidden);
 windows.$('explorerWSLList').querySelector('button').click();
 await wait(()=>windows.$('location').value===wsl,'open WSL directory');
 assert.deepEqual([...windows.$('crumbs').querySelectorAll('.path-segment-link')].map(b=>b.textContent),['Ubuntu-22.04']);
 windows.$('explorerNetworkAdd').click();
 assert(windows.$('explorerNetworkDialog').open);
 const saveNetworkPath=value=>{
   windows.$('explorerNetworkPath').value=value;
   windows.$('explorerNetworkForm').dispatchEvent(new windows.w.Event('submit',{bubbles:true,cancelable:true}));
 };
 saveNetworkPath('invalid');
 await wait(()=>!windows.$('explorerNetworkError').hidden,'server validation shown in dialog');
 assert(windows.$('explorerNetworkDialog').open);
 saveNetworkPath(host);
 await wait(()=>!windows.$('explorerNetworkDialog').open&&windows.$('explorerNetworkList').querySelector('.explorer-place-remove'),'saved network location visible');
 const networkButtons=()=>[...windows.$('explorerNetworkList').querySelectorAll('.explorer-place-open')];
 networkButtons().find(b=>b.dataset.path===host).click();
 await wait(()=>windows.$('location').value===host,'enumerate SMB server');
 assert(windows.$('newFolder').disabled&&windows.$('upload').disabled&&windows.$('openLocal').disabled);
 assert(!windows.d.querySelector('.entry-size'),'server rows must not offer recursive size calculation');
 windows.d.querySelector('.entry-open').dispatchEvent(new windows.w.MouseEvent('dblclick',{bubbles:true,cancelable:true}));
 await wait(()=>windows.$('location').value===share,'open SMB share');
 assert.deepEqual([...windows.$('crumbs').querySelectorAll('.path-segment-link')].map(b=>b.textContent),['NAS','团队']);
 windows.$('up').click();await wait(()=>windows.$('location').value===host,'share parent is SMB server');
 windows.$('explorerNetworkList').querySelector('.explorer-place-remove').click();await wait(()=>!networkButtons().some(b=>b.dataset.path===host),'remove bookmark only');
 assert(networkButtons().some(b=>b.dataset.path===mapped),'mapped system drive remains available');
 assert(!windows.calls.some(c=>c.route==='mutate'));
 assert.equal(windows.errors.length,0,windows.errors.join('\n'));windows.dom.window.close();
 const remote=setup(true,{remoteAdmin:true});await ready(remote);
 assert(remote.$('explorerWSL').hidden&&remote.$('explorerNetwork').hidden);
 assert(!remote.calls.some(c=>c.route==='windows-locations'));remote.dom.window.close();
 const base='E:\\demo',album=base+'\\相册',long=album+'\\季度\\待归档';
 let delayedResolve,delayedSignal;
 const pathBar=setup(true,{requestHook:({route,body,signal})=>{
   if(route!=='list'||!body.DirectoriesOnly)return;
   if(body.Path===base)return{ok:true,json:async()=>({Total:2,Entries:[{Name:'相册',Path:album,Dir:true},{Name:'sample.txt',Path:base+'\\sample.txt'}]})};
   if(body.Path===album){delayedSignal=signal;return new Promise(resolve=>delayedResolve=resolve)}
 }});
 await ready(pathBar);await go(pathBar,album);
 const editor=pathBar.$('explorerPathEditor'),menu=pathBar.$('explorerPathMenu'),crumbs=pathBar.$('crumbs');
 assert(editor.hidden);
 assert.deepEqual([...crumbs.querySelectorAll('.path-segment-link')].map(b=>b.textContent),['E:','demo','相册']);
 assert.equal(crumbs.querySelector('[aria-current=location]').dataset.dropFolder,album);
 crumbs.click();assert(!editor.hidden);assert.equal(pathBar.d.activeElement,pathBar.$('location'));
 const key=(name,options={})=>pathBar.d.dispatchEvent(new pathBar.w.KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true,...options}));
 key('Escape');assert(editor.hidden);assert.equal(pathBar.d.activeElement,pathBar.$('explorerPathEdit'));
 key('l',{ctrlKey:true});assert(!editor.hidden);
 pathBar.$('location').value=base;
 pathBar.$('location').dispatchEvent(new pathBar.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 await wait(()=>editor.hidden&&pathBar.$('location').value===base,'address input resolves to breadcrumbs');
 crumbs.querySelector('[aria-label="查看 demo 的子文件夹"]').click();
 await wait(()=>menu.querySelector('button'),'folder menu lists subdirectories');
 assert.deepEqual([...menu.querySelectorAll('button')].map(b=>b.textContent),['相册']);
 menu.querySelector('button').click();await wait(()=>pathBar.$('location').value===album&&menu.hidden,'folder menu opens its directory');
 crumbs.querySelector('[aria-label="查看 相册 的子文件夹"]').click();
 await wait(()=>delayedResolve,'pending folder menu');key('Escape');assert(delayedSignal.aborted);
 delayedResolve({ok:true,json:async()=>({Total:0,Entries:[]})});assert(menu.hidden);
 pathBar.$('explorerPathRecent').click();assert([...menu.querySelectorAll('button')].some(b=>b.textContent===base));key('Escape');
 pathBar.$('explorerPathRoots').click();
 await wait(()=>[...menu.querySelectorAll('button')].some(b=>b.textContent==='C:\\'),'roots dropdown includes drives');key('Escape');
 let width=210;Object.defineProperty(crumbs,'clientWidth',{get:()=>width});
 const originalBounds=pathBar.w.HTMLElement.prototype.getBoundingClientRect;
 pathBar.w.HTMLElement.prototype.getBoundingClientRect=function(){
   if(this.classList.contains('path-segment')||this.id==='explorerPathOverflow')return{width:this.id==='explorerPathOverflow'?24:75};
   return originalBounds.call(this);
 };
 await go(pathBar,long);assert(!pathBar.$('explorerPathOverflow').hidden);
 const segments=[...crumbs.querySelectorAll('.path-segment')];
 assert(!segments[0].hidden&&!segments.at(-1).hidden&&segments.slice(1,-1).some(segment=>segment.hidden));
 pathBar.$('explorerPathOverflow').click();
 assert(menu.querySelector('button'),'omitted directories remain reachable');key('Escape');
 width=450;pathBar.w.dispatchEvent(new pathBar.w.Event('resize'));assert(pathBar.$('explorerPathOverflow').hidden);
 assert.equal(pathBar.errors.length,0,pathBar.errors.join('\n'));pathBar.dom.window.close();
 const css=fs.readFileSync('web/explorer.css','utf8');assert(css.includes('.sticky-navigation{position:sticky;top:0'));assert(css.includes('.sticky-navigation .tabs-row{position:static'));
 console.log('PASS: remembered sidebar/page size/sort, tooltips, safe context menu, keyboard access, multiselection, top navigation and guest isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
