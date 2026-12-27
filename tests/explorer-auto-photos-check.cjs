const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
const album='E:\\album',docs='E:\\docs';
const store={value:{version:1,view:'compact',pageSize:50,tileSize:180,favorites:[]}};
const listHook=({body})=>{
  if(!body.Path)return;
  // The visible page contains only folders. Use the server's whole-directory decision.
  const Entries=Array.from({length:50},(_,i)=>({Path:body.Path+'\\'+i,Name:String(i),Dir:true,Kind:'file'}));
  return {ok:true,json:async()=>({Path:body.Path,Entries,Offset:body.Offset||0,Total:150,
    ...(body.DetectMedia&&{MediaMajority:body.Path===album})})};
};
const ready=t=>wait(()=>t.$('entries').children.length&&t.$('cancelSearch').hidden,'listing ready');
async function enter(t,path){
  t.$('location').value=path;t.$('go').click();await ready(t);
  assert.equal(t.$('location').value,path);
}
const has=(t,cls)=>t.$('entries').classList.contains(cls);
const lastList=t=>t.calls.filter(c=>c.route==='list').at(-1).body;
async function change(t,id){
  const control=t.$(id);
  assert(!control.disabled,id);
  control.click();
  await wait(()=>!t.$('rememberLayouts').disabled&&t.$('cancelSearch').hidden,id+' saved');
}
async function testLocal(){
  const t=setup(true,{preferencesStore:store,listHook,globalFeedback:true});
  try{
    await ready(t);await enter(t,album);
    assert(has(t,'compact'));assert.equal(lastList(t).DetectMedia,undefined);
    assert(!t.$('autoPhotoFolders').checked);
    await change(t,'autoPhotoFolders');
    assert(store.value.autoPhotoFolders&&has(t,'photos'));
    assert.equal(t.$('browseDefaultView').value,'compact');
    assert(!store.value.folderLayouts?.length,'inference must not create manual memory');
    t.$('next').click();await ready(t);assert(has(t,'photos'));
    await enter(t,docs);assert(has(t,'compact'));
    t.$('back').click();await ready(t);assert(has(t,'photos'));
    t.d.querySelector('.layout-shortcut[data-layout=columns]').click();
    await wait(()=>store.value.folderLayouts?.[0]?.layout?.view==='columns','manual view saved');
    await enter(t,docs);await enter(t,album);assert(has(t,'columns'),'manual folder wins');
    await change(t,'rememberLayouts');assert(has(t,'photos'));
    await change(t,'rememberLayouts');assert(has(t,'columns'));
    await change(t,'forgetLayout');assert(has(t,'photos'),'forget returns to detected view');
    t.$('browseDefaultView').value='list';
    t.$('browseDefaultView').dispatchEvent(new t.w.Event('change'));
    assert(has(t,'photos'),'changing default preserves media fallback');
    t.$('newTab').click();await ready(t);assert(has(t,'photos'),'new tab restores inferred view');
    await enter(t,docs);assert(has(t,'list')&&!has(t,'photos'));
    t.d.querySelector('.tab-label').click();await ready(t);assert(has(t,'photos'));
    await change(t,'autoPhotoFolders');assert(has(t,'list'));
    assert.equal(store.value.view,'list');assert.equal(store.value.autoPhotoFolders,false);
    assert.deepEqual(t.errors,[]);
  }finally{t.w.close()}
}
async function testGuest(){
  const t=setup(false,{globalFeedback:true,listHook:({body})=>({ok:true,json:async()=>({
    Path:'',Total:1,Entries:[{Name:'sample.jpg',Path:'sample.jpg',Kind:'image'}],...(body.DetectMedia&&{MediaMajority:true})
  })})});
  try{
    await ready(t);await change(t,'autoPhotoFolders');assert(has(t,'photos'));
    assert(JSON.parse(t.w.localStorage.getItem('hamster.files.view')).autoPhotoFolders);
    assert(!t.calls.some(c=>c.route==='preferences'));
    assert.deepEqual(t.errors,[]);
  }finally{t.w.close()}
}
(async()=>{
  await testLocal();await testGuest();
  console.log('PASS auto photo folders, whole-list detection, layout priority, navigation and guest storage');
})().catch(error=>{console.error(error);process.exitCode=1});
