const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');

async function checkTabOverflow(){
 const tabs=Array.from({length:6},(_,i)=>({id:'folder'+i,root:'',path:'E:\\folder'+i}));
 const workspace=JSON.stringify({version:1,tabs,active:tabs.at(-1).id});
 const {w,$,errors}=setup(true,{workspace});
 try{
  const strip=$('fileTabs'),prev=$('fileTabsPrev'),next=$('fileTabsNext');
  assert(prev&&next,'tab overflow controls exist');
  const active=()=>strip.querySelector('[aria-selected=true][role=tab]');
  // DOM rectangles are scaled, while scrollLeft and clientWidth use layout pixels.
  const tabWidth=120,zoom=.75,content=tabWidth*tabs.length;
  let width=content+80,left=0;
  Object.defineProperty(strip.parentElement,'clientWidth',{get:()=>width});
  Object.defineProperties(strip,{
   currentCSSZoom:{value:zoom},scrollWidth:{get:()=>content},
   clientWidth:{get:()=>width-(prev.hidden?0:32)-(next.hidden?0:32)},
   offsetWidth:{get:()=>strip.clientWidth},
   scrollLeft:{get:()=>left,set:value=>{
    left=Math.max(0,Math.min(content-strip.clientWidth,value));
    strip.dispatchEvent(new w.Event('scroll'));
   }}
  });
  strip.getBoundingClientRect=()=>new w.DOMRect(80,0,strip.clientWidth*zoom,30);
  const rect=w.HTMLElement.prototype.getBoundingClientRect;
  w.HTMLElement.prototype.getBoundingClientRect=function(){
   if(!this.matches('.browser-tab'))return rect.call(this);
   const index=[...strip.children].indexOf(this);
   return new w.DOMRect(80+(index*tabWidth-left)*zoom,0,tabWidth*zoom,30);
  };
  const frame=()=>new Promise(resolve=>w.requestAnimationFrame(resolve));
  const resize=async size=>{width=size;w.dispatchEvent(new w.Event('resize'));await frame();await frame()};
  const wheel=(deltaY,ctrlKey=false)=>!active().dispatchEvent(new w.WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY,ctrlKey}));
  await wait(()=>active()?.id===tabs.at(-1).id&&$('entries').childElementCount,'restore tabs');
  await frame();
  assert(prev.hidden&&next.hidden&&!wheel(60),'when tabs fit, leave vertical scrolling alone');
  await resize(300);
  assert(!prev.hidden&&!next.hidden,'narrow tab strip shows both arrows');
  assert(active().parentElement.getBoundingClientRect().right<=strip.getBoundingClientRect().right+1,'active tab remains visible under zoom');
  assert(!prev.disabled&&next.disabled,'rightmost position disables the forward arrow');
  const end=left;
  prev.click();await frame();
  assert(left<end,'previous arrow scrolls toward earlier tabs');
  const earlier=left;
  next.click();await frame();
  assert(left>earlier,'next arrow scrolls toward later tabs');
  assert.equal(active().id,tabs.at(-1).id,'scroll buttons do not activate another tab');
  const before=left;
  assert(wheel(-50)&&left<before,'vertical wheel scrolls horizontally');
  const after=left;
  assert(!wheel(-50,true)&&left===after,'Ctrl+wheel remains available for zoom');
  assert(wheel(40)&&left>after,'reverse wheel scrolls back');
  assert.equal(active().id,tabs.at(-1).id);
  $(tabs[0].id).click();
  await wait(()=>active().id===tabs[0].id&&left===0,'reveal earlier active tab under zoom');
  assert(prev.disabled&&!next.disabled,'leftmost position disables the back arrow');
  await resize(content+2);
  assert(prev.hidden&&next.hidden,'hide controls as soon as all tabs fit without arrows');
  assert.deepEqual(errors,[]);
 }finally{w.close()}
}
checkTabOverflow().then(()=>console.log('PASS: tab overflow controls, wheel, zoom and responsive sizing')).catch(error=>{console.error(error);process.exitCode=1});
