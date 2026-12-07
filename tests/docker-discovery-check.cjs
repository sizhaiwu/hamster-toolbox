const assert=require('node:assert/strict'),fs=require('node:fs'),{setup,wait,delay}=require('./docker-fixture.cjs');
(async()=>{
 const catalog=JSON.parse(fs.readFileSync('catalog/docker-apps.json','utf8')).Apps,template=catalog.find(a=>a.Template),meta={Revision:'fixture-v1',Count:catalog.length,Source:'builtin',AutoCheck:false};
 let refreshFailed=false,hubResolve,scrolls=0;
 const t=setup({local:true},async q=>{
  if(q.Action==='app-catalog')return catalog;
  if(q.Action==='app-icons')return {nginx:'data:image/png;base64,aGVsbG8='};
  if(q.Action==='apps-list')return [];
  if(q.Action==='preferences')return {DefaultBind:'127.0.0.1'};
  if(q.Action==='registries')return [{ID:'dockerhub',Name:'Docker Hub',Server:'docker.io'}];
  if(q.Action==='catalog-info')return meta;
  if(q.Action==='catalog-refresh'){refreshFailed=true;return {...meta,Error:'应用源暂不可用，已保留当前列表'}};
  if(q.Action==='hub-details'){if(q.Name==='slow/app')return new Promise(r=>hubResolve=r);return {Repository:{name:'app',namespace:'demo',description:'A demo',pull_count:100,star_count:10,url:'https://hub.docker.com/r/demo/app',last_updated:'2026-12-01T00:00:00Z'},HTML:'<h1>Container guide</h1>'}};
  if(q.Action==='hub-discover')return {Items:[{name:'nginx',namespace:'library',description:'Web server',pull_count:1000}],More:q.Page===1,Count:2,Source:'Docker Hub 官方镜像',Fetched:'2026-12-01T00:00:00Z'};
  if(q.Action==='app-template-info')return {SHA:'fixture-sha',Source:'https://download.bt.cn/src/dk_app/apps/templates/demo.zip',Fields:[{Key:'HTTP_PORT',Label:'HTTP 端口',Type:'number',Default:'8080'},{Key:'DB_PASSWORD',Label:'数据库密码',Type:'password',Default:''}],FileCount:3,Dependencies:['mysql']};
  if(q.Action==='app-template-preview')return {YAML:'services:\n  app:\n    image: nginx:fixture',Warnings:['检查默认密码']};
  if(q.Action==='app-template-install')return {Job:{ID:'template-install',HostID:q.HostID,Status:'running'}};
 },true),{$,w,d,calls}=t;
 w.scrollTo=()=>scrolls++;
 w.eval(fs.readFileSync('web/docker-discovery.js','utf8'));
 const find=(root,label)=>[...root.querySelectorAll('button')].find(b=>b.textContent===label);
 try{
  await wait(()=>$('overviewCards').children.length===4,'initial page');t.clickPage('templates');await wait(()=>$('templateCards').children.length===24,'bounded page');await wait(()=>$('catalogState').textContent.includes(String(catalog.length)),'catalog metadata');
  await wait(()=>$('templateCards').querySelector('.app-icon img'),'brand icon');assert.equal($('templateCards').querySelector('.app-icon img').getAttribute('width'),'38');assert.equal(scrolls,0,'automatic rendering must preserve scroll');assert($('shopPagination').textContent.includes(String(catalog.length)));find($('shopPagination'),'下一页').click();await wait(()=>scrolls===1,'catalog pagination scroll');assert.equal($('templateCards').children.length,24);assert.equal(calls.filter(q=>q.Action==='app-icons').length,1,'icons loaded once across redraws');
  const summary=$('catalogMenu').querySelector('summary');assert.equal(summary.querySelectorAll('svg.catalog-menu-chevron').length,1);assert.equal(summary.querySelector('svg').getAttribute('aria-hidden'),'true');assert(!fs.readFileSync('web/docker.css','utf8').includes('content:"⌄"'));
  $('catalogMenu').open=true;d.body.dispatchEvent(new w.Event('pointerdown',{bubbles:true}));assert.equal($('catalogMenu').open,false);$('catalogMenu').open=true;d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal($('catalogMenu').open,false);assert.equal(d.activeElement,$('catalogMenu').querySelector('summary'));$('catalogMenu').open=true;$('catalogImport').click();assert.equal($('catalogMenu').open,false,'close before opening file picker');
  $('shopSearch').value=template.Name;$('shopSearch').dispatchEvent(new w.Event('input'));await wait(()=>$('templateCards').textContent.includes(template.Name),'template search');find($('templateCards'),'部署向导').click();await wait(()=>$('appTemplateContent').hidden===false,'complete template');assert($('appTemplateLoading').textContent.includes('mysql'));assert.equal($('appTemplateBind').value,'127.0.0.1');
  const secret=d.querySelector('[data-template-value="DB_PASSWORD"]');secret.value='private-$-secret';assert.equal(secret.className,'secret');find(secret.parentElement,'显示').click();await wait(()=>secret.classList.contains('is-visible'),'show password');$('appTemplatePreview').click();await wait(()=>!$('appTemplateReview').hidden,'template review');assert(!$('appTemplateYAML').textContent.includes('private-'));
  $('appTemplateConsent').checked=true;t.submit('appTemplateForm');await wait(()=>$('confirmDialog').open,'typed template confirmation');assert.equal($('confirmWord').textContent,'部署第三方模板');$('confirmInput').value='部署第三方模板';t.submit('confirmForm');await wait(()=>calls.some(q=>q.Action==='app-template-install'),'template deployment');assert.equal(calls.find(q=>q.Action==='app-template-install').TemplateSHA,'fixture-sha');await wait(()=>!$('appTemplateDialog').open,'template close');assert.equal($('appTemplateExtra').children.length,0,'secret fields cleared');
  t.clickPage('templates');await wait(()=>$('catalogState').textContent.includes(String(catalog.length)),'store reload');$('catalogRefresh').click();await wait(()=>refreshFailed,'catalog refresh');await wait(()=>$('shopError').textContent.includes('保留'),'failed update notice');assert($('templateCards').children.length>0,'offline keeps recipes');
  $('shopViewMode').value='popular';$('shopViewMode').dispatchEvent(new w.Event('change'));await wait(()=>$('shopDiscovery').textContent.includes('1,000'),'public popularity source');assert($('templateCards').hidden);const before=scrolls;find($('shopDiscovery'),'下一页').click();await wait(()=>scrolls===before+1,'public discovery pagination scroll');find($('shopDiscovery'),'简介').click();await wait(()=>$('hubInfoBody').textContent.includes('Container guide'),'full repository description');$('hubInfoDialog').close();
  const slow=w.hamsterDockerDiscovery.openImage('slow/app');await wait(()=>!!hubResolve,'pending description');$('hubInfoDialog').close();await w.hamsterDockerDiscovery.openImage('demo/app');hubResolve({Repository:{name:'old',namespace:'demo',description:'stale'},HTML:'<p>STALE RESULT</p>'});await slow;assert(!$('hubInfoBody').textContent.includes('STALE'),'stale description must not replace current');$('hubInfoDialog').close();
  assert.equal(t.errors.length,0,t.errors.join('\n'));console.log('PASS Docker discovery: paginated app catalog, source coverage, template fields, password visibility and cleanup, reviewed deployment, offline updates, live image statistics, safe description lifecycle and stale-request isolation');
 }finally{w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
