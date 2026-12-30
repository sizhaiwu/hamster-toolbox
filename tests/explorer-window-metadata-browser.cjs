// Exercise virtualized list metadata against a temporary local directory.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const dir=path.join(await fs.realpath(root),'Metadata');
  await fs.mkdir(dir);
  const names=Array.from({length:240},(_,i)=>'entry'+String(i).padStart(3,'0')+'.txt');
  for(let i=0;i<names.length;i+=30){
    await Promise.all(names.slice(i,i+30).map(name=>fs.writeFile(path.join(dir,name),'test')));
  }
  await page.waitForSelector('#entries .entry');
  await navigate(page,dir,names[0]);
  await page.evaluate(async()=>{
    showAll=true;view='list';sortGroup='none';listColumns=['created','attributes'];
    window.reads=[];
    const request=api;
    api=async(...args)=>{
      if(args[0]==='properties'&&args[1]?.Columns)reads.push(args[1].Path);
      return request(...args);
    };
    await navigate(path,{force:true,remember:false,scroll:0});pauseLiveDirectory();
  });
  const jump=async end=>{
    await page.evaluate(end=>scrollTo(0,end?document.documentElement.scrollHeight:0),end);
    await page.waitForFunction(end=>{
      const {card}=selectionCards.at(end?-1:0);
      return card.explorerEntry===rows.at(end?-1:0)&&card.columnFields?.has('attributes')&&!columnReads.size&&!columnQueue.length;
    },end);
  };
  for(const end of [false,true,false,true,false])await jump(end);
  const paths=await page.evaluate(()=>reads);
  assert(paths.length>1&&paths.length<names.length);
  assert.equal(paths.length,new Set(paths).size,'no repeated reads for remounted entries');
  assert.equal(await page.evaluate(()=>selectionCards[0].card.querySelector('[data-list-column=attributes]').textContent!=='—'),true);
  await page.locator('#entries').focus();
  await page.keyboard.press('Control+a');
  assert.equal(await page.evaluate(()=>selection.size),names.length);
  await page.evaluate(()=>explorerSearch.tag(selected()));
  await page.fill('#findTagText','virtualized');
  await page.click('#findTagSave');
  await page.waitForFunction(()=>!$('findTags').open);
  assert(await page.evaluate(()=>rows.every(item=>item.Tags?.includes('virtualized'))));
  await jump(true);
  assert(await page.evaluate(()=>selectionCards.at(-1).card.querySelector('.entry-tags')?.title.includes('virtualized')));
  await page.evaluate(async()=>{
    selection.clear();
    await navigate(path,{force:true,remember:false,scroll:0});pauseLiveDirectory();
  });
  await jump(false);
  assert.equal(await page.evaluate(()=>reads.filter(p=>p===rows[0].Path).length),2,'new listing versions need fresh metadata');
  const nested=path.join(dir,'nested');
  await fs.mkdir(nested);
  await page.evaluate(async()=>{
    listColumns=['count'];
    await navigate(path,{force:true,remember:false,scroll:0});pauseLiveDirectory();
  });
  const count=value=>page.waitForFunction(expected=>selectionCards.some(({card})=>
    card.explorerEntry.Name==='nested'&&card.querySelector('[data-list-column=count]')?.textContent===String(expected)),value);
  await count(0);
  await fs.writeFile(path.join(nested,'one.txt'),'test');
  await page.evaluate(async()=>{
    const data=await api('list',{Path:path,Force:true,Live:true,ShowAll:true});
    applyLiveDirectory(data);
  });
  await count(1);
  assert.deepEqual(errors,[]);
  console.log('PASS virtualized column reads, invalidation and offscreen batch tags');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
