const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
const reply=value=>({ok:true,json:async()=>value});
const folder='E:\\fixture';
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));

async function fixture(length){
  let files=Array.from({length},(_,i)=>({Name:i+'.jpg',Path:folder+'\\'+i+'.jpg',Kind:'image',Size:100+i}));
  let version=0,notify;
  const state={};
  const test=setup(true,{preferencesStore:{value:{pageSize:50}},requestHook:async({route,body})=>{
    if(route==='directory-watch')return new Promise(resolve=>{notify=()=>resolve(reply({Changed:true}))});
    if(route==='mutate'){
      assert.equal(body.Action,'delete');
      assert.equal(body.Permanent,false,'ordinary deletion must always request the Recycle Bin');
      if(state.fail===body.Path)return {ok:false,status:400,text:async()=>'failed'};
      files=files.filter(item=>item.Path!==body.Path);
      state.concurrent?.(files);
      notify?.();await settle(); // Shell notification while the deletion is busy.
      return reply({OK:true});
    }
    if(route==='list'&&body.Path===folder&&!body.DirectoriesOnly){
      const visible=files.filter(item=>item.Name.includes(body.Search||''));
      const Offset=body.Offset>=visible.length?Math.max(0,body.Offset-body.PageSize):body.Offset;
      const Version='v'+(++version);
      return reply({Path:folder,Offset,Total:visible.length,WatchStamp:Version,
        Entries:visible.slice(Offset,Offset+body.PageSize).map(file=>({...file,Version}))});
    }
  }});
  const {$,w,d,calls}=test;
  Object.defineProperty(d,'hidden',{value:false,configurable:true});
  await wait(()=>$('entries').querySelector('.entry'),'home');
  $('location').value=folder;$('go').click();
  await wait(()=>notify&&!$('newFolder').disabled,'watched folder');await settle();
  const cards=()=>[...$('entries').querySelectorAll('.entry')];
  const lists=()=>calls.filter(c=>c.route==='list'&&c.body.Path===folder&&!c.body.DirectoriesOnly);
  async function remove(...indexes){
    const before=lists().length;
    for(const index of indexes)cards()[index].querySelector('.entry-open').dispatchEvent(new w.MouseEvent('click',{bubbles:true,ctrlKey:true}));
    const pending=$('remove').onclick();
    assert(!$('deleteDialog').open,'ordinary deletion does not ask for confirmation');
    await pending;await settle();
    assert.equal(lists().length,before+1);
    assert(lists().at(-1).body.Force);
    assert.deepEqual(test.errors,[]);
  }
  return {...test,cards,lists,remove,state};
}

(async()=>{
  {
    const t=await fixture(2);
    const {$,calls}=t;
    t.cards()[0].querySelector('.entry-open').click();
    $('removePermanent').click();
    assert($('deleteDialog').open);
    assert.match($('deleteHeading').textContent,/永久删除.*无法撤销/);
    assert.equal($('deleteNames').textContent,'0.jpg');
    // Simulate a watcher updating a file in place while confirmation is open.
    t.cards()[0].explorerEntry.Version='changed';
    await $('deleteSave').onclick();
    assert($('deleteDialog').open&&$('deleteError').textContent);
    $('deleteCancel').click();
    await $('deleteSave').onclick();
    assert(!calls.some(c=>c.route==='mutate'),'stale or cancelled confirmation cannot submit a delete');
    t.w.close();
  }
  {
    const t=await fixture(54);
    t.$('next').click();await wait(()=>t.cards().length===4,'second page');await settle();
    const [deleted,kept]=t.cards(),img=kept.querySelector('img'),oldVersion=kept.explorerEntry.Version;
    t.w.scrollY=180;t.w.scrollTo=({top})=>{t.w.scrollY=top};
    kept.getBoundingClientRect=()=>({top:deleted.isConnected?40:10,bottom:100});
    await t.remove(0,2);
    const requests=t.lists().length;
    await new Promise(resolve=>setTimeout(resolve,450)); // Past the blocked watcher retry.
    assert.equal(t.lists().length,requests);
    assert.equal(t.cards().length,2);
    assert.equal(t.cards()[0],kept);
    assert.equal(kept.querySelector('img'),img);
    assert.notEqual(kept.explorerEntry.Version,oldVersion);
    assert.equal(t.w.scrollY,150);
    assert.equal(t.lists().at(-1).body.Offset,50);
    assert.equal(t.$('page').textContent,'2 / 2');
    assert(t.$('remove').disabled);
    const expected=kept.explorerEntry.Version;
    await t.remove(0);
    assert.equal(t.calls.filter(c=>c.route==='mutate').at(-1).body.Version,expected);
    await t.remove(0);
    assert.equal(t.$('page').textContent,'1 / 1');assert.equal(t.cards().length,50);
    t.w.close();
  }
  {
    const t=await fixture(51);
    const kept=t.cards()[1],img=kept.querySelector('img');
    await t.remove(0);
    assert.equal(t.cards().length,50);
    assert.equal(t.cards()[0],kept);
    assert.equal(t.cards()[0].querySelector('img'),img);
    assert.equal(t.cards().at(-1).explorerEntry.Name,'50.jpg');
    t.w.close();
  }
  {
    const t=await fixture(1);
    await t.remove(0);
    assert.equal(t.cards().length,0);
    assert(t.$('entries').querySelector('.empty'));
    assert.equal(t.$('page').textContent,'0 / 0');
    t.w.close();
  }
  {
    const t=await fixture(4);
    t.$('search').value='.jpg';
    t.state.concurrent=files=>{files[0].Size=999;files.reverse()};
    await t.remove(0);
    assert.equal(t.lists().at(-1).body.Search,'.jpg');
    assert.equal(t.cards()[0].explorerEntry.Name,'3.jpg');
    assert.equal(t.cards().at(-1).explorerEntry.Size,999);
    t.state.concurrent=null;
    t.state.fail=t.cards()[1].dataset.path;
    await t.remove(0,1);
    assert.equal(t.cards().length,2);
    assert.equal(t.cards()[0].dataset.path,t.state.fail);
    assert.match(t.$('notice').textContent,/删除未全部完成/);
    t.w.close();
  }
  console.log('PASS: delete retains matching thumbnails and scroll, coalesces watch events and reconciles pages, filters, edits and partial failures');
})().catch(error=>{console.error(error);process.exitCode=1});
