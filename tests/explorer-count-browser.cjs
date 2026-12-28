// node tests/explorer-count-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,entry,navigate}=require('./explorer-panes-browser.cjs');

// An input's rectangle can be stationary while its native text moves.
// Compare the actual ink in the same light-theme crop, excluding the frame.
async function inkRows(page,clip){
  const png=await page.screenshot({clip,caret:'hide',scale:'css'});
  return page.evaluate(async src=>{
    const image=new Image();image.src=src;await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,image.width,image.height).data;
    let first=image.height,last=-1;
    for(let i=0;i<pixels.length;i+=4){
      if(pixels[i+1]>=155)continue;
      const y=Math.floor(i/4/image.width);
      first=Math.min(first,y);last=Math.max(last,y);
    }
    return [first,last];
  },'data:image/png;base64,'+png.toString('base64'));
}

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const base=path.join(root,'demo'),album=path.join(base,'相册');
  await fs.mkdir(path.join(album,'子目录'),{recursive:true});
  await fs.mkdir(path.join(base,'空目录'));
  for(const file of ['hello.txt','相册/1.txt','相册/2.txt','相册/子目录/3.txt'])await fs.writeFile(path.join(base,file),'sample');
  let scans=0;
  page.on('request',request=>{
    if(request.url().includes('/properties-size')&&request.postDataJSON().Path===album)scans++;
  });
  await navigate(page,base,'相册');
  await page.click('.layout-shortcut[data-layout=list]');
  await page.click('#listColumnsButton');
  await page.locator('#listColumnsMenu button',{hasText:/^数量$/}).click();
  await page.locator('#listColumnsMenu button',{hasText:/^总数量$/}).click();
  await page.locator('#listColumnsMenu button',{hasText:/^大小$/}).click();
  await page.keyboard.press('Escape');
  const totalColumn='[data-list-column=total-count]';
  await entry(page,'相册').locator(totalColumn).filter({hasText:/^3$/}).waitFor();
  await entry(page,'空目录').locator(totalColumn).filter({hasText:/^0$/}).waitFor();
  assert.equal(await entry(page,'hello.txt').locator(totalColumn).textContent(),'—');
  await entry(page,'相册').locator('[data-list-column=count]').filter({hasText:'2'}).waitFor();
  await entry(page,'空目录').locator('[data-list-column=count]').filter({hasText:'0'}).waitFor();
  const heading=page.locator('#listHeader [data-sort-key=count]');
  await heading.click();
  await page.waitForFunction(()=>document.querySelector('#entries .entry-title')?.textContent==='相册'&&document.querySelector('#entries .entry')?.explorerEntry?.SortMetadata?.Count?.Files===2);
  await heading.click();
  await page.waitForFunction(()=>document.querySelector('#entries .entry-title')?.textContent==='空目录');
  const totalHeading=page.locator('#listHeader [data-sort-key=total-count]');
  for(const expected of ['相册','空目录']){
    await totalHeading.click();
    await page.waitForFunction(name=>!loading&&sortKey==='total-count'&&document.querySelector('#entries .entry-title')?.textContent===name,expected);
  }
  await page.click('#detailsToggle');
  await page.locator('#detailsSymbol .control-icon').waitFor();
  assert.equal(await page.locator('.details-heading').evaluate(el=>getComputedStyle(el).borderBottomWidth),'1px');
  await entry(page,'空目录').click();
  await page.locator('#detailsFileTotal',{hasText:'0 个文件'}).waitFor();
  await entry(page,'相册').click();
  await page.locator('#detailsFileTotal',{hasText:'3 个文件'}).waitFor();
  await page.keyboard.press('Alt+Enter');
  await page.locator('#propertiesDialog[open] dd',{hasText:'3 项 · 2 个文件 · 1 个文件夹'}).waitFor();
  await page.locator('#propertiesDialog[open] dd',{hasText:'3 个文件'}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(scans,1,'details and properties reuse the listing scan');
  await page.locator('#detailsFields dd',{hasText:'3 项 · 2 个文件 · 1 个文件夹'}).waitFor();
  await page.locator('#detailsContents button').nth(2).waitFor();
  assert.equal(await page.locator('#detailsContents button').count(),3);
  assert.equal(await page.locator('.explorer-path-bar').evaluate(el=>getComputedStyle(el).boxShadow),'none');
  for(const scale of [100,90,125]){
   await page.setViewportSize({width:scale===125?2360:1700,height:1040});
   await page.evaluate(scale=>{
     window.hamsterPresentation.apply({fontScale:scale===125?125:100},false);
     explorerOptions.scale=String(scale);applyExplorerAppearance();
   },scale);
   for(const layout of ['list','grid','columns','photos']){
    await page.click('.layout-shortcut[data-layout='+layout+']');
    const folder=entry(page,'相册'),label=folder.locator('.entry-title');
    await folder.click();
    const before=await label.boundingBox(),neighbor=await entry(page,'空目录').boundingBox();
    const clip={x:Math.floor(before.x)+2,y:Math.floor(before.y)-1,width:58,height:Math.ceil(before.height)+2};
    const ink=layout==='list'?await inkRows(page,clip):null;
    await page.keyboard.press('F2');
    const editor=page.locator('#inlineRenameInput');
    await editor.waitFor();
    const box=await editor.boundingBox(),after=await label.boundingBox();
    assert.deepEqual(before,after,layout+' label moved');
    assert.deepEqual(await entry(page,'空目录').boundingBox(),neighbor,layout+' neighbor moved');
    const style=await label.evaluate(el=>{const s=getComputedStyle(el);return [s.textAlign,parseFloat(s.lineHeight),parseFloat(s.paddingTop),parseFloat(s.paddingLeft)]});
    const dx=style[0]==='center'?box.x+box.width/2-before.x-before.width/2:box.x-before.x+(6-style[3])*scale/100;
    const dy=box.y+box.height/2-before.y-(style[2]+style[1]/2)*scale/100;
    assert(Math.abs(dx)<1.1&&Math.abs(dy)<1.1,layout+' editor offset '+JSON.stringify({dx,dy,style,before,box}));
    if(ink){
      await page.keyboard.press('End');
      assert(ink[1]>ink[0]);
      assert.deepEqual(await inkRows(page,clip),ink,'filename baseline moved at '+scale+'%');
    }
    await page.keyboard.press('Escape');
   }
  }
  await page.evaluate(()=>{pageSize=50;showAll=false;defaultSort='name';defaultOrder='asc'});
  await Promise.all(Array.from({length:55},(_,i)=>fs.writeFile(path.join(album,'0extra'+i+'.txt'),'x')));
  await page.locator('#detailsContents button',{hasText:'1.txt'}).click();
  await page.locator('#entries .entry.selected .entry-title',{hasText:'1.txt'}).waitFor();
  assert.equal(await page.evaluate(()=>offset),50);
  assert.deepEqual(errors,[]);
  console.log('Folder count, details, properties and rename geometry passed');
}).catch(error=>{console.error(error);process.exitCode=1});
