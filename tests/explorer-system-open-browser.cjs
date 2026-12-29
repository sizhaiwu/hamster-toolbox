// Windows only. Run with a disposable profile and intercept application launches.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[],opens=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/open-with*',route=>{
    opens.push(route.request().postDataJSON());
    return route.fulfill({json:{OK:true}});
  });
  await page.waitForSelector('#roots .computer-drive-space');
  const disks=page.waitForResponse(r=>r.url().includes('/api/drive-space')&&r.ok());
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const spaces=await (await disks).json();
  const drive=path.parse(root).root;
  const stat=await fs.statfs(root);
  assert.equal(spaces[drive].Total,stat.blocks*stat.bsize);
  assert(Math.abs(spaces[drive].Free-stat.bavail*stat.bsize)<256*2**20);
  console.log('PASS real disk capacity',drive,'and focus refresh');
  const settings=async()=>{
    await page.click('#openGeneralSettings');
    await page.click('#generalTabPlayback');
  };
  const folder=path.join(root,'Documents');
  await fs.mkdir(folder);
  for(const name of ['notes.txt','main.go','example.cpp','data.zip','song.mp3','scan.pdf','photo.jpg']){
    await fs.writeFile(path.join(folder,name),'sample');
  }
  await navigate(page,folder,'notes.txt');
  for(const name of ['notes.txt','main.go','example.cpp']){
    await entry(page,name).dblclick();
    await page.waitForSelector('#fileEditor[open] .cm-content');
    assert.equal(await page.textContent('#fileEditorName'),name);
    await page.click('#fileEditorClose');
  }
  assert.equal(opens.length,0);
  await entry(page,'notes.txt').click();
  await page.keyboard.press('Space');
  await page.waitForSelector('#viewer[open]');
  assert(!await page.isVisible('#fileEditor'));
  await page.keyboard.press('Control+w');
  await settings();
  assert.equal(await page.inputValue('#TextOpenMode'),'editor');
  const textSaved=page.waitForResponse(r=>r.url().includes('/api/ui-settings')&&r.ok());
  await page.selectOption('#TextOpenMode','system');
  await textSaved;
  assert.equal(await page.inputValue('#ImagePreviewMode'),'current');
  assert.equal(await page.inputValue('#VideoPreviewMode'),'current');
  const saved=page.waitForResponse(r=>r.url().includes('/api/ui-settings')&&r.ok());
  await page.selectOption('#ImagePreviewMode','system');
  await saved;
  await page.reload();
  await settings();
  assert.equal(await page.inputValue('#ImagePreviewMode'),'system');
  assert.equal(await page.inputValue('#VideoPreviewMode'),'current');
  await page.click('#closeGeneralSettings');
  assert.equal(await page.inputValue('#TextOpenMode'),'system');
  await navigate(page,folder,'notes.txt');
  for(const name of ['notes.txt','data.zip','song.mp3','scan.pdf','photo.jpg']){
    const launched=page.waitForResponse(r=>r.url().includes('/api/open-with'));
    await entry(page,name).dblclick();
    await launched;
    const request=opens.at(-1);
    assert.equal(request.Path,path.join(folder,name));
    assert(request.Default&&request.Version);
    assert(!await page.isVisible('#viewer'));
  }
  assert.equal(opens.length,5);
  await entry(page,'notes.txt').click({button:'right'});
  await page.locator('#contextMenu').getByText('在当前页预览',{exact:true}).click();
  await page.waitForSelector('#viewer[open]');
  assert.equal(opens.length,5);
  assert.deepEqual(errors,[]);
  console.log('PASS saved media defaults, system launch requests for 5 types and explicit internal preview');
}
if(process.platform==='win32')runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
