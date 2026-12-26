const assert=require('node:assert/strict');
const {setup,wait,activateEntry}=require('./explorer-check.cjs');
const pause=()=>new Promise(resolve=>setTimeout(resolve,20));
const go=async(t,path)=>{t.$('location').value=path;t.$('go').click();await wait(()=>t.$('location').value===path&&!t.$('newFolder').disabled,'directory ready')};
const response=value=>({ok:true,status:200,json:async()=>value});
async function checkUploadInterruptions(){
 const files=Array.from({length:10},(_,i)=>({name:'sample-'+i+'.txt',size:1,slice:()=>new Blob(['x'])}));
 let started=0,mode='cancel';
 const t=setup(true,{requestHook:({route})=>{
  if(route==='upload-init'){
   started++;
   if(mode==='offline')throw new TypeError('Failed to fetch');
   if(mode==='reject'&&started===1)return {ok:false,status:409,text:async()=>'name conflict'};
   return response({ID:'a'.repeat(48),Offset:0});
  }
  if(route==='upload-finish')return response({OK:true});
 }});
 try{
  await wait(()=>t.$('entries').children.length,'upload interruption initial');await go(t,'E:\\target');
  t.w.XMLHttpRequest=class{
   constructor(){this.upload={}}
   open(){}setRequestHeader(){}
   send(){
    if(mode==='cancel'&&started===3){t.$('cancelUpload').click();return}
    if(mode==='disconnect'){this.onerror();return}
    this.status=200;this.responseText=JSON.stringify({Offset:1});this.onload();
   }
   abort(){this.onabort()}
  };
  const run=async(stage,count,attempts,expected)=>{
   mode=stage;started=0;
   await t.w.__upgradeActions.uploadResumableFiles(files.slice(0,count));
   assert.equal(started,attempts,stage);
   assert.equal(t.$('notice').textContent,expected,stage);
   assert.equal(t.$('notice').getAttribute('role'),'alert');
   assert(!t.$('noticeToast').hidden&&t.$('uploadProgress').hidden);
  };
  await run('cancel',10,3,'上传完成 2 项；未完成 8 项：已取消，断点保留 7 天；重新选择相同文件或文件夹继续。');
  await run('disconnect',1,1,'上传完成 0 项；未完成 1 项：sample-0.txt：网络中断，请重新选择相同文件续传');
  await run('offline',10,1,'上传完成 0 项；未完成 10 项：sample-0.txt：网络中断，请重新选择相同文件续传');
  await run('reject',3,3,'上传完成 2 项；未完成 1 项：sample-0.txt：name conflict');
  assert.deepEqual(t.errors,[]);
 }finally{t.w.close()}
}
async function checkTransferRecovery(){
 const calls=[];
 let run=0,mode='partial',cancel,finish;
 const t=setup(true,{
  extraScript:'window.qa={transferResources,replayFiles,fileUndo,fileRedo}',
  requestHook:({route,body})=>{
   if(route==='file-history'){
    calls.push(body);
    if(mode==='expired')return {ok:false,status:409,text:async()=>'文件操作记录已过期'};
    if(mode==='blocked')return response({OK:false,Completed:1,Error:'fixture conflict'});
    return response({OK:true,Completed:body.IDs?.length||1});
   }
   if(route==='transfer-control'){
    if(body.Cancel){cancel=body.ID;finish()}
    return response({OK:true});
   }
  },
  transferHook:()=>{
   run++;
   const rows=mode==='cancel'?[{Control:'active'},{Phase:'cleanup',Done:1,Total:4},{Finished:true,Cancelled:true,Error:'context canceled'}]:
     [{Finished:true,History:'step-'+run,...(run===2?{Error:'fixture interruption',CompletedPaths:['folder/a'],PendingPaths:['folder/b'],Backup:'originals'}:{})}];
   let i=0;
   return {ok:true,body:{getReader:()=>({
    async read(){
     if(i===rows.length)return {done:true};
     if(mode==='cancel'&&i===2)await new Promise(resolve=>{finish=resolve});
     return {value:new TextEncoder().encode(JSON.stringify(rows[i++])+'\n')};
    },releaseLock(){}
   })}};
  }
 });
 try{
  const {$,w,d}=t;
  await wait(()=>$('entries').children.length,'transfer fixture');
  await go(t,'E:\\demo');
  const items=['first','folder','last'].map(Name=>({Name,Path:Name,Version:Name}));
  const qa=w.qa;
  await qa.transferResources(items,'E:\\out','move');
  assert.match($('notice').textContent,/已完成 2 项.*fixture interruption/);
  assert(!$('noticeDetails').hidden);$('noticeDetails').click();
  const dialog=d.querySelector('.transfer-details');
  const paths=dialog.querySelector('textarea'),tabs=dialog.querySelectorAll('.transfer-groups button');
  assert(paths.readOnly);assert.equal(paths.value,'folder/b\nlast');
  tabs[1].click();assert.equal(paths.value,'first\nfolder/a');
  tabs[2].click();assert.equal(paths.value,'originals');dialog.close();
  mode='blocked';
  await qa.replayFiles(false);
  assert.deepEqual(calls.at(-1),{IDs:['step-2','step-1'],Redo:false,Apply:true});
  assert.equal(qa.fileUndo.at(-1).join(),'step-1');
  assert.equal(qa.fileRedo.at(-1).join(),'step-2');
  assert.equal($('notice').textContent,'fixture conflict');
  mode='ok';
  await qa.replayFiles(true);
  assert.equal(calls.at(-1).ID,'step-2');assert.equal(calls.at(-1).Redo,true);
  qa.fileUndo.length=0;qa.fileUndo.push(['expired','valid']);
  mode='expired';
  await qa.replayFiles(false);
  assert.equal(qa.fileUndo.length,0);assert.equal(qa.fileRedo.length,0);
  assert.equal($('notice').textContent,'文件操作记录已过期');
  mode='cancel';
  const pending=qa.transferResources(items,'E:\\out','move');
  await wait(()=>!!finish,'cleanup phase');
  assert.match($('notice').textContent,/清理源文件.*25%/);
  $('pauseTransfer').click();await wait(()=>$('notice').textContent==='传输已暂停','pause');
  $('cancelUpload').click();await pending;
  assert.equal(cancel,'active');assert.match($('notice').textContent,/已取消/);
  assert($('pauseTransfer').hidden);assert(!$('cancelUpload').disabled);
  assert.deepEqual(t.errors,[]);
 }finally{t.w.close()}
}
(async()=>{
 await checkTransferRecovery();
 await checkUploadInterruptions();
 const first={Name:'first.jpg',Path:'E:\\gallery\\first.jpg',Kind:'image',Version:'one'},last={Name:'last.jpg',Path:'E:\\gallery\\last.jpg',Kind:'image',Version:'two'};
 const t=setup(true,{listHook:({body})=>body.Path==='E:\\gallery'?response({Path:body.Path,Parent:'E:\\',Total:450,Offset:body.Offset||0,Entries:!body.Offset?[first]:body.Offset===200?[{Name:'note.txt',Path:'E:\\gallery\\note.txt',Kind:'text'}]:[last]}):null});await wait(()=>t.$('entries').children.length,'initial');await go(t,'E:\\gallery');activateEntry(t.d.querySelector('.entry-open'));assert.equal(t.$('viewerNext').disabled,false,'next-page media remains reachable');t.$('viewerNext').click();await wait(()=>t.$('viewerBody').querySelector('img')?.alt==='last.jpg','skip text-only page and preview next image');assert(t.calls.some(c=>c.route==='list'&&c.body.Offset===200));assert(t.calls.some(c=>c.route==='list'&&c.body.Offset===400));await pause();t.$('viewerPrevious').click();await wait(()=>t.$('viewerBody').querySelector('img')?.alt==='first.jpg','return across pages');await pause();t.$('viewerClose').click();
 t.$('search').value='first';t.$('searchRecursive').click();await wait(()=>t.calls.some(c=>c.route==='list'&&c.body.Recursive&&c.body.Search==='first'),'recursive search request');await pause();t.dom.window.close();
 const launcher=setup(true);await wait(()=>launcher.$('entries').children.length,'launcher initial');await go(launcher,'E:\\demo');launcher.$('entries').querySelector('.entry-more').click();[...launcher.$('contextMenu').querySelectorAll('button')].find(b=>b.textContent==='使用工具箱处理').click();const link=[...launcher.$('toolboxLaunchTools').querySelectorAll('a')].find(a=>a.textContent==='压缩图片');assert(link);assert.equal(new URL(link.href).searchParams.get('tool'),'image');assert.equal(new URL(link.href).searchParams.get('root'),'E:\\demo\\相册');assert.equal(new URL(link.href).searchParams.get('session'),'test');launcher.$('toolboxLaunchClose').click();
 launcher.d.querySelectorAll('.entry-open')[1].click();launcher.w.__upgradeActions.copySelectedResources('copy');assert(launcher.$('notice').textContent.includes('复制'));await go(launcher,'E:\\target');await launcher.w.__upgradeActions.pasteSelectedResources();assert(launcher.calls.some(c=>c.route==='transfer'&&c.body.Action==='copy'&&c.body.Target==='E:\\target\\演示.jpg'));assert(launcher.$('notice').textContent.includes('传输完成'));launcher.dom.window.close();
 const upload=setup(true);await wait(()=>upload.$('entries').children.length,'upload initial');await go(upload,'E:\\target');const original=upload.w.fetch;let initBody,finishURL,chunkURL;upload.w.fetch=async(url,options)=>{const route=new URL(url,upload.w.location).pathname.split('/').pop();if(route==='upload-init'){initBody=JSON.parse(options.body);return response({ID:'a'.repeat(48),Offset:3})}if(route==='upload-finish'){finishURL=url;return response({OK:true})}return original(url,options)};
 upload.w.XMLHttpRequest=class{constructor(){this.upload={}}open(method,url){chunkURL=url}setRequestHeader(){}send(blob){assert.equal(blob.size,3,'only the missing suffix is uploaded');this.status=200;this.responseText=JSON.stringify({Offset:6});Promise.resolve().then(()=>this.onload())}abort(){this.onabort?.()}};
 const data=Buffer.from('abcdef'),file={name:'test.txt',webkitRelativePath:'album/sub/test.txt',size:6,lastModified:1,slice:(start,end)=>new Blob([data.subarray(start,end)])};await upload.w.__upgradeActions.uploadResumableFiles([file]);assert.equal(initBody.RelativePath,'album/sub/test.txt');assert.equal(initBody.Sample,'YWJjZGVm');assert.equal(new URL(chunkURL,upload.w.location).searchParams.get('offset'),'3');assert.equal(new URL(finishURL,upload.w.location).searchParams.get('id'),'a'.repeat(48));assert(upload.$('notice').textContent.includes('上传完成 1 项'));assert.equal(upload.errors.length,0);upload.dom.window.close();
 const settings={TaskSound:false,BrowserAutoPlay:false,BrowserMuted:true,RestoreTabs:true,FontScale:110},taskState={Status:'finished',PlanID:'old-page-task',Tool:'image',Result:{Success:3,Failed:0,Skipped:0}};
 const global=setup(true,{globalFeedback:true,generalSettings:settings,taskState});await wait(()=>global.d.body.dataset.fontScale==='110'&&global.calls.some(c=>c.route==='state'),'Explorer connected to task feedback');assert(!global.$('taskResultDialog').open,'Explorer must not replay tasks finished before it opened');
 // Production task feedback polls every 1500 ms; the normal 1000 ms DOM wait
 // cannot cover a complete poll on fast runners. Keep other waits unchanged.
 taskState.Status='running';taskState.PlanID='cross-page-task';const polls=global.calls.filter(c=>c.route==='state').length;await wait(()=>global.calls.filter(c=>c.route==='state').length>polls,'Explorer observes a new active task',4500);await pause();taskState.Status='finished';await wait(()=>global.$('taskResultDialog').open,'new task completion reported in Explorer',4500);
 assert.equal(global.$('taskResultTool').textContent,'压缩图片');assert.equal(global.d.body.dataset.fontScale,'110');global.$('taskResultClose').click();global.$('openGeneralSettings').click();assert.equal(global.$('BrowserAutoPlay').checked,false);assert.equal(global.$('BrowserMuted').checked,true);global.$('BrowserAutoPlay').click();await wait(()=>settings.BrowserAutoPlay===true,'general settings saved');assert(global.calls.some(c=>c.route==='ui-settings'&&c.body.BrowserAutoPlay===true));global.$('closeGeneralSettings').click();await pause();global.dom.window.close();
 const workspace={version:1,active:'saved-tab',tabs:[{id:'saved-tab',root:'',path:'E:\\remembered',sort:'name',order:'asc',view:'grid',offset:0,scroll:0}]};const restored=setup(true,{globalFeedback:true,generalSettings:{RestoreTabs:true,TaskSound:false},preferencesStore:{value:{view:'grid',tileSize:180,favorites:[],workspace}}});await wait(()=>restored.$('location').value==='E:\\remembered'&&restored.$('notice').textContent!=='正在读取目录…','saved owner workspace restored without browser storage');await pause();restored.dom.window.close();
 const guest=setup(false);await wait(()=>guest.$('entries').children.length,'guest ready');guest.d.querySelectorAll('.entry-more')[0].click();assert(!guest.$('contextMenu').textContent.includes('使用工具箱'));assert.equal(guest.$('openGeneralSettings').hidden,false);assert(guest.$('generalNetwork').hidden);assert.equal(guest.errors.length,0);guest.dom.window.close();
 const state={Supported:true,Mode:'notify',State:'idle',Message:'等待检查'};let installations=0;
 const update=setup(true,{globalFeedback:true,prepare(w){w.hamsterDesktop={installUpdate:async()=>{installations++}}},requestHook:({route,body})=>{
  if(route!=='application-update')return null;
  if(body.Action==='mode')Object.assign(state,{Mode:body.Mode,State:'downloading',Busy:true,Version:'0.3.1',Size:1024,Received:512});
  if(body.Action==='check')Object.assign(state,{State:'ready',Busy:false,Ready:true,Received:1024,Message:'已验证安装包'});
  return {ok:true,json:async()=>({...state})};
 }});await wait(()=>!update.$('openGeneralSettings').hidden,'owner settings open');update.$('openGeneralSettings').click();update.$('generalTabUpdate').click();
 await wait(()=>!update.$('applicationUpdateMode').disabled,'signed installed build supports mode choice');assert.equal(update.$('applicationUpdateMode').value,'notify');
 update.$('applicationUpdateMode').value='on-exit';update.$('applicationUpdateMode').dispatchEvent(new update.w.Event('change'));
 await wait(()=>!update.$('applicationUpdateProgress').hidden,'download progress');assert.equal(update.$('applicationUpdateProgress').value,512);
 Object.assign(state,{State:'ready',Busy:false,Ready:true,Received:1024,Message:'已验证安装包'});
 await wait(()=>!update.$('applicationUpdateInstall').hidden,'ready installer follows status polling',2500);update.$('applicationUpdateInstall').click();assert.equal(installations,1);update.$('closeGeneralSettings').click();update.dom.window.close();
 console.log('PASS: cross-page previews, recursive search, folder-to-tool links, copy/paste, resumable folder uploads, settings, signed upgrade controls and Explorer task completion');
})().catch(error=>{console.error(error);process.exit(1)});
