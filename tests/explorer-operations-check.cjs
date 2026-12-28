const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');

const response=value=>({ok:true,status:200,json:async()=>value});
const encoder=new TextEncoder();
async function checkOperations(){
 const controls=[],history=[];
 let stream;
 const t=setup(true,{
  extraScript:'window.qa={transferResources,uploadResumableFiles,fileUndo,fileRedo}',
  requestHook:({route,body})=>{
   if(route==='upload-init')return response({ID:'a'.repeat(48),Offset:0});
   if(route==='upload-finish')return response({OK:true});
   if(route==='transfer-control'){
    controls.push(body);
    return response({OK:true});
   }
   if(route==='file-history'){
    history.push(body);
    return response({OK:true,Completed:1});
   }
  },
  // Deliver each NDJSON frame only after checking the previous UI state.
  transferHook:()=>({ok:true,body:new ReadableStream({start(controller){stream=controller}})})
 });
 const {$,d,w}=t,qa=w.qa;
 const rows=()=>[...$('operationsList').querySelectorAll('.operation-item')];
 const row=name=>rows().find(item=>item.textContent.includes(name));
 const button=(name,action)=>row(name)?.querySelector('[data-action="'+action+'"]');
 const ready=(name,action)=>{
  const b=button(name,action);
  return b&&!b.disabled&&!b.closest('[hidden]');
 };
 const openPanel=async()=>{
  const visible=()=>!$('operationsPanel').hidden&&(!$('operationsPanel').matches('dialog')||$('operationsPanel').open);
  if(!visible())$('operationsButton').click();
  await wait(visible,'operations panel opens');
 };
 const click=async(name,action)=>{
  await openPanel();
  await wait(()=>ready(name,action),name+' enables '+action);
  button(name,action).click();
 };
 const send=event=>stream.enqueue(encoder.encode(JSON.stringify(event)+'\n'));
 const start=async(name,id,action='copy')=>{
  stream=null;
  const item={Name:name,Path:'E:\\demo\\'+name,Version:'fixture',Size:4096};
  const pending=qa.transferResources([item],'P:\\target',action);
  await wait(()=>stream&&!$('uploadProgress').hidden,'transfer card appears for '+name);
  assert($('uploadProgress').textContent.includes(name),'card identifies '+name);
  assert.equal($('uploadBar').value,0,'new transfer resets progress');
  send({Control:id});
  await wait(()=>!$('pauseTransfer').hidden,'control token enables pausing');
  return async result=>{
   send({Finished:true,...result});stream.close();
   await pending;
   assert($('uploadProgress').hidden,'finished card closes');
   assert($('pauseTransfer').hidden);
   assert(!$('cancelUpload').disabled);
   await openPanel();
   await wait(()=>row(name),'terminal record for '+name);
   assert(!ready(name,'pause')&&!ready(name,'cancel'),'terminal record has no active transfer controls');
  };
 };
 try{
  await wait(()=>$('entries').children.length,'initial drive list');
  $('location').value='E:\\demo';$('go').click();
  await wait(()=>!$('newFolder').disabled,'writable directory');
  for(const id of ['operationsButton','operationsPanel','operationsList','clearOperations','uploadProgress','uploadBar','pauseTransfer','cancelUpload']){
   assert($(id),'missing #'+id);
  }
  assert($('uploadProgress').hidden);
  assert(!$('operationsButton').hidden);
  const name='图集 & 旅行.jpg';
  const complete=await start(name,'copy-1');
  send({Phase:'copy',Done:1024,Total:4096});
  await wait(()=>$('uploadBar').value===25,'card shows 25%');
  await openPanel();
  await wait(()=>row(name)?.textContent.includes('25%')||row(name)?.querySelector('progress')?.position===0.25,'list shows 25%');
  assert.equal(rows().length,1);
  await click(name,'pause');
  await wait(()=>controls.length===1&&$('pauseTransfer').textContent.includes('继续'),'pause from list updates card');
  assert.deepEqual(controls[0],{ID:'copy-1',Paused:true});
  await wait(()=>row(name)?.textContent.includes('继续'),'list offers resume');
  await click(name,'pause');
  await wait(()=>controls.length===2&&$('pauseTransfer').textContent.includes('暂停'),'resume from list updates card');
  assert.deepEqual(controls[1],{ID:'copy-1',Paused:false});
  send({Phase:'copy',Done:3072,Total:4096});
  await wait(()=>$('uploadBar').value===75,'progress after resume');
  send({Phase:'verify',Done:128,Total:4096,FilesDone:3,FilesTotal:4});
  await wait(()=>$('operationInfo').textContent.includes('3 / 4 个文件'),'verified file count');
  assert.equal($('uploadBar').value,75,'verification bytes must not reset copy progress');
  assert.match($('operationInfo').textContent,/传输中 75%/,'short checks keep the stable transfer caption');
  const statusNode=row(name).querySelector('.operation-status');
  await wait(()=>$('operationInfo').textContent.includes('正在校验'),'sustained check is visible even without another progress frame');
  assert.equal(row(name).querySelector('.operation-status'),statusNode);
  assert.match(statusNode.textContent,/正在校验/);
  await complete({History:'undo-copy'});
  assert.match(row(name).textContent,/完成|成功/);
  await click(name,'undo');
  await wait(()=>qa.fileRedo.length===1,'undo populates redo stack');
  assert.deepEqual(history[0],{ID:'undo-copy',Redo:false});
  await click(name,'redo');
  await wait(()=>qa.fileUndo.length===1,'redo restores undo stack');
  await openPanel();
  await wait(()=>ready(name,'undo'),'redo enables undo again');
  assert.deepEqual(history[1],{ID:'undo-copy',Redo:true});
  assert.equal(history.length,2);

  const aborted='取消测试.mp4';
  const cancel=await start(aborted,'move-2','move');
  await openPanel();
  await wait(()=>rows().length>=2&&row(aborted),'new and past operations coexist');
  $('clearOperations').click();
  await wait(()=>rows().length===1&&row(aborted),'clearing completed operations preserves active work');
  await click(aborted,'cancel');
  await wait(()=>controls.length===3,'cancel reaches the active transfer');
  assert.deepEqual(controls[2],{ID:'move-2',Cancel:true});
  await cancel({Cancelled:true,Error:'context canceled'});
  assert.match(row(aborted).textContent,/取消/);
  assert(!ready(aborted,'undo'));

  const broken='失败测试.txt';
  const fail=await start(broken,'copy-3');
  await fail({Error:'fixture <b>blocked</b>'});
  assert.match(row(broken).textContent,/失败|未完成|未全部完成|异常|blocked/);
  assert(!ready(broken,'undo'));
  assert(![...d.querySelectorAll('#operationsList b')].some(b=>b.textContent==='blocked'),'error text must not become markup');
  assert.equal(controls.length,3);
  assert(row(aborted),'failed transfer retains the earlier cancellation');
  $('clearOperations').click();
  await wait(()=>rows().length===0,'clear terminal records');

  const folders=['图集 NO.191','图集 NO.192','图集 NO.193'].map(Name=>({
   Name,Path:'E:\\demo\\'+Name,Version:'fixture',Dir:true
  }));
  stream=null;
  const move=qa.transferResources(folders,'P:\\target','move','',{action:'move',items:folders});
  await openPanel();
  const copyItems=[{Name:'副本.txt',Path:'E:\\demo\\副本.txt',Version:'fixture',Size:100}];
  const copy=qa.transferResources(copyItems,'P:\\target','copy','',{action:'copy',items:copyItems});
  assert.match(row('副本.txt').textContent,/复制/);
  assert(row('副本.txt').querySelector('[data-icon="copy"]'));
  let titleNode;
  for(const [index,folder] of folders.entries()){
   await wait(()=>stream,'start directory '+index);
   send({Control:'dir-'+index});
   send({Phase:'copy',Done:50,Total:100});
   await wait(()=>!$('pauseTransfer').hidden&&$('operationInfo').textContent.includes(index+'/3 项')&&$('operationTitle').textContent.includes(folder.Name),'current directory '+index);
   const caption=$('operationTitle').textContent;
   assert.match(caption,/剪切/);
   assert($('operationIcon').querySelector('[data-icon="cut"]'));
   assert.equal($('operationTitle').title,caption);
   const current=rows().find(item=>item.classList.contains('operation-active'));
   const title=current.querySelector('.operation-name');
   assert.equal(title.textContent,caption);
   assert.equal(title.title,caption);
   assert.equal(current.querySelector('progress').getAttribute('aria-label'),caption);
   if(titleNode)assert.equal(title,titleNode,'changing directories should not rebuild the row');
   titleNode=title;
   send({Finished:true});stream.close();stream=null;
  }
  await move;
  await wait(()=>stream&&$('operationTitle').textContent.includes('副本.txt'),'queued copy starts');
  assert.match($('operationTitle').textContent,/复制/);
  assert($('operationIcon').querySelector('[data-icon="copy"]'));
  send({Finished:true});stream.close();await copy;
  await openPanel();
  assert.match(row(folders[0].Name).textContent,/剪切.*已完成/,'history keeps the batch summary');
  assert.match(row('副本.txt').textContent,/复制.*已完成/);

  const chunks=[];
  w.XMLHttpRequest=class{
   constructor(){this.upload={}}
   open(){} setRequestHeader(){}
   send(data){chunks.push({data,xhr:this})}
   abort(){this.onabort()}
  };
  const upload=qa.uploadResumableFiles([new Blob([new Uint8Array(4194305)])].map(blob=>({
   name:'demo.dat',size:blob.size,slice:blob.slice.bind(blob)
  })));
  await wait(()=>chunks.length===1,'first upload chunk');
  const finishChunk=(chunk,offset)=>{
   const xhr=chunk.xhr;xhr.status=200;xhr.responseText=JSON.stringify({Offset:offset});xhr.onload();
  };
  $('pauseQueue').click();
  finishChunk(chunks[0],4194304);
  await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(chunks.length,1,'must pause between chunks');
  assert.match(row('demo.dat').textContent,/已暂停/);
  $('pauseQueue').click();
  await wait(()=>chunks.length===2,'second upload chunk');
  finishChunk(chunks[1],4194305);await upload;
  assert.match(row('demo.dat').textContent,/已完成/);
  assert.equal(controls.length,3,'uploads do not share local transfer handles');
  assert.deepEqual(t.errors,[]);
 }finally{w.close()}
}
checkOperations().then(()=>console.log('PASS: explorer transfer card, operations panel, pause/resume, history, cancellation, failure and clearing')).catch(error=>{console.error(error);process.exitCode=1});
