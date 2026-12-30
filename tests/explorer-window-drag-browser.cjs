// node tests/explorer-window-drag-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(30000);
  const dir=path.join(await fs.realpath(root),'WindowDrag');
  const target=path.join(dir,'Inbox');
  await fs.mkdir(target,{recursive:true});
  const files=Array.from({length:1301},(_,i)=>'sample-'+String(i).padStart(4,'0')+'.txt');
  for(let i=0;i<files.length;i+=32){
    await Promise.all(files.slice(i,i+32).map(file=>fs.writeFile(path.join(dir,file),file)));
  }
  await page.waitForSelector('#entries .entry');
  await navigate(page,dir,'Inbox');
  await page.evaluate(async()=>{
    showAll=true;view='list';tileGap=16;
    window.hamsterDesktop={...window.hamsterDesktop,startFileDrag:async()=>{throw Error('unexpected external drag')}};
    await navigate(path,{force:true,remember:false,scroll:0});
  });
  const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const selected=()=>page.evaluate(()=>rows.flatMap((item,i)=>selection.has(item.Path)?[i]:[]));
  const {mouse,keyboard}=page;
  for(const mode of ['list','grid']){
    await page.evaluate(layout=>{
      selection.clear();selectionAnchor='';view=layout;scrollTo(0,0);render();actions();
    },mode);
    await settle();
    // Read the real boxes, independently of the window's index calculations.
    const {x,y,toX,toY,pitch,columns,mounted,total}=await page.evaluate(()=>{
      const boxes=Array.from(document.querySelectorAll('#entries .entry'),e=>e.getBoundingClientRect());
      const a=boxes[0],b=boxes[1],columns=boxes.findIndex(rect=>rect.top>a.top+1);
      const title=document.querySelector('#entries .entry-title').getBoundingClientRect();
      return {x:columns===1?title.right-20:(a.right+b.left)/2,y:a.top+a.height/2,
        toX:columns===1?a.left+40:b.left+b.width/2,toY:boxes[columns].top+a.height/2,
        pitch:boxes[columns].top-a.top,columns,mounted:boxes.length,total:rows.length};
    });
    assert.equal(total,files.length+1);
    assert(mounted<total/2,'only the visible cards and buffer should be mounted');
    assert(mode==='list'?columns===1:columns>1);
    await mouse.move(x,y);
    await mouse.down();
    await mouse.move(toX,toY,{steps:5});
    await page.waitForSelector('.explorer-marquee');
    const jump=Math.floor(total/columns/2);
    await page.evaluate(dy=>scrollBy(0,dy),jump*pitch);
    await settle();
    await mouse.up();
    const expected=Array.from({length:jump+2},(_,i)=>i*columns+(columns===1?0:1));
    assert.deepEqual(await selected(),expected,mode+' includes unmounted cards during a drag');
    await page.evaluate(()=>scrollTo(0,0));
    await settle();
    assert(await entry(page,columns===1?'Inbox':files[0]).evaluate(el=>!!el.closest('.entry.selected')));
    await keyboard.press('Escape');
    assert.deepEqual(await selected(),[]);
    console.log('PASS',mode,'marquee through',jump,'rows including offscreen cards');
    if(mode==='list'){
      await page.evaluate(()=>{inlineFolders=true;syncExplorerDisplayOptions()});
      const expand=page.locator('#entries .entry-folder-expand').first();
      await expand.click();
      await page.waitForFunction(()=>document.getElementById('expandedFolder')?.textContent.includes('空'));
      const below=await entry(page,files[0]).boundingBox();
      await mouse.move(x,below.y+below.height/2);
      await mouse.down();
      await mouse.move(below.x+40,below.y+below.height*2.5,{steps:5});
      await mouse.up();
      assert.deepEqual(await selected(),[1,2,3],'expanded panel does not shift the logical selection');
      await keyboard.press('Escape');
      await expand.click();
    }
  }
  // Pin the drag origin while scrolling far enough to evict every other card
  // in the last viewport. Drop into a real folder and verify both files.
  await page.locator('#entries').focus();
  await keyboard.press('End');
  const source=entry(page,files.at(-1)),dest=entry(page,'Inbox');
  await source.waitFor();
  await settle();
  const icon=await source.locator('.entry-icon').boundingBox();
  await mouse.move(icon.x+icon.width/2,icon.y+icon.height/2);
  await mouse.down();
  await mouse.move(icon.x+icon.width/2+25,icon.y+icon.height/2,{steps:6});
  await page.waitForSelector('body.explorer-resource-dragging');
  await keyboard.down('Control');
  await page.evaluate(()=>scrollTo(0,0));
  await dest.waitFor();
  await settle();
  assert(await page.evaluate(()=>explorerResourceDrag?.sourceCard?.isConnected),'origin kept during drag');
  const folder=await dest.boundingBox();
  await mouse.move(folder.x+20,folder.y+folder.height/2,{steps:8});
  await page.waitForSelector('.explorer-folder-drop-target');
  await mouse.up();
  await keyboard.up('Control');
  await page.waitForFunction(()=>!explorerResourceDrag&&!transferBusy());
  for(const folderPath of [target,dir])assert.equal(await fs.readFile(path.join(folderPath,files.at(-1)),'utf8'),files.at(-1));
  assert.deepEqual(errors,[]);
  console.log('PASS copy from final grid row to first folder across virtual windows');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
