// Launched by TestCaptionGuestBrowser with a loopback URL and a synthetic read-only share.
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {entry}=require('./explorer-panes-browser.cjs');

async function host(action){
  process.stdin.resume();
  process.stdout.write(action+'\n');
  const [response]=await once(process.stdin,'data');
  process.stdin.pause();
  assert.equal(response.toString().trim(),'ok');
}

async function run(){
  const browser=await chromium.launch({channel:'chrome'});
  try{
    const page=await browser.newPage({viewport:{width:1450,height:840},locale:'zh-CN'});
    page.setDefaultTimeout(12000);
    const errors=[],segments=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',req=>{
      const url=new URL(req.url());
      if(url.pathname==='/api/captions'&&req.postDataJSON().Action==='segment')segments.push(url.searchParams.get('root'));
    });
    await page.goto(process.argv[2]);
    await page.fill('#accessCode','Public-Test-Only!');
    await page.click('#login');
    await entry(page,'speech.mp4').dblclick();
    const media=page.locator('#viewerBody video'),toggle=page.locator('.viewer-header .caption-toggle');
    await media.evaluate(el=>{el.muted=true;el.pause();el.currentTime=2.5});
    const panel=page.locator('#viewerCaptions');
    const denied=panel.locator('.caption-status').filter({hasText:'尚未允许共享访客'});
    await page.mouse.move(750,5);
    await toggle.click();
    await denied.waitFor();
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    assert.deepEqual(segments,[]);

    await page.setViewportSize({width:360,height:740});
    await page.waitForSelector('#viewer.viewer-compact');
    const box=await toggle.boundingBox();
    assert.ok(box&&box.x>=0&&box.x+box.width<=360);
    await host('grant');
    const options=await page.evaluate(()=>api('captions',{Action:'options'}));
    assert.ok(options.Allowed&&options.Available&&!options.Auto&&!options.Export);
    await toggle.click();
    await page.waitForFunction(()=>Array.from(document.querySelector('#viewerBody video')?.textTracks[0]?.cues||[])
      .some(c=>c.text.includes('school')&&c.text.includes('学校')),null,{timeout:45000});
    assert.deepEqual(segments,['synthetic-share']);
    if(!await panel.isVisible()){
      await page.mouse.move(180,5);
      await page.click('.viewer-header .caption-menu');
    }
    await panel.locator('.caption-view summary').click();
    const field=key=>panel.locator('[data-caption-field="'+key+'"]');
    assert.ok(await field('Language').isEnabled());
    await field('Position').selectOption('middle');
    assert.equal(await media.evaluate(v=>v.textTracks[0].cues[0].line),50);
    await field('Target').selectOption('es');
    await page.waitForFunction(()=>Array.from(document.querySelector('#viewerBody video')?.textTracks[0]?.cues||[])
      .some(c=>c.text.includes('escuela')&&!c.text.includes('学校')),null,{timeout:45000});
    assert.equal((await page.evaluate(()=>api('captions',{Action:'options'}))).View.Target,'zh');
    for(const name of ['generate','export','warm','setup'])assert.ok(await panel.locator('.caption-'+name).isHidden());
    await host('revoke');
    await media.evaluate(el=>{el.currentTime=14});
    await denied.waitFor();
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    assert.equal(await media.evaluate(v=>v.textTracks[0].mode),'disabled');
    assert.deepEqual(errors,[]);
    console.log('PASS read-only guest login, denied notice, host grant, live bilingual cues, style, local-only controls and revocation');
  }finally{await browser.close()}
}
run().catch(error=>{console.error(error);process.exitCode=1});
