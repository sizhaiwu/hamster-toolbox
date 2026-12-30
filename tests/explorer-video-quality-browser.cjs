// node tests/explorer-video-quality-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const dir=path.join(root,'videos');
  await fs.mkdir(dir);
  execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1920x1080:r=24:d=7','-an','-c:v','libx264','-threads','3','-preset','veryfast','-crf','25','0.mp4'],{cwd:dir,windowsHide:true});
  for(let i=1;i<8;i++)await fs.copyFile(path.join(dir,'0.mp4'),path.join(dir,i+'.mp4'));
  const errors=[],requests=[],hits=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(new URL(r.url()).searchParams.has('sheet'))requests.push(r)});
  page.on('response',r=>{
    if(new URL(r.url()).searchParams.has('sheet'))hits.push([r.headers()['x-preview-edge'],r.headers()['x-preview-cache']]);
  });
  const view=layout=>page.click('.layout-shortcut[data-layout='+layout+']');
  const allFrames=async width=>{
    await page.waitForFunction(expected=>{
      const frames=[...document.querySelectorAll('#entries canvas.auto-video-frame')];
      return frames.length===8&&frames.every(c=>c.width===expected&&Math.abs(c.height-expected*9/16)<=2);
    },width,{timeout:25000});
  };
  const openSettings=async()=>{
    await page.click('#openGeneralSettings');
    await page.click('#generalTabPlayback');
  };
  await page.setViewportSize({width:1280,height:740});
  await navigate(page,dir,'0.mp4');
  await view('list');
  await openSettings();
  await page.fill('#ListVideoSeconds','3');
  await page.press('#ListVideoSeconds','Tab');
  await page.waitForFunction(()=>toolboxSettings.ListVideoSeconds===3);
  await page.selectOption('#ListVideoPreview','auto');
  await page.waitForFunction(()=>toolboxSettings.ListVideoPreview==='auto');
  await page.click('#closeGeneralSettings');
  await allFrames(64);
  assert.equal(requests.length,8);

  // Hold the upgrade open. The list frame should continue playing in the
  // larger tile, even when a scroll event arrives before the response.
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const hold=async route=>{await gate;await route.continue()};
  await page.route('**/video-preview?*',hold);
  try{
    const next=page.waitForRequest(r=>new URL(r.url()).searchParams.has('sheet'));
    await view('grid');
    await next;
    await allFrames(64);
    await page.evaluate(()=>{
      document.querySelector('#sidebar').dispatchEvent(new Event('scroll'));
      document.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(220);
  }finally{release()}
  await allFrames(128);
  await page.unroute('**/video-preview?*',hold);
  assert.equal(requests.length,16,'moving within the viewport must not restart the same requests');
  if(process.argv[3]==='chrome'){
    const session=await page.context().newCDPSession(page);
    await session.send('Emulation.setDeviceMetricsOverride',{width:1280,height:740,mobile:false,deviceScaleFactor:2});
  }else{
    await page.evaluate(()=>Object.defineProperty(window,'devicePixelRatio',{value:2,configurable:true}));
  }
  await allFrames(224);
  const cacheDir=path.join(root,'profile','thumbnails');
  const count=async()=>(await fs.readdir(cacheDir)).filter(name=>name.endsWith('.frames')).length;
  const saved=await count(),previous=hits.length;
  await openSettings();
  await page.selectOption('#ListVideoQuality','160');
  await page.waitForFunction(()=>toolboxSettings.ListVideoQuality==='160');
  await page.click('#closeGeneralSettings');
  await allFrames(160);
  assert.equal(hits.length,previous+8);
  assert(hits.slice(previous).every(([edge,source])=>edge==='224'&&['memory','disk'].includes(source)),JSON.stringify(hits));
  assert.equal(await count(),saved,'downscaling should not add disk entries');
  assert.deepEqual(errors,[]);
  console.log('PASS 8 visible 1080p videos, list 64 → grid 128 → 2x DPI 224 → manual 160, resized from cache');
}).catch(error=>{console.error(error);process.exitCode=1});
