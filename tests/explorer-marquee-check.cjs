const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');

function marqueeInput({d,w},entries){
  const box=(element,x,y,width,height)=>{
   element.getBoundingClientRect=()=>new w.DOMRect(x,y,width,height);
   Object.defineProperties(element,{clientHeight:{value:height,configurable:true},clientWidth:{value:width,configurable:true}});
  };
  const marquee=()=>d.querySelector('.explorer-marquee:not([hidden])');
  const fire=(type,x,y,options={},target=entries)=>{
   const event=new w.PointerEvent(type,{bubbles:true,cancelable:true,pointerType:'mouse',isPrimary:true,pointerId:1,
    button:0,buttons:type==='pointerup'?0:1,clientX:x,clientY:y,...options});
   target.dispatchEvent(event);
   return event;
  };
  const frame=()=>new Promise(resolve=>w.requestAnimationFrame(resolve));
  const drag=async(x1,y1,x2,y2,options={})=>{
   fire('pointerdown',x1,y1,options);
   fire('pointermove',x2,y2,options);
   await frame();
   assert(marquee(),'show rectangle while dragging');
   fire('pointerup',x2,y2,options);
   await frame();
   assert(!marquee(),'release removes rectangle');
  };
  return {box,marquee,fire,frame,drag};
}

async function checkMarquee(){
 const t=setup(true,{windowsShell:true,listHook:({body})=>{
  if(body.Search!=='jpg')return;
  const filtered=t.entries.filter(item=>item.Name.endsWith('.jpg'));
  return {ok:true,status:200,json:async()=>({Path:body.Path,Parent:'',Entries:filtered,Total:filtered.length,Offset:0})};
 }}),{$,d,w}=t;
 try{
  await wait(()=>$('entries').children.length,'initial listing');
  $('location').value='E:\\demo';$('go').click();
  await wait(()=>!$('newFolder').disabled&&d.querySelectorAll('.entry').length===4,'writable folder');
  const entries=$('entries'),cards=[...entries.querySelectorAll('.entry')];
  const {box,marquee,fire,frame,drag}=marqueeInput(t,entries);
  box($('listingScroll'),100,100,460,360);box(entries,100,100,460,360);
  cards.forEach((el,i)=>box(el,120+i%2*130,120+Math.floor(i/2)*100,100,60));
  const picked=()=>cards.flatMap((card,i)=>card.classList.contains('selected')?[i]:[]);
  fire('pointerdown',110,110);fire('pointermove',112,111);await frame();
  assert(!marquee(),'small pointer jitter remains an ordinary click');
  fire('pointerup',112,111);
  await drag(110,110,360,190);assert.deepEqual(picked(),[0,1]);
  await drag(360,290,240,110,{ctrlKey:true});
  assert.deepEqual(picked(),[0,3],'reverse drag toggles the intersected column');
  await drag(110,200,225,290,{shiftKey:true});
  assert.deepEqual(picked(),[0,2,3],'Shift adds to the previous selection');
  for(const cancel of ['pointercancel','Escape']){
   fire('pointerdown',110,110);fire('pointermove',355,290);await frame();
   assert(marquee());
   if(cancel==='Escape')d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
   else fire(cancel,355,290);
   fire('pointermove',130,130);fire('pointerup',130,130);await frame();
   assert(!marquee(),cancel+' removes rectangle');
   assert.deepEqual(picked(),[0,2,3],cancel+' restores original selection');
  }
  for(const options of [{pointerType:'touch'},{button:2,buttons:2}]){
   fire('pointerdown',110,110,options);fire('pointermove',360,290,options);await frame();
   assert(!marquee(),'touch scrolling and secondary button are not marquee gestures');
   fire('pointerup',360,290,{...options,buttons:0});
  }
  const handle=cards[2].querySelector('.entry-open');
  assert(!fire('pointerdown',160,245,{},handle).defaultPrevented,'selected files remain draggable');
  const data={types:[],setData(type){this.types.push(type)},files:[],items:[]};
  const event=new w.MouseEvent('dragstart',{bubbles:true,cancelable:true});
  Object.defineProperty(event,'dataTransfer',{value:data});
  handle.dispatchEvent(event);
  assert(data.types.length&&!marquee(),'file drag uses existing transfer handling');
  handle.dispatchEvent(new w.Event('dragend',{bubbles:true}));
  fire('pointerup',160,245,{},handle);
  fire('pointerdown',110,110);fire('pointermove',355,290);await frame();
  assert(marquee());
  const deltaY=Number($('tileSize').value)<420?-100:100;
  entries.dispatchEvent(new w.WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:true,deltaY}));
  assert(!marquee(),'tile resizing cancels stale folder hit testing');
  fire('pointerup',355,290);
  assert.deepEqual(picked(),[0,2,3]);
  d.querySelector('.layout-shortcut[data-layout=list]').click();
  await wait(()=>entries.classList.contains('list'),'list layout');
  const list=[...entries.querySelectorAll('.entry')];
  list.forEach((el,i)=>box(el,110,120+60*i,420,50));
  const blank=list[1].querySelector('.entry-open');
  assert(!list[1].classList.contains('selected'));
  fire('pointerdown',495,205,{},blank);fire('pointermove',440,275);await frame();
  assert(marquee(),'unused part of list row starts a rectangle');
  fire('pointerup',440,275);
  blank.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,detail:1}));
  assert.deepEqual(list.map(el=>el.classList.contains('selected')),[false,true,true,false],'post-drag click preserves selection');
  entries.dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:390,clientY:310}));
  assert(!$('contextMenu').hidden,'blank-space menu remains available');
  d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  list[3].querySelector('.entry-open').click();
  $('search').focus();
  fire('pointerdown',105,110);fire('pointermove',500,360);await frame();
  assert(marquee());
  $('search').value='jpg';$('search').dispatchEvent(new w.Event('input'));
  await wait(()=>!$('newFolder').disabled&&entries.querySelectorAll('.entry').length===1,'search during folder drag');
  assert(!marquee(),'search cancels the folder rectangle');
  fire('pointerup',500,360);await frame();
  assert(!entries.querySelector('.entry.selected')&&$('remove').disabled,'filtered-out files are no longer selected');
  box(entries.querySelector('.entry'),120,120,100,60);
  fire('pointerdown',105,110);fire('pointermove',230,190);await frame();
  assert(marquee()&&entries.querySelector('.entry.selected'));
  $('recycleBin').click();
  await wait(()=>!$('recyclePage').hidden&&!$('recycleRefresh').disabled,'switch to recycle tab during drag');
  assert(!marquee(),'a folder rectangle cannot leak into the recycle tab');
  fire('pointerup',230,190);await frame();
  d.querySelector('#fileTabs .browser-tab:not(.bin-tab) [role=tab]').click();
  await wait(()=>$('recyclePage').hidden&&!$('newFolder').disabled&&entries.querySelectorAll('.entry').length===1,'return to filtered folder');
  assert(!entries.querySelector('.entry.selected')&&$('remove').disabled,'tab history excludes unfinished drag selection');
  assert.deepEqual(t.errors,[]);
 }finally{w.close()}
}

async function checkRecycleMarquee(){
 const bin=Array.from({length:4},(_,i)=>({
  Name:'report.txt',Location:'C:\\folder'+i,Key:'report-'+i,DeletedAt:4-i,Bytes:(i+1)*1024
 }));
 const t=setup(true,{windowsShell:true,bin}),{$,d,w}=t;
 try{
  await wait(()=>$('entries').children.length,'initial listing');
  $('recycleBin').click();
  const page=$('recyclePage'),list=$('recycleList'),rows=()=>[...list.querySelectorAll('.bin-row')];
  await wait(()=>rows().length===4&&!$('recycleRefresh').disabled,'recycle listing');
  const {box,marquee,fire,frame,drag}=marqueeInput(t,list);
  const picked=()=>rows().flatMap((row,i)=>row.getAttribute('aria-selected')==='true'?[i]:[]);
  const grid=()=>rows().forEach((row,i)=>box(row,120+i%2*130,120+Math.floor(i/2)*100,100,60));
  box(page,100,50,460,410);box(page.querySelector('.bin-bar'),100,50,460,50);box(list,100,100,460,360);
  rows().forEach((row,i)=>box(row,110,120+60*i,420,50));
  assert($('restoreSelected').disabled&&$('deleteRecycled').disabled);
  const blank=rows()[1].querySelector('.bin-file');
  fire('pointerdown',490,200,{},blank);fire('pointermove',390,275);await frame();
  assert(marquee(),'details row whitespace starts recycle selection');
  assert.deepEqual(picked(),[1,2],'same-name entries are selected independently');
  fire('pointerup',390,275);
  blank.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,detail:1}));
  assert.deepEqual(picked(),[1,2],'release click does not replace the selection');
  assert(!$('restoreSelected').disabled&&!$('deleteRecycled').disabled);
  assert.match($('recycleStatus').textContent,/已选 2 项 · 5(?:\.0+)? KiB/);
  assert.equal(d.activeElement,rows()[2],'last selected item receives focus');
  $('recycleIcons').click();
  assert(list.classList.contains('bin-icons'));
  grid();
  await drag(360,190,110,140,{ctrlKey:true});
  assert.deepEqual(picked(),[0,2],'Ctrl toggles icons across the previous details selection');
  await drag(240,200,360,290,{shiftKey:true});
  assert.deepEqual(picked(),[0,2,3],'Shift adds recycle icons');
  fire('pointerdown',110,110);fire('pointermove',355,290);await frame();
  assert.deepEqual(picked(),[0,1,2,3]);
  d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  fire('pointerup',355,290);await frame();
  assert(!marquee()&&!page.hidden);
  assert.deepEqual(picked(),[0,2,3],'Escape restores prior recycle selection without leaving the tab');
  fire('pointerdown',110,110);fire('pointermove',355,290);await frame();
  list.dispatchEvent(new w.WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:true,deltaY:-1}));
  assert(!marquee(),'changing icon size cancels stale hit testing');
  fire('pointerup',355,290);await frame();
  assert.deepEqual(picked(),[0,2,3]);
  $('recycleSearch').focus();
  fire('pointerdown',110,110);fire('pointermove',355,290);await frame();
  assert(marquee(),'a search input may retain focus during a drag');
  $('recycleSearch').value='folder1';$('recycleSearch').dispatchEvent(new w.Event('input'));
  assert(!marquee()&&rows().length===1,'filter change cancels an active rectangle');
  fire('pointerup',355,290);await frame();
  assert($('restoreSelected').disabled&&$('deleteRecycled').disabled,'filter change clears hidden selections');
  $('recycleSearch').value='';$('recycleSearch').dispatchEvent(new w.Event('input'));
  assert.deepEqual(picked(),[],'clearing filter does not resurrect selections');
  grid();
  rows()[0].click();assert.deepEqual(picked(),[0]);
  await drag(420,320,510,410);
  assert.deepEqual(picked(),[]);
  assert($('restoreSelected').disabled&&$('deleteRecycled').disabled);
  rows()[0].click();
  fire('pointerdown',110,110);fire('pointermove',355,290);await frame();
  assert.deepEqual(picked(),[0,1,2,3]);
  bin.shift(); // The previously selected entry disappeared outside the toolbox.
  d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'F5',bubbles:true,cancelable:true}));
  await wait(()=>rows().length===3&&!$('recycleRefresh').disabled,'refresh while dragging');
  fire('pointerup',355,290);await frame();
  assert(!marquee());
  assert.deepEqual(picked(),[],'refresh cancels pending selection changes');
  assert($('restoreSelected').disabled&&$('deleteRecycled').disabled,'removed entries cannot remain actionable');
  assert.deepEqual(t.errors,[]);
 }finally{w.close()}
}
checkMarquee().then(checkRecycleMarquee).then(()=>console.log('PASS: folder and Recycle Bin drag selection, modifier keys, cancellation, file drag and context menu')).catch(error=>{console.error(error);process.exitCode=1});
