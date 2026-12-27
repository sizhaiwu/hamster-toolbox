const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
const go=async(t,path)=>{t.$('location').value=path;t.$('go').click();await wait(()=>t.$('location').value===path&&!t.$('newFolder').disabled,'directory ready')};

function checkNotice(t,message,bad=false){
 const toast=t.$('noticeToast'),notice=t.$('notice');
 assert.equal(toast.hidden,false,'notice remains visible after the directory refresh');
 assert.equal(toast.classList.contains('error'),bad);
 assert.equal(notice.getAttribute('role'),bad?'alert':'status');
 if(typeof message==='string')assert.equal(notice.textContent,message);
 else assert.match(notice.textContent,message);
 t.$('dismissNotice').click();
 assert(toast.hidden);
}

async function checkDeleteRefreshNotices(){
 let delay=false,release;
 const t=setup(true,{listHook:({body})=>{
  if(delay&&body.Force)return new Promise(resolve=>{release=resolve});
 }});
 const {$,d}=t;
 try{
  await wait(()=>$('entries').children.length===1,'refresh fixture');
  await go(t,'E:\\demo');
  delay=true;
  for(const fail of [false,true]){
   d.querySelectorAll('.entry-open')[1].click();
   release=null;
   if(fail){$('removePermanent').click();assert($('deleteDialog').open)}
   const pending=$(fail?'deleteSave':'remove').onclick();
   assert(!$('deleteDialog').open);
   await wait(()=>!!release,'delete returned, directory read pending');
   const result=fail?'已永久删除 1 项':'已移入回收站 1 项';
   assert(!$('noticeToast').hidden);
   assert.equal($('notice').textContent,result,'result must be visible before refresh completes');
   if(fail)release({ok:false,status:400,text:async()=>'mock read failed'});
   else release(null);
   await pending;
   checkNotice(t,fail?result+'。目录刷新失败：mock read failed':result,fail);
  }
  assert.deepEqual(t.errors,[]);
 }finally{t.dom.window.close()}
}

async function checkOperationNotices(){
 let fail=false,completeDelete;
 const t=setup(true,{mutateHook:({body})=>{
  if(fail)return {ok:false,status:400,text:async()=>'fixture name conflict'};
  if(body.Action==='delete'&&!body.Permanent)return new Promise(resolve=>{completeDelete=()=>resolve(null)});
 }});
 const {$,d,calls}=t;
 // Capture the basic move handler before asynchronous boot installs streaming transfers.
 const basicMove=$('moveSave').onclick;
 const writes=()=>calls.filter(c=>c.route==='mutate'||c.route==='transfer');
 function select(...indexes){
  $('clearSelection').click();
  const entries=d.querySelectorAll('.entry-open');
  for(const index of indexes)entries[index].dispatchEvent(new t.w.MouseEvent('click',{bubbles:true,ctrlKey:true}));
 }
 try{
  await wait(()=>$('entries').children.length===1,'notice fixture');
  await go(t,'E:\\demo');
  $('dismissNotice').click();
  $('newFolder').click();$('nameCancel').click();
  assert.equal(writes().length,0);assert($('noticeToast').hidden);
  for(const [button,name,expected] of [
   ['newFolder','示例 & 资料','已新建文件夹：示例 & 资料'],
   ['newFile','demo.txt','已新建文件：demo.txt'],
   ['rename','样本.jpg','已重命名为：样本.jpg']
  ]){
   if(button==='rename')select(1);
   const rename=button==='rename',editing=()=>rename?!!$('inlineRenameInput'):$('nameDialog').open;
   $(button).click();assert(editing());
   const input=$(rename?'inlineRenameInput':'newName'),error=$(rename?'inlineRenameError':'nameError');
   const submit=()=>input.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
   input.value=name;
   fail=true;submit();await wait(()=>error.textContent==='fixture name conflict','name conflict');
   assert(editing());assert.equal(input.value,name);
   assert($('noticeToast').hidden,'name failure must not show a success toast');
   fail=false;submit();await wait(()=>!editing()&&!$('newFolder').disabled,'saved name');
   checkNotice(t,expected);
  }
  for(const permanent of [false,true]){
   select(1,2,3);
   const count=writes().length;
   if(permanent){
    $('removePermanent').click();assert($('deleteDialog').open);
    $('deleteCancel').click();assert(!$('deleteDialog').open);
    assert.equal(writes().length,count);assert($('noticeToast').hidden);
    $('removePermanent').click();assert($('deleteDialog').open);
    assert.equal(writes().length,count,'permanent deletion requires confirmation');
   }
   const pending=$(permanent?'deleteSave':'remove').onclick();
   assert(!$('deleteDialog').open);
   if(!permanent){
    await wait(()=>!$('noticeToast').hidden&&$('notice').textContent.includes('0/3'),'slow delete progress');
    completeDelete();
    await wait(()=>$('notice').textContent.includes('1/3')&&writes().length===count+2,'delete progress advances');
    $('dismissNotice').click();
    completeDelete();
    await wait(()=>writes().length===count+3,'last delete pending');
    assert($('noticeToast').hidden,'progress stays dismissed until the final result');
    completeDelete();
   }
   await pending;
   assert.deepEqual(writes().slice(count).map(c=>c.body.Permanent),[permanent,permanent,permanent]);
   checkNotice(t,permanent?'已永久删除 3 项':'已移入回收站 3 项');
  }
  select(1);
  const before=writes().length;
  $('move').click();$('moveCancel').click();
  assert.equal(writes().length,before);assert($('noticeToast').hidden);
  $('move').click();$('movePath').value='E:\\other';$('moveGo').click();
  await wait(()=>!$('moveSave').disabled&&$('movePath').value==='E:\\other','basic move path');
  await basicMove();
  assert.equal(writes().at(-1).route,'mutate');assert.equal(writes().at(-1).body.Action,'move');
  checkNotice(t,'已移动 1 项');
  assert.deepEqual(t.errors,[]);
 }finally{t.dom.window.close()}
}

(async()=>{
 await checkOperationNotices();
 await checkDeleteRefreshNotices();
 let release;
 const t=setup(true,{listHook:({body})=>{
  if(body.Path==='E:\\slow')return new Promise(resolve=>{release=()=>resolve({ok:true,json:async()=>({Path:'E:\\slow',Parent:'E:\\',Entries:[],Total:0,Offset:0})})});
  if(body.Path==='E:\\fast')return {ok:true,json:async()=>({Path:'E:\\fast',Parent:'E:\\',Entries:[],Total:201,Offset:body.Offset||0})};
 }});await wait(()=>t.$('entries').children.length===1,'initial locations');await go(t,'E:\\source');t.$('selectMode').click();t.d.querySelectorAll('.entry-check input')[1].click();t.$('move').click();await wait(()=>!t.$('moveSave').disabled,'first move target');
 t.$('movePath').value='E:\\slow';t.$('movePath').dispatchEvent(new t.w.Event('input'));assert.equal(t.$('moveSave').disabled,true,'typed target requires confirmation');t.$('moveGo').click();await wait(()=>Boolean(release),'slow move listing');assert.equal(t.$('moveSave').disabled,true,'must not move while a new target is loading');
 t.$('movePath').value='E:\\fast';t.$('moveGo').click();await wait(()=>t.$('movePath').value==='E:\\fast'&&!t.$('moveSave').disabled,'new target ready');release();await new Promise(resolve=>setTimeout(resolve,20));assert.equal(t.$('movePath').value,'E:\\fast','old response cannot replace the chosen target');assert.equal(t.$('moveNext').disabled,false);t.$('moveNext').click();await wait(()=>t.$('movePage').textContent==='2 / 2','move pagination');
 t.$('moveSave').click();await wait(()=>!t.$('moveDialog').open&&t.$('notice').textContent.includes('传输完成'),'move finished');
 checkNotice(t,/传输完成.*1 项/);
 const call=t.calls.find(call=>call.route==='transfer'&&call.body.Action==='move');assert(call.body.Target.startsWith('E:\\fast\\'));assert(t.calls.filter(call=>call.route==='list'&&call.body.DirectoriesOnly).length>=3);assert.equal(t.errors.length,0);t.dom.window.close();

 for(const action of ['move','delete']){
  const failure=setup(true,{mutateHook:()=>({ok:false,status:400,text:async()=>'fixture operation failed'})});await wait(()=>failure.$('entries').children.length===1,'failure fixture');await go(failure,'E:\\source');failure.$('selectMode').click();failure.d.querySelectorAll('.entry-check input')[1].click();failure.$(action==='move'?'move':'remove').click();
  if(action==='move'){
   await wait(()=>!failure.$('moveSave').disabled,'failure move target');
   failure.$('moveSave').click();
  }else assert(!failure.$('deleteDialog').open);
  await wait(()=>!failure.$(action==='move'?'moveDialog':'deleteDialog').open&&failure.$('notice').textContent.includes('fixture operation failed'),'failed operation returns to refreshed directory');
  if(action==='delete')assert.deepEqual(failure.calls.filter(c=>c.route==='mutate').map(c=>c.body.Permanent),[false],'failed recycling must never fall back to permanent deletion');
  checkNotice(failure,/未全部完成.*fixture operation failed/,true);
  assert.equal(failure.d.querySelectorAll('.entry-check input:checked').length,0);assert.equal(failure.errors.length,0);failure.dom.window.close();
 }
 console.log('PASS: create, rename, delete and move feedback, cancellation, move target isolation, loading lock, folder pagination and failed move/delete recovery');
})().catch(error=>{console.error(error);process.exitCode=1});
