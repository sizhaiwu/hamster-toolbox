// Reuse the SSH fixtures. No user's shell, host, credentials or files are accessed.
const fs=require('node:fs'),vm=require('node:vm');
const harness=fs.readFileSync('tests/servers-check.cjs','utf8').split('(async()=>{')[0]
 .replace('Profiles:profiles,Commands:commands','Profiles:profiles,Commands:commands,Sessions:[{ID:"a",Name:"SSH A"},{ID:"b",Name:"SSH B"}]')
 .replace("case'probe':",`case'attach':
   if(q.ID==='missing')return {ok:false,status:400,text:async()=> '会话已结束'};
   return ok({ID:q.ID,Directory:'/'+q.ID,StreamURL:'/server-terminal?ticket='+q.ID});
   case'probe':`)
 .replace("case'files':","case'files':if(q.Path==='/slow')await new Promise(r=>setTimeout(r,100));")
 .replace("w.eval(fs.readFileSync('web/servers.js'",`w.sessionStorage.setItem('hamster.servers.active.v1','a');
   w.eval(fs.readFileSync('web/servers.js'`);
vm.runInNewContext(harness+`
(async()=>{
 try{
  const tabs=()=>$('sessionTabs').querySelectorAll('[role=tab]');
  const reads=()=>calls.filter(c=>c.Action==='files');
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const go=path=>{$('remotePath').value=path;$('remotePathForm').dispatchEvent(new w.Event('submit',{cancelable:true}))};
  await until(()=>tabs().length===2&&$('remoteFiles').children.length===100);
  assert.equal(reads().length,1,'background restoration should not trigger SFTP');
  assert.equal(reads()[0].ID,'a');
  $('fileSearch').value='f-';$('fileSearch').dispatchEvent(new w.Event('input'));
  $('fileNext').click();$('remoteFiles').scrollTop=34;
  $('uploadOverwrite').checked=true;
  tabs()[1].click();
  assert.equal($('fileSearch').value,'');assert(!$('uploadOverwrite').checked);
  await until(()=>$('remoteFiles').children.length===100);
  assert.equal($('remotePath').value,'/b');
  tabs()[0].click();tabs()[0].click();
  assert.equal($('fileSearch').value,'f-');
  assert.equal($('remoteFiles').children.length,50);
  assert.equal($('remoteFiles').scrollTop,34);
  assert.equal(reads().length,2,'switching back should hit cache');
  go('/slow');go('/slow');assert.equal(reads().length,3);
  assert($('uploadRemote').disabled);
  go('/fast');await until(()=>!$('uploadRemote').disabled);
  await wait(140);
  assert.equal($('remotePath').value,'/fast','out-of-order response');
  assert.equal($('fileSearch').value,'');
  $('refreshFiles').click();await until(()=>!$('uploadRemote').disabled);
  assert.equal(reads().length,5);
  $('toggleFiles').click();
  findButton($('serverList'),'连接').click();await until(()=>terms.length===3);
  assert.equal(reads().length,5,'closed file pane must not start SFTP');
  $('toggleFiles').click();await until(()=>reads().length===6);
  go('/slow');tabs()[1].click();await wait(140);
  assert.equal($('remotePath').value,'/b','inactive SFTP must not change visible directory');
  tabs()[2].click();assert.equal($('remotePath').value,'/slow');

  const original=w.fetch;
  let attempts=0;
  w.fetch=async(url,opts)=>{
   if(JSON.parse(opts.body).Action==='attach'&&++attempts<3)throw Error('offline');
   return original(url,opts);
  };
  const timer=w.setTimeout.bind(w);
  w.setTimeout=(fn,ms,...args)=>timer(fn,ms>=1500?10:ms,...args);
  sockets[2].close();terms[2].data('must-not-replay');
  await until(()=>attempts===3&&$('sessionStatus').textContent==='已连接');
  assert(!calls.some(c=>c.Data==='must-not-replay'));
  assert.equal(sockets.length,4);
  console.log('PASS SSH restore, per-session SFTP cache, paging, hidden pane, stale reads, retries without input replay');
 }finally{w.dispatchEvent(new w.Event('pagehide'));w.close()}
})()`,{require,console,setTimeout,clearTimeout,TextDecoder,TextEncoder,ReadableStream})
.catch(e=>{console.error(e);process.exitCode=1});
