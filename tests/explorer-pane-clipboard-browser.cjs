// node tests/explorer-pane-clipboard-browser.cjs <toolbox executable> [chrome|firefox|webkit]
// Exercise real mouse focus and keyboard dispatch. Never focus the target by
// script before Ctrl+V: doing so masks the split-pane routing regression.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,entry,tab,navigate,panes,checkSplit}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[],requests=[];
  const isPreview=req=>new URL(req.url()).pathname.endsWith('/api/transfer-preview')&&!!req.postDataJSON().Items;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',req=>{if(isPreview(req))requests.push(req.postDataJSON())});
  const file=(folder,name)=>path.join(root,folder,name);
  const quick=name=>page.locator('#favorites .location-button').filter({hasText:name});
  await page.waitForSelector('#entries .entry');
  for(const [folder,name] of [['Delta','four.txt'],['Alpha','one.txt'],['Bravo','two.txt'],['Charlie','three.txt']]){
    const dir=path.join(root,folder);
    await fs.mkdir(dir);
    await fs.writeFile(file(folder,name),folder+' '+name);
    await navigate(page,dir,name);
    if(folder==='Delta'){
      await page.click('#favorite');
      await quick(folder).waitFor();
      await page.waitForFunction(()=>!quickAccessSaving);
    }else if(folder!=='Charlie'){
      await page.click('#newTab');
      await entry(page,name).waitFor();
    }
  }
  await tab(page,'Alpha').click();
  await entry(page,'one.txt').waitFor();
  await page.click('#paneToggle');
  await checkSplit(page,'one.txt',[path.join(root,'Bravo')]);
  await tab(page,'Charlie').click({button:'right'});
  await page.click('#contextMenu [data-pane-action="join"]');
  await checkSplit(page,'one.txt',[path.join(root,'Bravo'),path.join(root,'Charlie')]);
  const left=page,middle=page.frameLocator(panes).nth(0),right=page.frameLocator(panes).nth(1);
  // Exercise blank space in both list and grid layouts.
  await right.locator('#view').click();
  await right.locator('#layoutOptions [data-layout=list]').click();
  await right.locator('#entries.list').waitFor();

  async function blank(scope){
    const area=scope.locator('#entries');
    const pos=await area.evaluate(el=>{
      // A recent copy may still be showing its notice at the bottom of this pane.
      const b=el.getBoundingClientRect(),x=b.width/2;
      const toast=el.ownerDocument.querySelector('#noticeToast:not([hidden])');
      const y=Math.min(b.bottom,toast?.getBoundingClientRect().top??b.bottom)-b.top-30;
      if(y>0&&el.ownerDocument.elementFromPoint(b.left+x,b.top+y)===el)return {x,y};
    });
    assert(pos,'click actual blank listing space, not an entry or toolbar');
    const box=await area.boundingBox();
    await page.mouse.click(box.x+pos.x,box.y+pos.y);
  }
  async function paste(source,name,dest,folder,activate,{menu=false,cut=false,toolbar=false}={}){
    const item=entry(source,name);
    const sourceFile=path.join(await source.locator('#location').inputValue(),name);
    const contents=await fs.readFile(sourceFile,'utf8');
    const target=file(folder,name);
    await assert.rejects(fs.stat(target),{code:'ENOENT'});
    await item.click({button:menu?'right':'left'});
    if(menu)await source.locator('#contextMenu button').filter({hasText:/^复制$/}).click();
    else if(toolbar){
      if(!await source.locator('#copy').isVisible())await source.locator('#moreActions > summary').click();
      await source.locator('#copy').click();
    }else await page.keyboard.press(cut?'Control+x':'Control+c');
    await page.waitForFunction(()=>Boolean(clipboardLease?.id));
    // The outer window owns a single clipboard lease, even when the item
    // was picked in a secondary frame which may disappear before paste.
    for(const frame of page.frames().slice(1)){
      if(await frame.locator('#entries').count())assert.equal(await frame.evaluate(()=>Boolean(clipboardLease)),false);
    }
    await activate();
    assert.equal(await dest.locator('#location').inputValue(),path.dirname(target));
    assert.equal(await page.locator('#fileTabs .tab-label[aria-selected=true] .location-name').textContent(),folder);
    const count=requests.length;
    const [request]=await Promise.all([page.waitForRequest(isPreview,{timeout:4000}),page.keyboard.press('Control+v')]);
    // Check the preflight before waiting for a file. A misdirected paste can
    // otherwise get stuck behind a same-name dialog in the source pane.
    const plan=request.postDataJSON();
    assert.match(plan.Lease,/^[a-f0-9]{48}$/,'each queued task must retain its own references before preflight');
    assert.notEqual(plan.Lease,await page.evaluate(()=>clipboardLease?.id));
    assert.equal(plan.Action,cut?'move':'copy');
    assert.deepEqual(plan.Items.map(i=>[i.Path,i.Target]),[[sourceFile,target]],'Ctrl+V must use the visually focused pane');
    await entry(dest,name).waitFor();
    await page.waitForFunction(()=>[window,...document.querySelectorAll('#explorerPanes iframe')].every(el=>{
      const w=el.contentWindow||el;
      return !w.transferBusy()&&!w.document.querySelector('dialog[open]');
    }));
    assert.equal(requests.length,count+1,'exactly one preflight for one paste');
    assert.equal(await fs.readFile(target,'utf8'),contents);
    if(cut){
      await item.waitFor({state:'detached'});
      await assert.rejects(fs.stat(sourceFile),{code:'ENOENT'});
    }else assert.equal(await fs.readFile(sourceFile,'utf8'),contents);
  }

  await paste(left,'one.txt',right,'Charlie',()=>blank(right));
  await paste(right,'three.txt',left,'Alpha',()=>blank(left));
  await paste(middle,'two.txt',right,'Charlie',()=>blank(right),{menu:true});
  console.log('PASS blank clicks route keyboard and context-menu copies between all three panes');

  await paste(left,'one.txt',middle,'Bravo',()=>tab(page,'Bravo').click());
  await paste(right,'three.txt',middle,'Bravo',()=>tab(page,'Bravo').click());
  await paste(middle,'two.txt',left,'Alpha',()=>tab(page,'Alpha').click());
  console.log('PASS tab-header clicks direct Ctrl+V to both primary and secondary panes');

  await paste(right,'three.txt',middle,'Delta',async()=>{
    await tab(page,'Bravo').click();
    await quick('Delta').click();
    await entry(middle,'four.txt').waitFor();
  });
  await paste(middle,'four.txt',left,'Alpha',()=>blank(left),{cut:true});
  assert.deepEqual(await fs.readdir(path.join(root,'Delta')),['three.txt']);
  console.log('PASS Quick Access navigation and Ctrl+X followed by a blank click target the correct folder');

  // A shared control can take DOM focus without selecting the primary pane.
  await paste(left,'four.txt',right,'Charlie',async()=>{
    await tab(page,'Charlie').click();
    await page.click('#sidebarToggle');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'sidebarToggle');
  });
  await paste(right,'four.txt',middle,'Delta',()=>blank(middle),{cut:true});
  assert.deepEqual((await fs.readdir(path.join(root,'Delta'))).sort(),['four.txt','three.txt']);
  console.log('PASS sidebar toggle preserves right-hand paste target and Ctrl+X moves from right to middle');
  await paste(left,'one.txt',middle,'Delta',async()=>{
    await blank(middle);
    assert.equal(await middle.locator('#entries').evaluate(el=>el===document.activeElement&&document.hasFocus()),true);
  },{toolbar:true});
  // Dispatch a cancelable event without reading or modifying the system clipboard.
  const count=requests.length;
  await right.locator('#openSearch').click();
  const search=right.locator('#search');
  await search.click();
  assert(await search.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{
    key:'v',code:'KeyV',ctrlKey:true,bubbles:true,cancelable:true
  }))),'text entry keeps its native paste');
  assert.equal(requests.length,count);
  assert.deepEqual(errors,[]);
  console.log('PASS manual toolbar copy, real keyboard focus on blank space and text input isolation');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
