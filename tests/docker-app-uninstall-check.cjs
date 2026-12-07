const assert=require('node:assert/strict'),{setup,wait,delay}=require('./docker-fixture.cjs');
(async()=>{
 let rows=[{Project:{ID:'running-app',Name:'qa-running',Version:'v1',ApplicationID:'nginx',Application:{Version:'alpine'}},State:'running',Running:1,Total:1},{Project:{ID:'empty-app',Name:'qa-config-only',Version:'v2',ApplicationID:'nginx',Application:{Version:'alpine'}},State:'not-created',Running:0,Total:0}];
 const jobs=[];
 const t=setup({local:true},async q=>{
  if(q.Action==='apps-list')return rows;
  if(q.Action==='jobs')return jobs;
  if(q.Action==='registries'||q.Action==='app-catalog')return [];
  if(q.Action==='project-delete'){assert.equal(q.ID,'empty-app');assert.equal(q.ConfigVersion,'v2');assert.equal(q.Confirm,'移除');rows=rows.filter(r=>r.Project.ID!==q.ID);return {OK:true}}
  if(q.Action==='app-uninstall'){assert.equal(q.ID,'running-app');assert.equal(q.ConfigVersion,'v1');assert.equal(q.Confirm,'卸载应用');const j={ID:'uninstall-'+jobs.length,HostID:'local',Name:'卸载应用 · qa-running',Status:'running',Started:new Date().toISOString()};jobs.push(j);rows[0]={...rows[0],State:'uninstalling',Operation:{...j,State:'uninstalling'}};return j}
 },true),{$,w,calls}=t;
 const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent.trim()===text),card=name=>[...$('workbenchContent').querySelectorAll('article')].find(n=>n.textContent.includes(name));
 const confirm=async word=>{await wait(()=>$('confirmDialog').open,'confirmation');assert($('confirmText').textContent.includes('数据'));$('confirmInput').value=word;t.submit('confirmForm')};
 try{
  await wait(()=>$('overviewCards').children.length===4,'ready');t.clickPage('apps');await wait(()=>card('qa-config-only'),'apps');
  assert(card('qa-config-only').textContent.includes('仅保留配置'));assert(button(card('qa-config-only'),'移除配置'));assert(button(card('qa-running'),'卸载应用'));assert(button(card('qa-running'),'仅移除容器'));
  button(card('qa-running'),'卸载应用').click();await wait(()=>$('confirmDialog').open,'cancel confirmation');$('confirmDialog').close();await delay(10);assert(!calls.some(q=>q.Action==='app-uninstall'));
  button(card('qa-config-only'),'移除配置').click();await confirm('移除');await wait(()=>!card('qa-config-only'),'configuration removed');assert.equal(w.hamsterDockerWorkspace.page,'apps');
  button(card('qa-running'),'卸载应用').click();await confirm('卸载应用');await wait(()=>card('qa-running').textContent.includes('正在卸载'),'uninstall state');assert(button(card('qa-running'),'卸载应用').disabled);assert.equal(w.hamsterDockerWorkspace.page,'apps','uninstall must stay in installed apps');
  jobs[0].Status='failed';jobs[0].Error='synthetic failure';rows[0]={...rows[0],State:'running',Operation:{...jobs[0]}};w.hamsterDockerWorkbench.jobsChanged();await wait(()=>card('qa-running')?.textContent.includes('synthetic failure'),'failure retains app');assert(!button(card('qa-running'),'卸载应用').disabled);
  button(card('qa-running'),'卸载应用').click();await confirm('卸载应用');await wait(()=>jobs.length===2,'retry');rows=[];jobs[1].Status='done';
  for(let n=0;n<80&&card('qa-running');n++)await delay(50);
  assert(!card('qa-running'),'completion polling must remove card without manual refresh');assert.equal(w.hamsterDockerWorkspace.page,'apps');assert.equal(t.errors.length,0,t.errors.join('\n'));
  console.log('PASS app uninstall UI: separate config-only removal, typed confirmation/cancel, busy/failure/retry and automatic list cleanup without navigation');
 }finally{w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
