const assert=require('node:assert/strict');
const fs=require('node:fs');
const {setup,wait}=require('./explorer-check.cjs');
const ready=async t=>{await wait(()=>t.calls.some(c=>c.route==='list')&&t.$('notice').textContent!=='正在读取目录…','listing ready');await new Promise(resolve=>setTimeout(resolve,20))};
const go=async(t,path)=>{t.$('location').value=path;t.$('go').click();await wait(()=>t.$('location').value===path&&!t.$('newFolder').disabled,'directory ready')};
const change=(t,id,value)=>{t.$(id).value=value;t.$(id).dispatchEvent(new t.w.Event('change'))};
const context=(t,index)=>t.d.querySelectorAll('.entry-open')[index].dispatchEvent(new t.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:100,clientY:120}));
const item=(t,text)=>[...t.$('contextMenu').querySelectorAll('button')].find(b=>b.textContent===text);
async function checkLargeShellSelection(){
  const folder='E:\\archives';
  const archives=Array.from({length:170},(_,i)=>{
    const Name=i===169?'159(1).rar':String(i+1).padStart(3,'0')+'.rar';
    return {Name,Path:folder+'\\'+Name,Kind:'archive',Version:'version-'+i,Size:1024};
  });
  const Items=archives.map(({Path,Version})=>({Path,Version}));
  const t=setup(true,{windowsShell:true,preferencesStore:{value:{shellPins:['winrar']}},
    shellMenu:[{Key:'winrar',Label:'WinRAR',Children:[{Key:'extract',Label:'解压到当前文件夹'}]}],
    listHook:({body})=>{
      if(body.Path===folder&&!body.DirectoriesOnly)return {ok:true,json:async()=>({Path:folder,Entries:archives,Total:archives.length,Offset:0})};
    }
  });
  const requests=action=>t.calls.filter(c=>c.route==='explorer-shell'&&c.body.Action===action).map(c=>c.body);
  try{
    await ready(t);await go(t,folder);
    t.d.querySelector('.entry-open').focus();
    t.d.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));
    assert.match(t.$('summary').textContent,/已选 170 项/);
    context(t,1);
    const menu=t.$('contextMenu'),more=t.$('nativeMore');
    assert.equal(more?.textContent,'更多选项','Ctrl+A on 170 local archives keeps More options');
    // Simulate the extra row arriving while the pointer is over More.
    menu.getBoundingClientRect=()=>({top:parseFloat(menu.style.top),left:100,width:210,height:440});
    more.getBoundingClientRect=()=>({top:menu.getBoundingClientRect().top+350+(menu.querySelector('.native-pinned button')?43:0)});
    const anchor=more.getBoundingClientRect().top;
    more.click();
    await wait(()=>t.d.querySelector('.native-pinned .menu-icon-button'),'WinRAR pin');
    assert.equal(more.getBoundingClientRect().top,anchor,'late pin must not displace the hovered command');
    const pinned=t.d.querySelector('.native-pinned .menu-icon-button');
    assert.equal(pinned.textContent,'WinRAR');
    assert.equal(t.d.querySelector('#nativeMenu .shell-command .menu-icon-button').textContent,'WinRAR');
    assert.deepEqual(requests('menu'),[{Action:'menu',Items}]);
    pinned.click();
    const extract=t.d.querySelector('#nativeMenu .shell-command .menu-icon-button');
    assert.equal(extract.textContent,'解压到当前文件夹');
    assert.deepEqual(requests('invoke'),[]);
    extract.click();
    await wait(()=>requests('invoke').length&&!t.$('newFolder').disabled,'mock WinRAR command completed');
    assert.deepEqual(requests('invoke'),[{Action:'invoke',Key:'extract',Group:'winrar',Items}]);
    assert.deepEqual(t.errors,[]);
  }finally{t.w.close()}
}
async function checkDeferredShellMenu(){
  const first='E:\\archives-a',second='E:\\archives-b';
  const archives=folder=>['001.rar','002.rar','003.rar'].map(Name=>({
    Name,Path:folder+'\\'+Name,Kind:'archive',Version:folder+'-'+Name,Size:1024
  }));
  const items=folder=>archives(folder).map(({Path,Version})=>({Path,Version}));
  const groups=[{Key:'other',Label:'7-Zip',Deferred:true},{Key:'winrar',Label:'WinRAR',Deferred:true}];
  const extract={Key:'extract',Label:'解压每个压缩文件到单独的文件夹'};
  const reply=Menu=>({ok:true,json:async()=>({Menu})});
  let finishBranch,finishRoot;
  const t=setup(true,{windowsShell:true,preferencesStore:{value:{shellPins:['winrar']}},
    listHook:({body})=>{
      if(!body.DirectoriesOnly&&[first,second].includes(body.Path)){
        const Entries=archives(body.Path);
        return {ok:true,json:async()=>({Path:body.Path,Entries,Total:Entries.length,Offset:0})};
      }
    },
    requestHook:({route,body})=>{
      if(route!=='explorer-shell'||body.Action!=='menu')return;
      if(body.Key)return new Promise(resolve=>{finishBranch=rows=>resolve(reply(rows))});
      if(body.Items[0].Path.startsWith(second))return new Promise(resolve=>{finishRoot=()=>resolve(reply(groups))});
      return reply(groups);
    }
  });
  const requests=action=>t.calls.filter(c=>c.route==='explorer-shell'&&c.body.Action===action).map(c=>c.body);
  const run=(parent,key)=>t.d.querySelector(parent+' [data-command="'+key+'"] .menu-icon-button');
  const open=async folder=>{
    await go(t,folder);
    t.d.querySelector('.entry-open').focus();
    t.d.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));
    context(t,1);
  };
  try{
    await ready(t);await open(first);
    t.$('nativeMore').click();
    await wait(()=>run('#nativeMenu','winrar'),'deferred group appeared');
    assert.deepEqual(requests('menu'),[{Action:'menu',Items:items(first)}],'More opens without expanding any groups');
    run('#nativeMenu','winrar').click();
    run('.native-pinned','winrar').click();
    assert.deepEqual(requests('menu').slice(1),[{Action:'menu',Key:'winrar',Items:items(first)}],'group pin shares the pending branch, skipping 7-Zip');
    finishBranch([extract,{Key:'old',Label:'解压到 archives-a'},{Key:'file',Label:'添加到 001.rar'},{Key:'gone',Label:'旧命令'}]);
    await wait(()=>run('#nativeMenu','extract'),'WinRAR branch filled');
    t.d.querySelector('#nativeMenu [data-pin="extract"]').click();
    await wait(()=>run('.native-pinned','extract'),'pinned child');
    t.$('contextMenu').dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await open(second);
    const pinned=run('.native-pinned','extract');
    assert(pinned&&!pinned.disabled,'a remembered command is available before the next native response');
    run('.native-pinned','winrar').click();
    const row=run('#nativeMenu','extract');
    assert(row&&!row.disabled,'a pinned group immediately shows generic commands');
    assert(!run('#nativeMenu','old')&&!run('#nativeMenu','file'),'dynamic path and file labels cannot carry over');
    assert.deepEqual(requests('menu').slice(2),[{Action:'menu',Items:items(second)},{Action:'menu',Key:'winrar',Items:items(second)}]);
    finishRoot();
    finishBranch([{Key:'new',Label:'新命令'},extract]);
    await wait(()=>run('#nativeMenu','new'),'new command appended');
    assert.equal(run('#nativeMenu','extract'),row,'the hovered row stays in place during refresh');
    assert(run('#nativeMenu','gone').disabled,'a missing command is disabled');
    assert.equal(requests('menu').length,4,'no unrelated group was probed');
    assert.deepEqual(requests('invoke'),[]);
    pinned.click();
    await wait(()=>requests('invoke').length&&!t.$('newFolder').disabled,'pinned command completed');
    assert.deepEqual(requests('invoke'),[{Action:'invoke',Key:'extract',Group:'winrar',Items:items(second)}]);
    assert.deepEqual(t.errors,[]);
  }finally{t.w.close()}
}
async function checkBinThumbnails(){
  const watched=new Map();
  class Observer{
    constructor(callback){this.callback=callback}
    observe(node){watched.set(node,this)}
    unobserve(node){watched.delete(node)}
    disconnect(){for(const [node,owner] of watched)if(owner===this)this.unobserve(node)}
  }
  const bin=Array.from({length:5},(_,i)=>({
    Key:'sample'+i,Name:'sample'+i+(i%2?'.mp4':'.jpg'),Kind:i%2?'video':'image',Location:'C:\\Test',DeletedAt:10-i
  }));
  const t=setup(true,{windowsShell:true,bin,IntersectionObserver:Observer});
  try{
    await ready(t);t.$('recycleBin').click();
    const panels=()=>[...t.$('recycleList').querySelectorAll('.bin-preview')];
    await wait(()=>panels().length===5,'recycle preview targets');
    const [a,b,c,d,e]=panels();
    const emit=(target,isIntersecting=true)=>watched.get(target).callback([{target,isIntersecting}]);
    const img=node=>node.querySelector('img');
    assert(!img(a),'wait for a visible row');
    emit(a);emit(b);emit(c);
    assert.equal(img(a).getAttribute('src'),'/files/bin-thumb?key=sample0&small=1');
    assert(img(b)&&!img(c),'only two visible media at a time');
    const stale=img(a),late=stale.onload;
    emit(a,false);assert(!stale.hasAttribute('src')&&img(c),'cancel offscreen requests and promote a visible row');
    emit(a);img(c).onload();late();
    assert(!a.classList.contains('ready')&&img(a)!==stale,'late callbacks cannot finish a newer request');
    img(a).onload();img(b).onerror();emit(d);img(d).onerror();
    await wait(()=>img(b)&&img(d),'retry transient errors');
    img(b).onload();img(d).onerror();
    emit(d,false);emit(d);assert(!img(d)&&d.querySelector('svg'),'stop retrying and keep the fallback');
    emit(e);const previous=img(e);
    const small=img(a);
    t.$('recycleIcons').click();emit(a);
    const large=a.querySelector('img:last-child');
    assert.equal(large.getAttribute('src'),'/files/bin-thumb?key=sample0');
    assert(small.isConnected&&!small.hidden&&large.hidden&&!previous.isConnected);
    large.onload();
    assert(!small.isConnected&&!large.hidden&&a.classList.contains('ready'));
    t.$('recycleDetails').click();assert(img(a)===large&&!watched.has(a),'reuse the higher resolution image');
    emit(e);
    const pending=img(e);
    t.$('browseShowThumbnails').click();
    assert(!pending.hasAttribute('src')&&!watched.has(e)&&!t.$('recycleList').querySelector('img'));
    await wait(()=>t.calls.some(c=>c.route==='preferences'&&c.body.showThumbnails===false),'thumbnail setting saved');
    assert.deepEqual(t.errors,[]);
  }finally{t.w.close()}
}
async function checkCloseWhileReadingBin(){
  let finishRead;
  const t=setup(true,{windowsShell:true,requestHook:({route,body})=>{
    if(route==='explorer-shell'&&body.Action==='bin'){
      return new Promise(resolve=>{finishRead=()=>resolve({ok:true,json:async()=>({Bin:[]})})});
    }
  }});
  try{
    await ready(t);t.$('recycleBin').click();
    await wait(()=>finishRead,'bin read in progress');
    t.d.querySelector('.bin-tab .tab-close').click();
    assert(!t.d.querySelector('.bin-tab'),'loading a listing does not lock the tab');
    finishRead();await ready(t);
    assert(t.$('recyclePage').hidden);
    assert.deepEqual(t.errors,[]);
  }finally{t.w.close()}
}
async function checkRestoreFeedback(){
  let records=['a','b'].map(Key=>({Key,Name:'same.txt',Location:'C:\\Demo'})),restores=0,failRead=false;
  let finishVerification;
  const t=setup(true,{windowsShell:true,requestHook:({route,body})=>{
    if(route!=='explorer-shell')return;
    if(body.Action==='restore'){
      if(++restores===1)records=records.slice(1);
      else failRead=true;
      return {ok:true,json:async()=>({})};
    }
    if(body.Action==='bin'){
      if(failRead)return {ok:false,status:409,text:async()=>'mock read failed'};
      if(restores===1)return new Promise(resolve=>{finishVerification=()=>resolve({ok:true,json:async()=>({Bin:records})})});
      return {ok:true,json:async()=>({Bin:records})};
    }
  }});
  const {$}=t;
  try{
    await ready(t);$('recycleBin').click();
    for(const expected of ['已还原 1 项，另有 1 项仍在回收站','无法核实还原结果，请刷新回收站：mock read failed']){
      await wait(()=>!$('restoreAll').disabled,'restore available');
      $('restoreAll').click();$('restoreConfirm').click();
      if(restores===1){
        await wait(()=>finishVerification,'verifying restore');
        t.d.querySelector('.bin-tab [role=tab]').dispatchEvent(new t.w.MouseEvent('auxclick',{button:1}));
        assert(!$('recyclePage').hidden,'middle-click cannot interrupt restore verification');
        finishVerification();
      }
      await wait(()=>!$('noticeToast').hidden&&$('notice').textContent===expected,expected);
      assert.equal($('notice').getAttribute('role'),'alert');
      assert.equal($('recycleList').childElementCount,1);
      $('dismissNotice').click();
    }
    assert.equal(restores,2);
    assert.deepEqual(t.errors,[]);
  }finally{t.w.close()}
}
async function checkEmptyBin(){
  let records=Array.from({length:20001},(_,i)=>({Key:'mock-'+i,Name:'File '+i,Location:'C:\\Test',DeletedAt:30000-i}));
  const batches=[];
  let finishFirst;
  const t=setup(true,{windowsShell:true,requestHook:({route,body})=>{
    if(route!=='explorer-shell')return;
    if(body.Action==='bin')return {ok:true,json:async()=>({Bin:records})};
    if(body.Action==='bin-delete'){
      batches.push(body);
      if(batches.length===1){
        const ids=new Set(body.Keys);
        records=records.filter(item=>!ids.has(item.Key));
        return new Promise(resolve=>{finishFirst=()=>resolve({ok:true,json:async()=>({})})});
      }
      return {ok:false,status:409,text:async()=>'回收站内容已变化，请刷新'};
    }
  }});
  const {$}=t;
  try{
    await ready(t);$('recycleBin').click();
    await wait(()=>!$('emptyRecycleBin').disabled,'open large bin');
    $('emptyRecycleBin').click();
    assert.match($('restoreHeading').textContent,/20001/);
    assert.equal($('restoreItems').childElementCount,0,'large confirmations do not build a second full listing');
    $('restoreConfirm').click();
    await wait(()=>finishFirst,'first batch submitted');
    const binClose=()=>t.d.querySelector('.bin-tab .tab-close');
    const tabs=()=>t.d.querySelectorAll('#fileTabs [role=tab]');
    binClose().click();
    assert.equal(tabs().length,2);
    assert.equal($('recycleStatus').textContent,'请等待当前文件操作结束');
    tabs()[0].click();await ready(t);
    assert($('recyclePage').hidden,'other folders remain accessible during a write');
    for(const label of ['关闭其他标签页','关闭右侧标签页']){
      tabs()[0].dispatchEvent(new t.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      item(t,label).click();
      assert.equal(tabs().length,2,label);
      assert.equal($('notice').textContent,'请等待当前文件操作结束');
      assert(!$('noticeToast').hidden);
    }
    tabs()[1].click();
    finishFirst();
    await wait(()=>$('recycleList').childElementCount===1&&$('recycleStatus').textContent.includes('已变化'),'partial failure refresh');
    assert(!$('noticeToast').hidden&&$('notice').textContent.includes('已变化'));
    assert.equal(batches.length,2);
    assert.equal(batches[0].Keys.length,20000);
    assert.equal(new Set(batches[0].Keys).size,20000);
    assert.equal(batches[1].Key,records[0].Key);
    assert(batches.every(body=>body.Confirmed===true));
    for(const invalid of [{...records[0],Key:''},{...records[0]}]){
      records=[records[0],invalid];
      $('recycleRefresh').click();
      await wait(()=>!$('recycleRefresh').disabled&&$('recycleList').childElementCount===2,'read unverifiable entries');
      $('emptyRecycleBin').click();
      assert(!$('restoreDialog').open);
      assert.match($('recycleStatus').textContent,/无法核对/);
      assert.equal(batches.length,2);
    }
    assert(!t.calls.some(c=>c.body?.Action==='empty-bin'));
    binClose().click();
    assert.equal(tabs().length,1,'closing is unlocked after failure');
    await ready(t);
    assert.deepEqual(t.errors,[]);
  }finally{t.w.close()}
}
(async()=>{
 await checkLargeShellSelection();
 await checkDeferredShellMenu();
 await checkCloseWhileReadingBin();
 await checkEmptyBin();
 await checkRestoreFeedback();
 await checkBinThumbnails();
 {
  const drive='Q:\\',other='X:\\';
  let locked=true,failed=false;
  const reply=json=>({ok:true,status:200,json:async()=>json});
  const t=setup(true,{windowsShell:true,requestHook:({route,body})=>{
    if(route==='list'&&!body.Path){
      const Entries=[drive,other].map(Path=>({Name:Path,Path,Dir:true,Kind:'drive'}));
      return reply({Path:'',Parent:'',Entries,Total:2,Offset:0});
    }
    if(route==='explorer-shell'&&body.Action.startsWith('drive-')){
      if(failed)return {ok:false,status:400,text:async()=>'shell'};
      return reply({Drives:body.Items.map(({Path})=>({Path,State:Path===drive?(locked?'locked':'ready'):'unknown'}))});
    }
  }});
  await ready(t);
  await wait(()=>t.d.querySelector('#roots .drive-lock-label'),'locked sidebar');
  assert.equal(t.d.querySelectorAll('#entries .symbol-lockedDrive').length,1);
  const branch=t.d.querySelector('#roots .locked-drive');
  assert(branch.querySelector('.computer-branch-toggle').disabled);
  assert(!branch.querySelector('.computer-drive').hasAttribute('data-drop-folder'));
  assert(!branch.querySelector('progress'));
  const launches=()=>t.calls.filter(c=>c.body.Action==='drive-unlock').length;
  branch.querySelector('.computer-drive').click();
  assert(t.$('driveLockDialog').open);assert.equal(launches(),0);
  assert(!t.$('driveLockDialog').querySelector('input'));
  t.$('driveCancel').click();
  context(t,0);item(t,'在 Windows 中解锁').click();
  failed=true;t.$('driveUnlock').click();
  await wait(()=>t.$('driveLockStatus').textContent.includes('文件资源管理器'),'unlock fallback');
  failed=false;t.$('driveUnlock').click();
  await wait(()=>launches()===2&&!t.$('driveRetry').disabled,'unlock request');
  locked=false;t.$('driveRetry').click();
  await wait(()=>!t.$('driveLockDialog').open&&t.$('location').value===drive,'resume open after Windows unlock');
  assert.equal(t.d.querySelectorAll('#roots .locked-drive').length,0);
  assert.deepEqual(t.calls.find(c=>c.body.Action==='drive-unlock').body.Items,[{Path:drive}]);
  assert.deepEqual(t.errors,[]);
  t.w.close();
 }

 {
  let notify;
  const response=data=>({ok:true,status:200,json:async()=>data});
  const live=setup(true,{requestHook:({route,body})=>{
    if(route==='directory-watch')return new Promise(resolve=>{notify=()=>resolve(response({Changed:true}))});
    if(route==='list'&&body.Path){
      const file={Name:'photo.png',Path:body.Path+'\\photo.png',Kind:'image',Size:body.Force?4096:1024};
      const folder={Name:'Album',Path:body.Path+'\\Album',Dir:true,FolderSize:{Size:1024,Complete:true}};
      const Entries=[file,folder];
      if(body.Force)Entries.push({...file,Name:'new.png',Path:body.Path+'\\new.png'});
      return response({Path:body.Path,Entries,Total:Entries.length,Offset:0,WatchStamp:'stamp'});
    }
  }});
  Object.defineProperty(live.d,'hidden',{value:false,configurable:true});
  await ready(live);await go(live,'E:\\demo');
  await wait(()=>notify,'directory watch');
  const select=index=>live.d.querySelectorAll('.entry-open')[index].dispatchEvent(new live.w.MouseEvent('click',{bubbles:true,ctrlKey:true}));
  select(0);assert.match(live.$('summary').textContent,/1\.00 KiB/);
  select(1);assert.match(live.$('summary').textContent,/已选 2 项 · 2\.00 KiB/);
  notify();
  await wait(()=>live.d.querySelectorAll('.entry-open').length===3,'external file appears');
  assert.match(live.$('summary').textContent,/已选 2 项 · 5\.00 KiB/);
  assert.equal(live.calls.filter(c=>c.route==='list'&&c.body.Force).length,1);
  live.w.close();
 }

 {
  const prefs={value:null},bin=setup(true,{preferencesStore:prefs,windowsShell:true,shellMenu:[{Key:'group',Label:'Test group',Children:[{Key:'command',Label:'Subcommand'}]}],bin:[
    {Name:'video 10.mp4',Location:'C:\\Media',DeletedAt:2,Deleted:'Today',Bytes:3,Key:'one'},
    {Name:'video 2.mp4',Kind:'video',Location:'D:\\Archive',DeletedAt:1,Deleted:'Yesterday',Bytes:2400,Key:'two'}
  ]});
  await ready(bin);await go(bin,'E:\\demo');
  bin.$('search').value='query';bin.$('refresh').click();await ready(bin);
  await go(bin,'E:\\demo\\sub');await ready(bin);
  assert.equal(bin.calls.filter(c=>c.route==='list').at(-1).body.Search,'');
  assert.equal(bin.$('search').value,'');
  bin.$('back').click();await wait(()=>bin.$('search').value==='query','history restores directory filter');
  bin.$('recycleBin').click();
  const names=()=>[...bin.$('recycleList').querySelectorAll('b')].map(b=>b.textContent);
  await wait(()=>names().length===2,'recycle bin listing');
  assert.equal(names()[0],'video 10.mp4');
  const binTab=()=>bin.d.querySelector('#fileTabs .bin-tab [role=tab]');
  assert.equal(binTab().getAttribute('aria-selected'),'true');
  assert.equal(binTab().textContent,'回收站');
  assert.equal(binTab().getAttribute('aria-controls'),'recyclePage');
  bin.$('recycleBin').click();
  assert.equal(bin.d.querySelectorAll('#fileTabs [role=tab]').length,2,'reuse a single virtual tab');
  const rows=()=>[...bin.$('recycleList').children];
  const binKey=(key,options={})=>bin.d.dispatchEvent(new bin.w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));
  assert(bin.$('restoreSelected').disabled&&bin.$('deleteRecycled').disabled);
  assert(!bin.$('restoreAll').disabled&&bin.$('binPager').hidden);
  assert(!bin.$('recycleList').querySelector('button'),'actions belong to the toolbar');
  rows()[0].click();
  rows()[1].dispatchEvent(new bin.w.MouseEvent('click',{bubbles:true,ctrlKey:true}));
  assert.match(bin.$('recycleStatus').textContent,/已选 2 项 · 2\.35 KiB/);
  bin.$('deleteRecycled').click();
  assert.match(bin.$('restoreHeading').textContent,/2 项.*无法撤销/);
  assert.equal(bin.$('restoreItems').children.length,2);
  bin.$('restoreCancel').click();
  // jsdom clicks leave the filter focused. Move keyboard focus back to
  // the listing before invoking either deletion command.
  bin.$('recycleSearch').blur();
  for(const shiftKey of [false,true]){
    binKey('Delete',{shiftKey});
    assert(bin.$('restoreDialog').open,'Delete in the Recycle Bin still requires confirmation');
    assert.match(bin.$('restoreHeading').textContent,/2 项.*无法撤销/);
    bin.$('restoreCancel').click();
  }
  assert(!bin.calls.some(c=>c.body?.Action==='bin-delete'),'cancelling the permanent deletion must not write');
  binKey('Escape');assert(bin.$('restoreSelected').disabled);
  bin.$('restoreAll').click();
  assert.match(bin.$('restoreHeading').textContent,/2 项.*原位置/);
  bin.$('restoreCancel').click();
  rows()[0].click();rows()[1].dispatchEvent(new bin.w.MouseEvent('click',{bubbles:true,shiftKey:true}));
  assert.equal(bin.$('recycleList').querySelectorAll('[aria-selected=true]').length,2);
  bin.d.querySelector('[data-column="Bytes"]').click();assert.equal(names()[0],'video 2.mp4');
  bin.$('recycleOrder').click();assert.equal(names()[0],'video 10.mp4');
  change(bin,'recycleSort','Name');assert.equal(names()[0],'video 2.mp4');
  bin.w.dispatchEvent(new bin.w.Event('hamster-explorer-find',{cancelable:true}));
  assert.equal(bin.d.activeElement,bin.$('recycleSearch'));
  bin.$('recycleSearch').value='ARCHIVE';bin.$('recycleSearch').dispatchEvent(new bin.w.Event('input'));
  assert.deepEqual(names(),['video 2.mp4']);assert(bin.$('emptyRecycleBin').disabled);
  assert(bin.$('restoreAll').disabled&&bin.$('restoreSelected').disabled);
  // Keep native text selection while editing the filter. Once focus leaves
  // the input, Ctrl+A selects all filtered results.
  const selectText=new bin.w.KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true});
  bin.$('recycleSearch').dispatchEvent(selectText);
  assert(!selectText.defaultPrevented);
  assert.equal(bin.$('recycleList').querySelectorAll('[aria-selected=true]').length,0);
  bin.$('recycleSearch').blur();
  binKey('a',{ctrlKey:true});
  assert.equal(bin.$('recycleList').querySelectorAll('[aria-selected=true]').length,1);
  binKey('Escape');assert.equal(bin.$('recycleSearch').value,'ARCHIVE');
  change(bin,'recycleSize','4');assert(bin.$('recycleList').classList.contains('bin-icons'));
  const binRow=bin.d.querySelector('#recycleList .bin-row');
  const thumb=binRow.querySelector('img');
  assert.equal(thumb.getAttribute('src'),'/files/bin-thumb?key=two');
  thumb.dispatchEvent(new bin.w.Event('load'));assert(thumb.closest('.bin-preview').classList.contains('ready'));
  binRow.click();
  const savedBin=JSON.parse(bin.w.sessionStorage.getItem('hamster.files.tabs.v1.local')).tabs.find(t=>t.bin);
  assert(savedBin&&!savedBin.path&&!savedBin.search&&!savedBin.scroll);
  bin.d.querySelector('#fileTabs .browser-tab:not(.bin-tab) [role=tab]').click();
  await ready(bin);assert(bin.$('recyclePage').hidden);assert.equal(bin.$('search').value,'query');
  binTab().click();await wait(()=>!bin.$('recyclePage').hidden,'switch to Recycle Bin');
  assert.deepEqual(names(),['video 2.mp4']);
  assert.equal(bin.$('recycleSearch').value,'ARCHIVE');
  assert.equal(binRow.getAttribute('aria-selected'),'true');
  assert.equal(bin.$('recycleIcons').getAttribute('aria-pressed'),'true');
  const rightClick=()=>binRow.dispatchEvent(new bin.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
  rightClick();item(bin,'属性').click();assert(bin.$('propertiesName').textContent==='video 2.mp4'&&bin.$('propertiesNative').hidden);bin.$('propertiesClose').click();
  rightClick();item(bin,'永久删除').click();assert.match(bin.$('restoreHeading').textContent,/无法撤销/);bin.$('restoreCancel').click();
  rightClick();item(bin,'还原').click();assert.equal(bin.$('restoreHeading').textContent,'还原到原位置？');bin.$('restoreCancel').click();
  assert(!bin.calls.some(c=>['bin-delete','restore'].includes(c.body?.Action)));
  binKey('Escape');binKey('Escape');
  assert.equal(names().length,2);
  binKey('a',{ctrlKey:true});
  bin.$('restoreSelected').click();bin.$('restoreConfirm').click();
  await wait(()=>names().length===2&&!bin.$('recycleRefresh').disabled,'refresh after simulated batch restore');
  assert.deepEqual(bin.calls.find(c=>c.body?.Action==='restore').body,{Action:'restore',Keys:['two','one']});
  await wait(()=>prefs.value?.binLayout?.Size===4,'save separate bin layout');
  const beforeDelete=rows()[1],readsBefore=bin.calls.filter(c=>c.body?.Action==='bin').length;
  rows()[0].click();
  bin.$('deleteRecycled').click();bin.$('restoreConfirm').click();
  await wait(()=>names().length===1,'remove only the confirmed bin item');
  assert.equal(rows()[0],beforeDelete);
  assert.deepEqual(names(),['video 10.mp4']);
  assert.equal(bin.calls.filter(c=>c.body?.Action==='bin').length,readsBefore);
  assert.deepEqual(bin.calls.filter(c=>c.body?.Action==='bin-delete').map(c=>c.body),[{Action:'bin-delete',Key:'two',Confirmed:true}]);
  bin.$('recycleClose').click();assert.equal(bin.$('search').value,'query');assert(bin.$('recyclePage').hidden);
  await ready(bin);
  bin.d.querySelector('.bin-tab .tab-close').click();
  assert(!binTab());assert.equal(bin.d.querySelectorAll('#fileTabs [role=tab]').length,1);
  const mouse=(el,type)=>{const e=new bin.w.MouseEvent(type,{bubbles:type==='pointerover'});Object.defineProperty(e,'pointerType',{value:'mouse'});el.dispatchEvent(e)};
  const shellReads=()=>bin.calls.filter(c=>c.route==='explorer-shell'&&c.body.Action==='menu');
  assert.equal(shellReads().length,0,'no shell reads during ordinary browsing');
  context(bin,1);
  assert.equal(shellReads().length,1,'load native actions before hovering More');
  assert(bin.$('nativeMenu').hidden,'preloading does not open the submenu');
  mouse(bin.$('nativeMore'),'pointerenter');
  await wait(()=>bin.d.querySelector('#nativeMenu .shell-command'),'native commands');
  assert.equal(shellReads().length,1,'hover shares the pending request');
  const group=bin.d.querySelector('#nativeMenu .shell-command');
  mouse(group,'pointerenter');await wait(()=>bin.d.querySelector('.native-child .shell-command'),'hover child menu');
  assert(bin.d.querySelector('.native-child').textContent.includes('Subcommand'));
  group.querySelector('.shell-pin').click();
  const pinned=bin.d.querySelector('.native-pinned .menu-icon-button');
  mouse(pinned,'pointerover');mouse(pinned,'pointerenter');
  await wait(()=>bin.$('nativeMenu').textContent.includes('Subcommand')&&!bin.d.querySelector('.native-child'),'pinned submenu');
  mouse(bin.d.querySelector('.native-pinned .shell-pin'),'pointerover');
  assert(!bin.$('nativeMenu').hidden,'crossing a pin must not dismiss the submenu');
  const reopen=async(index,count,reason)=>{
    context(bin,index);
    await wait(()=>bin.d.querySelector('.native-pinned .menu-icon-button'),reason);
    assert.equal(shellReads().length,count,reason);
  };
  await reopen(1,1,'same file and version reuse native actions');
  await reopen(2,2,'same version on a different path requires another read');
  assert.equal(shellReads().at(-1).body.Items[0].Path,bin.entries[2].Path);
  await reopen(1,2,'switching back still uses the cached selection');
  bin.entries[1].Version='new-version';
  bin.$('refresh').click();await ready(bin);
  await reopen(1,3,'a changed file version invalidates the previous menu');
  assert.equal(shellReads().at(-1).body.Items[0].Version,'new-version');
  bin.d.querySelectorAll('.entry-open')[2].dispatchEvent(new bin.w.MouseEvent('click',{bubbles:true,ctrlKey:true}));
  await reopen(1,4,'adding another file changes the selection key');
  assert.deepEqual(shellReads().at(-1).body.Items.map(row=>row.Path),bin.entries.slice(1,3).map(row=>row.Path));
  await reopen(2,4,'right-clicking another member of the same selection reuses the menu');
  assert(!bin.calls.some(c=>c.body.Action==='invoke'),'preloading and pinning never invoke commands');
  bin.d.querySelector('.native-pinned .menu-icon-button').click();
  bin.d.querySelector('#nativeMenu .shell-command .menu-icon-button').click();
  await wait(()=>bin.calls.some(c=>c.body.Action==='invoke')&&!bin.$('newFolder').disabled,'native command completed');
  await reopen(1,5,'invocation clears cached native actions');
  const now=bin.w.Date.now;
  bin.w.Date.now=()=>now()+21000;
  try{await reopen(1,6,'expired native actions are read again after 20 seconds')}
  finally{bin.w.Date.now=now}
  bin.entries[2].Network=true;
  bin.$('refresh').click();await ready(bin);context(bin,2);
  assert(!bin.$('nativeMore')&&shellReads().length===6,'network entries cannot preload host commands');
  assert.deepEqual(bin.errors,[]);bin.dom.window.close();
 }
 const store={value:null},t=setup(true,{preferencesStore:store});await ready(t);await go(t,'E:\\demo');
 t.$('search').value='query';
 for(const event of [new t.w.KeyboardEvent('keydown',{key:'f',ctrlKey:true,cancelable:true,bubbles:true}),new t.w.KeyboardEvent('keydown',{key:'F',metaKey:true,cancelable:true,bubbles:true}),new t.w.Event('hamster-explorer-find',{cancelable:true})]){
   t.$('refresh').focus();
   (event.type==='keydown'?t.d:t.w).dispatchEvent(event);
   assert(event.defaultPrevented);assert.equal(t.d.activeElement,t.$('search'));assert.equal(t.$('search').selectionEnd,5);
 }
 t.$('search').value='';t.$('refresh').focus();
 t.$('deleteDialog').showModal();
 assert(t.w.dispatchEvent(new t.w.Event('hamster-explorer-find',{cancelable:true})));
 t.$('deleteDialog').close();
 for(const id of ['back','forward','up','refresh','rename','move','remove','pageSize','sortTrigger','viewerClose','zoomIn','newTab','sidebarToggle'])assert(t.$(id).title,id+' must explain its purpose');
 t.$('sidebarToggle').click();assert(t.d.body.classList.contains('sidebar-collapsed'));assert.equal(t.$('sidebar').inert,true);
 const resizeTo=width=>{t.w.innerWidth=width;t.w.dispatchEvent(new t.w.Event('resize'))};
 resizeTo(390);t.$('sidebarToggle').click();assert(!t.$('navBackdrop').hidden);
 resizeTo(1024);assert(t.$('navBackdrop').hidden&&t.$('sidebar').inert,'desktop collapse survives leaving mobile mode');
 resizeTo(390);assert(!t.d.body.classList.contains('nav-open'),'rotating back does not reopen the drawer');
 resizeTo(1024);
 change(t,'pageSize','50');await wait(()=>store.value?.pageSize===50,'page size saved');await ready(t);
 assert.equal(t.calls.filter(c=>c.route==='list').at(-1).body.PageSize,50);
 t.$('sortTrigger').click();t.$('sortOptions').querySelector('[data-order-value=desc]').click();await wait(()=>store.value?.folderLayouts?.[0].layout.order==='desc','direction saved');await ready(t);
 assert.equal(t.calls.filter(c=>c.route==='list').at(-1).body.Order,'desc');
 const saved=t.w.sessionStorage.getItem('hamster.files.tabs.v1.local');
 context(t,1);assert.equal(t.$('contextMenu').hidden,false);assert(item(t,'下载原文件'));assert(item(t,'重命名'));assert(!t.d.querySelector('dialog[open]'));
 item(t,'重命名').click();assert(!t.d.querySelector('dialog[open]'));assert.equal(t.$('inlineRenameInput').value,'演示.jpg');
 t.$('inlineRenameInput').dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert(!t.$('inlineRenameInput'));
 context(t,1);item(t,'永久删除').click();assert(t.$('deleteDialog').open);
 t.$('deleteCancel').click();assert(!t.calls.some(c=>c.route==='mutate'),'permanent delete can be cancelled');
 context(t,1);item(t,'删除').click();assert(!t.$('deleteDialog').open);
 await wait(()=>t.calls.some(c=>c.route==='mutate')&&!t.$('newFolder').disabled,'menu moves directly to Recycle Bin');
 assert.deepEqual(t.calls.filter(c=>c.route==='mutate').map(c=>[c.body.Action,c.body.Permanent]),[['delete',false]]);
 context(t,0);item(t,'在本地文件管理器打开').click();await wait(()=>t.calls.some(c=>c.route==='open-local'&&c.body.Path==='E:\\demo\\相册')&&t.$('notice').textContent.includes('本机系统文件管理器'),'context native folder action');
 context(t,1);t.$('contextMenu').dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert(t.$('contextMenu').hidden);
 const second=t.d.querySelectorAll('.entry-open')[2];second.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}));assert(!t.$('contextMenu').hidden);assert.equal(t.d.activeElement.getAttribute('role'),'menuitem');
 // Right-click on one of multiple selected files keeps the group for safe bulk actions.
 t.$('contextMenu').dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 t.d.querySelectorAll('.entry-open')[1].dispatchEvent(new t.w.MouseEvent('click',{bubbles:true,ctrlKey:true}));context(t,2);
 assert.equal(item(t,'重命名').disabled,false,'multiple local files support batch rename');assert.equal(item(t,'移动到').disabled,false);assert(t.$('summary').textContent.includes('已选 2'));
 let top;Object.defineProperty(t.w,'scrollY',{value:800,configurable:true});t.w.scrollTo=value=>top=value;t.w.dispatchEvent(new t.w.Event('scroll'));assert.equal(t.$('backTop').hidden,false);t.$('backTop').click();assert.equal(top.top,0);assert(t.$('contextMenu').hidden);
 assert.equal(t.errors.length,0,t.errors.join('\n'));t.dom.window.close();
 const restarted=setup(true,{url:'http://localhost:9999/files/?session=new',preferencesStore:store,workspace:saved});await ready(restarted);assert.equal(restarted.$('pageSize').value,'50');assert.equal(restarted.$('sortOptions').querySelector('[data-order-value=desc]').getAttribute('aria-pressed'),'true');assert(restarted.d.body.classList.contains('sidebar-collapsed'));restarted.dom.window.close();
 const guest=setup(false);await ready(guest);context(guest,1);assert(item(guest,'下载原文件'));assert(!item(guest,'重命名'));assert(!item(guest,'删除'));assert(!item(guest,'永久删除'));assert(!item(guest,'在本地文件管理器打开'));change(guest,'pageSize','100');await ready(guest);assert(!guest.calls.some(c=>c.route==='preferences'));assert.equal(JSON.parse(guest.w.localStorage.getItem('hamster.files.view')).pageSize,100);assert.equal(guest.errors.length,0);guest.dom.window.close();
 const host='\\\\NAS',share=host+'\\团队',wsl='\\\\wsl$\\Ubuntu-22.04',mapped='Z:\\';
 const firstFolder='C:\\项目',secondFolder='C:\\资料';
 let retryDrive=false;
 const home='C:\\Users\\Test';
 const places={Home:{Name:'Test',Path:home,Kind:'user'},WSL:[{Name:'Ubuntu-22.04',Path:wsl,Kind:'terminal'}],Mapped:[{Name:'Z: · '+share,Path:mapped,Kind:'drive'}],Saved:[]};
 const windows=setup(true,{requestHook:({route,body})=>{
   if(route==='windows-locations'){
     if(body.Action==='list')return {ok:true,json:async()=>structuredClone(places)};
     if(body.Action==='add'&&body.Path!==host)return {ok:false,status:400,text:async()=> '请输入有效的网络路径'};
     places.Saved=body.Action==='add'?[host]:[];
     return {ok:true,json:async()=>places.Saved};
   }
   if(route==='list'&&body.Path==='')return {ok:true,json:async()=>({Path:'',Parent:'',Entries:[
     {Name:'系统 (C:)',Path:'C:\\',Dir:true,Kind:'drive',Disk:{Total:100,Free:5}},
     {Name:'D:\\',Path:'D:\\',Dir:true,Kind:'drive'},
   ],Total:2})};
   if(route==='list'&&body.DirectoriesOnly&&body.Path==='C:\\'){
     const next=body.Offset>0,Path=next?secondFolder:firstFolder,Name=next?'资料':'项目';
     return {ok:true,json:async()=>({Entries:[{Name,Path,Dir:true}],Total:2})};
   }
   if(route==='list'&&body.DirectoriesOnly&&body.Path===firstFolder)
     return {ok:true,json:async()=>({Entries:[{Name:'归档',Path:firstFolder+'\\归档',Dir:true}],Total:1})};
   if(route==='list'&&body.DirectoriesOnly&&body.Path==='D:\\'){
     if(!retryDrive){retryDrive=true;return {ok:false,status:403,text:async()=> '没有读取权限'};}
     return {ok:true,json:async()=>({Entries:[],Total:0})};
   }
   if(route==='list'&&body.DirectoriesOnly&&body.Path===wsl)return {ok:true,json:async()=>({Entries:[{Name:'etc',Path:wsl+'\\etc',Dir:true}],Total:1})};
   if(route==='list'&&body.Path===host)return {ok:true,json:async()=>({Path:host,Parent:'',Entries:[{Name:'团队',Path:share,Dir:true,Kind:'network-share'}],Total:1})};
   if(route==='list'&&body.Path===share)return {ok:true,json:async()=>({Path:share,Parent:host,Entries:[],Total:0})};
 }});
 await wait(()=>!windows.$('explorerWSLList').hidden,'read Windows locations');
 assert.deepEqual([...windows.d.querySelectorAll('.sidebar-locations > section')].map(section=>section.id),['systemLocations','explorerRoots','explorerNetwork','quickAccess']);
 assert.equal(windows.$('computerHome').textContent,'此电脑');
 const distributions=windows.$('explorerWSLList');
 const userFolder=windows.$('explorerUserFolder');
 assert.equal(userFolder.nextElementSibling,windows.$('roots'));
 assert.equal(userFolder.querySelector('.computer-drive').textContent,'Test');
 assert(!windows.calls.some(c=>c.route==='list'&&c.body.Path===home));
 assert.equal(distributions.previousElementSibling,windows.$('roots'));
 assert(!windows.d.querySelector('[data-sidebar-group=wsl]'));
 assert(!windows.$('explorerPlacesRefresh').hidden);
 const drive=windows.$('roots').querySelector('.computer-drive');
 assert.equal(drive.querySelector('.location-name').textContent,'系统 (C:)');
 assert.equal(drive.querySelector('progress').value,95);
 assert.match(drive.title,/5 B 可用 \/ 100 B/);
 assert(!windows.$('roots').lastElementChild.querySelector('progress'));
 const controls=button=>windows.$(button.getAttribute('aria-controls'));
 const diskToggle=drive.previousElementSibling,diskFolders=controls(diskToggle);
 assert(diskFolders.hidden);
 assert(!windows.calls.some(c=>c.route==='list'&&c.body.DirectoriesOnly&&c.body.Path==='C:\\'),'no disk reads before expansion');
 diskToggle.click();await wait(()=>diskFolders.querySelector('.computer-folder'),'expanded disk lists folders');
 assert.equal(diskToggle.getAttribute('aria-expanded'),'true');
 const child=diskFolders.querySelector('.computer-folder');
 child.previousElementSibling.click();
 await wait(()=>controls(child.previousElementSibling).querySelector('.computer-folder')?.textContent==='归档','nested folder expands on demand');
 diskFolders.querySelector('.computer-branch-action').click();
 await wait(()=>[...diskFolders.querySelectorAll('.computer-folder')].some(folder=>folder.dataset.path===secondFolder),'folder list supports further pages');
 child.click();await wait(()=>windows.$('location').value===firstFolder,'sidebar folder opens in the main pane');
 const secondToggle=windows.$('roots').lastElementChild.querySelector('.computer-branch-toggle');
 secondToggle.click();await wait(()=>controls(secondToggle).querySelector('.computer-branch-action')?.textContent==='重试','unavailable disk can be retried');
 controls(secondToggle).querySelector('.computer-branch-action').click();
 await wait(()=>controls(secondToggle).textContent==='没有子文件夹','empty disk shows an empty state');
 secondToggle.click();assert(controls(secondToggle).hidden);
 windows.$('rootsToggle').click();assert(windows.$('roots').hidden&&distributions.hidden&&userFolder.hidden);
 windows.$('rootsToggle').click();assert(!windows.$('roots').hidden&&!distributions.hidden&&!userFolder.hidden);
 await wait(()=>!windows.$('roots').hasAttribute('aria-busy'),'reopened disk list refreshes');
 assert(!diskFolders.hidden&&diskFolders.isConnected,'refresh preserves the expanded branch');
 windows.$('roots').querySelector('.computer-drive').click();
 await wait(()=>windows.$('location').value==='C:\\','sidebar drive opens its root');
 windows.$('computerHome').click();
 await wait(()=>windows.$('computerHome').classList.contains('active'),'computer label opens the drive overview');
 assert(!windows.calls.some(c=>c.route==='list'&&c.body.Path===wsl),'rendering locations must not start a distro');
 const wslToggle=distributions.querySelector('.computer-branch-toggle');
 wslToggle.click();await wait(()=>controls(wslToggle).querySelector('.computer-folder')?.textContent==='etc','read distro folders on demand');
 windows.$('explorerPlacesRefresh').click();
 await wait(()=>!windows.$('explorerPlacesRefresh').disabled,'refresh Windows locations');
 assert(wslToggle.isConnected&&!controls(wslToggle).hidden,'refresh preserves expanded distro');
 wslToggle.click();assert(controls(wslToggle).hidden);
 assert(windows.$('explorerNetworkList').hidden);
 distributions.querySelector('.explorer-place-open').click();
 await wait(()=>windows.$('location').value===wsl,'open WSL directory');
 assert.deepEqual([...windows.$('crumbs').querySelectorAll('.path-segment-link')].map(b=>b.textContent),['Ubuntu-22.04']);
 windows.$('explorerNetworkAdd').click();
 assert(windows.$('explorerNetworkDialog').open);
 const saveNetworkPath=value=>{
   windows.$('explorerNetworkPath').value=value;
   windows.$('explorerNetworkBookmark').click();
 };
 saveNetworkPath('invalid');
 await wait(()=>!windows.$('explorerNetworkError').hidden,'server validation shown in dialog');
 assert(windows.$('explorerNetworkDialog').open);
 saveNetworkPath(host);
 await wait(()=>!windows.$('explorerNetworkDialog').open&&windows.$('explorerNetworkList').querySelector('.explorer-place-remove'),'saved network location visible');
 const networkButtons=()=>[...windows.$('explorerNetworkList').querySelectorAll('.explorer-place-open')];
 networkButtons().find(b=>b.dataset.path===host).click();
 await wait(()=>windows.$('location').value===host,'enumerate SMB server');
 assert(windows.$('newFolder').disabled&&windows.$('upload').disabled&&windows.$('openLocal').disabled);
 assert(!windows.d.querySelector('.entry-size'),'server rows must not offer recursive size calculation');
 windows.d.querySelector('.entry-open').dispatchEvent(new windows.w.MouseEvent('dblclick',{bubbles:true,cancelable:true}));
 await wait(()=>windows.$('location').value===share,'open SMB share');
 assert.deepEqual([...windows.$('crumbs').querySelectorAll('.path-segment-link')].map(b=>b.textContent),['NAS','团队']);
 windows.$('up').click();await wait(()=>windows.$('location').value===host,'share parent is SMB server');
 windows.$('explorerNetworkList').querySelector('.explorer-place-remove').click();await wait(()=>!networkButtons().some(b=>b.dataset.path===host),'remove bookmark only');
 assert(networkButtons().some(b=>b.dataset.path===mapped),'mapped system drive remains available');
 windows.$('rootsToggle').click();
 places.WSL=[];windows.$('explorerPlacesRefresh').click();
 await wait(()=>!distributions.childElementCount,'removed distributions disappear on refresh');
 assert(distributions.hidden&&userFolder.hidden,'refresh respects folded computer section');
 windows.$('rootsToggle').click();
 assert(distributions.hidden&&!userFolder.hidden,'no empty WSL section after expansion');
 await wait(()=>!windows.$('roots').hasAttribute('aria-busy'),'finish reopening drives before closing the window');
 assert(!windows.calls.some(c=>c.route==='mutate'));
 assert.equal(windows.errors.length,0,windows.errors.join('\n'));windows.dom.window.close();
 const remote=setup(true,{remoteAdmin:true,windowsShell:true});await ready(remote);
 await go(remote,'E:\\demo');context(remote,1);
 assert(!remote.$('nativeMore')&&!remote.calls.some(c=>c.route==='explorer-shell'),'remote administrators cannot preload host commands');
 assert(remote.$('explorerUserFolder').hidden&&remote.$('explorerWSLList').hidden&&remote.$('explorerPlacesRefresh').hidden&&remote.$('explorerNetwork').hidden);
 assert(!remote.calls.some(c=>c.route==='windows-locations'));remote.dom.window.close();
 const base='E:\\demo',album=base+'\\相册',long=album+'\\季度\\待归档';
 let delayedResolve,delayedSignal;
 const pathBar=setup(true,{requestHook:({route,body,signal})=>{
   if(route!=='list'||!body.DirectoriesOnly)return;
   if(body.Path===base)return{ok:true,json:async()=>({Total:2,Entries:[{Name:'相册',Path:album,Dir:true},{Name:'sample.txt',Path:base+'\\sample.txt'}]})};
   if(body.Path===album){delayedSignal=signal;return new Promise(resolve=>delayedResolve=resolve)}
 }});
 await ready(pathBar);await go(pathBar,album);
 const editor=pathBar.$('explorerPathEditor'),menu=pathBar.$('explorerPathMenu'),crumbs=pathBar.$('crumbs');
 assert(editor.hidden);
 assert.deepEqual([...crumbs.querySelectorAll('.path-segment-link')].map(b=>b.textContent),['E:','demo','相册']);
 assert.equal(crumbs.querySelector('[aria-current=location]').dataset.dropFolder,album);
 crumbs.click();assert(!editor.hidden);assert.equal(pathBar.d.activeElement,pathBar.$('location'));
 const key=(name,options={})=>pathBar.d.dispatchEvent(new pathBar.w.KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true,...options}));
 key('Escape');assert(editor.hidden);assert.equal(pathBar.d.activeElement,pathBar.$('explorerPathEdit'));
 key('l',{ctrlKey:true});assert(!editor.hidden);
 pathBar.$('location').value=base;
 pathBar.$('location').dispatchEvent(new pathBar.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 await wait(()=>editor.hidden&&pathBar.$('location').value===base,'address input resolves to breadcrumbs');
 crumbs.querySelector('[aria-label="查看 demo 的子文件夹"]').click();
 await wait(()=>menu.querySelector('button'),'folder menu lists subdirectories');
 assert.deepEqual([...menu.querySelectorAll('button')].map(b=>b.textContent),['相册']);
 menu.querySelector('button').click();await wait(()=>pathBar.$('location').value===album&&menu.hidden,'folder menu opens its directory');
 crumbs.querySelector('[aria-label="查看 相册 的子文件夹"]').click();
 await wait(()=>delayedResolve,'pending folder menu');key('Escape');assert(delayedSignal.aborted);
 delayedResolve({ok:true,json:async()=>({Total:0,Entries:[]})});assert(menu.hidden);
 pathBar.$('explorerPathRecent').click();assert([...menu.querySelectorAll('button')].some(b=>b.textContent===base));key('Escape');
 pathBar.$('explorerPathRoots').click();
 await wait(()=>[...menu.querySelectorAll('button')].some(b=>b.textContent==='C:\\'),'roots dropdown includes drives');key('Escape');
 let width=210;Object.defineProperty(crumbs,'clientWidth',{get:()=>width});
 const originalBounds=pathBar.w.HTMLElement.prototype.getBoundingClientRect;
 pathBar.w.HTMLElement.prototype.getBoundingClientRect=function(){
   if(this.classList.contains('path-segment')||this.id==='explorerPathOverflow')return{width:this.id==='explorerPathOverflow'?24:75};
   return originalBounds.call(this);
 };
 await go(pathBar,long);assert(!pathBar.$('explorerPathOverflow').hidden);
 const segments=[...crumbs.querySelectorAll('.path-segment')];
 assert(!segments[0].hidden&&!segments.at(-1).hidden&&segments.slice(1,-1).some(segment=>segment.hidden));
 pathBar.$('explorerPathOverflow').click();
 assert(menu.querySelector('button'),'omitted directories remain reachable');key('Escape');
 width=32;pathBar.w.dispatchEvent(new pathBar.w.Event('resize'));
 assert(!pathBar.$('explorerPathOverflow').hidden&&segments.every(s=>s.hidden),'tiny address bars keep a reachable menu instead of clipped path buttons');
 pathBar.$('explorerPathOverflow').click();
 assert(menu.querySelectorAll('button').length>=segments.length,'all collapsed locations remain reachable');key('Escape');
 width=450;pathBar.w.dispatchEvent(new pathBar.w.Event('resize'));assert(pathBar.$('explorerPathOverflow').hidden);
 assert.equal(pathBar.errors.length,0,pathBar.errors.join('\n'));pathBar.dom.window.close();
 const css=fs.readFileSync('web/explorer.css','utf8');assert(css.includes('.sticky-navigation{position:sticky;top:0'));assert(css.includes('.sticky-navigation .tabs-row{position:static'));
 console.log('PASS: remembered sidebar/page size/sort, tooltips, safe context menu, keyboard access, multiselection, top navigation and guest isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
