const assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const dom=new JSDOM('<a id="openSchedules"></a>',{url:'http://localhost/?session=local',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
const tones=[],runs=[];
let poll;
w.setInterval=f=>{poll=f};
w.AudioContext=class {
  state='running';currentTime=0;destination={};
  createOscillator(){return{connect(){},frequency:{},start(){tones.push(this.frequency.value)},stop(){}}}
  createGain(){return{connect(){},gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}}}}
};
w.fetch=async(url)=>({ok:true,json:async()=>url==='/api/settings'?{TaskSound:true,TaskPopup:true}:{Active:2,Queued:5,Runs:runs}});
w.eval(fs.readFileSync('web/schedule-status.js','utf8'));
const run=(Status,Finished=new Date(Date.now()+1000).toISOString())=>runs.push({ID:String(runs.length),Status,Finished});
(async()=>{
  await new Promise(resolve=>setImmediate(resolve));
  w.document.dispatchEvent(new w.Event('pointerdown'));
  run('failed',new Date(0).toISOString());
  for(let i=0;i<12;i++)run('success');
  await poll();
  assert.equal(w.document.querySelectorAll('.schedule-toast').length,0);
  assert(w.document.querySelector('.schedule-badge').textContent.includes('5 等待'));
  assert.deepEqual(tones,[],'successful schedules and old history must be silent');
  run('success');
  await poll();
  assert.deepEqual(tones,[],'recurring successes must stay silent');
  run('success');run('failed');run('timeout');
  await poll();
  assert.deepEqual(tones,[330],'a mixed batch should sound once for failures');
  await poll();
  assert.deepEqual(tones,[330],'duplicate completion sounded again');
  w.toolboxSettings.TaskSound=false;
  run('failed');
  await poll();
  w.toolboxSettings.TaskSound=true;
  await poll();
  assert.deepEqual(tones,[330],'a muted failure must not sound later');
  console.log('PASS scheduler completion: silent successes, one optional failure tone per batch, no duplicates, queue badge retained');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>w.close());
