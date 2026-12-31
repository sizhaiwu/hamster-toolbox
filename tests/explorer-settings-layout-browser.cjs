// node tests/explorer-settings-layout-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');

runPaneTest(async page=>{
  const url=new URL(page.url());
  const measure=()=>page.evaluate(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const dialog=document.getElementById('generalSettingsDialog'),content=document.getElementById('generalSettingsContent');
    const bounds=dialog.getBoundingClientRect(),close=document.getElementById('closeGeneralSettings').getBoundingClientRect();
    return {width:bounds.width,height:bounds.height,left:bounds.left,top:bounds.top,
      area:content.clientWidth,rows:content.clientHeight,overflow:content.scrollWidth-content.clientWidth,
      close:close.top>=bounds.top&&close.right<=bounds.right&&close.height>0};
  });
  for(const route of ['/files/','/']){
    if(route==='/'){
      // Exercise the desktop title strip without starting a desktop instance.
      await page.addInitScript(()=>{
        const overlay=Object.assign(new EventTarget(),{visible:true,getTitlebarAreaRect:()=>({right:innerWidth-138,height:34})});
        Object.defineProperty(navigator,'windowControlsOverlay',{value:overlay});
        window.hamsterDesktop={settings:async()=>({}),onChange(){},onCommand(){},captionTheme:async()=>{},stopFind:async()=>{}};
      });
      url.pathname=route;
      await page.goto(url.href);
      await page.waitForSelector('html[data-desktop-caption]');
    }
    await page.setViewportSize({width:1920,height:1080});
    await page.click('#openGeneralSettings');
    await page.click('#generalTabNetwork');
    const guests=page.locator('#guestCaptionAccess');
    await page.waitForSelector('#guestCaptionAccess:enabled');
    assert.equal(await guests.isChecked(),false);
    await guests.check();
    await page.waitForSelector('#guestCaptionAccess:enabled');
    await page.click('#openCaptionSettings');
    await page.waitForSelector('#captionAssets:not([hidden])');
    await page.waitForFunction(()=>!document.getElementById('captionSettings').dataset.busy);
    assert.ok(await page.evaluate(()=>Math.abs(document.getElementById('captionSettings').getBoundingClientRect().top-
      document.getElementById('generalSettingsContent').getBoundingClientRect().top)<3));
    const mediaAccess=page.locator('[data-cc="Guests"]');
    assert.equal(await mediaAccess.isChecked(),true);
    await mediaAccess.uncheck();
    await page.waitForFunction(()=>!document.getElementById('captionSettings').dataset.busy);
    await page.click('#generalTabNetwork');
    await page.waitForSelector('#guestCaptionAccess:enabled');
    assert.equal(await guests.isChecked(),false);
    await page.click('#generalTabPlayback');
    await page.waitForFunction(()=>!document.getElementById('captionSettings').dataset.busy);
    await page.click('#captionManage summary');
    for(const [width,height] of [[1920,1080],[1366,768],[1024,768],[768,1024],[520,740],[360,740],[320,568]]){
      await page.setViewportSize({width,height});
      const size=await measure(),msg=JSON.stringify({route,width,height,size});
      assert.ok(size.close&&size.left>=0&&size.top>=0&&size.overflow<=1,msg);
      if(route==='/')assert.ok(size.top>=34,msg);
      if(width>=1366)assert.ok(size.width>=1080&&size.height>=height*.88&&size.area>850,msg);
      if(width<=480)assert.ok(size.area>=width-32&&size.rows>height-186,msg);
    }
    await page.locator('#generalSettingsContent').evaluate(n=>{n.scrollTop=n.scrollHeight});
    await page.click('#closeGeneralSettings');
    assert.equal(await page.locator('#generalSettingsDialog').isVisible(),false);
  }
  console.log('PASS sharing and media permission sync, responsive settings area, scrolling and close');
}).catch(error=>{console.error(error);process.exitCode=1});
