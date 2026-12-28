// node tests/explorer-pane-drag-browser.cjs <toolbox executable> [chrome|firefox|webkit]
// Use real pointer input across browsing contexts. Never synthesize DataTransfer.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,entry,tab,navigate,panes,checkSplit}=require('./explorer-panes-browser.cjs');

async function check(page,root){
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',req=>{
    if(new URL(req.url()).pathname.endsWith('/api/transfer-preview')){
      const data=req.postDataJSON();
      if(data.Items)requests.push(data);
    }
  });
  const a=path.join(root,'Alpha'),b=path.join(root,'Bravo'),c=path.join(root,'Charlie');
  const sub=path.join(b,'InBox');
  for(const [dir,files] of [[a,['one.txt','two.txt','clash.txt']],[sub,[]],[b,['clash.txt','three.txt','extra.txt']],[c,['four.txt']]]){
    await fs.mkdir(dir,{recursive:true});
    for(const file of files)await fs.writeFile(path.join(dir,file),path.basename(dir)+' '+file);
  }
  await page.waitForSelector('#entries .entry');
  await navigate(page,a,'one.txt');
  // Desktop main frame has a native bridge. Only a drag leaving the window should use it.
  await page.evaluate(()=>{
    window.nativeDrags=[];
    window.hamsterDesktop={...window.hamsterDesktop,startFileDrag:async items=>window.nativeDrags.push(items)};
  });
  await page.click('#newTab');
  await entry(page,'one.txt').waitFor();
  await navigate(page,b,'three.txt');
  await page.click('#newTab');
  await entry(page,'three.txt').waitFor();
  await navigate(page,c,'four.txt');
  await tab(page,'Alpha').click();
  await entry(page,'one.txt').waitFor();
  await page.click('#paneToggle');
  await checkSplit(page,'one.txt',[b]);
  await tab(page,'Charlie').click({button:'right'});
  await page.click('#contextMenu [data-pane-action="join"]');
  await checkSplit(page,'one.txt',[b,c]);
  const index=await page.locator(panes).evaluateAll((frames,dir)=>frames.findIndex(frame=>
    frame.contentDocument.getElementById('location').value===dir),b);
  const second=page.frameLocator(panes).nth(index),third=page.frameLocator(panes).nth(1-index);

  const read=(dir,name)=>fs.readFile(path.join(dir,name),'utf8');
  async function idle(){
    await page.waitForFunction(()=>[window,...document.querySelectorAll('#explorerPanes iframe')].every(el=>{
      const w=el.contentWindow||el;
      return !w.transferBusy()&&!w.document.querySelector('.explorer-resource-dragging,.explorer-folder-drop-target,.explorer-pane-drop-target,.explorer-drag-badge:not([hidden])');
    }));
  }
  async function drag(source,destination,{key,over,escape=false,expected}={}){
    const target=over?entry(destination,over):destination.locator('#entries');
    await source.scrollIntoViewIfNeeded();
    const from=await source.boundingBox(),to=await target.boundingBox();
    assert(from&&to,'both source and destination visible');
    const x=to.x+to.width/2,y=to.y+(over?to.height/2:to.height-40);
    if(!over)assert(await target.evaluate(node=>{
      const box=node.getBoundingClientRect();
      return node.ownerDocument.elementFromPoint(box.x+box.width/2,box.bottom-40)===node;
    }),'drag ends over blank listing space');
    const mouse=page.mouse;
    await mouse.move(from.x+20,from.y+20);
    await mouse.down();
    try{
      await mouse.move(from.x+44,from.y+20,{steps:5});
      if(key)await page.keyboard.down(key);
      await mouse.move(x-12,y,{steps:14});
      await mouse.move(x,y,{steps:3});
      const highlight=destination.locator('.explorer-folder-drop-target,.explorer-pane-drop-target');
      if(expected||escape){
        await highlight.waitFor({timeout:2000});
        assert(await target.evaluate(el=>!!el.closest('.explorer-folder-drop-target,.explorer-pane-drop-target')),'highlight the actual drop target');
        const badge=destination.locator('.explorer-drag-badge');
        assert(await badge.isVisible(),'show the operation before release');
        assert.equal(await badge.locator('strong').textContent(),await source.locator('.entry-title').textContent());
        assert.equal(await badge.locator('.drag-art :is(svg,canvas)').count(),1);
        assert(!((await badge.textContent()).includes(root)),'no absolute path');
        if(escape&&await page.evaluate(()=>explorerResourceDrag?.kind==='pointer')){
          await page.keyboard.down('Control');
          assert.match(await badge.locator('span').textContent(),/^复制/);
          await page.keyboard.up('Control');
          assert.match(await badge.locator('span').textContent(),/^移动/);
        }
        if(expected){
          if(expected.count>1)assert.equal(await badge.locator('sup').textContent(),String(expected.count));
          assert.equal(await badge.locator('bdi').textContent(),path.basename(expected.directory));
          assert.equal(await badge.locator('span').textContent(),(expected.action==='copy'?'复制':'移动')+' '+expected.count+' 项');
        }
      }else assert.equal(await highlight.count(),0,'invalid targets must not be highlighted');
      if(escape)await page.keyboard.press('Escape');
    }finally{
      await mouse.up();
      if(key)await page.keyboard.up(key);
    }
  }
  async function drop(source,destination,action,directory,names,options){
    const count=requests.length;
    const [request]=await Promise.all([
      page.waitForRequest(req=>new URL(req.url()).pathname.endsWith('/api/transfer-preview')&&req.postDataJSON().Items),
      drag(source,destination,{...options,expected:{directory,action,count:names.length}})
    ]);
    const batch=request.postDataJSON();
    assert.equal(batch.Action,action);
    assert.deepEqual(batch.Items.map(item=>item.Target).sort(),names.map(name=>path.join(directory,name)).sort());
    assert.equal(requests.length,count+1);
  }

  await drag(entry(page,'one.txt'),page);
  await idle();
  assert.equal(requests.length,0,'drag back to source folder is a no-op');
  await entry(page,'one.txt').click();
  await entry(page,'two.txt').click({modifiers:['Control']});
  await drag(entry(page,'one.txt'),second,{escape:true});
  await idle();
  assert.equal(requests.length,0,'Escape must not dispatch a transfer');
  assert.equal(await page.locator('.entry.selected').count(),2,'cancel preserves selection');
  await entry(page,'one.txt').click();

  await drop(entry(page,'one.txt'),second,'copy',sub,['one.txt'],{key:'Control',over:'InBox'});
  await idle();
  assert.equal(await read(a,'one.txt'),'Alpha one.txt');
  assert.equal(await read(sub,'one.txt'),'Alpha one.txt');
  console.log('PASS cancelled drops, same folder rejection and Ctrl-copy into a subfolder');

  await entry(second,'three.txt').click();
  await entry(second,'extra.txt').click({modifiers:['Control']});
  await drop(entry(second,'extra.txt'),third,'move',c,['extra.txt','three.txt'],{key:'Shift'});
  for(const name of ['extra.txt','three.txt']){
    await entry(third,name).waitFor();
    await entry(second,name).waitFor({state:'detached'});
    assert.equal(await read(c,name),'Bravo '+name);
    await assert.rejects(read(b,name),{code:'ENOENT'});
  }
  await idle();
  console.log('PASS Shift-move a selection from one secondary pane to another');

  await drop(entry(third,'four.txt'),page,'move',a,['four.txt']);
  await entry(page,'four.txt').waitFor();
  await entry(third,'four.txt').waitFor({state:'detached'});
  await idle();
  assert.equal(await read(a,'four.txt'),'Charlie four.txt');
  await assert.rejects(read(c,'four.txt'),{code:'ENOENT'});
  console.log('PASS same-volume drag to blank space in the primary pane moves by default');

  await drop(entry(page,'clash.txt'),second,'move',b,['clash.txt']);
  await page.waitForFunction(()=>[window,...document.querySelectorAll('#explorerPanes iframe')].some(el=>
    (el.contentWindow||el).document.querySelector('dialog.transfer-conflict-dialog[open]')));
  const dialogs=page.frames().map(f=>f.locator('dialog.transfer-conflict-dialog[open]'));
  const open=[];
  for(const dialog of dialogs)if(await dialog.isVisible())open.push(dialog);
  assert.equal(open.length,1);
  await open[0].locator('.dialog-actions button:not(.primary)').click();
  await idle();
  assert.equal(await read(a,'clash.txt'),'Alpha clash.txt');
  assert.equal(await read(b,'clash.txt'),'Bravo clash.txt');

  // Dropping on a file uses the containing folder, never the file itself.
  await third.locator('#view').click();
  await third.locator('#layoutOptions [data-layout=list]').click();
  await third.locator('#entries.list').waitFor();
  await drop(entry(page,'two.txt'),third,'copy',c,['two.txt'],{key:'Control',over:'extra.txt'});
  await entry(third,'two.txt').waitFor();
  await idle();
  assert.equal(await read(a,'two.txt'),'Alpha two.txt');
  assert.equal(await read(c,'two.txt'),'Alpha two.txt');
  assert.equal(await read(c,'extra.txt'),'Bravo extra.txt');
  console.log('PASS dropping over a file targets its folder and preserves the file');

  await navigate(page,sub,'one.txt');
  await drag(entry(second,'InBox'),page);
  await idle();
  assert.equal(requests.length,5,'no duplicate transfer or drop onto itself');
  assert.equal(await page.evaluate(()=>window.nativeDrags.length),0);
  const source=await entry(page,'one.txt').boundingBox();
  await page.mouse.move(source.x+20,source.y+20);
  await page.mouse.down();
  await page.mouse.move(source.x+50,source.y+20,{steps:5});
  await page.mouse.move(-10,source.y+20,{steps:6});
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(()=>window.nativeDrags.map(items=>items.map(i=>i.Path))),[[path.join(sub,'one.txt')]]);
  assert.deepEqual(await fs.readdir(sub),['one.txt']);
  assert.deepEqual(errors,[]);
  console.log('PASS conflict cancellation keeps both originals and folder cannot be dragged into itself');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
