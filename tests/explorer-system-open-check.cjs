const assert=require('node:assert/strict');
const {setup,wait,activateEntry}=require('./explorer-check.cjs');
const reply=data=>({ok:true,status:200,json:async()=>data});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function checkDrives(){
  let free=40,reads=0;
  const {w,d,$,calls,errors}=setup(true,{
    windowsShell:true,prepare(w){Object.defineProperty(w.document,'hidden',{value:false,configurable:true})},
    extraScript:'window.ops=explorerOperations;',
    requestHook({route}){
      if(route==='drive-space'){reads++;return reply({'C:\\':{Total:100*2**30,Free:free*2**30}})}
    }
  });
  try{
    await wait(()=>d.querySelector('#roots .computer-drive-space'),'sidebar');
    const branch=d.querySelector('#roots .computer-branch'),toggle=branch.querySelector('.computer-branch-toggle');
    const bar=branch.querySelector('progress'),home=d.querySelector('#entries .entry');
    assert.equal(bar.value,95);
    toggle.click();await wait(()=>toggle.getAttribute('aria-expanded')==='true','expanded drive');
    const before=calls.filter(c=>c.route==='list').length;
    for(let i=0;i<5;i++)w.dispatchEvent(new w.Event('focus'));
    await wait(()=>bar.value===60,'focus updates usage');
    assert.equal(reads,1);
    assert(!bar.classList.contains('disk-low-space'));
    assert.match(branch.querySelector('.computer-drive').title,/40.00 GiB/);
    assert.equal(home.querySelector('progress').value,60);
    free=5;w.ops.finish(w.ops.begin('删除','test'));
    await wait(()=>bar.value===95,'operation refresh');
    assert.equal(home.querySelector('progress').value,95);
    assert.equal(toggle.getAttribute('aria-expanded'),'true');
    assert.equal(home,d.querySelector('#entries .entry'));
    assert.equal(calls.filter(c=>c.route==='list').length,before);
    Object.defineProperty(d,'hidden',{value:true,configurable:true});
    w.dispatchEvent(new w.Event('focus'));await delay(300);assert.equal(reads,2);
    assert.deepEqual(errors,[]);
  }finally{w.close()}
}
async function checkOpen(remoteAdmin){
  const media={TextOpenMode:'system',ImagePreviewMode:'current',VideoPreviewMode:'system'};
  const {w,d,$,calls,errors}=setup(true,{windowsShell:true,remoteAdmin,
    prepare(w){w.toolboxSettings=media},
    extraEntries:[{Name:'movie.mp4',Kind:'video',Path:'E:\\demo\\movie.mp4',Size:22}],
    openWithHook:async()=>reply({OK:true})
  });
  const opened=()=>calls.filter(c=>c.route==='open-with');
  try{
    await wait(()=>$('entries').children.length,'drives');
    $('location').value='E:\\demo';$('go').click();
    await wait(()=>$('entries').children.length===5,'folder');
    const entry=i=>$('entries').children[i].querySelector('.entry-open');
    activateEntry(entry(3));await delay(30);
    if(remoteAdmin){
      assert.equal(opened().length,0);assert($('viewer').open);return;
    }
    assert.deepEqual(opened()[0].body,{Path:'E:\\demo\\sample.txt',Version:'fixture-version',Default:true});
    assert(!$('viewer').open);
    entry(3).focus();
    entry(3).dispatchEvent(new w.KeyboardEvent('keydown',{key:' ',code:'Space',bubbles:true,cancelable:true}));
    assert($('viewer').open);$('viewer').close();
    activateEntry(entry(1));assert($('viewer').open);$('viewer').close();
    activateEntry(entry(4));await delay(30);
    assert.equal(opened().length,2);assert.equal(opened()[1].body.Path,'E:\\demo\\movie.mp4');
    media.ImagePreviewMode='system';
    activateEntry(entry(1));await delay(30);
    assert.equal(opened().length,3);
    assert.deepEqual(errors,[]);
  }finally{w.close()}
}
(async()=>{
  await checkDrives();await checkOpen(false);await checkOpen(true);
  console.log('PASS drive updates, focus coalescing, stable tree and listing, system open, Space preview, media overrides and remote isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
