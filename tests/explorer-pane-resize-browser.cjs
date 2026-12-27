// node tests/explorer-pane-resize-browser.cjs <executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry,tab,panes}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const a=path.join(root,'Left'),b=path.join(root,'Right');
  for(const folder of [a,b]){
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder,'sample.txt'),'temporary');
  }
  await page.setViewportSize({width:1680,height:770});
  await page.waitForSelector('#entries .entry');
  await navigate(page,a,'sample.txt');
  await page.click('#paneToggle');
  const second=page.frameLocator(panes);
  await entry(second,'sample.txt').waitFor();
  await second.locator('#explorerPathEdit').click();
  await second.locator('#location').fill(b);
  await second.locator('#go').click();
  await tab(page,'Right').waitFor();
  const divider=page.locator('.pane-separator');
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))));
  const geometry=()=>page.evaluate(()=>{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const frame=document.querySelector('#explorerPanes iframe');
    const doc=frame.contentDocument;
    return {
      start:rect('#app>main').left,end:rect('#app>main').right,
      divider:rect('.pane-separator').left,
      frame:frame.getBoundingClientRect().left,width:frame.getBoundingClientRect().width,
      margin:doc.querySelector('#app>main').getBoundingClientRect().left,
      listing:doc.getElementById('listingScroll').getBoundingClientRect().left,
      resizes:frame.contentWindow.resizeCount
    };
  });
  await settle();
  await second.locator('body').evaluate(body=>{
    const w=body.ownerDocument.defaultView;
    w.resizeCount=0;
    w.addEventListener('resize',()=>w.resizeCount++);
  });
  async function resize(delta,cancel=false){
    const before=await geometry();
    const box=await divider.boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+delta,y,{steps:14});
    await settle();
    const dragging=await geometry();
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle();
    const after=await geometry();
    assert(after.margin<1&&after.listing<20,'hidden sidebar must not reserve space: '+JSON.stringify(after));
    assert(Math.abs(after.divider-after.end)<2&&Math.abs(after.frame-after.divider-7)<1,'adjacent pane edges');
    assert(Math.abs(after.divider-before.divider-(cancel?0:delta))<2,'wrong divider position: '+JSON.stringify({before,after,delta,cancel}));
    assert.equal(dragging.resizes,before.resizes,'moving the guide must not repeatedly reflow the other pane');
    assert(after.resizes<=before.resizes+1,'at most one layout change per drag');
  }
  await resize(-210);
  await resize(320);
  await resize(-200,true);
  await page.setViewportSize({width:2040,height:770});
  await settle();
  await resize(-175);
  await divider.dblclick();
  await settle();
  const equal=await geometry();
  assert(Math.abs(equal.end-equal.start-equal.width)<2,'double-click resets widths');
  await page.evaluate(()=>{explorerOptions.scale='125';applyExplorerAppearance()});
  await settle();
  await resize(80);
  assert.deepEqual(errors,[]);
  console.log('PASS wide and narrow embedded panes, divider guide, cancel, reset, window resize and 125% zoom');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
