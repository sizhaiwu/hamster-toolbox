// node tests/explorer-cache-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {runPaneTest}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const folder=path.join(root,'临时缓存');
  await fs.mkdir(folder);
  await page.click('#openGeneralSettings');
  await page.click('#generalTabPerformance');
  await page.waitForSelector('#cacheCategories button');
  assert.equal(await page.locator('#cacheCategories button').count(),6);
  assert.equal(await page.inputValue('#SheetDiskMB'),'256');
  assert.equal(await page.inputValue('#MetadataDiskMB'),'8');
  assert.equal(await page.inputValue('#CacheRetentionDays'),'0');
  assert.equal(await page.textContent('#previewHitRate'),'—');
  const metadata=page.locator('#MetadataDiskMB'),warning=page.locator('#MetadataDiskMBError');
  const status=page.locator('#generalSettingsStatus');
  const changes=[];
  page.on('request',request=>{
    if(new URL(request.url()).pathname.endsWith('/ui-settings'))changes.push(request.postDataJSON());
  });
  assert.equal(await page.textContent('#MetadataDiskMB + small'),'0–128 MB');
  await metadata.evaluate(input=>input.scrollIntoView({block:'center'}));
  for(const value of ['129','-1','0.5','']){
    await metadata.fill(value);
    assert.equal(await metadata.getAttribute('aria-invalid'),'true');
    assert(await warning.isVisible());
    assert.match(await warning.textContent(),/0–128/);
    await metadata.press('Tab');
    assert.equal(await metadata.inputValue(),value);
  }
  assert.equal(await page.evaluate(()=>toolboxSettings.MetadataDiskMB),8);
  await metadata.fill('128');
  assert(await warning.isHidden());
  await metadata.press('Tab');
  await page.waitForFunction(()=>toolboxSettings.MetadataDiskMB===128);
  assert.deepEqual(changes.filter(c=>c.MetadataDiskMB!=null),[{MetadataDiskMB:128}]);
  assert.equal(await status.textContent(),'已自动保存');
  const top=await status.evaluate(p=>p.getBoundingClientRect().top);
  await page.locator('#generalSettingsContent').evaluate(p=>p.scrollTop=p.scrollHeight);
  assert.equal(await status.evaluate(p=>p.getBoundingClientRect().top),top);
  assert(await status.evaluate(p=>p.getBoundingClientRect().bottom<=document.getElementById('generalSettingsContent').getBoundingClientRect().top));
  await metadata.fill('256');
  await page.click('#closeGeneralSettings');
  await page.click('#openGeneralSettings');
  assert.equal(await metadata.inputValue(),'128');
  assert(await warning.isHidden());
  // Keep both settings dialogs open. Switching back to quota-only must
  // overwrite the other window's previous value without a page reload.
  const opened=page.waitForEvent('popup');
  await page.evaluate(()=>{window.open(boot.ToolboxURL,'_blank')});
  const toolbox=await opened;
  toolbox.on('pageerror',e=>errors.push(e.message));
  await toolbox.click('#openGeneralSettings');
  await toolbox.click('#generalTabPerformance');
  await toolbox.waitForSelector('#cacheCategories button');
  for(const days of [30,0]){
    await page.selectOption('#CacheRetentionDays',String(days));
    for(const view of [page,toolbox]){
      await view.waitForFunction(n=>toolboxSettings.CacheRetentionDays===n,days,{timeout:10000});
      assert.equal(await view.inputValue('#CacheRetentionDays'),String(days));
    }
  }
  await toolbox.close();
  console.log('PASS retention sync from 30 days to quota-only across Explorer and Toolbox');
  await page.click('#pruneCache');
  await page.waitForFunction(()=>document.querySelector('#generalSettingsStatus').textContent.includes('0 项失效缓存'));
  const initial=await page.textContent('#cacheDirectory');
  await page.click('#changeCacheFolder');
  await page.fill('#cacheParent',root);
  await page.click('#browseCacheParent');
  await page.getByRole('button',{name:'临时缓存',exact:true}).click();
  await page.waitForFunction(dir=>document.querySelector('#cacheParent').value===dir,folder);
  await page.click('#applyCacheFolder');
  const managed=path.join(await fs.realpath(folder),'HamsterToolbox-Cache');
  await page.waitForFunction(dir=>document.querySelector('#cacheDirectory').textContent===dir,managed);
  await fs.writeFile(path.join(managed,'a'.repeat(64)+'.frames'),'test frame');
  await page.click('#refreshCacheInfo');
  await page.waitForFunction(()=>document.querySelector('#cacheSheetUsage').textContent.includes('10 B'));
  await page.click('[data-clear-cache=diskSheets]');
  await page.waitForFunction(()=>document.querySelector('#cacheSheetUsage').textContent.startsWith('0 B'));
  for(const key of ['SheetDiskMB','SheetCacheMB','MetadataDiskMB']){
    await page.fill('#'+key,'0');
    await page.press('#'+key,'Tab');
    await page.waitForFunction(k=>toolboxSettings[k]===0,key);
  }
  await page.click('#changeCacheFolder');
  await page.click('#restoreCacheFolder');
  await page.waitForFunction(dir=>document.querySelector('#cacheDirectory').textContent===dir,initial);
  await page.click('[data-clear-cache=all]');
  await page.waitForSelector('[data-clear-cache=all]:enabled');
  await page.setViewportSize({width:390,height:760});
  await metadata.fill('300');
  assert(await warning.isVisible());
  await page.route('**/api/ui-settings*',route=>route.fulfill({status:400,body:'fixture save failed'}));
  await metadata.fill('12');
  await metadata.press('Tab');
  await page.waitForFunction(()=>document.getElementById('generalSettingsStatus').textContent.includes('fixture save failed'));
  assert.equal(await metadata.inputValue(),'0');
  assert(await status.evaluate(p=>p.hasAttribute('data-error')&&p.getBoundingClientRect().top>=0&&p.getBoundingClientRect().bottom<innerHeight));
  assert(await page.locator('#generalPerformance').evaluate(p=>p.scrollWidth<=p.clientWidth+1));
  assert.deepEqual(errors,[]);
  console.log('PASS cache usage, cleanup, inline validation, pinned feedback, rollback and narrow layout');
}).catch(error=>{console.error(error);process.exitCode=1});
