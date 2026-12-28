// node tests/explorer-attributes-browser.cjs <toolbox executable>
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const base=path.join(root,'local'),a='one.txt',b='two.txt',folder='album';
  const item=name=>path.join(base,name);
  const attrib=async(name,...args)=>(await exec(path.join(process.env.SystemRoot,'System32','attrib.exe'),[...args,item(name)],{windowsHide:true})).stdout.slice(0,16);
  await fs.mkdir(item(folder),{recursive:true});
  const child=path.join(folder,'child.txt');
  for(const name of [a,b,child])await fs.writeFile(item(name),'temporary');
  const readOnly=page.locator('#propertyReadOnly'),hidden=page.locator('#propertyHidden');
  const close=()=>page.click('#propertiesClose');
  async function change(control){
    const [res]=await Promise.all([
      page.waitForResponse(r=>r.url().includes('/api/attributes')&&r.request().postDataJSON().Attribute),
      control.click()
    ]);
    assert(res.ok(),await res.text());
    await page.waitForSelector('#propertiesClose:enabled');
  }
  async function choose(name,ctrl=false){
    await entry(page,name).click({modifiers:ctrl?['Control']:[]});
  }
  try{
    await navigate(page,base,a);
    await choose(a);
    await page.keyboard.press('Alt+Enter');
    await change(readOnly);
    assert.match(await attrib(a),/R/);
    await close();
    await choose(a);await choose(b,true);
    await entry(page,b).click({button:'right'});
    await page.locator('#contextMenu button').filter({hasText:/^属性/}).click();
    await page.waitForSelector('#propertyReadOnly:enabled');
    assert(await readOnly.evaluate(el=>el.indeterminate));
    assert(await page.locator('#propertiesNative').isHidden());
    if(process.env.ATTRIBUTE_SCREEN)await page.locator('#propertiesDialog').screenshot({path:process.env.ATTRIBUTE_SCREEN});
    await change(hidden);
    assert.match(await attrib(a),/R/);
    assert.doesNotMatch(await attrib(b),/R/);
    for(const name of [a,b])assert.match(await attrib(name),/H/);
    await change(readOnly);
    for(const name of [a,b])assert.match(await attrib(name),/R/);
    await change(readOnly);await change(hidden);
    for(const name of [a,b])assert.doesNotMatch(await attrib(name),/[RH]/);
    console.log('PASS single edit, mixed selection, set and clear, independent flags');
    await close();
    await page.mouse.click(990,560);
    await choose(a);await choose(folder,true);
    await page.keyboard.press('Alt+Enter');
    await page.waitForSelector('#propertyHidden:enabled');
    assert(await page.locator('#propertyFolderNote').isVisible());
    await fs.rename(item(a),item('original.txt'));await fs.writeFile(item(a),'replacement');
    await change(hidden);
    await page.locator('#propertyFailures summary').click();
    assert.match(await page.locator('#propertyFailures li').innerText(),/one\.txt/);
    assert.doesNotMatch(await attrib(a),/H/);
    assert.match(await attrib(folder),/H/);
    assert.doesNotMatch(await attrib(child),/H/);
    assert(await hidden.isChecked(),'failed targets do not leave a false mixed state');
    await change(hidden);
    assert.doesNotMatch(await attrib(folder),/H/);
    await close();
    assert.deepEqual(errors,[]);
    console.log('PASS mixed folders and files, no recursion, stale file skipped and reported');
  }finally{
    for(const name of [a,b,folder,'original.txt'])await attrib(name,'-R','-H').catch(()=>{});
  }
}
if(process.platform==='win32')runPaneTest(check).catch(err=>{console.error(err);process.exitCode=1});
