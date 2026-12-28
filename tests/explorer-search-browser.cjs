const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
runPaneTest(async(page,root)=>{
 const base=path.join(root,'搜索测试'),sub=path.join(base,'摄影'),excluded=path.join(base,'排除');
 const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.log('pageerror',e.message)});
 await fs.mkdir(sub,{recursive:true});await fs.mkdir(excluded);
 for(const [folder,name,text] of [[base,'Report.txt','bluebird'],[base,'空白.docx',''],[sub,'碧蓝航线.JPG',''],[sub,'report2.txt','bluebird'],[sub,'record.7z.001',''],[excluded,'skip.txt','']]){
  await fs.writeFile(path.join(folder,name),text);
 }
 await navigate(page,base,'Report.txt');
 const field=page.locator('#search');
 async function results(term,total){
  const response=page.waitForResponse(r=>r.url().includes('api/list')&&r.request().postDataJSON()?.Search===term);
  await field.fill(term);await field.press('Enter');const reply=await response;
  assert(reply.ok(),await reply.text());
  await page.waitForFunction(term=>!loading&&displayedSearch===term,term);
  const names=await page.evaluate(()=>rows.map(x=>x.Name));console.log(term,names);
  assert.equal(names.length,total);
 }
 await page.keyboard.press('Control+f');
 await page.waitForSelector('#findPanel');
 for(const width of [1540,390,320,1280]){
  await page.setViewportSize({width,height:790});
  await page.waitForTimeout(150);
  const rect=await page.locator('#findPanel').boundingBox();
  assert(rect.x>=0&&rect.x+rect.width<=width+1,JSON.stringify(rect));
  if(process.env.SEARCH_SCREEN)await page.screenshot({path:path.join(process.env.SEARCH_SCREEN,'search-'+width+'.png')});
 }
 await page.click('[data-scope="tree"]');await page.click('[data-type="image"]');await page.click('#findRun');
 await entry(page,'碧蓝航线.JPG').waitFor();
 await results('blhx',1);await results('bilanhangxian',1);
 await results('rprt',2);await results('*.txt',3);await results('ext:txt dm:today size:>1',2);
 await results('content:bluebird',2);await results('archive:split',1);
 await results('摄影\\碧蓝',1);await results('folder: count:0',0);
 await results('report',2);
 assert(await page.locator('.entry-title mark').count()===2);
 await page.click('#findFilter');await page.click('#findSave');await page.locator('#findSaved button').first().waitFor();await page.click('#findSettings');
 await page.waitForFunction(()=>document.querySelector('#findIndexState').textContent.length>0);
 for(const [width,zoom] of [[1280,1],[390,1.25],[320,1],[1280,1.25]]){
  await page.setViewportSize({width,height:720});
  const box=await page.locator('#searchConfig').evaluate((dlg,zoom)=>{
   dlg.style.setProperty('--explorer-dialog-zoom',zoom);
   const rect=s=>dlg.querySelector(s).getBoundingClientRect();
   const c=rect('#findRank'),l=rect('.find-check span');
   return [c.width,c.height,l.left-c.right,Math.abs(c.y+c.height/2-l.y-l.height/2),dlg.scrollWidth-dlg.clientWidth,dlg.getBoundingClientRect().width]
  },zoom);
  assert(box[0]>=13&&box[0]<=26&&Math.abs(box[0]-box[1])<1&&box[2]>2&&box[3]<2&&box[4]<=1&&box[5]<=width,JSON.stringify({width,box}));
  if(process.env.SEARCH_SCREEN)await page.locator('#searchConfig').screenshot({path:path.join(process.env.SEARCH_SCREEN,'settings-'+width+'-'+zoom+'.png')});
 }
 await page.locator('.find-check span').click();assert(await page.isChecked('#findRank'));
 await page.locator('#findRank').click();assert(!await page.isChecked('#findRank'));
 await page.fill('#findRoots',base);await page.fill('#findExclude',excluded);await page.click('#findApply');await page.waitForSelector('#searchConfig',{state:'hidden'});
 await page.click('#findFilter');await page.click('[data-scope="pc"]');await page.click('#findRun');
 await page.waitForFunction(()=>!loading&&!path&&total===2);
 assert(!await page.locator('#entries').evaluate(e=>e.classList.contains('drive-grid')));
 await results('*.txt',2);
 await entry(page,'report2.txt').click({button:'right'});
 await page.locator('#contextMenu button').filter({hasText:'设置标签'}).click();
 await page.fill('#findTagText','工作');await page.click('#findTagSave');
 await page.locator('#findTags').waitFor({state:'hidden'});
 await results('tag:工作',1);
 await entry(page,'report2.txt').click({button:'right'});
 await page.locator('#contextMenu button').filter({hasText:/^打开所在文件夹$/}).click();
 await page.waitForFunction(sub=>!loading&&path===sub,sub);
 await page.keyboard.press('Control+f');await page.click('#findSettings');
 await page.waitForFunction(base=>document.querySelector('#findRoots').value===base,base);
 await page.click('#findPause');await page.waitForFunction(()=>document.querySelector('#findPause').dataset.action==='resume');
 await page.click('#findPause');await page.waitForFunction(()=>document.querySelector('#findPause').dataset.action==='pause');
 await page.fill('#findRoots','');await page.click('#findApply');
 await page.waitForSelector('#searchConfig',{state:'hidden'});
 assert.deepEqual(errors,[]);
 console.log('PASS filters, search index, tags, reveal and responsive panel');
}).catch(err=>{console.error(err);process.exitCode=1});
