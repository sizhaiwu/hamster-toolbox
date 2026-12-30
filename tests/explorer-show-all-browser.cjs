// node tests/explorer-show-all-browser.cjs <hamster-toolbox.exe> [chrome|firefox|webkit]
// Use a disposable profile and real files so server-side page limits are tested too.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,panes,checkSplit}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[],queries=[];
  page.on('pageerror',error=>errors.push(error.message));
  const dir=path.join(root,'ShowAll'),count=1005;
  const matches=count-3;
  const names=Array.from({length:count},(_,i)=>(i<matches?'item-':'other-')+String(i+1).padStart(4,'0')+'.txt');
  await fs.mkdir(dir);
  for(let i=0;i<count;i+=32){
    await Promise.all(names.slice(i,i+32).map(name=>fs.writeFile(path.join(dir,name),'test')));
  }
  page.on('request',request=>{
    if(request.method()!=='POST'||!new URL(request.url()).pathname.endsWith('/list'))return;
    const query=request.postDataJSON();
    if(query.Path===dir)queries.push(query);
  });
  const cards=page.locator('#entries .entry');
  const selected=page.locator('#entries .entry.selected .entry-title');
  const pager=page.locator('.explorer-footer .pagination');
  const enabled=page.locator('#option-pagination'),size=page.locator('#option-pageSize');
  const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  async function listing(expected,first){
    await page.waitForFunction(([n,name])=>{
      const entries=document.querySelectorAll('#entries .entry');
      return rows.length===n&&entries.length>0&&!document.getElementById('newFolder').disabled&&
        (!name||rows[0].Name===name);
    },[expected,first]);
    await settle();
  }
  async function settings(){
    await page.click('#openGeneralSettings');
    await page.click('#generalTabBrowse');
    await enabled.waitFor();
  }
  const close=()=>page.click('#closeGeneralSettings');
  await page.waitForSelector('#entries .entry');
  await navigate(page,dir,names[0]);
  await listing(200,names[0]);
  await page.click('#view');
  await page.click('#layoutOptions [data-layout=list]');
  await page.waitForSelector('#entries.list .entry');
  await settings();
  assert(await enabled.isChecked(),'pagination defaults to on');
  assert.equal(await size.inputValue(),'200');
  await size.selectOption('50');
  await close();
  await listing(50,names[0]);
  assert.equal(await page.inputValue('#pageSize'),'50');
  await page.click('#next');
  await listing(50,names[50]);
  assert.equal(queries.at(-1).Offset,50);
  console.log('PASS page size in settings updates the footer and advances by 50');

  const sortName=()=>page.click('#listHeader [data-sort-key=name]');
  async function checkSelection(expected,focus){
    assert.deepEqual(await selected.allTextContents(),expected);
    const state=await page.evaluate(()=>{
      const open=document.activeElement,card=open.closest('.entry.selected');
      if(!card)return null;
      const box=open.getBoundingClientRect(),style=getComputedStyle(card);
      return {name:card.querySelector('.entry-title').textContent,top:box.top,bottom:box.bottom,
        header:document.querySelector('#listHeader').getBoundingClientRect().bottom,
        footer:document.querySelector('.explorer-footer').getBoundingClientRect().top,
        radius:style.borderRadius,shadow:style.boxShadow,border:style.borderBottomColor};
    });
    assert.equal(state?.name,focus,'keyboard focus follows the selected file');
    assert(state.top>=state.header-1&&state.bottom<=state.footer+1,JSON.stringify(state));
    assert.equal(state.radius,'8px');
    assert.equal(state.shadow,'none');
    assert.equal(state.border,'rgba(0, 0, 0, 0)');
  }
  await cards.nth(8).locator('.entry-open').click();
  await cards.nth(9).locator('.entry-open').click({modifiers:['Control']});
  await sortName();
  await listing(50,names[104]);
  await checkSelection([names[59],names[58]],names[59]);
  await sortName();
  await listing(50,names[50]);
  await checkSelection([names[58],names[59]],names[59]);
  await page.keyboard.press('Escape');
  await page.click('.layout-shortcut[data-layout=grid]');
  await cards.nth(8).locator('.entry-open').click();
  for(const [order,first] of [['desc',104],['asc',50]]){
    await page.click('#sortTrigger');
    await page.click('#sortOptions [data-order-value='+order+']');
    await listing(50,names[first]);
    await checkSelection([names[58]],names[58]);
  }
  await page.keyboard.press('Escape');
  await page.click('.layout-shortcut[data-layout=list]');
  console.log('PASS sorting locates the active file on a different page and retains multi-selection');

  await settings();
  // After a failed full read the old page must never look like a complete listing.
  const rejectFullList=route=>route.request().postDataJSON()?.ShowAll
    ?route.fulfill({status:500,contentType:'text/plain',body:'Simulated read failure'})
    :route.continue();
  await page.route('**/list',rejectFullList);
  const failure=page.waitForResponse(r=>r.url().endsWith('/list')&&r.status()===500);
  await enabled.click();
  await failure;
  await page.waitForFunction(()=>document.getElementById('option-pagination').checked);
  await page.unroute('**/list',rejectFullList);
  await listing(50,names[50]);
  assert(await pager.isVisible());
  assert(await size.isEnabled());
  console.log('PASS failed full read restores the previous pager and keeps page 2');

  await enabled.uncheck();
  assert(await size.isDisabled());
  await close();
  await listing(count,names[0]);
  assert.equal(queries.at(-1).ShowAll,true);
  assert(!await pager.isVisible(),'hide the entire pager but keep the footer');
  assert(await page.isVisible('#summary'));
  assert.deepEqual(await page.evaluate(()=>rows.map(x=>x.Name)),names);
  assert(await cards.count()<100,'only the viewport and buffer should be mounted');
  await cards.nth(3).locator('.entry-open').click();
  await sortName();
  await listing(count,names.at(-1));
  await checkSelection([names[3]],names[3]);
  await sortName();
  await listing(count,names[0]);
  await checkSelection([names[3]],names[3]);
  await page.keyboard.press('ArrowDown');
  await checkSelection([names[4]],names[4]);
  console.log('PASS selected item stays visible across a 1005-row reversal and arrow navigation');
  await cards.first().locator('.entry-open').click();
  await page.keyboard.press('Control+a');
  assert.equal(await page.evaluate(()=>selection.size),count);
  assert.equal(await selected.count(),await cards.count());
  const oldRow=await cards.first().elementHandle();
  await page.click('#refresh');
  await page.waitForFunction(row=>!row.isConnected,oldRow);
  await listing(count,names[0]);
  assert.equal(queries.at(-1).Force,true);
  assert.deepEqual(await page.evaluate(()=>selected().map(x=>x.Name)),names,'manual refresh preserves the full selection');
  await page.keyboard.press('Escape');
  assert.equal(await selected.count(),0);
  console.log('PASS disabling pagination on page 2 retrieves all 1005 files and preserves Ctrl+A after refresh');

  await page.click('#openSearch');
  await page.fill('#search','item-');
  await listing(matches,names[0]);
  assert.equal(queries.at(-1).Search,'item-');
  assert.equal(queries.at(-1).ShowAll,true);
  assert.deepEqual(await page.evaluate(()=>rows.map(x=>x.Name)),names.slice(0,matches));
  assert(!await pager.isVisible());
  await page.fill('#search','');
  await listing(count,names[0]);
  console.log('PASS search shows all 1002 matching files together and clearing restores all 1005');

  // Start in the name column whitespace and drag across the old 1000-item boundary.
  const row=cards.filter({hasText:names[998]});
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
  await settle();
  const title=await row.locator('.entry-title').boundingBox();
  const start=await row.boundingBox(),end=await cards.filter({hasText:names[1000]}).boundingBox();
  await page.mouse.move(title.x+title.width-20,start.y+start.height/2);
  await page.mouse.down();
  await page.mouse.move(title.x+6,end.y+end.height/2,{steps:6});
  await page.mouse.up();
  await settle();
  assert.deepEqual(await selected.allTextContents(),names.slice(998,1001));
  console.log('PASS marquee selects items 999, 1000 and 1001 together');

  // Discard the browser display cache. A new boot must read the saved local preference.
  await page.evaluate(()=>localStorage.removeItem('hamster.files.view'));
  await page.reload();
  await listing(count,names[0]);
  assert(!await pager.isVisible());
  await settings();
  assert(!await enabled.isChecked());
  await enabled.check();
  await close();
  await listing(50);
  assert(await pager.isVisible());
  assert.equal(await page.inputValue('#pageSize'),'50','restore the previous numeric page size');
  await page.selectOption('#pageSize','100');
  await listing(100);
  await settings();
  assert(await enabled.isChecked());
  assert.equal(await size.inputValue(),'100','footer changes are reflected in settings');
  await close();
  console.log('PASS reload from saved preferences, restore pagination, footer and settings sync');

  await page.click('#paneToggle');
  await checkSplit(page,names[0],[dir]);
  const second=page.frameLocator(panes).first();
  async function bothPanes(n,all){
    await listing(n,names[0]);
    const frame=await (await page.locator(panes).first().elementHandle()).contentFrame();
    await frame.waitForFunction(expected=>rows.length===expected&&!document.getElementById('newFolder').disabled,n);
    for(const scope of [page,second]){
      assert.equal(await scope.locator('.explorer-footer .pagination').isVisible(),!all);
      if(!all)assert.equal(await scope.locator('#pageSize').inputValue(),String(n));
      assert.deepEqual(await scope.locator('#entries').evaluate(()=>rows.map(x=>x.Name)),names.slice(0,n));
    }
  }
  await bothPanes(100,false);
  await settings();
  await size.selectOption('50');
  await close();
  await bothPanes(50,false);
  await settings();
  await enabled.uncheck();
  await close();
  await bothPanes(count,true);
  await settings();
  await enabled.check();
  await close();
  await bothPanes(50,false);
  await second.locator('#pageSize').selectOption('100');
  await bothPanes(100,false);
  assert.deepEqual(errors,[]);
  console.log('PASS both panes stay in sync after settings changes and a page size change in the second pane');
}

runPaneTest(check,{ignoreDefaultArgs:['--hide-scrollbars']}).catch(error=>{console.error(error);process.exitCode=1});
