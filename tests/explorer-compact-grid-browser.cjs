// node tests/explorer-compact-grid-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const dir=path.join(root,'Grid');
  await fs.mkdir(dir);
  const png=await page.evaluate(()=>[[160,240],[240,160]].map(([w,h])=>{
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle=w>h?'#386e85':'#946338';
    ctx.fillRect(0,0,w,h);
    return canvas.toDataURL().split(',')[1];
  }));
  const names=Array.from({length:32},(_,i)=>'Photo-'+(10+i)+(i===2?'-长文件名称'.repeat(12):'')+'.png');
  for(const [i,name] of names.entries())await fs.writeFile(path.join(dir,name),png[i%2],'base64');
  await page.waitForSelector('#entries .entry');
  await navigate(page,dir,names[0]);
  await page.click('#view');
  await page.click('#layoutOptions [data-layout=grid]');
  const grid=page.locator('#entries.grid:not(.photos)');
  await grid.waitFor();
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  for(const name of names.slice(0,2))await entry(page,name).locator('.entry-icon img').evaluate(img=>img.decode());

  // Measure actual card placement, not the configured tile width. The sidebar
  // and the native scrollbar eat into the available space on desktop.
  for(const width of [1900,390]){
    await page.setViewportSize({width,height:860});
    await settle();
    if(width>760){
      const {width:available}=await grid.boundingBox();
      await page.setViewportSize({width:width+Math.round(1600-available),height:860});
      await settle();
    }
    const result=await grid.evaluate(el=>{
      const box=el.getBoundingClientRect();
      const cards=[...el.querySelectorAll('.entry')];
      const rects=cards.map(card=>card.getBoundingClientRect());
      const samples=cards.slice(0,2).map((card,i)=>{
        const img=card.querySelector('.entry-icon img'),title=card.querySelector('.entry-title');
        const css=getComputedStyle(img),image=img.getBoundingClientRect(),caption=title.getBoundingClientRect();
        const center=rects[i].x+rects[i].width/2;
        return {
          name:title.textContent,ratio:img.naturalWidth/img.naturalHeight,fit:css.objectFit,position:css.objectPosition,
          centered:getComputedStyle(title).textAlign==='center',
          compact:['.entry-meta','.entry-date'].every(selector=>{
            const cell=card.querySelector(selector);
            return !cell.getClientRects().length&&title.title.includes(cell.textContent);
          }),
          offset:image.x+image.width/2-center,width:image.width,height:image.height,
          labeled:caption.width>0&&caption.height>0&&caption.top>=image.bottom-1&&caption.bottom<=rects[i].bottom+1
        };
      });
      return {
        width:box.width,columns:rects.filter(rect=>Math.abs(rect.top-rects[0].top)<1).length,
        names:cards.map(card=>card.querySelector('.entry-title').textContent),samples,
        overflow:document.documentElement.scrollWidth>innerWidth+1||el.scrollWidth>el.clientWidth+1||
          rects.some(rect=>rect.left<box.left-1||rect.right>box.right+1)
      };
    });
    console.log('Grid width '+Math.round(result.width)+'px, '+result.columns+' columns');
    assert(!result.overflow,'grid and long filenames must fit the viewport');
    assert.deepEqual(result.names,names);
    for(const [i,sample] of result.samples.entries()){
      assert(Math.abs(sample.ratio-(i===0?2/3:3/2))<.02,'thumbnail keeps source aspect ratio');
      assert(sample.width>0&&sample.height>0&&Math.abs(sample.offset)<1,'thumbnail centered in card');
      assert((sample.fit==='contain'||sample.fit==='scale-down')&&sample.position==='50% 50%'||
        Math.abs(sample.width/sample.height-sample.ratio)<.02,'no cropping or stretching');
      assert(sample.labeled,'visible file name below '+sample.name);
      assert(sample.centered&&sample.compact,'centered caption keeps file details in the tooltip');
    }
    if(width>760)assert(Math.abs(1600-result.width)<24,'expected a 1600px listing');
    assert(result.columns>=(width>760?11:2),'grid must use the available width efficiently');
    if(width>760){
      const card=grid.locator('.entry').nth(2),more=card.locator('.entry-more');
      await page.mouse.move(1,1);
      await settle();
      assert(await more.evaluate(el=>getComputedStyle(el).opacity==='0'),'idle card hides more actions');
      const caption=card.locator('.entry-title'),before=await caption.boundingBox();
      await card.locator('.entry-icon').hover();
      await settle();
      assert(await more.evaluate(el=>{
        const style=getComputedStyle(el),box=el.getBoundingClientRect(),tile=el.closest('.entry').getBoundingClientRect();
        return +style.opacity>0&&style.backgroundColor==='rgba(0, 0, 0, 0)'&&style.boxShadow==='none'&&
          [tile.right-box.right,tile.bottom-box.bottom].every(gap=>gap>=0&&gap<=5);
      }),'hover shows unobtrusive actions at the bottom right');
      assert.deepEqual(await caption.boundingBox(),before,'hover must not shift a long caption');
      const action=await more.boundingBox();
      assert(before.x+before.width<=action.x||before.y+before.height<=action.y,'menu leaves space for the caption');
      await more.click();
      await page.locator('#contextMenu.resource-context-menu').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#contextMenu').waitFor({state:'hidden'});
    }
    await entry(page,names[0]).click();
    assert.deepEqual(await grid.locator('.entry.selected .entry-title').allTextContents(),[names[0]]);
    await page.keyboard.press('Enter');
    await page.locator('#viewer[open] #viewerBody img[alt="'+names[0]+'"]').first().evaluate(img=>img.decode());
    await page.keyboard.press('Escape');
    await page.locator('#viewer[open]').waitFor({state:'detached'});
  }
  assert.deepEqual(errors,[]);
  console.log('PASS compact grid, original thumbnail proportions, filenames, selection and preview');
}

runPaneTest(check,{ignoreDefaultArgs:['--hide-scrollbars']}).catch(error=>{console.error(error);process.exitCode=1});
