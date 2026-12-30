// node tests/explorer-photo-layout-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

// Track the first visible slot for each image, even if the wall is revealed
// progressively. A final screenshot alone cannot detect a wall that jumped.
function watchWall(folder){
  const state=window.photoQA={slots:{},visible:0,decoded:0,shift:0};
  function frame(){
    if(window.photoQA!==state)return;
    let visible=0,decoded=0,pending=0;
    const wall=document.querySelector('#entries.photos'),origin=wall?.getBoundingClientRect();
    const viewport=document.querySelector('#listingScroll')?.getBoundingClientRect();
    const top=Math.max(0,document.querySelector('.toolbar')?.getBoundingClientRect().bottom||0);
    const bottom=Math.min(innerHeight,document.querySelector('.explorer-footer')?.getBoundingClientRect().top||innerHeight);
    for(const card of wall?.querySelectorAll('.entry[data-kind=image]')||[]){
      if(!card.dataset.path.startsWith(folder))continue;
      const slot=card.querySelector('.entry-icon'),rect=slot.getBoundingClientRect();
      if(!rect.width||!rect.height||!viewport||rect.top>=bottom||rect.bottom<=top||
        rect.left>=viewport.right||rect.right<=viewport.left)continue;
      if(!slot.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})){pending++;continue}
      visible++;
      const name=card.querySelector('.entry-title').textContent;
      const box=[rect.x-origin.x,rect.y-origin.y,rect.width,rect.height];
      const first=state.slots[name]??=box;
      for(const [i,value] of box.entries())state.shift=Math.max(state.shift,Math.abs(first[i]-value));
      if(slot.querySelector('img')?.naturalWidth)decoded++;
    }
    state.visible=visible;state.decoded=decoded;state.pending=pending;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

async function check(page,root){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const sizes=[[240,360],[640,360],[260,260],[540,270],[320,400],[360,240],
    [240,320],[901,603],[180,320],[460,230],[433,433],[480,360]];
  const files=await page.evaluate(sizes=>sizes.map(([w,h],i)=>{
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle=w>h?'#346e85':'#97673a';
    ctx.fillRect(0,0,w,h);
    return canvas.toDataURL(i%2?'image/jpeg':'image/png').split(',')[1];
  }),sizes);
  const names=sizes.map((_,i)=>'Photo-'+(10+i)+(i%2?'.jpg':'.png'));
  async function album(label,entries=names){
    const dir=path.join(root,label);
    await fs.mkdir(dir);
    await Promise.all(entries.map((name,i)=>fs.writeFile(path.join(dir,name),files[i%files.length],'base64')));
    return dir;
  }
  const cold=await album('Cold'),manual=await album('Manual');
  const settle=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  async function autoPhotos(enabled){
    await page.click('#openGeneralSettings');
    await page.click('#generalTabBrowse');
    await page.setChecked('#autoPhotoFolders',enabled);
    await page.locator('#autoPhotoFolders:enabled').waitFor();
    await page.click('#closeGeneralSettings');
  }
  async function verify(label,dir,open){
    const pattern='**/thumb?*';
    let count=0,releaseFirst,releaseOthers;
    const first=new Promise(resolve=>{releaseFirst=resolve});
    const others=new Promise(resolve=>{releaseOthers=resolve});
    await page.route(pattern,async route=>{
      await (++count===1?first:others);
      await route.continue();
    });
    await page.evaluate(watchWall,dir+path.sep);
    try{
      await Promise.all([page.waitForRequest(pattern),open()]);
      const waitForCount=n=>page.waitForFunction(([visible,decoded])=>
        window.photoQA?.visible===visible&&window.photoQA.decoded===decoded,[sizes.length,n]);
      await waitForCount(0);
      const slots=await page.evaluate(()=>window.photoQA.slots);
      for(const [i,name] of names.entries()){
        const [x,y,width,height]=slots[name],ratio=sizes[i][0]/sizes[i][1];
        assert(Math.abs(height-width/ratio)<=1,label+' '+name+' placeholder '+width+'×'+height+' expected ratio '+ratio);
        for(const other of names.slice(0,i)){
          const [left,top,w,h]=slots[other];
          assert(x+width<=left||left+w<=x||y+height<=top||top+h<=y,label+' overlapping '+name+' and '+other);
        }
      }
      assert(new Set(Object.values(slots).map(box=>box[1])).size>1,'exercise multiple rows');
      releaseFirst();
      await waitForCount(1);
      releaseOthers();
      await waitForCount(sizes.length);
      await settle();
      const shift=await page.evaluate(()=>window.photoQA.shift);
      assert(shift<=1,label+' maximum movement from first visible placeholder: '+shift+'px');
      assert.equal(await page.locator('#entries.photos img[data-original]').count(),0,'real thumbnails decoded');
      console.log('PASS '+label+' PNG/JPEG slots before loading, one thumbnail, then all. Max shift '+shift+'px');
    }finally{
      releaseFirst();releaseOthers();
      await page.unrouteAll({behavior:'wait'});
    }
  }
  await page.waitForSelector('#entries .entry');
  await autoPhotos(true);
  await verify('cold auto photo folder',cold,()=>navigate(page,cold,names[0]));
  await page.addInitScript(watchWall,cold+path.sep);
  await verify('reload',cold,()=>page.reload({waitUntil:'domcontentloaded'}));
  await autoPhotos(false);
  await verify('switch from grid',manual,async()=>{
    await navigate(page,manual,names[0]);
    await page.waitForSelector('#entries.grid:not(.photos) .entry');
    await page.click('#view');
    await page.click('#layoutOptions [data-layout=photos]');
  });
  const largeNames=Array.from({length:264},(_,i)=>'Frame-'+(100+i)+(i%2?'.jpg':'.png'));
  const large=await album('Large',largeNames);
  await autoPhotos(true);
  await page.selectOption('#pageSize','500');
  await page.waitForSelector('#newFolder:enabled');
  let releaseImages,releaseHeaders,releaseRevisit;
  const images=new Promise(resolve=>{releaseImages=resolve});
  const headers=new Promise(resolve=>{releaseHeaders=resolve});
  const revisit=new Promise(resolve=>{releaseRevisit=resolve});
  const batches=[],sizePattern='**/api/photo-sizes*';
  page.on('request',request=>{
    if(new URL(request.url()).pathname.endsWith('/photo-sizes')){
      batches.push(request.postDataJSON().Items.map(item=>path.basename(item.Path)));
    }
  });
  const scroll=top=>page.evaluate(top=>window.scrollTo({top,behavior:'instant'}),top);
  const ready=()=>page.waitForFunction(()=>window.photoQA.visible>=12&&!window.photoQA.pending&&!window.photoQA.decoded);
  // Keep the first screen undecoded through the second visit. Otherwise a
  // browser can reuse decoded images, masking a missing dimension cache.
  const hold=new Set();
  await page.route('**/thumb?*',async route=>{
    await images;
    if(hold.has(new URL(route.request().url()).searchParams.get('path')))await revisit;
    await route.continue();
  });
  await page.evaluate(watchWall,large+path.sep);
  try{
    await navigate(page,large,largeNames[0]);
    await ready();
    const first=await page.evaluate(()=>Object.keys(window.photoQA.slots));
    for(const name of first)hold.add(path.join(large,name));
    await Promise.all([page.waitForRequest(sizePattern),scroll(2400)]);
    await page.waitForFunction(names=>names.some(name=>window.photoQA.slots[name]),largeNames.slice(90));
    await ready();
    const slots=await page.evaluate(()=>window.photoQA.slots);
    for(const [name,[,,width,height]] of Object.entries(slots)){
      const [w,h]=sizes[largeNames.indexOf(name)%sizes.length];
      assert(Math.abs(height-width*h/w)<=1,'scroll placeholder ratio for '+name);
    }
    releaseImages();
    await page.waitForFunction(()=>window.photoQA.visible>=12&&window.photoQA.decoded===window.photoQA.visible);
    await settle();
    const shift=await page.evaluate(()=>window.photoQA.shift);
    assert(shift<=1,'scroll maximum movement from first visible slot: '+shift+'px');
    console.log('PASS 264 images, '+Object.keys(slots).length+' visible placeholders across batches. Max shift '+shift+'px');

    // Cancel an in-flight size read by switching views, then revisit the
    // album. Previously measured files must not be probed a second time.
    await page.route(sizePattern,async route=>{await headers;await route.continue()});
    await Promise.all([page.waitForRequest(sizePattern),scroll(100000)]);
    await page.click('.layout-shortcut[data-layout=list]');
    releaseHeaders();
    await page.waitForSelector('#entries.list .entry');
    const rows=page.locator('#entries.list .entry');
    assert.equal(await page.evaluate(()=>rows.length),largeNames.length);
    assert(await rows.count()<largeNames.length/2);
    assert(await rows.evaluateAll(nodes=>nodes.every(row=>!row.classList.contains('photo-pending')&&
      row.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))), 'no hidden photos in list');
    await scroll(0);
    await navigate(page,manual,names[0]);
    const previous=batches.length;
    await page.evaluate(watchWall,large+path.sep);
    await navigate(page,large,largeNames[0]);
    await page.click('.layout-shortcut[data-layout=photos]');
    await page.waitForFunction(names=>names.every(name=>window.photoQA.slots[name]),first);
    await settle();
    const revisited=await page.evaluate(()=>window.photoQA);
    assert.equal(revisited.decoded,0,'cached ratios visible before fresh thumbnail data');
    for(const name of first)assert.deepEqual(revisited.slots[name].slice(2),slots[name].slice(2),'cached size for '+name);
    assert(!batches.slice(previous).flat().some(name=>first.includes(name)),'no repeat requests for cached dimensions');
    assert(revisited.shift<=1,'cached photos moved '+revisited.shift+'px');
    console.log('PASS interrupt size reads, show all list rows, revisit cached dimensions. Max shift '+revisited.shift+'px');
  }finally{
    releaseImages();releaseHeaders();releaseRevisit();
    await page.unrouteAll({behavior:'wait'});
  }
  assert.deepEqual(errors,[]);
}

runPaneTest(check,{ignoreDefaultArgs:['--hide-scrollbars']}).catch(error=>{console.error(error);process.exitCode=1});
