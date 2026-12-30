// node tests/explorer-shell-new-browser.cjs <toolbox executable> chrome
// Uses local Windows registrations. Never starts registered applications.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');
runPaneTest(async(page,root)=>{
  const dir=path.join(root,'New files');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'marker.txt'),'keep');
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await navigate(page,dir,'marker.txt');
  const types=await page.evaluate(async()=>(await api('explorer-shell',{Action:'new-types'},'')).Types);
  assert(types.some(t=>t.Extension==='.lnk'&&t.Application));
  assert(!types.some(t=>t.Extension==='.txt'));
  const menu=page.locator('#contextSubmenu');
  async function open(){
    await page.waitForFunction(()=>!mutating&&!loading&&!inlineRename);
    await page.mouse.click(680,500,{button:'right'});
    await page.locator('#contextMenu').getByText('新建',{exact:true}).hover();
    await menu.locator('[data-new-extension=".lnk"]').waitFor();
  }
  await open();
  assert.equal(await menu.locator('[data-new-extension]').count(),types.length);
  console.log('Windows types:',types.map(t=>t.Extension).join(', '));
  if(process.env.MENU_PREVIEW)await page.screenshot({path:process.env.MENU_PREVIEW,clip:{x:660,y:210,width:640,height:690}});
  await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  for(const ext of ['.bmp','.doc','.docx','.ppt','.pptx','.xls','.xlsx','.rtf','.zip','.zip']){
    if(!types.some(t=>!t.Application&&t.Extension===ext))continue;
    await open();
    await menu.locator('[data-new-extension="'+ext+'"]').click();
    const field=page.locator('#inlineRenameInput');
    await field.waitFor();
    const name=await field.inputValue();
    assert.equal(path.extname(name),ext);
    await page.keyboard.press('Escape');
    const data=await fs.readFile(path.join(dir,name));
    console.log(name,data.length);
    if(data.length&&ext==='.bmp')assert.equal(data.toString('ascii',0,2),'BM');
    if(data.length&&['.xlsx','.pptx','.zip'].includes(ext))assert.equal(data.toString('ascii',0,2),'PK');
  }
  if(types.some(t=>!t.Application&&t.Extension==='.zip'))assert.equal((await fs.readdir(dir)).filter(n=>n.endsWith('.zip')).length,2);
  assert.equal(await fs.readFile(path.join(dir,'marker.txt'),'utf8'),'keep');
  assert.deepEqual(errors,[]);
  console.log('PASS Windows templates, inline rename, Escape, duplicate names');
}).catch(error=>{console.error(error);process.exitCode=1});
