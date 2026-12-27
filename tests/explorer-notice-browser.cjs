// node tests/explorer-notice-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const dir=path.join(root,'Notices'),name='Sample.txt';
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,name),'Sample');
  await page.waitForSelector('#entries .entry');
  await navigate(page,dir,name);
  const toast=page.locator('#noticeToast'),progress=page.locator('#uploadProgress');
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));

  async function copyNotice(busy){
    await entry(page,name).click();
    await page.keyboard.press('Control+c');
    await toast.locator('#notice').filter({hasText:'已复制 1 项'}).waitFor();
    await settle();
    const box=await toast.boundingBox(),footer=await page.locator('.explorer-footer').boundingBox();
    const width=await page.evaluate(()=>document.documentElement.clientWidth);
    const panel=await progress.boundingBox();
    assert.equal(Boolean(panel),busy);
    const limit=panel?.y??footer.y;
    const gap=limit-box.y-box.height,right=width-box.x-box.width;
    assert(box.x>=-1&&box.y>=0&&right>=-1&&right<=36,'toast stays on screen at the right edge');
    assert(gap>=0&&gap<=36,'toast sits just above '+(busy?'the active transfer':'the footer')+', gap '+gap);
    if(panel){
      assert(panel.y+panel.height<=footer.y+1,'transfer controls stay above the footer');
      await page.locator('#cancelUpload').click({trial:true});
    }
    await page.click('#dismissNotice');
    assert(await toast.isHidden(),'the notice can be dismissed independently');
    assert.equal(await progress.isVisible(),busy);
  }
  const widths=[1440,390,320];
  for(const width of widths){
    await page.setViewportSize({width,height:800});
    await copyNotice(false);
  }
  // Hold the request while exercising the ordinary copy shortcut and resizing.
  // The tiny upload goes only to the disposable directory created above.
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const init='**/api/upload-init*';
  await page.route(init,async route=>{await gate;await route.continue()},{times:1});
  try{
    await Promise.all([
      page.waitForRequest(init),
      page.setInputFiles('#uploadInput',{name:'Upload.txt',mimeType:'text/plain',buffer:Buffer.from('Test')})
    ]);
    await progress.waitFor();
    for(const width of widths){
      await page.setViewportSize({width,height:800});
      await copyNotice(true);
    }
  }finally{release()}
  await progress.waitFor({state:'hidden'});
  await entry(page,'Upload.txt').waitFor();
  assert.equal(await fs.readFile(path.join(dir,'Upload.txt'),'utf8'),'Test');
  await copyNotice(false);
  assert.deepEqual(errors,[]);
  console.log('PASS bottom-right copy notices clear the footer and active upload at 1440, 390 and 320px');
}

runPaneTest(check,{ignoreDefaultArgs:['--hide-scrollbars']}).catch(error=>{console.error(error);process.exitCode=1});
