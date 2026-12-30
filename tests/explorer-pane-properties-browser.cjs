// node tests/explorer-pane-properties-browser.cjs <executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry,tab,panes,checkSplit}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width:1700,height:1150});
  // Windows can return an 8.3 temporary path while property sheets use long names.
  root=await fs.realpath(root);
  const leftDir=path.join(root,'Left'),rightDir=path.join(root,'Right');
  for(const [dir,folder,file] of [[leftDir,'Alpha','one.txt'],[rightDir,'Bravo','two.txt']]){
    await fs.mkdir(path.join(dir,folder),{recursive:true});
    await fs.writeFile(path.join(dir,file),file);
    await fs.writeFile(path.join(dir,'other.txt'),'not a property target');
  }
  await page.waitForSelector('#entries .entry');
  await navigate(page,leftDir,'Alpha');
  await page.click('#newTab');
  await entry(page,'Alpha').waitFor();
  await navigate(page,rightDir,'Bravo');
  await tab(page,'Left').click();
  await entry(page,'Alpha').waitFor();
  await page.click('#paneToggle');
  await checkSplit(page,'Alpha',[rightDir]);

  const left=page,right=page.frameLocator(panes);
  const panel=scope=>scope.locator('#propertiesDialog[open]');
  async function select(scope,name){
    // Use real pointer hits on the leading edge of the row, outside the panel.
    await entry(scope,name).click({position:{x:24,y:14}});
    await scope.locator('#entries .entry.selected').filter({hasText:name}).waitFor();
  }
  async function showing(scope,name){
    const dialog=panel(scope);
    const file=path.join(scope===left?leftDir:rightDir,name);
    await dialog.locator('#propertiesList dd').filter({hasText:file}).waitFor();
    assert.equal(await dialog.locator('#propertiesName').textContent(),name);
    assert.equal(await dialog.evaluate(el=>el.matches(':modal')),false,'properties must not make the list inert');
    // Playwright expresses both frame and element boxes in main viewport coordinates.
    const area=await page.locator(scope===left?'#app>main':panes).boundingBox();
    const box=await dialog.boundingBox();
    assert(box.x>=area.x-1&&box.x+box.width<=area.x+area.width+1,name+' properties must fit in the owning pane');
    assert(box.y>=area.y-1&&box.y+box.height<=page.viewportSize().height+1,name+' properties must stay on screen');
    return box;
  }
  async function dragTowardDivider(scope,name){
    const before=await showing(scope,name);
    const title=await panel(scope).locator('.dialog-heading').boundingBox();
    const divider=(await page.locator(panes).boundingBox()).x;
    const direction=scope===left?1:-1;
    const y=title.y+title.height/2;
    await page.mouse.move(title.x+title.width/2,y);
    await page.mouse.down();
    await page.mouse.move(divider+direction*90,y,{steps:12});
    await page.mouse.up();
    const after=await showing(scope,name);
    assert((after.x-before.x)*direction>10,name+' title drag must actually move its panel');
  }
  async function resize(delta){
    const grip=await page.locator('#explorerPanes [role=separator]').boundingBox();
    const x=grip.x+grip.width/2,y=grip.y+grip.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+delta,y,{steps:10});
    await page.mouse.up();
    await page.waitForFunction(goal=>Math.abs(document.querySelector('#explorerPanes [role=separator]').getBoundingClientRect().x-goal)<2,grip.x+delta);
    const a=await showing(left,'one.txt'),b=await showing(right,'two.txt');
    assert(a.x+a.width<=b.x,'resizing must keep both properties panels separate');
  }
  async function verifyReadOnlyTarget(){
    const original=path.join(leftDir,'one.txt'),otherPane=path.join(rightDir,'two.txt');
    const files=[original,otherPane,path.join(leftDir,'other.txt'),path.join(rightDir,'other.txt')];
    const flags=()=>Promise.all(files.map(async file=>!((await fs.stat(file)).mode&0o200)));
    await select(left,'other.txt');
    await select(right,'other.txt');
    await showing(left,'one.txt');
    await showing(right,'two.txt');
    try{
      for(const value of [true,false]){
        const [res]=await Promise.all([
          page.waitForResponse(r=>r.url().includes('/api/attributes')&&r.request().postDataJSON().Attribute==='ReadOnly'),
          panel(left).locator('#propertyReadOnly').click()
        ]);
        assert(res.ok(),await res.text());
        const body=res.request().postDataJSON();
        assert.deepEqual(body.Items.map(item=>item.Path),[original]);
        assert.equal(body.Value,value);
        await panel(left).locator('#propertiesClose:enabled').waitFor();
        assert.deepEqual(await flags(),[value,false,false,false],'only the original file must change');
        assert.equal(await panel(right).locator('#propertyReadOnly').isChecked(),false);
      }
    }finally{
      for(const file of files)await fs.chmod(file,0o666);
    }
    console.log('PASS Windows read-only writes stay bound to the original property target');
  }

  await select(left,'Alpha');
  await page.keyboard.press('Alt+Enter');
  await showing(left,'Alpha');
  await select(right,'Bravo');
  await page.keyboard.press('Alt+Enter');
  const rightBox=await showing(right,'Bravo'),leftBox=await showing(left,'Alpha');
  assert(Math.abs(leftBox.y-rightBox.y)<2,'folder panels open on the same line for comparison');

  // Both lists remain usable while the two folder snapshots stay visible.
  await select(left,'one.txt');
  await select(right,'two.txt');
  await showing(left,'Alpha');
  await showing(right,'Bravo');
  await page.keyboard.press('Escape');
  await panel(right).waitFor({state:'hidden'});
  await showing(left,'Alpha');

  await select(right,'two.txt');
  await page.keyboard.press('Alt+Enter');
  await showing(right,'two.txt');
  await left.locator('#propertiesClose').click();
  await panel(left).waitFor({state:'hidden'});
  await showing(right,'two.txt');
  await select(left,'one.txt');
  await page.keyboard.press('Alt+Enter');
  await showing(left,'one.txt');
  if(process.platform==='win32')await verifyReadOnlyTarget();
  await dragTowardDivider(right,'two.txt');
  await dragTowardDivider(left,'one.txt');
  await resize(-220);
  await resize(440);
  await panel(left).locator('.dialog-heading').click();
  await page.keyboard.press('Escape');
  await panel(left).waitFor({state:'hidden'});
  await showing(right,'two.txt');
  await right.locator('#propertiesClose').click();
  await panel(right).waitFor({state:'hidden'});
  await entry(right,'two.txt').click({button:'right'});
  await right.locator('#contextMenu button').filter({hasText:/^属性/}).click();
  await showing(right,'two.txt');
  await page.keyboard.press('Control+w');
  await panel(right).waitFor({state:'hidden'});
  assert.equal(await page.locator(panes).count(),1,'Ctrl+W in properties preserves the pane');
  assert.deepEqual(errors,[]);
  console.log('PASS independent non-modal properties, pane bounds, title dragging, selection, Escape, close and reopen');
}

runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
