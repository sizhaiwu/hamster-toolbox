const assert=require('node:assert/strict');
const fs=require('node:fs');
const {setup,wait}=require('./explorer-check.cjs');
let command,controls,width=800;
const themes=[];
const t=setup(true,{prepare(w){
  controls=Object.assign(new w.EventTarget(),{
    visible:true,getTitlebarAreaRect:()=>({right:w.innerWidth-138,height:34})
  });
  Object.defineProperty(w.navigator,'windowControlsOverlay',{value:controls});
  w.matchMedia=query=>({matches:query==='(hover:hover) and (pointer:fine)'});
  w.ResizeObserver=class{observe(){}disconnect(){}unobserve(){}};
  const nav=w.document.querySelector('#app .sticky-navigation');
  nav.style.position='sticky';
  nav.getBoundingClientRect=()=>({width});
  w.hamsterDesktop={
    onChange(){},onCommand(fn){command=fn},settings:async()=>({}),
    captionTheme:async dark=>themes.push(dark)
  };
  w.eval(fs.readFileSync('web/desktop-experience.js','utf8'));
}});
(async()=>{
  const {w,d}=t,root=d.documentElement,tabs=d.querySelector('#app .tabs-row');
  const layout=()=>root.dataset.desktopCaption;
  await wait(()=>t.$('entries').children.length===1,'initial drive listing');
  assert.equal(layout(),'tabs');
  assert.equal(root.style.getPropertyValue('--caption-buttons'),'138px');
  assert.equal(root.style.getPropertyValue('--caption-height'),'34px');
  width=410;w.dispatchEvent(new w.Event('resize'));assert.equal(layout(),'bar');
  // In split mode only the controls below the tab strip become narrow.
  d.body.classList.add('explorer-split');
  tabs.getBoundingClientRect=()=>({width:1024});
  w.dispatchEvent(new w.Event('resize'));assert.equal(layout(),'tabs');
  d.body.classList.remove('explorer-split');
  w.dispatchEvent(new w.Event('resize'));assert.equal(layout(),'bar');
  width=800;controls.dispatchEvent(new w.Event('geometrychange'));assert.equal(layout(),'tabs');
  tabs.hidden=true;await wait(()=>layout()==='bar','hidden tabs');
  tabs.hidden=false;await wait(()=>layout()==='tabs','restored tabs');
  command({action:'window-fullscreen',full:true});assert.equal(layout(),undefined);
  command({action:'window-fullscreen',full:false});assert.equal(layout(),'tabs');
  root.dataset.uiTheme='dark';await wait(()=>themes.at(-1)===true,'dark native controls');
  root.dataset.uiTheme='light';await wait(()=>themes.at(-1)===false,'light native controls');
  const viewer=t.$('viewer');
  viewer.open=true;
  await wait(()=>themes.at(-1)===true,'native controls remain visible on the dark viewer strip');
  const header=viewer.querySelector('.viewer-header');
  const inside=()=>header.classList.contains('desktop-pointer-inside');
  const point=(target,type='pointermove',pointerType='mouse',buttons=0)=>{
    target.dispatchEvent(Object.assign(new w.MouseEvent(type,{bubbles:type==='pointermove',buttons}),{pointerType}));
  };
  viewer.dataset.kind='text';
  point(header,'pointerenter');assert.equal(inside(),false,'persistent text header keeps its usual drag behavior');
  for(const kind of ['image','video']){
    viewer.dataset.kind=kind;
    point(header,'pointerenter','touch');assert.equal(inside(),false);
    point(header,'pointerenter','mouse',1);assert.equal(inside(),false,'dragging media across the header');
    point(header,'pointerenter');assert.equal(inside(),true,'entering empty header space');
    point(header,'pointerleave');assert.equal(inside(),true,'native drag takeover must not cause flicker');
    point(t.$('viewerClose'));assert.equal(inside(),true,'moving to an action keeps the header open');
    point(t.$('viewerBody'));assert.equal(inside(),false,'returning to media resets the hot zone');
    point(header,'pointerenter');assert.equal(inside(),true);
    w.dispatchEvent(new w.Event('blur'));assert.equal(inside(),false);
  }
  point(header,'pointerenter');
  const count=themes.length;
  root.dataset.uiTheme='dark';await Promise.resolve();
  root.dataset.uiTheme='light';await Promise.resolve();
  controls.dispatchEvent(new w.Event('geometrychange'));
  assert.equal(themes.length,count,'theme changes under viewer and layout events do not repaint native controls');
  command({action:'window-fullscreen',full:true});
  assert.equal(inside(),false,'clear native drag state in fullscreen');
  point(header,'pointerenter');assert.equal(inside(),false,'no overlay in fullscreen');
  viewer.open=false;await Promise.resolve();
  assert.equal(themes.length,count,'hidden controls are not updated in fullscreen');
  command({action:'window-fullscreen',full:false});
  assert.equal(themes.at(-1),false,'restore current theme on leaving fullscreen');
  viewer.open=true;await wait(()=>themes.at(-1)===true,'open another preview');
  point(header,'pointerenter');assert.equal(inside(),true);
  viewer.open=false;viewer.dispatchEvent(new w.Event('close'));
  assert.equal(inside(),false,'a new preview must start with a live hot zone');
  await wait(()=>themes.at(-1)===false,'restore current theme on closing preview');
  controls.visible=false;controls.dispatchEvent(new w.Event('geometrychange'));
  assert.equal(layout(),undefined);
  assert.deepEqual(t.errors,[]);
  console.log('PASS Windows caption integration, native control space, theme, fallback and fullscreen');
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>t.w.close());
