const assert=require('node:assert/strict');
const test=require('node:test');
const {setup,wait}=require('./explorer-check.cjs');

const target='P:\\archive';
const source=(Name,Dir=false)=>({Name,Dir,Path:'E:\\incoming\\'+Name,Version:'v-'+Name,Size:128});
const files=n=>Array.from({length:n},(_,i)=>source('file'+i+'.txt'));
const conflict=(Rel='.',extra={})=>({
 Rel,Size:10,ExistingSize:20,Dir:false,ExistingDir:false,Same:false,
 Modified:'2026-01-02T12:00:00Z',ExistingModified:'2026-01-01T12:00:00Z',...extra
});
const plansFor=items=>items.map(({Version},Index)=>({Index,ID:'plan-'+Version,Conflicts:[conflict()]}));
const success=value=>({ok:true,status:200,json:async()=>value});
const failure=(status,message)=>({ok:false,status,text:async()=>message});

async function fixture(t,preview,transferHook){
 const ui=setup(true,{
  extraScript:'window.qaTransfer=transferResources',
  transferPreviewHook:({body})=>body.Release?success({OK:true}):preview(body),
  transferHook,
  requestHook:({route,body})=>{
   if(route!=='transfer-batch')return;
   return {ok:true,body:new ReadableStream({start(controller){
    controller.enqueue(new TextEncoder().encode(JSON.stringify({Finished:true,Copied:body.Items.length})+'\n'));
    controller.close();
   }})};
  }
 });
 const {w,d,$,calls}=ui;
 t.after(()=>{w.close();assert.deepEqual(ui.errors,[])});
 await wait(()=>$('entries').children.length,'initial listing');
 const previews=()=>calls.filter(c=>c.route==='transfer-preview'&&c.body.Items).map(c=>c.body);
 const releases=()=>calls.filter(c=>c.route==='transfer-preview'&&c.body.Release).map(c=>c.body.Release);
 const writes=()=>calls.filter(c=>['transfer','transfer-batch'].includes(c.route)).map(c=>c.body);
 const dialog=()=>d.querySelector('dialog.transfer-comparison[open]');
 async function compare(items,action='copy'){
  const pending=w.qaTransfer(items,target,action);
  await wait(dialog,'comparison dialog');
  assert.equal(d.querySelectorAll('.transfer-conflict-dialog[open]').length,1);
  assert.deepEqual(writes(),[],'no item may be written before confirmation');
  const box=dialog();
  return {
   box,rows:()=>[...box.querySelectorAll('.conflict-row')],
   bulk:policy=>box.querySelector('.conflict-bulk [data-policy="'+policy+'"]').click(),
   confirm:async()=>{box.querySelector('.dialog-actions .primary').click();await pending},
   cancel:async()=>{box.querySelector('.dialog-actions button:not(.primary)').click();await pending}
  };
 }
 return {compare,previews,releases,writes,d,$,run:w.qaTransfer};
}

test('one preflight combines top-level and nested names and preserves per-plan choice order',async t=>{
 const items=[source('new.txt'),source('old.txt'),source('folder',true),source('merge',true)];
 const {compare,writes,previews,releases}=await fixture(t,()=>success({Plans:[
  {Index:1,ID:'top',Conflicts:[conflict()]},
  {Index:2,ID:'children',Merge:true,Conflicts:[
   conflict('sub/a.jpg'),conflict('sub/b.jpg',{ExistingModified:'2026-01-03T00:00:00Z'})
  ]},
  {Index:3,ID:'empty-merge',Merge:true,Conflicts:[]}
 ]}));
 const {box,rows,bulk,confirm}=await compare(items);
 assert.deepEqual(previews(),[{Action:'copy',Items:items.map(({Name,Path,Version})=>({Path,Version,Target:target+'\\'+Name}))}]);
 assert.equal(box.querySelector('.conflict-summary').title,target);
 assert.deepEqual(rows().map(row=>row.querySelector('.conflict-name').textContent),['old.txt','folder\\sub\\a.jpg','folder\\sub\\b.jpg']);
 assert(rows()[0].querySelectorAll('.conflict-meta')[0].querySelector('.conflict-newer'));
 assert(rows()[2].querySelectorAll('.conflict-meta')[1].querySelector('.conflict-newer'));
 assert(rows().every(row=>row.querySelector('[data-policy=rename][aria-pressed=true]')),'default keeps both');
 assert(box.querySelector('.conflict-retention').hidden);
 bulk('overwrite');
 assert.equal(box.querySelector('.dialog-actions .primary').textContent,'替换且不备份');
 assert(!box.querySelector('.conflict-retention').hidden);
 assert(!box.querySelector('#keepReplacedFiles').checked);
 box.querySelector('#keepReplacedFiles').click();
 assert.equal(box.querySelector('.dialog-actions .primary').textContent,'继续');
 rows()[1].querySelector('[data-policy=skip]').click();
 rows()[2].querySelector('[data-policy=rename]').click();
 assert.equal(writes().length,0);
 await confirm();
 assert.deepEqual(writes().map(body=>body.Path),items.map(item=>item.Path));
 assert(!writes()[0].Plan);
 assert.deepEqual(writes().slice(1).map(({Conflict,Plan,Policies})=>[Conflict,Plan,Policies]),[
  ['planned','top',['overwrite']],['planned','children',['skip','rename']],['planned','empty-merge',[]]
 ]);
 assert.deepEqual(releases(),[]);
});

test('bulk actions never overwrite the same file or a different entry type',async t=>{
 const items=[source('self.txt'),source('mismatch.txt'),source('ordinary.txt')];
 const {compare,writes}=await fixture(t,()=>success({Plans:[
  {Index:0,ID:'self',Conflicts:[conflict('.',{Same:true})]},
  {Index:1,ID:'mismatch',Conflicts:[conflict('.',{ExistingDir:true})]},
  {Index:2,ID:'ordinary',Conflicts:[conflict()]}
 ]}));
 const {rows,bulk,confirm}=await compare(items,'move');
 assert(rows()[0].querySelector('[data-policy=skip][aria-pressed=true]'));
 assert(rows()[0].querySelector('[data-policy=rename]').disabled);
 for(const row of rows().slice(0,2))assert(row.querySelector('[data-policy=overwrite]').disabled);
 bulk('overwrite');await confirm();
 assert.deepEqual(writes().map(body=>body.Policies),[['skip'],['rename'],['replace']]);
});

for(const policy of ['rename','overwrite','skip']){
 test('bulk '+policy+' covers unmounted rows and uses batch-local indexes beyond 64 items',async t=>{
  const items=files(67);
  const {compare,previews,writes}=await fixture(t,body=>success({Plans:plansFor(body.Items)}));
  const {rows,bulk,confirm}=await compare(items);
  assert.deepEqual(previews().map(batch=>batch.Items.length),[64,3]);
  assert(rows().length<items.length,'large dialogs initially mount only a subset');
  bulk('skip');bulk(policy);await confirm();
  assert.deepEqual(writes().map(({Path,Plan,Policies})=>[Path,Plan,Policies]),items.map(item=>[item.Path,'plan-'+item.Version,[policy==='overwrite'?'replace':policy]]));
 });
}

test('cancel writes nothing and releases all plan handles in bounded batches',async t=>{
 const items=files(65);
 const {compare,releases,writes,d}=await fixture(t,body=>success({Plans:plansFor(body.Items)}));
 const {bulk,cancel}=await compare(items,'move');
 bulk('overwrite');await cancel();
 assert(!d.querySelector('.transfer-comparison'));
 assert.deepEqual(writes(),[]);
 assert.deepEqual(releases().map(ids=>ids.length),[64,1]);
 assert.deepEqual(releases().flat(),items.map(item=>'plan-'+item.Version));
});

test('keep-both reserves later targets even if later batches have no conflicts',async t=>{
 const items=[source('a.txt'),...files(127),source('a (2).txt')];
 const {compare,previews,writes}=await fixture(t,body=>success({Plans:body.Items[0].Version===items[0].Version
  ?[{Index:0,ID:'first',Conflicts:[conflict()]}]:[]}));
 const {confirm}=await compare(items,'move');
 assert.deepEqual(previews().map(batch=>batch.Continue),[undefined,'first','first']);
 await confirm();
 assert.deepEqual(writes()[0].Policies,['rename']);
 assert.equal(writes().at(-1).Target,target+'\\a (2).txt');
});

test('failed later preflight never starts the first batch and releases earlier plans',async t=>{
 const items=files(65);
 const {run,writes,releases,$}=await fixture(t,body=>body.Items.length===64
  ?success({Plans:plansFor(body.Items)}):failure(500,'preview failed'));
 await run(items,target,'copy');
 assert.deepEqual(writes(),[]);
 assert.deepEqual(releases().flat(),items.slice(0,64).map(item=>'plan-'+item.Version));
 assert.match($('notice').textContent,/preview failed/);
});

test('a stale plan cannot fall back to an unplanned overwrite or a second prompt',async t=>{
 const {compare,writes,d,$}=await fixture(t,body=>success({Plans:plansFor(body.Items)}),()=>failure(409,'destination changed'));
 const {bulk,confirm}=await compare(files(2));
 bulk('overwrite');await confirm();
 assert.equal(writes().length,1);
 assert.equal(writes()[0].Conflict,'planned');
 assert(!d.querySelector('.transfer-conflict-dialog'));
 assert.match($('notice').textContent,/destination changed/);
});

test('small-file copy batches stop at each planned conflict',async t=>{
 const items=files(18);
 const {compare,writes}=await fixture(t,()=>success({Plans:[{Index:8,ID:'middle',Conflicts:[conflict()]}]}));
 const {confirm}=await compare(items);await confirm();
 const requests=writes();
 assert.equal(requests.length,3);
 assert.deepEqual(requests[0].Items.map(i=>i.Path),items.slice(0,8).map(i=>i.Path));
 assert.equal(requests[1].Path,items[8].Path);
 assert.equal(requests[1].Plan,'middle');
 assert.deepEqual(requests[2].Items.map(i=>i.Path),items.slice(9).map(i=>i.Path));
});
