const {runPaneTest}=require('./explorer-panes-browser.cjs');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises');
runPaneTest(async(page,root)=>{
 await page.waitForSelector('#entries .entry');
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 for(const width of [1360,390]){
  await page.setViewportSize({width,height:800});
  const result=await page.evaluate(async()=>{
   const n=2000,stamp='2026-01-01T00:00:00Z',plan={Policies:Array(n).fill('rename')},controller=new AbortController();
   const items=Array.from({length:n},(_,i)=>({plan,name:'album-'+i+'.jpg',conflict:{Size:98999,ExistingSize:100000,Modified:stamp,ExistingModified:stamp},position:i,choices:['rename','overwrite','skip']}));
   const choose=chooseTransferPlans(items,'scratch',controller.signal,'');
   const tick=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
   const list=document.querySelector('.conflict-list');await tick();
   const start=performance.now();
   list.querySelector('.conflict-row [data-policy=skip]').click();
   list.scrollTop=list.scrollHeight;await tick();
   const last=[...list.querySelectorAll('.conflict-name')].at(-1);
   const result={end:last.textContent,visible:last.getBoundingClientRect().top<list.getBoundingClientRect().bottom,
     ms:Math.round(performance.now()-start),nodes:list.querySelectorAll('*').length};
   list.scrollTop=0;await tick();
   result.saved=list.querySelector('.conflict-row [aria-pressed=true]').dataset.policy;
   document.querySelector('.conflict-bulk [data-policy=skip]').click();
   result.skips=plan.Policies.filter(p=>p==='skip').length;
   controller.abort();await choose;return result;
  });
  console.log(width,result);
  assert.equal(result.end,'album-1999.jpg');assert(result.visible);assert.equal(result.saved,'skip');assert.equal(result.skips,2000);assert(result.nodes<1000);
 }
 await page.setViewportSize({width:1360,height:800});
 for(const action of ['copy','move']){
  const src=path.join(root,action),target=path.join(root,action+'dest');
  await fs.mkdir(target);
  await fs.writeFile(path.join(target,'same (2).txt'),'existing');
  for(const [folder,name] of [['a','same.txt'],['b','same.txt'],['c','zz.txt'],['d','same (3).txt']]){
   await fs.mkdir(path.join(src,folder),{recursive:true});await fs.writeFile(path.join(src,folder,name),folder);
  }
  await page.evaluate(src=>navigate(src,{searchOverride:''}),src);
  await page.evaluate(async()=>{document.getElementById('searchRecursive').checked=true;await navigate(path,{remember:false,searchOverride:'*.txt'})});
  const job=page.evaluate(async({target,action})=>{
   selectPage();copySelectedResources(action);await navigate(target,{searchOverride:''});await pasteSelectedResources();
  },{target,action});
  const dialog=page.locator('.transfer-comparison');
  await dialog.waitFor({timeout:5000});
  assert.equal(await dialog.locator('.conflict-row').count(),1);
  assert(await dialog.locator('.conflict-row [data-policy=overwrite]').isDisabled());
  await dialog.locator('.dialog-actions .primary').click();await job;
  const contents=await Promise.all((await fs.readdir(target)).map(name=>fs.readFile(path.join(target,name),'utf8')));
  assert.deepEqual(contents.sort(),['a','b','c','d','existing']);
  assert.equal(await fs.readFile(path.join(target,'same (3).txt'),'utf8'),'d');
  assert.equal((await fs.readdir(src,{recursive:true})).length,action==='copy'?8:4);
  console.log('PASS',action,await fs.readdir(target));
 }
 assert.deepEqual(errors,[]);
}).catch(error=>{console.error(error);process.exitCode=1});
