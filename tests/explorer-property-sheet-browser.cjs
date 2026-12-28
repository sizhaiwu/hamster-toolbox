// node tests/explorer-property-sheet-browser.cjs <toolbox executable>
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[],requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  const name='测试文件.txt';
  await fs.writeFile(path.join(root,name),'sample');
  await navigate(page,root,name);
  // Exercise the same buttons as the desktop, without opening native UI in CI.
  await page.route('**/api/explorer-shell*',async route=>{
    const body=route.request().postDataJSON();
    if(!['properties','permissions'].includes(body.Action))return route.continue();
    requests.push(body);
    return route.fulfill({json:{}});
  });
  for(const width of [1280,320]){
    await page.setViewportSize({width,height:width===320?520:780});
    if(width===320)await page.evaluate(()=>{
      document.documentElement.dataset.uiTheme='dark';
      document.body.style.setProperty('--user-font-scale','1.25');
    });
    await page.click('#view');
    const summary=page.locator('#viewOptions > summary');
    await summary.focus();
    const arrow=()=>summary.evaluate(el=>getComputedStyle(el,'::after').transform);
    const closed=await arrow();
    assert.notEqual(closed,'none');
    assert(await summary.locator('svg').isVisible());
    await summary.press('Enter');
    assert.notEqual(await arrow(),closed);
    const old=await page.locator('#sizingSummary').textContent();
    await page.locator('#tileSize').press('ArrowRight');
    assert.notEqual(await page.locator('#sizingSummary').textContent(),old);
    assert(await page.locator('.layout-menu').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.keyboard.press('Escape');
    assert.equal(await arrow(),closed);
    await page.keyboard.press('Escape');
    await entry(page,name).click();await page.keyboard.press('Alt+Enter');
    await page.waitForSelector('#propertiesList dd');
    assert.equal(await page.locator('#propertiesName').textContent(),name);
    assert(await page.locator('.properties-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.platform==='win32'){
      for(const id of ['windowsProperties','windowsPermissions']){
        assert(await page.locator('#'+id).evaluate(el=>{
          const r=el.getBoundingClientRect();
          return r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;
        }));
        await page.click('#'+id);
      }
      await page.locator('#windowsPermissions:enabled').waitFor();
      assert.deepEqual(requests.slice(-2).map(r=>r.Action),['properties','permissions']);
      for(const req of requests.slice(-2)){
        assert.equal(req.Items.length,1);
        assert.equal(req.Items[0].Path,path.join(root,name));
        assert(req.Items[0].Version);
      }
    }
    await page.click('#propertiesClose');
    await page.mouse.click(width-48,415);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS desktop and narrow layout, keyboard disclosure, live size, property sheet target');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
