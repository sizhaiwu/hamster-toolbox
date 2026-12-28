// node tests/toolbox-appearance-browser.cjs <toolbox executable>
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const pw=require(process.env.PLAYWRIGHT_MODULE||'playwright');

(async()=>{
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'toolbox-appearance-'));
  const server=spawn(path.resolve(process.argv[2]||'hamster-toolbox.exe'),
    ['-no-open','-tray=false','-port','0','-data',profile],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  let browser;
  try{
    const url=await new Promise((resolve,reject)=>{
      let log='';
      const timer=setTimeout(()=>reject(Error('Toolbox startup timeout')),15000);
      server.once('error',reject);
      server.stdout.on('data',chunk=>{
        log+=chunk;
        const match=log.match(/http:\/\/127\.0\.0\.1:\d+\/\?session=[a-f0-9]+/);
        if(match){clearTimeout(timer);resolve(match[0])}
      });
    });
    browser=await pw.chromium.launch({channel:'chrome',ignoreDefaultArgs:['--hide-scrollbars']});
    const page=await browser.newPage({viewport:{width:1280,height:840}});
    page.setDefaultTimeout(6000);
    await page.route('**/api/version-update',route=>route.fulfill({json:{State:'development'}}));
    await page.goto(url);
    await page.waitForFunction(()=>document.body.dataset.fontScale==='100');
    const sizes=()=>page.evaluate(()=>['body','#title','#showCLI','#previewSectionTitle','#previewFullscreen','#logs','#generalTabAppearance'].map(
      selector=>parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)));
    const normal=await sizes();
    const appearance=async()=>{
      await page.click('#openGeneralSettings');
      await page.click('#generalTabAppearance');
    };
    const change=async scale=>{
      await page.selectOption('#FontScale',String(scale));
      await page.waitForFunction(s=>document.documentElement.dataset.uiFontScale===s&&!document.getElementById('FontScale').disabled,String(scale));
      const actual=await sizes();
      console.log(scale,actual);
      actual.forEach((n,i)=>assert(Math.abs(n-normal[i]*scale/100)<0.05,'font '+i+' at '+scale));
    };
    await appearance();
    await change(85);
    await page.reload();
    await page.waitForFunction(()=>document.body.dataset.fontScale==='85');
    await appearance();
    assert.equal(await page.inputValue('#FontScale'),'85');
    for(const scale of [90,100,110,125,90])await change(scale);
    await page.click('#closeGeneralSettings');
    await page.evaluate(()=>{
      const sample='<tr><td><div class="preview-name">2026-12 · 城市风光</div></td><td><span class="terminal-status">就绪</span></td></tr>';
      document.querySelector('#items').innerHTML=sample.repeat(60);
      document.querySelector('#logs').textContent='正在核对目录。'.repeat(1800);
      document.querySelector('#previewSection').scrollIntoView();
    });
    for(const selector of ['html','#previewSection .table-wrap','#logs']){
      const style=await page.evaluate(selector=>{
        const node=document.querySelector(selector);
        const prop=(part,key)=>getComputedStyle(node,'::-webkit-scrollbar'+part)[key];
        node.scrollTop+=50;
        return [prop('','width'),prop('-button','display'),prop('-track','backgroundColor'),
          prop('-thumb','borderTopWidth'),prop('-thumb','backgroundColor'),node.scrollTop,node.scrollHeight-node.clientHeight];
      },selector);
      console.log(selector,style);
      assert.deepEqual(style.slice(0,3),['10px','none','rgba(0, 0, 0, 0)']);
      // Fractional display scaling rounds borders to physical pixels.
      assert(parseFloat(style[3])>0&&parseFloat(style[3])<=2);
      assert(style[5]>0&&style[6]>0);
    }
    const preview=page.locator('#previewSection .table-wrap');
    await preview.evaluate(n=>n.scrollTop=0);
    const box=await preview.boundingBox();
    const x=box.x+box.width-5,y=box.y+12;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x,y+130,{steps:8});
    await page.mouse.up();
    assert(await preview.evaluate(n=>n.scrollTop>50),'preview thumb drag');
    await page.mouse.move(2,2);
    if(process.env.UI_CAPTURE)await page.screenshot({path:process.env.UI_CAPTURE});
    await page.click('#previewFullscreen');
    await page.waitForSelector('#previewSection.terminal-panel-expanded');
    await page.click('#previewFullscreen');
    await appearance();
    await page.selectOption('#UITheme','dark');
    await page.waitForFunction(()=>document.documentElement.dataset.uiTheme==='dark');
    await page.click('#closeGeneralSettings');
    assert.equal(await preview.evaluate(n=>getComputedStyle(n,'::-webkit-scrollbar').width),'10px');
    console.log('PASS saved type scale, scrollbars, preview drag and fullscreen');
  }finally{
    await browser?.close();
    server.kill();
    await fs.rm(profile,{force:true,recursive:true,maxRetries:5,retryDelay:200});
  }
})().catch(e=>{console.error(e);process.exitCode=1});
