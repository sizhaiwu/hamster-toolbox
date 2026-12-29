// node tests/explorer-command-bar-browser.cjs <toolbox executable>
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry,panes}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const folder=path.join(root,'download','0-待发布');
  await fs.mkdir(folder,{recursive:true});
  for(const name of ['alpha.txt','bravo.txt'])await fs.writeFile(path.join(folder,name),'test');
  await navigate(page,folder,'alpha.txt');
  const bar=page.locator('.explorer-command-bar');
  const field=page.locator('#search');
  const box=page.locator('#explorerPathBar');
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  async function measure(scope){
    return scope.locator('.explorer-command-bar').evaluate(el=>{
      const path=el.querySelector('#explorerPathBar'),current=el.querySelector('[aria-current=location]');
      return {height:el.clientHeight,width:el.clientWidth,overflow:el.scrollWidth-el.clientWidth,
        path:path.clientWidth,current:current?.clientWidth,views:el.querySelector('.layout-shortcut').offsetWidth>0};
    });
  }
  async function resize(width){
    await page.setViewportSize({width,height:780});await frame();
    const m=await measure(page);
    assert(m.overflow<=1&&m.path>=Math.min(125,m.width*.4)&&m.current>20&&m.height<=42,JSON.stringify({width,...m}));
    return m;
  }
  for(const width of [320,375,420,530,640,760,785,840,1000,1120,1280,1480]){
    const m=await resize(width);
    if(width>=1280)assert(m.views);
    if(width<=840)assert(!m.views);
    await page.click('#openSearch');
    assert(await field.evaluate(e=>e===document.activeElement));
    assert.equal(await box.evaluate(e=>e.clientWidth),m.path);
    assert.equal(await bar.evaluate(e=>e.clientHeight),m.height);
    await page.keyboard.press('Escape');
    assert(await field.isHidden());
  }
  console.log('PASS 12 widths, single row, current folder, fixed-size search');
  await page.keyboard.press('Control+f');
  await field.fill('alpha');await field.press('Enter');
  await entry(page,'bravo.txt').waitFor({state:'hidden'});
  await page.keyboard.press('Control+l');
  await page.locator('#location').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await field.inputValue(),'alpha');
  assert(await field.isVisible());
  await page.click('#exitSearch');
  await entry(page,'bravo.txt').waitFor();
  await page.click('#openSearch');await field.fill('bravo');
  await field.press('Escape');
  await page.waitForTimeout(320);
  assert(await entry(page,'alpha.txt').isVisible());
  assert(await field.isHidden());
  await entry(page,'alpha.txt').click();
  for(const id of ['copy','cut','rename','remove'])assert(await page.locator('.file-actions > #'+id).isVisible(),id);
  const more=page.locator('#moreActions > summary');
  await more.click();
  const visibleActions=()=>page.locator('#moreActions .toolbar-menu button:visible').evaluateAll(nodes=>nodes.map(node=>node.id));
  const single=await visibleActions();
  assert.deepEqual(single.slice(0,4),['openSelected','copyTo','move','download']);
  assert.equal(single.at(-1),'removePermanent');
  assert(!single.includes('undoFile')&&!single.includes('redoFile'));
  await page.keyboard.press('ArrowDown');
  assert(await page.locator('#openSelected:focus').count());
  await page.keyboard.press('End');
  assert(await page.locator('#removePermanent:focus').count());
  await page.keyboard.press('Escape');
  await entry(page,'bravo.txt').click({modifiers:['Control']});
  await more.click();
  const multi=await visibleActions();
  assert(!multi.includes('openSelected')&&!multi.includes('download')&&multi.includes('move'));
  await page.keyboard.press('Escape');
  await page.mouse.click(1150,550);
  assert(await page.locator('.file-actions > #newFolder').isVisible());
  await more.click();
  const empty=await visibleActions();
  assert(!empty.includes('copyTo')&&!empty.includes('removePermanent')&&empty.includes('newFile'));
  await page.keyboard.press('Escape');
  console.log('PASS grouped commands, selection-specific actions and keyboard focus');
  console.log('PASS search, clear, path editor and selection actions');
  await resize(320);
  await page.click('#moreActions > summary');
  for(const id of ['newFolder','paste','selectMode','upload','back','forward','refresh','moreSort']){
    assert(await page.locator('#moreActions #'+id).isVisible(),id);
  }
  await page.click('#moreSort');
  await page.click('#sortOptions [data-order-value=desc]');
  await page.waitForSelector('#sortOptions [data-order-value=desc][aria-pressed=true]',{state:'attached'});
  await page.click('#view');
  await page.click('#layoutOptions [data-layout=list]');
  assert.equal(await page.locator('#view .current-layout-icon').getAttribute('data-icon'),
    await page.locator('.layout-shortcut[data-layout=list] svg').getAttribute('data-icon'));
  await page.click('#explorerPathOverflow');
  await page.locator('#explorerPathMenu').waitFor();
  await page.keyboard.press('Escape');
  console.log('PASS folded commands, sort, layout and path overflow');
  await resize(390);
  async function settings(scale,tools){
    await page.click('#sidebarToggle');
    await page.click('#openGeneralSettings');
    await page.click('#generalTabAppearance');
    await page.selectOption('#option-scale',scale);
    if(await page.isChecked('#option-tools')!==tools)await page.click('#option-tools');
    await page.click('#closeGeneralSettings');
    if(await page.isVisible('#navBackdrop'))await page.click('#navBackdrop',{position:{x:380,y:420}});
    await frame();
  }
  await settings('125',false);
  assert(await page.locator('section.toolbar').isHidden());
  for(const id of ['back','forward','refresh','up','openSearch'])assert(await page.locator('#'+id).isVisible());
  assert((await measure(page)).overflow<=1);
  await settings('125',true);
  await resize(320);
  await page.click('#openSearch');assert(await field.isVisible());
  await page.click('#exitSearch');
  await resize(390);await settings('100',true);
  console.log('PASS 125% zoom and toolbar visibility');
  await resize(1700);
  await page.click('#paneToggle');
  const right=page.frameLocator(panes);
  await entry(right,'alpha.txt').waitFor();
  await frame();
  for(const scope of [page,right]){
    const m=await measure(scope);
    assert(!m.views&&m.height<=42&&m.overflow<=1,JSON.stringify(m));
  }
  await right.locator('#openSearch').click();
  await right.locator('#search').fill('bravo');
  await entry(right,'alpha.txt').waitFor({state:'hidden'});
  assert(await field.isHidden());assert(await entry(page,'alpha.txt').isVisible());
  assert.deepEqual(errors,[]);
  console.log('PASS independent split pane controls and search');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
