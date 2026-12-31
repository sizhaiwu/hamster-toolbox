// node tests/desktop-caption-browser.cjs <toolbox executable> [chrome|firefox|webkit]
// A DOM click bypasses the Windows caption. Check the whole button against
// the overlay bounds before sending pointer input to its center.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const url=new URL(page.url());
  const explorerURL=url.href;
  url.pathname='/';
  await page.addInitScript(()=>{
    if(window!==window.top)return;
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
  await page.goto(explorerURL);
  await page.waitForSelector('#entries .entry');
  const nativeDrag=await page.evaluate(()=>CSS.supports('app-region','drag'));
  const region=selector=>page.locator(selector).evaluate(el=>getComputedStyle(el).getPropertyValue('app-region'));
  if(nativeDrag){
    const checkStrip=async()=>{
      assert.equal(await region('.desktop-caption'),'drag');
      const strip=await page.locator('.desktop-caption').boundingBox();
      assert.equal(strip.y,0);
      assert.equal(strip.height,34);
      assert(strip.width>=page.viewportSize().width-138);
    };
    for(const kind of ['video','image','text']){
      await page.mouse.move(500,400);
      await page.evaluate(kind=>{
        const viewer=document.getElementById('viewer');
        viewer.dataset.kind=kind;
        viewer.showModal();
      },kind);
      await checkStrip();
      await page.mouse.move(54,55);
      assert.equal(await region('#viewer .viewer-header'),'drag');
      assert.equal(await region('#viewerClose'),'no-drag');
      await page.click('#viewerClose');
      await page.waitForSelector('#viewer',{state:'hidden'});
    }
    await fs.writeFile(path.join(root,'test.txt'),'test');
    await navigate(page,root,'test.txt');
    await page.evaluate(()=>openTextEditor(rows.find(r=>r.Name==='test.txt')));
    await checkStrip();
    await page.click('#fileEditorFullscreen');
    assert.equal(await region('#app .tabs-row'),'drag');
    const title=page.locator('#fileEditorTitlebar'),start=await title.boundingBox();
    await page.mouse.move(start.x+20,start.y+12);
    await page.mouse.down();
    await page.mouse.move(start.x+60,start.y+32,{steps:4});
    await page.mouse.up();
    const end=await title.boundingBox();
    assert.equal(end.x-start.x,40);
    assert.equal(end.y-start.y,20);
    await page.click('#fileEditorClose');
    console.log('PASS native drag strips above previews and expanded editor, floating editor drag');
  }
  const operations=page.locator('#operationsButton');
  for(const split of [false,true]){
    if(split){
      await page.click('#paneToggle');
      await page.waitForSelector('#explorerPanes iframe');
      if(nativeDrag){
        assert(await page.evaluate(()=>window.explorerPanes.openPrimaryPreview()));
        assert.equal(await region('#app .tabs-row'),'drag','pane preview keeps the shared tab strip draggable');
        await page.evaluate(()=>document.getElementById('viewer').close());
      }
    }
    for(const [width,scale] of [[1540,100],[1330,90],[1790,125]]){
      await page.evaluate(value=>{
        explorerOptions.scale=String(value);
        applyExplorerAppearance();
      },scale);
      await resize(width,'tabs');
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      const gap=await operations.evaluate(el=>navigator.windowControlsOverlay.getTitlebarAreaRect().right-el.getBoundingClientRect().right);
      assert(gap>=7&&gap<=10,`file operations gap ${gap}px at ${width}px, ${scale}%, split=${split}`);
      await operations.click();
      await page.waitForSelector('#operationsPanel');
      await operations.click();
    }
  }
  console.log('PASS file operations align to caption controls in single and split layouts at 90%, 100% and 125%');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
