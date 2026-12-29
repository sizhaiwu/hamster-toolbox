// node tests/explorer-pane-scroll-browser.cjs <toolbox executable> chrome
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate,panes,checkSplit}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const left=path.join(root,'Left'),right=path.join(root,'Right');
  for(const folder of [left,right]){
    await fs.mkdir(folder);
    // Leave enough rows to drag the scrollbar even with the compact icon grid.
    for(let i=0;i<128;i++)await fs.writeFile(path.join(folder,'sample-'+i+'.txt'),'temporary');
  }
  await page.setViewportSize({width:1600,height:780});
  await page.waitForSelector('#entries .entry');
  await navigate(page,left,'sample-0.txt');
  await page.click('#paneToggle');
  const secondary=page.frameLocator(panes);
  await secondary.locator('#entries .entry').first().waitFor();
  await secondary.locator('#explorerPathEdit').click();
  await secondary.locator('#location').fill(right);
  await secondary.locator('#go').click();
  await checkSplit(page,'sample-0.txt',[right]);
  const divider=page.locator('.pane-separator');
  const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))));
  const measure=()=>page.evaluate(()=>{
    const proxy=document.getElementById('primaryPaneScroll');
    const frame=document.querySelector('#explorerPanes iframe');
    function bar(el){
      const w=el.ownerDocument.defaultView;
      const css=pseudo=>w.getComputedStyle(el,pseudo);
      const button=css('::-webkit-scrollbar-button');
      return {
        width:css('::-webkit-scrollbar').width,style:css().scrollbarWidth,
        noButtons:button.display==='none'||button.height==='0px',
        space:el===el.ownerDocument.documentElement?w.innerWidth-el.clientWidth:el.offsetWidth-el.clientWidth,
        max:el.scrollHeight-el.clientHeight,y:el.scrollTop
      };
    }
    return {
      main:bar(document.documentElement),right:frame&&bar(frame.contentDocument.documentElement),
      proxy:proxy?.getClientRects().length?{...bar(proxy),edge:proxy.getBoundingClientRect().right}:null,
      divider:document.querySelector('.pane-separator')?.getBoundingClientRect().left
    };
  });
  function thin(bar){
    const width=parseFloat(bar.width);
    assert(width>0&&width<=8&&bar.space>0&&bar.space<=8,'thin scrollbar: '+JSON.stringify(bar));
    assert(bar.noButtons,'scrollbar has no arrow buttons: '+JSON.stringify(bar));
  }
  async function aligned(){
    await settle();
    const {main,right,proxy,divider}=await measure();
    assert(proxy,'missing scrollbar immediately to the left of the first divider: '+JSON.stringify({main,right,divider}));
    assert(main.space===0&&(main.style==='none'||main.width==='0px'),'no second scrollbar on the far right: '+JSON.stringify(main));
    assert(Math.abs(proxy.edge-divider)<=1,'main scrollbar must follow the separator');
    assert(Math.abs(main.max-proxy.max)<=1&&Math.abs(main.y-proxy.y)<=1,'primary scrollbar must track the full listing');
    thin(proxy);thin(right);
  }
  async function wheel(scope){
    const box=await scope.locator('#listingScroll').boundingBox();
    await page.mouse.move(box.x+box.width/2,460);
    await settle();
    await page.mouse.wheel(0,640);
    await scope.locator('#backTop').waitFor();
    const back=scope.locator('#backTop');
    assert.equal((await back.textContent()).trim(),'');
    assert(await back.getAttribute('aria-label'));
    assert(await back.locator('svg').isVisible());
    const button=await back.boundingBox();
    assert(button.width===button.height&&button.width<=44,'compact round return button');
    await settle();
  }
  await wheel(page);
  const first=await measure();
  assert(first.main.y>400&&first.right.y===0,'left wheel only scrolls the primary listing');
  // Chromium can latch wheel events from one gesture to the first frame.
  await page.waitForTimeout(300);
  await wheel(secondary);
  const both=await measure();
  assert(both.right.y>400&&both.main.y===first.main.y,'right wheel only scrolls the secondary listing');
  await aligned();
  await page.click('#backTop');
  await page.waitForFunction(()=>scrollY===0);
  assert.equal((await measure()).right.y,both.right.y,'left return-to-top keeps right position');
  await aligned();
  // A scroll container as narrow as its scrollbar has zero client width.
  // Assigning scrollTop still works in that case, so drag the real thumb.
  const track=await page.locator('#primaryPaneScroll').boundingBox();
  const x=track.x+track.width-3;
  await page.mouse.move(x,track.y+12);
  await page.mouse.down();
  await page.mouse.move(x,track.y+track.height/3,{steps:10});
  await page.mouse.up();
  await settle();
  const dragged=await measure();
  assert(dragged.main.y>400&&dragged.right.y===both.right.y,'dragging the left thumb only scrolls the primary pane');
  await aligned();
  await secondary.locator('#backTop').click();
  await page.waitForFunction(()=>document.querySelector('#explorerPanes iframe').contentWindow.scrollY===0);
  assert.equal((await measure()).main.y,dragged.main.y,'right return-to-top keeps left position');
  const frame=await page.locator(panes).boundingBox();
  await page.mouse.move(frame.x+frame.width/2,460);
  await settle();
  await page.mouse.wheel(0,-400);
  await settle();
  assert.equal((await measure()).main.y,dragged.main.y,'wheel at the top of the right pane must not scroll the left pane');
  console.log('PASS independent wheel and return-to-top, thin arrowless scrollbars, two-way primary scroll synchronization');

  const before=await divider.boundingBox();
  await page.mouse.move(before.x+before.width/2,before.y+before.height/2);
  await page.mouse.down();
  await page.mouse.move(before.x-135,before.y+before.height/2,{steps:8});
  await page.mouse.up();
  await aligned();
  assert((await measure()).divider<before.x-120,'divider drag changed the left width');
  await page.setViewportSize({width:1820,height:860});
  await aligned();
  await page.click('#paneToggle');
  await page.locator(panes).waitFor({state:'hidden'});
  await settle();
  const single=await measure();
  assert(!single.proxy,'split scrollbar must not survive ungrouping');
  thin(single.main);
  await page.click('#backTop');
  await page.waitForFunction(()=>scrollY===0);
  await wheel(page);
  assert((await measure()).main.y>400,'single pane still scrolls');
  assert.deepEqual(errors,[]);
  console.log('PASS divider resize, viewport resize and restoration of the single scrollbar');
}

// Headless Chromium hides native scrollbar tracks unless explicitly kept.
runPaneTest(check,{ignoreDefaultArgs:['--hide-scrollbars']}).catch(error=>{console.error(error);process.exitCode=1});
