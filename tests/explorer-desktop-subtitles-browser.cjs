// Load only the overlay preload in an isolated browser, without Electron,
// the toolbox server, a user profile, models or an audio device.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const pw=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const preload=fs.readFileSync(path.resolve(__dirname,'../desktop-client/preload.cjs'),'utf8');

(async()=>{
 const browser=await pw.chromium.launch({channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:920,height:194}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript({content:`(()=>{
   const process={isMainFrame:true,platform:'win32',argv:['--hamster-subtitles-overlay']};
   const require=()=>({ipcRenderer:{
    on:(name,fn)=>{if(name==='hamster:subtitles-view')window.render=value=>fn({},value)},
    send:(name,op)=>{if(name==='hamster:subtitles-action'&&op==='ready')window.ready=true}
   }});
   ${preload}
  })()`});
  await page.goto('data:text/html;charset=utf-8,<body></body>');
  assert(await page.evaluate(()=>window.ready&&!window.hamsterDesktop));
  const base={recording:true,source:'Device',live:'Live',statusText:'Listening',size:100,track:'ja:zh:both',
   main:'',secondary:'',pause:'Pause',lock:'Lock',close:'Close',resize:'Resize',unlock:'Unlock'};
  const show=(main,secondary='',options={})=>page.evaluate(v=>window.render(v),{...base,main,secondary,...options});
  const previous=page.locator('#previous');
  const primary=page.locator('#primary'),secondary=page.locator('#secondary');
  const fit=async()=>{
   const ok=await page.evaluate(()=>{
    const rect=id=>document.getElementById(id).getBoundingClientRect();
    const box=document.querySelector('section').getBoundingClientRect(),now=rect('current'),prior=rect('previous');
    return now.top>=box.top-1&&now.bottom<=box.bottom+1&&(!prior.height||prior.top>=box.top-1&&prior.bottom<=now.top+1)&&
     ['primary','secondary','previous'].every(id=>rect(id).width<=box.width+1);
   });
   assert(ok,'caption lines stay within the viewport without overlap');
  };
  const resize=async(width,height)=>{
   await page.setViewportSize({width,height});
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  };
  await show('第一句','First sentence');
  assert(await previous.isHidden());
  await show('第二句','Second sentence');
  assert.equal(await previous.innerText(),'第一句');
  assert.equal(await primary.innerText(),'第二句');
  assert.equal(await secondary.innerText(),'Second sentence');
  await fit();
  const position=await primary.boundingBox();
  // Only the current pair should be announced or rewritten on changes.
  await page.evaluate(()=>{
   window.changes=0;
   new MutationObserver(list=>window.changes+=list.length).observe(document.querySelector('section'),
    {subtree:true,attributes:true,childList:true});
  });
  await show('第二句','Second sentence',{locked:true,statusText:'Recognizing'});
  assert.equal(await page.evaluate(()=>window.changes),0);
  await show('第二句','Second sentence',{locked:false,statusText:'Translating'});
  assert.equal(await previous.innerText(),'第一句');
  await previous.waitFor({state:'hidden',timeout:4500});
  assert.deepEqual(await primary.boundingBox(),position,'expiry must not shift the new sentence');
  await show('第二句 第三句','Second sentence Third sentence');
  assert(await previous.isHidden(),'a combined cue already contains its prefix');
  await show('下一句','Next');
  assert.equal(await previous.innerText(),'第二句 第三句');
  await show('','');
  assert.equal(await primary.innerText(),'Listening');
  assert.equal(await previous.textContent(),'');
  assert(await secondary.isHidden());
  await show('再次开始','Restart');
  assert(await previous.isHidden());
  await show('暂停前','Before pause');
  await show('暂停前','Before pause',{paused:true,recording:false,statusText:'Paused'});
  assert.equal(await previous.textContent(),'');
  assert.equal(await primary.innerText(),'Paused');
  await show('已继续','Resumed');
  assert(await previous.isHidden());
  await show('已继续','Resumed',{track:'ja:en:translated'});
  await show('Another language','',{track:'ja:en:translated'});
  assert(await previous.isHidden());
  assert(await secondary.isHidden());
  await show('<b>Plain text</b>','',{track:'ja:en:translated'});
  assert.equal(await previous.innerText(),'Another language');
  assert.equal(await primary.locator('b').count(),0);
  await show('old','old',{failed:true,recording:false,statusText:'Device unavailable'});
  assert.equal(await previous.textContent(),'');
  assert.equal(await primary.innerText(),'Device unavailable');
  await resize(340,132);
  await page.emulateMedia({reducedMotion:'reduce'});
  await show('上一句','Previous');
  await show('当前句','Current');
  assert(await previous.isVisible());
  assert.equal(await previous.evaluate(el=>el.getAnimations().length),0);
  await fit();
  const long='这是需要完整保留的一段较长的中文翻译。'.repeat(5);
  const original='字幕が次々に切り替わっても、現在の文を優先して表示します。'.repeat(3);
  await show(long,original,{size:150,background:'dark'});
  assert(await previous.isHidden());
  assert.equal(await primary.textContent(),long);
  assert.equal(await secondary.textContent(),original);
  await fit();
  await resize(1700,900);
  assert(await secondary.isVisible());
  assert(await previous.isVisible());
  await fit();
  const scale=()=>primary.evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
  await show('短句','Short',{size:80});
  const small=await scale();
  await show('短句','Short',{size:150});
  assert(await scale()>small);
  assert.equal(await previous.textContent(),long,'changing size must not advance history');
  assert.deepEqual(errors,[]);
  console.log('PASS rolling desktop subtitles: bilingual, merged cues, expiry, deduplication, pause, language, motion, long text and resize');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
