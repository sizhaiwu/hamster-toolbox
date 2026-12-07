// Opt-in real applications. All installation and removal actions use production
// forms; CLI calls only probe or write a marker inside this run's own containers.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),net=require('node:net');
const {execFile}=require('node:child_process'),assert=require('node:assert/strict');
const qa=process.env.HAMSTER_DOCKER_MATRIX_QA;
if(!qa||!path.isAbsolute(qa))throw Error('Set an absolute HAMSTER_DOCKER_MATRIX_QA directory');
const fixture=JSON.parse(fs.readFileSync(path.join(qa,'fixture.json'),'utf8'));
assert.match(fixture.Prefix,/^hamster-matrix-qa-[a-f0-9]{10}$/);
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),results=[];
const password='Matrix-qa-'+fixture.Prefix.slice(-10)+'-$:Z9!';
const dockerProgram=process.env.HAMSTER_QA_DOCKER||'docker';
function docker(args){return new Promise((resolve,reject)=>execFile(dockerProgram,args,{windowsHide:true,timeout:25000,maxBuffer:2*1024*1024},(error,stdout,stderr)=>error?reject(Error(String(stderr||stdout||error.message).replaceAll(password,'[test password]'))):resolve(stdout.trim())))}
function request(port,suffix='/',options={}){return new Promise(resolve=>{const r=http.request({hostname:'127.0.0.1',port,path:suffix,method:options.method||'GET',headers:options.headers||{}},res=>{let body='';res.on('data',b=>{if(body.length<1024*1024)body+=b});res.on('end',()=>resolve({status:res.statusCode,body,headers:res.headers}))});r.on('error',e=>resolve({status:0,body:e.message}));r.setTimeout(2500,()=>r.destroy());if(options.body)r.write(options.body);r.end()})}
app.disableHardwareAcceleration();app.setPath('userData',path.join(qa,'profile'));
app.whenReady().then(async()=>{
 let win,current,events=0;
 const progress=phase=>fs.writeFileSync(path.join(qa,'progress.json'),JSON.stringify({phase,current:current?.ID,results},null,2));
 try{
  win=new BrowserWindow({show:false,width:1360,height:900,webPreferences:{sandbox:true,contextIsolation:true,offscreen:true}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  const js=source=>win.webContents.executeJavaScript(source);
  async function wait(source,label,seconds=35){const end=Date.now()+seconds*1000;while(Date.now()<end){if(await js(source))return;await sleep(150)}throw Error('Timeout: '+label)}
  const page=async key=>{await js(`window.hamsterDockerWorkspace.setPage(${JSON.stringify(key)})`);await sleep(180)};
  const click=async(selector,text)=>{const root=selector==='CURRENT_APP'?`Array.from(document.querySelectorAll('.installed-app')).find(c=>c.querySelector('h2')?.textContent===${JSON.stringify(current.Name)})`:`document.querySelector(${JSON.stringify(selector)})`;await wait(`Array.from((${root})?.querySelectorAll('button')||[]).some(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled)`,'button '+text);await js(`Array.from((${root}).querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click();true`)};
  const confirm=async word=>{await wait('document.getElementById("confirmDialog").open','confirmation');await js(`document.getElementById('confirmInput').value=${JSON.stringify(word||'')};document.getElementById('confirmForm').requestSubmit();true`);await wait('!document.getElementById("confirmDialog").open','confirmed')};
  const read=(action,fields={})=>{assert(['jobs','apps-list','containers','volumes','projects'].includes(action));return js(`window.hamsterDockerWorkspace.request(${JSON.stringify(action)},${JSON.stringify(fields)},{passive:true})`)};
  async function job(action,seconds=300){await wait(`window.qaEvents.slice(${events}).some(e=>e.action===${JSON.stringify(action)}&&(e.id||e.error))`,'accepted '+action);const event=await js(`window.qaEvents.slice(${events}).filter(e=>e.action===${JSON.stringify(action)}).at(-1)`);events=await js('window.qaEvents.length');if(event.error)throw Error(event.error);const end=Date.now()+seconds*1000;while(Date.now()<end){const jobs=await read('jobs',{IDs:[event.id]}),j=jobs.find(j=>j.ID===event.id);if(j&&j.Status!=='running'){if(j.Status!=='done')throw Error(action+': '+j.Error+'\n'+j.Logs?.slice(-12).join('\n'));return}await sleep(800)}throw Error('Job exceeded '+seconds+' seconds: '+action)}
  const ownCard=()=>`CURRENT_APP`;
  async function card(){await page('apps');await wait(`Array.from(document.querySelectorAll('.installed-app')).some(c=>c.querySelector('h2')?.textContent===${JSON.stringify(current.Name)})`,'current application card')}
  async function action(text,kind,word){await card();await click(ownCard(),text);if(word!==undefined)await confirm(word);await job(kind)}
  async function searchTable(key){await page(key);await js(`document.getElementById('search').value=${JSON.stringify(current.Name)};document.getElementById('search').dispatchEvent(new Event('input'));true`);await sleep(200)}
  async function cleanupUI(){
   for(const d of await js(`Array.from(document.querySelectorAll('dialog[open]')).map(d=>d.id)`))await js(`document.getElementById(${JSON.stringify(d)}).close();true`);
   const entry=(await read('apps-list')).find(r=>r.Project.Name===current.Name);if(!entry)return;
   if(entry.Total>0){await action('卸载应用','app-uninstall','卸载应用')}else{await card();await click(ownCard(),'移除配置');await confirm('移除')}
   await wait(`!Array.from(document.querySelectorAll('.installed-app h2')).some(n=>n.textContent===${JSON.stringify(current.Name)})`,'app removed automatically');
   await searchTable('volumes');
   for(let n=0;n<12;n++){
    const own=(await read('volumes')).Volumes.filter(v=>v.Labels?.['com.docker.compose.project']===current.Name);if(!own.length)break;
    await searchTable('volumes');await click('#resourceTable','删除');await confirm('删除');await job('remove-volume');
   }
   assert(!(await read('containers')).some(c=>c.Labels?.['com.docker.compose.project']===current.Name),'test container left');
   assert(!(await read('volumes')).Volumes.some(v=>v.Labels?.['com.docker.compose.project']===current.Name),'test volume left');
   assert(!(await read('projects')).some(p=>p.Name===current.Name),'test configuration left');
  }
  async function probe(){
   const container=current.Name+'-app-1';assert(container.startsWith(fixture.Prefix+'-'));
   const id=current.ID;
   if(['postgres','postgres18'].includes(id))return docker(['exec','-e','PGPASSWORD='+password,container,'psql','-U','postgres','-d','app','-Atc','SELECT 1']);
   if(['mysql','mariadb'].includes(id))return docker(['exec','-e','MYSQL_PWD='+password,container,id==='mysql'?'mysql':'mariadb','-uroot','-Nse','SELECT 1']);
   if(id==='redis')return docker(['exec','-e','REDISCLI_AUTH='+password,container,'redis-cli','PING']);
   if(id==='memcached')return new Promise((resolve,reject)=>{const socket=net.connect(current.Port,'127.0.0.1',()=>socket.write('version\r\n'));socket.setTimeout(2500);socket.on('data',b=>{socket.end();String(b).startsWith('VERSION')?resolve('VERSION'):reject(Error('memcached response'))});socket.on('error',reject);socket.on('timeout',()=>{socket.destroy();reject(Error('memcached timeout'))})});
   const suffix=({grafana:'/api/health',prometheus:'/-/ready',registry:'/v2/',nextcloud:'/status.php',openlist:'/api/public/settings',n8n:'/healthz'})[id]||'/';
   const response=await request(current.Port,suffix);if(response.status<200||response.status>=400)throw Error('HTTP '+response.status+' '+response.body.slice(0,200));
   if(id==='grafana'&&!response.body.includes('ok'))throw Error('Grafana database not ready');
   if(id==='openlist'&&!response.body.includes('"code":200'))throw Error('OpenList API not ready');
   if(id==='homepage'&&response.body.includes('Host validation failed'))throw Error('Homepage host validation failed');
   if(id==='nextcloud'&&!response.body.includes('installed'))throw Error('Nextcloud status not ready');
   return 'HTTP '+response.status;
  }
  async function ready(){let last='';const end=Date.now()+150000;while(Date.now()<end){try{const result=await probe();return result}catch(e){last=e.message;await sleep(1500)}}throw Error('Application readiness: '+last)}
  async function dataProof(write){
   const id=current.ID,c=current.Name+'-app-1';
   if(['postgres','postgres18'].includes(id)){const sql=write?"CREATE TABLE qa_persistence (value text); INSERT INTO qa_persistence VALUES ('preserved'); SELECT value FROM qa_persistence;":"SELECT value FROM qa_persistence;";assert((await docker(['exec','-e','PGPASSWORD='+password,c,'psql','-U','postgres','-d','app','-Atc',sql])).includes('preserved'));return 'SQL insert/read'}
   if(['mysql','mariadb'].includes(id)){const sql=write?"CREATE TABLE app.qa_persistence (value varchar(40)); INSERT INTO app.qa_persistence VALUES ('preserved'); SELECT value FROM app.qa_persistence;":"SELECT value FROM app.qa_persistence;";assert((await docker(['exec','-e','MYSQL_PWD='+password,c,id==='mysql'?'mysql':'mariadb','-uroot','-Nse',sql])).includes('preserved'));return 'SQL insert/read'}
   if(id==='redis'){const args=['exec','-e','REDISCLI_AUTH='+password,c,'redis-cli'];if(write)await docker([...args,'SET','qa:persistence','preserved']);assert.equal(await docker([...args,'GET','qa:persistence']),'preserved');return 'Redis set/get'}
   if(id==='grafana'){
    const uid='qa-'+fixture.Prefix.slice(-10),headers={Authorization:'Basic '+Buffer.from('admin:'+password).toString('base64'),'Content-Type':'application/json'};
    assert.equal((await request(current.Port,'/api/user',{headers})).status,200,'Grafana administrator login');
    if(write){const created=await request(current.Port,'/api/dashboards/db',{method:'POST',headers,body:JSON.stringify({dashboard:{id:null,uid,title:'Toolbox QA',panels:[],schemaVersion:39},overwrite:false})});assert.equal(created.status,200,'Grafana dashboard create')}
    const saved=await request(current.Port,'/api/dashboards/uid/'+uid,{headers});assert.equal(saved.status,200);assert.equal(JSON.parse(saved.body).dashboard.title,'Toolbox QA');return 'Grafana authenticated dashboard create/read';
   }
   if(id==='gotify'){
    const headers={Authorization:'Basic '+Buffer.from('admin:'+password).toString('base64'),'Content-Type':'application/json'};
    if(write){const created=await request(current.Port,'/application',{method:'POST',headers,body:JSON.stringify({name:'Toolbox QA',description:'isolated acceptance'})});assert.equal(created.status,200,'Gotify authenticated application create');current.AppToken=JSON.parse(created.body).token;const sent=await request(current.Port,'/message?token='+encodeURIComponent(current.AppToken),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'preserved-'+fixture.Prefix,title:'Toolbox QA'})});assert.equal(sent.status,200,'Gotify message send')}
    const messages=await request(current.Port,'/message',{headers});assert.equal(messages.status,200);assert(messages.body.includes('preserved-'+fixture.Prefix),'Gotify saved message');return 'Gotify authenticated application and message';
   }
   if(id==='linkding'){
    const script=write?"from django.contrib.auth import get_user_model; from bookmarks.models import Bookmark; u=get_user_model().objects.get(username='admin'); assert u.check_password(__import__('os').environ['QA_PASSWORD']); Bookmark.objects.get_or_create(owner=u,url='https://example.com/',defaults={'title':'Toolbox QA','date_added':__import__('django.utils.timezone',fromlist=['now']).now(),'date_modified':__import__('django.utils.timezone',fromlist=['now']).now()})":"from bookmarks.models import Bookmark; assert Bookmark.objects.filter(url='https://example.com/',title='Toolbox QA').exists()";
    await docker(['exec','-e','QA_PASSWORD='+password,c,'python','manage.py','shell','-c',script]);return 'linkding administrator authentication and saved bookmark';
   }
   if(id==='ntfy'){
    if(write){const sent=await request(current.Port,'/toolbox-qa',{method:'POST',body:'preserved-'+fixture.Prefix});assert.equal(sent.status,200)}
    const saved=await request(current.Port,'/toolbox-qa/json?poll=1');assert.equal(saved.status,200);assert(saved.body.includes('preserved-'+fixture.Prefix));return 'ntfy publish/read and persistent message cache';
   }
   const inspection=JSON.parse(await docker(['inspect',c]))[0];assert.equal(inspection.Config.Labels['com.docker.compose.project'],current.Name);
   const mount=inspection.Mounts.find(m=>m.RW);if(!mount)return 'stateless application';
   const marker=mount.Destination.replace(/\/$/,'')+'/.hamster-matrix-proof';
   const proof=path.join(qa,current.ID+'-proof.txt'),readback=path.join(qa,current.ID+'-readback.txt');
   if(write){fs.writeFileSync(proof,'preserved-'+fixture.Prefix);await docker(['cp',proof,c+':'+marker])}
   await docker(['cp',c+':'+marker,readback]);assert.equal(fs.readFileSync(readback,'utf8'),'preserved-'+fixture.Prefix);return 'persistent mount write/read';
  }
  await win.loadURL(fixture.URL);await wait('window.hamsterDockerWorkspace?.online','connected Engine');
  await js(`window.qaEvents=[];window.qaOriginalFetch=window.fetch;window.fetch=async(...args)=>{const response=await window.qaOriginalFetch(...args);if(args[0]==='/api/docker'){let q;try{q=JSON.parse(args[1]?.body||'{}')}catch{}if(q){const data=await response.clone().json();window.qaEvents.push({action:q.Action,id:data.Job?.ID||data.ID||'',error:response.ok?'':data.error||JSON.stringify(data)})}}return response};true`);
  for(const selected of fixture.Apps){
   current=selected;const result={ID:current.ID,Version:current.Version,Name:current.Name,pass:false,checks:[]};results.push(result);progress('安装应用');
   try{
    await page('templates');await wait('document.querySelectorAll("#templateCards article").length>0','store');
    await js(`document.getElementById('shopSearch').value=${JSON.stringify(current.DisplayName)};document.getElementById('shopSearch').dispatchEvent(new Event('input'));true`);
    await wait(`Array.from(document.querySelectorAll('#templateCards article')).some(c=>c.querySelector('h2')?.textContent===${JSON.stringify(current.DisplayName)})`,'selected store item');
    await js(`Array.from(document.querySelectorAll('#templateCards article')).find(c=>c.querySelector('h2').textContent===${JSON.stringify(current.DisplayName)}).querySelector('button').click();true`);
    await wait('document.getElementById("appInstallDialog").open','install form');
    await js(`document.getElementById('appName').value=${JSON.stringify(current.Name)};document.getElementById('appVersion').value=${JSON.stringify(current.Version)};document.getElementById('appPort').value=${current.Port};document.getElementById('appBind').value='127.0.0.1';document.getElementById('appPassword').value=${JSON.stringify(password)};document.getElementById('appMedia').value=${JSON.stringify(current.MediaDirectory||'')};document.getElementById('appData').value=${JSON.stringify(current.DataDirectory||'')};for(const [k,v]of Object.entries(${JSON.stringify(current.Values)})){document.querySelector('[data-app-value="'+k+'"]').value=v}for(const[k,v]of Object.entries(${JSON.stringify(current.Ports)})){document.querySelector('[data-app-port="'+k+'"]').value=v}document.getElementById('appInstallForm').requestSubmit();true`);
    await confirm();await job('app-install');result.checks.push('商店表单安装完成');progress('等待应用就绪');
    result.checks.push(await ready());const inspected=JSON.parse(await docker(['inspect',current.Name+'-app-1']))[0];result.architecture=inspected.ImageManifestDescriptor?.platform?.architecture||await docker(['image','inspect',inspected.Image,'--format','{{.Architecture}}']);if(fixture.ExpectedArchitecture)assert.equal(result.architecture,fixture.ExpectedArchitecture,'actual application architecture');await card();fs.writeFileSync(path.join(qa,current.ID+'-installed.png'),(await win.webContents.capturePage()).toPNG());
    await click(ownCard(),'日志');await wait('document.getElementById("detailDialog").open','inline application log');assert.equal(await js('window.hamsterDockerWorkspace.page'),'apps');await js('document.getElementById("detailDialog").close();true');result.checks.push('当前页面查看日志');
    result.checks.push(await dataProof(true));progress('重启与持久化检查');await action('重启','compose-restart');await ready();await dataProof(false);result.checks.push('重启后可用且数据保留');
    if(['openlist','n8n','grafana','postgres18'].includes(current.ID)){await action('仅移除容器','compose-down','停止并移除');await action('部署 / 重试','compose-up');await ready();await dataProof(false);result.checks.push('移除后重新部署保留数据')}
    result.pass=true;
   }catch(error){result.error=String(error.stack).replaceAll(password,'[test password]');try{result.logs=(await docker(['logs','--tail','24',current.Name+'-app-1'])).replaceAll(password,'[test password]')}catch{};try{fs.writeFileSync(path.join(qa,current.ID+'-failed.png'),(await win.webContents.capturePage()).toPNG())}catch{}}
   finally{progress('卸载测试应用');try{await cleanupUI();result.checks.push('界面卸载容器、配置与数据卷')}catch(error){result.pass=false;result.cleanupError=error.message}progress('完成 '+current.ID)}
  }
  fs.writeFileSync(path.join(qa,'result.json'),JSON.stringify({pass:results.every(r=>r.pass),seed:fixture.Seed,results},null,2));
 }catch(error){fs.writeFileSync(path.join(qa,'result.json'),JSON.stringify({pass:false,error:error.stack,results},null,2))}
 finally{win?.destroy();fs.writeFileSync(path.join(qa,'done'),'done');app.quit()}
});
