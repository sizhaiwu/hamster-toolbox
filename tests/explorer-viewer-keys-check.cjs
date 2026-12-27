'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {setup,wait,activateEntry}=require('./explorer-check.cjs');

async function viewer(t,mode){
 const local=mode!=='share';
 const f=setup(local,{extraEntries:['a.mp4','skip.txt','b.mp4','c.mp4'].map(Name=>({
   Name,Path:(local?'E:\\demo\\':'')+Name,Kind:Name.endsWith('.mp4')?'video':'text',Size:4096
 }))});
 const {d,w,$}=f;
 t.after(()=>w.close());
 await wait(()=>$('entries').children.length,'boot');
 if(local){
   $('location').value='E:\\demo';$('go').click();
   await wait(()=>$('heading').textContent==='demo'&&!$('newFolder').disabled,'demo');
 }
 if(mode==='standalone')w.toolboxDesktopMedia={standalone:true,beforeSwitch(){},installBookmark(){}};
 const open=name=>activateEntry([...$('entries').children].find(c=>c.explorerEntry.Name===name).querySelector('.entry-open'));
 const key=(key,target=d,options={})=>{
   const event=new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options});
   target.dispatchEvent(event);return event.defaultPrevented;
 };
 return {...f,open,key,title:()=>$('viewerTitle').textContent};
}

for(const mode of ['local','share','standalone'])test(mode+' preview uses either axis to browse images and videos',async t=>{
 const {$,d,open,title,key,errors}=await viewer(t,mode);
 for(const [first,second] of [['演示.jpg','第二张.png'],['a.mp4','b.mp4']]){
   open(first);
   assert.equal(title(),first);
   for(const [arrow,expected] of [['ArrowDown',second],['ArrowUp',first],['ArrowRight',second],['ArrowLeft',first]]){
     assert(key(arrow));assert.equal(title(),expected);
   }
   assert(!key('ArrowDown',d,{altKey:true}));assert(!key('ArrowDown',d,{isComposing:true}));
   const select=$(first.endsWith('mp4')?'videoSpeed':'imagePreviewMode');
   select.focus();assert(!key('ArrowDown'));assert.equal(title(),first);select.blur();
   const rail=$('viewerThumbnails');
   assert(key('ArrowDown',rail.firstElementChild));
   await wait(()=>d.activeElement===rail.children[1],'thumbnail focus follows selection');
   assert.equal(title(),second);
   if($('viewerQueue').hidden)$('viewerQueueToggle').click();
   const queue=$('viewerQueueItems');
   assert(key('ArrowLeft',queue.children[1]));
   await wait(()=>d.activeElement===queue.children[0],'queue focus follows selection');
   assert.equal(title(),first);
   $('viewerClose').click();
 }
 assert.deepEqual(errors,[]);
});

test('video seek and volume shortcuts do not navigate; native controls keep their arrows',async t=>{
 const {$,d,open,title,key,errors}=await viewer(t,'local');
 open('b.mp4');
 const media=$('viewerBody').querySelector('video');
 Object.defineProperty(media,'duration',{value:120,configurable:true});
 media.currentTime=20;media.volume=0.5;
 assert(key('l'));assert.equal(media.currentTime,25);
 assert(key('ArrowLeft',d,{shiftKey:true}));assert.equal(media.currentTime,24);
 assert(key('ArrowUp',d,{shiftKey:true}));assert.equal(media.volume,0.55);
 assert.equal(title(),'b.mp4');
 for(const node of [media,...$('viewerBody').querySelectorAll('input[type=range]')]){
   assert(!key('ArrowDown',node));assert.equal(title(),'b.mp4');
 }
 assert.deepEqual(errors,[]);
});

test('zoomed images pan vertically and return to navigation at fit',async t=>{
 const {$,w,open,title,key,errors}=await viewer(t,'local');
 open('演示.jpg');
 const img=$('viewerBody').querySelector('.image-stage>img'),stage=img.parentElement;
 Object.defineProperties(stage,{clientWidth:{value:600},clientHeight:{value:400}});
 Object.defineProperties(img,{naturalWidth:{value:1200},naturalHeight:{value:800}});
 img.dispatchEvent(new w.Event('load'));
 await wait(()=>img.style.visibility==='visible','image decoded');
 $('zoomActual').click();
 assert(key('ArrowDown'));assert.equal(title(),'演示.jpg');assert.match(img.style.transform,/translate\(0px,-60px\)/);
 $('zoomFit').click();
 assert(key('ArrowDown'));assert.equal(title(),'第二张.png');
 assert.deepEqual(errors,[]);
});

test('up and down browse videos across pages and skip pages without videos',async t=>{
 const gallery='E:\\gallery';
 const {d,w,$,errors}=setup(true,{listHook:({body})=>{
   if(body.Path!==gallery)return null;
   const Offset=body.Offset||0,Kind=Offset===200?'text':'video';
   const Name=Offset===200?'note.txt':Offset?'last.mp4':'first.mp4';
   return {ok:true,json:async()=>({Path:gallery,Total:450,Offset,Entries:[{Name,Path:gallery+'\\'+Name,Kind,Size:100}]})};
 }});
 t.after(()=>w.close());
 await wait(()=>$('entries').children.length,'boot');
 $('location').value=gallery;$('go').click();
 await wait(()=>$('heading').textContent==='gallery'&&!$('newFolder').disabled,'gallery');
 activateEntry(d.querySelector('.entry-open'));
 for(const [key,name] of [['ArrowDown','last.mp4'],['ArrowUp','first.mp4']]){
   d.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
   await wait(()=>$('viewerTitle').textContent===name,'cross-page '+key);
 }
 assert.deepEqual(errors,[]);
});
