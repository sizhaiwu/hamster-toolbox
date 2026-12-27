// node tests/desktop-caption-browser.cjs <toolbox executable> [chrome|firefox|webkit]
// A DOM click bypasses the Windows caption. Check the whole button against
// the overlay bounds before sending pointer input to its center.
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');

async function check(page){
  const url=new URL(page.url());
  url.pathname='/';
  await page.addInitScript(()=>{
    const overlay=Object.assign(new EventTarget(),{
      visible:true,getTitlebarAreaRect:()=>({right:innerWidth-138,height:34})
    });
    Object.defineProperty(navigator,'windowControlsOverlay',{value:overlay});
    window.hamsterDesktop={
      settings:async()=>({}),onChange(){},onCommand(fn){window.sendCommand=fn},
      captionTheme:async dark=>{window.captionDark=dark},stopFind:async()=>{}
    };
  });
  await page.goto(url.href);
  await page.waitForSelector('#preview:enabled',{state:'attached'});
  const resize=async(width,mode)=>{
    await page.setViewportSize({width,height:800});
    await page.waitForFunction(value=>document.documentElement.dataset.desktopCaption===value,mode);
  };
  for(const panel of ['preview','logs']){
    const toggle=page.locator('#'+panel+'Fullscreen');
    for(const [width,mode] of [[950,'bar'],[1450,'header']]){
      await toggle.click();
      await resize(width,mode);
      const buttons=page.locator('.terminal-panel-expanded>.terminal-title button');
      const blocked=await buttons.evaluateAll(nodes=>{
        const rect=navigator.windowControlsOverlay.getTitlebarAreaRect();
        return nodes.filter(node=>{
          const b=node.getBoundingClientRect();
          return (b.top<rect.height && b.right>rect.right) ||
            b.right>innerWidth || !node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
        }).map(node=>node.id);
      });
      assert.deepEqual(blocked,[],panel+' '+mode+' controls must be reachable');
      await page.waitForFunction(()=>window.captionDark===true);
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-pressed'),'false');
      await page.waitForFunction(()=>window.captionDark===false);
    }
  }
  await page.click('#previewFullscreen');
  await page.evaluate(()=>window.sendCommand({action:'window-fullscreen',full:true}));
  assert.equal((await page.locator('#previewSection').boundingBox()).y,0);
  await page.evaluate(()=>window.sendCommand({action:'window-fullscreen',full:false}));
  await page.evaluate(()=>window.sendCommand({action:'find'}));
  assert(await page.locator('.desktop-find input').evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Escape');
  assert(await page.locator('.desktop-find').isHidden());
  assert.equal(await page.getAttribute('#previewFullscreen','aria-pressed'),'true');
  await page.keyboard.press('Escape');
  assert.equal(await page.getAttribute('#previewFullscreen','aria-pressed'),'false');
  console.log('PASS toolbox preview and log controls, caption bounds, resize, F11 and Escape');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
