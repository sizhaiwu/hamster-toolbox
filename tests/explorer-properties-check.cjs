const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
async function ready(t){await wait(()=>t.$('entries').children.length,'start');t.$('location').value='E:\\demo';t.$('go').click();await wait(()=>!t.$('newFolder').disabled,'directory')}
function menu(t,index=0){t.$('entries').children[index].querySelector('.entry-more').click();for(const b of t.$('contextMenu').querySelectorAll('button')){assert(b.querySelector('svg.control-icon'),b.textContent+' lacks an icon');assert.equal(b.getAttribute('role'),'menuitem')}return [...t.$('contextMenu').children]}
(async()=>{
 const remote=setup(true,{windowsShell:true,remoteAdmin:true});await ready(remote);
 menu(remote).find(b=>b.textContent==='属性').click();await wait(()=>remote.$('propertiesList').children.length,'remote properties');
 assert(remote.$('propertiesNative').hidden,'remote admins cannot launch native property sheets');
 assert(remote.$('propertyAttributes').hidden,'remote access cannot edit file attributes');remote.dom.window.close();
 let release,sizeSignal;
 const t=setup(true,{propertiesHook:async({body})=>({ok:true,json:async()=>({Name:'合成目录',Path:body.Path,Dir:true})}),directorySizeHook:({signal})=>new Promise(resolve=>{sizeSignal=signal;release=()=>resolve({ok:true,json:async()=>({Size:3072,Files:2,Directories:1,Skipped:0,Complete:true})})})});await ready(t);
 menu(t).find(b=>b.textContent==='属性').click();await wait(()=>t.d.querySelector('.property-size-button'),'folder size button');assert(!t.calls.some(c=>c.route==='properties-size'),'opening properties never walks directory');
 t.d.querySelector('.property-size-button').click();await wait(()=>release,'size requested');assert.equal(t.calls.find(c=>c.route==='properties-size').body.Version,'fixture-version');release();await wait(()=>t.$('propertiesList').textContent.includes('3.00 KiB'),'size displayed');assert(t.$('propertiesStatus').textContent.includes('2 个文件，1 个子目录'));
 release=null;t.d.querySelector('.property-size-button').click();await wait(()=>release,'recalculate');t.$('propertiesClose').click();assert(sizeSignal.aborted);release();await new Promise(r=>setTimeout(r,10));assert(!t.$('propertiesDialog').open);
 for(const index of [1,3]){menu(t,index);t.d.dispatchEvent(new t.w.MouseEvent('pointerdown',{bubbles:true}))}
 t.$('entries').dispatchEvent(new t.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:10,clientY:20}));
 for(const b of t.$('contextMenu').children){
   if(b.getAttribute('role')==='separator')assert(b.previousElementSibling&&b.nextElementSibling);
   else assert(b.querySelector('svg'),b.textContent);
 }
 t.$('contextMenu').dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 t.$('fileTabs').querySelector('.browser-tab').dispatchEvent(new t.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));for(const b of t.$('contextMenu').children)assert(b.querySelector('svg'),b.textContent);
 assert.equal(t.errors.length,0);t.dom.window.close();
 const pending=[];
 const listing=setup(true,{extraEntries:[{Name:'另一个目录',Path:'E:\\demo\\other',Dir:true,Kind:'file'}],directorySizeHook:({body,signal})=>new Promise(resolve=>pending.push({body,signal,resolve}))});await ready(listing);
 const folder=listing.$('entries').children[0],calculate=folder.querySelector('.entry-size');
 assert.equal(calculate.textContent,'计算');assert.equal(calculate.closest('.entry-open'),null,'never nest a button inside the open button');
 assert.equal(listing.$('entries').querySelectorAll('.entry-size').length,2,'files keep their existing sizes');
 assert(!listing.calls.some(c=>c.route==='properties-size'),'without visibility detection size stays manual');
 calculate.click();await wait(()=>pending.length===1,'listing calculation');assert.equal(calculate.textContent,'计算中…');assert.equal(calculate.getAttribute('aria-busy'),'true');assert.equal(pending[0].body.Version,'fixture-version');
 assert(!folder.classList.contains('selected'),'calculating does not select or open the directory');
 listing.$('entries').children[4].querySelector('.entry-size').click();assert.equal(pending.length,1,'only one directory traversal at a time');
 listing.d.querySelector('.layout-shortcut[data-layout=list]').click();assert.equal(listing.$('entries').classList.contains('list'),true);assert.equal(folder.querySelector('.entry-size'),calculate);
 pending[0].resolve({ok:true,json:async()=>({Size:3072,Files:2,Directories:1,Skipped:0,Complete:true})});await wait(()=>calculate.textContent==='3.00 KiB','listing size');assert(calculate.title.includes('2 个文件'));assert.equal(calculate.hasAttribute('aria-busy'),false);
 calculate.click();await wait(()=>pending.length===2,'listing recalculation');calculate.click();assert(pending[1].signal.aborted);assert.equal(calculate.textContent,'3.00 KiB');pending[1].resolve({ok:true,json:async()=>({Size:999,Complete:true})});await new Promise(r=>setTimeout(r,5));assert.equal(calculate.textContent,'3.00 KiB','cancelled response cannot replace previous result');
 calculate.click();await wait(()=>pending.length===3,'listing failure');pending[2].resolve({ok:false,status:400,text:async()=>'合成读取错误'});await wait(()=>calculate.textContent==='重试','retry button');assert(listing.$('notice').textContent.includes('合成读取错误'));
 calculate.click();await wait(()=>pending.length===4,'retry requested');pending[3].resolve({ok:true,json:async()=>({Size:1024,Files:1,Directories:0,Skipped:1,Complete:true})});await wait(()=>calculate.textContent==='至少 1.00 KiB','incomplete size marked');
 calculate.click();await wait(()=>pending.length===5,'navigation cancellation');listing.$('location').value='E:\\target';listing.$('go').click();await wait(()=>!listing.$('newFolder').disabled,'navigate while calculating');assert(pending[4].signal.aborted);pending[4].resolve({ok:true,json:async()=>({Size:999999,Complete:true})});await new Promise(r=>setTimeout(r,5));assert.equal(listing.$('entries').querySelector('.entry-size').textContent,'计算','new directory does not inherit stale results');
 assert.equal(listing.errors.length,0);listing.dom.window.close();
 const observed=new Map(),requests=[];
 class Observer {
   constructor(cb){this.cb=cb}
   observe(target){observed.set(target,this)}
   unobserve(target){observed.delete(target)}
   disconnect(){for(const [target,owner] of observed)if(owner===this)observed.delete(target)}
 }
 const live=setup(true,{IntersectionObserver:Observer,extraEntries:[{Name:'other',Path:'E:\\demo\\other',Dir:true,Kind:'file'}],directorySizeHook:({body,signal})=>new Promise(resolve=>requests.push({body,signal,resolve})),propertiesHook:async({body})=>({ok:true,json:async()=>({Name:'folder',Path:body.Path,Dir:true})})});
 let hidden=false;
 Object.defineProperty(live.d,'hidden',{get:()=>hidden});
 await ready(live);
 const [one,two]=[0,4].map(i=>live.$('entries').children[i].querySelector('.entry-meta'));
 assert(!live.d.querySelector('.entry-size'),'automatic folders do not need calculation buttons');
 const visible=(target,isIntersecting=true)=>observed.get(target).cb([{target,isIntersecting}]);
 const respond=(i,Size)=>requests[i].resolve({ok:true,json:async()=>({Size,Files:1,Directories:0,Skipped:0,Complete:true})});
 visible(one);
 await wait(()=>requests.length===1,'visible folder scanned');
 assert.equal(requests[0].body.Auto,true);assert.equal(requests[0].body.Version,'fixture-version');
 assert.equal(two.textContent,'…');
 visible(two);visible(one,false);
 assert(requests[0].signal.aborted,'offscreen work cancelled');
 respond(0,123);
 await wait(()=>requests.length===2,'second visible folder scanned');
 assert.equal(one.textContent,'…');
 respond(1,4096);await wait(()=>two.textContent==='4.00 KiB','automatic size');
 const now=live.w.Date.now();
 live.w.Date.now=()=>now+31000;
 visible(two);await wait(()=>requests.length===3,'visible result refreshed');
 assert.equal(two.textContent,'4.00 KiB','retain existing size while refreshing');
 respond(2,8192);await wait(()=>two.textContent==='8.00 KiB','updated size');
 visible(one);await wait(()=>requests.length===4,'new visible job');
 hidden=true;live.d.dispatchEvent(new live.w.Event('visibilitychange'));
 assert(requests[3].signal.aborted,'hidden window stops background scans');
 hidden=false;live.d.dispatchEvent(new live.w.Event('visibilitychange'));
 await wait(()=>requests.length===5,'resume after visibility');
 assert(two.title.includes('1 个文件')&&!two.title.includes('点击'),'plain size has a descriptive tooltip');
 two.click();assert.equal(requests.length,5,'clicking a size must not start another traversal');
 assert(!requests[4].signal.aborted,'normal selection does not interrupt the scan');
 requests[4].resolve({ok:false,status:400,text:async()=>'合成读取错误'});
 const retry=()=>live.$('entries').children[0].querySelector('.entry-size');
 await wait(()=>retry()?.textContent==='重试','failed automatic calculation can be retried');
 retry().click();await wait(()=>requests.length===6,'retry requested');
 assert(!requests[5].body.Auto);
 requests[5].resolve({ok:true,json:async()=>({Size:1024,Complete:false,Skipped:1,Files:1,Directories:0})});
 await wait(()=>retry()?.textContent==='至少 1.00 KiB','partial result remains actionable');
 retry().click();await wait(()=>requests.length===7,'retry partial scan');
 respond(6,2048);await wait(()=>one.textContent==='2.00 KiB','recovered size');
 assert(!retry()&&!one.classList.contains('entry-size-placeholder'),'successful retry restores plain size');
 menu(live,4).find(b=>b.textContent==='属性').click();
 await wait(()=>live.$('propertiesList').textContent.includes('8.00 KiB'),'properties reuses visible size');
 assert.equal(live.errors.length,0);live.dom.window.close();
 const slowRequests=[];
 const slow=setup(true,{IntersectionObserver:Observer,directorySizeHook:({body})=>new Promise(resolve=>slowRequests.push({body,resolve}))});
 Object.defineProperty(slow.d,'hidden',{value:false});
 await ready(slow);
 const big=slow.$('entries').children[0].querySelector('.entry-meta');
 visible(big);
 await wait(()=>slowRequests.length===1,'fast pass');
 slowRequests[0].resolve({ok:true,json:async()=>({Complete:false,TimedOut:true,Size:123})});
 await wait(()=>slowRequests.length===2,'long pass after timeout');
 assert.equal(slowRequests[1].body.Full,true);assert.equal(slowRequests[1].body.Auto,true);
 assert.equal(big.textContent,'计算中…');
 slowRequests[1].resolve({ok:true,json:async()=>({Complete:true,Size:2048,Files:2,Directories:0})});
 await wait(()=>big.textContent==='2.00 KiB','large folder automatically completed');
 assert.equal(slow.errors.length,0);slow.dom.window.close();
 const covers=setup(true,{IntersectionObserver:Observer,requestHook:({route})=>route==='folder-previews'?{ok:true,json:async()=>['bad.jpg','photo.jpg','clip.mp4','spare.png']}:null});
 Object.defineProperty(covers.d,'hidden',{value:false});
 const loads=[];
 covers.w.Image=function(){
   const img=covers.d.createElement('img');
   Object.defineProperty(img,'src',{set(url){
     img.setAttribute('src',url);loads.push(url);
     queueMicrotask(()=>url.includes('bad.jpg')?img.onerror():img.onload());
   }});
   return img;
 };
 await ready(covers);
 const stack=covers.d.querySelector('.folder-stack');
 assert(stack&&!covers.calls.some(c=>c.route==='folder-previews'));
 visible(stack);
 await wait(()=>stack.childElementCount===2,'stacked folder thumbnails');
 assert(stack.parentElement.classList.contains('has-folder-preview'));
 assert.equal(loads.length,3);
 assert(loads.every(url=>url.includes('thumb?')),'never retry with a full original');
 assert.equal(covers.calls.find(c=>c.route==='folder-previews').body.Version,'fixture-version');
 covers.$('browseShowThumbnails').click();
 assert(!covers.d.querySelector('.folder-stack'),'disable folder previews with thumbnails');
 await wait(()=>covers.calls.some(c=>c.route==='preferences'&&c.body.showThumbnails===false),'save thumbnail setting');
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(covers.errors.length,0);covers.dom.window.close();
 const guest=setup(false,{directorySizeHook:async()=>({ok:true,json:async()=>({Size:0,Files:0,Directories:0,Skipped:0,Complete:true})})});await wait(()=>guest.$('entries').querySelector('.entry-size'),'guest listing');guest.$('entries').querySelector('.entry-size').click();await wait(()=>guest.$('entries').querySelector('.entry-size').textContent==='0 B','read-only guest size');assert.equal(guest.calls.find(c=>c.route==='properties-size').url.searchParams.get('root'),'share-id');assert.equal(guest.errors.length,0);guest.dom.window.close();
 const merge=setup(true,{transferHook:({body})=>!body.Conflict?{ok:false,status:409}:null});await ready(merge);merge.$('entries').children[1].querySelector('.entry-open').click();merge.w.__upgradeActions.copySelectedResources('copy');merge.$('location').value='E:\\target';merge.$('go').click();await wait(()=>!merge.$('newFolder').disabled,'target');
 const transferring=merge.w.__upgradeActions.pasteSelectedResources();await wait(()=>merge.d.querySelector('.transfer-conflict-dialog[open]'),'explicit conflict dialog');assert.equal(merge.d.querySelector('#transferConflictPolicy').value,'rename','safe default');merge.d.querySelector('#transferConflictPolicy').value='overwrite';[...merge.d.querySelectorAll('.transfer-conflict-dialog button')].find(b=>b.textContent==='继续').click();await transferring;assert(merge.calls.some(c=>c.route==='transfer'&&c.body.Conflict==='overwrite'));assert.equal(merge.errors.length,0);merge.dom.window.close();
 console.log('PASS: on-demand listing/property sizes, read-only scope, single traversal, cancellation/retry/partial results, late-result isolation, consistent menu icons and explicit merge choice');
})().catch(e=>{console.error(e);process.exitCode=1;setTimeout(()=>process.exit(1),100)});
