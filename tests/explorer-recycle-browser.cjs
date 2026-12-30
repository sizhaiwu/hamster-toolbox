// Use the real page with a synthetic Recycle Bin. Never forward a Shell action.
const assert=require('node:assert/strict');
const {runPaneTest,panes}=require('./explorer-panes-browser.cjs');

async function check(page){
  await page.waitForSelector('#entries .entry');
  const icon=page.locator('#recycleBin');
  if(process.platform!=='win32')return;
  await icon.waitFor();
  const errors=[],calls=[];
  page.on('pageerror',error=>errors.push(error.message));
  const sample=i=>({Key:i.toString(16).padStart(64,'0'),Name:'Photo '+i+'.jpg',Kind:'image',
    Location:'C:\\Photos',Bytes:1048576,DeletedAt:1750000000000-i});
  let records=[],defer,deferRead;
  await page.route('**/api/explorer-shell*',async route=>{
    const body=route.request().postDataJSON();
    // Windows may prefetch the New menu during the snapshot and cancel checks.
    if(body.Action==='new-types')return route.fulfill({json:{Types:[]}});
    calls.push(body);
    if(body.Action==='bin'){
      if(deferRead)await deferRead;
      return route.fulfill({json:{Bin:records}});
    }
    if(body.Action==='bin-snapshot'){
      if(defer)await defer;
      return route.fulfill({json:records.length===1?{Bin:records}:{BinKeys:records.map(item=>item.Key)}});
    }
    if(body.Action==='bin-delete'&&body.Confirmed){
      const keys=new Set(body.Keys||[body.Key]);
      records=records.filter(item=>!keys.has(item.Key));
      return route.fulfill({json:{}});
    }
    return route.abort();
  });
  const transient=new Set();
  await page.route('**/bin-thumb?*',route=>{
    const key=new URL(route.request().url()).searchParams.get('key');
    if(parseInt(key,16)>100&&!transient.has(key)){
      transient.add(key);
      return route.fulfill({status:503,body:'temporary'});
    }
    return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg"/>'});
  });
  const empty=page.getByRole('menuitem',{name:'清空回收站',exact:true});
  const invoke=async()=>{await icon.click({button:'right'});await empty.click()};
  const dialog=page.locator('#restoreDialog[open]');
  const notice=text=>page.locator('#notice').filter({hasText:text}).waitFor();
  const rows=page.locator('#recycleList .bin-row');
  const actions=()=>calls.map(call=>call.Action);
  await invoke();
  await notice('回收站为空');
  assert.equal(await dialog.count(),0);
  assert.equal(await page.locator('.bin-tab').count(),0);
  records=[sample(1)];
  await icon.press('Shift+F10');
  await empty.click();
  await dialog.waitFor();
  assert.equal(await page.innerText('#restoreName'),records[0].Name);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(actions(),['bin-snapshot','bin-snapshot']);

  let release;
  defer=new Promise(resolve=>{release=resolve});
  await Promise.all([page.waitForRequest(r=>r.url().includes('/api/explorer-shell')&&r.postDataJSON()?.Action==='bin-snapshot'),invoke()]);
  await page.keyboard.press('Escape');
  await empty.waitFor({state:'hidden'});
  release();defer=null;
  records=[sample(1),sample(1)];
  await invoke();
  await notice('无法核对回收站');
  assert.equal(await dialog.count(),0);
  assert(!actions().includes('bin-delete'));

  records=Array.from({length:21000},(_,i)=>sample(i));
  records[19999].Location='C:\\Photos\\'+'很长的目录\\'.repeat(40);
  await page.evaluate(()=>{showAll=true});
  await icon.click();
  await rows.first().waitFor();
  assert(await rows.count()<400,'only visible rows and a buffer should be mounted');
  await page.waitForFunction(()=>{
    const track=document.getElementById('primaryPaneScroll');
    return track&&!track.hidden&&Math.abs(track.getBoundingClientRect().top-document.querySelector('.bin-bar').getBoundingClientRect().bottom)<=1;
  });
  const reads=()=>actions().filter(action=>action==='bin').length;
  const folder=page.locator('#fileTabs .browser-tab:not(.bin-tab) [role=tab]').first();
  await folder.click();
  await page.waitForSelector('#entries .entry');
  await icon.click();
  await rows.first().waitFor();
  assert.equal(reads(),1,'switching straight back should reuse the snapshot');
  // Changes from a local delete must bypass the tab cache.
  records.push(sample(21000));
  deferRead=new Promise(resolve=>{release=resolve});
  await Promise.all([page.waitForRequest(r=>r.url().includes('/api/explorer-shell')&&r.postDataJSON()?.Action==='bin'),
    page.evaluate(()=>recycleTab.invalidate())]);
  await page.click('#recycleRefresh');
  release();deferRead=null;
  await page.waitForFunction(()=>document.getElementById('recycleStatus').textContent.includes('21001'));
  assert.equal(reads(),2,'manual refresh during invalidation should join the ongoing request');
  records.pop();
  await page.click('#recycleRefresh');
  await page.waitForFunction(()=>document.getElementById('recycleStatus').textContent.includes('21000'));
  assert.equal(reads(),3,'both mutation invalidation and manual refresh read the bin');
  await rows.first().focus();
  await page.keyboard.press('Space');
  await page.evaluate(()=>window.scrollTo(0,11000));
  await page.waitForSelector('#recycleList:focus');
  await page.waitForFunction(()=>[...document.querySelectorAll('#recycleList .bin-preview.ready')].some(el=>el.binThumb.failures===1));
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(()=>document.activeElement.binItem?.Name==='Photo 1.jpg');
  assert.equal(await page.locator('#recycleList [aria-selected=true]').count(),1);
  await page.keyboard.press('Escape');
  await page.evaluate(()=>window.scrollTo(0,0));
  await rows.first().scrollIntoViewIfNeeded();
  const box=await rows.first().boundingBox();
  const x=box.x+box.width-8,y=box.y+box.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x-40,y+box.height*3);
  await page.waitForSelector('.explorer-marquee');
  await page.evaluate(()=>window.scrollTo(0,6000));
  await page.waitForFunction(()=>Number(document.querySelector('#recycleList .bin-row').getAttribute('aria-posinset'))>1);
  await page.mouse.up();
  await page.waitForFunction(()=>/已选 [1-9]\d{2} 项/.test(document.getElementById('recycleStatus').textContent));
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.waitForSelector('#recycleList [aria-posinset="1"]');
  await page.keyboard.press('Escape');
  await rows.first().focus();
  await page.keyboard.press('Control+a');
  await page.waitForFunction(()=>document.getElementById('recycleStatus').textContent.includes('20000'));
  await page.keyboard.press('Escape');
  await rows.first().focus();
  await page.keyboard.press('End');
  await page.waitForFunction(()=>document.activeElement.binItem?.Name==='Photo 20999.jpg');
  await page.keyboard.press('Shift+Home');
  await page.waitForFunction(()=>document.getElementById('recycleStatus').textContent.includes('20000'));
  assert(await page.isDisabled('#deleteRecycled'));
  await page.fill('#recycleSearch','PHOTO 1');
  await rows.first().focus();
  await page.keyboard.press('Control+a');
  for(const action of ['restoreSelected','deleteRecycled']){
    await page.click('#'+action);
    await dialog.waitFor();
    assert.match(await page.innerText('#restoreHeading'),/11111/);
    const paths=page.locator('#restoreItems li');
    assert(await paths.count()<300,'confirmation should not mount every path');
    assert.equal(await paths.first().getAttribute('aria-setsize'),'11111');
    assert.match(await paths.first().innerText(),/Photo 1\.jpg$/);
    await page.setViewportSize({width:390,height:800});
    const details=page.locator('#restoreDetails');
    await details.evaluate(el=>{el.scrollTop=el.scrollHeight});
    await page.waitForSelector('#restoreItems [aria-posinset="11111"]');
    assert.match(await paths.last().innerText(),/Photo 19999\.jpg$/);
    assert(await details.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<2),'wrapped path reachable at the end');
    await details.evaluate(el=>{el.scrollTop=0});
    await page.waitForSelector('#restoreItems [aria-posinset="1"]');
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await page.setViewportSize({width:1700,height:900});
  }
  assert(!calls.some(b=>b.Action==='restore'||b.Action==='bin-delete'));
  await page.fill('#recycleSearch','Photo 20999.jpg');
  await page.waitForFunction(()=>document.querySelectorAll('#recycleList .bin-row').length===1);
  await icon.click({button:'right'});
  assert(await empty.isDisabled());
  await page.keyboard.press('Escape');
  await page.fill('#recycleSearch','');
  await page.click('#recycleIcons');
  await page.setViewportSize({width:390,height:800});
  // Wait for the resized icon grid to recalculate its virtual spacers before
  // using its scroll height, which can grow several times on a narrow screen.
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  await page.waitForFunction(()=>document.querySelector('#recycleList .bin-row:last-child')?.binItem.Name==='Photo 20999.jpg');
  assert(await rows.count()<400);
  await page.setViewportSize({width:1700,height:900});
  await page.click('.bin-tab .tab-close');
  await page.waitForSelector('#entries .entry');

  await page.click('#newTab');
  await page.waitForSelector('#entries .entry');
  await page.click('#paneToggle');
  await page.locator(panes).first().waitFor();
  await invoke();
  await dialog.waitFor();
  assert.match(await page.innerText('#restoreHeading'),/21000/);
  assert.equal(await page.locator('#restoreItems li').count(),0);
  const late=sample(21000);
  records.push(late);
  await page.click('#restoreConfirm');
  await notice('新增项目已保留');
  assert.deepEqual(records,[late]);
  assert.deepEqual(calls.filter(b=>b.Action==='bin-delete').map(b=>b.Keys.length),[20000,1000]);
  assert(!actions().includes('empty-bin'));
  assert.equal(await page.locator('.bin-tab').count(),0);
  assert.equal(await page.locator(panes).count(),1);
  assert.deepEqual(errors,[]);
  console.log('PASS Recycle Bin shortcut, cached switches, virtual confirmations, 21000 items, split panes and late arrival');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
