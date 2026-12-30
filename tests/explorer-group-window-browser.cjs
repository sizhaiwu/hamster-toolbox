// node tests/explorer-group-window-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const dir=path.join(await fs.realpath(root),'Grouped');
  await fs.mkdir(dir);
  // Interleave extensions in name order. Include partially filled grid rows,
  // groups longer than a viewport, and a region dominated by one-file groups.
  const sizes=[1,2,281,...Array(150).fill(1),193];
  const groups=sizes.map((size,group)=>Array.from({length:size},(_,i)=>
    'item-'+String(i).padStart(3,'0')+'.g'+String(group).padStart(3,'0')));
  const names=groups.flat();
  for(let i=0;i<names.length;i+=32){
    await Promise.all(names.slice(i,i+32).map(name=>fs.writeFile(path.join(dir,name),'')));
  }
  await page.waitForSelector('#entries .entry');
  await navigate(page,dir,names[0]);
  await page.evaluate(async()=>{
    showAll=true;
    await changeExplorerArrangement('extension',sortFolders);
    pauseLiveDirectory();
  });
  assert.deepEqual(await page.evaluate(()=>rows.map(item=>item.Name)),names);
  const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const cards=page.locator('#entries .entry'),headings=page.locator('#entries .entry-group-heading');
  const height=()=>page.locator('#entries').evaluate(el=>el.getBoundingClientRect().height);
  const chosen=()=>page.evaluate(()=>rows.filter(item=>selection.has(item.Path)).map(item=>item.Name));
  const jump=async ratio=>{
    await page.evaluate(r=>scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*r),ratio);
    await settle();
  };
  async function press(key,expected){
    await page.keyboard.press(key);
    await settle();
    const current=await page.evaluate(()=>{
      const card=document.activeElement.closest('.entry.selected');
      if(!card)return null;
      const box=card.getBoundingClientRect();
      return {name:card.explorerEntry.Name,visible:box.top>=-1&&box.bottom<=innerHeight+1};
    });
    assert.deepEqual(current,{name:names.at(expected),visible:true},key+' moves to the expected grouped row');
  }
  for(const layout of ['list','compact','grid']){
    const grid=layout==='grid';
    await page.evaluate(mode=>{
      selection.clear();selectionAnchor='';scrollTo(0,0);
      listDensity=mode==='compact'?'compact':'standard';view=mode;tileGap=16;setView();actions();
    },layout);
    await settle();
    const initial=await height();
    assert.deepEqual((await headings.allTextContents()).slice(0,3),['.g000','.g001','.g002']);
    const [a,b,c,d,e]=await Promise.all(names.slice(0,5).map(name=>entry(page,name).boundingBox()));
    const second=await headings.filter({hasText:'.g001'}).boundingBox();
    assert(a.y+a.height<=second.y+1&&second.y+second.height<=b.y+1,'header separates groups');
    assert(c.y+c.height<d.y&&Math.abs(d.x-a.x)<1,'next group starts on a new line at the first column');
    assert(grid?Math.abs(b.y-c.y)<1:c.y>b.y,'the current layout controls columns inside each group');

    // Start in the second group and cross the next heading. In grid mode the
    // rectangle covers only the second column, leaving its first file untouched.
    const title=await entry(page,names[1]).locator('.entry-title').boundingBox();
    const x=grid?(b.x+b.width+c.x)/2:title.x+title.width-15;
    await page.mouse.move(x,b.y+b.height/2);
    await page.mouse.down();
    await page.mouse.move(grid?e.x+e.width/2:d.x+40,d.y+d.height/2,{steps:6});
    await page.mouse.up();
    assert.deepEqual(await chosen(),grid?[names[2],names[4]]:names.slice(1,4),'marquee skips the heading');
    await page.keyboard.press('Escape');
    // Repeat across the whole directory. Measure the column count from the
    // first long group, independently of virtual row/column calculations.
    const columns=await cards.evaluateAll(els=>{
      const sample=els.find(el=>el.explorerEntry.Name.endsWith('.g002'));
      const y=sample.getBoundingClientRect().top;
      return els.filter(el=>Math.abs(el.getBoundingClientRect().top-y)<1).length;
    });
    const endX=grid?e.x+e.width/2:d.x+40;
    await page.mouse.move(x,b.y+b.height/2);
    await page.mouse.down();
    await page.mouse.move(endX,d.y+d.height/2,{steps:5});
    await page.waitForSelector('.explorer-marquee');
    await jump(1);
    const last=await entry(page,names.at(-1)).boundingBox();
    await page.mouse.move(endX,last.y+last.height/2);
    await page.mouse.up();
    const expected=grid?groups.flatMap(group=>group.filter((_,i)=>i%columns===1)):names.slice(1);
    assert.deepEqual(await chosen(),expected,'marquee keeps the same column across offscreen groups');
    await page.keyboard.press('Escape');
    await page.locator('#entries').focus();
    await press('Home',0);
    await press('ArrowDown',1);
    if(grid){
      await press('ArrowRight',2);
      await press('ArrowUp',0);
      await press('ArrowDown',1);
      await press('ArrowDown',3);
      await press('ArrowUp',1);
    }
    await press('Shift+End',-1);
    assert.deepEqual(await chosen(),names.slice(1),'range includes items in unmounted groups');
    await page.keyboard.press('Control+a');
    assert.deepEqual(await chosen(),names);
    let sawSingleton=false;
    for(const ratio of [.1,.3,.5,.65,.9,1,0]){
      await jump(ratio);
      assert(Math.abs((await height())-initial)<2,layout+' grouped height changed after scroll to '+ratio);
      const visible=await page.evaluate(()=>{
        const inView=el=>{const box=el.getBoundingClientRect();return box.bottom>0&&box.top<innerHeight};
        const entries=Array.from(document.querySelectorAll('#entries .entry')).filter(inView);
        return {names:entries.map(el=>el.explorerEntry.Name),selected:entries.every(el=>el.classList.contains('selected')),
          labels:Array.from(document.querySelectorAll('#entries .entry-group-heading')).filter(inView).map(h=>h.textContent)};
      });
      assert(visible.names.length&&visible.selected,'selected cards populate the viewport during jumps');
      const start=names.indexOf(visible.names[0]);
      assert.deepEqual(visible.names,names.slice(start,start+visible.names.length),'no skipped or duplicated visible cards');
      for(const label of visible.labels.slice(1,-1)){
        assert(visible.names.some(name=>name.endsWith(label)),'heading matches a visible file '+label);
        if(label>='.g003'&&label<'.g153')sawSingleton=true;
      }
      assert(await cards.count()<names.length/3,'offscreen cards should be virtualized');
      assert(await headings.count()<sizes.length/2,'offscreen headings should be virtualized');
    }
    assert(sawSingleton,'visited the one-file groups');
    await page.setViewportSize({width:920,height:800});
    await settle();
    if(grid)assert(await height()>initial,'narrow grid wraps each group independently');
    await page.locator('#entries').focus();
    await press('Home',0);
    await press('End',-1);
    await page.setViewportSize({width:1700,height:900});
    await jump(0);
    assert(Math.abs((await height())-initial)<2,'restoring width restores the original height');
    console.log('PASS',layout,'group headings, marquee, focus, offscreen selection, jumps and resize');
  }
  // Jump twice and act before the idle timer fires. The button under the
  // pointer must keep its identity as the rest of the controls are mounted.
  const quick=await page.evaluate(async()=>{
    selection.clear();actions();document.getElementById('entries').focus();
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const jump=async fraction=>{
      scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*fraction);
      await frame();await frame();
    };
    await jump(.18);
    const first=new Map(selectionCards.map(c=>[c.open,c.path]));
    await jump(.96);
    const tile=selectionCards.find(c=>c.quickTitle&&first.has(c.open)&&first.get(c.open)!==c.path);
    if(!tile)return {reused:false};
    const {card,open,path}=tile;
    const title=tile.quickTitle.textContent;
    open.click();
    return {reused:true,titleOK:title===card.explorerEntry.Name,
      identity:open.isConnected&&tile.open===open&&card.dataset.path===path&&!!tile.more&&!!tile.check,
      correct:selection.size===1&&selection.has(path)&&open.getAttribute('aria-label').includes(title)};
  });
  assert.deepEqual(quick,{reused:true,titleOK:true,identity:true,correct:true});
  console.log('PASS immediate click targets the current file on a recycled grid button');
  await page.evaluate(()=>changeExplorerArrangement('none',sortFolders));
  assert.equal(await headings.count(),0);
  assert(await cards.count()<names.length/3,'removing grouping keeps virtualization');
  assert.deepEqual(errors,[]);
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
