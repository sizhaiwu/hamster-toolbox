const assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const {setup,unlock,wait,input}=require('./private-notes-check.cjs');
(async()=>{
 const t=setup(true,{width:390,viewport:{height:844,scale:1}});
 Object.defineProperty(t.w,'innerHeight',{value:844,configurable:true});await unlock(t);
 t.$('showList').click();assert(t.$('workspace').classList.contains('list-open'));assert.notEqual(t.d.activeElement,t.$('searchNotes'),'opening mobile list must not focus search or open keyboard');t.$('hideNotesList').click();
 t.$('markdown').focus();t.w.visualViewport.height=420;t.w.visualViewport.dispatchEvent(new t.w.Event('resize'));
 assert.equal(t.d.documentElement.style.getPropertyValue('--notes-viewport-height'),'420px');assert(t.d.body.classList.contains('notes-keyboard-open'));
 t.w.visualViewport.height=844;t.w.visualViewport.dispatchEvent(new t.w.Event('resize'));assert(!t.d.body.classList.contains('notes-keyboard-open'));
 t.w.visualViewport.scale=1.5;t.w.visualViewport.height=400;t.w.visualViewport.dispatchEvent(new t.w.Event('resize'));assert(!t.d.body.classList.contains('notes-keyboard-open'),'pinch zoom must not be treated as keyboard');assert.equal(t.d.documentElement.style.getPropertyValue('--notes-viewport-height'),'844px');
 t.$('newNote').click();await wait(()=>!t.$('markdown').disabled,'new note');
 input(t,'markdown','synthetic draft');assert.equal(t.w.hamsterRemoteLogoutBlocker(),'unsaved');
 t.$('save').click();await wait(()=>t.w.hamsterRemoteLogoutBlocker()===null,'saving enables sign out');
 assert.equal(t.errors.length,0,t.errors.join('\n'));t.dom.window.close();
 for(const page of ['index.html','explorer.html','notes.html']){
  const dom=new JSDOM(fs.readFileSync('web/'+page,'utf8'),{url:'http://localhost/?session=remote-test-only',runScripts:'outside-only'}),w=dom.window,d=w.document;let requests=0;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};
  w.fetch=async()=>{requests++;return{ok:false,status:500,text:async()=> 'synthetic logout failure'}};
  for(const file of ['ui-actions','remote-workspace'])w.eval(fs.readFileSync('web/'+file+'.js','utf8'));
  const menu=d.getElementById('remoteSessionMenu');assert(menu);assert(!menu.open);assert(!d.querySelector('.remote-workspace-bar'));assert(menu.closest('aside'),'session entry belongs in navigation, not over content');
  menu.open=true;const logout=menu.querySelector('button'),accept=()=>d.getElementById('toolboxConfirmAccept');
  let blocker=null;w.hamsterRemoteLogoutBlocker=()=>blocker;
  for(const [key,reason] of [['unsaved',/未保存/],['upload',/上传/]]){
   blocker=key;logout.click();assert.match(menu.querySelector('p').textContent,reason);assert(!accept());
  }
  blocker=null;logout.click();assert.equal(accept().textContent,'退出远程');assert(accept().classList.contains('danger'));
  d.getElementById('toolboxConfirmCancel').click();await Promise.resolve();assert.equal(requests,0,'cancel must preserve session');
  logout.click();blocker='unsaved';accept().click();await Promise.resolve();assert.equal(requests,0,'recheck pending changes after confirmation');
  blocker=null;logout.click();accept().dispatchEvent(new w.Event('pointerdown',{bubbles:true}));accept().click();await wait(()=>menu.querySelector('p').textContent==='synthetic logout failure','logout retry feedback');assert.equal(requests,1);assert(menu.open);assert(!logout.disabled);
  menu.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert(!menu.open);menu.open=true;d.body.dispatchEvent(new w.Event('pointerdown',{bubbles:true}));assert(!menu.open);dom.window.close();
 }
 console.log('PASS: mobile list does not focus search, keyboard viewport/pinch isolation, remote session menus in navigation, cancel/logout failure/Escape/outside close');
})().catch(error=>{console.error(error);process.exit(1)});
