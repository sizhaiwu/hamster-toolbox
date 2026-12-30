// node tests/explorer-list-video-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {runPaneTest,navigate,entry,panes}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[],requests=[],pending=new Set();
  let peak=0;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    const url=new URL(r.url());
    if(!url.pathname.endsWith('/video-preview'))return;
    requests.push(url.searchParams);
    if(url.searchParams.has('sheet')){pending.add(r);peak=Math.max(peak,pending.size)}
  });
  for(const event of ['requestfinished','requestfailed'])page.on(event,r=>pending.delete(r));
  const dir=path.join(root,'videos');
  await fs.mkdir(dir);
  execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=12:d=8','-an','-c:v','libx264','000.mp4'],{cwd:dir,windowsHide:true});
  for(let i=1;i<120;i++)await fs.copyFile(path.join(dir,'000.mp4'),path.join(dir,String(i).padStart(3,'0')+'.mp4'));
  await page.setViewportSize({width:1280,height:740});
  await navigate(page,dir,'000.mp4');
  await page.click('.layout-shortcut[data-layout=grid]');
  await page.mouse.move(10,10);
  const settings=async(mode,seconds)=>{
    await page.click('#openGeneralSettings');
    await page.click('#generalTabPlayback');
    if(seconds){
      await page.fill('#ListVideoSeconds',String(seconds));
      await page.press('#ListVideoSeconds','Tab');
      await page.waitForFunction(n=>toolboxSettings.ListVideoSeconds===n,seconds);
    }
    await page.selectOption('#ListVideoPreview',mode);
    await page.waitForFunction(m=>toolboxSettings.ListVideoPreview===m,mode);
    assert.equal(await page.isVisible('#ListVideoSeconds'),mode!=='off');
    await page.click('#closeGeneralSettings');
  };
  const canvas='#entries canvas.auto-video-frame';
  await page.waitForTimeout(500);
  assert.equal(requests.length,0);
  assert.equal(await page.inputValue('#ListVideoPreview'),'hover');
  assert.equal(await page.inputValue('#ListVideoSeconds'),'6');
  await settings('auto',3);
  const start=Date.now();
  await page.locator(canvas).first().waitFor();
  const first=Date.now()-start;
  const snapshot=()=>page.locator(canvas).first().evaluate(c=>c.toDataURL());
  const frame=await snapshot();
  await page.waitForTimeout(550);
  assert.notEqual(await snapshot(),frame);
  await page.waitForFunction(()=>document.querySelectorAll('#entries canvas.auto-video-frame').length>=5);
  await page.waitForFunction(()=>{
    const cards=[...document.querySelectorAll('#entries .entry')].filter(card=>{
      const rect=card.getBoundingClientRect();
      return rect.top>=0&&rect.bottom<=innerHeight;
    });
    return cards.length>0&&cards.every(card=>card.querySelector('canvas.auto-video-frame'));
  },null,{timeout:30000});
  console.log('Visible animations '+await page.locator(canvas).count()+', filled in '+(Date.now()-start)+' ms');
  assert.equal(await page.locator('#entries video').count(),0);
  assert(requests.every(q=>q.has('sheet')&&q.get('seconds')==='3'));
  const cpu=await page.evaluate(()=>navigator.hardwareConcurrency);
  assert(peak<=4&&peak>=(cpu>=6?2:1),'unexpected concurrent requests: '+peak);
  const before=requests.length;
  await page.evaluate(async()=>{
    const scroller=document.scrollingElement.scrollHeight>innerHeight?document.scrollingElement:document.querySelector('#listingScroll');
    if(scroller.scrollHeight<=scroller.clientHeight)throw Error('no scroll range');
    for(let i=1;i<=16;i++){
      scroller.scrollTop=(scroller.scrollHeight-scroller.clientHeight)*i/16;
      await new Promise(resolve=>setTimeout(resolve,35));
    }
  });
  const during=requests.length-before;assert(during<=1,'scroll triggered background generation');
  await page.locator(canvas).first().waitFor();
  assert.equal(await entry(page,'000.mp4').locator('canvas').count(),0);
  assert(requests.length<60);
  console.log('120 videos, first frame '+first+' ms, peak requests '+peak+', requests during scroll '+during);
  await page.click('.layout-shortcut[data-layout=list]');
  await page.locator(canvas).first().waitFor();
  assert(requests.some(q=>q.get('sheet')==='small'));
  await page.click('#openGeneralSettings');
  await page.click('#generalTabPlayback');
  assert.equal(await page.inputValue('#ListVideoQuality'),'auto');
  await page.selectOption('#ListVideoQuality','160');
  await page.waitForFunction(()=>toolboxSettings.ListVideoQuality==='160');
  await page.click('#closeGeneralSettings');
  await page.waitForFunction(()=>document.querySelector('#entries canvas.auto-video-frame')?.width===160);
  await page.click('.layout-shortcut[data-layout=photos]');
  await page.locator(canvas).first().waitFor();
  await page.click('#paneToggle');
  const right=page.frameLocator(panes).first();
  await right.locator(canvas).first().waitFor();
  await page.evaluate(()=>dispatchEvent(new Event('hamster-desktop-background')));
  assert.equal(await page.locator(canvas).count(),0);
  assert.equal(await right.locator(canvas).count(),0);
  await page.evaluate(()=>dispatchEvent(new Event('hamster-desktop-foreground')));
  await right.locator(canvas).first().waitFor();
  await page.locator(canvas).first().waitFor();
  await settings('off');
  await right.locator(canvas).first().waitFor({state:'detached'});
  assert.equal(await page.locator(canvas).count(),0);
  const stopped=requests.length;
  await page.locator('#entries .entry-icon').first().hover();
  await page.waitForTimeout(650);
  assert.equal(requests.length,stopped);
  await settings('hover');
  await page.locator('#entries .entry-icon').first().hover();
  await page.waitForFunction(()=>document.querySelector('#entries video.hover-preview')?.duration>0);
  const duration=await page.locator('#entries video.hover-preview').first().evaluate(v=>v.duration);
  assert(Math.abs(duration-3)<0.2,'expected 3 seconds, got '+duration);
  assert.equal(requests.at(-1).get('seconds'),'3');
  assert(!requests.at(-1).has('sheet'));
  assert.deepEqual(errors,[]);
  console.log('PASS shared mode, duration, muted sheets, scrolling, list, split panes and off');
}).catch(error=>{console.error(error);process.exitCode=1});
