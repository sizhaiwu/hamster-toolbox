const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const response=data=>({ok:true,json:async()=>data});
const fields=t=>Object.fromEntries([...t.$('detailsFields').querySelectorAll('dt')].map(dt=>[dt.textContent,dt.nextElementSibling.textContent]));
const click=(t,index)=>t.d.querySelectorAll('#entries .entry-open')[index].click();
async function ready(t,local){
 await wait(()=>t.$('entries').children.length,'initial listing');
 if(local){
  t.$('location').value='E:\\demo';t.$('go').click();
  await wait(()=>!t.$('newFolder').disabled,'directory');
 }
 t.$('detailsToggle').click();
}
(async()=>{
 const manual=setup(true,{
   directorySizeHook:()=>response({Files:1234,Directories:20,Skipped:1,Size:8000,Complete:false})
 });
 try{
   await ready(manual,true);
   click(manual,0);
   const count=()=>manual.$('detailsFileTotal');
   assert.equal(count().querySelector('button').textContent,'计算');
   assert(!manual.calls.some(c=>c.route==='properties-size'),'manual scan stays opt-in');
   count().querySelector('button').click();
   await wait(()=>count().textContent.includes('至少 1,234 个文件'),'incomplete recursive total');
   assert.equal(count().querySelector('button').textContent,'重试');
   click(manual,1);assert(!count(),'folder counts are cleared on file selection');
 }finally{manual.w.close()}
 let release,firstSignal,secondSignal;
 const t=setup(true,{
  extraEntries:[{Name:'sample.mp4',Path:'E:\\demo\\sample.mp4',Kind:'video',Size:2000},{Name:'share.jpg',Path:'E:\\demo\\share.jpg',Kind:'image',Network:true,Size:1320}],
  propertiesHook({body,signal}){
   assert.equal(body.Version,'fixture-version');
   if(body.Path.endsWith('演示.jpg')){
    firstSignal=signal;
    return new Promise(resolve=>release=()=>resolve(response({Width:2,Height:1,ImageFormat:'gif'})));
   }
   if(body.Path.endsWith('第二张.png'))return response({Width:2098,Height:2798,ImageFormat:'png',Created:'2026-12-23T16:42:00Z',Modified:'2026-12-24T12:46:00Z'});
   if(body.Path.endsWith('sample.mp4'))return response({Width:1920,Height:1080,Duration:288,VideoCodec:'h264',AudioCodec:'aac',Container:'mp4'});
   if(body.Path.endsWith('sample.txt')){
    secondSignal=signal;
    return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(response({Created:'2026-12-23T12:00:00Z'}))));
   }
   return {ok:false,status:403,text:async()=>'Denied'};
  }
 });
 try{
  await ready(t,true);
  const reads=()=>t.calls.filter(c=>c.route==='properties');
  assert.equal(reads().length,0);
  click(t,1);await wait(()=>release,'first image request');
  click(t,2);
  assert(firstSignal.aborted,'abort metadata on selection change');
  assert.equal(fields(t).类型,'PNG 文件');
  await wait(()=>fields(t).图片编码==='PNG','image metadata');
  release();await delay(10);
  assert.equal(fields(t).分辨率,'2098 × 2798 像素','late response cannot overwrite current selection');
  assert.match(fields(t).创建时间,/2026/);assert.match(fields(t).修改时间,/2026/);
  assert.match(t.$('detailsPreview').querySelector('img').src,/\/thumb\?/);
  t.$('detailsPreview').querySelector('img').dispatchEvent(new t.w.Event('error'));
  assert(!t.$('detailsPreview').querySelector('img'),'no full-size file fallback');
  assert(t.$('detailsPreview').querySelector('svg'));
  t.$('detailsInfo').open=false;click(t,4);await delay(180);
  assert.equal(reads().length,2,'no property probes while collapsed');
  t.$('detailsInfo').open=true;
  await wait(()=>fields(t).视频编码,'video metadata');
  assert.equal(fields(t).分辨率,'1920 × 1080 像素');
  assert.equal(fields(t).时长,'04:48');
  assert.equal(fields(t).视频编码,'h264');assert.equal(fields(t).音频编码,'aac');assert.equal(fields(t).封装格式,'mp4');
  click(t,1);click(t,0);await delay(180);
  assert.equal(reads().length,4,'fast selection changes are coalesced');
  assert.equal(fields(t).类型,'文件夹','basic data survives a failed request');
  assert(!fields(t).时长&&!fields(t).视频编码&&!fields(t).分辨率);
  t.$('option-network').click();click(t,5);await delay(180);
  assert.equal(reads().length,4,'network thumbnail preference blocks automatic media probes');
  assert(!t.$('detailsPreview').querySelector('img'));
  click(t,3);await wait(()=>secondSignal,'pending text metadata');
  t.$('detailsClose').click();assert(secondSignal.aborted);
  assert.equal(t.$('detailsFields').childElementCount,0);assert(!t.$('detailsFields').hasAttribute('aria-busy'));
  await wait(()=>t.calls.some(c=>c.route==='preferences'&&c.body.detailsPane===false),'pane closed');
  assert.deepEqual(t.errors,[]);
 }finally{t.w.close()}
 let copied;
 const guest=setup(false,{propertiesHook({url,body}){
  assert.equal(url.searchParams.get('root'),'share-id');
  assert.equal(body.Path,'演示.jpg');
  return response({Path:'E:\\private\\演示.jpg',Width:50,Height:20});
 }});
 try{
  Object.defineProperty(guest.w.navigator,'clipboard',{value:{writeText:async path=>{copied=path}}});
  await ready(guest,false);click(guest,1);
  await wait(()=>fields(guest).分辨率,'shared image');
  assert.equal(fields(guest).位置,'演示.jpg');
  assert.equal(guest.$('detailsCopy').title,'复制共享内路径');
  guest.$('detailsCopy').click();await wait(()=>guest.$('notice').textContent.includes('已复制'),'copied');assert.equal(copied,'演示.jpg');
  assert.equal(new URL(guest.$('detailsPreview').querySelector('img').src).searchParams.get('root'),'share-id');
  assert.deepEqual(guest.errors,[]);
 }finally{guest.w.close()}
 console.log('PASS Explorer details: scoped metadata, thumbnail fallback, media fields, collapse, cancellation and stale response protection');
})().catch(error=>{console.error(error);process.exitCode=1});
