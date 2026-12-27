const assert=require('node:assert/strict');
const test=require('node:test');
const {setup,wait}=require('./explorer-check.cjs');

const source='E:\\incoming',destination='P:\\archive';
const entry=(dir,name,folder=false)=>({
 Name:name,Path:dir+'\\'+name,Dir:folder,Kind:folder?'file':'text',Size:folder?0:20,Version:dir+'-'+name
});
const conflict={ok:false,status:409,json:async()=>({Dir:false,Same:false,Expected:'existing-version'})};
function finished(result){
 return {ok:true,body:new ReadableStream({start(controller){
  controller.enqueue(new TextEncoder().encode(JSON.stringify({Finished:true,...result})+'\n'));
  controller.close();
 }})};
}

async function fixture(t,items,existing,transfer){
 const listing=existing.map(name=>entry(destination,name));
 const ui=setup(true,{
  extraScript:'window.qaMove=(items,target)=>transferResources(items,target,"move")',
  listHook:({body})=>{
   const files=body.Path===source?items:body.Path===destination?listing:null;
   if(!files)return;
   const Entries=files.filter(item=>!body.DirectoriesOnly||item.Dir).map(item=>({...item}));
   return {ok:true,json:async()=>({Path:body.Path,Parent:'',Entries,Total:Entries.length,Offset:0})};
  },
  transferHook:({body})=>transfer(body,listing)
 });
 t.after(()=>{ui.dom.window.close();assert.deepEqual(ui.errors,[])});
 const {$,d,w}=ui;
 const go=async path=>{
  $('location').value=path;$('go').click();
  await wait(()=>$('location').value===path&&!$('newFolder').disabled,'opened '+path);
 };
 const selected=()=>[...$('entries').querySelectorAll('.entry.selected')].map(row=>row.dataset.path).sort();
 const choose=async policy=>{
  await wait(()=>$('transferConflictPolicy'),'conflict choice');
  $('transferConflictPolicy').value=policy;
  d.querySelector('.transfer-conflict-dialog .primary').click();
 };
 await wait(()=>$('entries').children.length,'initial listing');
 return {$,go,selected,choose,move:(target=destination)=>w.qaMove(items,target)};
}

for(const action of ['cut','copy']){
 test(action==='cut'?'cut and paste selects all arrivals in the current folder':'copy and paste preserves the existing selection',async t=>{
  const items=[entry(source,'照片',true),entry(source,'notes.txt')];
  const requests=[];
  const {$,go,selected}=await fixture(t,items,['unrelated.txt'],(body,listing)=>{
   requests.push(body.Action);
   const item=items.find(x=>x.Path===body.Path);
   listing.push(entry(destination,item.Name,item.Dir));
   // Older servers omit TargetName. Without a conflict the source name is unambiguous.
   return finished(item.Dir?{TargetName:item.Name}:{});
  });
  await go(source);$('selectAll').click();$(action).click();
  await go(destination);$('entries').querySelector('.entry-open').click();
  const prior=[destination+'\\unrelated.txt'];
  assert.deepEqual(selected(),prior);
  $('paste').click();
  await wait(()=>$('entries').children.length===3&&!$('newFolder').disabled,'paste refreshed destination');
  const expectedAction=action==='cut'?'move':'copy';
  assert.deepEqual(requests,[expectedAction,expectedAction]);
  assert.deepEqual(selected(),action==='cut'?items.map(x=>destination+'\\'+x.Name).sort():prior);
 });
}

test('direct move selects only successful targets, excluding partial, failed and skipped items',async t=>{
 const items=[entry(source,'a.txt'),entry(source,'partial',true),entry(source,'busy.txt'),entry(source,'skip.txt'),entry(source,'b.txt')];
 const {go,selected,choose,move}=await fixture(t,items,['busy.txt','skip.txt'],(body,listing)=>{
  const item=items.find(x=>x.Path===body.Path);
  if(item.Name==='skip.txt')return body.Conflict==='skip'?finished({Skipped:1,SkippedPaths:[item.Path]}):conflict;
  if(item.Name==='busy.txt')return finished({Error:'in use',FailureKind:'busy',CanContinue:true,CanRetry:true});
  listing.push(entry(destination,item.Name,item.Dir));
  if(item.Dir)return finished({Error:'access denied',FailedPhase:'cleanup',CompletedPaths:[item.Path+'\\child.txt'],CanContinue:true});
  return finished({TargetName:item.Name});
 });
 await go(destination);
 const pending=move();await choose('skip');await pending;
 assert.deepEqual(selected(),[destination+'\\a.txt',destination+'\\b.txt']);
});

test('keep both selects the reported name, never a pre-existing file or a guessed legacy name',async t=>{
 const items=[entry(source,'one.txt'),entry(source,'two.txt')];
 const {go,selected,choose,move}=await fixture(t,items,['one.txt','two.txt'],(body,listing)=>{
  if(!body.Conflict)return conflict;
  assert.equal(body.Conflict,'rename');
  const legacy=body.Path===items[1].Path;
  const actual=legacy?'two (2).txt':'one (8).txt';
  listing.push(entry(destination,actual));
  return finished(legacy?{}:{TargetName:actual});
 });
 await go(destination);
 const pending=move();await choose('rename');await choose('rename');await pending;
 assert.deepEqual(selected(),[destination+'\\one (8).txt']);
});

test('moving to a different directory does not select a matching local name',async t=>{
 let sent;
 const {go,selected,move}=await fixture(t,[entry(source,'same.txt')],['same.txt'],body=>{
  sent=body.Target;
  return finished({TargetName:'same.txt'});
 });
 await go(destination);await move('P:\\other');
 assert.equal(sent,'P:\\other\\same.txt');
 assert.deepEqual(selected(),[]);
});

test('a background destination tab reveals the move once and respects subsequent selection changes',async t=>{
 const {go,selected,move,$}=await fixture(t,[entry(source,'moved.txt')],['existing.txt'],(body,listing)=>{
  listing.push(entry(destination,'moved.txt'));
  return finished({TargetName:'moved.txt'});
 });
 await go(destination);$('entries').querySelector('.entry-open').click();
 const tabs=()=>$('fileTabs').querySelectorAll('[role=tab]');
 $('newTab').click();await wait(()=>tabs().length===2&&!$('newFolder').disabled,'second tab');
 await go(source);await move();
 assert.equal($('location').value,source);
 tabs()[0].click();
 await wait(()=>$('location').value===destination&&!$('newFolder').disabled,'destination tab');
 assert.deepEqual(selected(),[destination+'\\moved.txt']);
 $('entries').querySelector('.entry-open').click();
 tabs()[1].click();await wait(()=>$('location').value===source&&!$('newFolder').disabled,'source tab');
 tabs()[0].click();await wait(()=>$('location').value===destination&&!$('newFolder').disabled,'return to destination');
 assert.deepEqual(selected(),[destination+'\\existing.txt']);
});
