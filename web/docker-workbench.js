/* Novice Docker workflows; daemon strings are always rendered as text. */
(()=>{'use strict';
 const W=window.hamsterDockerWorkspace;if(!W)return;
 const $=id=>document.getElementById(id),{node,button,notify,ask,request}=W;
 let catalog=[],registries=[],installed=[],prefs=null,activeApp=null,registryEditing='',publishImage=null,publishMode='',generation=0,onlineNext='',onlineRepo='',engineData=null,preferredRegistry='',preferredRepository='',storePage=0,onlineEpoch=0,onlineSources=[],onlineAbort=null,onlineTimer=null;
 let storeIcons={},iconsFlight=null;
 const iconKey=value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');
 function fillAppIcon(box){const keys=JSON.parse(box.dataset.iconKeys),src=keys.map(k=>storeIcons[k]).find(Boolean);if(!src||!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(src))return;const img=node('img');img.width=38;img.height=38;img.alt='';img.decoding='async';img.onerror=()=>img.remove();img.src=src;box.replaceChildren(img)}
 function appIcon(item){const box=node('span',undefined,'app-icon');box.setAttribute('aria-hidden','true');box.dataset.iconKeys=JSON.stringify([item.ID?.replace(/^bt-/,''),item.Template?.Slug,item.Name,...(item.Aliases||[]),item.Image?.split('/').pop()].filter(Boolean).map(iconKey));fillAppIcon(box);return box}
 function loadIcons(){if(!iconsFlight)iconsFlight=request('app-icons').then(value=>{storeIcons=value||{};document.querySelectorAll('.app-icon').forEach(fillAppIcon)}).catch(()=>{iconsFlight=null});return iconsFlight}
 function scrollStoreTop(){const target=$('shopToolbar'),header=document.querySelector('.workspace-docker>header');if(!target)return;const top=Math.max(0,target.getBoundingClientRect().top+window.scrollY-(header?.getBoundingClientRect().height||0)-12);window.scrollTo({top,behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}
 const field=(value='',type='text')=>{const el=node('input');el.type=type;el.value=value;return el};
 const label=(text,input)=>{const el=W.copy(node('label'),text);el.append(input);return el};
 const hint=text=>W.copy(node('p',undefined,'hint'),text);
 const option=(text,value)=>{const el=node('option',text);el.value=value;return el};
 const content=()=>$('workbenchContent'),toolbar=()=>$('workbenchToolbar');
 const localized=source=>window.hamsterPresentation?.text(source)||source;
 const setError=text=>W.copy($('workbenchNotice'),text);
 const registryTitle=reg=>reg.ID==='dockerhub'&&reg.Name==='Docker Hub 官方仓库'||reg.PublicMirror?reg.Name:'{name}';
 const registryText=reg=>localized(registryTitle(reg)==='{name}'?'':reg.Name)||reg.Name;
 const registryCopy=(el,reg)=>W.copy(el,registryTitle(reg),{name:reg.Name});
 const registryOption=reg=>registryCopy(option(reg.Name,reg.ID),reg);
 const lines=text=>text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
 async function loadRegistries(){registries=await request('registries');const selected=$('pullSavedRegistry').value;$('pullSavedRegistry').replaceChildren(W.copy(option('不使用已保存登录 / 本次输入',''),'不使用已保存登录 / 本次输入'),...[...registries,...onlineSources].map(registryOption));if([...registries,...onlineSources].some(r=>r.ID===selected))$('pullSavedRegistry').value=selected;if($('createSavedRegistry')){const previous=$('createSavedRegistry').value;$('createSavedRegistry').replaceChildren(W.copy(option('不使用已保存登录',''),'不使用已保存登录'),...registries.map(registryOption));if(registries.some(r=>r.ID===previous))$('createSavedRegistry').value=previous}return registries}
 function selectRegistry(){const el=node('select');W.attribute(el,'aria-label','镜像仓库');el.append(...registries.map(registryOption));return el}
 function currentRegistry(id){return [...registries,...onlineSources].find(r=>r.ID===id)}
 async function task(action,data={},host=W.host){const value=await W.mutate(action,data,{host});await W.showJob(value);return value}
 function safeLink(text,address){const el=W.copy(node('a'),text);const parsed=new URL(address,location.href);if(!['http:','https:'].includes(parsed.protocol))throw Error('应用地址格式无效');el.href=parsed.href;el.target='_blank';el.rel='noopener noreferrer';return el}
 function installationSummary(values,plan,item){const root=node('div',undefined,'install-confirm-summary'),list=node('dl',undefined,'install-confirm-fields');for(const [name,value]of [['应用名称',values.Name],['镜像',plan.Images?.join('\n')||item.Image+':'+values.Version],['访问端口',values.Bind+':'+values.Port],['访问范围',values.Bind==='127.0.0.1'||values.Bind==='::1'?'仅 Docker 主机本机':'允许其他设备访问，请配置防火墙和应用认证'],['数据位置',values.DataDirectory||'Docker 持久化数据卷（跟随 Docker 存储盘）']]){
   const generated=name==='访问范围'||(name==='数据位置'&&!values.DataDirectory);
   list.append(W.copy(node('dt'),name),generated?W.copy(node('dd'),value):node('dd',value));
  }
  if(values.MediaDirectory)list.append(W.copy(node('dt'),'只读媒体目录'),node('dd',values.MediaDirectory));for(const p of item.Recipe?.Ports||[])list.append(node('dt',p.Label),node('dd',values.Bind+':'+(values.Ports[p.Key]||p.Default)+' / '+p.Protocol.toUpperCase()));root.append(list,W.copy(node('p',undefined,'install-confirm-note'),'确认后将下载镜像并创建应用。移除应用容器时保留数据卷和主机目录。'));return root}
 function appValues(){return{ID:activeApp.ID,Name:$('appName').value.trim(),Version:$('appVersion').value,Port:Number($('appPort').value),Bind:$('appBind').value,DataDirectory:$('appData').value.trim(),MediaDirectory:$('appMedia').value.trim(),Password:$('appPassword').value,Values:Object.fromEntries([...$('appExtraFields').querySelectorAll('[data-app-value]')].map(el=>[el.dataset.appValue,el.value])),Ports:Object.fromEntries([...$('appExtraFields').querySelectorAll('[data-app-port]')].map(el=>[el.dataset.appPort,Number(el.value)]))}}
 async function openApp(item){if(item.Guided){window.hamsterDockerDiscovery?.openGuide(item);return}if(!W.online){notify('请先连接 Docker 主机，再安装应用');W.connect();return}if(W.os==='windows')throw Error('应用商店使用 Linux 镜像，请切换为 Linux 容器');const target=W.host;const defaults=await request('preferences',{}, {host:target});if(target!==W.host)return;activeApp=item;prefs=defaults;$('appInstallForm').reset();$('appExtraFields').replaceChildren();for(const p of item.Recipe?.Parameters||[]){const input=field(p.Default||'',p.Type==='password'?'text':p.Type);input.dataset.appValue=p.Key;input.required=!!p.Required;if(p.Type==='password'){input.className='secret';input.autocomplete='off'}const row=label(p.Label,input);if(p.Type==='password'){const wrap=node('div',undefined,'secret-row'),eye=button('显示',b=>{const hidden=input.classList.toggle('secret');W.copy(b,hidden?'显示':'隐藏');input.focus()},'eye');wrap.append(input,eye);row.append(wrap)}if(p.Help)row.append(hint(p.Help));$('appExtraFields').append(row)}for(const p of item.Recipe?.Ports||[]){const input=field(p.Default,'number');input.min=1;input.max=65535;input.required=true;input.dataset.appPort=p.Key;const port=W.copy(node('label'),'{label}（{protocol} 端口）',{label:p.Label,protocol:p.Protocol.toUpperCase()});port.append(input);$('appExtraFields').append(port)}W.copy($('appInstallTitle'),'安装 {name}',{name:item.Name});W.copy($('appInstallDescription'),item.Description||'');$('appName').value=item.ID;$('appVersion').replaceChildren(...item.Tags.map(tag=>option(tag,tag)));$('appPort').value=item.Port;$('appBind').value=prefs.DefaultBind==='0.0.0.0'?'0.0.0.0':'127.0.0.1';$('appData').value=prefs.AppDataDirectory||'';$('appPasswordRow').hidden=!item.Password;$('appPassword').required=!!item.Password;$('appMediaRow').hidden=!item.Media;$('appMedia').required=!!item.Media;$('appPreview').hidden=true;$('appPreview').textContent='';W.copy($('appInstallError'),'');W.copy($('appFirstSteps'),'{instructions} · 推荐可用内存至少 {size}',{instructions:()=>localized(item.FirstSteps||''),size:W.formatBytes(item.MemoryMB*1024*1024)});$('appOfficialDocs').href=item.Documentation;W.showDialog('appInstallDialog')}
 $('appPreviewButton').onclick=async()=>{try{const result=await request('app-preview',{App:appValues()},{host:W.dialogHost('appInstallDialog')});$('appPreview').textContent=result.YAML;$('appPreview').hidden=false;W.copy($('appInstallError'),'')}catch(e){W.copy($('appInstallError'),e.message)}};
 $('appInstallForm').onsubmit=async event=>{event.preventDefault();$('appInstallSubmit').disabled=true;try{const target=W.dialogHost('appInstallDialog'),values=appValues();const plan=await request('app-preview',{App:values},{host:target});if(!await ask('安装 {name}',installationSummary(values,plan,activeApp),'',{values:{name:activeApp.Name}}))return;const result=await request('app-install',{App:values,Confirm:'安装应用',CatalogRevision:plan.CatalogRevision},{host:target});$('appInstallDialog').close();notify('应用开始安装，可在任务记录查看进度');await W.showJob(result)}catch(e){W.copy($('appInstallError'),e.message)}finally{$('appInstallSubmit').disabled=false}};
 $('appInstallDialog').addEventListener('close',()=>{$('appPassword').value='';$('appExtraFields').replaceChildren();$('appPreview').textContent='';activeApp=null});
 async function renderStore(){const target=W.host,stamp=++generation;try{const result=await Promise.all([request('app-catalog'),request('apps-list'),request('preferences')]);if(stamp!==generation||target!==W.host||W.page!=='templates')return;[catalog,installed,prefs]=result;const chosen=$('shopCategory').value;const cats=[...new Set(catalog.map(a=>a.Category))];$('shopCategory').replaceChildren(W.copy(option('全部分类',''),'全部分类'),...cats.map(c=>W.copy(option(c,c),c)));$('shopCategory').value=chosen;W.copy($('shopError'),'');drawStore();void loadIcons();window.hamsterDockerDiscovery?.storeLoaded(catalog)}catch(e){W.copy($('shopError'),e.message)}}
 function drawStore(){
  const normalize=value=>String(value||'').normalize('NFKC').toLocaleLowerCase(),terms=normalize($('shopSearch').value).trim().split(/\s+/).filter(Boolean),cat=$('shopCategory').value,mode=$('shopDeployMode').value,sort=$('shopSort').value;
  const relatedByID=new Map();for(const row of installed){const id=row.Project.ApplicationID;if(!relatedByID.has(id))relatedByID.set(id,[]);relatedByID.get(id).push(row)}
  const list=$('templateCards');list.replaceChildren();const filtered=catalog.filter(a=>{
   const text=normalize([a.ID,a.Name,a.Image,a.Description,a.Category,localized(a.Description||''),localized(a.Category||''),...(a.Aliases||[])].join(' ')),added=relatedByID.has(a.ID);
   return (!cat||a.Category===cat)&&terms.every(term=>text.includes(term))&&(!mode||(mode==='ready'&&!a.Guided)||(mode==='guided'&&a.Guided)||(mode==='added'&&added)||(mode==='not-added'&&!added))
  });
  const byName=(a,b)=>a.Name.localeCompare(b.Name,'zh-CN',{numeric:true,sensitivity:'base'});
  if(sort==='name')filtered.sort(byName);else if(sort==='memory')filtered.sort((a,b)=>(a.MemoryMB>0?a.MemoryMB:Infinity)-(b.MemoryMB>0?b.MemoryMB:Infinity)||byName(a,b));
  storePage=Math.min(storePage,Math.max(0,Math.ceil(filtered.length/24)-1));const visible=filtered.slice(storePage*24,storePage*24+24);
  for(const item of visible){
   const card=node('article',undefined,'template-card app-store-card'),head=node('div',undefined,'app-card-head');head.append(appIcon(item),node('h2',item.Name));
   const related=relatedByID.get(item.ID)||[],count=related.length,pending=related.filter(r=>r.Operation?.Status==='running').length;
   const category=appCopy('small',item.Category||'','hint');
   if(item.Architectures?.length)category.append(' · ',appCopy('span','镜像架构：{arch}',undefined,{arch:item.Architectures.join(' / ')}));
   if(count)category.append(' · ',appCopy('span','已添加 {count} 份',undefined,{count}));
   if(pending)category.append(' · ',appCopy('span','{count} 份处理中',undefined,{count:pending}));
   card.append(head,category,appCopy('p',item.Description||''),appCopy('small',item.Template?'公开部署模板 · 先核对条件':item.Guided?'部署向导 · 请先核对条件':item.Recipe?.ImageParameter?'自建镜像部署':'一键安装 · {image}','hint',{image:item.Image}));
   if(!item.Guided&&item.MemoryMB>0)card.append(appCopy('small','可用内存建议 ≥ {size}','hint',{size:W.formatBytes(item.MemoryMB*1024*1024)}));
   const actions=node('div',undefined,'row-actions');actions.append(button(item.Guided?'部署向导':'安装',()=>openApp(item),item.Guided?'book':'download'),safeLink('官方说明 ↗',item.Documentation));card.append(actions);list.append(card)
  }
  if(!visible.length){list.append(hint('没有匹配应用，可减少关键词或清除筛选。'),button('清除筛选',()=>{$('shopSearch').value='';$('shopCategory').value='';$('shopDeployMode').value='';storePage=0;drawStore()},'refresh'))}
  const pages=$('shopPagination');if(pages){pages.replaceChildren(button('上一页',()=>{storePage--;drawStore();scrollStoreTop()},'previous'),appCopy('span','{count} 款 · {page} / {pages}',undefined,{count:filtered.length,page:storePage+1,pages:Math.max(1,Math.ceil(filtered.length/24))}),button('下一页',()=>{storePage++;drawStore();scrollStoreTop()},'next'));pages.firstChild.disabled=storePage===0;pages.lastChild.disabled=(storePage+1)*24>=filtered.length}
 }
 window.addEventListener('hamster-presentation-change',()=>{if(W.page==='templates'&&$('shopSearch').value.trim()&&catalog.length)drawStore()});
 $('shopSearch').oninput=()=>{storePage=0;drawStore()};$('shopCategory').onchange=()=>{storePage=0;drawStore()};$('shopDeployMode').onchange=()=>{storePage=0;drawStore()};$('shopSort').onchange=()=>{storePage=0;drawStore()};$('shopInstalled').onclick=()=>W.setPage('apps');
 let accessState=null,accessEpoch=0;
 async function openAppAccess(row){
  const target=W.host,epoch=++accessEpoch;accessState=null;
  W.copy($('appAccessTitle'),'{name} · 访问设置',{name:row.Project.Name});
  W.copy($('appAccessNotice'),'正在读取已保存的端口配置…');W.copy($('appAccessError'),'');
  $('appAccessFields').hidden=$('appAccessSave').hidden=true;W.showDialog('appAccessDialog');
  try{
   const p=await request('project-read',{ID:row.Project.ID},{host:target});
   if(epoch!==accessEpoch||!$('appAccessDialog').open||target!==W.host)return;
   accessState={project:p,host:target,editable:false};
   if(p.External||p.TemplateSHA)throw Error('此应用使用完整或外部 Compose 配置，请在“打开 Compose 配置”中修改端口，再部署。');
   let doc;try{doc=JSON.parse(p.YAML)}catch{throw Error('此应用使用自定义 YAML，请在 Compose 配置中调整端口。')}
   const app=doc.services?.app,ports=app?.ports;
   if(!Array.isArray(ports)||ports.length!==1||!ports[0]||typeof ports[0]!=='object'||Array.isArray(ports[0])||!['tcp',undefined].includes(ports[0].protocol)||!/^\d+$/.test(String(ports[0].published))||!/^\d+$/.test(String(ports[0].target)))throw Error('此应用包含特殊或多端口配置，请通过 Compose 配置分别调整。');
   if(!['127.0.0.1','0.0.0.0'].includes(ports[0].host_ip))throw Error('此应用使用自定义绑定地址，请通过 Compose 配置调整，以免改变原访问范围。');
   if(Object.values(doc.services).some(service=>service.build||service.pull_policy==='always'))throw Error('此应用使用自定义构建或强制拉取，请通过 Compose 配置确认后部署。');
   accessState={...accessState,doc,port:ports[0],editable:true};$('appAccessBind').value=ports[0].host_ip;$('appAccessPort').value=ports[0].published;$('appAccessFields').hidden=$('appAccessSave').hidden=false;
   W.copy($('appAccessNotice'),'容器端口 {port}/tcp。保存并部署会短暂重建此应用，原数据卷和主机目录保留；未运行的项目会启动。',{port:ports[0].target});
  }catch(e){if(epoch===accessEpoch&&$('appAccessDialog').open){W.copy($('appAccessNotice'),'');W.copy($('appAccessError'),e.message)}}
 }
 $('appAccessAdvanced').onclick=async()=>{try{const p=accessState?.project;if(!p)return;if(accessState.host!==W.host)throw Error('主机已变化，请重新打开设置');$('appAccessDialog').close();await W.openProject(p.ID)}catch(e){notify(e.message,true)}};
 $('appAccessForm').onsubmit=async event=>{
  event.preventDefault();const state=accessState,save=$('appAccessSave');if(!state?.editable||save.disabled)return;save.disabled=true;
  try{
   const bind=$('appAccessBind').value,port=Number($('appAccessPort').value);
   if(!['127.0.0.1','0.0.0.0'].includes(bind)||!Number.isInteger(port)||port<1||port>65535)throw Error('请选择访问范围，并填写 1–65535 的有效端口');
   if(state.host!==W.host)throw Error('主机已变化，请重新打开设置');
   if(bind===state.doc.services.app.ports[0].host_ip&&port===Number(state.doc.services.app.ports[0].published)){$('appAccessDialog').close();notify('访问设置未变化');return}
   const summary=bind==='127.0.0.1'
    ?'{name} 将仅允许 Docker 主机本机通过 {port} 端口访问。保存并部署时可能短暂中断，挂载数据保留。'
    :'{name} 将使用主机端口 {port}，允许局域网 / 公网 IP 访问。保存并部署时可能短暂中断，挂载数据保留。';
   if(!await ask('更新应用访问设置',summary,'',{values:{name:state.project.Name,port}}))return;
   if(state.host!==W.host||state!==accessState||!$('appAccessDialog').open)throw Error('设置窗口或主机已变化，请重新打开设置');
   const doc=JSON.parse(JSON.stringify(state.doc));doc.services.app.ports[0].host_ip=bind;doc.services.app.ports[0].published=String(port);
   const saved=await request('project-save',{Project:{...state.project,YAML:JSON.stringify(doc,null,2)}},{host:state.host});state.project=saved;state.doc=doc;
   await W.mutate('compose-up',{ID:saved.ID},{host:state.host});$('appAccessDialog').close();notify('访问配置已保存，正在部署；完成后请使用 Docker 主机地址和端口访问');
   if(state.host===W.host&&W.page==='apps')await showApps(++generation,state.host);
  }catch(e){W.copy($('appAccessError'),e.message)}finally{save.disabled=false}
 };
 $('appAccessDialog').addEventListener('close',()=>{accessEpoch++;accessState=null;W.copy($('appAccessError'),'')});
 const appStatusLabels={
  installing:'正在安装',deploying:'正在部署',updating:'正在更新',stopping:'正在停止',uninstalling:'正在卸载',
  processing:'正在处理','install-failed':'安装未完成','uninstall-failed':'卸载未完成',
  running:'运行中',partial:'部分运行',stopped:'已停止','not-created':'仅保留配置',unknown:'状态未知',
  paused:'已暂停',created:'尚未启动',dead:'容器异常',failed:'异常退出',removing:'删除中',
  unhealthy:'健康检查失败',starting:'初始化中',restarting:'重启中'
 };
 const appStatusHelp={
  installing:'安装正在后台运行，可查看任务进度。',
  deploying:'正在部署容器，请等待完成。',
  updating:'正在更新镜像和应用，请等待完成。',
  stopping:'正在停止应用，请稍等。',
  uninstalling:'卸载完成后，应用会从列表移除，数据保留。',
  processing:'应用任务执行中，请查看任务进度。',
  'install-failed':'上次安装未完成，请查看任务日志，修复后重试部署。',
  'uninstall-failed':'上次卸载未完成。请查看任务日志，或移除配置。原数据保留。',
  running:'进程已启动，首次访问仍可能需要等待应用初始化。',
  partial:'部分容器未运行。请先查看容器日志，恢复已暂停的容器，再重试部署。',
  paused:'容器已暂停，请在容器列表中恢复。',
  created:'容器尚未启动，可重试部署。若端口绑定失败，请先修改配置。',
  stopped:'容器已停止，可重新启动。',
  failed:'容器异常退出。请查看日志，修复配置、权限或资源问题后重试。',
  dead:'容器异常。请备份数据、查看容器状态，再按原配置重建并保留数据卷。',
  removing:'正在删除容器，请等待完成后刷新。',
  'not-created':'当前只保留应用配置，可重新部署或移除配置。原数据保留。',
  unknown:'无法读取运行状态，请重新连接 Docker 主机后刷新。',
  unhealthy:'健康检查失败。请查看日志并检查端口及数据库等依赖。',
  starting:'正在初始化与健康检查。若长时间未就绪，请查看日志。',
  restarting:'容器反复重启。请查看日志与重启策略，必要时先停止容器再修复配置。'
 };
 const appActions=[
  ['compose-up','部署 / 重试','play',state=>!['paused','removing','unknown'].includes(state)],
  ['compose-start','启动','play',state=>['stopped','created','failed'].includes(state)],
  ['compose-stop','停止','pause',state=>['running','partial','restarting','unhealthy','starting'].includes(state)],
  ['compose-restart','重启','play',state=>['running','partial','stopped','failed','unhealthy','starting'].includes(state)],
  ['compose-logs','日志','file',(state,total)=>total>0&&!['not-created','unknown'].includes(state)]
 ];
 const appCopy=(tag,source,cls,values)=>W.copy(node(tag,undefined,cls),source,values);
 function appTitle(button,source){
  if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(button,'title',source);
  else button.title=source;
 }
 function installedAppAccess(row){
  const access=node('div',undefined,'app-access'),address=row.Access||'';
  const publicPort=/^已允许其他设备访问；请使用 Docker 主机的可达 IP:([0-9]+)，并确认端口已放行$/.exec(address);
  if(publicPort)access.append(appCopy('span','已允许其他设备访问；请使用 Docker 主机的可达 IP:{port}，并确认端口已放行','hint',{port:publicPort[1]}));
  else if(row.URL||/^\[?[a-z\d:.\-]+\]?:\d+$/i.test(address))access.append(node('code',address));
  else access.append(appCopy('span',address,'hint'));
  if(row.URL&&row.Running>0)access.append(safeLink('打开应用 ↗',row.URL));
  return access;
 }
 function installedAppActions(row,target,recovery){
  const {Project:p,State:state,Total:total,Operation:operation}=row;
  const busy=operation?.Status==='running',actions=node('div',undefined,'row-actions');
  function add(label,run,icon,{online=true,idle=true,available=true,title=''}={}){
   const control=button(label,run,icon);
   control.disabled=(!W.online&&online)||(busy&&idle)||!available;
   if(!W.online&&online)appTitle(control,'请先连接 Docker 主机');
   else if(busy&&idle)appTitle(control,'应用任务正在执行，请等待完成或到任务记录取消。');
   else if(title)appTitle(control,title);
   actions.append(control);
  }
  if(operation?.ID)add(busy?'查看安装 / 处理进度':'查看上次任务',()=>W.showJob({ID:operation.ID}),'file',{online:false,idle:false});
  for(const [action,text,icon,allowed] of appActions){
   add(text,()=>action==='compose-logs'?W.openDetail('project-logs',{Id:p.ID,Names:['/'+p.Name]}):task(action,{ID:p.ID},target),icon,{available:allowed(state,total),title:recovery});
  }
  add('查看容器',()=>W.setPage('containers'),'cube',{idle:false});
  add('访问设置',()=>openAppAccess(row),'settings');
  add('配置',()=>W.openProject(p.ID),'edit',{online:false});
  add('更新镜像',async()=>{
   if(!await ask('更新应用','先备份此应用的数据。按安装时的标签拉取并重新部署；latest / stable 等标签可能包含大版本变化，请先阅读官方升级说明。'))return;
   await task('app-update',{ID:p.ID,Confirm:'更新应用'},target);
  },'refresh');
  add('仅移除容器',async()=>{
   if(!await ask('仅移除应用容器','应用容器会停止并移除；数据和应用配置保留，此卡片仍会显示，可重新部署。需要从列表移除应用时，请使用“卸载应用”。','停止并移除',{localizeWord:true}))return;
   await task('compose-down',{ID:p.ID,Confirm:'停止并移除'},target);
  },'trash',{available:total>0,title:total===0?'当前没有容器；可点击移除配置':''});
  const empty=total===0&&['not-created','install-failed','uninstall-failed'].includes(state);
  add(empty?'移除配置':'卸载应用',async()=>{
   if(empty){
    if(!await ask('移除应用配置','只从工具箱移除此应用配置，卡片将从列表移除。不会删除 Docker 数据卷、主机目录或其他容器。','移除',{localizeWord:true}))return;
    await request('project-delete',{ID:p.ID,ConfigVersion:p.Version,Confirm:'移除'},{host:target});
    if(target===W.host&&W.page==='apps')await showApps(++generation,target);
    notify('应用配置已移除，原数据保留');return;
   }
   if(!await ask('卸载应用','将停止并移除此应用的容器和项目网络，同时移除工具箱中的应用配置；完成后卡片从列表消失。Docker 数据卷和主机目录中的原数据保留。','卸载应用',{localizeWord:true}))return;
   await W.mutate('app-uninstall',{ID:p.ID,ConfigVersion:p.Version,Confirm:'卸载应用'},{host:target});
   if(target===W.host&&W.page==='apps')await showApps(++generation,target);
  },'trash');
  return actions;
 }
 async function showApps(stamp,target){
  const apps=await request('apps-list');
  if(stamp!==generation||target!==W.host)return;
  installed=apps;
  if(!toolbar().querySelector('button'))toolbar().append(button('安装新应用',()=>W.setPage('templates'),'add'));
  setError('卸载应用会移除容器和应用配置，保留数据；仅移除容器后仍可重新部署。首次启动可能仍在初始化。');
  const grid=node('div',undefined,'installed-app-grid');
  for(const row of installed){
   const {Project:p,State:state,Operation:operation}=row,item=catalog.find(app=>app.ID===p.ApplicationID);
   const title=row.Name||item?.Name||p.ApplicationID,recovery=appStatusHelp[state]||appStatusHelp.unknown;
   const card=node('article',undefined,'panel installed-app'),head=node('div',undefined,'app-card-head');
   head.append(node('h2',p.Name),appCopy('span',appStatusLabels[state]||state,'status '+state));
   card.append(head,appCopy('p',recovery,'hint'),appCopy('p','{name} · {version} · 容器 {running}/{total}','hint',{name:title,version:p.Application.Version,running:row.Running,total:row.Total}));
   card.append(installedAppAccess(row),appCopy('p',row.Instructions||'','hint'));
   if(row.Endpoints?.length)card.append(appCopy('p','实际端口：{ports}','hint',{ports:row.Endpoints.join(' · ')}));
   if(operation?.Status==='running')card.append(appCopy('p',operation.Phase||'任务执行中','app-operation-phase'));
   else if(['failed','cancelled'].includes(operation?.Status))card.append(appCopy('p',operation.Error||'上次任务未完成，请查看任务日志','error app-operation-error'));
   card.append(installedAppActions(row,target,recovery));grid.append(card);
  }
  content().replaceChildren(grid);
  if(!installed.length)content().append(appCopy('p','还没有通过应用商店安装的应用，点击“安装新应用”开始。原有 Compose 项目仍在高级编排中。','hint'));
 }
 async function showRegistries(stamp,target){await loadRegistries();if(stamp!==generation||target!==W.host)return;toolbar().append(button('添加仓库',()=>openRegistry(), 'add'),button('线上镜像',()=>W.setPage('online'),'image'));setError('保存仓库地址、命名空间和登录账号；密码加密保存，列表不返回密码。此处不会创建或删除云平台上的仓库。');const grid=node('div',undefined,'installed-app-grid');for(const reg of registries){const card=node('article',undefined,'panel');card.append(registryCopy(node('h2'),reg),node('code',(reg.HTTP?'http://':'https://')+reg.Server),appCopy('p','命名空间：{namespace} · 账号：{user} · {password}','hint',{namespace:()=>reg.Namespace||localized('未限定'),user:()=>reg.Username||localized('匿名'),password:()=>localized(reg.HasPassword?'已加密保存密码':'未保存密码')}),node('p',reg.Note||'','hint'));const actions=node('div',undefined,'row-actions');actions.append(button('编辑',()=>openRegistry(reg),'edit'),button('验证登录',async()=>{const result=await request('registry-test',{RegistryID:reg.ID},{host:target});notify(result.Message||'仓库验证成功')},'check'),button('浏览镜像',()=>{preferredRegistry=reg.ID;W.setPage('online')},'image'),button(reg.ID==='dockerhub'?'恢复匿名':'移除记录',async()=>{if(!await ask('移除仓库登录记录','只移除工具箱的地址和登录信息，不删除线上镜像；Docker Hub 会保留匿名入口。','移除',{localizeWord:true}))return;await request('registry-delete',{RegistryID:reg.ID,Confirm:'移除'});notify('仓库登录记录已移除');await show('registries')},'trash'));card.append(actions);grid.append(card)}content().append(grid)}
 function openRegistry(reg){registryEditing=reg?.ID||'';$('registryForm').reset();$('registryName').value=reg?.Name||'';$('savedRegistryServer').value=reg?.Server||'';$('registryNamespace').value=reg?.Namespace||'';$('savedRegistryUser').value=reg?.Username||'';$('registryNote').value=reg?.Note||'';$('registryHTTP').checked=!!reg?.HTTP;W.copy($('registrySaveError'),'');W.showDialog('registryDialog')}
 $('registryForm').onsubmit=async event=>{event.preventDefault();const button=event.submitter||$('registryForm').querySelector('[type=submit]');button.disabled=true;try{await request('registry-save',{Registry:{ID:registryEditing,Name:$('registryName').value.trim(),Server:$('savedRegistryServer').value.trim(),Namespace:$('registryNamespace').value.trim(),Username:$('savedRegistryUser').value,Password:$('savedRegistryPassword').value,Note:$('registryNote').value,HTTP:$('registryHTTP').checked},ClearPassword:$('registryClearPassword').checked});$('registryDialog').close();await loadRegistries();notify('仓库登录已加密保存');if(W.page==='registries')await show('registries')}catch(e){W.copy($('registrySaveError'),e.message)}finally{button.disabled=false}};$('registryDialog').addEventListener('close',()=>$('savedRegistryPassword').value='');
 function openPull(image,id){const source=onlineSources.find(r=>r.ID===id);if(source&&!Array.from($('pullSavedRegistry').options).some(o=>o.value===id))$('pullSavedRegistry').append(W.copy(option('',source.ID),'{source}（匿名）',{source:()=>registryText(source)}));$('pullImage').value=image;$('pullSavedRegistry').value=id||'';$('registryPassword').value='';$('pullError').textContent='';W.showDialog('pullDialog')}
 async function showOnline(stamp,target){
  await loadRegistries();
  const sources=await request('image-sources').catch(()=>[]);onlineSources=Array.isArray(sources)?sources:[];
  if(stamp!==generation||target!==W.host)return;
  onlineNext='';const select=selectRegistry();select.id='onlineRegistry';
  for(const source of onlineSources)select.append(registryOption(source));
  let remembered='';try{remembered=localStorage.getItem('hamster.docker.onlineSource.'+target)||''}catch{}
  const chosen=preferredRegistry||remembered;if(currentRegistry(chosen))select.value=chosen;preferredRegistry='';
  const search=field();search.id='onlineQuery';search.type='search';W.attribute(search,'placeholder','镜像关键词或完整路径，例如 nginx、team/my-app');W.attribute(search,'aria-label','镜像关键词');
  const searchButton=button('搜索 / 浏览',()=>searchOnline(false),'search');searchButton.id='onlineSearch';
  const tagsButton=button('查看标签',()=>tagsOnline(false),'layers');tagsButton.id='onlineTags';
  toolbar().append(select,search,searchButton,tagsButton,button('拉取指定镜像',()=>{
   const reg=currentRegistry(select.value),input=search.value.trim();if(!input)throw Error('请输入镜像路径');
   const split=input.lastIndexOf(':'),tagged=split>input.lastIndexOf('/');openPull(reference(reg,tagged?input.slice(0,split):input,tagged?input.slice(split+1):'latest',reg.Server!=='docker.io'),reg.ID);
  },'download'));
  const status=node('section',undefined,'online-status');status.id='onlineStatus';status.setAttribute('aria-live','polite');content().before(status);
  select.onchange=()=>{cancelOnline();content().replaceChildren();onlineNext='';try{localStorage.setItem('hamster.docker.onlineSource.'+target,select.value)}catch{}drawOnlineStatus('idle');setError(sourceDescription(currentRegistry(select.value)))};
  search.oninput=()=>{cancelOnline();drawOnlineStatus('idle')};select.dispatchEvent(new Event('change'));
  search.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();void searchOnline(false)}};
  const hot=node('div',undefined,'online-popular');hot.append(hint('常用公开镜像'));
  for(const image of ['nginx','redis','postgres','mysql','jellyfin/jellyfin','louislam/uptime-kuma'])hot.append(button(image,()=>{search.value=image;return searchOnline(false)},'image'));content().append(hot);
  if(preferredRepository){search.value=preferredRepository;preferredRepository='';await tagsOnline(false)}
 }
 function sourceDescription(reg){return reg?.PublicMirror?(reg.CanListTags===false?'当前为国内公共源：关键词使用本地常用镜像索引。此源不提供标签列表，可填写完整镜像与标签直接拉取，或切换毫秒源。公共源可能限流。':'当前为国内公共源：关键词使用本地常用镜像索引。标签通过所选源在线读取，也可填写完整镜像路径直接拉取。公共源可能限流。'):reg?.Server==='docker.io'?'Docker Hub 支持在线关键词搜索；填写完整路径可以查看版本标签。':'点击“搜索 / 浏览”读取仓库目录；未开放目录的仓库可填写完整镜像路径查看标签或拉取。'}
 function sourceRepo(reg,repo){
  repo=repo.trim();if(!reg.PublicMirror)return repo;
  if(repo.startsWith(reg.Server+'/'))repo=repo.slice(reg.Server.length+1);
  if(reg.Prefix&&repo.startsWith(reg.Prefix))repo=repo.slice(reg.Prefix.length);
  repo=repo.replace(/^(docker\.io|index\.docker\.io)\//,'');
  if(repo.split('/')[0].includes('.')||repo.includes('://'))throw Error('此公共源用于 Docker Hub 镜像，请填写 nginx 或 namespace/image');
  if(!repo.includes('/'))repo='library/'+repo;
  return (reg.Prefix||'')+repo;
 }
 function reference(reg,repo,tag,applyNamespace=true){
  repo=repo.trim();if(reg.PublicMirror)repo=sourceRepo(reg,repo);else{if(repo.startsWith(reg.Server+'/'))repo=repo.slice(reg.Server.length+1);if(applyNamespace&&reg.Namespace&&!repo.includes('/'))repo=reg.Namespace+'/'+repo}
  return(reg.Server==='docker.io'?'':reg.Server+'/')+repo+':'+tag;
 }
 function cancelOnline(){onlineEpoch++;onlineAbort?.abort();onlineAbort=null;clearInterval(onlineTimer);onlineTimer=null;for(const id of ['onlineSearch','onlineTags'])if($(id))$(id).disabled=false;content().removeAttribute('aria-busy')}
 function drawOnlineStatus(state,message='',operation='search',values){
  const box=$('onlineStatus');if(!box)return;box.replaceChildren();box.className='online-status '+state;box.hidden=state==='idle';
  if(state==='idle')return;
  const text=appCopy('p',message,undefined,values);box.append(text);
  if(state==='loading'){text.className='online-loading';box.append(button('取消',()=>{cancelOnline();drawOnlineStatus('idle');setError('已取消查询，可修改关键词或切换源后重试')},'close'));return text}
  if(state==='error'){
   const actions=node('div',undefined,'row-actions');actions.append(button('重试',()=>operation==='tags'?tagsOnline(false):searchOnline(false),'refresh'));
   const reg=currentRegistry($('onlineRegistry')?.value);
   if(reg?.Server==='docker.io'||reg?.PublicMirror){
    for(const source of onlineSources.filter(s=>s.ID!==reg.ID)){
     const change=button('',()=>{
      $('onlineRegistry').value=source.ID;$('onlineRegistry').dispatchEvent(new Event('change'));return operation==='tags'?tagsOnline(false):searchOnline(false);
     },'globe');
     W.copy(change,reg.PublicMirror?'切换：{source}':'切换国内源：{source}',{source:()=>localized(source.Name.replace(/ 国内公共源.*$/,''))});
     actions.append(change);
    }
   }
   if(reg?.Server==='docker.io'||reg?.PublicMirror)actions.append(safeLink('国内在线搜索 ↗','https://1ms.run/search'));
   actions.append(button('管理自有仓库',()=>W.setPage('registries'),'settings'));box.append(actions);
  }
 }
 function onlineRequestStart(operation,reg,query){
  cancelOnline();const epoch=onlineEpoch,controller=new AbortController();onlineAbort=controller;
  for(const id of ['onlineSearch','onlineTags'])if($(id))$(id).disabled=true;
  content().setAttribute('aria-busy','true');const started=Date.now(),title=operation==='tags'?'正在读取版本标签':'正在搜索 / 浏览镜像';
  const text=drawOnlineStatus('loading','{action} · {source}',operation,{action:()=>localized(title),source:()=>registryText(reg)}),clock=appCopy('span',' · {seconds} 秒',undefined,{seconds:0});clock.setAttribute('aria-hidden','true');text?.append(clock);
  onlineTimer=setInterval(()=>{W.copy(clock,' · {seconds} 秒；网络较慢时可取消或切换源',{seconds:Math.floor((Date.now()-started)/1000)})},1000);
  return{epoch,controller,host:W.host,reg:reg.ID,query};
 }
 function onlineCurrent(state){return state.epoch===onlineEpoch&&state.host===W.host&&W.page==='online'&&$('onlineRegistry')?.value===state.reg&&$('onlineQuery')?.value.trim()===state.query}
 function onlineRequestEnd(state){if(state.epoch!==onlineEpoch)return;clearInterval(onlineTimer);onlineTimer=null;onlineAbort=null;for(const id of ['onlineSearch','onlineTags'])if($(id))$(id).disabled=false;content().removeAttribute('aria-busy')}
 async function searchOnline(more){
  const reg=currentRegistry($('onlineRegistry')?.value),query=$('onlineQuery')?.value.trim()||'';
  if(!reg)return;if(!W.online){setError('请先连接 Docker 主机');return}if(reg.Server==='docker.io'&&!query){setError('请输入 Docker Hub 关键词');return}
  const state=onlineRequestStart('search',reg,query);
  try{
   let result;
   if(reg.Server==='docker.io'||reg.PublicMirror){result=await request(reg.PublicMirror?'image-index':'hub-search',{Name:query},{host:state.host,signal:state.controller.signal});result={...result,Items:(result.Items||[]).map(v=>({name:v.namespace==='library'?v.name:v.namespace+'/'+v.name,description:v.description})),Next:''}}
   else result=await request('registry-repositories',{RegistryID:reg.ID,Cursor:more?onlineNext:''},{host:state.host,signal:state.controller.signal});
   if(!onlineCurrent(state))return;onlineNext=result.Next||'';
   const list=more?content():node('div',undefined,'online-results');if(!more)content().replaceChildren(list);
   let count=0;
   for(const value of result.Items||[]){const repo=typeof value==='string'?value:value.name;if(!reg.PublicMirror&&reg.Server!=='docker.io'&&query&&!repo.toLowerCase().includes(query.toLowerCase()))continue;count++;
    const row=node('article',undefined,'registry-result');row.append(node('b',repo),node('small',typeof value==='string'?'':value.description||''));const actions=node('div',undefined,'row-actions');
    actions.append(button(reg.PublicMirror?'Docker Hub 简介':'简介',()=>window.hamsterDockerDiscovery?.openImage(repo,reg.PublicMirror?{ID:'dockerhub',Server:'docker.io'}:reg),'book'),button('标签',()=>{$('onlineQuery').value=repo;return tagsOnline(false)},'layers'),button('拉取',()=>openPull(reference(reg,repo,'latest',reg.Server!=='docker.io'),reg.ID),'download'));row.append(actions);list.append(row);
   }
   if(!count&&!more)list.append(hint(reg.PublicMirror?'本地常用索引中没有匹配项。可以填写完整 Docker Hub 镜像路径，再点击“查看标签”或“拉取指定镜像”。':'没有匹配结果；可以填写完整镜像路径直接拉取'));
   if(onlineNext)list.append(button('下一批',()=>searchOnline(true),'next'));
   drawOnlineStatus('success','{status} · {count} 项 · 当前源：{source}','search',{status:()=>localized(reg.PublicMirror?'本地常用镜像索引':'查询完成'),count,source:()=>registryText(reg)});
   setError(reg.PublicMirror?sourceDescription(reg):'拉取镜像只会下载到所选 Docker 主机，不自动启动容器。');
  }catch(e){if(e.name!=='AbortError'&&onlineCurrent(state))drawOnlineStatus('error',e.message,'search')}
  finally{onlineRequestEnd(state)}
 }
 async function tagsOnline(more){
  const reg=currentRegistry($('onlineRegistry')?.value),query=$('onlineQuery')?.value.trim()||'',repo=more?onlineRepo:query;
  if(!reg)return;if(!repo){setError('请输入需要查看标签的镜像路径');return}
  if(reg.PublicMirror&&reg.CanListTags===false){cancelOnline();drawOnlineStatus('error','此源不提供标签列表，可切换毫秒源查看，或填写完整镜像标签直接拉取。','tags');return}
  const state=onlineRequestStart('tags',reg,query);
  try{
   const result=await request('registry-tags',{RegistryID:reg.ID,Repository:repo,Cursor:more?onlineNext:''},{host:state.host,signal:state.controller.signal});
   if(!onlineCurrent(state))return;onlineRepo=repo;onlineNext=result.Next||'';
   if(!more)content().replaceChildren(appCopy('h2','{name} 的版本标签',undefined,{name:repo}));
   const list=node('div',undefined,'tag-list');
   content().append(button(reg.PublicMirror?'查看 Docker Hub 简介':'查看镜像简介',()=>window.hamsterDockerDiscovery?.openImage(repo,reg.PublicMirror?{ID:'dockerhub',Server:'docker.io'}:reg),'book'));
   for(const tag of result.Items||[])list.append(button(tag,()=>openPull(reference(reg,repo,tag,reg.Server!=='docker.io'),reg.ID),'download'));
   if(!list.children.length)list.append(hint('仓库未提供可见标签'));content().append(list);
   if(onlineNext)content().append(button('下一批标签',()=>tagsOnline(true),'next'));
   drawOnlineStatus('success','版本标签读取完成 · 当前源：{source}','tags',{source:()=>registryText(reg)});setError('点击标签核对后拉取。标签列表按仓库返回分页，不保证包含所有历史版本。');
  }catch(e){if(e.name!=='AbortError'&&onlineCurrent(state))drawOnlineStatus('error',e.message,'tags')}
  finally{onlineRequestEnd(state)}
 }

 async function openPublish(row,mode){const target=W.host;await loadRegistries();if(target!==W.host)return;publishImage=row.Id;publishMode=mode;W.copy($('imagePublishTitle'),mode==='image-push'?'推送本地镜像到仓库':'添加本地镜像标签');$('publishRegistry').replaceChildren(...registries.map(registryOption));const tag=(row.RepoTags||[]).find(v=>!v.includes('<none>'))||'';const cut=tag.lastIndexOf(':');$('publishRepository').value=cut>0?tag.slice(0,cut):'';$('publishTag').value=cut>0?tag.slice(cut+1):'latest';W.copy($('publishError'),'');W.copy($('publishSubmit'),mode==='image-push'?'推送镜像':'添加标签');updatePublishTarget();W.showDialog('imagePublishDialog')}
 function updatePublishTarget(){const reg=currentRegistry($('publishRegistry').value);W.copy($('publishTarget'),reg?'目标：{ref}':'',{ref:reg?reference(reg,$('publishRepository').value,$('publishTag').value):''})}
 for(const id of ['publishRegistry','publishRepository','publishTag'])$(id).oninput=updatePublishTarget;
 $('imagePublishForm').onsubmit=async event=>{event.preventDefault();const reg=currentRegistry($('publishRegistry').value),ref=reference(reg,$('publishRepository').value,$('publishTag').value);$('publishSubmit').disabled=true;try{const target=W.dialogHost('imagePublishDialog');if(publishMode==='image-push'&&!await ask('推送镜像','镜像将上传到 {ref}。请确认其中没有不应上传的文件或密码。',ref,{values:{ref}}))return;const result=await request(publishMode,{ID:publishImage,RegistryID:reg.ID,Repository:$('publishRepository').value,Tag:$('publishTag').value,Confirm:publishMode==='image-push'?ref:''},{host:target});$('imagePublishDialog').close();await W.showJob(result)}catch(e){W.copy($('publishError'),e.message)}finally{$('publishSubmit').disabled=false}};
 function imageButtons(row,actions){actions.append(button('创建容器',()=>W.openContainer((row.RepoTags||[]).find(t=>!t.includes('<none>'))||row.Id),'cube'),button('标签',()=>openPublish(row,'image-tag'),'layers'),button('推送',()=>openPublish(row,'image-push'),'upload'))}
 const settingsNode=(tag,message,cls,values)=>W.copy(node(tag,undefined,cls),message,values);
 const settingsHint=(message,values)=>settingsNode('p',message,'hint',values);
 function settingsLabel(message,input){const row=settingsNode('label',message);row.append(input);return row}
 function settingsOption(message,value){const option=settingsNode('option',message);option.value=value;return option}
 function settingsPlaceholder(input,message){
  if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(input,'placeholder',message);
  else input.placeholder=message;
 }
 function settingsRequest(target,action,data={}){
  if(target!==W.host)throw Error('主机已变化，请重新读取设置');
  return request(action,data,{host:target});
 }
 async function showSettings(stamp,target){
  const values=await Promise.all([
   settingsRequest(target,'preferences'),
   settingsRequest(target,'engine-settings').catch(e=>({Error:e.message})),
   loadRegistries()
  ]);
  if(stamp!==generation||target!==W.host)return;
  [prefs,engineData]=values;
  setError('默认参数只影响后续新建应用；引擎配置保存后需要单独确认重启，不自动停止当前容器。');
  const form=node('form'),panel=node('section',undefined,'panel docker-settings-panel'),grid=node('div',undefined,'docker-defaults-grid');
  panel.append(settingsNode('h2','新建应用默认设置'));

  const bind=node('select');bind.id='prefBind';
  bind.append(settingsOption('仅主机本机（推荐）','127.0.0.1'),settingsOption('允许其他设备访问','0.0.0.0'));
  bind.value=prefs.DefaultBind;
  const restart=node('select');restart.id='prefRestart';
  for(const [value,message] of [['unless-stopped','除非手动停止，否则随 Docker 启动'],['always','始终重启'],['on-failure','仅失败时重启'],['no','不自动重启']]){
   restart.append(settingsOption(message,value));
  }
  restart.value=prefs.DefaultRestart;
  const data=field(prefs.AppDataDirectory);data.id='prefData';
  settingsPlaceholder(data,'留空跟随 Docker 存储盘');
  const memory=field(prefs.MemoryMB||0,'number');memory.id='prefMemory';memory.min=0;
  const cpu=field(prefs.CPUs||0,'number');cpu.id='prefCPU';cpu.min=0;cpu.step='.1';
  const max=field(prefs.LogMaxMB,'number');max.id='prefLogMB';max.min=1;
  const files=field(prefs.LogFiles,'number');files.id='prefLogFiles';files.min=1;
  grid.append(settingsLabel('默认访问范围',bind),settingsLabel('默认重启策略',restart),
   settingsLabel('默认应用数据目录',data),settingsLabel('内存上限 MB（0 不限制）',memory),
   settingsLabel('CPU 核数上限（0 不限制）',cpu),settingsLabel('每份日志上限 MB',max),settingsLabel('日志保留份数',files));

  const loginChoices=[],loginGroup=node('details');
  loginGroup.append(settingsNode('summary','Compose 拉取使用的仓库登录'));
  for(const reg of registries){
   if(!reg.HasPassword&&!reg.Username)continue;
   const check=field('','checkbox');check.checked=(prefs.RegistryIDs||[]).includes(reg.ID);
   check.dataset.composeRegistry=reg.ID;loginChoices.push(check);
   const row=label(reg.Name+' · '+reg.Server,check);row.className='check';loginGroup.append(row);
  }
  loginGroup.append(settingsHint('留空沿用 Docker CLI 原有登录。选择后仅使用这些登录，其余仓库匿名；SSH 主机执行时会临时收到所选登录，任务结束后清理，不覆盖原生 Docker 登录。'));
  const save=button('保存默认设置',async()=>{},'save');save.type='submit';
  panel.append(loginGroup,grid,settingsHint('数据目录属于 Docker 主机；留空使用持久化数据卷。更改这里不会迁移已有应用的数据，也不会更改已有容器。'),save);
  form.append(panel);
  form.onsubmit=async event=>{
   event.preventDefault();save.disabled=true;
   try{
    await settingsRequest(target,'preferences-save',{Preferences:{
     DefaultBind:bind.value,DefaultRestart:restart.value,AppDataDirectory:data.value.trim(),
     MemoryMB:Number(memory.value),CPUs:Number(cpu.value),LogMaxMB:Number(max.value),LogFiles:Number(files.value),
     RegistryIDs:loginChoices.filter(el=>el.checked).map(el=>el.dataset.composeRegistry)
    }});
    notify('默认参数已保存，只影响后续新建应用');
   }catch(error){setError(error.message)}
   finally{save.disabled=false}
  };
  content().append(form);
  if(engineData.Error){content().append(settingsHint('引擎配置暂不可读取：{error}',{error:engineData.Error}));return}
  drawEngineSettings(engineData,target);
 }
 function drawEngineSettings(meta,target){
  const form=node('form'),panel=node('section',undefined,'panel docker-settings-panel'),settings=meta.Settings;
  panel.append(settingsNode('h2','引擎设置'),settingsHint('配置文件：{path}',{path:meta.File}));
  panel.append(meta.Storage?settingsHint('Docker 数据存储：{path}',{path:meta.Storage}):settingsHint('Docker 数据存储：由 Docker 主机管理'));
  if(meta.NoticeDetail)panel.append(settingsHint('无法读取现有配置，已禁止保存覆盖；可恢复上次备份或在原生设置修复：{error}',{error:meta.NoticeDetail}));
  else if(meta.Notice)panel.append(settingsHint(meta.Notice));
  if(meta.Desktop)panel.append(settingsHint('Docker Desktop 的存储位置、CPU/内存、代理请在原生设置调整；本页不会自动迁移已有数据。'));

  const details=node('details');details.append(settingsNode('summary','镜像加速、DNS 与日志设置'));
  const mirrors=node('textarea');mirrors.id='engineMirrors';mirrors.rows=3;mirrors.value=(settings.Mirrors||[]).join('\n');
  settingsPlaceholder(mirrors,'每行一个可信 HTTPS 地址，不自动添加第三方加速站');
  const dns=node('textarea');dns.id='engineDNS';dns.rows=2;dns.value=(settings.DNS||[]).join('\n');
  const mb=field(settings.LogMaxMB,'number');mb.id='engineLogMB';mb.min=1;
  const files=field(settings.LogFiles,'number');files.id='engineLogFiles';files.min=1;
  details.append(settingsLabel('镜像加速地址（可选）',mirrors),settingsLabel('DNS 服务器 IP（每行一个，可留空）',dns),
   settingsLabel('新容器每份日志上限 MB',mb),settingsLabel('新容器日志保留份数',files),
   settingsHint('日志设置主要影响新建容器；已有容器可能需要重新创建。加速源会接触镜像请求，请使用你信任的地址。'));
  if(!meta.Desktop){
   for(const [key,message] of [['HTTPProxy','HTTP 代理'],['HTTPSProxy','HTTPS 代理'],['NoProxy','不经代理的地址']]){
    const input=field(settings[key]||'',key==='NoProxy'?'text':'password');input.id='engine'+key;
    details.append(settingsLabel(message,input));
   }
  }
  const actions=node('div',undefined,'row-actions'),save=button('保存引擎配置',async()=>{},'save');
  save.type='submit';save.disabled=!!meta.Invalid;
  actions.append(save,button('重启引擎',async()=>{
   if(!await ask('重启 Docker','会暂时影响此主机运行中的容器。请先确认没有重要的构建、部署或写入任务。','重启 Docker',{localizeWord:true}))return;
   await task('engine-restart',{Confirm:'重启 Docker'},target);
  },'refresh'),button('恢复上次配置',async()=>{
   if(!await ask('恢复配置','恢复上次由工具箱保存前的配置，随后需要重启 Docker 生效。','恢复配置',{localizeWord:true}))return;
   const result=await settingsRequest(target,'engine-restore',{Confirm:'恢复配置'});
   notify(result.Message);await show('settings');
  },'history'));
  panel.append(details,actions,settingsHint('保存前会保留一份上次配置备份，不会自动重启。若新设置导致启动失败，恢复上次配置后再次重启。'));
  form.append(panel);
  form.onsubmit=async event=>{
   event.preventDefault();
   if(!await ask('保存引擎设置','只保存上述参数，保留其他配置项，并备份原配置；点击重启后才生效。','保存引擎设置',{localizeWord:true}))return;
   save.disabled=true;
   try{
    const result=await settingsRequest(target,'engine-save',{Confirm:'保存引擎设置',EngineSettings:{
     ...settings,Mirrors:lines(mirrors.value),DNS:lines(dns.value),LogMaxMB:Number(mb.value),LogFiles:Number(files.value),
     HTTPProxy:$('engineHTTPProxy')?.value??settings.HTTPProxy,
     HTTPSProxy:$('engineHTTPSProxy')?.value??settings.HTTPSProxy,
     NoProxy:$('engineNoProxy')?.value??settings.NoProxy
    }});
    notify(result.Message);await show('settings');
   }catch(error){setError(error.message)}
   finally{save.disabled=false}
  };
  content().append(form);
 }
 function hide(){cancelOnline();$('onlineStatus')?.remove();generation++;$('workbenchSection').hidden=true}
 async function show(page){cancelOnline();$('onlineStatus')?.remove();const stamp=++generation,target=W.host;$('workbenchSection').hidden=false;toolbar().replaceChildren();toolbar().classList.toggle('image-browser-toolbar',page==='online');content().replaceChildren();setError('正在读取…');try{if(page==='apps'){if(!catalog.length)catalog=await request('app-catalog');await showApps(stamp,target)}else if(page==='registries')await showRegistries(stamp,target);else if(page==='online')await showOnline(stamp,target);else if(page==='settings')await showSettings(stamp,target)}catch(e){if(stamp===generation&&target===W.host)setError(e.message)}}
 window.hamsterDockerWorkbench={hide,show,renderStore,appIcon,scrollStoreTop,imageButtons,openApp,openPull,showTags(image,id='dockerhub'){preferredRegistry=id;preferredRepository=image;W.setPage('online')},jobsChanged(){if(W.page==='apps')void showApps(++generation,W.host).catch(e=>setError(e.message));else if(W.page==='templates')void renderStore()}};
 window.addEventListener('pagehide',cancelOnline);
 void loadRegistries().catch(()=>{});
})();
