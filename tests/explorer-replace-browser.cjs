// node tests/explorer-replace-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.waitForSelector('#entries .entry');
  for(const [action,keep] of [['copy',false],['move',false],['copy',true]]){
    const src=path.join(root,'src-'+action+keep),dst=path.join(root,'dst-'+action+keep);
    const marker=action+'-'+keep+'.txt';
    const names=[marker,'b.txt','folder'];
    const files=[marker,'b.txt',...Array.from({length:40},(_,i)=>'folder/'+i+'.txt')];
    for(const dir of [src,dst]){
      await fs.mkdir(path.join(dir,'folder'),{recursive:true});
      await Promise.all(files.map(name=>fs.writeFile(path.join(dir,name),dir===src?'incoming':'original')));
    }
    await navigate(page,src,marker);
    assert.equal(await page.evaluate(()=>path),src);
    await page.evaluate(({action,names,dst})=>{
      window.transferFinished=transferResources(rows.filter(r=>names.includes(r.Name)),dst,action);
    },{action,names,dst});
    const dialog=page.locator('dialog.transfer-comparison[open]');
    await dialog.waitFor();
    await dialog.locator('.conflict-bulk [data-policy="overwrite"]').click();
    const option=dialog.locator('#keepReplacedFiles'),confirm=dialog.locator('.dialog-actions .primary');
    assert(!await option.isChecked());
    assert.equal(await confirm.textContent(),'替换且不备份');
    if(keep)await option.check();
    await confirm.click();
    await page.evaluate(()=>window.transferFinished);
    for(const file of files)assert.equal(await fs.readFile(path.join(dst,file),'utf8'),'incoming');
    assert.equal((await fs.readdir(src)).length,action==='move'?0:3);
    const contents=await fs.readdir(dst,{recursive:true});
    const extra=contents.filter(p=>p.split(path.sep).some(segment=>segment.startsWith('.toolbox-')));
    if(keep){
      assert.equal(extra.filter(p=>p.endsWith('.txt')).length,files.length);
      await page.evaluate(()=>replayFiles(false));
      for(const file of files)assert.equal(await fs.readFile(path.join(dst,file),'utf8'),'original');
    }else{
      assert.deepEqual(extra,[]);
      assert.equal(await page.evaluate(()=>fileUndo.length),0);
      assert.match(await page.locator('#notice').textContent(),/已替换 42 个文件，未备份/);
    }
    console.log('PASS',action,keep?'retain and undo':'without retained backups',files.length,'files');
  }
  assert.deepEqual(errors,[]);
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
