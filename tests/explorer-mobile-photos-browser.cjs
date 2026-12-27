// node tests/explorer-mobile-photos-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const dir=path.join(root,'Mobile');
  await fs.mkdir(dir);
  const images=await page.evaluate(()=>[.75,1.5].map(ratio=>{
    const canvas=document.createElement('canvas');
    canvas.width=480;canvas.height=480/ratio;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle=ratio>1?'#237966':'#606fa6';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    return canvas.toDataURL().split(',')[1];
  }));
  for(let i=0;i<36;i++)await fs.writeFile(path.join(dir,'Photo-'+(10+i)+'.png'),images[i%2],'base64');
  await page.waitForSelector('#entries .entry');
  await navigate(page,dir,'Photo-10.png');
  await page.click('#view');
  await page.click('#layoutOptions [data-layout=photos]');
  await page.waitForSelector('#entries.photos .entry-icon img');
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const measure=async(width,height=844)=>{
    await page.setViewportSize({width,height});
    await settle();
    await page.waitForFunction(()=>document.querySelector('#entries .entry:first-child .entry-icon img')?.naturalWidth);
    const data=await page.evaluate(()=>{
      const wall=document.querySelector('#entries'),box=wall.getBoundingClientRect();
      const cards=Array.from(wall.querySelectorAll('.entry'),el=>el.getBoundingClientRect());
      const first=cards.filter(r=>Math.abs(r.top-cards[0].top)<1);
      const zoom=Number(getComputedStyle(document.querySelector('#app')).getPropertyValue('--explorer-zoom'))||1;
      return {width:innerWidth,cols:first.length,left:first[0].left,right:document.documentElement.clientWidth-first.at(-1).right,
        zoom,button:!!document.querySelector('#detailsToggle').getClientRects().length,
        gap:first[1]?.left-first[0].right,
        overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1||
          cards.some(r=>r.left<box.left-1||r.right>box.right+1),
        ratios:first.map(r=>r.width/r.height)};
    });
    const {ratios,...metrics}=data;
    console.log(JSON.stringify(metrics));
    assert(!data.overflow,'no horizontal overflow');
    assert(ratios.every((ratio,i)=>Math.abs(ratio-(i%2?1.5:.75))<.01),'preserve original photo proportions');
    return data;
  };
  const desktop=await measure(1440);
  assert(desktop.button);
  const phone=await page.context().browser().newPage({viewport:{width:844,height:390},hasTouch:true,
    deviceScaleFactor:2,locale:'zh-CN',storageState:await page.context().storageState()});
  try{
    phone.setDefaultTimeout(10000);
    phone.on('pageerror',e=>errors.push(e.message));
    await phone.goto(page.url());
    await phone.waitForSelector('#entries .entry');
    if(await phone.inputValue('#location')!==dir)await navigate(phone,dir,'Photo-10.png');
    await phone.waitForSelector('#entries.photos .entry-icon img');
    await phone.waitForFunction(()=>document.querySelector('#entries .entry:first-child img')?.naturalWidth);
    assert(await phone.locator('#detailsToggle').isHidden());
    const edges=await phone.evaluate(()=>{
      const side=document.querySelector('#sidebar').getBoundingClientRect().right;
      const rects=Array.from(document.querySelectorAll('#entries .entry'),e=>e.getBoundingClientRect());
      return [rects[0].left-Math.max(0,side),document.documentElement.clientWidth-Math.max(...rects.map(r=>r.right))];
    });
    assert(edges.every(v=>Math.abs(v-4)<=1),'landscape gutters '+edges);
    console.log('PASS 844x390 touch landscape, 2x screen');
  }finally{await phone.close()}
  for(const width of [390,320,360,412,600,760]){
    const m=await measure(width);
    assert(m.left<=5&&m.right<=5&&Math.abs(m.left-m.right)<=1,'only a small even gutter on phones');
    assert(Math.abs(m.gap-4)<.5,'respect the photo gap');
    assert(!m.button,'hide the toolbar details button on phones');
  }
  await page.setViewportSize({width:390,height:844});
  await page.click('#sidebarToggle');
  await page.click('#openGeneralSettings');
  await page.click('#generalTabAppearance');
  await page.selectOption('#option-scale','125');
  await page.click('#closeGeneralSettings');
  if(await page.isVisible('#navBackdrop'))await page.click('#navBackdrop',{position:{x:380,y:420}});
  const zoomed=await measure(390);
  assert(zoomed.left<=6&&zoomed.right<=6&&Math.abs(zoomed.gap-5)<.5,'scaled mobile layout');
  assert(await page.locator('#detailsToggle').isHidden());
  await page.click('#view');
  await page.click('#layoutOptions [data-layout=list]');
  await page.waitForSelector('#entries.list');
  assert(await page.locator('#detailsToggle').isHidden());
  await page.setViewportSize({width:1440,height:880});
  await page.click('#detailsToggle');
  await page.waitForSelector('#detailsPane:visible');
  await page.click('#detailsClose');
  await page.click('#newTab');
  await page.waitForSelector('#entries.list .entry');
  await page.click('#paneToggle');
  const child=page.frameLocator('#explorerPanes iframe:visible').first();
  await child.locator('#detailsToggle').waitFor({state:'visible'});
  assert(await child.locator('body').evaluate(el=>el.ownerDocument.defaultView.innerWidth<=760));
  assert(await page.locator('#detailsToggle').isVisible());
  assert.deepEqual(errors,[]);
  console.log('PASS mobile photo gutters, image proportions, gap, scale and toolbar across layouts');
}
runPaneTest(check,{ignoreDefaultArgs:['--hide-scrollbars']}).catch(e=>{console.error(e);process.exitCode=1});
