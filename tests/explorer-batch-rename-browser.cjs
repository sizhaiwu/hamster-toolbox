// node tests/explorer-batch-rename-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const folder=path.join(root,'batch'),files=['a.txt','b.txt','c.txt'];
  await fs.mkdir(folder);
  for(const name of files)await fs.writeFile(path.join(folder,name),name);
  await navigate(page,folder,files[0]);
  const input=page.locator('#inlineRenameInput'),selected=page.locator('#entries .entry.selected');
  const press=key=>page.keyboard.press(key);
  const renamed=['旅行 (1).txt','旅行 (2).txt','旅行 (3).txt'];
  const verify=async names=>{
    await entry(page,names[0]).waitFor();
    assert.deepEqual((await fs.readdir(folder)).sort(),names);
    for(const [idx,name] of names.entries())assert.equal(await fs.readFile(path.join(folder,name),'utf8'),files[idx]);
  };
  await entry(page,files[0]).click();
  await press('Control+a');
  assert.equal(await selected.count(),3);
  await press('F2');
  await input.waitFor();
  assert.match(await page.locator('#summary').innerText(),/3/);
  await input.fill('取消');
  await press('Escape');
  await verify(files);
  await press('F2');
  await input.fill('不要提交');
  await input.blur();
  await verify(files);
  await entry(page,files[1]).click({button:'right'});
  await page.locator('#contextMenu .context-quick-actions button').filter({hasText:'重命名'}).click();
  await input.waitFor();
  await press('Escape');
  await press('F2');
  await input.waitFor();
  await page.keyboard.insertText('旅行');
  await press('Enter');
  await verify(renamed);
  assert.equal(await selected.count(),3);
  await press('Control+z');
  await verify(files);
  await press('Control+y');
  await verify(renamed);
  console.log('PASS multi-select F2, cancel, blur, context menu, numbering, preserved selection and grouped undo/redo');

  const mixed=path.join(root,'mixed');
  const names=['image.jpg','image (1).jpg','other.jpg','video.mp4'];
  await fs.mkdir(mixed);
  for(const name of names)await fs.writeFile(path.join(mixed,name),name);
  await navigate(page,mixed,names[0]);
  for(const name of [names[3],names[2],names[0]]){
    await entry(page,name).click({modifiers:name===names[3]?[]:['Control']});
  }
  await press('F2');
  await input.waitFor();
  await page.keyboard.insertText('image');
  await press('Enter');
  await entry(page,'image (2).jpg').waitFor();
  const outputs=['image (2).jpg','image (1).jpg','image (3).jpg','image (1).mp4'];
  for(const [i,name] of outputs.entries())assert.equal(await fs.readFile(path.join(mixed,name),'utf8'),names[i]);
  assert.equal(await selected.count(),3);
  console.log('PASS reverse click order, same stem as focused file, mixed extensions, skip existing number');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
