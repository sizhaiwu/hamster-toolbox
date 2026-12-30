// node tests/confirmation-appearance-browser.cjs <toolbox executable> [chrome|webkit|firefox]
// Playwright, compiled assets, disposable settings and mock Windows locations and Recycle Bin.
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

async function verify(page,url,engine,root){
  const errors=[],writes=[];
  const context=page.context();
  context.on('page',tab=>tab.on('pageerror',e=>errors.push(e.message)));
  page.on('pageerror',e=>errors.push(e.message));
  context.on('dialog',async d=>{errors.push(d.type());await d.dismiss()});
  await context.route('**/*',async route=>{
    const request=route.request(),u=new URL(request.url());
    if(u.origin!==new URL(url).origin)return route.abort();
    if(u.pathname==='/api/version-update')return route.fulfill({json:{State:'development'}});
    if(u.pathname.endsWith('/api/windows-locations')){
      if(request.postDataJSON().Action!=='list')writes.push('network');
      return route.fulfill({json:{Mapped:[{Path:'Q:\\',Name:'Test',Drive:'Q:',Remote:'\\\\NAS\\'+'資料'.repeat(95)}]}});
    }
    if(u.pathname.endsWith('/api/explorer-shell')){
      // Explorer preloads the read-only list of Windows file templates.
      if(request.postDataJSON().Action==='new-types')return route.fulfill({json:{Types:[]}});
      if(request.postDataJSON().Action!=='bin')writes.push('shell');
      return route.fulfill({json:{Bin:Array.from({length:8},(_,i)=>({
        Key:'test-'+i,Name:'旅行記録'.repeat(40)+i+'.txt',Location:'C:\\Demo\\'+'Album'.repeat(42),Bytes:2000+i
      }))}});
    }
    return route.continue();
  });
  const go=async(tab,path)=>{
    await tab.goto(url.replace('/?',path+'?'));
    await tab.waitForFunction(()=>window.hamsterConfirm&&window.hamsterPresentation);
  };
  const view=(width,height)=>page.setViewportSize({width,height});
  const select=async(id,value)=>{
    await page.selectOption('#'+id,value);
    await page.waitForFunction(id=>!document.getElementById(id).disabled,id);
  };
  const inspect=async(tab,kind,expected,shot)=>{
    const bin=kind==='restore',id=bin?'restoreDialog':'toolboxConfirmDialog';
    await tab.waitForSelector('#'+id+'[open]');
    const state=await tab.evaluate(({id,bin})=>{
      const find=id=>document.getElementById(id),dialog=find(id);
      const block=find(bin?'restoreDetails':'toolboxConfirmMessage');
      const text=bin?find('restoreHeading'):block;
      const buttons=[...dialog.querySelectorAll('button')],accept=buttons[1];
      const inside=n=>{
        const r=n.getBoundingClientRect();
        return r.x>=-1&&r.y>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&n.scrollWidth<=n.clientWidth+1;
      };
      return {
        fit:[dialog,block,...buttons].every(inside)&&buttons.every(n=>n.getBoundingClientRect().height>=43.9),
        top:dialog.scrollTop===0&&block.scrollTop===0,scrollable:block.scrollHeight>block.clientHeight+1,
        focus:document.activeElement===buttons[0],
        sizes:[text,...buttons].map(n=>parseFloat(getComputedStyle(n).fontSize)),
        families:[text,...buttons].map(n=>getComputedStyle(n).fontFamily.split(',')[0].replace(/["']/g,'')),
        warning:getComputedStyle(text,'::before').content.includes('!'),
        ink:getComputedStyle(accept).color,accent:getComputedStyle(accept).backgroundColor,
        surface:getComputedStyle(dialog).backgroundColor
      };
    },{id,bin});
    const {font,size,accent,dark,ink='rgb(255, 255, 255)',warning=true,long=false}=expected;
    const details=JSON.stringify({shot,state});
    assert(state.focus&&state.fit&&state.top,details);
    assert(state.sizes.every((v,i)=>Math.abs(v-(bin?(i?14:18):15)*size)<.02),details);
    assert(state.families.every(f=>f===font),details);
    assert.equal(state.warning,warning,details);
    assert.equal(state.accent,accent,details);
    assert.equal(state.ink,ink,details);
    assert.equal(state.surface,dark?'rgb(28, 39, 50)':'rgb(255, 255, 255)',details);
    if(long)assert(state.scrollable,details);
    if(shot)await tab.screenshot({path:path.join(root,engine+'-'+shot+'.png')});
    if(state.scrollable){
      const block=tab.locator(bin?'#restoreDetails':'#toolboxConfirmMessage');
      assert(await block.evaluate(n=>{n.scrollTop=n.scrollHeight;return n.scrollTop>0}));
    }
    if(tab.viewportSize().width<=600&&engine!=='firefox')await tab.tap('#'+(bin?'restoreCancel':'toolboxConfirmCancel'));
    else await tab.keyboard.press('Escape');
    await tab.waitForSelector('#'+id+'[open]',{state:'detached'});
  };
  await view(1280,800);
  await go(page,'/files/');
  const sample=await fs.mkdtemp(path.join(root,'sample-'));
  await fs.writeFile(path.join(sample,'sample.txt'),'test');
  await page.waitForSelector('#entries .entry');
  await page.click('#explorerPathEdit');
  await page.fill('#location',sample);
  await page.click('#go');
  await page.waitForSelector('#entries .entry:has-text("sample.txt")');
  await page.click('#view');
  await page.click('#layoutOptions [data-layout=photos]');
  const peer=await context.newPage();
  await go(peer,'/servers.html');
  await peer.evaluate(()=>{window.hamsterConfirm('Test',{danger:true})});
  await page.click('#openGeneralSettings');
  await page.click('#generalTabAppearance');
  await select('FontScale','85');
  await page.waitForFunction(()=>document.body.dataset.fontScale==='85');
  await page.evaluate(()=>{window.hamsterConfirm('Test')});
  const dialogScale=await page.locator('#toolboxConfirmDialog').evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#toolboxConfirmDialog',{state:'detached'});
  assert(Math.abs(dialogScale-15*.85)<.01,'Explorer confirmation follows the smaller font setting: '+dialogScale);
  for(const [id,val] of Object.entries({UIFont:'mono',UIAccent:'violet',FontScale:'110',UITheme:'dark'}))await select(id,val);
  const global={font:'Consolas',size:1.1,accent:'rgb(108, 71, 160)',dark:true};
  await peer.waitForFunction(()=>document.documentElement.dataset.uiFontScale==='110'&&document.documentElement.dataset.uiTheme==='dark');
  await inspect(peer,'shared',global);
  await peer.close();
  await select('option-scale','125');
  await select('option-accent','custom');
  await page.locator('#option-color').evaluate(n=>{n.value='#fff1ab';n.dispatchEvent(new Event('change',{bubbles:true}))});
  await page.fill('#option-font','Tahoma');
  await page.locator('#option-font').blur();
  await page.click('#generalTabBrowse');
  await page.click('#option-clearLayouts');
  const local={font:'Tahoma',size:1.25,accent:'rgb(255, 241, 171)',ink:'rgb(0, 0, 0)',dark:true};
  await inspect(page,'shared',local);
  await page.click('#closeGeneralSettings');
  // Network drives and Recycle Bin are Windows desktop features.
  if(await page.isVisible('#recycleBin')){
    await page.click('#explorerNetworkToggle');
    await page.click('.network-disconnect');
    await view(568,320);
    await inspect(page,'shared',{...local,long:true},'network');
    await view(1280,800);
    await page.click('#recycleBin');
    await page.locator('#recycleList .bin-row').first().click();
    for(const [width,height] of [[320,568],[568,320],[390,844]]){
      await view(width,height);
      await page.click('#emptyRecycleBin');
      await inspect(page,'restore',local,'empty-'+width);
      await page.click('#deleteRecycled');
      await inspect(page,'restore',{...local,long:height<=568},'delete-'+width);
      await page.click('#restoreSelected');
      await inspect(page,'restore',{...local,warning:false,long:height<=568});
    }
  }
  await view(1280,800);
  await go(page,'/schedules.html');
  await page.evaluate(()=>{window.hamsterConfirm('Test',{danger:true})});
  await inspect(page,'shared',global);
  await go(page,'/');
  await page.click('#openTaskHistory');
  await page.click('#clearTaskHistory');
  await view(320,568);
  await inspect(page,'shared',global,'history');
  await view(1280,800);
  await go(page,'/files/');
  await page.click('#openGeneralSettings');
  await page.click('#generalTabAppearance');
  for(const [id,val] of Object.entries({'option-scale':'100','option-accent':'default',UIFont:'serif',UIAccent:'blue',FontScale:'125',UITheme:'light'}))await select(id,val);
  await page.fill('#option-font','');
  await page.locator('#option-font').blur();
  await page.click('#generalTabBrowse');
  await page.click('#option-clearLayouts');
  await view(320,568);
  await inspect(page,'shared',{font:'Georgia',size:1.25,accent:'rgb(40, 94, 168)',dark:false},'layouts');
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
}

(async()=>{
  const [exe='hamster-toolbox.exe',engine='chrome']=process.argv.slice(2);
  assert(['chrome','webkit','firefox'].includes(engine));
  const root=path.resolve('work/confirmation-appearance');
  await fs.mkdir(root,{recursive:true});
  const profile=await fs.mkdtemp(path.join(root,'profile-'));
  const server=spawn(path.resolve(exe),['-no-open','-tray=false','-port','0','-data',profile],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  let browser;
  try{
    const url=await address(server);
    const touch=engine!=='firefox';
    browser=await (engine==='chrome'?pw.chromium.launch({channel:'chrome'}):pw[engine].launch());
    const context=await browser.newContext({viewport:{width:320,height:568},...(touch?{hasTouch:true,isMobile:true}:{})});
    context.setDefaultTimeout(7000);
    const page=await context.newPage();
    await verify(page,url,engine,root);
    console.log('PASS',engine,'confirmation settings, live updates, local overrides, mobile scrolling and cancellation');
  }finally{
    server.kill();
    await browser?.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1});
