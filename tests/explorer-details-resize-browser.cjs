// node tests/explorer-details-resize-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {runPaneTest,entry,navigate}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if(r.url().includes('/api/preferences')&&r.method()==='POST'){
      const change=r.postDataJSON();
      if(['detailsWidth','detailsHeight','previewHeight'].some(k=>k in change))writes.push(change);
    }
  });
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const box=(selector,scope=page)=>scope.locator(selector).boundingBox();
  const near=(actual,wanted)=>assert(Math.abs(actual-wanted)<2,'expected '+wanted+' got '+actual);
  async function drag(handle,x,y,cancel=false,scope=page){
    const b=await box(handle,scope);
    assert(b&&b.width&&b.height,handle+' is visible');
    const left=b.x+b.width/2,top=b.y+b.height/2;
    await page.mouse.move(left,top);await page.mouse.down();
    await page.mouse.move(left+x,top+y,{steps:6});
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up();await settle();
    await scope.locator('#detailsPane').evaluate(()=>preferenceWrites);
  }
  const name='example.png';
  await fs.writeFile(path.join(root,name),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
  await page.setViewportSize({width:1520,height:900});
  await navigate(page,root,name);
  await page.click('.layout-shortcut[data-layout=list]');
  await page.click('#detailsToggle');
  const initial=(await box('#detailsPane')).width;
  await drag('#detailsResize',-145,0);
  const wide=await box('#detailsPane');
  near(wide.width,initial+145);
  assert.equal(writes.length,1);
  await drag('#detailsResize',64,0,true);
  near((await box('#detailsPane')).width,wide.width);assert.equal(writes.length,1);
  await entry(page,name).click();await page.waitForSelector('#previewResize');
  const image=await box('#detailsPreview');
  await drag('#previewResize',0,84);
  near((await box('#detailsPreview')).height,image.height+84);
  await page.locator('#previewResize').press('ArrowDown');
  await page.evaluate(()=>preferenceWrites);
  near((await box('#detailsPreview')).height,image.height+92);
  await page.reload();await page.waitForSelector('#detailsPane:visible');
  await navigate(page,root,name);await entry(page,name).click();
  await page.waitForSelector('#previewResize');
  near((await box('#detailsPane')).width,wide.width);
  near((await box('#detailsPreview')).height,image.height+92);
  await page.dblclick('#previewResize');near((await box('#detailsPreview')).height,image.height);
  await page.setViewportSize({width:1170,height:900});await settle();
  assert((await box('#detailsPane')).width<wide.width);
  await page.setViewportSize({width:1520,height:900});await settle();
  near((await box('#detailsPane')).width,wide.width);
  await page.dblclick('#detailsResize');near((await box('#detailsPane')).width,initial);
  console.log('PASS resize details and preview, cancel, keyboard, reset, proportional fit, reload');
  await page.evaluate(()=>{explorerOptions.scale='125';applyExplorerAppearance()});await settle();
  const scaled=await box('#detailsPane');
  await drag('#detailsResize',-100,0);
  near((await box('#detailsPane')).width,scaled.width+100);
  await drag('#detailsResize',-800,0);
  assert((await box('.explorer-listing')).width>=398);
  await page.dblclick('#detailsResize');
  await page.evaluate(()=>{explorerOptions.scale='100';applyExplorerAppearance()});await settle();
  await page.setViewportSize({width:870,height:800});await settle();
  const narrow=await box('#detailsPane');
  await drag('#detailsResize',0,-60);
  near((await box('#detailsPane')).height,narrow.height-60);
  assert(await page.isHidden('#previewResize'));
  await page.dblclick('#detailsResize');
  await page.setViewportSize({width:1440,height:880});
  await page.click('#detailsClose');await page.click('#newTab');await page.click('#paneToggle');
  const child=page.frameLocator('#explorerPanes iframe:visible').first();
  await child.locator('#detailsToggle').waitFor();
  for(const scope of [page,child]){
    if(await scope.locator('#detailsPane').isHidden())await scope.locator('#detailsToggle').click();
    await settle();
    const b=await box('#detailsPane',scope);
    await drag('#detailsResize',0,55,false,scope);
    near((await box('#detailsPane',scope)).height,b.height+55);
  }
  console.log('PASS zoom, listing minimum, narrow layout and both split panes');
  assert.deepEqual(errors,[]);
});
