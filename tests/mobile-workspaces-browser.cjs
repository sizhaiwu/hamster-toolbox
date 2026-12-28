// node tests/mobile-workspaces-browser.cjs <toolbox executable> [chrome|webkit|firefox]
// Playwright, compiled assets, disposable settings and synthetic Docker responses.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const pw=require(process.env.PLAYWRIGHT_MODULE||'playwright');

function address(server){
  return new Promise((resolve,reject)=>{
    let log='';
    const timer=setTimeout(()=>reject(Error('Toolbox startup timeout')),15000);
    server.once('error',error=>{clearTimeout(timer);reject(error)});
    server.stdout.on('data',chunk=>{
      log+=chunk;
      const match=log.match(/http:\/\/127\.0\.0\.1:\d+\/\?session=[a-f0-9]+/);
      if(match){clearTimeout(timer);resolve(match[0])}
    });
  });
}

async function appearance(page,language,theme){
  await page.waitForFunction(()=>window.hamsterPresentation);
  await page.evaluate(({language,theme})=>{
    window.hamsterPresentation.apply({language,theme},false);
    document.body.dataset.fontScale='125';
    document.documentElement.style.setProperty('--user-font-scale','1.25');
  },{language,theme});
}

async function fits(page,selector){
  const result=await page.locator(selector).evaluateAll(nodes=>nodes.filter(n=>n.offsetWidth).map(n=>{
    const rect=n.getBoundingClientRect(),width=document.documentElement.clientWidth;
    return {id:n.id||n.className,gap:n.scrollWidth-n.clientWidth,left:rect.left,right:rect.right-width};
  }));
  assert(result.length,'No visible '+selector);
  for(const item of result){
    assert(item.gap<=2&&item.left>=-1&&item.right<=1,selector+' '+JSON.stringify(item));
  }
}

async function checkMask(page,toggle,selector,touch){
  const mask=page.locator(selector);
  const color=()=>mask.evaluate(el=>getComputedStyle(el).backgroundColor);
  const x=page.viewportSize().width-9,y=95;
  await page.locator(toggle).click();
  await mask.waitFor({state:'visible'});
  await page.mouse.move(15,y);
  await page.waitForTimeout(250);
  const idle=await color();
  assert.match(idle,/^rgba\(.+,\s*0\.\d+\)$/);
  await page.mouse.move(x,y);
  await page.waitForTimeout(240);
  if(touch){
    assert(await mask.evaluate((el,y)=>document.elementFromPoint(innerWidth-1,y)===el,y),
      selector+' must receive taps at the right edge without a scrollbar gutter');
  }
  assert.equal(await color(),idle,selector+' hovered');
  await page.mouse.down();
  await page.waitForTimeout(160);
  assert.equal(await color(),idle,selector+' pressed');
  await page.mouse.up();
  await mask.waitFor({state:'hidden'});
  if(touch){
    await page.locator(toggle).tap();
    await mask.waitFor({state:'visible'});
    await page.touchscreen.tap(x,y);
    await mask.waitFor({state:'hidden'});
  }
}

async function verify(page,url,touch){
  const origin=new URL(url).origin,errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const target=new URL(route.request().url());
    if(target.origin!==origin)return route.abort();
    if(target.pathname==='/api/version-update')return route.fulfill({json:{State:'development'}});
    if(target.pathname==='/api/docker'){
      const data={
        hosts:{Hosts:[{ID:'local',Name:'Demo',Kind:'local'}],Connected:{local:true}},
        jobs:[],overview:{OS:'linux',Info:{}},containers:[],images:[],registries:[],
        'app-catalog':[],'apps-list':[],'catalog-info':{Source:'builtin',Revision:1,Count:0,Updated:'2026-12-01T09:00:00Z'},
        'setup-info':{OS:'windows',Arch:'amd64',Local:true,CanInstall:true}
      };
      return route.fulfill({json:data[route.request().postDataJSON().Action]||{}});
    }
    return route.continue();
  });
  const open=async selector=>page.locator(selector).evaluate(el=>el.click());
  await page.goto(url);
  await page.waitForSelector('#nav button[data-tool="number"]',{state:'attached'});
  for(const theme of ['light','dark']){
    await appearance(page,'de',theme);
    await checkMask(page,'#toggleSidebar','#toolboxNavBackdrop',touch);
  }
  await open('#nav button[data-tool="number"]');
  await page.waitForSelector('#detectNumbering');
  await fits(page,'html, #form, #detectNumbering');
  await appearance(page,'es','light');
  await fits(page,'.preview-toolbar, .preview-pages');
  await page.setViewportSize({width:667,height:375});
  await appearance(page,'de','dark');
  await open('#openGeneralSettings');
  await page.waitForSelector('#generalSettingsDialog[open]');
  await fits(page,'#generalSettingsDialog .general-settings-tabs button');
  await page.setViewportSize({width:320,height:568});
  await page.goto(url.replace('/?','/docker.html?'));
  await page.waitForSelector('#dockerNav [data-page="containers"]',{state:'attached'});
  for(const theme of ['light','dark']){
    await appearance(page,'de',theme);
    await checkMask(page,'#toggleNav','#navBackdrop',touch);
  }
  await open('#dockerNav [data-page="containers"]');
  await page.waitForSelector('#addResource:enabled');
  await page.click('#addResource');
  await page.waitForSelector('#createDialog[open]');
  await fits(page,'#createDialog, #createForm, #createSavedRegistry');
  await page.click('[data-close="createDialog"]');
  await page.click('#setupDocker');
  await page.waitForSelector('#setupInstall');
  await fits(page,'#setupDialog, #setupInstall');
  await page.click('[data-close="setupDialog"]');
  await page.setViewportSize({width:844,height:390});
  await appearance(page,'zh-CN','light');
  await open('#dockerNav [data-page="templates"]');
  await page.waitForSelector('#catalogMenu summary');
  await page.waitForFunction(()=>document.getElementById('catalogState').textContent.includes('2026'));
  await page.click('#catalogMenu summary');
  await fits(page,'html, #catalogMenuActions, #catalogMenuActions button');
  assert.deepEqual(errors,[]);
}

(async()=>{
  const [exe='hamster-toolbox.exe',engine='chrome']=process.argv.slice(2);
  assert(['chrome','webkit','firefox'].includes(engine));
  const root=path.resolve('work/mobile-workspaces');
  await fs.mkdir(root,{recursive:true});
  const profile=await fs.mkdtemp(path.join(root,'profile-'));
  const server=spawn(path.resolve(exe),['-no-open','-tray=false','-port','0','-data',profile],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  let browser;
  try{
    const url=await address(server);
    const touch=engine!=='firefox';
    browser=await (engine==='chrome'?pw.chromium.launch({channel:'chrome'}):pw[engine].launch());
    const page=await browser.newPage({viewport:{width:320,height:568},...(touch?{hasTouch:true,isMobile:true}:{})});
    page.setDefaultTimeout(7000);
    await verify(page,url,touch);
    console.log('PASS',engine,'mobile drawer masks, long labels, settings and Docker dialogs');
  }finally{
    server.kill();
    await browser?.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1});
