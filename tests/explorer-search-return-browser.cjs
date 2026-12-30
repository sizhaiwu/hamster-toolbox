// node tests/explorer-search-return-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const dir=path.join(root,'SearchReturn');
  const names=Array.from({length:400},(_,i)=>'album-'+String(i).padStart(3,'0'));
  await fs.mkdir(dir);
  for(let i=0;i<names.length;i+=32)await Promise.all(names.slice(i,i+32).map(name=>fs.mkdir(path.join(dir,name))));
  await navigate(page,dir,names[0]);
  await page.click('.layout-shortcut[data-layout=list]');
  const field=page.locator('#search');
  async function roundTrip(index,clear){
    const name=names[index],folder=path.join(dir,name);
    await page.keyboard.press('Control+f');
    await field.fill(name);
    await field.press('Enter');
    await page.waitForFunction(name=>!loading&&displayedSearch===name&&rows.length===1,name);
    await entry(page,name).dblclick();
    await page.waitForFunction(folder=>!loading&&path===folder,folder);
    await page.click('#back');
    await page.waitForFunction(name=>!loading&&displayedSearch===name,name);
    assert.deepEqual(await page.evaluate(()=>[...selection]),[folder]);
    await clear();
    await page.waitForFunction(()=>!loading&&!displayedSearch&&!scrollRestorePending);
    // Reading geometry without scrolling a locator into view is essential here.
    const result=await page.evaluate(()=>{
      const card=document.querySelector('#entries .entry.selected');
      const box=card?.getBoundingClientRect();
      return {offset,paths:[...selection],visible:!!box&&
        box.top>=document.querySelector('#listHeadingBar').getBoundingClientRect().bottom-1&&
        box.bottom<=document.querySelector('.explorer-footer').getBoundingClientRect().top+1};
    });
    assert.deepEqual(result.paths,[folder]);
    assert(result.visible,JSON.stringify(result));
    console.log('PASS revealed',name,'at page offset',result.offset);
  }
  await roundTrip(175,()=>page.click('#exitSearch'));
  await roundTrip(375,()=>field.fill(''));
  assert(await field.evaluate(el=>document.activeElement===el),'typing keeps search focus');
  await field.press('Escape');
  await roundTrip(375,async()=>{
    await field.fill('album-');
    await page.waitForFunction(()=>!loading&&displayedSearch==='album-');
    await field.fill('');
  });
  await field.press('Escape');
  await page.click('.layout-shortcut[data-layout=grid]');
  await roundTrip(155,()=>field.press('Escape'));
  await page.click('.layout-shortcut[data-layout=list]');
  await page.selectOption('#pageSize','50');
  await page.waitForFunction(()=>!loading&&rows.length===50);
  await roundTrip(342,()=>page.click('#exitSearch'));
  await page.click('#openGeneralSettings');
  await page.click('#generalTabBrowse');
  await page.uncheck('#option-pagination');
  await page.click('#closeGeneralSettings');
  await page.waitForFunction(()=>!loading&&rows.length===400);
  await roundTrip(390,async()=>{
    await field.fill('');
    await field.press('Enter');
  });
  assert.deepEqual(errors,[]);
}).catch(error=>{console.error(error);process.exitCode=1});
