// node tests/explorer-group-drag-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const dir=path.join(root,'GroupedDrag'),folder='Inbox';
  await fs.mkdir(path.join(dir,folder),{recursive:true});
  for(let i=0;i<3;i++)await fs.writeFile(path.join(dir,folder,i+'.txt'),'');
  const names=Array.from({length:180},(_,i)=>(i<90?'A':'B')+String(i).padStart(3,'0')+'.txt');
  for(let i=0;i<names.length;i+=32){
    await Promise.all(names.slice(i,i+32).map(name=>fs.writeFile(path.join(dir,name),'')));
  }
  await page.waitForSelector('#entries .entry');
  await navigate(page,dir,folder);
  await page.evaluate(async()=>{
    showAll=true;sortKey='name';sortOrder='asc';sortGroup='sort';inlineFolders=true;
    await navigate(path,{force:true,remember:false,scroll:0});
    pauseLiveDirectory();
  });
  const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const chosen=()=>page.evaluate(()=>rows.filter(row=>selection.has(row.Path)).map(row=>row.Name));
  const {mouse}=page;
  for(const mode of ['list','compact']){
    await page.evaluate(layout=>{
      view=layout;selection.clear();selectionAnchor='';scrollTo(0,0);
      explorerOptions.scale=layout==='list'?'125':'90';applyExplorerAppearance();
      render();actions();
    },mode);
    await settle();
    await page.locator('#entries .entry-folder-expand').first().click();
    await page.waitForSelector('#expandedFolder button');
    await settle();
    // A variable-height inline panel comes immediately before the next
    // group heading. Neither the panel nor the heading is a file row.
    const box=await entry(page,folder).boundingBox();
    const label=await entry(page,folder).locator('.entry-title').boundingBox();
    const heading=await page.locator('#entries .entry-group-heading').nth(1).boundingBox();
    const first=await entry(page,names[0]).boundingBox();
    const endX=first.x+40;
    await mouse.move(label.x+label.width-20,box.y+box.height/2);
    await mouse.down();
    await mouse.move(endX,heading.y+heading.height/2,{steps:5});
    await page.waitForSelector('.explorer-marquee');
    await settle();
    assert.deepEqual(await chosen(),[folder],mode+' excludes inline children and group heading');
    await mouse.move(endX,first.y+first.height/2);
    await settle();
    assert.deepEqual(await chosen(),[folder,names[0]]);
    await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
    const last=entry(page,names.at(-3));
    await last.waitFor();
    await settle();
    const end=await last.boundingBox();
    assert(await page.locator('#expandedFolder').count(),'the expanded panel stays mounted');
    assert.equal(await entry(page,names[45]).count(),0,'intervening rows are virtualized');
    await mouse.move(endX,end.y+end.height/2);
    await mouse.up();
    assert.deepEqual(await chosen(),[folder,...names.slice(0,-2)],mode+' retains the expanded offset across groups');
    console.log('PASS',mode,'marquee across grouped rows with an expanded folder');
  }
  assert.deepEqual(errors,[]);
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
