// Run with a local browser build and FFprobe available on PATH.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

function silentWave(rate,seconds){
  const size=rate*seconds*2,buf=Buffer.alloc(44+size);
  buf.write('RIFF');buf.writeUInt32LE(36+size,4);buf.write('WAVEfmt ',8);
  buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);
  buf.writeUInt32LE(rate,24);buf.writeUInt32LE(rate*2,28);
  buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(size,40);
  return buf;
}
async function check(page,root){
  const dir=path.join(root,'Sorting'),child=path.join(dir,'sub'),custom=path.join(dir,'custom');
  for(const folder of [dir,child,custom]){
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder,'a.txt'),'test');
    await fs.writeFile(path.join(folder,'b.wav'),silentWave(8000,2));
    await fs.writeFile(path.join(folder,'c.wav'),silentWave(16000,1));
    await fs.writeFile(path.join(folder,'d.txt'),'test');
  }
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const menu=page.locator('#sortOptions .sort-menu');
  const choose=async selector=>{
    if(!await menu.isVisible())await page.click('#sortTrigger');
    const old=await page.locator('#entries .entry').first().elementHandle();
    await menu.locator(selector).click();
    await page.waitForFunction(el=>!el.isConnected,old);
  };
  const names=()=>page.locator('#entries .entry-title').allTextContents();
  async function open(folder){
    await navigate(page,folder,'a.txt');
    await page.waitForFunction(expected=>document.querySelector('#entries .entry')?.dataset.path.startsWith(expected)&&document.querySelector('#cancelSearch').hidden,folder+path.sep);
  }
  await page.waitForSelector('#entries .entry');
  await open(custom);
  await choose('[data-order-value=desc]');
  await navigate(page,dir,'sub');
  await page.click('#sortTrigger');
  const xy=await menu.locator('[data-sort-value]').evaluateAll(nodes=>nodes.map(n=>[n.offsetLeft,n.offsetTop]));
  assert.equal(xy.length,12);
  assert.equal(new Set(xy.map(p=>p[0])).size,2);
  assert.equal(new Set(xy.map(p=>p[1])).size,6);
  await choose('[data-sort-value=duration]');
  assert.deepEqual((await names()).slice(2),['c.wav','b.wav','a.txt','d.txt']);
  await choose('[data-sort-value=bitrate]');
  assert.deepEqual((await names()).slice(2),['b.wav','c.wav','a.txt','d.txt']);
  await choose('[data-sort-value=name]');
  await choose('[data-folder-order=mixed]');
  assert.deepEqual(await names(),['a.txt','b.wav','c.wav','custom','d.txt','sub']);
  await page.click('#sortTrigger');
  await page.click('#sortGroupOther');
  await choose('[data-group-value=extension]');
  assert.deepEqual(await names(),['a.txt','d.txt','b.wav','c.wav','custom','sub']);
  await page.click('#sortTrigger');
  const saved=page.waitForResponse(r=>r.url().endsWith('/preferences')&&r.request().postDataJSON()?.folderLayout?.layout.sortChildren&&r.ok());
  await page.check('#sortChildren');
  await saved;
  await page.keyboard.press('Escape');
  await open(child);
  assert.deepEqual(await names(),['a.txt','d.txt','b.wav','c.wav']);
  await open(custom);
  assert.deepEqual(await names(),['d.txt','c.wav','b.wav','a.txt']);
  await navigate(page,dir,'sub');
  await page.waitForFunction(()=>document.querySelectorAll('#entries .entry').length===6);
  await page.reload();
  await page.waitForSelector('#entries .entry');
  await page.click('#sortTrigger');
  assert(await page.isChecked('#sortChildren'));
  assert.equal(await page.getAttribute('#sortGroupOther','aria-pressed'),'true');
  await choose('[data-group-value=none]');
  assert.equal(await page.locator('#entries .entry-group-heading').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS sort panel, duration, bitrate, grouping, folder order, inheritance and explicit overrides');
}
runPaneTest(check).catch(e=>{console.error(e);process.exitCode=1});
