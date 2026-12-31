// Temporary user profile, real settings round trip. Model transfers and
// diagnostics are simulated to keep the browser suite fully offline.
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');
runPaneTest(async page=>{
  const errors=[],requests=[];
  page.on('pageerror',err=>errors.push(err.message));
  const read=()=>page.evaluate(()=>api('captions',{Action:'download-settings'}).then(x=>x.Download));
  const state=await page.evaluate(()=>api('captions',{Action:'settings'}));
  const assets=state.Assets;
  // Always exercise a fresh install, even beside a developer's local models.
  assets.Components.forEach(c=>{c.Installed=false});
  assets.FAT32=false;
  assets.Free=32*1073741824;
  state.Hardware.CUDA=true;
  state.Hardware.VulkanMissing=false;
  Object.assign(state.Options,{Model:'turbo',Translator:'mt7',Device:'cuda',Engine:'gpu',Display:'chinese'});
  const MiB=1048576;
  await page.route('**/api/captions',route=>{
    const req=route.request().postDataJSON();
    if(req.Action==='download-settings')return route.continue();
    requests.push(req);
    if(req.Action==='settings')return route.fulfill({json:state});
    if(req.Action==='download-test')return route.fulfill({json:{Results:[
      {Name:'modelscope.cn',OK:true,MS:153},
      {Name:'huggingface.co',OK:false,MS:8000}
    ]}});
    if(req.Action==='assets-offline-pack')assets.Job={
      Action:req.Action,Running:true,Component:'mt7',Phase:'下载中',Source:'modelscope.cn',
      File:'sample.gguf',Speed:10*MiB,Resumed:20*MiB,Done:64*MiB,Total:128*MiB,
      CanPause:true,CanSwitch:true,Switches:1
    };
    if(req.Action==='assets-pause')assets.Job.Paused=true;
    if(req.Action==='assets-resume')assets.Job.Paused=false;
    if(req.Action==='assets-switch')Object.assign(assets.Job,{Source:'huggingface.co',Switches:2});
    if(req.Action==='assets-cancel')assets.Job={Action:assets.Job.Action,Phase:'已取消',Code:'cancelled'};
    if(req.Action==='assets-import')assets.Job={Action:req.Action,Phase:'安装完成'};
    return route.fulfill({json:assets});
  });
  await page.click('#openGeneralSettings');
  await page.click('#generalTabPlayback');
  await page.click('#captionOpenDownloads');
  await page.waitForSelector('#captionDownloadMode:enabled');
  const defaults=await read();
  assert.equal(defaults.Mode,'auto');
  assert.equal(defaults.Fallback,true);
  assert.equal(await page.inputValue('#captionParallel'),'3');
  await page.selectOption('#captionDownloadMode','custom');
  await page.fill('#captionMirror','http://wrong.example/');
  await page.click('#captionSaveRoute');
  await page.waitForSelector('#captionDownloadStatus[data-error]');
  await page.selectOption('#captionProxyMode','custom');
  await page.fill('#captionMirror','https://mirror.example/');
  await page.fill('#captionProxy','localhost:0');
  await page.click('#captionSaveRoute');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'captionProxy');
  await page.selectOption('#captionProxyMode','direct');
  await page.selectOption('#captionDownloadMode','domestic');
  await page.fill('#captionLimit','');
  await page.click('#captionSaveRoute');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'captionLimit');
  await page.fill('#captionLimit','5');
  await page.selectOption('#captionParallel','2');
  await page.click('#captionTestRoute');
  await page.waitForSelector('#captionRouteResults small');
  assert.match(await page.innerText('#captionRouteResults'),/153 ms/);
  assert.equal(await page.locator('#captionRouteResults [data-error]').count(),1);
  const selected={Mode:'domestic',Proxy:'direct',Mirror:'',Limit:5,Parallel:2,Fallback:true};
  assert.deepEqual(requests.at(-1).Download,selected);
  assert.deepEqual(await read(),defaults);
  await page.setViewportSize({width:360,height:740});
  for(const language of ['en','ko','fr','de','es','ja','zh-TW','zh-CN']){
    await page.evaluate(language=>window.hamsterPresentation.apply({language},false),language);
    await page.waitForFunction(()=>!!window.hamsterLocaleCatalogs);
    if(['en','ko','fr','de','es'].includes(language))
      assert.doesNotMatch(await page.innerText('#captionDownloads'),/[一-龥]/,language);
    assert(await page.locator('#generalSettingsContent').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    assert.equal(await page.inputValue('#captionProxyMode'),'direct');
  }
  await page.click('#captionSaveRoute');
  await page.waitForFunction(()=>document.querySelector('#captionDownloadStatus').textContent==='已保存');
  assert.deepEqual(await read(),selected);
  await page.click('#captionBackToModels');
  await page.click('#captionBatch summary');
  await page.locator('#captionBatchPlan button').filter({hasText:'保存离线文件'}).click();
  await page.waitForSelector('#captionBatch + #captionJob #captionPause');
  const expected=['py','turbo','gpu','m2m','mt7'];
  assert.deepEqual(requests.find(r=>r.Action==='assets-offline-pack').Components,expected);
  assert.match(await page.innerText('#captionSource'),/modelscope\.cn.*20\.0 MiB/);
  assert.match(await page.innerText('#captionTransfer'),/10\.0 MiB\/s/);
  await page.click('#captionPause');
  await page.waitForFunction(()=>document.querySelector('#captionPause').textContent==='继续');
  assert(await page.locator('#captionSwitch').isHidden());
  await page.click('#captionPause');
  await page.click('#captionSwitch');
  await page.waitForFunction(()=>document.querySelector('#captionSource').textContent.includes('huggingface.co'));
  assert(await page.locator('#generalSettingsContent').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  await page.click('#captionCancel');
  await page.waitForSelector('#captionBatchPlan button:enabled');
  await page.getByRole('button',{name:'批量导入'}).click();
  await page.waitForFunction(()=>document.querySelector('#captionJobText').textContent.includes('安装完成'));
  assert.deepEqual(requests.find(r=>r.Action==='assets-import').Components,expected);
  assert.deepEqual(errors,[]);
  console.log('PASS caption download preferences, validation, diagnostics, locales, mobile, offline files and pause/switch/cancel');
}).catch(error=>{console.error(error);process.exitCode=1});
