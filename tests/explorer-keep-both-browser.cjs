// node tests/explorer-keep-both-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[],previews=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',req=>{
    if(!new URL(req.url()).pathname.endsWith('/api/transfer-preview'))return;
    const data=req.postDataJSON();
    if(data.Items)previews.push(data);
  });
  await page.waitForSelector('#entries .entry');
  for(const action of ['move','copy']){
    const src=path.join(root,'src-'+action),dst=path.join(root,'out-'+action);
    await fs.mkdir(src);
    await fs.mkdir(dst);
    // The incoming names that must be reserved are both in the next request.
    const names=['a.txt',...Array.from({length:63},(_,i)=>action+i+'.txt'),'a (2).txt','a (3).txt'];
    await Promise.all(names.map(name=>fs.writeFile(path.join(src,name),name)));
    await fs.writeFile(path.join(dst,'a.txt'),'original');
    await navigate(page,src,action+'1.txt');
    const offset=previews.length;
    // Force the same order regardless of the host's natural filename sort.
    await page.evaluate(({action,names,dst})=>{
      const byName=new Map(rows.map(item=>[item.Name,item]));
      window.transferFinished=transferResources(names.map(name=>byName.get(name)),dst,action);
    },{action,names,dst});
    const dialog=page.locator('dialog.transfer-comparison[open]');
    await dialog.waitFor();
    assert.deepEqual(previews.slice(offset).map(q=>q.Items.length),[64,2]);
    assert(previews[offset+1].Continue);
    await dialog.locator('.conflict-bulk [data-policy="rename"]').click();
    await dialog.locator('.dialog-actions .primary').click();
    await page.evaluate(()=>window.transferFinished);
    const read=(dir,name)=>fs.readFile(path.join(dir,name),'utf8');
    assert.equal(await read(dst,'a.txt'),'original');
    for(const name of names){
      assert.equal(await read(dst,name==='a.txt'?'a (4).txt':name),name);
      if(action==='copy')assert.equal(await read(src,name),name);
    }
    assert.equal((await fs.readdir(src)).length,action==='move'?0:names.length);
    assert.equal((await fs.readdir(dst)).length,names.length+1);
    console.log('PASS '+action+': keep both across 64+2 preview items, all 67 destination files verified');
  }
  assert.deepEqual(errors,[]);
}

runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
