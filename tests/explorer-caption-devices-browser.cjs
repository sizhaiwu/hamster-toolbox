// Hardware routing is tested in Go. These fixtures exercise the UI without
// requiring a second physical GPU or altering the host driver.
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');
runPaneTest(async page=>{
  let hardware;
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/captions',async route=>{
    const action=route.request().postDataJSON().Action;
    if(action!=='settings')return route.continue();
    const response=await route.fetch();
    const state=await response.json();
    const gpu=hardware.Reason!=='component';
    state.Hardware=hardware;
    state.Options.Engine='gpu';
    state.Options.Device='auto';
    state.Options.Model='turbo';
    state.Options.Budget=hardware.Budget||0;
    state.Options.Display='both';
    state.Assets.Components.forEach(c=>{c.Installed=c.ID==='gpu'?gpu:['mt','turbo','m2m','py'].includes(c.ID)});
    state.Quality=true;
    state.Ready=true;
    await route.fulfill({response,json:state});
  });
  const settings=async hw=>{
    hardware=hw;
    await page.click('#openGeneralSettings');
    await page.click('#generalTabPlayback');
    await page.waitForFunction(name=>!document.querySelector('#captionSettings').dataset.busy&&document.querySelector('#captionDevices').textContent.includes(name),hw.Adapter);
  };
  for(const name of ['AMD Radeon RX','Intel Iris Xe','Microsoft Basic Display Adapter']){
    await settings({CUDA:false,Adapter:name,RAM:7800,Device:'cpu',Engine:'quality',Reason:'driver'});
    assert.match(await page.innerText('#captionRoute'),/CPU 识别.*CPU/);
    assert.match(await page.innerText('#captionReason'),/内存较少/);
    assert.match(await page.innerText('#captionRecommendation'),/推荐 Whisper Base/);
    assert.equal(await page.locator('[data-cc="Model"]').inputValue(),'turbo');
    assert.match(await page.locator('[data-cc="Device"] option:checked').textContent(),/使用 CPU/);
    assert.match(await page.locator('[data-cc="Engine"] option:checked').textContent(),/改用 CPU/);
    assert.equal(await page.locator('[data-cc="Engine"] option[value="gpu"]').isDisabled(),true);
    assert.equal(await page.locator('[data-cc="Device"] option[value="cuda"]').isDisabled(),true);
    assert.doesNotMatch(await page.innerText('#captionPackages'),/NVIDIA 加速组件/);
    await page.click('#closeGeneralSettings');
  }
  await settings({CUDA:true,Adapter:'NVIDIA 2G',RAM:16384,VRAM:2048,Device:'cuda',Engine:'quality',Reason:'budget'});
  assert.match(await page.innerText('#captionReason'),/显存预算/);
  assert.match(await page.innerText('#captionRecommendation'),/推荐 Whisper Small/);
  assert.match(await page.innerText('#captionRoute'),/NVIDIA 识别.*CPU/);
  await page.click('#closeGeneralSettings');
  await settings({CUDA:true,Adapter:'NVIDIA 16G',RAM:16384,VRAM:16384,Device:'cuda',Engine:'gpu'});
  assert.match(await page.innerText('#captionRecommendation'),/推荐 Whisper Large V3 Turbo/);
  assert.match(await page.innerText('#captionPackages'),/比 Small 更占显存/);
  await page.click('#closeGeneralSettings');
  await settings({CUDA:true,Adapter:'NVIDIA limited',RAM:16384,VRAM:16384,Device:'cuda',Engine:'quality',Budget:2048,Reason:'budget'});
  assert.match(await page.innerText('#captionRecommendation'),/推荐 Whisper Small/);
  await page.click('#closeGeneralSettings');
  await settings({CUDA:true,Adapter:'NVIDIA 8G',RAM:16384,VRAM:8192,Device:'cpu',Engine:'quality',Reason:'fallback'});
  assert.match(await page.innerText('#captionReason'),/临时切换 CPU/);
  assert.match(await page.innerText('#captionRecommendation'),/推荐 Whisper Small/);
  await page.locator('#captionMachine summary').click();
  await page.click('#captionCompare summary');
  await page.setViewportSize({width:390,height:750});
  await page.locator('#captionMachine').scrollIntoViewIfNeeded();
  assert.equal(await page.locator('#generalSettingsContent').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  assert.deepEqual(errors,[]);
  console.log('PASS simulated AMD, Intel, low-memory, limited VRAM and GPU fallback settings');
}).catch(error=>{console.error(error);process.exitCode=1});
