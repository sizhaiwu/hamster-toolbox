const assert=require('node:assert/strict'),fs=require('node:fs'),{setup,wait,delay}=require('./docker-fixture.cjs');
(async()=>{
 const catalog=JSON.parse(fs.readFileSync('catalog/docker-apps.json','utf8')).Apps;
 let installed=[{Project:{ID:'one',ApplicationID:'nginx'},State:'running'},{Project:{ID:'two',ApplicationID:'linkding'},State:'not-created'}];
 const t=setup({local:true},async q=>{
  if(q.Action==='app-catalog')return catalog;if(q.Action==='apps-list')return installed;
  if(q.Action==='preferences')return {DefaultBind:'127.0.0.1'};if(q.Action==='app-icons')return {};
 },true),{$,w}=t;
 const names=()=>[...$('templateCards').querySelectorAll('h2')].map(n=>n.textContent);
 const select=(id,value)=>{$(id).value=value;$(id).dispatchEvent(new w.Event('change'))};
 const search=value=>{$('shopSearch').value=value;$('shopSearch').dispatchEvent(new w.Event('input'))};
 try{
  await wait(()=>$('overviewCards').children.length===4,'initial connection');t.clickPage('templates');await wait(()=>names().length===24,'catalog loaded');
  select('shopDeployMode','added');assert.deepEqual(names(),['Nginx','linkding'],'configuration-only app counts as added');
  select('shopDeployMode','not-added');search('linkding');assert.equal(names().length,0);
  [...$('templateCards').querySelectorAll('button')].find(b=>b.textContent==='清除筛选').click();await wait(()=>names().length===24,'clear filters');
  search('ＧＨＣＲ.IO PAIRDROP');assert.deepEqual(names(),['PairDrop'],'full-width input, registry path and independent terms');
  search('PDF 拆分');assert(names().includes('BentoPDF'),'Chinese use-case aliases');
  search('');select('shopDeployMode','ready');select('shopSort','memory');
  const first=names().map(n=>catalog.find(a=>a.Name===n).MemoryMB);assert(first.every((v,i)=>!i||first[i-1]<=v),'ascending memory recommendation');
  assert($('templateCards').textContent.includes('可用内存建议'));
  select('shopSort','name');const sorted=names();assert.deepEqual(sorted,[...sorted].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true,sensitivity:'base'})));
  search('linkding');$('templateCards').querySelector('button').click();await wait(()=>$('appInstallDialog').open,'linkding install form');
  assert($('appPassword').required);assert.equal($('appExtraFields').querySelector('[data-app-value="admin-user"]').value,'admin');
  assert.equal(t.errors.length,0,t.errors.join('\n'));
  console.log('PASS store filters: added/config-only/not-added, normalized multiple keywords, image paths, aliases, memory/name sorting and initial administrator form');
 }finally{await delay(50);w.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
