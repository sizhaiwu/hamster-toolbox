// node tests/explorer-home-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const dir=path.join(root,'Docs'),file=path.join(dir,'example.txt');
  await fs.mkdir(dir);
  await fs.writeFile(file,'Hello');
  const drives=['系统','资料','备份'].map((label,i)=>{
    const letter=String.fromCharCode(67+i)+':';
    return {Dir:true,Kind:'drive',Name:label+' ('+letter+')',Path:letter+'\\',Disk:{Total:500*2**30,Free:[126,44,358][i]*2**30}};
  });
  const favorites=['桌面','下载','文档','图片','音乐','视频','项目资料'].map((Name,i)=>({
    Name,Path:dir,BuiltIn:i<6,Kind:['computer','download','document','image','audio','video','folder'][i]
  }));
  const Files=['example.txt','海边的日落.jpg','项目计划.pdf','素材与设计文件'.repeat(14)+'.zip'].map((Name,i)=>({
    Name,Kind:['text','image','pdf','archive'][i],Path:i?'D:\\Documents\\设计项目\\'+Name:file,Used:new Date(Date.now()-[300,3600,86400,172800][i]*1000)
  }));
  let enabled=true,visited='',calls=0,cleared=0;
  await page.route('**/api/recent-files*',route=>{
    calls++;
    const {Path,Action,Confirm}=route.request().postDataJSON();
    if(Action==='remove'){
      assert.equal(Path,file);
      Files.shift();
    }else if(Action==='clear'){
      assert.equal(Confirm,true);
      cleared++;Files.length=0;
    }else if(Path)visited=Path;
    return route.fulfill({json:{Enabled:enabled,Files:enabled?Files:[]}});
  });
  await page.route('**/api/system-favorites*',route=>route.fulfill({json:favorites}));
  await page.route('**/api/explorer-shell*',route=>route.fulfill({json:{Bin:[],Drives:[]}}));
  await page.route('**/api/list*',route=>route.request().postDataJSON().Path?route.continue():
    route.fulfill({json:{Path:'',Parent:'',Entries:drives,Total:drives.length,Offset:0}}));
  await page.route('**/api/drive-space*',route=>route.fulfill({json:Object.fromEntries(drives.map(d=>[d.Path,d.Disk]))}));
  await page.reload();
  const recent=page.locator('.recent-open').first(),home=page.locator('.computer-home');
  await recent.waitFor();
  assert.equal(await page.locator('#homeFolders button').count(),7);
  assert.equal(await page.locator('.recent-file').count(),4);
  assert(await page.locator('.pagination').isHidden());
  assert.equal(await page.locator('#summary').textContent(),'3 个驱动器');
  for(const width of [1500,390,320]){
    await page.setViewportSize({width,height:900});
    if(width<760)await page.waitForFunction(()=>document.getElementById('sidebar').getBoundingClientRect().right<=1);
    if(width===320)await page.evaluate(()=>window.hamsterPresentation.apply({theme:'dark',fontScale:125,accent:'blue'},false));
    assert(await home.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'overflow at '+width);
    if(process.env.HOME_SCREEN)await page.screenshot({path:path.join(process.env.HOME_SCREEN,'home-'+width+'.png'),animations:'disabled'});
  }
  await page.setViewportSize({width:1450,height:900});
  for(const [heading,content] of [['#homeFavorites .home-heading','#homeFolders'],['#homeDrives','#listingScroll'],['#homeRecent .home-heading','#homeRecentList']]){
    await page.click(heading);
    assert(await page.locator(content).isHidden(),heading);
    await page.click(heading);
    assert(await page.locator(content).isVisible(),heading);
  }
  console.log('PASS responsive home and collapsible sections');
  await page.locator('.home-place').first().click();
  await page.waitForSelector('#entries .entry-title:text("example.txt")');
  assert(await home.isHidden());
  assert(await page.locator('.pagination').isVisible());
  await page.click('#computerHome');
  await page.locator('.recent-reveal').first().click();
  await page.waitForSelector('#entries .entry.selected .entry-title:text("example.txt")');
  await page.click('#computerHome');
  await recent.dblclick();
  await page.waitForSelector('#fileEditorClose');
  await page.click('#fileEditorClose');
  assert.equal(visited,file);
  await page.click('#computerHome');
  await recent.waitFor();
  const bin=page.locator('.sidebar-bottom #recycleBin');
  assert.equal(await bin.getAttribute('aria-label'),'回收站');
  assert.equal((await bin.textContent()).trim(),'');
  assert(await bin.evaluate(el=>Math.abs(el.parentElement.getBoundingClientRect().right-el.getBoundingClientRect().right)<2));
  await bin.click();
  await page.waitForSelector('#recyclePage:not([hidden])');
  assert.equal(await bin.getAttribute('aria-current'),'page');
  await page.click('#computerHome');
  await recent.waitFor();
  const menu=page.locator('#contextMenu');
  await recent.click({button:'right'});
  await menu.getByText('从最近使用中移除').click();
  await page.waitForSelector('#homeRecentList:not([aria-busy]) .recent-file');
  assert.equal(await page.locator('.recent-file').count(),3);
  assert.equal(await fs.readFile(file,'utf8'),'Hello');
  await recent.press('Shift+F10');
  await menu.getByText('清空最近记录').click();
  assert.match(await page.locator('#toolboxConfirmMessage').textContent(),/Windows/);
  await page.click('#toolboxConfirmCancel');
  assert.equal(cleared,0);
  const setting=page.locator('#option-recent');
  const change=async value=>{
    await page.click('#openGeneralSettings');
    await page.click('#generalTabBrowse');
    assert.equal(await setting.isChecked(),!value);
    await Promise.all([
      page.waitForResponse(r=>r.url().includes('/api/preferences')&&r.request().postDataJSON()?.display?.recent===(value?'on':'off')&&r.ok()),
      setting.setChecked(value)
    ]);
    await page.click('#closeGeneralSettings');
  };
  await change(false);
  assert(await page.locator('#homeRecent').isHidden());
  const before=calls;
  await page.reload();
  await page.waitForSelector('.home-place');
  await change(true);
  await recent.waitFor();
  assert.equal(calls,before+1,'no history reads while hidden, one upon enabling');
  assert.equal(await page.locator('.recent-file').count(),3);
  await page.locator('#homeRecent .home-heading').click({button:'right'});
  await menu.getByText('清空最近记录').click();
  await page.click('#toolboxConfirmAccept');
  await page.waitForSelector('#homeRecentList p');
  assert.equal(cleared,1);
  console.log('PASS remove, cancel, persisted privacy setting and confirmed recent history clear');
  enabled=false;
  const disabled=page.waitForResponse(r=>r.url().includes('/api/recent-files'));
  await page.reload();
  await disabled;
  await page.waitForSelector('.home-place');
  assert(await page.locator('#homeRecent').isHidden());
  assert.deepEqual(errors,[]);
  console.log('PASS favorites, reveal, editor, footer recycle tab and disabled history');
}).catch(e=>{console.error(e);process.exitCode=1});
