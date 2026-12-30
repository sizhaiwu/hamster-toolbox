// node tests/explorer-panes-browser.cjs <toolbox executable> [chrome|firefox|webkit]
// Requires Playwright. Use a fresh profile and temporary files outside the protected program tree.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const pw=require(process.env.PLAYWRIGHT_MODULE||'playwright');

const desktop={width:1700,height:900};
const panes='#explorerPanes iframe:visible';
const entry=(scope,name)=>scope.locator('#entries .entry-open').filter({hasText:name});
const tab=(page,name)=>page.locator('#fileTabs .tab-label').filter({hasText:name});
async function navigate(page,dir,marker){
  await page.click('#explorerPathEdit');
  await page.fill('#location',dir);
  await page.click('#go');
  await entry(page,marker).waitFor();
}

async function checkSplit(page,primary,others){
  await entry(page,primary).waitFor();
  await page.waitForFunction(({selector,names})=>{
    const frames=Array.from(document.querySelectorAll(selector)).filter(frame=>frame.getBoundingClientRect().width);
    return frames.length===names.length&&names.every(name=>frames.some(frame=>
      frame.contentDocument?.getElementById('location')?.value===name&&
      frame.contentDocument.querySelector('#entries .entry-open')));
  },{selector:'#explorerPanes iframe',names:others});
  const boxes=await page.locator('#listingScroll,'+panes).evaluateAll(nodes=>nodes.map(node=>{
    const {left,right,width,height}=node.getBoundingClientRect();return {left,right,width,height};
  }).sort((a,b)=>a.left-b.left));
  assert.equal(boxes.length,1+others.length);
  for(const [i,box] of boxes.entries()){
    assert(box.width>=200&&box.height>0&&box.left>=-1&&box.right<=desktop.width+1,'each pane is usable and on screen');
    if(i)assert(boxes[i-1].right<=box.left+1,'panes must not overlap');
  }
}

async function check(page,root){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const a=path.join(root,'Alpha'),b=path.join(root,'Bravo'),c=path.join(root,'Charlie');
  const a2=path.join(a,'Alpha-child'),b2=path.join(b,'Bravo-child');
  for(const [dir,file] of [[a,'one.txt'],[a2,'source.txt'],[b,'two.txt'],[b2,'target.txt'],[c,'three.txt']]){
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,file),'sample '+file);
  }
  await fs.writeFile(path.join(b2,'move.txt'),'cross-pane cut');
  await page.waitForSelector('#entries .entry');
  await navigate(page,a,'one.txt');
  const ring=scope=>scope.locator('#listingScroll').evaluate(el=>getComputedStyle(el).outlineStyle);
  const checkGutter=async scope=>{
    const gap=await scope.locator('#listingScroll').evaluate(el=>{
      const list=el.closest('.explorer-listing'),offset=parseFloat(getComputedStyle(el).outlineOffset);
      const style=getComputedStyle(list);
      return [offset,parseFloat(style.paddingLeft),parseFloat(style.paddingRight)];
    });
    assert(gap[0]>=3&&gap[1]>gap[0]&&gap[2]>gap[0],'the pane ring must clear row selection on both sides');
  };
  await page.keyboard.press('Tab');
  await page.focus('#entries');
  assert.equal(await page.locator('#entries').evaluate(el=>getComputedStyle(el).outlineStyle),'none');
  assert.equal(await ring(page),'none');
  for(const [dir,oldMarker,newMarker] of [[b,'one.txt','two.txt'],[c,'two.txt','three.txt']]){
    await page.click('#newTab');
    await entry(page,oldMarker).waitFor();
    await navigate(page,dir,newMarker);
  }
  await tab(page,'Alpha').click();
  await entry(page,'one.txt').waitFor();
  await page.click('#paneToggle');
  await checkSplit(page,'one.txt',[b]);
  const divider=page.locator('#explorerPanes [role=separator]').first();
  const initial=(await page.locator(panes).first().boundingBox()).width;
  await divider.press('ArrowRight');
  await page.waitForFunction(width=>document.querySelector('#explorerPanes iframe').getBoundingClientRect().width<width-10,initial);
  await divider.press('Home');
  await page.waitForFunction(width=>Math.abs(document.querySelector('#explorerPanes iframe').getBoundingClientRect().width-width)<1,initial);
  await tab(page,'Charlie').click({button:'right'});
  await page.click('#contextMenu [data-pane-action="join"]');
  await checkSplit(page,'one.txt',[b,c]);
  const index=await page.locator(panes).evaluateAll((frames,dir)=>frames.findIndex(frame=>
    frame.contentDocument.getElementById('location').value===dir),b);
  const second=page.frameLocator(panes).nth(index);
  await entry(second,'Bravo-child').dblclick();
  await entry(second,'target.txt').waitFor();
  await checkSplit(page,'one.txt',[b2,c]);
  assert.equal(await ring(second),'solid');
  await checkGutter(second);
  assert.equal(await ring(page),'none');
  await entry(page,'Alpha-child').dblclick();
  await checkSplit(page,'source.txt',[b2,c]);
  assert.equal(await ring(second),'none');
  assert.equal(await ring(page),'solid');
  await checkGutter(page);
  console.log('PASS group two tabs, add a third and navigate independently');

  // Exercise the real clipboard and local copy API with a disposable source and destination.
  await entry(page,'source.txt').click();
  await page.keyboard.press('Control+c');
  await second.locator('#paste:enabled').waitFor({state:'attached'});
  await entry(second,'target.txt').click();
  await page.keyboard.press('Control+v');
  await entry(second,'source.txt').waitFor();
  for(const dir of [a2,b2])assert.equal(await fs.readFile(path.join(dir,'source.txt'),'utf8'),'sample source.txt');
  assert.deepEqual(await fs.readdir(c),['three.txt']);
  console.log('PASS cross-pane copy into the focused pane');

  // Hold the real preflight request while retrying paste from the main
  // view and a third pane. Only the first target may consume the cut.
  await entry(second,'move.txt').click();
  await page.keyboard.press('Control+x');
  await second.locator('#entries .entry.clipboard-cut').waitFor();
  const third=page.frameLocator(panes).nth(1-index);
  let resume,previews=0;
  const gate=new Promise(resolve=>{resume=resolve});
  const preview='**/api/transfer-preview*';
  await page.route(preview,async route=>{
    if(route.request().postDataJSON()?.Action==='move'){previews++;await gate}
    await route.continue();
  });
  await entry(page,'source.txt').click();
  try{
    await Promise.all([page.waitForRequest(preview),page.keyboard.press('Control+v')]);
    await page.keyboard.press('Control+v');
    await entry(third,'three.txt').click();
    await page.keyboard.press('Control+v');
  }finally{resume()}
  await entry(page,'move.txt').waitFor();
  await entry(second,'move.txt').waitFor({state:'detached'});
  for(const scope of [page,second,third]){
    await scope.locator('#paste:disabled').waitFor({state:'attached'});
    assert.equal(await scope.locator('dialog[open]').count(),0,'no duplicate transfer prompt');
  }
  assert.equal(previews,1,'duplicate paste must not start another move');
  assert.deepEqual(await fs.readdir(c),['three.txt']);
  assert.deepEqual((await fs.readdir(a2)).sort(),['move.txt','source.txt']);
  assert.deepEqual((await fs.readdir(b2)).sort(),['source.txt','target.txt']);
  assert.equal(await fs.readFile(path.join(a2,'move.txt'),'utf8'),'cross-pane cut');
  console.log('PASS cross-pane cut, single publication and shared clipboard clearance');

  await tab(page,'Alpha-child').waitFor();
  await tab(page,'Bravo-child').waitFor();
  await page.reload();
  await checkSplit(page,'source.txt',[b2,c]);
  await page.setViewportSize({width:390,height:844});
  await page.locator(panes).first().waitFor({state:'hidden'});
  assert.equal(await page.locator('#fileTabs .tab-label').count(),3);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'narrow view must not overflow');
  await tab(page,'Charlie').click();
  await entry(page,'three.txt').waitFor();
  await page.setViewportSize(desktop);
  await checkSplit(page,'three.txt',[a2,b2]);
  await page.click('#paneToggle');
  await page.locator(panes).first().waitFor({state:'hidden'});
  assert.equal(await page.locator('#fileTabs .tab-label').count(),3);
  await tab(page,'Bravo-child').click();
  await entry(page,'target.txt').waitFor();
  assert.equal(await page.locator(panes).count(),0,'ungrouping leaves the tabs independent');
  console.log('PASS reload, mobile fallback, wide layout restoration and ungrouping');

  await page.keyboard.press('Control+Shift+s');
  const other=page.frameLocator(panes).first().locator('#entries .entry-open').first();
  await other.click();
  assert.equal(await page.locator(panes).count(),1);
  await page.keyboard.press('Control+Shift+s');
  await page.locator(panes).first().waitFor({state:'hidden'});
  assert.equal(await page.locator('#fileTabs .tab-label').count(),3);
  console.log('PASS grouping shortcut works from the main view and from the extra pane');

  await tab(page,'Alpha-child').click();
  await entry(page,'source.txt').waitFor();
  await page.click('#paneToggle');
  await checkSplit(page,'source.txt',[b2]);
  const secondary=page.frameLocator(panes).first();
  await entry(secondary,'target.txt').click();
  await page.keyboard.press('Alt+Enter');
  await secondary.locator('#propertiesDialog[open]').waitFor();
  // Read-only panels can be dismissed with the pane. Modal dialogs must
  // still prevent a teardown while awaiting user input.
  await secondary.locator('#deleteDialog').evaluate(el=>el.showModal());
  await page.click('#paneToggle');
  assert.equal(await page.locator(panes).count(),1,'do not tear down an unfinished dialog');
  await secondary.locator('#deleteDialog').evaluate(el=>el.close());
  await page.click('#paneToggle');
  await page.locator(panes).first().waitFor({state:'hidden'});
  await page.click('#paneToggle');
  await checkSplit(page,'source.txt',[b2]);
  await tab(page,'Charlie').click();
  await entry(page,'three.txt').waitFor();
  await page.click('#paneToggle');
  await checkSplit(page,'three.txt',[c]);
  assert.equal(await page.locator('.tab-label[data-group-number="2"]').count(),2);
  await tab(page,'Alpha-child').click();
  await checkSplit(page,'source.txt',[b2]);
  await tab(page,'Bravo-child').click();
  await page.keyboard.press('Control+w');
  await page.waitForFunction(()=>document.querySelectorAll('#fileTabs .tab-label').length===3);
  assert.equal(await page.locator(panes).count(),0);
  await tab(page,'Charlie').first().click();
  await checkSplit(page,'three.txt',[c]);
  assert.deepEqual(errors,[]);
  console.log('PASS open dialog protection, two independent groups, duplication and closing a focused pane');
}

async function runPaneTest(test,chromeOptions={}){
  const [, ,exe='hamster-toolbox.exe',engine='chrome']=process.argv;
  assert(['chrome','firefox','webkit'].includes(engine));
  // Windows Shell expands 8.3 aliases in shortcut targets, even when TEMP uses a short name.
  const tempRoot=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(tempRoot,'hamster-panes-'));
  const profile=path.join(root,'profile');
  await fs.mkdir(profile);
  const server=spawn(path.resolve(exe),['-no-open','-tray=false','-port','0','-data',profile],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  let browser;
  try{
    const url=await new Promise((resolve,reject)=>{
      let log='';
      const timer=setTimeout(()=>reject(Error('Server timeout')),15000);
      server.on('error',reject);
      server.stdout.on('data',chunk=>{
        log+=chunk;
        const address=log.match(/http:\/\/127\.0\.0\.1:\d+\/\?session=[a-f0-9]+/);
        if(address){clearTimeout(timer);resolve(address[0].replace('/?','/files/?'))}
      });
    });
    browser=await (engine==='chrome'?pw.chromium.launch({channel:'chrome',...chromeOptions}):pw[engine].launch());
    const page=await browser.newPage({viewport:desktop,locale:'zh-CN'});
    page.setDefaultTimeout(10000);
    await page.goto(url);
    await test(page,root);
  }finally{
    if(browser)await browser.close();
    if(server.pid&&server.exitCode===null&&server.signalCode===null){
      const closed=new Promise(resolve=>server.once('close',resolve));
      server.kill();await closed;
    }
    assert.equal(path.dirname(root),tempRoot);
    assert(path.basename(root).startsWith('hamster-panes-'));
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  }
}
module.exports={runPaneTest,entry,tab,navigate,panes,checkSplit};
if(require.main===module)runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
