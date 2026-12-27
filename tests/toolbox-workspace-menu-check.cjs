const assert=require('node:assert/strict');
const {createUI,until}=require('./ui-check.cjs');

(async()=>{
 const calls=[];
 const dom=createUI(18895,true,1024,w=>{
  w.history.replaceState(null,'','/?session=a%2Bb%26c&path=private&extra=1#sensitive');
  w.open=(...args)=>calls.push(args);
 });
 const w=dom.window,d=w.document,$=id=>d.getElementById(id);
 try{
  await until(()=>!$('preview').disabled,'homepage ready');
  const menu=$('workspaceMenu'),action=$('workspaceOpenWindow');
  const context=target=>target.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:1010,clientY:760}));
  const key=(target,key,options={})=>target.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));
  menu.getBoundingClientRect=()=>new w.DOMRect(0,0,180,50);
  assert(menu.hidden);
  for(const [id,path] of Object.entries({openFiles:'/files/',openNotes:'/notes/',openSchedules:'/schedules.html',openServers:'/servers.html',openDocker:'/docker.html'})){
   const link=$(id),url=new URL(link.href);
   assert.equal(url.origin,w.location.origin);
   assert.equal(url.pathname,path);
   assert.deepEqual([...url.searchParams],[['session','a+b&c']]);
   assert.equal(url.hash,'');
   assert.equal(link.target,'','ordinary links open in place');
   let cancelled;
   w.addEventListener('click',event=>{cancelled=event.defaultPrevented;event.preventDefault()},{once:true});
   const count=calls.length;
   link.click();
   assert.equal(cancelled,false);
   assert.equal(calls.length,count);
   assert.equal(context(link.firstElementChild),false);
   assert(!menu.hidden);
   assert.equal(d.activeElement,action);
   assert.equal(link.getAttribute('aria-expanded'),'true');
   assert.equal(menu.getAttribute('aria-labelledby'),id);
   assert(parseFloat(menu.style.left)+180<=w.innerWidth&&parseFloat(menu.style.top)+50<=w.innerHeight);
   action.click();
   assert(menu.hidden);
   assert.equal(calls.length,count+1);
   const [address,target,flags]=calls.at(-1);
   assert.equal(address,url.href);
   assert.equal(target,'_blank');
   for(const option of ['popup','noopener','noreferrer'])assert(flags.split(',').includes(option));
  }
  assert(context(d.querySelector('#nav button[data-tool]')),'non-workspace menus remain unchanged');
  key($('openFiles'),'F10',{shiftKey:true});
  assert(!menu.hidden);
  key(action,'Escape');
  assert(menu.hidden&&d.activeElement===$('openFiles'));
  context($('openFiles'));
  d.body.dispatchEvent(new w.MouseEvent('pointerdown',{bubbles:true}));
  assert(menu.hidden);
  context($('openFiles'));context($('openDocker'));
  $('openDocker').href='https://example.invalid/';
  action.click();
  assert.equal(calls.length,6);
  assert.equal(calls.at(-1)[0],calls[4][0],'reopened menu uses only the trusted destination');
  context($('openNotes'));
  w.dispatchEvent(new w.Event('blur'));
  assert(menu.hidden);
  console.log('PASS: workspace context menu, same-origin windows, keyboard dismissal and ordinary navigation');
 }finally{await new Promise(resolve=>setImmediate(resolve));w.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
