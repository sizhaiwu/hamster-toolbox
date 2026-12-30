// node tests/explorer-density-browser.cjs <toolbox executable> [chrome|firefox|webkit]
// Requires Playwright. Exercise the compiled UI and real preferences API with an isolated profile.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const pw=require(process.env.PLAYWRIGHT_MODULE||'playwright');

async function moveHeading(page,from,to,cancel=false){
  const a=await from.boundingBox(),b=await to.boundingBox();
  await page.mouse.move(a.x+a.width/2,a.y+a.height/2);
  await page.mouse.down();
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:6});
  assert(await page.isVisible('.column-ghost'),'header should follow the pointer');
  assert.equal(await page.locator('.column-drop').count(),1,'one insertion marker');
  if(cancel)await page.keyboard.press('Escape');
  await page.mouse.up();
  assert(!await page.isVisible('.column-ghost'));
  assert.equal(await page.locator('.column-drop').count(),0);
}

async function checkListOrder(page,settle){
  const heading=key=>page.locator('#listHeader [data-list-column="'+key+'"]');
  const size=heading('size'),modified=heading('modified');
  const active=()=>page.locator('#listHeader button.active').getAttribute('data-sort-key');
  const sort=await active();
  const left=async column=>(await column.boundingBox()).x;
  await moveHeading(page,size,modified,true);
  assert(await left(size)<await left(modified));
  const saved=page.waitForResponse(r=>r.url().includes('/api/preferences')&&r.request().postDataJSON()?.listColumns?.at(-1)==='size'&&r.ok());
  await moveHeading(page,size,modified);await saved;await settle();
  assert(await left(size)>await left(modified));
  const row=page.locator('#entries>.entry').first();
  assert(Math.abs(await left(size)-await left(row.locator('[data-list-column=size]')))<2,'size follows header');
  assert(Math.abs(await left(modified)-await left(row.locator('[data-list-column=modified]')))<2);
  await moveHeading(page,size,page.locator('#listHeader [data-sort-key=name]'));
  assert(await left(size)<await left(heading('duration')));
  assert.equal(await active(),sort,'drag must not trigger sorting');
}

async function checkBinColumns(page,settle,appearance){
  const handle=key=>page.locator('#binColumns [data-resize-column="'+key+'"]');
  const heading=key=>page.locator('#binColumns [data-column="'+key+'"]');
  const measure=async key=>(await heading(key).boundingBox()).width;
  const aligned=async()=>{
    await settle();
    const offsets=await page.evaluate(()=>Array.from(document.querySelectorAll('#binColumns button'),(button,i)=>{
      const a=button.getBoundingClientRect(),b=document.querySelector('#recycleList .bin-row').children[i].getBoundingClientRect();
      return [a.left-b.left,a.right-b.right];
    }));
    assert(offsets.flat().every(n=>Math.abs(n)<1.5),'bin header misaligned '+JSON.stringify(offsets));
  };
  const drag=async(key,delta,cancel=false)=>{
    const {x,y,width,height}=await handle(key).boundingBox();
    await page.mouse.move(x+width/2,y+height/2);
    await page.mouse.down();
    await page.mouse.move(x+width/2+delta,y+height/2,{steps:5});
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up();
    await aligned();
  };
  await aligned();
  for(const key of ['Name','Location','DeletedAt','Bytes']){
    const before=await measure(key);
    await drag(key,-20);
    assert(Math.abs(await measure(key)-before+20)<2,'resize '+key);
    await handle(key).dblclick();
    assert(Math.abs(await measure(key)-before)<1,'reset '+key);
  }
  assert.equal(await page.inputValue('#recycleSort'),'DeletedAt');
  await heading('Name').click();assert.equal(await page.inputValue('#recycleSort'),'Name');
  await heading('DeletedAt').click();
  const initial=await measure('Name');
  await drag('Name',-50,true);
  assert.equal(await measure('Name'),initial);
  await handle('Name').press('ArrowLeft');
  assert(Math.abs(await measure('Name')-initial+8)<1);
  await handle('Name').press('Home');
  await appearance('scale','125');
  const zoomed=await measure('Name');
  await drag('Name',-50);
  assert(Math.abs(await measure('Name')-zoomed+50)<2,'bin column drag follows the pointer at 125%');
  await handle('Name').dblclick();
  await appearance('scale','100');
  await moveHeading(page,heading('Bytes'),heading('Name'),true);
  assert((await heading('Bytes').boundingBox()).x>(await heading('Location').boundingBox()).x);
  await moveHeading(page,heading('Bytes'),heading('Name'));
  assert((await heading('Bytes').boundingBox()).x<(await heading('Location').boundingBox()).x);
  await aligned();
  assert.equal(await page.inputValue('#recycleSort'),'DeletedAt');
  const saved=page.waitForResponse(r=>r.url().includes('/api/preferences')&&r.request().postDataJSON()?.binLayout?.Widths?.Location&&r.ok());
  await drag('Location',100);
  await saved;
  await page.locator('#recycleList').evaluate(el=>el.scrollLeft=el.scrollWidth);
  await aligned();
  assert(await page.locator('#binHeadingScroll').evaluate(el=>el.scrollLeft>50&&el.scrollLeft<el.scrollWidth));
  const width=await measure('Location');
  await moveHeading(page,heading('Location'),heading('DeletedAt'));
  assert((await heading('Location').boundingBox()).x>(await heading('DeletedAt').boundingBox()).x);
  assert.equal(await measure('Location'),width,'column width travels with the heading');
  await aligned();
  await page.locator('#recycleList').evaluate(el=>el.scrollLeft=0);
  await aligned();
  return measure('Location');
}

async function expectBackgroundMenu(page){
  // Blank space and item menus share styling. Check the directory action instead.
  const menu=page.locator('#contextMenu:not([hidden])');
  await menu.getByText('刷新当前目录',{exact:true}).waitFor();
  assert.equal(await menu.getByText('剪切',{exact:true}).count(),0);
}

async function checkListWhitespace(page,settle,out){
  const handle=page.locator('[data-resize-column=name]');
  const row=page.locator('#entries>.entry').first();
  const bounds=await handle.boundingBox();
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await page.mouse.down();
  await page.mouse.move(bounds.x-320,bounds.y+bounds.height/2,{steps:8});
  await page.mouse.up();
  await settle();
  const card=await row.boundingBox(),list=await page.locator('#entries').boundingBox();
  const x=list.x+list.width-88,y=card.y+card.height/2;
  assert(card.x+card.width<x,'the file hit area must stop after the last column and its actions');
  await page.mouse.move(x,y);
  assert.equal(await row.evaluate(el=>el.matches(':hover')),false);
  assert.equal(await page.evaluate(([x,y])=>document.elementFromPoint(x,y).id,[x,y]),'entries');
  await page.mouse.click(card.x+50,y);
  await page.waitForSelector('#entries .entry.selected');
  await page.mouse.click(x,y);
  assert.equal(await page.locator('#entries .entry.selected').count(),0,'blank click clears selection');
  await page.mouse.click(x,y,{button:'right'});
  await expectBackgroundMenu(page);
  await page.keyboard.press('Escape');
  await page.mouse.move(x,card.y+6);
  await page.mouse.down();
  await page.mouse.move(x-65,card.y+card.height-6,{steps:4});
  await settle();
  assert.equal(await page.locator('.explorer-marquee').count(),1);
  assert.equal(await page.locator('#entries .entry.selected').count(),0,'a marquee in the gutter must miss the file');
  await page.mouse.move(card.x+card.width-35,y,{steps:5});
  await page.mouse.up();
  await page.waitForSelector('#entries .entry.selected');
  await page.screenshot({path:path.join(out,'fixed-column-selection.png'),scale:'css'});
  await page.keyboard.press('Escape');
  await handle.press('Home');
  await settle();
  assert(Math.abs((await row.boundingBox()).width-list.width)<2,'resetting the name column restores flexible width');
}

async function checkTabGeometry(page,settle){
  // Exercise desktop shrink-to-fit sizing even in the browser harness.
  await page.evaluate(()=>{document.documentElement.dataset.desktopCaption='tabs'});
  for(let i=2;i<=3;i++){
    await page.click('#newTab');
    await page.waitForFunction(n=>document.querySelectorAll('#fileTabs .browser-tab').length===n&&!document.querySelector('#newFolder').disabled,i);
  }
  const badge=page.locator('.browser-tab.active .location-context');
  if(await badge.count()){
    await page.mouse.move(0,0);await settle();
    const before=await badge.boundingBox();
    await badge.hover();await settle();
    const more=page.locator('.browser-tab.active .tab-more');
    assert.equal(await more.evaluate(el=>getComputedStyle(el).opacity),'1');
    assert.deepEqual(await badge.boundingBox(),before,'revealing More must not move the drive');
    await more.hover();await settle();
    assert.deepEqual(await badge.boundingBox(),before);
  }
  for(const width of [830,1440]){
    await page.setViewportSize({width,height:860});await settle();
    const frames=await page.evaluate(async()=>{
      const strip=document.getElementById('fileTabs'),next=document.getElementById('fileTabsNext');
      const sizes=[];
      for(let i=0;i<6;i++){
        window.dispatchEvent(new Event('resize'));
        await new Promise(r=>requestAnimationFrame(r));
        sizes.push([strip.clientWidth,next.hidden,strip.scrollLeft].join('/'));
      }
      return sizes;
    });
    assert.equal(new Set(frames).size,1,'stationary tabs must not oscillate: '+frames);
  }
  assert(await page.locator('#fileTabsNext').isHidden(),'three short tabs must fit a wide window');
  for(let i=2;i>=1;i--){
    await page.click('#fileTabs .active .tab-close');
    await page.waitForFunction(n=>document.querySelectorAll('#fileTabs .browser-tab').length===n&&!document.querySelector('#newFolder').disabled,i);
  }
  await page.evaluate(()=>{delete document.documentElement.dataset.desktopCaption});
}

async function checkSidebarActions(page,mobile){
  const bar=page.locator('#sidebar .sidebar-bottom');
  const settings=bar.getByRole('button',{name:'通用设置'}),home=bar.getByRole('link',{name:'返回工具箱'});
  const bounds=await bar.boundingBox();
  assert(bounds && bounds.height<=54 && Math.abs(bounds.y+bounds.height-page.viewportSize().height)<12,
    'compact icon strip stays at the bottom of the sidebar');
  assert.equal((await bar.innerText()).trim(),'');
  const actions=[settings,home];
  if(await page.isVisible('#recycleBin')){
    const bin=bar.getByRole('button',{name:'回收站'});
    // The drawer may still be sliding. Measure both edges in the same frame.
    const gap=await bin.evaluate(el=>el.parentElement.getBoundingClientRect().right-el.getBoundingClientRect().right);
    assert(Math.abs(gap)<2,'recycle bin right gap: '+gap);
    actions.push(bin);
  }
  for(const action of actions){
    const box=await action.boundingBox();
    assert(box && box.width>=(mobile?43.5:32) && Math.abs(box.width-box.height)<1,'square sidebar action');
    assert(await action.getAttribute('title'));
    assert(await action.locator('svg[aria-hidden=true]').isVisible());
    await action.focus();
    assert(await action.evaluate(el=>el===document.activeElement));
    await action.hover();
    assert.notEqual(await action.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
  }
}

async function check(page,folder,out){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  async function layout(mode){
    await page.click('#view');
    await page.click('#layoutOptions [data-layout='+mode+']');
    await settle();
  }
  async function appearance(key,value){
    if(await page.locator('#sidebar').evaluate(el=>el.inert))await page.click('#sidebarToggle');
    await page.click('#openGeneralSettings');
    await page.click('#generalTabAppearance');
    if(key==='inheritDensity'){
      await page.click('#option-inheritDensity');
      assert(!await page.isVisible('#option-inheritDensity'));
      assert.equal(await page.getAttribute('[data-list-density=standard]','aria-pressed'),'true');
    }else await page.selectOption('#option-'+key,value);
    await page.click('#closeGeneralSettings');
    if(await page.isVisible('#navBackdrop'))await page.click('#navBackdrop',{position:{x:page.viewportSize().width-8,y:32}});
    if(page.viewportSize().width<=760)await page.waitForFunction(()=>document.getElementById('sidebar').getBoundingClientRect().right<=1);
    await settle();
  }
  async function openFolder(directory,count){
    await page.click('#explorerPathEdit');
    await page.fill('#location',directory);
    await page.click('#go');
    await page.waitForFunction(n=>document.querySelectorAll('#entries .entry').length===n,count);
    await settle();
  }
  await page.waitForSelector('#entries .entry');
  await openFolder(folder,16);
  await layout('list');
  // Reproduce a folder with a previously saved density.
  await page.click('#view');
  await page.click('[data-list-density=compact]');
  await page.click('#view');
  await appearance('inheritDensity');
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:860});
    if(width<=760){
      await page.waitForFunction(()=>document.getElementById('sidebar').inert);
      const mask=page.locator('#navBackdrop');
      const fill=()=>mask.evaluate(el=>getComputedStyle(el).backgroundColor);
      for(const theme of ['dark','light']){
        await page.evaluate(theme=>window.hamsterPresentation.apply({theme},false),theme);
        await page.click('#sidebarToggle');
        await mask.waitFor({state:'visible'});
        await checkSidebarActions(page,true);
        await page.mouse.move(45,80);await settle();
        const idle=await fill();
        assert.match(idle,/^rgba\(.+,\s*0\.\d+\)$/,'drawer must be translucent in '+theme);
        await page.mouse.move(width-12,80);await settle();
        assert.equal(await fill(),idle,'hover must not recolor the drawer backdrop');
        await page.mouse.down();await settle();
        assert.equal(await fill(),idle,'pressed backdrop must stay translucent');
        await page.mouse.up();
        await mask.waitFor({state:'hidden'});
      }
    }else await checkSidebarActions(page,false);
    const heights={};
    for(const density of ['spacious','standard','compact']){
      await appearance('density',density);
      const pressed=await page.getAttribute('[data-list-density='+density+']','aria-pressed');
      assert.equal(pressed,'true',density+' toolbar state');
      const rows=await page.locator('#entries>.entry').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().height));
      assert(rows.every(height=>height>0&&Math.abs(height-rows[0])<1),'inconsistent row heights');
      heights[density]=rows[0];
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page overflow');
      await page.screenshot({path:path.join(out,width+'-'+density+'.png'),scale:'css'});
    }
    console.log(width,heights);
    assert(heights.compact+6<heights.standard&&heights.standard+6<heights.spacious,'density must visibly change the real rows');
  }
  await page.setViewportSize({width:1440,height:860});
  await appearance('scale','90');
  const row=page.locator('#entries>.entry').first();
  for(const fontScale of [100,125]){
    await page.evaluate(fontScale=>window.hamsterPresentation.apply({fontScale},false),fontScale);
    await settle();
    const metrics=await row.evaluate(el=>['.entry-title','.entry-meta','.entry-date'].map(selector=>{
      const cell=el.querySelector(selector);
      return [parseFloat(getComputedStyle(cell).fontSize),cell.scrollWidth-cell.clientWidth];
    }));
    for(const [i,[size,overflow]] of metrics.entries()){
      assert(size>=(i===0?15:13)*fontScale/100-.05,'list text follows the general font scale');
      assert(overflow<=1,'default column widths should fit the sample name, size and date');
    }
  }
  await page.evaluate(()=>window.hamsterPresentation.apply({fontScale:100},false));
  await layout('photos');
  for(const percent of ['90','100','110','125']){
    await appearance('scale',percent);
    const gap=await page.locator('#entries>.entry').evaluateAll(nodes=>{
      const rects=nodes.map(n=>n.getBoundingClientRect());
      const next=rects.slice(1).find(r=>Math.abs(r.left-rects[0].left)<1);
      return next.top-rects[0].bottom;
    });
    console.log('photo gap',percent,gap);
    assert(Math.abs(gap-4*percent/100)<1,'photo gap must scale exactly once');
  }
  await layout('list');
  await appearance('scale','100');
  const saved=page.waitForResponse(r=>r.url().includes('/api/preferences')&&r.request().postDataJSON()?.listDensity==='spacious'&&r.ok());
  await appearance('density','spacious');
  await saved;
  await page.reload();
  await page.waitForSelector('#entries.list.spacious .entry');
  assert.equal(await page.inputValue('#option-density'),'spacious');
  assert.equal(await page.locator('#entries .entry').count(),16);
  // Cross the command bar folding threshold in both directions while the
  // list has a vertical scrollbar. Observer errors are collected above.
  for(const width of [1440,390,320,844,390]){
    await page.setViewportSize({width,height:680});
    await settle();
    for(const fraction of [0,.5,1]){
      await page.evaluate(f=>scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*f),fraction);
      await settle();
      const box=await page.locator('.explorer-footer').boundingBox();
      assert(Math.abs(box.y+box.height-680)<2,'status bar stays at the bottom, width '+width);
      assert(box.x>=0&&box.x+box.width<=width+1);
      assert(!await page.locator('.explorer-footer [data-version-links]').count());
      assert(await page.locator('.explorer-footer').evaluate(f=>f.scrollWidth<=f.clientWidth+1));
    }
    const last=await page.locator('#entries .entry').last().boundingBox();
    assert(last.y+last.height<=(await page.locator('.explorer-footer').boundingBox()).y+1,'last row is not covered');
  }
  await page.setViewportSize({width:1440,height:860});
  await page.evaluate(()=>scrollTo(0,0));await settle();
  const short=path.join(path.dirname(folder),'short');
  await fs.mkdir(short);
  await fs.writeFile(path.join(short,'Only.txt'),'Sample');
  await openFolder(short,1);
  for(const mode of ['list','grid','columns','photos']){
    await layout(mode);
    const footer=await page.locator('.explorer-footer').boundingBox();
    const card=await page.locator('#entries>.entry').boundingBox();
    assert(Math.abs(footer.y+footer.height-page.viewportSize().height)<2,mode+' footer must reach the viewport bottom');
    assert(footer.y-card.y-card.height>80,mode+' must leave usable space below a single item');
    await page.mouse.click(footer.x+footer.width/2,footer.y-40,{button:'right'});
    await expectBackgroundMenu(page);
    if(mode==='list')await page.screenshot({path:path.join(out,'short-folder-menu.png'),scale:'css'});
    await page.keyboard.press('Escape');
    if(mode!=='list')continue;
    await checkListWhitespace(page,settle,out);
    await checkListOrder(page,settle);
    await checkTabGeometry(page,settle);
    const ratios=await page.evaluate(()=>{
      // Canvas resolves color-mix and theme variables to sRGB across engines.
      const ctx=document.createElement('canvas').getContext('2d');
      const luminance=color=>{
        ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
        const [r,g,b]=Array.from(ctx.getImageData(0,0,1,1).data,v=>v/255)
          .map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
        return 0.2126*r+0.7152*g+0.0722*b;
      };
      const bg=luminance(getComputedStyle(document.querySelector('#app>main')).backgroundColor);
      return ['#listHeader','#entries'].flatMap(area=>['size','modified'].map(column=>{
        const cell=document.querySelector(area+' [data-list-column='+column+']');
        const fg=luminance(getComputedStyle(cell).color);
        return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
      }));
    });
    assert(ratios.every(r=>r>=4.5),'size and date text contrast: '+ratios);
  }
  // Intercept every Shell request before opening the bin. Never read or change the user's Recycle Bin.
  if(await page.isVisible('#recycleBin')){
    const samples=length=>Array.from({length},(_,i)=>({
      Key:'mock-'+i,Name:'Trip '+i+'.jpg',Kind:'image',Location:'C:\\Photos',Bytes:2000+i,DeletedAt:1750000000000-i
    }));
    const calls=[];
    let records=samples(6),pendingDelete;
    const binReads=()=>calls.filter(c=>c.Action==='bin').length;
    await page.route('**/api/explorer-shell*',async route=>{
      const body=route.request().postDataJSON();
      // Reload also prefetches the Windows New menu independently of the bin.
      if(body.Action==='new-types')return route.fulfill({json:{Types:[]}});
      calls.push(body);
      if(body.Action==='bin')return route.fulfill({json:{Bin:records}});
      if(body.Action==='bin-delete'||body.Action==='restore'){
        const keys=body.Keys||[body.Key];
        if(body.Action==='bin-delete'){
          const response=pendingDelete;
          pendingDelete=null;
          if(!await response)return route.fulfill({status:409,contentType:'text/plain',body:'Mock deletion failed'});
        }
        records=records.filter(record=>!keys.includes(record.Key));
        return route.fulfill({json:{}});
      }
      return route.abort();
    });
    await page.route('**/bin-thumb?*',route=>route.fulfill({
      contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="130"><rect width="200" height="130" fill="#257667"/></svg>'
    }));
    await page.click('#recycleBin');
    const rows=page.locator('#recycleList .bin-row');
    const waitForRows=count=>page.waitForFunction(n=>document.querySelectorAll('#recycleList .bin-row').length===n,count);
    const toast=page.locator('#noticeToast'),notice=toast.locator('#notice');
    async function checkNotice(expected,failed=false){
      await toast.waitFor({state:'visible'});
      // A slow operation can already have a progress toast. Wait for its result.
      await notice.filter({hasText:expected}).waitFor({state:'visible'});
      const text=(await notice.innerText()).trim();
      if(failed){
        assert(text.includes(expected),text);
        assert.doesNotMatch(text,/已还原|已永久删除|已清空回收站/);
      }else assert.equal(text,expected);
      assert.equal(await notice.getAttribute('role'),failed?'alert':'status');
      assert.equal(await toast.evaluate(el=>el.classList.contains('error')),failed);
      assert(await notice.evaluate(el=>{
        const box=el.getBoundingClientRect();
        return box.left>=0&&box.right<=innerWidth+1&&box.top>=0&&box.bottom<=innerHeight+1&&
          el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
      }),'notice must be on screen and unobstructed: '+text);
      const box=await toast.boundingBox(),viewport=page.viewportSize();
      const backTop=await page.locator('#backTop').boundingBox();
      const gap=(backTop?.y??viewport.height)-box.y-box.height;
      assert(gap>=-1&&gap<=36&&viewport.width-box.x-box.width<=48,
        'Recycle Bin notifications stay at the bottom right');
      if(viewport.width<=760){
        const search=await page.locator('#recycleSearch').boundingBox();
        assert(box.y>=search.y+search.height,'notification must not overlap mobile search');
      }
      await page.click('#dismissNotice');
      assert(await toast.isHidden());
    }
    async function checkCancelled(){
      await page.waitForSelector('#restoreDialog',{state:'hidden'});
      await settle();
      assert(await toast.isHidden(),'cancelling must not display a result');
    }
    async function confirmDelete({success=true,scrolled=false}={}){
      // Hold the response so clearing and rebuilding the list cannot pass as an in-place update.
      const reads=binReads(),count=await rows.count();
      const selected=await page.locator('#recycleList .bin-row[aria-selected=true]').count();
      assert(selected>0);
      await page.waitForSelector('#recycleList .bin-row[aria-selected=false] .bin-preview.ready img');
      const snapshot=await page.evaluateHandle(()=>({
        scroll:window.scrollY,
        items:Array.from(document.querySelectorAll('#recycleList .bin-row'),row=>({
          row,selected:row.getAttribute('aria-selected')==='true',thumbnail:row.querySelector('.bin-preview.ready img')
        }))
      }));
      async function checkRows(removed){
        const result=await snapshot.evaluate(({scroll,items},removed)=>{
          const rows=document.querySelectorAll('#recycleList .bin-row');
          const kept=items.filter(item=>!removed||!item.selected);
          return {
            scroll,delta:Math.abs(window.scrollY-scroll),
            intact:rows.length===kept.length&&kept.every(({row,thumbnail},i)=>
              rows[i]===row&&(!thumbnail||row.querySelector('.bin-preview.ready img')===thumbnail))
          };
        },removed);
        assert(result.intact,'unaffected rows and loaded thumbnail nodes must retain their identity and order');
        if(scrolled)assert(result.scroll>100&&result.delta<=2,'unexpected scroll change '+JSON.stringify(result));
      }
      let release;
      pendingDelete=new Promise(resolve=>{release=resolve});
      try{
        await Promise.all([
          page.waitForRequest(r=>r.url().includes('/api/explorer-shell')&&r.postDataJSON()?.Action==='bin-delete'),
          page.click('#restoreConfirm')
        ]);
        await settle();
        await checkRows(false);
        if(selected>1){
          await notice.filter({hasText:'正在永久删除… 0/'+selected}).waitFor({state:'visible'});
          await checkRows(false);
        }
        if(await toast.isVisible())assert.doesNotMatch(await notice.innerText(),/已永久删除/);
      }finally{
        release(success);
      }
      if(success)await waitForRows(count-selected);
      else await page.waitForFunction(()=>document.body.innerText.includes('Mock deletion failed'));
      await settle();
      await checkRows(success);
      await snapshot.dispose();
      await checkNotice(success?'已永久删除 '+selected+' 项':'Mock deletion failed',!success);
      assert.equal(records.length,success?count-selected:count);
      if(success)assert.equal(binReads(),reads,'deleting a selection must not enumerate the whole bin');
    }
    await page.waitForSelector('.bin-preview.ready');
    await page.click('#recycleDetails');
    const savedBinWidth=await checkBinColumns(page,settle,appearance);
    const binTab=page.locator('#fileTabs .bin-tab [role=tab]');
    assert.equal(await binTab.getAttribute('aria-selected'),'true');
    await page.fill('#recycleSearch','Trip 3');
    await rows.first().click();
    await page.click('#fileTabs .browser-tab:not(.bin-tab) [role=tab]');
    await page.waitForSelector('#entries .entry');
    assert.equal(await page.inputValue('#location'),short);
    await binTab.click();
    assert.equal(await page.inputValue('#recycleSearch'),'Trip 3');
    assert.equal(await rows.count(),1);
    assert.equal(await rows.first().getAttribute('aria-selected'),'true');
    await page.click('#recycleBin');
    assert.equal(await binTab.count(),1);
    await page.fill('#recycleSearch','');
    const heights=[];
    for(const density of ['compact','standard','spacious']){
      await appearance('density',density);
      heights.push((await rows.first().boundingBox()).height);
    }
    assert(heights[0]<heights[1]&&heights[1]<heights[2],'Recycle Bin densities: '+heights);
    await rows.first().click();
    await rows.nth(2).click({modifiers:['Shift']});
    assert.equal(await page.locator('#recycleList [aria-selected=true]').count(),3);
    const firstKey=await rows.first().evaluate(row=>row.binItem.Key);
    for(let i=0;i<2;i++){
      await page.click('#binColumns [data-column=DeletedAt]');
      await settle();
      const visible=await page.evaluate(key=>{
        const row=[...document.querySelectorAll('#recycleList [aria-selected=true]')].find(el=>el.binItem.Key===key);
        if(!row)return false;
        const box=row.getBoundingClientRect(),style=getComputedStyle(row);
        return box.top>=document.querySelector('.bin-bar').getBoundingClientRect().bottom-1&&box.bottom<=innerHeight+1&&
          style.boxShadow==='none'&&style.borderRadius==='8px';
      },firstKey);
      assert(visible,'Recycle Bin sort should reveal the selected row');
    }
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:860});
      for(const mode of ['Icons','Details']){
        await page.click('#recycle'+mode);await settle();
        assert(await binTab.isVisible(),'tab strip must stay visible in Recycle Bin');
        if(width<=390||mode==='Icons'){
          assert(!await page.isVisible('#binColumns'));
          assert(await page.locator('#recycleList').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'saved widths must not widen compact or icon rows');
        }
        assert.equal(await rows.first().locator(':scope > span').first().isVisible(),mode==='Details');
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Recycle Bin overflow: '+width+' '+mode);
      }
    }
    await page.click('#restoreSelected');
    assert.equal(await page.locator('#restoreItems li').count(),3);
    await page.click('#restoreCancel');
    await checkCancelled();
    assert(!calls.some(c=>c.Action==='restore'));
    await page.click('#restoreSelected');
    await page.click('#restoreConfirm');
    await waitForRows(3);
    await checkNotice('已还原 3 项');
    assert.deepEqual(calls.find(c=>c.Action==='restore'),{Action:'restore',Keys:['mock-0','mock-1','mock-2']});
    await page.setViewportSize({width:1440,height:860});
    records=samples(6);
    await page.click('#recycleRefresh');
    await waitForRows(6);
    await rows.first().click();
    await page.click('#deleteRecycled');
    assert(await page.isVisible('#restoreDialog[open]'));
    await page.click('#restoreCancel');
    await checkCancelled();
    assert(!calls.some(c=>c.Action==='bin-delete'));
    await page.click('#deleteRecycled');
    await confirmDelete();
    assert.deepEqual(calls.filter(c=>c.Action==='bin-delete'),[{Action:'bin-delete',Key:'mock-0',Confirmed:true}]);
    await rows.first().click();
    await rows.nth(3).click({modifiers:['Control']});
    await page.keyboard.press('Delete');
    await page.waitForSelector('#restoreDialog[open]');
    assert.equal(await page.locator('#restoreItems li').count(),2);
    await confirmDelete();
    assert.deepEqual(calls.filter(c=>c.Action==='bin-delete'),[
      {Action:'bin-delete',Key:'mock-0',Confirmed:true},
      {Action:'bin-delete',Keys:['mock-1','mock-4'],Confirmed:true}
    ]);
    // Below even the smallest page size, with enough room to scroll away from both edges.
    records=samples(44);
    assert(Number(await page.inputValue('#pageSize'))>=records.length);
    await page.click('#recycleRefresh');
    await waitForRows(records.length);
    const target=rows.nth(22);
    await target.evaluate(row=>row.scrollIntoView({block:'center',behavior:'instant'}));
    await rows.nth(21).locator('.bin-preview.ready img').waitFor({state:'visible'});
    for(const success of [false,true]){
      await target.click();
      await page.keyboard.press('Delete');
      await page.waitForSelector('#restoreDialog[open]');
      await confirmDelete({success,scrolled:true});
      assert.deepEqual(calls.filter(c=>c.Action==='bin-delete').at(-1),{Action:'bin-delete',Key:'mock-22',Confirmed:true});
    }
    // Fill the gap from page 2, then remove the last row on page 2.
    const size=Number(await page.inputValue('#pageSize'));
    records=samples(size+2);
    await page.click('#recycleRefresh');
    await waitForRows(size);
    const reads=binReads();
    await page.click('#binNext');
    await waitForRows(2);
    await page.click('#openGeneralSettings');
    await page.click('#generalTabBrowse');
    await page.uncheck('#option-pagination');
    await waitForRows(size+2);
    assert(await page.isHidden('#binPager'));
    await page.check('#option-pagination');
    await waitForRows(size);
    await page.click('#closeGeneralSettings');
    assert(await page.isVisible('#binPager'));
    assert.equal(binReads(),reads,'pagination changes only redraw the cached bin');
    async function removeFirst(){
      await rows.first().click();
      await page.click('#deleteRecycled');
      let finish;
      pendingDelete=new Promise(resolve=>{finish=resolve});
      await page.click('#restoreConfirm');
      finish(true);
      await page.waitForFunction(()=>!document.getElementById('recycleRefresh').disabled);
      await checkNotice('已永久删除 1 项');
    }
    await page.click('#recycleIcons');
    const second=await rows.nth(1).elementHandle();
    await removeFirst();
    assert.equal(await rows.count(),size);
    assert(await second.evaluate(row=>row===document.querySelector('#recycleList .bin-row')));
    assert.equal(await rows.last().evaluate(row=>row.binItem.Key),'mock-'+size);
    await page.click('#binNext');
    await waitForRows(1);
    await removeFirst();
    await waitForRows(size);
    assert(await page.isHidden('#binPager'));
    assert.equal(binReads(),reads);
    await page.fill('#recycleSearch','Trip 4.jpg');
    await waitForRows(1);
    await removeFirst();
    await waitForRows(0);
    assert.equal(await page.inputValue('#recycleSearch'),'Trip 4.jpg');
    assert(await page.isDisabled('#emptyRecycleBin'));
    assert(!calls.some(c=>c.Action==='empty-bin'));
    await page.fill('#recycleSearch','Trip 4');
    await page.reload();
    await page.waitForSelector('#recycleList .bin-row');
    await page.click('#recycleDetails');
    assert.equal((await page.locator('#binColumns [data-column=Location]').boundingBox()).width,savedBinWidth);
    assert((await page.locator('#binColumns [data-column=Location]').boundingBox()).x>
      (await page.locator('#binColumns [data-column=DeletedAt]').boundingBox()).x);
    await page.click('#recycleIcons');
    assert.equal(await binTab.getAttribute('aria-selected'),'true');
    assert.equal(await page.inputValue('#recycleSearch'),'');
    // Empty targets the entire reviewed snapshot, not the selection or the current page.
    records=samples(size+1);
    await page.click('#recycleRefresh');
    await waitForRows(size);
    await page.fill('#recycleSearch','Trip 4.jpg');
    await waitForRows(1);
    assert(await page.isDisabled('#emptyRecycleBin'),'a nonempty filtered view must not allow emptying');
    await page.fill('#recycleSearch','');
    await waitForRows(size);
    await page.click('#binNext');
    await waitForRows(1);
    await rows.first().click();
    assert.equal(await rows.first().getAttribute('aria-selected'),'true');
    const snapshotKeys=records.map(record=>record.Key).sort();
    const start=calls.length;
    async function openEmptyDialog(){
      await page.click('#emptyRecycleBin');
      await page.waitForSelector('#restoreDialog[open]');
      const heading=await page.innerText('#restoreHeading');
      assert.match(heading,/清空回收站/);
      assert.match(heading,new RegExp('\\b'+snapshotKeys.length+'\\b'));
      assert.match(heading,/无法撤销/);
      assert.equal(await page.innerText('#restoreConfirm.danger'),'清空回收站');
      assert(await page.locator('#restoreCancel').evaluate(node=>document.activeElement===node),'start on Cancel');
      assert.deepEqual(calls.slice(start),[],'opening or cancelling must never send a recycle bin request');
    }
    for(const cancel of ['button','escape']){
      await openEmptyDialog();
      if(cancel==='button')await page.click('#restoreCancel');
      else await page.keyboard.press('Escape');
      await checkCancelled();
      assert.deepEqual(calls.slice(start),[]);
      assert.equal(await rows.first().getAttribute('aria-selected'),'true');
    }
    await openEmptyDialog();
    const late={...records[0],Key:'mock-late',Name:'New arrival.jpg'};
    records.push(late);
    pendingDelete=Promise.resolve(true);
    await page.click('#restoreConfirm');
    await page.waitForFunction(()=>document.querySelector('#recycleList .bin-row')?.binItem.Key==='mock-late');
    await settle();
    assert.deepEqual(calls.slice(start).map(c=>c.Action),['bin-delete','bin']);
    assert.deepEqual({...calls[start],Keys:[...calls[start].Keys].sort()},{Action:'bin-delete',Keys:snapshotKeys,Confirmed:true});
    assert.deepEqual(records,[late],'files added after opening the dialog must survive');
    assert.equal(await rows.count(),1);
    await checkNotice('已永久删除 '+snapshotKeys.length+' 项，新增项目已保留');
    // The last remaining item uses the same confirmed single-key API as a selected deletion.
    await page.click('#emptyRecycleBin');
    await page.waitForSelector('#restoreDialog[open]');
    assert.match(await page.innerText('#restoreHeading'),/\b1\b/);
    pendingDelete=Promise.resolve(true);
    await Promise.all([
      page.waitForResponse(r=>r.url().includes('/api/explorer-shell')&&r.request().postDataJSON()?.Action==='bin'),
      page.click('#restoreConfirm')
    ]);
    await waitForRows(0);
    await settle();
    assert.deepEqual(calls[start+2],{Action:'bin-delete',Key:late.Key,Confirmed:true});
    assert.deepEqual(calls.slice(start+2).map(c=>c.Action),['bin-delete','bin']);
    await checkNotice('已清空回收站，共删除 1 项');
    console.log('PASS visible Recycle Bin notices, counts, cancellation and failed deletion');
    console.log('PASS simulated empty Recycle Bin, cancellation, full snapshot and late arrival');
    assert(await page.isDisabled('#emptyRecycleBin'));
    assert(!calls.some(c=>c.Action==='empty-bin'));
    await page.click('.bin-tab .tab-close');
    await page.waitForSelector('#entries .entry');
    assert.equal(await binTab.count(),0);
  }
  assert.deepEqual(errors,[]);
}

(async()=>{
  const [, ,exe='hamster-toolbox.exe',engine='chrome']=process.argv;
  assert(['chrome','firefox','webkit'].includes(engine));
  const out=path.resolve('work/explorer-density',engine);
  await fs.mkdir(out,{recursive:true});
  const root=await fs.mkdtemp(path.join(out,'test-')),profile=path.join(root,'profile'),folder=path.join(root,'sample');
  await fs.mkdir(profile);
  await fs.mkdir(folder);
  for(let i=1;i<=16;i++)await fs.writeFile(path.join(folder,'Sample '+String(i).padStart(2,'0')+'.txt'),'Sample '+i);
  const server=spawn(path.resolve(exe),['-no-open','-tray=false','-port','0','-data',profile],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  let browser;
  try{
    const url=await new Promise((resolve,reject)=>{
      let log='';
      const timer=setTimeout(()=>reject(Error('Server timeout')),15000);
      server.on('error',reject);
      server.stdout.on('data',chunk=>{
        log+=chunk;
        const address=log.match(/http:\/\/127\.0\.0\.1:\d+\/\?session=[a-f0-9]+/);
        if(address){clearTimeout(timer);resolve(address[0].replace('/?','/files/?'))}
      });
    });
    browser=await (engine==='chrome'?pw.chromium.launch({channel:'chrome'}):pw[engine].launch());
    const page=await browser.newPage({viewport:{width:1440,height:860},locale:'zh-CN'});
    page.setDefaultTimeout(8000);
    await page.goto(url);
    await check(page,folder,out);
    console.log('PASS',engine,'Explorer settings, measured row heights, photo spacing and reload');
  }finally{
    server.kill();
    if(browser)await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1});
