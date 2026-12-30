// node tests/explorer-live-sizes-browser.cjs <toolbox executable>
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
runPaneTest(async(page,root)=>{
 const dir=path.join(root,'live'),folder=path.join(dir,'growing'),nested=path.join(folder,'child');
 await fs.mkdir(nested,{recursive:true});
 await fs.mkdir(path.join(dir,'stable'));
 const block=Buffer.alloc(1024);
 const file=path.join(nested,'append.bin');
 await fs.writeFile(file,block);
 const counts={growing:0,stable:0,lists:0};
 page.on('request',r=>{
  if(!r.url().includes('/api/'))return;
  const data=r.postDataJSON();
  if(!data?.Path)return;
  if(r.url().endsWith('/properties-size'))counts[path.basename(data.Path)]++;
  if(r.url().endsWith('/list')&&data.Path===dir)counts.lists++;
 });
 await page.waitForFunction(()=>typeof boot!=='undefined'&&boot&&!loading);
 await navigate(page,dir,'growing');
 await page.locator('.layout-shortcut[data-layout=list]').click();
 const read=()=>page.evaluate(()=>[...document.querySelectorAll('#entries>.entry')].find(c=>c.explorerEntry.Name==='growing')?.querySelector('.entry-meta')?.textContent);
 await page.waitForFunction(()=>[...document.querySelectorAll('#entries>.entry')].some(c=>c.querySelector('.entry-meta')?.textContent==='1.00 KiB'));
 await page.waitForTimeout(500);
 // Windows may deliver a final WRITE for the freshly created fixture just
 // after the watcher attaches. Measure reloads during the writes below.
 const listsBeforeWrites=counts.lists;
 assert(listsBeforeWrites>0);
 const start=Date.now(),samples=[];
 for(let i=0;i<30;i++){
  if(i<15)await fs.appendFile(file,block);
  else await fs.writeFile(path.join(nested,'file'+i),block);
  await page.waitForTimeout(110);
  const size=await read();
  if(samples.at(-1)?.[1]!==size)samples.push([Date.now()-start,size]);
 }
 await page.waitForTimeout(1600);
 const final=await read();
 console.log(JSON.stringify({samples,final,counts}));
 assert.equal(final,'31.00 KiB');
 assert(samples.length>=3&&samples.every(([,v])=>v?.endsWith('KiB')));
 assert.equal(counts.stable,1);
 assert.equal(counts.lists,listsBeforeWrites,'nested writes must not reload the parent');
 await fs.writeFile(path.join(folder,'direct'),block);
 await page.waitForFunction(()=>[...document.querySelectorAll('#entries>.entry')].some(c=>c.querySelector('.entry-meta')?.textContent==='32.00 KiB'));
 await fs.unlink(file);
 await page.waitForFunction(()=>[...document.querySelectorAll('#entries>.entry')].some(c=>c.querySelector('.entry-meta')?.textContent==='16.00 KiB'));
 console.log('PASS direct writes and nested deletion',counts);
}).catch(e=>{console.error(e);process.exitCode=1});
