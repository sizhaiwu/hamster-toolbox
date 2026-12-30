// node tests/explorer-context-view-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const dir=path.join(root,'demo');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'one.txt'),'longer');
  await fs.writeFile(path.join(dir,'two.txt'),'a');
  await navigate(page,dir,'one.txt');
  const menu=page.locator('#contextMenu'),sub=page.locator('#contextSubmenu');
  const item=(scope,text)=>scope.getByText(text,{exact:true});
  const checkGroups=async scope=>{
    const dividers=scope.locator(':scope > [role=separator]');
    assert(await dividers.count()>0);
    assert(await dividers.evaluateAll(nodes=>nodes.every(el=>el.previousElementSibling&&el.nextElementSibling&&
      !el.nextElementSibling.matches('[role=separator]')&&el.getBoundingClientRect().height>0)));
  };
  async function open(label){
    await page.waitForFunction(()=>!loading);
    await page.mouse.click(740,590,{button:'right'});
    await item(menu,label).hover();
    await sub.waitFor();
    assert.equal(await sub.count(),1);
  }
  await open('新建');
  await checkGroups(menu);
  assert.equal(await menu.getByText('新建文件',{exact:true}).count(),0);
  assert(await item(sub,'新建文件夹').isVisible());
  await item(menu,'查看').hover();
  await item(sub,'图标视图').waitFor();
  await checkGroups(sub);
  assert.equal(await sub.locator('[role=menuitemradio][aria-checked=true]').count(),1);
  await item(menu,'排序方式').hover();
  await item(sub,'总数量').waitFor();
  await checkGroups(sub);
  assert.equal(await sub.locator('[role=menuitemradio][aria-checked=true]').count(),3);
  if(process.env.MENU_PREVIEW)await page.screenshot({path:process.env.MENU_PREVIEW,clip:{x:720,y:295,width:590,height:605}});
  await item(sub,'文件大小').click();
  await page.waitForFunction(()=>!loading&&sortKey==='size');
  await open('排序方式');
  assert.equal(await sub.locator('[aria-checked=true]').filter({hasText:'文件大小'}).count(),1);
  await item(sub,'降序').click();
  await page.waitForFunction(()=>!loading&&sortOrder==='desc');
  assert.equal(await page.locator('#entries .entry-title').first().textContent(),'one.txt');
  await open('查看');
  await item(sub,'图标视图').click();
  assert.equal(await page.locator('.layout-shortcut[data-layout=grid]').getAttribute('aria-pressed'),'true');
  await open('查看');
  const extensions=page.locator('#layoutShowExtensions'),before=await extensions.isChecked();
  await item(sub,'显示文件扩展名').click();
  assert.notEqual(await extensions.isChecked(),before);
  await open('查看');
  await item(sub,'详细列表').click();
  await entry(page,'one').click({button:'right'});
  await checkGroups(menu);
  await page.keyboard.press('Escape');
  await page.mouse.click(740,590,{button:'right'});
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator(':focus').textContent(),'新建文件夹');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator(':focus').textContent(),'新建');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:700});
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  await page.mouse.click(320,540,{button:'right'});
  await item(menu,'排序方式').click();
  await item(sub,'返回').waitFor();
  const bounds=await sub.boundingBox();
  assert(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=390&&bounds.y+bounds.height<=700);
  await item(sub,'返回').click();
  assert(await sub.isHidden()&&await menu.isVisible());
  assert.deepEqual(errors,[]);
  console.log('PASS background menu, dividers, layout, sort, keyboard and narrow window');
}).catch(error=>{console.error(error);process.exitCode=1});
