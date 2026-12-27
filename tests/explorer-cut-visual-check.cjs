'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {setup,wait}=require('./explorer-check.cjs');

const source='E:\\source',target='E:\\target';
function finished(result){
 return {ok:true,body:new ReadableStream({start(controller){
   controller.enqueue(new TextEncoder().encode(JSON.stringify({Finished:true,...result})+'\n'));
   controller.close();
 }})};
}
async function fixture(t,transferHook){
 let revision=0;
 const ui=setup(true,{transferHook,listHook:({body})=>{
   if(!body.Path||body.DirectoriesOnly)return;
   const Entries=['Photos','image.jpg','document.txt'].map((Name,i)=>({
     Name,Path:body.Path+'\\'+Name,Dir:!i,Kind:['file','image','text'][i],Version:String(++revision),Size:i
   }));
   return {ok:true,json:async()=>({Path:body.Path,Parent:'',Entries,Total:Entries.length,Offset:0})};
 }});
 const {$,w,d,errors}=ui;
 t.after(()=>{w.close();assert.deepEqual(errors,[])});
 const go=async path=>{
   $('location').value=path;$('go').click();
   await wait(()=>$('entries').firstElementChild?.dataset.path===path+'\\Photos'&&!$('newFolder').disabled,'navigate');
 };
 const key=(key,ctrlKey=false)=>d.dispatchEvent(new w.KeyboardEvent('keydown',{key,ctrlKey,bubbles:true,cancelable:true}));
 const select=(index,ctrlKey=false)=>$('entries').children[index].querySelector('.entry-open').dispatchEvent(new w.MouseEvent('click',{ctrlKey,bubbles:true}));
 const marks=()=>[...$('entries').querySelectorAll('.clipboard-cut')].map(card=>{
   assert.equal(card.querySelectorAll('.entry-icon .entry-cut-mark [data-icon=cut]').length,1);
   assert.equal(card.querySelector('.entry-open').getAttribute('aria-describedby'),'clipboardStatus');
   return card.explorerEntry.Name;
 });
 await wait(()=>$('entries').children.length,'initial listing');await go(source);
 return {$,w,d,go,key,select,marks};
}

test('cut survives selection changes and source navigation, copy and Escape remove the marks',async t=>{
 const {$,d,go,key,select,marks}=await fixture(t);
 select(0);select(1,true);key('x',true);
 assert.deepEqual(marks(),['Photos','image.jpg']);
 assert.equal(d.querySelectorAll('.clipboard-cut.selected').length,2);
 select(2);assert.deepEqual(marks(),['Photos','image.jpg']);
 await go(target);assert.deepEqual(marks(),[],'same names elsewhere are not cut');
 await go(source);assert.deepEqual(marks(),['Photos','image.jpg']);
 select(1);$('copy').click();assert.deepEqual(marks(),[]);
 assert(!d.querySelector('.entry-open[aria-describedby=clipboardStatus]'));
 $('cut').click();assert.deepEqual(marks(),['image.jpg']);
 $('location').focus();key('Escape');assert.deepEqual(marks(),['image.jpg']);
 $('paste').focus();key('Escape');
 assert.deepEqual(marks(),[]);assert($('paste').disabled&&$('clipboardStatus').hidden);
});

test('a partial paste keeps the cut mark only on the skipped file, and a completed paste clears it',async t=>{
 let skip=true;
 const {$,go,key,select,marks}=await fixture(t,({body})=>finished(
   skip&&body.Path.endsWith('document.txt')?{Skipped:1,SkippedPaths:[body.Path]}:{TargetName:body.Path.split('\\').at(-1)}
 ));
 select(1);select(2,true);key('x',true);
 assert.deepEqual(marks(),['image.jpg','document.txt']);
 await go(target);$('paste').click();
 await wait(()=>$('clipboardStatus').textContent==='已剪切 1 项'&&!$('newFolder').disabled,'partial paste');
 await go(source);assert.deepEqual(marks(),['document.txt']);
 skip=false;await go(target);$('paste').click();
 await wait(()=>$('clipboardStatus').hidden&&!$('newFolder').disabled,'completed paste');
 await go(source);assert.deepEqual(marks(),[]);
});
