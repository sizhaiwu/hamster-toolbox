// node tests/explorer-photo-window-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const dir=path.join(await fs.realpath(root),'Masonry');
  await fs.mkdir(dir);
  // One real oversized file exercises the server cut-off without downloading
  // an original. No external images or user directories are involved.
  const file=path.join(dir,'large.png');
  await fs.writeFile(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
  await fs.truncate(file,129*1024*1024);
  let raw=0;
  await page.route('**/files/raw?*',route=>{raw++;return route.abort()});
  await page.waitForSelector('#entries .entry');
  const thumbnail=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/thumb')&&r.status()===404);
  await navigate(page,dir,'large.png');
  await thumbnail;
  await page.waitForFunction(()=>selectionCards[0]?.card.photoFallback);
  assert.equal(raw,0);
  assert.deepEqual(await page.evaluate(()=>[
    allowOriginalThumbnail({Kind:'image',Size:1024}),
    allowOriginalThumbnail({Kind:'image',Size:1024,Network:true}),
    allowOriginalThumbnail({Kind:'image',Size:150*1024*1024})
  ]),[true,false,false]);
  console.log('PASS failed oversized thumbnail does not fetch an original');

  const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await page.evaluate(()=>{
    pauseLiveDirectory();stopListingDirectorySize();
    view='photos';sortGroup='none';showAll=true;showThumbnails=false;
    rows=Array.from({length:20000},(_,i)=>({Kind:'image',Name:i+'.jpg',Path:path+'/'+i+'.jpg',Size:123}));
    total=rows.length;selection.clear();render();actions();
  });
  await settle();
  const {x,y,x2,y2,pitch,columns}=await page.evaluate(()=>{
    const boxes=selectionCards.map(c=>c.card.getBoundingClientRect());
    const a=boxes[0],b=boxes[1],columns=boxes.findIndex(r=>r.top>a.top+1);
    return {x:(a.right+b.left)/2,y:a.top+a.height/2,x2:b.left+b.width/2,y2:boxes[columns].top+a.height/2,
      pitch:boxes[columns].top-a.top,columns};
  });
  assert(columns>1);
  await page.mouse.move(x,y);await page.mouse.down();
  await page.mouse.move(x2,y2,{steps:4});
  await page.waitForSelector('.explorer-marquee');
  await page.evaluate(d=>scrollBy(0,d),pitch*300);await settle();
  await page.mouse.up();
  const picked=await page.evaluate(()=>rows.flatMap((item,i)=>selection.has(item.Path)?[i]:[]));
  assert.deepEqual(picked,Array.from({length:302},(_,i)=>i*columns+1));
  await page.keyboard.press('Escape');
  await page.locator('#entries').focus();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(()=>document.activeElement.closest('.entry').listingIndex),19999-columns);
  assert(await page.locator('#entries .entry').count()<200);
  console.log('PASS marquee through 302 rows and keyboard selection in 20,000 photos');

  // Many short groups and mixed item kinds, including tall and wide items.
  await page.evaluate(()=>{
    selection.clear();scrollTo(0,0);sortGroup='extension';
    rows=rows.slice(0,3000);
    for(const [i,item] of rows.entries()){
      const group=Math.floor(i/15);
      if(i%15===0){item.Dir=true;item.Kind='folder'}
      else if(i%15===1){item.Name=i+'.txt';item.Kind='text'}
      else item.Name=i+'.img'+group;
    }
    total=rows.length;render();actions();
  });
  for(const width of [1700,690,1200]){
    await page.setViewportSize({width,height:900});await settle();
    for(const part of [0,.65,.4,1]){
      await page.evaluate(part=>scrollTo(0,part*document.documentElement.scrollHeight),part);
      await settle();
      await page.evaluate(()=>{
        for(const {card} of selectionCards)if(card.explorerEntry.Kind==='image'){
          card.style.setProperty('--photo-aspect',card.listingIndex%2?'1.8':'.75');
          photoWall.measured(card,card.listingIndex%2?1.8:.75);
        }
        layoutExplorerPhotos(true);
      });
      await settle();
      const result=await page.evaluate(()=>{
        const boxes=[...$('entries').children].map(node=>node.getBoundingClientRect());
        const overlaps=boxes.some((b,i)=>boxes.slice(i+1).some(a=>a.left<b.right-1&&a.right>b.left+1&&a.top<b.bottom-1&&a.bottom>b.top+1));
        return {overlaps,count:boxes.length,heading:!!$('entries').querySelector('.photo-date-heading'),
          visible:boxes.some(b=>b.bottom>140&&b.top<innerHeight-70)};
      });
      assert(result.heading&&result.visible&&!result.overlaps&&result.count<250,JSON.stringify({width,part,result}));
    }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS grouped mixed photos across widths and large scroll jumps');
}).catch(e=>{console.error(e);process.exitCode=1});
