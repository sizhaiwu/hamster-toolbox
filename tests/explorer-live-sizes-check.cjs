'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {setup,wait}=require('./explorer-check.cjs');
const folder='E:\\fixture';
const reply=data=>({ok:true,json:async()=>data});
const entry=(Name,Dir=false)=>({Name,Path:folder+'\\'+Name,Dir,Kind:Dir?'file':'archive',Size:0,Modified:'2026-12-27T11:00:00Z'});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('offscreen selection totals use bounded batches, retry only unfinished rows and abort on deselect',async t=>{
 const files=Array.from({length:40},(_,i)=>({...entry('dir'+i,true),Version:'version'+i}));
 const scans=[];
 class HiddenObserver {observe(){}unobserve(){}disconnect(){}}
 const {w,d,$,errors}=setup(true,{IntersectionObserver:HiddenObserver,
   requestHook:({route,body})=>{
     if(route==='list'&&body.Path===folder&&!body.DirectoriesOnly)return reply({Path:folder,Offset:0,Total:files.length,Entries:files});
   },
   directorySizeHook:({body,signal})=>new Promise(resolve=>{
     const result={Size:1024,Complete:true,Files:1,Directories:0,Skipped:0};
     scans.push({body,signal,finish:n=>resolve(reply({...result,More:(body.More||[]).slice(0,n).map(()=>result)}))});
   })});
 t.after(()=>w.close());
 Object.defineProperty(d,'hidden',{value:false,configurable:true});
 await wait(()=>$('entries').children.length,'home');
 $('location').value=folder;$('go').click();
 await wait(()=>$('entries').querySelectorAll('.entry').length===files.length&&!$('newFolder').disabled,'listing');
 $('selectMode').click();$('selectAll').click();
 await wait(()=>scans.length===1,'first batch');
 assert.equal(scans[0].body.More.length,15);
 $('clearSelection').click();
 assert(scans[0].signal.aborted);
 scans[0].finish();
 $('selectAll').click();
 await wait(()=>scans.length===2,'restart selection');
 assert.equal(scans[1].body.Path,files[0].Path);
 scans[1].finish(2);
 await wait(()=>scans.length===3,'retry unfinished suffix');
 assert.equal(scans[2].body.Path,files[3].Path);
 assert.match($('summary').textContent,/至少 3.00 KiB/);
 scans[2].finish();
 await wait(()=>scans.length===4,'next batch');
 scans[3].finish();
 await wait(()=>scans.length===5,'last batch');
 scans[4].finish();
 await wait(()=>$('summary').textContent.endsWith('40.00 KiB'),'total of selected folders');
 assert(!$('summary').textContent.includes('至少'));
 assert.deepEqual(errors,[]);
});

async function fixture(t,preferences={},...extras){
 const files=[entry('A',true),entry('B',true),entry('active.7z'),...extras],scans=[],lists=[];
 const sizeObservers=new WeakMap();
 let notify;
 class Observer {
   constructor(cb){this.cb=cb;this.nodes=new Set()}
   observe(target){
     this.nodes.add(target);
     // Only the directory size cells are visible in these fixtures.
     if(target.classList.contains('entry-meta'))queueMicrotask(()=>{
       if(!this.nodes.has(target)||!target.isConnected)return;
       sizeObservers.set(target,this);
       this.cb([{target,isIntersecting:true}]);
     });
   }
   unobserve(target){this.nodes.delete(target)}
   disconnect(){this.nodes.clear()}
 }
 const f=setup(true,{IntersectionObserver:Observer,preferencesStore:{value:preferences},requestHook:({route,body,signal})=>{
   if(route==='directory-watch')return new Promise(resolve=>{
     const fire=()=>{notify=null;resolve(reply({Changed:true}))};
     notify=fire;
     signal.addEventListener('abort',()=>{if(notify===fire)notify=null;resolve(reply({Changed:false}))},{once:true});
   });
   if(route==='list'&&body.Path===folder&&!body.DirectoriesOnly){
     lists.push(body);
     // A busy server can omit FolderSize even for an unchanged directory.
     // Each listing still issues fresh version handles for future writes.
     return reply({Path:folder,Offset:0,Total:files.length,WatchStamp:'watch'+lists.length,
       Entries:files.map(item=>({...item,Version:item.Name+'-'+lists.length}))});
   }
 },directorySizeHook:({body,signal})=>new Promise(resolve=>{
   scans.push({body,signal,finish:Size=>resolve(reply({Size,Files:1,Directories:0,Complete:true}))});
 })});
 const {w,d,$}=f;
 t.after(()=>w.close());
 Object.defineProperty(d,'hidden',{value:false,configurable:true});
 const cards=()=>[...$('entries').querySelectorAll(':scope > .entry')];
 const card=name=>cards().find(el=>el.explorerEntry.Name===name);
 const size=name=>card(name)?.querySelector('.entry-meta')?.textContent;
 function setVisible(name,isIntersecting){
   const target=card(name).querySelector('.entry-meta'),observer=sizeObservers.get(target);
   assert(observer?.nodes.has(target),'expected observed size cell for '+name);
   observer.cb([{target,isIntersecting}]);
 }
 async function change(){
   const before=lists.length;
   await wait(()=>notify,'watch armed');
   notify();
   await wait(()=>lists.length>before&&notify,'watch reconciled',3000);
   assert(lists.at(-1).Force,'a live read must not reuse old file metadata');
   assert(lists.at(-1).ReuseFolderSizes,'a live read can reuse validated folder totals');
 }
 await wait(()=>cards().length,'home');
 $('location').value=folder;$('go').click();
 await wait(()=>notify&&!$('newFolder').disabled,'watching folder');
 await wait(()=>scans.length===1,'first visible size');
 assert.equal(scans[0].body.Path,files[0].Path);
 scans[0].finish(1024);
 await wait(()=>size('A')==='1.00 KiB'&&scans.length===2,'one measured, one in progress');
 assert.equal(scans[1].body.Path,files[1].Path);
 return {...f,files,scans,lists,cards,card,size,change,setVisible};
}

test('watch follows visible automatic folders without refreshing the listing on scroll',async t=>{
 const manual={...entry('manual',true),ManualSize:true};
 const {calls,lists,scans,size,setVisible,errors}=await fixture(t,{},manual);
 const watches=()=>calls.filter(c=>c.route==='directory-watch');
 const versions=()=>watches().at(-1)?.body.FolderVersions||[];
 scans[1].finish(2048);
 await wait(()=>size('B')==='2.00 KiB','second measured');
 await wait(()=>versions().length>0,'watch receives visible folder handles',2000);
 assert.deepEqual(versions().slice().sort(),['A-1','B-1'],'exclude the archive and manual-only folder');
 const before=watches().length,previous=watches().at(-1);
 setVisible('B',false);setVisible('B',true);setVisible('B',false);
 await wait(()=>watches().length>before,'watch scope updated',2000);
 assert(previous.signal.aborted);
 assert.deepEqual(versions(),['A-1']);
 assert.equal(watches().length,before+1,'coalesce rapid visibility changes');
 setVisible('A',false);
 await wait(()=>watches().length>before+1,'all size cells hidden',2000);
 assert(!Object.hasOwn(watches().at(-1).body,'FolderVersions'),'omit the optional field when no automatic folders are visible');
 assert.equal(lists.length,1);assert.equal(scans.length,2);
 assert.deepEqual(errors,[]);
});

test('identical totals and file sizes do not rewrite unrelated cells',async t=>{
 const {w,files,scans,card,size,change,errors}=await fixture(t);
 scans[1].finish(2048);
 await wait(()=>size('B')==='2.00 KiB','second measured');
 const folderA=card('A'),archive=card('active.7z'),changes=[];
 const observer=new w.MutationObserver(records=>changes.push(...records));
 for(const node of [folderA,archive])observer.observe(node.querySelector('.entry-meta'),{childList:true,subtree:true,characterData:true});
 for(const [i,item] of files.slice(0,2).entries())item.FolderSize={Size:(i+1)*1024,Files:1,Directories:0,Complete:true,RefreshMS:29000};
 await change();
 files[0].FolderSize.RefreshMS=28000;
 files[1].FolderSize.Size=4096;
 await change();
 observer.disconnect();
 assert.equal(card('A'),folderA);assert.equal(card('active.7z'),archive);
 assert.equal(size('B'),'4.00 KiB');assert.equal(scans.length,2);
 assert.equal(changes.length,0,'unchanged size text must survive version and expiry updates');
 assert.deepEqual(errors,[]);
});

test('archive growth and extraction preserve visible sizes, selection and in-flight scans',async t=>{
 const {w,d,$,files,scans,lists,cards,card,size,change,errors}=await fixture(t);
 const a=card('A'),b=card('B'),pack=files[2],focus=a.querySelector('.entry-open');
 d.querySelector('.layout-shortcut[data-layout=list]').click();
 $('layoutGroupEntries').click();
 for(const node of [a,b])node.querySelector('.entry-open').dispatchEvent(new w.MouseEvent('click',{bubbles:true,ctrlKey:true}));
 focus.focus();
 assert.match($('summary').textContent,/已选 2 项.*1\.00 KiB/);
 w.scrollY=250;w.scrollTo=({top})=>{w.scrollY=top};
 $('listingScroll').scrollLeft=33;
 for(let n=1;n<=5;n++){
   pack.Size=n*1024;
   pack.Modified='2026-12-27T11:00:0'+n+'Z';
   if(n===2)files.splice(2,0,entry('added.7z'));
   if(n===4)files.splice(2,1);
   await change();
   assert.equal(card('A'),a);assert.equal(card('B'),b);
   assert.equal(a.explorerEntry.Version,'A-'+lists.length);
   assert.equal(size('A'),'1.00 KiB');assert.equal(size(pack.Name),n+'.00 KiB');
   assert.equal(scans.length,2);assert(!scans[1].signal.aborted);
   assert.deepEqual(cards().map(node=>node.explorerEntry.Name),files.map(x=>x.Name));
   assert.deepEqual(cards().filter(node=>node.classList.contains('selected')).map(node=>node.explorerEntry.Name),['A','B']);
   assert.equal(d.activeElement,focus);assert.equal(w.scrollY,250);assert.equal($('listingScroll').scrollLeft,33);
   assert($('entries').querySelector('.entry-group-heading'));
 }
 scans[1].finish(2048);
 await wait(()=>size('B')==='2.00 KiB','original scan completes');
 assert.match($('summary').textContent,/已选 2 项.*3\.00 KiB/);
 await sleep(250);assert.equal(scans.length,2);
 assert.deepEqual(errors,[]);
});

test('only changed folders refresh automatically, while F5 still forces a fresh listing',async t=>{
 const {w,d,$,files,scans,lists,card,size,change,errors}=await fixture(t);
 scans[1].finish(2048);
 await wait(()=>size('B')==='2.00 KiB','second measured');
 const a=card('A');
 files[1].Modified='2026-12-27T11:00:30Z';
 await change();
 await wait(()=>scans.length===3,'updated directory rechecked',3000);
 assert.equal(scans[2].body.Path,files[1].Path);
 assert.equal(scans[2].body.Version,'B-'+lists.length);
 assert.equal(card('A'),a);assert.equal(size('A'),'1.00 KiB');
 scans[2].finish(8192);await wait(()=>size('B')==='8.00 KiB','replacement total');
 await sleep(220);assert.equal(scans.length,3);
 const before=lists.length;
 d.body.dispatchEvent(new w.KeyboardEvent('keydown',{key:'F5',bubbles:true,cancelable:true}));
 await wait(()=>lists.length>before&&!$('newFolder').disabled,'manual reload');
 assert(lists.at(-1).Force);assert(!lists.at(-1).ReuseFolderSizes);
 await wait(()=>scans.length>3,'manual refresh rescans');
 assert.deepEqual(errors,[]);
});

test('a removed folder cannot publish a late measurement into its replacement',async t=>{
 const {files,scans,card,size,change,errors}=await fixture(t);
 const a=card('A'),b=card('B');
 files.splice(1,1);await change();
 assert(scans[1].signal.aborted);assert(!b.isConnected);
 files.splice(1,0,entry('B',true));await change();
 await wait(()=>scans.length===3,'new B measured');
 assert.equal(scans[2].body.Version,'B-3');
 scans[2].finish(4096);await wait(()=>size('B')==='4.00 KiB','new measurement');
 scans[1].finish(32768);await sleep(100);
 assert.equal(size('B'),'4.00 KiB');assert.equal(card('A'),a);assert.equal(size('A'),'1.00 KiB');
 assert.equal(scans.length,3);assert.deepEqual(errors,[]);
});

test('a live listing without cached totals keeps the measured size order',async t=>{
 const {files,scans,lists,cards,card,size,change,errors}=await fixture(t,{sort:'size',order:'asc'});
 assert.equal(lists[0].Sort,'size');
 const a=card('A'),b=card('B');
 scans[1].finish(512);
 await wait(()=>size('B')==='512 B'&&cards()[0]===b,'measured smaller B moves ahead of A');
 files[2].Size=4096;await change();
 await wait(()=>cards()[0]===b&&cards()[1]===a,'server fallback order cannot replace measured order');
 assert.equal(scans.length,2);assert.deepEqual(errors,[]);
});
