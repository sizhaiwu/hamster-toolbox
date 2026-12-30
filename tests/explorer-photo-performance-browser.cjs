// node tests/explorer-photo-performance-browser.cjs <toolbox executable> [chrome|firefox|webkit]
// Exercise the real list, dimensions and thumbnail endpoints in an isolated profile.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {runPaneTest,navigate}=require('./explorer-panes-browser.cjs');

const levels=[96,128,192,256,384,512];
const settle=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
function observe(page,errors){
  const requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.pathname.endsWith('/thumb'))requests.push({
      file:url.searchParams.get('path'),size:Number(url.searchParams.get('size'))
    });
  });
  return requests;
}

// Count cards that really intersect the usable viewport. Off-screen cards can
// have geometry without any of their expensive preview contents.
async function screen(page,{count,waiting=false,target}){
  const snapshot=await page.waitForFunction(({count,waiting,target})=>{
    const wall=document.querySelector('#entries.photos');
    const cards=wall?.querySelectorAll('.entry[data-kind=image]');
    if(!cards?.length||rows.length!==count)return;
    if(count>=120&&cards.length>=count/2)throw new Error('offscreen shells still mounted: '+cards.length);
    const top=Math.max(0,document.querySelector('.toolbar').getBoundingClientRect().bottom);
    const bottom=Math.min(innerHeight,document.querySelector('.explorer-footer').getBoundingClientRect().top);
    const visible=[];
    for(const card of cards){
      const box=card.getBoundingClientRect();
      if(box.bottom<=top||box.top>=bottom||box.width<1||box.height<1)continue;
      const slot=card.querySelector('.entry-icon'),img=slot?.querySelector('img');
      if(!card.querySelector('.entry-title')||!slot?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return;
      if(!waiting&&(!img?.complete||!img.naturalWidth||img.dataset.original))return;
      visible.push(card.dataset.path);
    }
    if(!visible.length||(target&&!visible.includes(target)))return;
    const mounted=Math.max(wall.querySelectorAll('.entry-title').length,wall.querySelectorAll('.entry-icon img').length);
    return {visible,mounted,scroll:scrollY};
  },{count,waiting,target});
  const value=await snapshot.jsonValue();
  await snapshot.dispose();
  return value;
}

async function album(page,dir,files,requests){
  const count=files.length;
  let resume;
  const firstLoad=new Promise(resolve=>{resume=resolve});
  const pattern='**/thumb?*';
  await page.route(pattern,async route=>{await firstLoad;await route.continue()});
  const jump=top=>page.evaluate(y=>window.scrollTo({top:y,behavior:'instant'}),top);
  try{
    await Promise.all([page.waitForRequest(pattern),navigate(page,dir,path.basename(files[0]))]);
    const first=await screen(page,{count,waiting:true,target:files[0]});
    assert(!await page.isVisible('.explorer-footer .pagination'));
    assert(first.mounted<count/2,'avoid building preview content for the entire album');
    const initial=requests.filter(r=>files.includes(r.file));
    assert(initial.length<count/4,'do not queue the entire directory');
    assert(first.visible.includes(initial[0].file),'first thumbnail belongs to the initial viewport');

    // Jump past the prefetch area with all original requests still delayed.
    const cut=requests.length;
    await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight/2,behavior:'instant'}));
    const middle=await screen(page,{count,waiting:true});
    assert(middle.scroll>5000&&!middle.visible.some(file=>first.visible.includes(file)));
    resume();
    const loaded=await screen(page,{count});
    const burst=requests.slice(cut,cut+8);
    assert(burst.some(r=>loaded.visible.includes(r.file)),'fresh viewport precedes distant prefetch');
    assert(loaded.mounted<count/2,'discard distant preview content on scroll');
    console.log('PASS '+count+' photos, '+loaded.visible.length+' visible, '+loaded.mounted+' mounted. New viewport served after jump');

    const before=requests.length;
    await jump(loaded.scroll+1800);
    await screen(page,{count});
    await jump(loaded.scroll);
    await screen(page,{count,target:loaded.visible[0]});
    assert(!requests.slice(before).some(r=>loaded.visible.includes(r.file)),'recently shown previews should be reused');
    console.log('PASS scroll forward and back without re-requesting displayed thumbnails');
  }finally{
    resume();
    await page.unrouteAll({behavior:'wait'});
  }

  await jump(0);
  await screen(page,{count,target:files[0]});
  // Keep Chromium's own cache disabled while testing the app's clear button.
  await page.route(pattern,route=>route.continue());
  await jump(4500);
  await screen(page,{count});
  await page.click('#openGeneralSettings');
  await page.click('#generalTabPerformance');
  const cleared=page.waitForResponse(res=>new URL(res.url()).pathname.endsWith('/cache-clear')&&res.ok());
  await page.click('#clearThumbnailCache');
  await cleared;
  await page.waitForSelector('#clearThumbnailCache:enabled');
  await page.click('#closeGeneralSettings');
  const subsequent=requests.length;
  await jump(0);
  await screen(page,{count,target:files[0]});
  assert(requests.slice(subsequent).some(r=>r.file===files[0]),'clear both the server and detached image cache');
  await page.unrouteAll({behavior:'wait'});
  console.log('PASS clearing thumbnails in settings releases previously viewed tiles');
  const cards=page.locator('#entries.photos .entry');
  const selected=()=>page.locator('#entries .entry.selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.path));
  await cards.first().locator('.entry-open').click();
  await page.keyboard.press('Control+a');
  const all=await page.evaluate(()=>[...selection]);
  assert.equal(all.length,count,'select all includes off-screen files');
  assert(all.every((file,index)=>file===files[index]));
  assert((await page.textContent('#summary')).includes('已选 '+count));
  await page.keyboard.press('Escape');
  await cards.first().locator('.entry-open').click();
  for(const [key,file] of [['End',files.at(-1)],['Home',files[0]],['ArrowRight',files[1]]]){
    await page.keyboard.press(key);
    await screen(page,{count,target:file});
    assert.deepEqual(await selected(),[file],key+' selection');
    assert.equal(await page.evaluate(()=>document.activeElement.closest('.entry')?.dataset.path),file);
  }
  await page.keyboard.press('Escape');
  await settle(page);
  const a=await cards.first().boundingBox(),b=await cards.nth(1).boundingBox();
  await page.mouse.move(a.x-2,a.y+8);
  await page.mouse.down();
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:5});
  await page.mouse.up();
  assert.deepEqual(await selected(),files.slice(0,2),'marquee in a remounted row');
  await page.click('.layout-shortcut[data-layout=list]');
  await page.waitForSelector('#entries.list .entry-open');
  assert.equal(await page.evaluate(()=>rows.length),count);
  assert(await page.locator('#entries.list .entry-title').count()<count/2);
  assert.deepEqual(await selected(),files.slice(0,2));
  console.log('PASS select all, End/Home, arrows, marquee and switching back to list');
}

async function tiers(page,dir,portrait,requests,errors){
  const file=path.join(dir,'Sample.jpg');
  await navigate(page,dir,path.basename(file));
  const scale=async value=>{
    await page.click('#openGeneralSettings');
    await page.click('#generalTabAppearance');
    await page.selectOption('#option-scale',String(value));
    await page.click('#closeGeneralSettings');
  };
  const tile=value=>page.locator('#tileSize').evaluate((input,value)=>{
    input.value=value;
    for(const event of ['input','change'])input.dispatchEvent(new Event(event,{bubbles:true}));
  },value);
  async function size(client,log,expected,target=file){
    await screen(client,{count:1,target});
    await client.waitForFunction(n=>{
      const img=document.querySelector('#entries.photos .entry-icon img');
      return img&&Math.max(img.naturalWidth,img.naturalHeight)===n;
    },expected);
    const pixels=await client.locator('#entries.photos .entry-icon').evaluate(node=>{
      const {width,height}=node.getBoundingClientRect();
      return Math.max(width,height)*devicePixelRatio;
    });
    assert.equal(levels.find(n=>n>=pixels)||512,expected,'physical display size '+pixels);
    assert(log.some(r=>r.file===target&&r.size===expected),'request size='+expected);
  }
  await scale(90);
  await tile(140);
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await size(page,requests,96);
  await page.setViewportSize({width:1700,height:900});
  await size(page,requests,128);
  await tile(180);
  await scale(100);
  await size(page,requests,192);
  const retina=await page.context().browser().newPage({deviceScaleFactor:2,viewport:page.viewportSize(),
    locale:'zh-CN',storageState:await page.context().storageState()});
  try{
    const log=observe(retina,errors);
    retina.setDefaultTimeout(10000);
    await retina.goto(page.url());
    await retina.waitForSelector('#entries .entry');
    if(await retina.inputValue('#location')!==dir)await navigate(retina,dir,path.basename(file));
    await size(retina,log,384);
  }finally{await retina.close()}
  await scale(125);
  await size(page,requests,256);
  await tile(260);
  await size(page,requests,384);
  await tile(420);
  await size(page,requests,512);
  // Same filename in another folder, but a tall original. Its height, not
  // the fixed column width, determines how many physical pixels are needed.
  await scale(100);
  await navigate(page,portrait,path.basename(file));
  await tile(180);
  await size(page,requests,384,path.join(portrait,path.basename(file)));
  assert(await page.locator('#entries.photos .entry-icon img').evaluate(img=>img.naturalHeight===2*img.naturalWidth));
  console.log('PASS six sizes, mobile and desktop, 90–125% zoom, 2× screen, maximum cap and portrait long edge');
}

async function check(page,root){
  const errors=[],requests=observe(page,errors);
  const image=async height=>Buffer.from(await page.evaluate(height=>{
    const canvas=document.createElement('canvas');
    canvas.width=640;canvas.height=height;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#31789a';ctx.fillRect(0,0,640,height);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  },height),'base64');
  const dir=path.join(root,'Album'),small=path.join(root,'Sizes'),portrait=path.join(root,'Tall');
  const square=await image(640);
  await fs.mkdir(dir);await fs.mkdir(small);await fs.mkdir(portrait);
  await fs.writeFile(path.join(small,'Sample.jpg'),square);
  await fs.writeFile(path.join(portrait,'Sample.jpg'),await image(1280));
  const files=Array.from({length:1027},(_,i)=>path.join(dir,'Still-'+String(i+1).padStart(4,'0')+'.jpg'));
  for(let i=0;i<files.length;i+=32)await Promise.all(files.slice(i,i+32).map(file=>fs.writeFile(file,square)));
  await page.waitForSelector('#entries .entry');
  await page.click('#openGeneralSettings');
  await page.click('#generalTabBrowse');
  await page.check('#autoPhotoFolders');
  await page.waitForSelector('#autoPhotoFolders:enabled');
  await page.uncheck('#option-pagination');
  await page.waitForSelector('#option-pagination:enabled');
  await page.click('#closeGeneralSettings');
  await album(page,dir,files,requests);
  await tiers(page,small,portrait,requests,errors);
  assert.deepEqual(errors,[]);
}

runPaneTest(check,{ignoreDefaultArgs:['--hide-scrollbars']}).catch(error=>{console.error(error);process.exitCode=1});
