// node tests/explorer-pane-preview-browser.cjs <executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry,tab,panes,checkSplit}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  // Encode the directory and file number in the PNG dimensions to detect
  // a stale image even when the title and the alt text changed correctly.
  const a=path.join(root,'Left'),b=path.join(root,'Right');
  for(const folder of [a,b]){
    await fs.mkdir(folder);
    const images=await page.evaluate(left=>Array.from({length:45},(_,index)=>{
      const canvas=document.createElement('canvas');
      canvas.width=80+index;canvas.height=left?64:80;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=left?'#6b72a5':'#6ba588';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      return canvas.toDataURL().split(',')[1];
    }),folder===a);
    for(const [i,png] of images.entries()){
      await fs.writeFile(path.join(folder,path.basename(folder)+'-'+(i+10)+'.png'),png,'base64');
    }
  }
  await page.waitForSelector('#entries .entry');
  await navigate(page,a,'Left-10.png');
  await page.click('#newTab');
  await entry(page,'Left-10.png').waitFor();
  await navigate(page,b,'Right-10.png');
  await tab(page,'Left').click();
  await entry(page,'Left-10.png').waitFor();
  await page.click('#paneToggle');
  await checkSplit(page,'Left-10.png',[b]);
  const second=page.frameLocator(panes);
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))));
  await settle();

  const state=scope=>scope.locator('html').evaluate(html=>{
    const doc=html.ownerDocument;
    return {
      path:doc.querySelector('#location').value,
      selected:[...doc.querySelectorAll('#entries .entry.selected')].map(item=>item.explorerEntry.Name),
      scroll:doc.defaultView.scrollY+doc.querySelector('#listingScroll').scrollTop,
    };
  });
  async function restored(scope,before){
    const after=await state(scope);
    assert.equal(after.path,before.path);
    assert.deepEqual(after.selected,before.selected);
    assert(Math.abs(after.scroll-before.scroll)<=2,'closing a preview must keep the list scroll position');
  }
  async function showing(scope,name){
    await scope.locator('#viewer[open] #viewerTitle').filter({hasText:name}).waitFor({state:'attached'});
    const image=scope.locator('#viewerBody img[src][alt="'+name+'"]').first();
    await image.waitFor();
    await image.evaluate(img=>img.decode());
    const number=Number(name.match(/\d+/)[0]);
    assert.deepEqual(await image.evaluate(img=>[img.naturalWidth,img.naturalHeight]),
      [70+number,name.startsWith('Left')?64:80]);
    assert.equal(await scope.locator('#viewerTitle').textContent(),name);
  }
  async function controls(scope,bounds){
    const box=await scope.locator('#viewerSurface').boundingBox();
    const title=await scope.locator('.viewer-header').boundingBox();
    assert(box&&title,'pane preview and title are visible');
    assert(Math.abs(box.x-bounds.x)<3&&Math.abs(box.width-bounds.width)<3,'preview must stay inside its own pane');
    assert(Math.abs(box.y-bounds.y)<3&&Math.abs(box.height-bounds.height)<3,'preview must leave the tab strip accessible');
    const reachable=async selector=>{
      const control=scope.locator(selector);
      const rect=await control.boundingBox();
      assert(rect&&rect.x>=box.x-1&&rect.x+rect.width<=box.x+box.width+1&&
        rect.y>=box.y-1&&rect.y+rect.height<=box.y+box.height+1,selector+' is inside the preview');
      await control.click({trial:true});
    };
    await page.mouse.move(box.x+box.width/2,box.y+5);
    await reachable('#viewerClose');
    const more=scope.locator('#viewerMore>summary');
    if(await more.isVisible()){
      await reachable('#viewerMore>summary');
      await more.click();
    }
    await reachable('#viewerQueueToggle');
    await reachable('#viewerDownload');
    await reachable('#zoomIn');
    if(await more.isVisible())await more.click();
    await tab(page,'Left').click({trial:true});
  }
  for(const size of [{width:1700,height:900},{width:1024,height:640}]){
    await page.setViewportSize(size);
    await settle();
    const main=await page.locator('#app>main').boundingBox();
    const right=await page.locator(panes).boundingBox();
    const left={x:main.x,y:right.y,width:main.width,height:right.height};
    // Different positions and filenames make a leaked navigation or selection visible.
    // Compact thumbnails can put the target in view before the first click.
    // Exercise restoration from a real nonzero position in both panes.
    for(const target of [entry(second,'Right-46.png'),entry(page,'Left-37.png')]){
      await target.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await target.click();
    }
    await settle();
    const startA=await state(page),startB=await state(second);
    assert(startA.scroll>0&&startB.scroll>0);
    assert.deepEqual(startA.selected,['Left-37.png']);
    assert.deepEqual(startB.selected,['Right-46.png']);
    await page.keyboard.press('Space');
    await showing(page,'Left-37.png');
    await controls(page,left);
    await restored(second,startB);
    await entry(second,'Right-46.png').click();
    await page.keyboard.press('Enter');
    await showing(second,'Right-46.png');
    await page.keyboard.press('ArrowDown');
    await showing(second,'Right-47.png');
    await showing(page,'Left-37.png');
    await controls(second,right);
    // The caption text may deliberately delegate hit testing to its header.
    await page.mouse.click(left.x+40,left.y+20);
    await page.keyboard.press('ArrowRight');
    await showing(page,'Left-38.png');
    await showing(second,'Right-47.png');
    await page.keyboard.press(size.width===1700?'Control+w':'Escape');
    await page.locator('#viewer[open]').waitFor({state:'detached'});
    await settle();
    await restored(page,startA);
    await showing(second,'Right-47.png');
    await page.mouse.move(right.x+right.width/2,right.y+5);
    if(size.width===1700){
      await second.locator('#viewerClose').focus();
      await page.keyboard.press('Control+w');
    }else await second.locator('#viewerClose').click();
    await second.locator('#viewer[open]').waitFor({state:'detached'});
    await settle();
    await restored(second,startB);
    await restored(page,startA);
    console.log('PASS independent pane previews, controls, keyboard navigation and scroll restoration at '+size.width+'px');
  }
  assert.deepEqual(errors,[]);
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
