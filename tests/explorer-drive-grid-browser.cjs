// node tests/explorer-drive-grid-browser.cjs <toolbox executable> [chrome|firefox|webkit]
// Use the compiled UI with synthetic drive data. Do not open or unlock a real drive.
const assert=require('node:assert/strict');
const {runPaneTest,panes,checkSplit}=require('./explorer-panes-browser.cjs');

async function check(page){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const drives=['系统','资料盘','很长的卷标'.repeat(12),'移动硬盘','备份','相册','音乐','视频','加密资料','读卡器'].map((label,i)=>{
    const letter=String.fromCharCode(67+i)+':';
    const Disk=i<8?{Total:100*2**30,Free:(i?50:5)*2**30}:undefined;
    return {Dir:true,Kind:'drive',Name:label+' ('+letter+')',Path:letter+'\\',Disk};
  });
  await page.waitForSelector('#entries .entry');
  await page.route('**/api/boot*',async route=>{
    const response=await route.fetch();
    await route.fulfill({json:{...await response.json(),Platform:'windows',Separator:'\\',WindowsShell:true}});
  });
  await page.route('**/api/list*',route=>{
    const {Path}=route.request().postDataJSON();
    const Entries=Path?[{Name:'demo.txt',Path:Path+'demo.txt',Kind:'text',Size:12}]:drives;
    return route.fulfill({json:{Path,Parent:'',Entries,Total:Entries.length,Offset:0}});
  });
  await page.route('**/api/explorer-shell*',route=>{
    const {Action}=route.request().postDataJSON();
    const Drives=Action==='drive-status'?[{Path:drives[8].Path,State:'locked'}]:[];
    return route.fulfill({json:{Drives}});
  });
  await page.route('**/api/drive-space*',route=>route.fulfill({
    json:Object.fromEntries(drives.map(d=>[d.Path,d.Disk||null]))
  }));
  await page.reload();
  await page.waitForSelector('#entries .symbol-lockedDrive');
  async function layout(mode){
    await page.click('#view');
    await page.click('#layoutOptions [data-layout='+mode+']');
    await page.waitForSelector('#entries.'+mode);
  }
  await layout('grid');
  const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  async function verify(scope){
    const grid=scope.locator('#entries.grid');
    const result=await grid.evaluate(el=>{
      const cards=[...el.querySelectorAll('.entry')],box=el.getBoundingClientRect();
      const rect=(card,key)=>card.querySelector(key).getBoundingClientRect();
      const columns=cards.filter(card=>Math.abs(card.getBoundingClientRect().top-cards[0].getBoundingClientRect().top)<1).length;
      const checks=cards.map(card=>{
        const tile=card.getBoundingClientRect(),icon=rect(card,'.file-symbol'),title=rect(card,'.entry-title');
        const meta=rect(card,'.entry-meta'),more=rect(card,'.entry-more'),bar=card.querySelector('progress');
        const letter=document.createRange();
        letter.selectNodeContents(card.querySelector('.entry-title').lastChild);
        return {
          fits:tile.left>=box.left-1&&tile.right<=box.right+1&&meta.bottom<=tile.bottom+1&&meta.right<=more.left+1,
          name:icon.width>=28&&icon.width<=60&&icon.right<title.left&&title.bottom<=meta.top&&letter.getBoundingClientRect().right<=title.right+1,
          bar:!bar||bar.getBoundingClientRect().bottom<=rect(card,'.disk-usage>span').top&&
            Math.abs(bar.getBoundingClientRect().width-meta.width)<2&&bar.getBoundingClientRect().height>=4,
          height:tile.height
        };
      });
      return {columns,checks,width:box.width,overflow:el.scrollWidth>el.clientWidth+1};
    });
    assert.equal(result.checks.length,drives.length);
    assert(!result.overflow,'drive grid fits the pane');
    assert(result.checks.every(c=>c.fits&&c.name&&c.bar),'drive label, icon, meter and controls fit '+JSON.stringify(result));
    return result;
  }
  const cards=page.locator('#entries .entry');
  const first=cards.first(),locked=cards.nth(8);
  assert.deepEqual(await cards.locator('.entry-title').allTextContents(),drives.map(d=>d.Name));
  assert.equal(await first.locator('.disk-low-space').evaluate(bar=>bar.value),95);
  assert.match(await first.locator('.disk-usage').textContent(),/5\.00 GiB.*100\.00 GiB/);
  assert.equal(await first.getAttribute('data-drop-folder'),drives[0].Path);
  assert.equal(await locked.getAttribute('data-drop-folder'),null);
  assert.match(await locked.locator('.entry-meta').textContent(),/BitLocker/);
  assert.equal(await cards.locator('progress').count(),8,'no false capacity for locked or unknown drives');
  await page.setViewportSize({width:1280,height:860});
  await settle();
  const normal=await verify(page);
  assert.equal(normal.columns,3);
  assert(normal.checks.every(c=>c.height<=92),'compact drive cards at default scale');
  assert(await cards.nth(2).locator('.drive-label').evaluate(el=>el.scrollWidth>el.clientWidth),'long label truncates before the drive letter');
  const fills=()=>cards.locator('progress').evaluateAll(bars=>bars.map(bar=>getComputedStyle(bar).accentColor));
  const colors=await fills();
  assert.notEqual(colors[0],colors[1],'low space is distinguished from normal usage');
  await first.locator('.entry-open').click();
  assert(await first.evaluate(card=>card.classList.contains('selected')));
  await first.locator('.entry-more').click();
  await page.waitForSelector('#contextMenu:not([hidden])');
  await page.keyboard.press('Escape');
  await locked.locator('.entry-open').dblclick();
  await page.waitForSelector('#driveLockDialog[open]');
  await page.click('#driveCancel');
  console.log('PASS compact drive cards, low space, locked and unknown drives, selection and context menu');

  await page.setViewportSize({width:1700,height:900});
  await settle();
  assert((await verify(page)).columns>=4);
  await page.click('#paneToggle');
  await checkSplit(page,drives[0].Name,['']);
  const other=page.frameLocator(panes).first();
  await other.locator('#entries .symbol-lockedDrive').waitFor();
  await verify(page);
  await verify(other);
  const free=async gib=>{
    drives[0].Disk.Free=gib*2**30;
    await other.locator('body').evaluate(()=>window.scheduleDriveSpace());
    await page.waitForFunction(expected=>document.querySelector('#roots .computer-drive progress')?.value===expected,100-gib);
    for(const scope of [page,other]){
      const bar=scope.locator('#entries .entry progress').first();
      await bar.evaluate((el,value)=>{
        if(el.value!==value)throw Error('stale pane capacity '+el.value);
      },100-gib);
    }
  };
  await free(40);await free(5);
  console.log('PASS secondary pane signals update the sidebar and both drive listings');
  await page.click('#paneToggle');
  await page.locator(panes).first().waitFor({state:'hidden'});
  await page.click('#moreActions > summary');
  await page.click('#selectMode');
  await page.evaluate(()=>{
    window.hamsterPresentation.apply({theme:'dark',fontScale:125,accent:'blue'},false);
    explorerOptions.scale='125';
    applyExplorerAppearance();
  });
  for(const width of [390,320]){
    await page.setViewportSize({width,height:844});
    await settle();
    assert.equal((await verify(page)).columns,1);
    const label=await first.locator('.entry-check').boundingBox(),icon=await first.locator('.entry-icon').boundingBox();
    assert(label&&label.x+label.width<=icon.x,'checkbox stays clear of the drive icon');
  }
  assert.notEqual((await fills())[1],colors[1],'the capacity meter follows the changed theme');
  console.log('PASS wide window, split panes and narrow screens with larger type, dark theme and selection');
  await page.setViewportSize({width:1280,height:860});
  await page.click('#moreActions > summary');
  await page.click('#selectMode');
  await layout('list');
  assert.equal(await page.locator('#entries.drive-grid').count(),0);
  await layout('grid');
  await first.locator('.entry-open').dblclick();
  await page.locator('#entries .entry-title').filter({hasText:'demo.txt'}).waitFor();
  assert.equal(await page.locator('#entries.drive-grid').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS list and regular folder views do not inherit drive-specific layout');
}

runPaneTest(check,{ignoreDefaultArgs:['--hide-scrollbars']}).catch(error=>{console.error(error);process.exitCode=1});
