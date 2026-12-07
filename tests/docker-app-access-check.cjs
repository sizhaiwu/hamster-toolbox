const assert=require('node:assert/strict'),{setup,wait,delay}=require('./docker-fixture.cjs');
(async()=>{
 const original={services:{app:{image:'demo:stable',ports:[{host_ip:'127.0.0.1',published:'3001',target:3001,protocol:'tcp'}],volumes:[{type:'volume',source:'data',target:'/app/data'}],environment:{TOKEN:'synthetic-secret'},healthcheck:{test:['CMD','true']}},database:{image:'db:stable',volumes:['db-data:/data']}},volumes:{data:{},'db-data':{}}};
 let project={ID:'p',HostID:'local',Name:'demo',Version:'v1',ApplicationID:'uptime-kuma',Application:{Version:'2'},YAML:JSON.stringify(original),Env:'KEEP=synthetic'},readResolve,delayed=false;
 const t=setup({local:true,remote:true},async q=>{
  if(q.Action==='apps-list')return [{Project:project,State:'running',Running:1,Total:1}];
  if(q.Action==='app-catalog')return [];if(q.Action==='preferences')return {DefaultBind:'127.0.0.1'};
  if(q.Action==='project-read'){if(delayed)return new Promise(r=>readResolve=r);return {...project}}
  if(q.Action==='project-save'){project={...q.Project,Version:'v2'};return project}
 },true),{$,w,calls}=t;
 const find=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent===text);
 async function open(){t.clickPage('apps');await wait(()=>find($('workbenchContent'),'访问设置'),'access entry');find($('workbenchContent'),'访问设置').click();await wait(()=>!$('appAccessSave').hidden,'editable access')}
 try{
  await wait(()=>$('overviewCards').children.length===4,'connection');await open();assert.equal($('appAccessBind').value,'127.0.0.1');assert.equal($('appAccessPort').value,'3001');
  $('appAccessBind').value='0.0.0.0';$('appAccessPort').value='13001';t.submit('appAccessForm');await wait(()=>$('confirmDialog').open,'review');$('confirmDialog').close();await delay(5);assert(!calls.some(q=>q.Action==='project-save'),'cancel must not save');
  t.submit('appAccessForm');await wait(()=>$('confirmDialog').open,'confirm');t.submit('confirmForm');await wait(()=>calls.some(q=>q.Action==='compose-up'),'deployment');await wait(()=>!$('appAccessDialog').open,'closed');
  const saved=calls.find(q=>q.Action==='project-save');assert.equal(saved.HostID,'local');assert.equal(saved.Project.Version,'v1');assert.equal(saved.Project.Env,'KEEP=synthetic');
  const changed=JSON.parse(saved.Project.YAML);assert.equal(changed.services.app.ports[0].host_ip,'0.0.0.0');assert.equal(changed.services.app.ports[0].published,'13001');changed.services.app.ports=original.services.app.ports;assert.deepEqual(changed,original,'all other configuration and mounts preserved');
  project={...project,YAML:'services:\n  app:\n    image: custom:latest'};t.clickPage('apps');await wait(()=>find($('workbenchContent'),'访问设置'),'custom entry');find($('workbenchContent'),'访问设置').click();await wait(()=>$('appAccessError').textContent.includes('自定义 YAML'),'manual fallback');assert($('appAccessSave').hidden);$('appAccessDialog').close();
  project={...project,YAML:JSON.stringify(original)};delayed=true;t.clickPage('apps');await wait(()=>find($('workbenchContent'),'访问设置'),'late entry');find($('workbenchContent'),'访问设置').click();await wait(()=>readResolve,'pending read');$('appAccessDialog').close();readResolve(project);await delay(5);assert($('appAccessSave').hidden,'closed dialog ignores stale reads');
  assert.equal(t.errors.length,0,t.errors.join('\n'));console.log('PASS app access: read existing mapping, confirmation/cancel, versioned save, preserve mounts/services/secrets, deploy and custom/stale-read fallback');
 }finally{await delay(20);w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
