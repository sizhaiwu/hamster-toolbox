const fs=require('node:fs'),assert=require('node:assert/strict'),{setup,wait,delay,ID}=require('./docker-fixture.cjs');
(async()=>{
 let release=null,first=true;
 const t=setup({local:true},async q=>{
  if(q.Action==='container-settings')return{ID,Name:'/range-demo',State:{Status:'running'},Config:{},Ports:{},Networks:{},Mounts:[],Supported:true};
  if(q.Action==='logs'){if(first){first=false;return new Promise(r=>release=r)}return{Text:'latest selected range'}};
 }),{$,w,d,calls}=t;
 w.eval(fs.readFileSync('web/docker-container.js','utf8'));w.eval(fs.readFileSync('web/docker-inspector.js','utf8'));
 try{
  await wait(()=>$('overviewCards').children.length===4,'initial');t.clickPage('containers');await wait(()=>[...$('resourceTable').querySelectorAll('button')].some(b=>b.textContent==='详情'),'listing');[...$('resourceTable').querySelectorAll('button')].find(b=>b.textContent==='详情').click();await wait(()=>d.querySelector('[data-container-tab=logs]'),'details');d.querySelector('[data-container-tab=logs]').click();await wait(()=>release,'initial pending log read');
  const controls=d.querySelector('.container-reader-controls'),range=controls.querySelector('select');controls.querySelector('input[type=checkbox]').checked=false;
  range.value='7';range.dispatchEvent(new w.Event('change'));range.value='3';range.dispatchEvent(new w.Event('change'));release({Text:'stale old range'});
  await wait(()=>d.querySelector('.container-log-output')?.textContent==='latest selected range','latest selection read even without auto refresh');
  const reads=calls.filter(q=>q.Action==='logs');assert.equal(reads.length,2,'range changes coalesce while a read is pending');assert(Math.abs(Date.parse(reads[1].Since)-(Date.now()-3*86400000))<10000);assert(!d.querySelector('.container-log-output').textContent.includes('stale'));
  $('containerManageDialog').close();await delay(10);assert.equal(t.errors.length,0,t.errors.join('\n'));console.log('PASS log range feedback: latest date selection queued during in-flight reads, coalesced requests and auto-refresh-off handling');
 }finally{w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
