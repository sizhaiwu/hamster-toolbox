// Uses a synthetic playback device and bridge. No system audio is captured.
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');
runPaneTest(async page=>{
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  let reads=0;
  const state={Devices:[{ID:'id-1',Name:'Headphones <USB> & HDMI'}],Running:false,Ready:false};
  await page.route('**/api/desktop-subtitles',route=>{
    assert.equal(route.request().method(),'POST');
    assert(route.request().headers()['x-toolbox-token']);
    assert.deepEqual(route.request().postDataJSON(),{Action:'devices'});
    reads++;
    return route.fulfill({json:state});
  });
  await page.route('**/api/captions',async route=>{
    if(route.request().postDataJSON().Action!=='settings')return route.continue();
    const response=await route.fetch();
    const result=await response.json();
    return route.fulfill({response,json:{...result,Ready:state.Ready}});
  });
  const panel=page.locator('#desktopSubtitleSettings');
  const picker=page.locator('#desktopSubtitleDevice'),launch=page.locator('#desktopSubtitleOpen');
  const url=new URL(page.url());
  const enter=async path=>{
    url.pathname=path;
    await page.goto(url.href);
    await page.waitForFunction(()=>location.pathname==='/'?!document.querySelector('#preview').disabled:!document.querySelector('#openGeneralSettings').hidden);
  };
  const settings=async()=>{
    await page.click('#openGeneralSettings');
    await page.click('#generalTabPlayback');
    await page.waitForSelector('#captionSettings:not([hidden]):not([data-busy])');
  };
  for(const path of ['/','/files/']){
    await enter(path);
    assert.equal(await page.locator('#openDesktopSubtitles').count(),0);
    await settings();
    assert(await panel.isHidden());
    await page.click('#closeGeneralSettings');
  }
  assert.equal(reads,0);
  await page.addInitScript(()=>{
    if(window!==top)return;
    window.calls=[];
    window.hamsterDesktop={
      settings:async()=>({}),onChange(){},onCommand(){},workspace:async()=>{},stopFind:async()=>{},
      openDesktopSubtitles:async(id,name)=>{window.calls.push([id,name]);return !window.fail}
    };
  });
  await enter('/');
  const shortcut=page.locator('#openDesktopSubtitles');
  await shortcut.click();
  await page.waitForSelector('#desktopSubtitleOpen:enabled');
  assert.equal(await launch.innerText(),'前往安装');
  assert.match(await panel.innerText(),/不使用麦克风/);
  assert.equal(reads,1);
  await launch.click();
  assert(await page.locator('#captionSetup select').evaluate(select=>document.activeElement===select));
  assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  await page.click('#closeGeneralSettings');
  state.Ready=true;
  await shortcut.click();
  await page.waitForFunction(()=>!document.querySelector('#desktopSubtitleOpen').disabled);
  assert.equal(await launch.innerText(),'开启桌面字幕');
  assert.equal(await picker.inputValue(),'');
  assert.equal(await picker.locator('option').count(),2);
  await picker.selectOption('id-1');
  await page.setViewportSize({width:850,height:590});
  for(const language of ['en','zh-TW','ja','ko','fr','de','es','zh-CN']){
    await page.evaluate(language=>window.hamsterPresentation.apply({language},false),language);
    await page.waitForFunction(()=>!!window.hamsterLocaleCatalogs);
    const label=await page.innerText('#desktopSubtitleTitle');
    assert.equal(await shortcut.innerText(),label);
    if(language!=='zh-CN'){
      assert.notEqual(label,'桌面实时字幕');
      assert.notEqual(await launch.innerText(),'开启桌面字幕');
      assert.doesNotMatch(await panel.innerText(),/不使用麦克风/);
    }
    assert.equal(await picker.inputValue(),'id-1');
    assert.equal(await picker.locator('option:checked').textContent(),state.Devices[0].Name);
    assert(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  }
  assert.equal(reads,2);
  await page.evaluate(()=>window.fail=true);
  await launch.click();
  await page.waitForSelector('#desktopSubtitleStatus[data-error]');
  assert(await panel.isVisible());
  await page.evaluate(()=>window.fail=false);
  await launch.click();
  await panel.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),['id-1',state.Devices[0].Name]);
  state.DeviceID='id-1';state.Running=true;
  await page.setViewportSize({width:1700,height:900});
  await enter('/files/');
  await settings();
  await page.waitForSelector('#desktopSubtitleOpen:enabled');
  assert.equal(await launch.innerText(),'重新显示字幕窗');
  assert(await picker.isDisabled());
  assert.equal(await picker.inputValue(),'id-1');
  await launch.click();
  await panel.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.calls),[['id-1',state.Devices[0].Name]]);
  state.Unavailable=true;state.Running=false;
  await page.click('#openGeneralSettings');
  await page.waitForSelector('#desktopSubtitleStatus[data-error]');
  assert(await launch.isDisabled());
  state.Unavailable=false;
  await page.click('#desktopSubtitleRefresh');
  await page.waitForSelector('#desktopSubtitleDevice:enabled');
  await launch.click();
  await panel.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),['','系统默认播放设备']);
  assert.deepEqual(errors,[]);
  console.log('PASS desktop subtitle settings, consent, setup, device lock, errors, language switching and browser exclusion');
}).catch(e=>{console.error(e);process.exitCode=1});
