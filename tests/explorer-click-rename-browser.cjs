// node tests/explorer-click-rename-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const dir=path.join(root,'rename'),folder='Album.2026',file='draft.v1.txt',other='notes.txt';
  await fs.mkdir(path.join(dir,folder),{recursive:true});
  for(const name of [file,other,path.join(folder,'child.txt')])await fs.writeFile(path.join(dir,name),name);
  await navigate(page,dir,file);
  const clickTime=await page.evaluate(()=>boot.DoubleClickMS);
  if(process.platform==='win32')assert(Number.isInteger(clickTime)&&clickTime>0,'Windows system double-click interval');
  const input=page.locator('#inlineRenameInput');
  const title=name=>entry(page,name).locator('.entry-title');
  const listClick={position:{x:10,y:10}};
  // Separate deliberate single clicks and allow any delayed rename to fire.
  async function expectSelection(...names){
    await page.waitForTimeout((clickTime||500)+150);
    assert.equal(await input.count(),0,'unexpected rename while selecting '+names.join(', '));
    const selected=await page.locator('#entries .entry.selected .entry-title').allTextContents();
    assert.deepEqual(selected.sort(),names.sort());
  }
  async function expectEditor(name,selected){
    await input.waitFor();
    assert.equal(await input.inputValue(),name);
    assert.equal(await input.evaluate(el=>document.activeElement===el),true);
    assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),selected);
  }

  await page.click('.layout-shortcut[data-layout=list]');
  await title(file).click(listClick);
  await expectSelection(file);
  // The title element spans the name column, well beyond the visible text.
  const column=await title(file).boundingBox();
  await title(file).click({position:{x:column.width-10,y:10}});
  await expectSelection(file);
  await title(file).click(listClick);
  await page.keyboard.press('Shift');
  await expectSelection(file);
  for(const cell of ['.entry-icon','.entry-meta','.entry-date']){
    await entry(page,file).locator(cell).click();
    await expectSelection(file);
  }
  await title(file).click({...listClick,modifiers:['Control']});
  await expectSelection();
  await title(file).click(listClick);
  await title(file).click({...listClick,modifiers:['Shift']});
  await expectSelection(file);
  await title(other).click({...listClick,modifiers:['Shift']});
  await expectSelection(file,other);
  await title(file).click(listClick);
  await expectSelection(file);
  await page.click('#moreActions > summary');
  await page.click('#selectMode');
  const check=page.locator('#entries .entry').filter({hasText:other}).locator('.entry-check input');
  await check.check();
  await expectSelection(file,other);
  await title(other).click(listClick);
  await expectSelection(file);
  await title(file).click(listClick);
  await expectSelection();
  await page.click('#moreActions > summary');
  await page.click('#selectMode');
  console.log('PASS title whitespace, key cancellation, icons, metadata, Ctrl, Shift and checkboxes');

  await title(file).click(listClick);
  await expectSelection(file);
  await title(file).click(listClick);
  assert.equal(await input.count(),0,'wait for the possible double-click');
  await expectEditor(file,'draft.v1');
  await page.keyboard.insertText('final');
  await page.keyboard.press('Enter');
  await entry(page,'final.txt').waitFor();
  assert.equal(await fs.readFile(path.join(dir,'final.txt'),'utf8'),file);
  assert.deepEqual((await fs.readdir(dir)).sort(),[folder,'final.txt',other].sort());
  await title(other).dblclick(listClick);
  await page.locator('#fileEditor[open] .cm-content').waitFor();
  assert.equal(await page.textContent('#fileEditorName'),other);
  await page.click('#fileEditorClose');
  await expectSelection(other);
  // A pending rename must not follow the selection to another row.
  await title(other).click(listClick);
  await title('final.txt').click(listClick);
  await expectSelection('final.txt');
  console.log('PASS list name click, stem replacement, saved extension and double-click open');

  await page.click('.layout-shortcut[data-layout=grid]');
  const label=title(folder),gridClick={position:{x:(await label.boundingBox()).width/2,y:10}};
  await label.click(gridClick);
  await expectSelection(folder);
  await label.click(gridClick);
  await expectEditor(folder,folder);
  await input.fill('discard');
  await page.keyboard.press('Escape');
  await expectSelection(folder);
  await label.dblclick(gridClick);
  await entry(page,'child.txt').waitFor();
  await expectSelection();
  await page.evaluate(()=>{explorerOptions.single='on'});
  await title('child.txt').click();
  await page.locator('#fileEditor[open] .cm-content').waitFor();
  assert.equal(await input.count(),0,'single-click opening takes priority over renaming');
  assert.deepEqual(errors,[]);
  console.log('PASS grid folder name click, cancellation and double-click on a selected folder');
}).catch(error=>{console.error(error);process.exitCode=1});
