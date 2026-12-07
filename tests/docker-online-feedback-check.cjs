const assert=require('node:assert/strict'),{setup,wait,delay}=require('./docker-fixture.cjs');
(async()=>{
 let pending=null,mode='wait';
 const sources=[{ID:'public-mirror-1ms',Name:'毫秒 国内公共源',Server:'docker.1ms.run',PublicMirror:true,CanListTags:true},{ID:'public-mirror-daocloud',Name:'DaoCloud 国内公共源（直接拉取）',Server:'m.daocloud.io',Prefix:'docker.io/',PublicMirror:true,CanListTags:false}];
 const t=setup({local:true},async q=>{
  if(q.Action==='registries')return[{ID:'dockerhub',Name:'Docker Hub',Server:'docker.io'},{ID:'private',Name:'Private',Server:'registry.example.test'}];
  if(q.Action==='image-sources')return sources;
  if(q.Action==='hub-search'){if(mode==='fail')throw Error('网络不可用');return new Promise(resolve=>pending=resolve)}
  if(q.Action==='image-index')return{Items:[{namespace:'library',name:'nginx',description:'<img src=x onerror=alert(1)>'}],Source:'本地常用镜像索引'};
  if(q.Action==='registry-tags')return{Items:['alpine'],Next:''};
  if(q.Action==='registry-repositories')throw Error('private repository offline');
 },true),{$,w,d,calls}=t;
 const button=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
 try{
  await wait(()=>$('overviewCards').children.length===4,'connected');t.clickPage('online');await wait(()=>$('onlineRegistry')?.options.length===4,'source presets');
  $('onlineQuery').value='nginx';$('onlineSearch').click();await wait(()=>$('onlineStatus').classList.contains('loading'),'search feedback');assert($('onlineSearch').disabled);assert(!$('onlineRegistry').disabled);assert.equal($('workbenchContent').getAttribute('aria-busy'),'true');
  button($('onlineStatus'),'取消').click();await delay(10);pending({Items:[{namespace:'library',name:'late-result'}]});await delay(15);assert(!$('workbenchContent').textContent.includes('late-result'));assert(!$('onlineSearch').disabled);
  mode='fail';$('onlineSearch').click();await wait(()=>$('onlineStatus').classList.contains('error'),'inline error');assert($('onlineStatus').textContent.includes('网络不可用'));assert($('onlineStatus').textContent.includes('重试'));assert($('onlineStatus').querySelector('a[href="https://1ms.run/search"]'));
  [...$('onlineStatus').querySelectorAll('button')].find(b=>b.textContent.includes('毫秒')).click();await wait(()=>$('workbenchContent').textContent.includes('nginx')&&$('onlineStatus').classList.contains('success'),'one click fallback');assert.equal($('onlineRegistry').value,'public-mirror-1ms');assert($('workbenchNotice').textContent.includes('本地常用镜像索引'));assert(!$('workbenchContent').querySelector('img'));
  button($('workbenchContent'),'标签').click();await wait(()=>$('workbenchContent').textContent.includes('alpine'),'mirror tags');assert.equal(calls.filter(q=>q.Action==='registry-tags').at(-1).RegistryID,'public-mirror-1ms');button($('workbenchContent'),'alpine').click();await wait(()=>$('pullDialog').open,'mirror pull preview');assert.equal($('pullImage').value,'docker.1ms.run/library/nginx:alpine');assert.equal($('pullSavedRegistry').value,'public-mirror-1ms');assert.equal($('registryPassword').value,'');$('pullDialog').close();
  $('onlineRegistry').value='public-mirror-daocloud';$('onlineRegistry').dispatchEvent(new w.Event('change'));$('onlineQuery').value='jellyfin/jellyfin';button($('workbenchToolbar'),'拉取指定镜像').click();await wait(()=>$('pullDialog').open,'DaoCloud pull mapping');assert.equal($('pullImage').value,'m.daocloud.io/docker.io/jellyfin/jellyfin:latest');$('pullDialog').close();
  $('onlineRegistry').value='private';$('onlineRegistry').dispatchEvent(new w.Event('change'));$('onlineQuery').value='private-secret-path';$('onlineSearch').click();await wait(()=>$('onlineStatus').classList.contains('error'),'private inline error');assert(![...$('onlineStatus').querySelectorAll('button')].some(b=>b.textContent.includes('切换国内源')),'private names must not be offered to public fallback');
  const before=calls.filter(q=>q.Action==='image-index').length;mode='wait';$('onlineRegistry').value='dockerhub';$('onlineRegistry').dispatchEvent(new w.Event('change'));$('onlineQuery').value='second';$('onlineSearch').click();await wait(()=>!!pending&&$('onlineStatus').classList.contains('loading'),'second pending');t.clickPage('images');await delay(10);pending({Items:[{namespace:'library',name:'wrong-page'}]});await delay(20);assert.equal($('onlineStatus'),null);assert(!$('resourceTable').textContent.includes('wrong-page'));assert.equal(calls.filter(q=>q.Action==='image-index').length,before);
  w.hamsterDockerWorkspace.notify('saved');assert.equal($('notice').getAttribute('popover'),'manual');assert.equal($('notice').getAttribute('role'),'status');assert(!$('notice').hidden);assert.equal(t.errors.length,0,t.errors.join('\n'));
  console.log('PASS online feedback: loading/cancel, inline retry, source switching, local-index label, anonymous mirror pull mapping, private isolation and stale response cleanup; centered notification contract');
 }finally{w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
