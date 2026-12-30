// node tests/explorer-media-bars-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  for(const name of ['one.png','two.png'])await fs.writeFile(path.join(root,name),png);
  execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=320x180:r=5:d=10','-c:v','libvpx','one.webm'],{cwd:root,windowsHide:true});
  await fs.copyFile(path.join(root,'one.webm'),path.join(root,'two.webm'));
  await page.setViewportSize({width:1980,height:900});
  await navigate(page,root,'one.png');
  const header='#viewer .viewer-header',strip='#viewerFilmstrip';
  const box=selector=>page.locator(selector).boundingBox();
  const opacity=(selector,value)=>page.waitForFunction(([s,v])=>getComputedStyle(document.querySelector(s)).opacity===String(v),[selector,value]);
  async function open(kind){
    await page.mouse.move(670,420);
    await page.evaluate(kind=>preview(rows.findIndex(x=>x.Kind===kind),{direct:true}),kind);
    await page.waitForSelector('#viewer[open] #viewerFilmstrip:not([hidden])');
    if(kind==='video')await page.waitForFunction(()=>{
      const v=document.querySelector('#viewerBody video');
      if(!v||v.readyState<2)return false;
      v.pause();return v.controls;
    });
  }
  async function change(auto){
    await page.click('#openGeneralSettings');
    await page.click('#generalTabPlayback');
    assert.equal(await page.isChecked('#AutoHideMediaBars'),!auto);
    await page.locator('#AutoHideMediaBars').setChecked(auto);
    await page.waitForFunction(value=>window.toolboxSettings.AutoHideMediaBars===value,auto);
    await page.click('#closeGeneralSettings');
  }
  async function check(kind,auto){
    await open(kind);
    await opacity(header,auto?0:1);
    await opacity(strip,auto?0:1);
    const video='#viewerBody video';
    const original=kind==='video'?await box(video):null;
    if(auto){
      const b=await box('.viewer-main');
      await page.mouse.move(b.x+10,b.y+b.height-5);
      await opacity(strip,1);
    }
    const b=await box(strip),body=await box('#viewerBody'),h=await box(header);
    if(!auto)assert(h.y+h.height<=body.y+1,'pinned title has its own space');
    if(!auto)assert(b.y>=body.y+body.height-1,'pinned strip clears the media');
    if(kind==='video'){
      const v=await box(video);
      console.log('video height before / after reveal',original.height,v.height);
      assert.deepEqual(v,original,'revealing thumbnails must not resize or shift video');
      if(auto){
        assert(b.y+b.height<=v.y+v.height-60,'overlay clears native controls');
        await page.mouse.move(v.x+40,v.y+v.height-20);
        await page.waitForTimeout(400);
        assert.equal(await page.locator(strip).evaluate(el=>getComputedStyle(el).opacity),'1','slow travel to thumbnails');
        assert(await page.locator(video).evaluate(el=>{
          const r=el.getBoundingClientRect();
          return document.elementFromPoint(r.x+r.width/2,r.bottom-20)===el;
        }),'seek area stays clickable with thumbnails visible');
        await page.locator('#viewerThumbnails button').first().hover();
      }
      await page.mouse.move(v.x+v.width/2,v.y+v.height/2);
      await opacity(strip,auto?0:1);
      assert.deepEqual(await box(video),original,'hiding thumbnails must not resize video');
      assert(await page.locator('#viewerBody video').evaluate(video=>{
        const rect=video.getBoundingClientRect();
        return document.elementFromPoint(rect.x+rect.width/2,rect.bottom-15)===video;
      }),'seek area is accessible');
      if(process.argv[3]==='chrome'){
        const rect=await box('#viewerBody video');
        const y=rect.y+rect.height-20;
        await page.mouse.move(rect.x+rect.width*.3,y);
        await page.mouse.down();
        await page.mouse.move(rect.x+rect.width*.65,y,{steps:6});
        await page.mouse.up();
        await page.waitForFunction(()=>document.querySelector('#viewerBody video').currentTime>5);
      }
    }
    await page.mouse.move(h.x+30,h.y+5);
    await opacity(header,1);
    await page.click('#toggleFilmstrip');
    assert(await page.isHidden(strip));
    await page.click('#toggleFilmstrip');
    assert(await page.isVisible(strip));
    await page.click('#viewerClose');
    console.log('PASS',kind,auto?'auto':'pinned');
  }
  for(const kind of ['image','video'])await check(kind,true);
  await change(false);
  await page.reload();
  // The initial directory response closes the path editor on tab restore.
  await page.waitForFunction(()=>typeof rows!=='undefined'&&rows.length>0&&!loading);
  await navigate(page,root,'one.png');
  for(const kind of ['image','video'])await check(kind,false);
  await change(true);
  await check('image',true);
  await page.setViewportSize({width:1024,height:480});
  await open('video');
  await opacity(strip,0);
  const main=await box('.viewer-main'),x=main.x+main.width/2;
  await page.locator('#viewerBody video').evaluate(async video=>{
    video.muted=true;
    await video.play();
    video.heights=new Set([video.clientHeight]);
    video.observer=new ResizeObserver(()=>video.heights.add(video.clientHeight));
    video.observer.observe(video);
  });
  for(let i=0;i<6;i++){
    await page.mouse.move(x,main.y+main.height-4);
    await page.waitForFunction(()=>document.querySelector('#viewerFilmstrip').classList.contains('video-rail-visible'));
    await page.mouse.move(x,main.y+main.height/2);
  }
  await opacity(strip,0);
  const heights=await page.locator('#viewerBody video').evaluate(video=>{
    video.observer.disconnect();
    return [...video.heights];
  });
  assert.equal(heights.length,1,'no video resize during repeated hover while playing');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.mouse.move(x,main.y+main.height-4);
  await opacity(strip,1);
  assert.equal(await page.locator(strip).evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
  await page.mouse.move(x,main.y+main.height/2);
  await opacity(strip,0);
  console.log('PASS rapid hover while playing, short viewport and reduced motion');
  assert.deepEqual(errors,[]);
}).catch(error=>{console.error(error);process.exitCode=1});
