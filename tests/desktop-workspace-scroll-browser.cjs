// node tests/desktop-workspace-scroll-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');

runPaneTest(async page=>{
  const url=new URL(page.url()),errors=[];
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const overlay=Object.assign(new EventTarget(),{
      visible:true,getTitlebarAreaRect:()=>({right:innerWidth-138,height:34})
    });
    Object.defineProperty(navigator,'windowControlsOverlay',{value:overlay});
    window.hamsterDesktop={settings:async()=>({}),onChange(){},onCommand(fn){window.sendCommand=fn},
      captionTheme:async()=>{},stopFind:async()=>{}};
  });
  const metrics=()=>page.evaluate(()=>{
    const doc=document.scrollingElement,track=document.getElementById('workspaceScroll');
    const header=document.querySelector('body>main>header,body>header');
    const caption=document.querySelector('.desktop-caption').getBoundingClientRect();
    const sticky=getComputedStyle(header).position==='sticky';
    const box=track.getBoundingClientRect();
    return {top:box.top,right:box.right,bottom:box.bottom,expected:sticky?header.getBoundingClientRect().bottom:caption.bottom,
      width:innerWidth,height:innerHeight,gutter:innerWidth-doc.clientWidth,
      max:doc.scrollHeight-doc.clientHeight,range:track.scrollHeight-track.clientHeight,
      y:scrollY,thumb:track.scrollTop};
  });
  async function check(){
    await settle();
    await page.waitForFunction(()=>{
      const el=document.getElementById('workspaceScroll');
      return Math.abs(el.scrollHeight-el.clientHeight-(document.scrollingElement.scrollHeight-innerHeight))<=1;
    },null,{timeout:1800});
    const m=await metrics(),msg=JSON.stringify(m);
    assert(m.max>0&&m.gutter===0&&Math.abs(m.range-m.max)<=1,msg);
    assert(m.top>=m.expected-0.5&&m.top<m.expected+1.1&&m.right===m.width&&m.bottom===m.height,msg);
    assert(Math.abs(m.y-m.thumb)<=1,msg);
    return m;
  }
  for(const route of ['/','/schedules.html','/docker.html','/notes/']){
    url.pathname=route;
    await page.goto(url.href);
    // Ensure even an empty installation, e.g. Docker without any connections,
    // has enough content for a real thumb drag.
    await page.evaluate(()=>{
      document.querySelector('body>main:not([hidden])').style.minHeight='2400px';
    });
    for(const width of [1450,950,700]){
      await page.setViewportSize({width,height:595});
      await page.evaluate(scale=>window.hamsterPresentation.apply({fontScale:scale},false),width===950?125:100);
      await page.evaluate(()=>scrollTo(0,0));
      const m=await check();
      assert(m.top>=34);
      await page.mouse.click(width-4,17);
      await settle();
      assert.equal((await metrics()).y,0,'caption is outside scrollbar hit area');
      await page.mouse.move(width-4,m.top+10);
      await page.mouse.down();
      await page.mouse.move(width-4,m.bottom-2,{steps:6});
      await page.mouse.up();
      await page.waitForFunction(()=>scrollY>=document.scrollingElement.scrollHeight-innerHeight-1);
      await check();
      await page.mouse.wheel(0,-220);
      await page.waitForFunction(()=>scrollY<document.scrollingElement.scrollHeight-innerHeight-50);
      await check();
    }
    await page.evaluate(()=>window.sendCommand({action:'window-fullscreen',full:true}));
    await check();
    await page.evaluate(()=>window.sendCommand({action:'window-fullscreen',full:false}));
    await check();
    if(route==='/'){
      await page.click('#previewFullscreen');
      assert(await page.locator('#workspaceScroll').isHidden());
      await page.click('#previewFullscreen');
      await check();
    }
    if(route==='/docker.html'){
      await page.evaluate(()=>document.querySelector('body>main').style.minHeight='');
      await page.setViewportSize({width:1450,height:1200});
      await page.locator('#workspaceScroll').waitFor({state:'hidden'});
    }
    console.log('PASS',route,'caption, sticky header, drag to end, wheel, resize and fullscreen');
  }
  url.pathname='/servers.html';
  await page.goto(url.href);
  await settle();
  assert.equal(await page.locator('#workspaceScroll').count(),0);
  assert(await page.evaluate(()=>document.scrollingElement.scrollHeight<=innerHeight));
  assert.deepEqual(errors,[]);
  console.log('PASS terminal keeps pane scrolling without a page scrollbar');
},{ignoreDefaultArgs:['--hide-scrollbars']}).catch(error=>{console.error(error);process.exitCode=1});
