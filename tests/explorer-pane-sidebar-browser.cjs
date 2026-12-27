// node tests/explorer-pane-sidebar-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,entry,tab,navigate,panes,checkSplit}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const dir=name=>name==='Foxtrot'?path.join(root,'Charlie',name):path.join(root,name);
  const marker=name=>name+'.txt';
  const quick=name=>page.locator('#favorites .location-button').filter({hasText:name});
  await page.waitForSelector('#entries .entry');
  for(const name of ['Delta','Echo','Alpha','Bravo','Charlie']){
    await fs.mkdir(dir(name));
    await fs.writeFile(path.join(dir(name),marker(name)),name);
    if(name==='Charlie'){
      await fs.mkdir(dir('Foxtrot'));
      await fs.writeFile(path.join(dir('Foxtrot'),marker('Foxtrot')),'secondary bookmark');
    }
    await navigate(page,dir(name),marker(name));
    await page.click('#favorite');
    await quick(name).waitFor();
    await page.waitForFunction(()=>!quickAccessSaving);
    if(name==='Alpha'||name==='Bravo'){
      await page.click('#newTab');
      await entry(page,marker(name)).waitFor();
    }
  }
  await tab(page,'Alpha').click();
  await entry(page,marker('Alpha')).waitFor();
  await page.click('#paneToggle');
  await checkSplit(page,marker('Alpha'),[dir('Bravo')]);
  await tab(page,'Charlie').click({button:'right'});
  await page.click('#contextMenu [data-pane-action="join"]');
  await checkSplit(page,marker('Alpha'),[dir('Bravo'),dir('Charlie')]);
  const middle=page.frameLocator(panes).nth(0),right=page.frameLocator(panes).nth(1);

  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  // Verify the actual rows as well as the path. An old listing with an updated
  // address bar (or a sidebar following only the primary tab) must not pass.
  async function state(names,active){
    const scopes=[page,middle,right].slice(0,names.length);
    for(const [index,name] of names.entries()){
      await entry(scopes[index],marker(name)).waitFor();
      assert.equal(await scopes[index].locator('#location').inputValue(),dir(name));
    }
    await settle();
    const activeName=names[active];
    assert.deepEqual(await page.locator('#favorites .location-button.active .location-name').allTextContents(),[activeName],'sidebar follows the focused listing');
    for(const selector of ['.browser-tab.active','.tab-label[aria-selected=true]','.tab-label[tabindex="0"]']){
      assert.deepEqual(await page.locator('#fileTabs '+selector+' .location-name').allTextContents(),[activeName],'only the current tab matches '+selector);
    }
    if(names.length>1){
      assert.deepEqual(await page.locator('#fileTabs .pane-focused .location-name').allTextContents(),[activeName],'highlight only the focused tab');
      assert.equal(await page.locator('#explorerPanes iframe.pane-focused').count(),active===0?0:1);
      if(active>0)assert.equal(await page.locator('#explorerPanes iframe.pane-focused').evaluate(f=>f.contentDocument.getElementById('location').value),dir(activeName));
      for(const [index,scope] of scopes.entries())assert.equal(await scope.locator('#app>main.pane-focused').count(),index===active?1:0,'only the focused listing is highlighted, checking '+names[index]);
    }
  }

  await state(['Alpha','Bravo','Charlie'],0);
  const selectedColor=scope=>scope.locator('#entries .entry.selected').first().evaluate(el=>getComputedStyle(el).backgroundColor);
  const addressColor=scope=>scope.locator('.explorer-path-bar').evaluate(el=>getComputedStyle(el).borderColor);
  await entry(page,marker('Alpha')).click();
  const accent=await addressColor(page),selection=await selectedColor(page);
  await entry(right,marker('Charlie')).click();
  assert.equal(await entry(right,marker('Charlie')).getAttribute('aria-pressed'),'true');
  await state(['Alpha','Bravo','Charlie'],2);
  await page.mouse.move(1000,600);
  await page.waitForFunction(active=>getComputedStyle(document.querySelector('.explorer-path-bar')).borderColor!==active,accent);
  assert.equal(await addressColor(right),accent);
  assert.notEqual(await selectedColor(page),selection,'inactive file selection uses a different tint');
  assert.equal(await entry(page,marker('Alpha')).getAttribute('aria-pressed'),'true','the original selection survives');
  await quick('Delta').click();
  await state(['Alpha','Bravo','Delta'],2);
  const divider=page.locator('#explorerPanes [role=separator]').last();
  const box=await divider.boundingBox(),before=await page.locator(panes).last().boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  await page.mouse.move(box.x-30,box.y+box.height/2,{steps:5});
  await page.mouse.up();
  await settle();
  assert((await page.locator(panes).last().boundingBox()).width>before.width+20,'divider resized the right pane');
  await state(['Alpha','Bravo','Delta'],2);
  await page.setViewportSize({width:1540,height:840});
  await state(['Alpha','Bravo','Delta'],2);
  await page.setViewportSize({width:1700,height:900});
  await state(['Alpha','Bravo','Delta'],2);
  await page.click('#sidebarToggle');
  await settle();
  await page.click('#sidebarToggle');
  await state(['Alpha','Bravo','Delta'],2);
  // No intermediate refocus of the right-hand pane.
  await quick('Delta').click();
  await state(['Alpha','Bravo','Delta'],2);
  await quick('Echo').click();
  await state(['Alpha','Bravo','Echo'],2);
  await right.locator('#back').click();
  await state(['Alpha','Bravo','Delta'],2);
  await right.locator('#forward').click();
  await state(['Alpha','Bravo','Echo'],2);
  console.log('PASS repeated Quick Access, back and forward preserve the active right pane');

  await tab(page,'Bravo').click();
  await state(['Alpha','Bravo','Echo'],1);
  await quick('Charlie').click();
  await state(['Alpha','Charlie','Echo'],1);
  await entry(middle,'Foxtrot').dblclick();
  await entry(middle,marker('Foxtrot')).waitFor();
  await page.click('#favorite:enabled');
  await quick('Foxtrot').waitFor();
  await page.waitForFunction(()=>!quickAccessSaving);
  await state(['Alpha','Foxtrot','Echo'],1);
  await middle.locator('#back').click();
  await state(['Alpha','Charlie','Echo'],1);
  console.log('PASS resizing and bookmarking a secondary directory retain focus and accessible tab state');
  await entry(page,marker('Alpha')).click();
  await state(['Alpha','Charlie','Echo'],0);
  await quick('Bravo').click();
  await state(['Bravo','Charlie','Echo'],0);
  console.log('PASS tab and row clicks retarget sidebar navigation and highlights');

  await entry(right,marker('Echo')).click();
  await state(['Bravo','Charlie','Echo'],2);
  await page.keyboard.press('Control+w');
  await page.waitForFunction(()=>document.querySelectorAll('#explorerPanes iframe').length===1);
  const focused=await page.locator('#fileTabs .pane-focused .location-name').textContent();
  assert(['Bravo','Charlie'].includes(focused),'focus returns to a visible pane');
  const index=focused==='Bravo'?0:1;
  await state(['Bravo','Charlie'],index);
  await quick('Delta').click();
  await state(index===0?['Delta','Charlie']:['Bravo','Delta'],index);
  await page.locator('#fileTabs .browser-tab').filter({hasText:index===0?'Charlie':'Delta'}).locator('.tab-close').click();
  await page.waitForFunction(()=>!document.querySelector('#explorerPanes iframe'));
  await quick('Alpha').click();
  await state(['Alpha'],0);
  await page.click('#paneToggle');
  await checkSplit(page,marker('Alpha'),[dir('Alpha')]);
  await entry(middle,marker('Alpha')).click();
  await quick('Bravo').click();
  await state(['Alpha','Bravo'],1);
  await page.click('#newTab');
  await entry(page,marker('Bravo')).waitFor();
  assert.equal(await page.locator('#location').inputValue(),dir('Bravo'));
  assert.equal(await page.locator('#fileTabs .browser-tab').count(),3);
  console.log('PASS new tab uses the focused location even after starting with two identical paths');
  assert.deepEqual(errors,[]);
  console.log('PASS closing the active pane and the final secondary pane clears stale sidebar targets');
}

runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
