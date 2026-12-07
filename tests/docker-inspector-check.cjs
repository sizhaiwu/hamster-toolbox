const assert=require('node:assert/strict'),fs=require('node:fs'),{setup,wait,delay,ID}=require('./docker-fixture.cjs');
(async()=>{
 let waitInspect=null,delayInspect=false;
 const current={ID,Name:'/detail-demo',Image:'nginx:fixture',ImageID:'sha256:fixture',Created:'2026-01-01T00:00:00Z',State:{Status:'running',StartedAt:'2026-01-01T00:00:00Z'},Config:{NetworkMode:'bridge',RestartPolicy:{Name:'unless-stopped'}},Project:'external-compose',ProjectID:'',Supported:true,Mounts:[{Type:'volume',Name:'demo-data',Source:'/synthetic/data',Destination:'/data',RW:true}],Ports:{'80/tcp':[{HostIP:'127.0.0.1',HostPort:'18080'}]},Networks:{demo:{IPAddress:'172.20.0.2',Gateway:'172.20.0.1',NetworkID:ID}}};
 const raw={Config:{Env:['NORMAL=hello','API_TOKEN=synthetic-private-value','HTML=<img src=x onerror=alert(1)>'],Labels:{demo:'fixture'}}};
 const t=setup({local:true},async q=>{
  if(q.Action==='container-settings')return current;
  if(q.Action==='inspect'){if(delayInspect)return new Promise(r=>waitInspect=r);return raw}
  if(q.Action==='stats')return {cpu_stats:{cpu_usage:{total_usage:20},system_cpu_usage:100,online_cpus:2},precpu_stats:{cpu_usage:{total_usage:10},system_cpu_usage:60},memory_stats:{usage:1000,limit:2000,stats:{inactive_file:100}},networks:{eth0:{rx_bytes:2048,tx_bytes:1024}},pids_stats:{current:3}};
 }),{$,w,d,calls}=t;
 w.eval(fs.readFileSync('web/docker-container.js','utf8'));w.eval(fs.readFileSync('web/docker-inspector.js','utf8'));
 const find=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent===text),content=()=>d.querySelector('.container-manager-content');
 try{
  await wait(()=>$('overviewCards').children.length===4,'initial');t.clickPage('containers');await wait(()=>find($('resourceTable'),'详情'),'container listing');find($('resourceTable'),'详情').click();await wait(()=>content()?.textContent.includes('18080'),'structured overview');assert.equal(d.querySelectorAll('[data-container-tab]').length,10);assert(content().textContent.includes('172.20.0.2'));assert(!calls.some(q=>q.Action==='terminal'||q.Action==='container-commit'),'opening details must remain read-only');
  d.querySelector('[data-container-tab=storage]').click();await wait(()=>content()?.textContent.includes('/data'),'volume mappings');assert(content().textContent.includes('可读写'));
  d.querySelector('[data-container-tab=configuration]').click();await wait(()=>content()?.textContent.includes('环境变量'),'environment');assert(!content().textContent.includes('synthetic-private-value'),'secrets masked by default');assert.equal(content().querySelectorAll('img').length,0,'environment text must not become markup');find(content(),'显示').click();await delay(0);assert(content().textContent.includes('synthetic-private-value'));
  d.querySelector('[data-container-tab=rebuild]').click();await wait(()=>content()?.textContent.includes('原面板'),'external management guidance');assert(!find(content(),'打开项目配置'),'external projects must not be edited implicitly');
  d.querySelector('[data-container-tab=terminal]').click();await wait(()=>!!find(content(),'打开容器终端'),'explicit terminal start');assert(!calls.some(q=>q.Action==='terminal'),'viewing terminal tab must not execute a shell');
  d.querySelector('[data-container-tab=monitor]').click();await wait(()=>content()?.textContent.includes('50.0%'),'monitor summary');assert.equal(content().querySelectorAll('svg.container-spark').length,4);
  d.querySelector('[data-container-tab=logs]').click();await wait(()=>content()?.textContent.includes('second line'),'logs');assert(find(content(),'下载日志'),'logs retain the download entry');const search=content().querySelector('input[type=search]');search.value='second';search.dispatchEvent(new w.Event('input'));assert(!content().querySelector('pre').textContent.includes('synthetic log'));
  d.querySelector('[data-container-tab=image]').click();await wait(()=>!!find(content(),'创建本地镜像'),'commit form');assert(content().textContent.includes('不保存挂载卷数据'));assert(!calls.some(q=>q.Action==='container-commit'),'image tab does not commit before confirmation');
  delayInspect=true;d.querySelector('[data-container-tab=configuration]').click();await wait(()=>!!waitInspect,'pending details');$('containerManageDialog').close();waitInspect(raw);await delay(10);assert.equal($('containerManageDialog').textContent,'','closed dialog must not be repopulated by late reads');assert(!d.querySelector('[data-container-tab]'));
  delayInspect=false;find($('resourceTable'),'详情').click();await wait(()=>content()?.textContent.includes('18080'),'reopened overview');$('containerManageDialog').dispatchEvent(new w.Event('close'));assert(content()?.textContent.includes('18080'),'a queued close event from the previous opening must not clear a reopened dialog');$('containerManageDialog').close();
  assert.equal(t.errors.length,0,t.errors.join('\n'));console.log('PASS Docker inspector: read-only navigation, structured mappings, secret visibility, external-project boundaries, on-demand monitors/logs, explicit shell/commit and late-read cleanup');
 }finally{w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
