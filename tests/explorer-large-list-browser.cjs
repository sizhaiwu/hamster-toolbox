// node tests/explorer-large-list-browser.cjs
// Measure the renderer separately from filesystem I/O. Serve only local UI
// resources and generate all entries in memory, including the fake drive.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const pw=require(process.env.PLAYWRIGHT_MODULE||'playwright');

(async()=>{
  const browser=await pw.chromium.launch({channel:'chrome'});
  try{
    const page=await browser.newPage({viewport:{width:1700,height:920},locale:'zh-CN'});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    const html=fs.readFileSync('web/explorer.html','utf8')
      .replace('</head>','<link href="/ui-presentation.css" rel="stylesheet"><script src="/ui-presentation.js"></script></head>')
      .replace('</body>',fs.readFileSync('web/shared-settings.html','utf8')+'</body>');
    await page.route('**/*',route=>{
      const {pathname}=new URL(route.request().url()),file=pathname.split('/').pop();
      if(pathname==='/files/')return route.fulfill({body:html,contentType:'text/html;charset=utf-8'});
      if(/^[\w-]+\.(css|js|png|ico)$/.test(file)&&fs.existsSync('web/'+file))return route.fulfill({path:'web/'+file});
      return route.fulfill({json:{}});
    });
    await page.addInitScript(()=>{
      const prefs={version:1,view:'list',pageSize:1000,favorites:[]};
      const boot={Local:true,Platform:'windows',Separator:'\\',ToolboxURL:'/?session=test',Sharing:{Enabled:false,Roots:[]},Preferences:prefs};
      window.fetch=async(url,options)=>{
        const route=new URL(url,location.href).pathname.split('/').pop(),body=JSON.parse(options?.body||'{}');
        let value={boot,preferences:prefs,'system-favorites':[],'properties-size':{Size:1024,Complete:true,RefreshMS:60000}}[route]||{OK:true};
        if(route==='list'){
          const Entries=Array.from({length:body.Path?1000:1},(_,index)=>{
            const Name='Folder '+String(index).padStart(4,'0')+' 测试目录 Long title '.repeat(8);
            return {Dir:true,Kind:'file',Version:'v'+index,Name,Path:body.Path+'\\'+Name,Modified:'2026-12-18T12:50:55.408Z'};
          });
          value={Path:body.Path,Parent:'D:\\',Offset:0,Entries,Total:body.Path?6000:1};
        }
        return {ok:true,status:200,json:async()=>value};
      };
    });
    await page.goto('http://localhost/files/?session=test');
    await page.waitForSelector('#entries>.entry');
    const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
    const times=await page.evaluate(async()=>{
      const times=[];
      for(let i=0;i<3;i++){
        const start=performance.now();
        await navigate('D:\\Sample'+i);
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
        times.push(Math.round(performance.now()-start));
      }
      return times;
    });
    console.log('1000 folders, navigation through second animation frame (ms)',times);
    const rows=page.locator('#entries>.entry');
    assert.equal(await page.evaluate(()=>rows.length),1000);
    assert(await rows.count()<100);
    const first=rows.first().locator('.entry-open');
    const height=()=>page.locator('#entries').evaluate(el=>el.getBoundingClientRect().height);
    for(const [density,fontScale,tile,scale,width] of [
      ['standard',100,180,100,1700],['compact',110,140,90,930],['compact',125,140,125,1200],
      ['spacious',125,420,125,1440],['standard',125,140,110,790],['compact',125,180,100,390]
    ]){
      await page.setViewportSize({width,height:920});
      await page.evaluate(([density,fontScale,tile,scale])=>{
        scrollTo(0,0);
        window.hamsterPresentation.apply({fontScale},false);
        explorerOptions.scale=String(scale);
        explorerOptions.font=fontScale===100?'':'Microsoft YaHei';
        applyExplorerAppearance();
        tileSize=tile;
        listDensity=density;
        listColumns=density==='compact'?['type','modified']:['size','modified'];
        view=listViewForDensity('list',density);
        setView();
      },[density,fontScale,tile,scale]);
      await settle();
      const before=await height();
      const step=(await rows.first().boundingBox()).height;
      assert(await first.evaluate(el=>el.scrollHeight<=el.clientHeight+1),'folder button must fit its contents');
      assert(before>=step*999,'offscreen rows keep their vertical space');
      for(const ratio of [.5,1,0]){
        await page.evaluate(f=>scrollTo(0,document.documentElement.scrollHeight*f),ratio);
        await settle();
        const after=await height();
        assert(Math.abs(after-before)<1,'list shifted during scroll '+[density,fontScale,tile,scale,width,before,after]);
        if(width===1700||width===930){
          const observed=await page.evaluate(()=>Array.from(visibleDirectorySizes,el=>el.sizeRow.item.Version));
          if(width===930)assert.equal(observed.length,0,'a hidden size column must remain idle');
          else{
            assert(observed.length>0&&observed.length<30,'only viewport-sized folder statistics are eligible');
            if(ratio!==.5)assert(observed.includes(ratio?'v999':'v0'),'size observers follow the visible rows');
          }
        }
      }
      assert(await first.locator('.entry-title').evaluate(title=>title.scrollHeight<=title.clientHeight+1),'long folder names remain single-line');
      assert.equal(await first.locator('[data-list-column=size]').isVisible(),density!=='compact');
    }
    await page.setViewportSize({width:1700,height:920});
    await page.evaluate(()=>{
      window.hamsterPresentation.apply({fontScale:100},false);
      listColumnWidths.name=360;listColumns=['size','modified'];listDensity='standard';view='list';setView();
    });
    await settle();
    const bounds=await rows.first().boundingBox();
    await page.mouse.move(bounds.x+bounds.width+60,bounds.y+8);
    await page.mouse.down();
    await page.mouse.move(bounds.x+55,bounds.y+2.5*bounds.height,{steps:5});
    await page.mouse.up();
    await settle();
    assert.equal(await page.locator('#entries .entry.selected').count(),3);
    await first.click();
    await page.keyboard.press('F2');
    const editor=page.locator('#inlineRenameInput');
    await editor.waitFor({state:'visible',timeout:2000});
    assert.equal(await first.evaluate(button=>getComputedStyle(button).contentVisibility),'visible');
    const box=await editor.boundingBox();
    assert(box.x>=bounds.x&&box.x+box.width<=bounds.x+bounds.width+1);
    await page.keyboard.press('Escape');
    await page.keyboard.press('End');
    await settle();
    assert.equal(await page.evaluate(()=>document.activeElement.closest('.entry')?.explorerEntry.Version),'v999');
    assert(await rows.last().evaluate(el=>el.getBoundingClientRect().top<innerHeight),'jump to offscreen folder');
    await page.evaluate(()=>{scrollTo(0,0);view='grid';setView()});
    await settle();
    const gridHeight=await height();
    for(const ratio of [.25,.5,.75,1]){
      await page.evaluate(f=>scrollTo(0,document.documentElement.scrollHeight*f),ratio);
      await settle();
      assert(Math.abs(await height()-gridHeight)<1,'grid pitch must stay stable during jumps');
    }
    await page.waitForFunction(()=>selectionCards.every(c=>c.meta&&c.more&&c.check)&&selectionCards.at(-1).card.explorerEntry===rows.at(-1));
    assert(await rows.last().evaluate(el=>el.getBoundingClientRect().top<innerHeight),'end of virtual grid must be reachable');
    await page.evaluate(()=>{view='list';setView();scrollTo(0,0)});
    await settle();
    assert.equal(await rows.first().evaluate(el=>el.explorerEntry.Version),'v0');
    assert.deepEqual(errors,[]);
    console.log('PASS large directory layout, density, columns, scrolling, marquee and inline rename');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
