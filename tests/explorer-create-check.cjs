const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
(async()=>{
 let reject=false,hold;
 const t=setup(true,{mutateHook:({body})=>{
  if(body.Action!=='create')return null;
  if(reject)return {ok:false,status:400,text:async()=>'目标已存在，不会覆盖'};
  return new Promise(resolve=>hold=()=>resolve(null));
 }});
 await wait(()=>t.$('entries').children.length,'initial');assert(t.$('newFile').disabled);
 t.$('location').value='E:\\demo';t.$('go').click();await wait(()=>!t.$('newFile').disabled,'directory ready');
 t.$('moreActions').querySelector('summary').click();t.$('newFile').click();await wait(()=>hold,'create accepted');
 assert(t.$('newFile').disabled);t.$('newFile').click();
 const requests=()=>t.calls.filter(c=>c.route==='mutate'&&c.body.Action==='create');
 assert.equal(requests().length,1);hold();await wait(()=>t.$('inlineRenameInput'),'created inline');
 const input=t.$('inlineRenameInput');
 assert.equal(input.value,'新建文件.txt');assert.equal(input.selectionEnd,4);
 assert.equal(requests()[0].body.Path,'E:\\demo');assert.equal(requests()[0].body.Version,'');assert(requests()[0].body.AutoName);
 input.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 assert(!t.$('inlineRenameInput'));assert(!t.$('fileEditor').open);
 assert.equal(t.calls.filter(c=>c.route==='mutate').length,1);
 reject=true;t.$('newFile').click();await wait(()=>!t.$('newFile').disabled&&t.$('notice').textContent.includes('不会覆盖'),'duplicate error');
 assert(!t.$('inlineRenameInput'));
 t.d.getElementById('entries').dispatchEvent(new t.w.MouseEvent('contextmenu',{bubbles:true,clientX:250,clientY:250}));
 const create=[...t.$('contextMenu').querySelectorAll('button')].find(b=>b.textContent==='新建');assert(create);create.click();
 const menu=[...t.$('contextSubmenu').querySelectorAll('button')].find(b=>b.textContent==='新建文件');assert(menu);assert(menu.querySelector('svg'));menu.click();
 await wait(()=>requests().length===3&&!t.$('newFile').disabled,'context menu action');assert.equal(t.errors.length,0,t.errors.map(String).join('\n'));t.dom.window.close();
 for(const writable of [false,true]){
   const g=setup(false,{roots:[{ID:'share-id',Name:'Demo',Writable:writable}]});
   await wait(()=>g.$('entries').children.length,'guest');assert.equal(g.$('newFile').disabled,!writable);
   g.$('entries').dispatchEvent(new g.w.MouseEvent('contextmenu',{bubbles:true,clientX:100,clientY:100}));
   const commands=[...g.$('contextMenu').querySelectorAll('button')];
   assert.equal(commands.some(b=>b.textContent==='新建'),writable);
   assert(!g.$('contextMenu').querySelector('.context-divider:first-child,.context-divider:last-child,.context-divider+.context-divider'));
   commands.find(b=>b.textContent==='排序方式').click();
   assert(g.$('contextSubmenu').textContent.includes('名称'));
   assert(!g.$('contextSubmenu').textContent.includes('比特率'));
   assert(!g.$('contextSubmenu').textContent.includes('时长'));
   g.dom.window.close();
 }
 console.log('PASS: new file menu/icon, computer-root and guest permissions, default name, duplicate-submit lock, selected directory, inline confirmation and error notice');
})().catch(error=>{console.error(error);process.exit(1)});
