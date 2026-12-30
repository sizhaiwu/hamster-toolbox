'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {setup,wait}=require('./explorer-check.cjs');
const folder='E:\\demo',notice='此项目正用于传输，请等待传输完成后重试';
const qa='window.qa={transferResources,transferPathBusy,uploadResumableFiles,get busy(){return transferBusy()},get undo(){return fileUndo.length}}';
const file=(name,parent=folder)=>({Name:name,Path:parent+'\\'+name,Version:'test',Size:1024});
async function fixture(t,options={}){
 const streams=[];
 const f=setup(true,{extraScript:qa,...options,transferHook:({body})=>({ok:true,body:new ReadableStream({start(controller){streams.push({body,controller})}})})});
 const {w,d,$,calls}=f;
 t.after(()=>w.close());
 await wait(()=>$('entries').children.length,'initial');
 $('location').value=folder;$('go').click();await wait(()=>!$('newFolder').disabled,'directory');
 const select=name=>{
   const button=[...d.querySelectorAll('.entry')].find(row=>row.explorerEntry?.Name===name).querySelector('.entry-open');
   button.click();button.focus();return button;
 };
 const key=(key,target=d.activeElement)=>target.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 const send=(i,data)=>streams[i].controller.enqueue(new TextEncoder().encode(JSON.stringify(data)+'\n'));
 const finish=(i,data={})=>{send(i,{Finished:true,...data});streams[i].controller.close()};
 const writes=()=>calls.filter(c=>c.route==='mutate').map(c=>c.body);
 return {...f,select,key,send,finish,writes,streams,api:w.qa};
}
test('paused move protects only its subtrees and reserved names, leaving siblings writable',async t=>{
 const f=await fixture(t,{mutateHook:({body})=>{
   const index=f.entries.findIndex(item=>item.Path===body.Path);
   if(body.Action==='rename'){
     Object.assign(f.entries[index],file(body.Name));
     return {ok:true,json:async()=>({History:'rename'})};
   }
   if(body.Action==='delete')f.entries.splice(index,1);
 }});
 const {$,d,api,select,key,send,finish,writes,streams}=f;
 const transfer=api.transferResources([{...file('相册'),Dir:true}],'F:\\archive','move');
 await wait(()=>streams.length===1,'start');
 send(0,{Control:'handle'});await wait(()=>!$('pauseTransfer').hidden,'controls');
 $('pauseTransfer').click();await wait(()=>$('notice').textContent==='传输已暂停','pause');
 for(const location of ['e:/DEMO','E:\\demo\\相册\\a.png','F:/Archive/相册/','F:\\archive','f:/archive/相册/sub'])assert(api.transferPathBusy(location),location);
 for(const location of ['E:\\demo\\相册2','E:\\demo\\a.png','F:\\archive\\sibling','E:\\demo2'])assert(!api.transferPathBusy(location),location);
 select('相册');assert($('rename').disabled&&$('remove').disabled&&$('removePermanent').disabled);
 key('Delete');assert(!$('deleteDialog').open);assert.equal($('notice').textContent,notice);
 $('newFolder').click();await wait(()=>$('inlineRenameInput'),'create sibling');
 $('inlineRenameInput').value='相册';key('Enter');
 assert.equal($('inlineRenameError').textContent,notice);assert.equal(writes().length,1);
 key('Escape');
 select('演示.jpg');key('F2');
 const input=$('inlineRenameInput');input.value='相册';key('Enter');
 assert.equal($('inlineRenameError').textContent,notice);assert.equal(writes().length,1);
 input.value='changed.jpg';key('Enter');
 await wait(()=>!$('inlineRenameInput')&&!$('newFolder').disabled,'renamed during pause');
 assert.equal(d.querySelector('.entry.selected').dataset.path,folder+'\\changed.jpg');
 select('第二张.png');key('Delete');assert(!$('deleteDialog').open);
 await wait(()=>!$('newFolder').disabled&&$('notice').textContent.includes('移入回收站'),'deleted during pause');
 assert.deepEqual(writes().map(x=>x.Action),['mkdir','rename','delete']);
 assert.equal(writes().at(-1).Permanent,false);
 assert(api.busy&&$('undoFile').disabled&&!$('uploadProgress').hidden);
 $('pauseTransfer').click();await wait(()=>$('notice').textContent.includes('正在继续'),'resume');
 finish(0,{History:'move'});await transfer;
 assert(!api.busy&&!$('undoFile').disabled);assert.equal(api.undo,2);
 assert(!api.transferPathBusy('E:\\demo\\相册'));assert.deepEqual(f.errors,[]);
});
test('reserved destinations release per item, including duplicate targets and cancelled queue entries',async t=>{
 const {api,streams,finish,select,$,d,errors}=await fixture(t);
 const transfer=api.transferResources([file('演示.jpg'),file('演示.jpg','E:\\other'),file('last')],'F:\\dest','copy');
 await wait(()=>streams.length===1,'first');
 select('第二张.png');assert(!$('remove').disabled);
 const pending=api.transferResources([file('第二张.png')],'F:\\dest','copy');
 assert($('remove').disabled&&api.transferPathBusy('f:\\dest\\第二张.png'));
 $('operationsButton').click();d.querySelector('.operation-item [data-action=cancel]').click();await pending;
 assert(!$('remove').disabled&&!api.transferPathBusy('f:\\dest\\第二张.png'));
 select('演示.jpg');assert($('remove').disabled);
 finish(0);await wait(()=>streams.length===2&&!$('remove').disabled,'released first source');
 assert(api.transferPathBusy('f:\\dest\\演示.jpg'));
 finish(1);await wait(()=>streams.length===3,'last');
 assert(!api.transferPathBusy('f:\\dest\\演示.jpg'));assert(api.transferPathBusy('f:\\dest'));
 finish(2);await transfer;assert(!api.transferPathBusy('f:\\dest'));assert.deepEqual(errors,[]);
});
test('small-file batches protect the exact targets and mixed delete selections until publication',async t=>{
 let batch;
 const {api,select,streams,$,finish,writes,errors}=await fixture(t,{requestHook:({route})=>{
   if(route==='transfer-batch')return {ok:true,body:new ReadableStream({start(controller){batch=controller}})};
 }});
 const items=[file('演示.jpg'),...Array.from({length:64},(_,i)=>file('item'+i))];
 const task=api.transferResources(items,'F:\\dest','copy');
 await wait(()=>batch,'batch started');
 assert(api.transferPathBusy('F:\\dest\\item62'));assert(!api.transferPathBusy('F:\\dest\\item620'));
 $('selectAll').click();assert($('remove').disabled&&$('removePermanent').disabled);
 $('remove').click();$('removePermanent').click();assert(!$('deleteDialog').open);assert(!writes().length);
 $('clearSelection').click();select('演示.jpg');assert($('rename').disabled);
 batch.enqueue(new TextEncoder().encode('{"Finished":true,"Copied":64}\n'));batch.close();
 await wait(()=>streams.length===1&&!$('rename').disabled,'batch completed');
 assert(api.transferPathBusy('F:\\dest\\item63'));assert(!api.transferPathBusy('F:\\dest\\item62'));
 finish(0);await task;assert.deepEqual(errors,[]);
});
for(const partial of [false,true])test('150000-item copy retains unfinished paths and retry after '+(partial?'partial batch':'failed preflight'),async t=>{
 const {api,errors,calls}=await fixture(t,{
   extraScript:'window.qa={transferResources,get task(){return runningTransfer.task}}',
   transferPreviewHook:partial?undefined:()=>({ok:false,status:409,text:async()=>'preflight failed'}),
   requestHook:({route,body})=>{
     if(route==='transfer-batch')return {ok:true,body:new ReadableStream({start(controller){
       const result={Finished:true,Copied:1,CompletedPaths:[body.Items[0].Path],PartialError:'copy failed'};
       controller.enqueue(new TextEncoder().encode(JSON.stringify(result)+'\n'));controller.close();
     }})};
   }
 });
 const items=Array.from({length:150000},(_,i)=>file('item'+i));
 const transfer=api.transferResources(items,'F:\\dest','copy'),task=api.task;
 await transfer;
 assert.equal(calls.filter(c=>c.route==='transfer-batch').length,partial?1:0);
 assert.equal(task.result,'未完成');
 const done=partial?1:0;
 assert.equal(task.done,done);
 const {pending,copy}=task.details;
 assert.equal(pending.length,items.length-done);
 assert.equal(copy.retry.length,pending.length);
 assert(pending.every((path,i)=>path===items[i+done].Path&&copy.retry[i].Path===path));
 assert.deepEqual(errors,[]);
});
test('a transfer completing during a foreground rename leaves the new name selected',async t=>{
 let complete;
 const f=await fixture(t,{mutateHook:({body})=>new Promise(resolve=>{complete=()=>{
   Object.assign(f.entries[1],file(body.Name));
   resolve({ok:true,json:async()=>({History:'rename'})});
 }})});
 const {api,streams,finish,select,key,$,d}=f;
 const transfer=api.transferResources([file('arrival','D:\\other')],folder,'move');
 await wait(()=>streams.length===1,'moving');
 select('演示.jpg');key('F2');const input=$('inlineRenameInput');
 input.value='arrival';key('Enter');assert.equal($('inlineRenameError').textContent,notice);
 input.value='other.jpg';key('Enter');await wait(()=>!!complete,'rename in flight');
 f.entries.push(file('arrival'));finish(0,{History:'move',TargetName:'arrival'});await transfer;
 assert.equal(input,$('inlineRenameInput'));assert(input.readOnly);
 complete();await wait(()=>!$('inlineRenameInput')&&!$('newFolder').disabled,'done');
 assert.equal(d.querySelector('.entry.selected').dataset.path,folder+'\\other.jpg');
 assert.equal(api.undo,2);assert.deepEqual(f.errors,[]);
});
test('background verification never clears a newer delete notification',async t=>{
 const f=await fixture(t,{mutateHook:({body})=>{f.entries.splice(f.entries.findIndex(item=>item.Path===body.Path),1)}});
 const {api,streams,finish,send,select,key,$}=f;
 const transfer=api.transferResources([file('archive')],'F:\\dest','move');
 await wait(()=>streams.length===1,'started');
 select('第二张.png');key('Delete');assert(!$('deleteDialog').open);
 await wait(()=>!$('newFolder').disabled&&$('notice').textContent.includes('已移入回收站'),'deleted');
 const notice=$('notice').textContent;
 send(0,{Phase:'cleanup',Done:1,Total:4});
 await wait(()=>$('operationInfo').textContent.includes('25%'),'background progress');
 assert.equal($('notice').textContent,notice);assert(!$('noticeToast').hidden);
 finish(0);await transfer;assert.deepEqual(f.errors,[]);
});
test('upload protects nested target and parent paths, scoped to the active Windows share',async t=>{
 let release;
 const f=setup(false,{extraScript:qa,requestHook:({route})=>{
   if(route==='boot')return {ok:true,json:async()=>({Local:false,Platform:'windows',Roots:[{ID:'share',Name:'Share',Writable:true}]})};
   if(route==='upload-init')return new Promise(resolve=>{release=()=>resolve({ok:true,json:async()=>({ID:'session',Offset:0})})});
 }});
 t.after(()=>f.w.close());
 const {$,w,errors}=f;
 await wait(()=>$('entries').children.length&&!$('newFolder').disabled,'writable share');
 const upload=w.qa.uploadResumableFiles([{name:'test.jpg',webkitRelativePath:'相册/test.jpg',size:0,slice:()=>({arrayBuffer:async()=>new ArrayBuffer(0)})}]);
 await wait(()=>!!release,'upload started');
 assert(w.qa.transferPathBusy('相册'));assert(w.qa.transferPathBusy('相册/TEST.JPG'));
 assert(!w.qa.transferPathBusy('相册/another.jpg'));assert(!w.qa.transferPathBusy('相册/test.jpg',true,'elsewhere'));
 assert(!$('newFolder').disabled);
 release();await upload;assert(!w.qa.transferPathBusy('相册'));assert.deepEqual(errors,[]);
});
