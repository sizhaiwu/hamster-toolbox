const assert=require('node:assert/strict'),{setup,wait,delay,IMAGE}=require('./docker-fixture.cjs');
(async()=>{
 const catalog=[{ID:'postgres',Name:'PostgreSQL',Category:'数据库',Description:'关系数据库',Image:'postgres',Documentation:'https://hub.docker.com/_/postgres',FirstSteps:'用户 postgres，数据库 app',Tags:['17-alpine'],Port:5432,Password:true,MemoryMB:512},{ID:'nginx',Name:'Nginx',Category:'网站服务',Description:'静态网页服务',Image:'nginx',Documentation:'https://hub.docker.com/_/nginx',FirstSteps:'打开欢迎页',Tags:['stable-alpine'],Port:8080,MemoryMB:128}];
 const registries=[{ID:'dockerhub',Name:'Docker Hub',Server:'docker.io',Namespace:'',HasPassword:false},{ID:'private',Name:'私有测试仓库',Server:'registry.example.test:5000',Namespace:'team',Username:'demo',HasPassword:true}];
 const defaults={DefaultBind:'127.0.0.1',DefaultRestart:'unless-stopped',AppDataDirectory:'',MemoryMB:0,CPUs:0,LogMaxMB:20,LogFiles:3};
 let preferences={...defaults},appOperation=null;const messages=[];
 const extra=async q=>{
  if(q.Action==='app-catalog')return catalog;
  if(q.Action==='registries')return registries;
  if(q.Action==='preferences')return {...preferences};
  if(q.Action==='preferences-save'){preferences={...q.Preferences};return preferences}
  if(q.Action==='apps-list')return [{Project:{ID:'installed-pg',Name:'demo-database',ApplicationID:'postgres',Application:{Version:'17-alpine'}},State:appOperation?.Status==='running'?'installing':'running',Operation:appOperation,Running:1,Total:1,Access:'127.0.0.1:5432',Instructions:'用户 postgres，数据库 app'}];
  if(q.Action==='app-preview')return {YAML:'password: ********',Notice:'将下载镜像并部署'};
  if(q.Action==='project-logs')return {Text:'database | real project log fixture'};
  if(q.Action==='app-install')return {Job:{ID:'new-install',Status:'running',HostID:q.HostID},ProjectID:'new-app'};
  if(q.Action==='registry-save')return {...q.Registry,Password:undefined,HasPassword:true};
  if(q.Action==='registry-repositories')return {Items:['team/demo'],Next:''};
  if(q.Action==='registry-tags')return {Items:['v1','v2'],Next:''};
  if(q.Action==='registry-search')return [{name:'nginx',description:'Official web image'}];
  if(q.Action==='engine-settings')return {Settings:{Version:'v1',Mirrors:[],DNS:[],LogMaxMB:20,LogFiles:3},File:'<Docker配置目录>/daemon.json',Storage:'<Docker数据目录>',Desktop:true,HasBackup:true};
  if(q.Action==='engine-save')return {Message:'已保存，等待手动重启'};
 };
 const t=setup({local:true},extra,true),{$,w,d,calls}=t;
 const page=p=>t.clickPage(p),find=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent===text);
 async function confirm(word=''){await wait(()=>$('confirmDialog').open,'custom confirmation');if($('confirmTitle').textContent.startsWith('安装 ')){assert($('confirmText').querySelector('dl'),'structured installation summary');assert($('confirmText').textContent.includes('访问范围'));assert(!$('confirmText').textContent.includes('database-fixture-secret'))}$('confirmInput').value=word;t.submit('confirmForm')}
 try{
  await wait(()=>$('overviewCards').children.length===4,'connected overview');
  page('templates');await wait(()=>$('templateCards').children.length===2,'app store');
  $('shopSearch').value='Nginx';$('shopSearch').dispatchEvent(new w.Event('input'));assert.equal($('templateCards').children.length,1);
  $('shopSearch').value='';$('shopSearch').dispatchEvent(new w.Event('input'));
  $('templateCards').querySelector('button').click();await wait(()=>$('appInstallDialog').open,'novice install');
  assert(!$('projectDialog').open,'beginner flow must not require YAML editor');assert.equal($('appPort').value,'5432');assert.equal($('appBind').value,'127.0.0.1');
  $('appPassword').value='transient-$-secret';$('appPreviewButton').click();await wait(()=>!$('appPreview').hidden,'masked preview');assert(!$('appPreview').textContent.includes('transient'));
  t.submit('appInstallForm');await wait(()=>$('confirmDialog').open,'install confirmation');assert(!calls.some(q=>q.Action==='app-install'));
  t.submit('confirmForm');await wait(()=>calls.some(q=>q.Action==='app-install'),'confirmed app install');await wait(()=>!$('appInstallDialog').open,'close installation form');assert.equal($('appPassword').value,'');
  assert.equal(calls.find(q=>q.Action==='app-install').App.Password,'transient-$-secret');
  assert(!JSON.stringify({...w.localStorage}).includes('transient-$-secret'));
  page('apps');await wait(()=>$('workbenchContent').textContent.includes('demo-database'),'installed apps');assert($('workbenchContent').textContent.includes('5432'));assert(find($('workbenchContent'),'仅移除容器'));
  const jobCount=t.jobs.length;find($('workbenchContent'),'日志').click();await wait(()=>$('detailText').textContent.includes('real project log fixture'),'project logs dialog');assert($('detailDialog').open);assert.equal(w.hamsterDockerWorkspace.page,'apps');assert.equal(t.jobs.length,jobCount,'viewing logs must not create a task');assert(!calls.some(q=>q.Action==='compose-logs'));$('detailDialog').close();
  page('registries');await wait(()=>$('workbenchContent').textContent.includes('私有测试仓库'),'saved registries');
  const privateCard=[...$('workbenchContent').querySelectorAll('article')].find(a=>a.textContent.includes('私有测试仓库'));
  find(privateCard,'编辑').click();await wait(()=>$('registryDialog').open,'edit registry');assert.equal($('savedRegistryPassword').value,'');assert.equal($('savedRegistryUser').value,'demo');$('savedRegistryPassword').value='registry-transient';t.submit('registryForm');await wait(()=>!$('registryDialog').open,'save registry');assert.equal($('savedRegistryPassword').value,'');
  const card=[...$('workbenchContent').querySelectorAll('article')].find(a=>a.textContent.includes('私有测试仓库'));find(card,'浏览镜像').click();await wait(()=>$('onlineRegistry')?.value==='private','async registry selection');
  find($('workbenchToolbar'),'搜索 / 浏览').click();await wait(()=>$('workbenchContent').textContent.includes('team/demo'),'private registry browse');find($('workbenchContent'),'标签').click();await wait(()=>$('workbenchContent').textContent.includes('v1'),'tag listing');find($('workbenchContent'),'v1').click();await wait(()=>$('pullDialog').open,'specific tag pull');assert.equal($('pullImage').value,'registry.example.test:5000/team/demo:v1');assert.equal($('pullSavedRegistry').value,'private');$('pullDialog').close();
  page('images');await wait(()=>$('resourceTable').textContent.includes('nginx:fixture'),'local images');find($('resourceTable'),'推送').click();await wait(()=>$('imagePublishDialog').open,'push form');$('publishRegistry').value='private';$('publishRepository').value='demo';$('publishTag').value='v1';$('publishRepository').dispatchEvent(new w.Event('input'));assert.equal($('publishTarget').textContent,'目标：registry.example.test:5000/team/demo:v1');t.submit('imagePublishForm');await confirm('registry.example.test:5000/team/demo:v1');await wait(()=>calls.some(q=>q.Action==='image-push'),'confirmed push');assert.equal(calls.find(q=>q.Action==='image-push').ID,IMAGE);
  page('settings');await wait(()=>$('prefBind')&&$('engineMirrors'),'host settings');assert.equal($('engineHTTPProxy'),null,'Desktop must not pretend daemon proxy settings work');const composeLogin=d.querySelector('[data-compose-registry=private]');assert(composeLogin,'Compose login chooser missing');composeLogin.checked=true;$('prefMemory').value='512';$('prefMemory').closest('form').requestSubmit();await wait(()=>calls.some(q=>q.Action==='preferences-save'),'save defaults');assert.equal(preferences.MemoryMB,512);assert.deepEqual(preferences.RegistryIDs,['private']);
  $('engineMirrors').value='https://mirror.example.test';$('engineMirrors').closest('form').requestSubmit();await confirm('保存引擎设置');await wait(()=>calls.some(q=>q.Action==='engine-save'),'engine configuration confirmation');assert(!calls.some(q=>q.Action==='engine-restart'),'saving must not restart running containers');
  appOperation={ID:'installing-fixture',Status:'running',State:'installing',Phase:'正在下载和解压镜像'};page('apps');await wait(()=>$('workbenchContent').textContent.includes('正在安装'),'installing state');assert(find($('workbenchContent'),'查看安装 / 处理进度'));assert(find($('workbenchContent'),'部署 / 重试').disabled);assert(find($('workbenchContent'),'配置').disabled);const oldGrid=$('workbenchContent').firstChild;w.hamsterDockerWorkbench.jobsChanged();assert.equal($('workbenchContent').firstChild,oldGrid,'polling must preserve visible cards until the response is ready');await delay(10);appOperation=null;
  t.setConnected('local',false);page('apps');await wait(()=>!!find($('workbenchContent'),'配置'),'offline app config');assert.equal(find($('workbenchContent'),'配置').disabled,false,'offline configuration remains editable');assert.equal(find($('workbenchContent'),'部署 / 重试').disabled,true,'deployment still requires a live host');
  assert.equal(t.errors.length,0,t.errors.join('\n'));
  console.log('PASS Docker workbench: structured app install, masked preview, password cleanup, installed apps, registry edit, async browsing, tags/pull, exact push confirmation, host defaults and separate engine restart');
 }finally{w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
