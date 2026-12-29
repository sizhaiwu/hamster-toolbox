const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync('web/explorer.html','utf8').replace('</body>',fs.readFileSync('web/shared-settings.html','utf8')+'</body>'),script=fs.readFileSync('web/ui-actions.js','utf8')+'\n'+fs.readFileSync('web/explorer-operations.js','utf8')+'\n'+fs.readFileSync('web/explorer-upgrades.js','utf8')+'\n'+fs.readFileSync('web/explorer-media.js','utf8')+'\n'+fs.readFileSync('web/explorer-tabs.js','utf8')+'\n'+fs.readFileSync('web/explorer-options.js','utf8')+'\n'+fs.readFileSync('web/explorer-shell.js','utf8')+'\n'+fs.readFileSync('web/explorer-floating.js','utf8')+'\n'+fs.readFileSync('web/explorer-native.js','utf8')+'\n'+fs.readFileSync('web/explorer-editor-window.js','utf8')+'\n'+fs.readFileSync('web/explorer-shortcuts.js','utf8')+'\n'+fs.readFileSync('web/explorer.js','utf8');
const wait=async(test,label,timeout=1000)=>{for(let i=0;i<Math.ceil(timeout/10);i++){if(test())return;await new Promise(r=>setTimeout(r,10))}throw Error('Timeout: '+label)};
function previewEntry(element){
 element.click();element.focus();
 element.dispatchEvent(new element.ownerDocument.defaultView.KeyboardEvent('keydown',{key:' ',code:'Space',bubbles:true,cancelable:true}));
}
function activateEntry(element){element.click();element.click();element.dispatchEvent(new element.ownerDocument.defaultView.MouseEvent('dblclick',{bubbles:true,cancelable:true}))}
function setup(local,options={}){
 const dom=new JSDOM(html,{url:options.url||(local?'http://localhost/files/?session=test':'http://localhost/'),runScripts:'outside-only'}),w=dom.window,d=w.document,calls=[],errors=[];
 let sharing=options.sharing||{Enabled:false,StartupEnabled:false,Port:18788,PasswordSet:false,Roots:[],URLs:[]};
 w.structuredClone=structuredClone;w.TextDecoder=TextDecoder;w.requestAnimationFrame=callback=>w.setTimeout(callback,0);w.scrollTo=()=>{};w.HTMLDialogElement.prototype.show=w.HTMLDialogElement.prototype.showModal=function(){this.open=true};w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};w.HTMLMediaElement.prototype.pause=()=>{};w.HTMLMediaElement.prototype.load=()=>{};
 w.HTMLMediaElement.prototype.play=function(){this.testPlayCalls=(this.testPlayCalls||0)+1;if(options.playHook)return options.playHook(this,w);Object.defineProperty(this,'paused',{value:false,writable:true,configurable:true});this.dispatchEvent(new w.Event('play'));return Promise.resolve()};
 if(options.IntersectionObserver)w.IntersectionObserver=options.IntersectionObserver;
 w.URL.createObjectURL=()=> 'blob:http://localhost/hover-fixture';w.URL.revokeObjectURL=()=>{};
 if(options.workspace)w.sessionStorage.setItem('hamster.files.tabs.v1.'+(local?'local':'guest'),options.workspace);
 for(const [key,value] of Object.entries(options.storage||{}))w.localStorage.setItem(key,value);
 const entries=[{Name:'相册',Path:local?'E:\\demo\\相册':'相册',Dir:true,Kind:'file'},{Name:'演示.jpg',Path:local?'E:\\demo\\演示.jpg':'演示.jpg',Kind:'image',Size:12345},{Name:'第二张.png',Path:local?'E:\\demo\\第二张.png':'第二张.png',Kind:'image',Size:20000},{Name:'<svg onload="alert(1)">.txt',Path:local?'E:\\demo\\sample.txt':'sample.txt',Kind:'text',Size:20}];
 if(options.extraEntries)entries.push(...options.extraEntries);
 for(const entry of entries)entry.Version='fixture-version';
 w.fetch=async(url,fetchOptions={})=>{const parsed=new URL(url,w.location.href),route=parsed.pathname.split('/').pop(),body=JSON.parse(fetchOptions.body||'{}');calls.push({route,body,url:parsed,headers:fetchOptions.headers,signal:fetchOptions.signal});let value={OK:true};
  if(options.requestHook){const custom=await options.requestHook({route,body,url:parsed,signal:fetchOptions.signal});if(custom)return custom;}
  if(route==='transfer-preview'&&options.transferPreviewHook)return options.transferPreviewHook({body,signal:fetchOptions.signal});
  if(route==='video-preview'){if(options.hoverHook)return options.hoverHook({url:parsed,signal:fetchOptions.signal});return{ok:true,status:200,blob:async()=>new w.Blob(['synthetic clip'],{type:'video/mp4'})};}
  if(route==='native-player'){if(options.nativePlayerHook)return options.nativePlayerHook({body});value={Available:false,Program:'',Sessions:[]};}
  if(route==='settings')value=options.generalSettings||{TaskSound:false};
  if(route==='explorer-shell'&&body.Action==='menu')value={Menu:options.shellMenu||[]};
  if(route==='explorer-shell'&&body.Action==='bin')value={Bin:options.bin||[]};
  if(route==='system-favorites')value=options.systemFavorites||[];
  if(route==='recent-files')value=options.recentFiles||{Enabled:false};
  if(route==='info')value=options.versionInfo||{Version:'0.2.2-dev',BuildTime:'unknown'};
  if(route==='version-update'){if(options.versionHook)return options.versionHook(body);value={Latest:'v0.2.1',State:'development',Available:false,Message:'公开正式版较旧，无需降级。'};}
  if(route==='ui-settings')value=Object.assign(options.generalSettings||{},body);
  if(route==='state')value=options.taskState||{Status:'idle'};
  if(route==='autostart'&&options.autostartHook)return options.autostartHook(body);
  if(route==='boot')value=local?{Local:true,WindowsShell:!!options.windowsShell,Remote:Boolean(options.remoteAdmin),NativePrograms:!options.remoteAdmin,Platform:options.platform||'windows',Separator:options.platform&&options.platform!=='windows'?'/':'\\',ToolboxURL:'/?session=test',Sharing:sharing,Preferences:options.preferencesStore?.value||null,PreferencesError:options.preferencesError||''}:{Local:false,Roots:options.roots||[{ID:'share-id',Name:'演示共享',Writable:false}]};
  if(route==='boot'&&options.transferPreviewHook)value.TransferPreview=true;
  if(route==='preferences'){if(options.preferenceHook){const custom=await options.preferenceHook({body});if(custom)return custom;}const {folderLayout,sidebarGroups,display,forgetLayouts,...change}=body;value={version:1,view:'grid',tileSize:180,favorites:[],...(options.preferencesStore?.value||{}),...change};if(display)value.display={...value.display,...display};if(forgetLayouts)value.folderLayouts=[];if(folderLayout){value.folderLayouts=(value.folderLayouts||[]).filter(item=>item.path!==folderLayout.path);if(folderLayout.layout)value.folderLayouts.push(folderLayout)}if(sidebarGroups)value.sidebarGroups={...value.sidebarGroups,...sidebarGroups};if(options.preferencesStore)options.preferencesStore.value=structuredClone(value);}
  if(route==='transfer'){if(options.transferHook){const custom=await options.transferHook({body,signal:fetchOptions.signal});if(custom)return custom;}if(options.mutateHook){const response=await options.mutateHook({body});if(response&&!response.ok)return response;}let done=false;return {ok:true,body:{getReader:()=>({async read(){if(done)return {done:true};done=true;return {value:new TextEncoder().encode(JSON.stringify({Finished:true})+'\n'),done:false}},releaseLock(){}})}};}
  if(route==='mutate'&&options.mutateHook){const custom=await options.mutateHook({url:parsed,body});if(custom)return custom;}
  if(route==='mutate'&&body.AutoName){
   const target=(body.Path?body.Path+(local?'\\':'/'):'')+body.Name;
   entries.push({Name:body.Name,Path:target,Kind:body.Action==='mkdir'?'file':'text',Dir:body.Action==='mkdir',Version:'created'});
   value={OK:true,Name:body.Name,Path:target};
  }
  if(route==='open-local'&&options.openLocalHook){const custom=await options.openLocalHook({body});if(custom)return custom;}
  if(route==='open-with'&&options.openWithHook){const custom=await options.openWithHook({body});if(custom)return custom;}
  if(route==='shortcut'&&options.shortcutHook)return options.shortcutHook({body,url:parsed,signal:fetchOptions.signal});
  if(route==='properties'){if(options.propertiesHook)return options.propertiesHook({body,url:parsed,signal:fetchOptions.signal});value={Name:'示例.txt',Path:body.Path,Kind:'text',Dir:false,Size:20,Modified:'2026-01-01T00:00:00Z'};}
  if(route==='properties-size'&&options.directorySizeHook)return options.directorySizeHook({body,url:parsed,signal:fetchOptions.signal});
  if(route==='media-info'){if(options.mediaInfoHook){const custom=await options.mediaInfoHook({body,signal:fetchOptions.signal});if(custom)return custom;}value=options.mediaInfo||{Duration:120,VideoCodec:'h264',AudioCodec:'aac',PixelFormat:'yuv420p',Width:1280,Height:720,AudioChannels:2,Fragmented:false};}
  if(route==='list'&&options.listHook){const custom=await options.listHook({url:parsed,body});if(custom)return custom;}
  if(route==='list'){let listing=local&&!body.Path?[{Name:'C:\\',Path:'C:\\',Dir:true,Kind:'drive',Disk:{Total:107374182400,Free:5368709120}}]:entries;if(body.DirectoriesOnly)listing=listing.filter(item=>item.Dir);value={Path:body.Path||'',Parent:'',Entries:listing,Total:listing.length,Offset:0};}
  if(route==='sharing'&&options.sharingHook){const custom=await options.sharingHook({body,signal:fetchOptions.signal});if(custom)return custom;}
  if(route==='sharing')value=sharing={Enabled:body.Enabled,StartupEnabled:body.Enabled,OverlayEnabled:body.OverlayEnabled,PublicURL:body.PublicURL,TrustedProxies:body.TrustedProxies,Port:body.Port,PasswordSet:sharing.PasswordSet||Boolean(body.Password),Roots:body.Roots,URLs:body.Enabled?['http://192.168.1.100:18788/']:[]};
  return{ok:true,status:200,json:async()=>value,text:async()=>'<script>unsafe content</script>',arrayBuffer:async()=>new TextEncoder().encode('<script>unsafe content</script>').buffer};
 };
 w.addEventListener('error',e=>errors.push(e.error||e.message));options.prepare?.(w);w.eval(fs.readFileSync('web/network-settings.js','utf8')+'\n'+(options.globalFeedback?fs.readFileSync('web/version-info.js','utf8')+'\n'+fs.readFileSync('web/task-feedback.js','utf8')+'\n':'')+script+'\n'+(options.extraScript||'')+'\nwindow.__upgradeActions={copySelectedResources,pasteSelectedResources,uploadResumableFiles};window.__imageCacheQA={read:cachedViewerImage,clear:clearViewerImageCache,state:()=>({count:viewerImageCache.size,bytes:viewerImageCacheBytes,pending:viewerImagePending.size}),api};');w.toolboxNetworkSettings.configure(local?{read:async()=>(await w.api('boot')).Sharing,save:c=>w.api('sharing',c),list:c=>w.api('list',c,''),initialPath:()=>d.getElementById('location').value}:null);return{dom,w,d,calls,errors,entries,$:id=>d.getElementById(id)};
}
function contextActions(t){const menu=t.$('contextMenu'),trigger=menu.querySelector('[aria-haspopup=menu]');if(trigger&&!trigger.disabled&&trigger.getAttribute('aria-expanded')!=='true')trigger.click();return [...menu.querySelectorAll('button'),...t.d.querySelectorAll('#contextSubmenu:not([hidden]) button:not([hidden])')]}
module.exports={setup,wait,activateEntry,previewEntry,contextActions};
if(require.main===module)(async()=>{
 const test=setup(true),{$,w,calls,d}=test;await wait(()=>$('entries').children.length===1,'initial drive listing');
 const capacity=d.querySelector('.disk-usage');assert.match(capacity.textContent,/5\.00 GiB 可用 \/ 100\.00 GiB/);assert.equal(capacity.querySelector('progress').value,95);assert(capacity.querySelector('progress').classList.contains('disk-low-space'));
 assert.equal($('sharing'),null,'obsolete settings button must not be synthesized by tests');assert.equal($('logout').hidden,true);assert.equal($('newFolder').disabled,true,'computer root must not enable writes');assert.equal(d.querySelectorAll('#entries [onload]').length,0,'file icons must not contain executable filename markup');
 activateEntry(d.querySelector('.entry-open'));await wait(()=>calls.some(c=>c.route==='list'&&c.body.Path==='C:\\')&&$('entries').children.length===4,'clicking a drive enters its root');assert.equal(d.querySelectorAll('.entry-title svg').length,0,'untrusted filenames must stay text');assert(d.querySelectorAll('.entry-title')[3].textContent.includes('<svg'));
 $('location').value='E:\\demo';$('go').click();await wait(()=>$('location').value==='E:\\demo'&&$('newFolder').disabled===false,'ordinary directory write actions');
 $('toggleNav').click();assert.equal($('toggleNav').getAttribute('aria-expanded'),'true');$('navBackdrop').click();assert.equal($('toggleNav').getAttribute('aria-expanded'),'false');
 d.querySelector('.layout-shortcut[data-layout=list]').click();assert.equal($('entries').classList.contains('list'),true);
 $('selectMode').click();const checks=d.querySelectorAll('.entry-check input');checks[1].click();assert.equal($('rename').disabled,false);assert.equal($('download').disabled,false);$('rename').click();
 assert(!d.querySelector('dialog[open]'));assert.equal($('inlineRenameInput').value,'演示.jpg');$('inlineRenameInput').value='新名称.jpg';
 $('inlineRenameInput').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 await wait(()=>calls.some(c=>c.route==='mutate'&&c.body.Action==='rename'),'rename submitted');
 await wait(()=>!$('inlineRenameInput')&&!$('newFolder').disabled,'inline rename completed');assert.equal(calls.find(c=>c.route==='mutate').body.Name,'新名称.jpg');
 $('newFolder').click();await wait(()=>$('inlineRenameInput'),'folder created');assert.equal($('inlineRenameInput').value,'新建文件夹');$('inlineRenameInput').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 activateEntry(d.querySelectorAll('.entry-open')[1]);assert.equal($('viewer').open,true);assert.equal($('viewerBody').querySelector('img').alt,'演示.jpg');$('viewerNext').click();assert.equal($('viewerBody').querySelector('img').alt,'第二张.png');assert.equal($('viewerNext').disabled,true,'image gallery must skip text and directories');$('viewerClose').click();assert.equal($('viewerBody').children.length,0);
 previewEntry(d.querySelectorAll('.entry-open')[3]);await wait(()=>$('viewerBody').querySelector('pre')?.textContent.includes('script'),'safe text preview');assert.equal($('viewerBody').querySelectorAll('script').length,0);$('viewerClose').click();
 $('openGeneralSettings').ownerDocument.defaultView.toolboxNetworkSettings.open();await wait(()=>$('sharingDialog').open&&$('shareCount').textContent==='0 / 128 个目录','sharing dialog');$('shareAddPath').value='E:\\demo';$('shareAdd').click();assert.equal(d.querySelector('#shareRoots input[type=checkbox]').checked,false,'new shares default to read-only');
 $('shareAddPath').value='E:\\videos';$('shareAdd').click();assert.equal(d.querySelectorAll('.share-root').length,2);$('shareAddPath').value='e:\\videos\\';$('shareAdd').click();assert.equal(d.querySelectorAll('.share-root').length,2,'duplicate directory should not be added');
 $('shareEnabled').checked=true;$('shareOverlay').checked=true;$('sharePublicURL').value='https://files.example.com';$('shareProxies').value='100.64.0.10, 192.168.20.0/24';$('shareCode').value='Public-Test-Only';$('shareSave').click();await wait(()=>calls.some(c=>c.route==='sharing'),'sharing submitted');await wait(()=>$('shareCode').value==='','password cleared after save');assert.equal(calls.find(c=>c.route==='sharing').body.Enabled,true);assert.equal(calls.find(c=>c.route==='sharing').body.Roots.length,2);assert.deepEqual(calls.find(c=>c.route==='sharing').body.TrustedProxies,['100.64.0.10','192.168.20.0/24']);assert.equal(calls.find(c=>c.route==='sharing').body.OverlayEnabled,true);$('shareResultClose').click();$('sharingClose').click();
 $('openGeneralSettings').ownerDocument.defaultView.toolboxNetworkSettings.open();await wait(()=>!$('shareSave').disabled&&$('shareStatus').textContent.includes('下次启动'),'saved multiple roots');assert.equal($('shareEnabled').checked,true);assert($('shareStatus').textContent.includes('下次启动'));assert.equal($('shareCode').value,'');assert.equal($('shareOverlay').checked,true);assert.equal($('sharePublicURL').value,'https://files.example.com');assert.equal($('shareProxies').value,'100.64.0.10, 192.168.20.0/24');assert($('shareURLs').textContent.includes('https://files.example.com/'));$('sharingClose').click();
 assert.equal(test.errors.length,0,test.errors.join('\n'));test.dom.window.close();
 const guest=setup(false);await wait(()=>guest.$('entries').children.length===4,'guest listing');assert.equal(guest.$('openGeneralSettings').hidden,false);assert(guest.$('generalNetwork').hidden);assert.equal(guest.$('location').readOnly,true);assert.equal(guest.$('newFolder').disabled,true);guest.$('selectMode').click();guest.d.querySelectorAll('.entry-check input')[1].click();assert.equal(guest.$('rename').disabled,true);assert.equal(guest.$('remove').disabled,true);assert.equal(guest.$('download').disabled,false);assert(guest.calls.filter(c=>c.route==='list').every(c=>c.url.searchParams.get('root')==='share-id'));assert.equal(guest.errors.length,0);guest.dom.window.close();
 console.log('PASS: file browser navigation, selection, safe text rendering, image gallery, touch menu, owner sharing controls and read-only guest actions');
 const recovery=setup(true,{sharing:{Enabled:false,StartupEnabled:true,Port:18788,PasswordSet:true,Roots:[{ID:'offline',Name:'离线资源',Path:'E:\\offline',Writable:false}],Unavailable:{offline:'目录不可用'},Error:'共享端口无法开启',URLs:[]}});await wait(()=>recovery.$('entries').children.length>0,'recovery owner');recovery.$('openGeneralSettings').ownerDocument.defaultView.toolboxNetworkSettings.open();await wait(()=>recovery.$('shareError').textContent==='共享端口无法开启','startup failure visible');assert.equal(recovery.$('shareEnabled').checked,true,'startup preference survives listener failure');assert(recovery.d.querySelector('.share-root .error').textContent.includes('目录不可用'));recovery.dom.window.close();
 console.log('PASS: multiple saved sharing roots, duplicate prevention, remembered startup preference and offline/port failure guidance');
})().catch(e=>{console.error(e);process.exitCode=1});
