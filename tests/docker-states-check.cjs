const assert=require('node:assert/strict'),fs=require('node:fs'),{setup,wait}=require('./docker-fixture.cjs');
(async()=>{
 const cases=[['running','Up'],['created','Created'],['exited','Exited (0)'],['failed','Exited (137)'],['paused','Up (Paused)'],['restarting','Restarting (1)'],['dead','Dead'],['removing','Removal In Progress'],['unhealthy','Up (unhealthy)'],['starting','Up (health: starting)'],['unknown','Unknown']];
 const rows=cases.map(([key,status],i)=>({Id:(i+1).toString(16).padStart(64,'0'),Names:['/case-'+key],Image:'demo:fixture',State:['failed'].includes(key)?'exited':['unhealthy','starting'].includes(key)?'running':key,Status:status,Ports:[]}));
 let missing=false;
 const t=setup({local:true},async q=>{
  if(q.Action==='containers')return rows;
  if(q.Action==='container-settings'){
   if(missing)throw Error('No such container: refresh required');
   const row=rows.find(r=>r.Id===q.ID);return {State:{Status:row.State,ExitCode:137,OOMKilled:true,Health:null,Error:'Synthetic startup error'},RestartCount:4,Config:{},Networks:{},Supported:true};
  }
 }),{$,w,d,calls}=t;
 w.eval(fs.readFileSync('web/docker-container.js','utf8'));
 const button=(root,label)=>[...root.querySelectorAll('button')].find(b=>b.textContent===label);
 try{
  await wait(()=>$('overviewCards').children.length===4,'initial');t.clickPage('containers');await wait(()=>$('resourceTable').tBodies[0].rows.length===rows.length,'state rows');
  for(const row of rows){const key=row.Names[0].slice('/case-'.length),tr=[...$('resourceTable').tBodies[0].rows].find(r=>r.textContent.includes('case-'+key)),info=w.hamsterDockerWorkspace.containerStateInfo(row);assert(info.hint.length>8,key+' requires guidance');assert.equal(button(tr,'终端').disabled,row.State!=='running',key+' exec gate');assert.equal(button(tr,'删除').disabled,!['created','exited','dead'].includes(row.State),key+' deletion gate');assert(button(tr,'处理建议'),key+' recovery entry');if(key==='paused'){assert(button(tr,'恢复'));assert(!button(tr,'启动'))}if(['dead','removing','unknown'].includes(key)){assert(button(tr,'刷新状态'));assert(!button(tr,'启动'))}}
  assert.equal(calls.filter(q=>q.Action==='container-settings').length,0,'listing must not inspect each container');
  const failed=[...$('resourceTable').tBodies[0].rows].find(r=>r.textContent.includes('case-failed'));assert(failed.textContent.includes('异常退出'));button(failed,'处理建议').click();await wait(()=>$('containerManageDialog').textContent.includes('137'),'diagnostic details');assert($('containerManageDialog').textContent.includes('内存用量'));assert($('containerManageDialog').textContent.includes('是：'));assert.equal(calls.filter(q=>q.Action==='container-settings').length,1,'only selected container inspected');assert(button($('containerManageDialog'),'启动'));$('containerManageDialog').close();
  missing=true;button(failed,'处理建议').click();await wait(()=>!!button($('containerManageDialog'),'重试读取'),'missing container recovery');assert($('containerManageDialog').textContent.includes('刷新列表'));$('containerManageDialog').close();
  assert.equal(t.errors.length,0,t.errors.join('\n'));console.log('PASS Docker states: lifecycle and health branches, action gating, stopped vs abnormal exit, OOM/restart diagnostics on demand and missing-container retry');
 }finally{w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
