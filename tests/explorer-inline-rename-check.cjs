const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
const folder='E:\\demo',file='archive.tar.gz';
const extraEntries=[{Name:file,Path:folder+'\\'+file,Kind:'file'},{Name:'.config',Path:folder+'\\.config',Kind:'file'}];
const key=(w,input,key,extra={})=>input.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));

(async()=>{
 let release;
 const t=setup(true,{extraEntries,mutateHook({body}){
   if(body.Name==='existing.txt')return {ok:false,status:409,text:async()=>'conflict'};
   return new Promise(resolve=>{release=()=>{
     const item=t.entries.find(item=>item.Path===body.Path);
     item.Name=body.Name;item.Path=folder+'\\'+body.Name;
     resolve({ok:true,json:async()=>({OK:true,History:'test-history'})});
   }});
 }});
 const {w,d,$,calls}=t;
 const writes=()=>calls.filter(c=>c.route==='mutate');
 function edit(index){
   const trigger=d.querySelectorAll('.entry-open')[index];trigger.click();trigger.focus();
   key(w,trigger,'F2');
   const input=$('inlineRenameInput');
   assert(!d.querySelector('dialog[open]'));assert.equal(input.closest('.entry'),trigger.closest('.entry'));
   assert(!input.closest('button'),'the rename input must not be a child of the open button');
   assert.equal(d.activeElement,input);
   return input;
 }
 try{
   await wait(()=>$('entries').children.length===1,'initial listing');
   $('location').value=folder;$('go').click();await wait(()=>!$('newFolder').disabled,'directory');
   for(const [index,stem] of [[0,'相册'],[4,'archive.tar'],[5,'.config']]){
     const input=edit(index);
     assert.equal(input.value.slice(input.selectionStart,input.selectionEnd),stem);
     input.value='should-not-save';key(w,input,'Enter',{isComposing:true});key(w,input,'Escape',{keyCode:229});
     assert.equal(input,$('inlineRenameInput'));
     key(w,input,'Escape');assert(!$('inlineRenameInput'));
   }
   const pasted=edit(1);
   pasted.value='one\ntwo.jpg';pasted.dispatchEvent(new w.Event('input'));
   assert.equal(pasted.value,'onetwo.jpg');key(w,pasted,'Escape');
   edit(1).blur();assert(!$('inlineRenameInput'));assert.equal(writes().length,0);
   const input=edit(4);
   input.value='existing.txt';key(w,input,'Enter');
   await wait(()=>$('inlineRenameError').textContent==='conflict','show error in place');
   assert.equal(d.activeElement,input);assert.equal(input.value,'existing.txt');
   // Selection changes from hover, keyboard, or another control must not
   // retarget a pending rename. File version and full original path travel together.
   d.querySelectorAll('.entry-open')[2].click();
   input.value='new $&.gz';input.dispatchEvent(new w.Event('input'));
   $('entries').dispatchEvent(new w.MouseEvent('pointerdown',{bubbles:true,cancelable:true}));
   await wait(()=>!!release,'single blur submission');
   key(w,input,'Enter');
   assert.equal(writes().length,2);
   assert.deepEqual(writes()[1].body,{Action:'rename',Path:folder+'\\'+file,Name:'new $&.gz',Version:'fixture-version'});
   release();await wait(()=>!$('inlineRenameInput')&&!$('newFolder').disabled,'saved');
   assert.equal(d.querySelector('.entry.selected').dataset.path,folder+'\\new $&.gz');
   assert.equal($('notice').textContent,'已重命名为：new $&.gz');
   const stale=edit(2);stale.value='stale.png';
   $('newTab').click();await wait(()=>!$('inlineRenameInput')&&!$('newFolder').disabled,'tab replaced');
   stale.blur();key(w,stale,'Enter');assert.equal(writes().length,2);
   assert.deepEqual(t.errors,[]);
 }finally{w.close()}
 const guest=setup(false);
 try{
   await wait(()=>guest.$('entries').childElementCount,'guest');
   const trigger=guest.d.querySelectorAll('.entry-open')[1];trigger.click();trigger.focus();
   key(guest.w,trigger,'F2');assert(!guest.$('inlineRenameInput'));
 }finally{guest.w.close()}
 console.log('PASS inline rename selection, IME, cancel, conflict, blur, target binding, stale tab and guest permissions');
})().catch(error=>{console.error(error);process.exitCode=1});
