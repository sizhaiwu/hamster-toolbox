(()=>{
 'use strict';
 const $=id=>document.getElementById(id),params=new URLSearchParams(location.search),token=params.get('session')||'';
 const sessions=new Map(),compactID=params.get('terminal')||'';if(compactID){document.body.classList.add('terminal-compact','files-hidden');$('toggleFiles').setAttribute('aria-pressed','false');$('pinTerminalWindow').hidden=!window.hamsterDesktop?.pinTerminalWindow}let profiles=[],localConnecting=false,commands=[],activeID='',profileMode='edit',profileBusy=false,profilePin='',decision=null,editor=null,edited=null,editorBusy=false,editorDirty=false,fileEpoch=0,filePage=0,fileRows=[],fileSession='',upload=null,ctrl=false,resizeTimer;
 let sftpTarget=compactID?'':params.get('sftp')||'';
 const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el};
 const interpolate=(message,values={})=>message.replace(/\{([a-z]+)\}/g,(token,key)=>Object.hasOwn(values,key)?(typeof values[key]==='function'?values[key]('zh-CN'):values[key]):token);
 function copy(el,message,values){
  if(window.hamsterPresentation)window.hamsterPresentation.setText(el,message,values);
  else el.textContent=interpolate(message,values);
  return el;
 }
 function copyAttribute(el,name,message,values){
  if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(el,name,message,values);
  else el.setAttribute(name,interpolate(message,values));
 }
 if(compactID)copy(document.querySelector('title'),'终端小窗 · 仓鼠工具箱');
 const localPrefix='本机 · ';
 function sessionCopy(session){
  if(!session.local||!session.name.startsWith(localPrefix))return ['{name}',{name:session.name}];
  const shell=session.name.slice(localPrefix.length);
  return ['本机 · {shell}',{shell:()=>window.hamsterPresentation?.text(shell)||shell}];
 }
 function sessionLabel(session){
  const [source,values]=sessionCopy(session);
  return window.hamsterPresentation?.text(source,values)||interpolate(source,values);
 }
 const buttonIcons={add:'M12 5v14M5 12h14',close:'m6 6 12 12M6 18 18 6',connect:'m9 5 9 7-9 7Z',edit:'m15 4 5 5M4 20l4-1L20 7l-3-3L5 16Z',delete:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7',save:'M5 3h12l4 4v14H3V3Zm2 0v6h10V3M7 21v-8h10v8',refresh:'M20 7V3l-4 4a8 8 0 1 0 3 10M20 3h-5',folder:'M3 6h7l2 3h9v11H3Z',file:'M14 3H5v18h14V8Zm0 0v5h5',upload:'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5',download:'M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5',copy:'M8 8h13v13H8ZM16 8V3H3v13h5',paste:'M9 4H5v17h14V4h-4M9 2h6v5H9Z',help:'M9 8a3 3 0 0 1 6 0c0 2-3 2-3 5m0 3v1M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20',terminal:'m4 6 6 6-6 6m9 0h7',split:'M3 4h18v16H3Zm9 0v16',broadcast:'M12 13v8M8 17h8M9 5a5 5 0 0 0 0 8m6-8a5 5 0 0 1 0 8M5 2a10 10 0 0 0 0 14M19 2a10 10 0 0 1 0 14',window:'M3 4h18v16H3Zm0 5h18',pin:'m9 3 6 0-1 6 4 4H6l4-4Zm3 10v8',more:'M5 12h.01M12 12h.01M19 12h.01',shield:'m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6Zm-4 9 3 3 5-6',eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6',clear:'m4 14 9-10 7 7-9 10H8Zm0 0 7 7M11 21h10',forward:'M3 7h16m-5-5 5 5-5 5M21 17H5m5-5-5 5 5 5',back:'m14 5-7 7 7 7',menu:'M4 6h16M4 12h16M4 18h16'};
 const iconIDs={openLocalTerminal:'terminal',toggleServers:'menu',transferServers:'forward',commandLibrary:'terminal',serverHelp:'help',reconnect:'refresh',openTerminalWindow:'window',pinTerminalWindow:'pin',splitTerminal:'split',broadcastTerminal:'broadcast',forwardTerminal:'forward',autoLogTerminal:'file',newRemoteFolder:'folder',newRemoteFile:'file',terminalMore:'more',clearTerminal:'clear',toggleFiles:'folder',disconnect:'close',checkFingerprint:'shield',editorTheme:'eye',sshAuthSubmit:'shield',back:'back'};
 function decorateButton(b,label=b.textContent.trim()){if(b.querySelector('svg')||b.closest('.terminal-context-menu,.mobile-keys')||b.classList.contains('session-tab'))return;const key=iconIDs[b.id]||(b.dataset.reveal?'eye':/关闭|取消|断开/.test(label)?'close':/添加|新建/.test(label)?'add':/保存/.test(label)?'save':/导出|下载/.test(label)?'download':/导入|上传/.test(label)?'upload':/编辑|重命名/.test(label)?'edit':/删除|停止/.test(label)?'delete':/刷新|重新读取/.test(label)?'refresh':/粘贴/.test(label)?'paste':/复制/.test(label)?'copy':/连接|插入/.test(label)?'connect':/确认|提交/.test(label)?'shield':null);if(!key)return;const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS('http://www.w3.org/2000/svg','path');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('class','action-icon');path.setAttribute('d',buttonIcons[key]);svg.append(path);if(b.id==='toggleServers'||b.dataset.reveal){if(b.id==='toggleServers')copyAttribute(b,'aria-label','展开或收起服务器列表');b.textContent=''}if(b.id==='back')b.textContent=label.replace(/^‹\s*/, '');b.prepend(svg)}
 const observedButtons=new WeakSet(),iconObserver=new MutationObserver(records=>{const pending=new Set();for(const r of records){if(r.target.nodeType===1){const b=r.target.closest('button');if(b)pending.add(b)}for(const el of r.addedNodes)if(el.nodeType===1){if(el.matches('button'))pending.add(el);el.querySelectorAll('button').forEach(b=>pending.add(b))}}pending.forEach(watchButton)});
 function watchButton(b){decorateButton(b);if(!observedButtons.has(b)){observedButtons.add(b);iconObserver.observe(b,{childList:true})}}
 document.querySelectorAll('button,#back').forEach(watchButton);
 for(const id of ['serverList','remoteFiles','commandsList','sshForwardList'])iconObserver.observe($(id),{childList:true,subtree:true});
 let noticeTimer;function note(text,error=false,values){clearTimeout(noticeTimer);const message=copy($('message'),text,values);message.hidden=!text;message.classList.toggle('error',error);message.setAttribute('role',error?'alert':'status');message.setAttribute('aria-atomic','true');try{if(text)message.showPopover?.();else message.hidePopover?.()}catch{}if(text)noticeTimer=setTimeout(()=>{try{message.hidePopover?.()}catch{}message.hidden=true},error?6000:3000)}
 // Only unpack errors wrapped by the terminal service. Keep paths and OS diagnostics literal.
 const wrappedErrors=[
  '跳板机连接失败：{error}','远程文件操作失败：{error}','上传失败，原文件已保留：{error}',
  '无法打开终端目录：{error}','无法创建本机交互终端（Windows 需要 Windows 10 1809 或更新版本）：{error}',
  '无法启动本机 Shell：{error}','无法管理本机终端进程：{error}'
 ];
 function terminalError(message,depth=0){
  const raw=String(message||'').trim()||'请求失败';
  const split=raw.indexOf('：');
  const source=split>0&&depth<8&&raw.slice(0,split+1)+'{error}';
  if(source&&wrappedErrors.includes(source)){
   const values={error:terminalError(raw.slice(split+1),depth+1)};
   return window.hamsterPresentation?.text(source,values)??interpolate(source,values);
  }
  return window.hamsterPresentation?.text(raw)??raw;
 }
 function errorValues(message){return {error:()=>terminalError(message)}}
 function showError(el,message){copy(el,'{error}',errorValues(message))}
 function noteError(e){note('{error}',true,errorValues(e.message))}
 function run(fn){return async event=>{try{await fn(event)}catch(e){noteError(e)}}}
 async function postTerminal(url,data,signal){
  const options={method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':token},body:JSON.stringify(data),signal};
  let response;
  try{response=await fetch(url,options)}catch(e){
   if(e.name!=='TypeError')throw e;
   throw Error('无法连接到工具箱，请检查网络后重试',{cause:e});
  }
  if(!response.ok){
   const error=Error((await response.text()).trim()||'请求失败');
   error.status=response.status;
   throw error;
  }
  return response;
 }
 async function request(action,data={},signal){return (await postTerminal('/api/servers',{Action:action,...data},signal)).json()}
 function button(text,fn,title){
  const b=node('button',text);b.type='button';b.onclick=run(fn);
  copy(b,text);
  decorateButton(b,text);
  if(title)copyAttribute(b,'title',title);
  return b;
 }
 function current(){return sessions.get(activeID)}
 function ask({title,text,detail='',input=false,value='',accept='确认',values,rawText=false}){
  if(decision)return Promise.resolve(null);
  copy($('decisionTitle'),title);
  copy($('decisionText'),rawText?'{text}':text,rawText?{text}:values);
  $('decisionDetail').textContent=detail;$('decisionDetail').hidden=!detail;$('decisionInputRow').hidden=!input;$('decisionInput').value=value;copy($('decisionOK'),accept);
  $('decisionDialog').returnValue='cancel';$('decisionDialog').showModal();(input?$('decisionInput'):$('decisionCancel')).focus();return new Promise(resolve=>decision={resolve,input});
 }
 $('decisionCancel').onclick=()=>$('decisionDialog').close('cancel');$('decisionOK').onclick=()=>$('decisionDialog').close('ok');$('decisionInput').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('decisionDialog').close('ok')}};
 $('decisionDialog').addEventListener('close',()=>{const pending=decision;decision=null;if(pending)pending.resolve($('decisionDialog').returnValue==='ok'?(pending.input?$('decisionInput').value:true):null)});
 $('back').href='/?session='+encodeURIComponent(token);
 document.addEventListener('focusin',event=>{window.hamsterDesktop?.terminalFocus?.(Boolean(event.target.closest('.xterm'))).catch(()=>{})});
 const mobileSidebar=matchMedia('(max-width:760px)');
 let desktopCollapsed=false;
 function syncSidebar(){
  const mobile=mobileSidebar.matches;
  if(!mobile)document.body.classList.remove('sidebar-mobile-open');
  document.body.classList.toggle('sidebar-hidden',!mobile&&desktopCollapsed);
  $('toggleServers').setAttribute('aria-expanded',String(mobile?document.body.classList.contains('sidebar-mobile-open'):!desktopCollapsed));
 }
 function closeMobileSidebar(){
  document.body.classList.remove('sidebar-mobile-open');
  syncSidebar();
 }
 syncSidebar();
 mobileSidebar.addEventListener?.('change',syncSidebar);
 $('toggleServers').onclick=()=>{
  if(mobileSidebar.matches)document.body.classList.toggle('sidebar-mobile-open');
  else desktopCollapsed=!desktopCollapsed;
  syncSidebar();
  scheduleFit();
 };
 document.addEventListener('pointerdown',e=>{if(document.body.classList.contains('sidebar-mobile-open')&&!e.target.closest('#serverSidebar,#toggleServers'))closeMobileSidebar()});
 $('serverSearch').oninput=renderProfiles;$('serverGroup').onchange=renderProfiles;
 function renderProfiles(){
  const group=$('serverGroup').value,groups=[...new Set(profiles.map(p=>p.Group).filter(Boolean))].sort();$('serverGroup').replaceChildren(copy(new Option('',''),'全部分组'),...groups.map(g=>new Option(g,g)));$('serverGroup').value=groups.includes(group)?group:'';$('groupChoices').replaceChildren(...groups.map(g=>new Option(g,g)));
  $('serverList').replaceChildren();const query=$('serverSearch').value.toLowerCase();const rows=profiles.filter(p=>(!$('serverGroup').value||p.Group===$('serverGroup').value)&&[p.Name,p.Host,p.User].join(' ').toLowerCase().includes(query));
  for(const p of rows){const card=node('article',undefined,'server-card');card.append(node('strong',p.Name),node('small',p.User+'@'+p.Host+':'+p.Port));if(p.Group)card.append(node('small',p.Group));const actions=node('div',undefined,'server-actions');actions.append(button('连接',()=>openConnection(p),'新建一个终端标签页'),button('编辑',()=>showProfile(p)),button('删除',async()=>{if(!await ask({title:'删除服务器配置',text:'删除“{name}”？已连接的终端可继续使用，远程服务器上的文件不会因此删除。',values:{name:p.Name},accept:'删除配置'}))return;await request('delete',{ID:p.ID});await load();note('服务器配置已删除')}));card.append(actions);$('serverList').append(card)}
  if(!rows.length)$('serverList').append(copy(node('p',undefined,'server-empty'),profiles.length?'没有匹配的服务器':'还没有服务器，点击上方添加。'));
 }
 async function load(restore=false){const data=await request('list');profiles=data.Profiles||[];const shellOptions=Array.isArray(data.LocalShells)?data.LocalShells:[];const selectedShell=$('localShell').value;$('localShell').replaceChildren(...shellOptions.map(s=>copy(new Option(s.Name,s.ID),s.Name)));try{$('localShell').value=selectedShell||localStorage.getItem('hamster.servers.localShell.v1')||shellOptions[0]?.ID||''}catch{}if(!$('localShell').value&&shellOptions.length)$('localShell').value=shellOptions[0].ID;$('localTerminalCard').hidden=!shellOptions.length;commands=data.Commands||[];renderProfiles();if(restore){let wanted=compactID;try{wanted=wanted||sessionStorage.getItem('hamster.servers.active.v1')||''}catch{};for(const info of data.Sessions||[]){if(compactID&&info.ID!==compactID)continue;await attachSession(info)}if(sessions.has(wanted))activate(wanted);if(compactID&&!sessions.size)note('该终端已结束或不属于当前管理员会话。可返回工具箱重新进入终端。',true)}}
 async function attachSession(info){if(sessions.has(info.ID))return sessions.get(info.ID);const data=await request('attach',{ID:info.ID});return mountSession(data,{ID:info.Profile,Name:info.Name})}

 async function openLocalTerminal(shell=$('localShell').value){if(localConnecting)return;localConnecting=true;$('openLocalTerminal').disabled=true;closeMobileSidebar();try{note('正在打开本机终端…');const data=await request('local-connect',{Shell:shell,Cols:100,Rows:30});const session=await mountSession(data,{ID:'',Name:data.Name});try{localStorage.setItem('hamster.servers.localShell.v1',data.Shell)}catch{}note('已打开 {name}',false,{name:()=>sessionLabel(session)})}finally{localConnecting=false;$('openLocalTerminal').disabled=false}}
 $('openLocalTerminal').onclick=run(()=>openLocalTerminal());
 function authFields(){const key=$('profileAuth').value==='key';$('passwordField').hidden=key||$('profileAuth').value==='interactive';$('keyFields').hidden=!key}
 $('profileAuth').onchange=authFields;
 function showProfile(p={},mode='edit'){
  $('profileJump').replaceChildren(copy(new Option('',''),'直连'),...profiles.filter(v=>v.ID!==p.ID).map(v=>new Option(v.Name,v.ID)));$('profileJump').value=p.JumpID||'';$('profileProxy').value=p.ProxyType||'';$('profileProxyHost').value=p.ProxyHost||'';$('profileProxyPort').value=p.ProxyPort||1080;$('profileProxyUser').value=p.ProxyUser||'';$('profileProxyPassword').value='';$('profileInteractive').checked=!!p.Interactive;
  profileMode=mode;profilePin=p.Fingerprint||'';$('profileForm').reset();$('profileJump').value=p.JumpID||'';$('profileProxy').value=p.ProxyType||'';$('profileProxyHost').value=p.ProxyHost||'';$('profileProxyPort').value=p.ProxyPort||1080;$('profileProxyUser').value=p.ProxyUser||'';$('profileInteractive').checked=!!p.Interactive;
  for(const [field,key]of [['profileID','ID'],['profileName','Name'],['profileGroup','Group'],['profileHost','Host'],['profileUser','User'],['profileDirectory','Directory']])$(field).value=p[key]||'';
  $('profilePort').value=p.Port||22;$('profileAuth').value=p.Auth||'password';$('rememberSSH').checked=Boolean(p.HasSecret);copy($('profileFingerprint'),profilePin?'{fingerprint}':'尚未确认',{fingerprint:profilePin});copy($('credentialHint'),p.HasSecret?'已保存登录凭据。留空保留；取消“记住”后保存会清除已存凭据。':'未保存登录凭据时，每次连接需要输入。');copy($('profileError'),'');copy($('profileTitle'),mode==='connect'?'连接 · {name}':p.ID?'编辑服务器':'添加服务器',{name:p.Name});copy($('saveProfile'),mode==='connect'?'连接':'保存服务器');$('connectProfile').hidden=mode==='connect';
  for(const id of ['profileName','profileGroup','profileHost','profilePort','profileUser','profileAuth','profileDirectory','profileJump','profileProxy','profileProxyHost','profileProxyPort','profileProxyUser','profileInteractive','checkFingerprint'])$(id).disabled=mode==='connect';
  for(const el of $('profileForm').querySelectorAll('[data-reveal]'))setReveal(el,false)
  authFields();$('profileDialog').showModal();if(mode==='connect')(p.HasSecret||p.Auth==='interactive'?$('saveProfile'):p.Auth==='key'?$('profileKey'):$('profilePassword')).focus();
 }
 function profileData(){return {JumpID:$('profileJump').value,ProxyType:$('profileProxy').value,ProxyHost:$('profileProxyHost').value,ProxyPort:Number($('profileProxyPort').value),ProxyUser:$('profileProxyUser').value,ProxyPassword:$('profileProxyPassword').value,Interactive:$('profileInteractive').checked,ID:$('profileID').value,Name:$('profileName').value,Group:$('profileGroup').value,Host:$('profileHost').value,Port:Number($('profilePort').value),User:$('profileUser').value,Auth:$('profileAuth').value,Directory:$('profileDirectory').value,Fingerprint:profilePin,Password:$('profileAuth').value==='password'?$('profilePassword').value:'',PrivateKey:$('profileAuth').value==='key'?$('profileKey').value:'',Passphrase:$('profileAuth').value==='key'?$('profilePassphrase').value:''}}
 for(const id of ['profileHost','profilePort'])$(id).oninput=()=>{profilePin='';copy($('profileFingerprint'),'地址已改变，请重新确认')};
 $('addServer').onclick=()=>showProfile();$('welcomeAdd').onclick=()=>showProfile();$('closeProfile').onclick=()=>{if(!profileBusy)$('profileDialog').close()};
 $('profileDialog').addEventListener('cancel',e=>{if(profileBusy)e.preventDefault()});$('profileDialog').addEventListener('close',()=>{if(sftpTarget==='new')sftpTarget='';for(const id of ['profilePassword','profileKey','profilePassphrase','profileProxyPassword','keyFile'])$(id).value=''});
 function setReveal(button,visible){
  const label=button.dataset.reveal==='profilePassphrase'?(visible?'隐藏私钥口令':'显示私钥口令'):(visible?'隐藏密码':'显示密码');
  $(button.dataset.reveal).dataset.hidden=String(!visible);
  button.setAttribute('aria-pressed',String(visible));
  copyAttribute(button,'title',label);
  copyAttribute(button,'aria-label',label);
 }
 for(const b of document.querySelectorAll('[data-reveal]'))b.onclick=()=>setReveal(b,$(b.dataset.reveal).dataset.hidden==='true');
 $('keyFile').onchange=run(async()=>{const f=$('keyFile').files[0];if(!f)return;if(f.size>128*1024)throw Error('私钥文件超过 128 KB，请检查选择的文件');$('profileKey').value=await f.text()});
 $('checkFingerprint').onclick=async()=>{
  if(profileBusy)return;profileBusy=true;$('checkFingerprint').disabled=true;copy($('profileError'),'正在检查…');
  try{const p=profileData();p.Password='';p.PrivateKey='';p.Passphrase='';const r=await runAuthJob('probe-start',{Profile:p});if(await ask({title:'确认服务器身份',text:'请与服务器控制台或管理员提供的 SHA256 指纹核对。确认后，此服务器指纹变化时会拒绝连接。',detail:p.Host+':'+p.Port+'\n'+r.Fingerprint,accept:'已核对，信任此指纹'})){profilePin=r.Fingerprint;copy($('profileFingerprint'),'{fingerprint}',{fingerprint:profilePin})}copy($('profileError'),'')}catch(e){showError($('profileError'),e.message)}finally{profileBusy=false;$('checkFingerprint').disabled=false}
 };
 async function saveProfile(connect){
  if(profileBusy||!$('profileForm').reportValidity())return;
  if(!profilePin){copy($('profileError'),'请先检查并确认服务器指纹');return}
  profileBusy=true;$('saveProfile').disabled=true;$('connectProfile').disabled=true;copy($('profileError'),'');
  try{const p=profileData();let saved=p;
   if(profileMode!=='connect'||($('rememberSSH').checked&&(p.Password||p.PrivateKey||p.Passphrase||p.ProxyPassword))){
    saved=await request('save',{Profile:p,ClearCredentials:!$('rememberSSH').checked});
    if(sftpTarget==='new')sftpTarget=saved.ID;
    await load();
   }
   if(connect||profileMode==='connect')await connectServer(saved,{Password:p.Password,PrivateKey:p.PrivateKey,Passphrase:p.Passphrase,ProxyPassword:p.ProxyPassword});
   $('profileDialog').close();if(!connect&&profileMode!=='connect')note('服务器已保存')
  }catch(e){if(connect||profileMode==='connect')note('');showError($('profileError'),e.message)}finally{profileBusy=false;$('saveProfile').disabled=false;$('connectProfile').disabled=false}
 }
 $('profileForm').onsubmit=e=>{e.preventDefault();saveProfile(false)};$('connectProfile').onclick=()=>saveProfile(true);
 async function openConnection(p,confirm=false){closeMobileSidebar();if(!p.Fingerprint){showProfile(p);copy($('profileError'),'连接前请先确认服务器指纹');return}if(confirm||!p.HasSecret){showProfile(p,'connect');return}await connectServer(p)}
 function syncViewport(){if(window.visualViewport&&matchMedia('(max-width:760px)').matches)document.body.style.setProperty('--server-viewport',window.visualViewport.height+'px')}
 syncViewport();window.visualViewport?.addEventListener('resize',syncViewport);
 let fontSize=matchMedia('(max-width:760px)').matches?16:14;try{const v=Number(localStorage.getItem('hamster.servers.font.v1'));if([12,14,16,18,20,24,28].includes(v))fontSize=v}catch{}$('terminalFont').value=String(fontSize);
 function scheduleFit(){clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{for(const s of (splitMode?[...sessions.values()]:[current()])){if(!s||s.ended||s.panel.hidden)continue;try{s.fit.fit()}catch{}}},100)}
 new ResizeObserver(scheduleFit).observe($('terminalPanels'));window.visualViewport?.addEventListener('resize',scheduleFit);window.addEventListener('resize',scheduleFit);window.addEventListener('focus',scheduleFit);
 function syncBroadcast(){
  if(broadcastIDs.size<2)broadcastIDs.clear();
  const count=broadcastIDs.size;
  copy($('broadcastTerminal'),count?'广播中（{count}）':'广播',{count});
  $('broadcastTerminal').setAttribute('aria-pressed',String(count>0));
 }
 function renderTabs(){for(const id of broadcastIDs){const s=sessions.get(id);if(!s||s.ended||s.closing)broadcastIDs.delete(id)}syncBroadcast();

  $('sessionTabs').replaceChildren();for(const s of sessions.values()){const tab=node('div',undefined,'session-tab'+(s.id===activeID?' active':'')+(s.ended?' ended':''));tab.setAttribute('role','presentation');const choose=copy(node('button'),...sessionCopy(s));choose.type='button';choose.onclick=()=>activate(s.id);copyAttribute(choose,'title',s.ended?'{name} · 已断开':'{name}',{name:()=>sessionLabel(s)});choose.setAttribute('role','tab');choose.setAttribute('aria-selected',String(s.id===activeID));const close=button('×',()=>closeSession(s),'关闭此连接');close.className='tab-close';copyAttribute(close,'aria-label','关闭 {name}',{name:()=>sessionLabel(s)});tab.append(choose,close);$('sessionTabs').append(tab)}
  const count=[...sessions.values()].filter(s=>!s.ended).length;
  copy($('sessionCount'),'{count} 个连接',{count});$('welcome').hidden=sessions.size>0;$('connected').hidden=sessions.size===0;
 }
 function syncReconnect(s){
  copy($('reconnect'),s.ended?'新建连接':'恢复显示');
  copyAttribute($('reconnect'),'title',s.ended?'新建一个连接，不重复执行上次的命令':'重新连接当前终端的显示');
 }
 function activate(id){const s=sessions.get(id);if(!s)return;closeTerminalMenu();activeID=id;if(compactID)copy(document.querySelector('title'),'{name} · 仓鼠终端',{name:()=>sessionLabel(s)});try{sessionStorage.setItem('hamster.servers.active.v1',id)}catch{};for(const other of sessions.values())other.panel.hidden=other!==s&&!splitMode;document.body.classList.toggle('local-terminal-active',s.local);if(s.local)document.body.classList.remove('mobile-files-open');$('toggleFiles').hidden=s.local;$('forwardTerminal').hidden=s.local;$('autoLogTerminal').setAttribute('aria-pressed',String(!!s.autoLogging));copy($('sessionName'),...sessionCopy(s));copy($('sessionStatus'),s.ended?'已断开':s.offline?'后台保持 · 显示中断':'已连接');$('disconnect').disabled=s.ended;syncReconnect(s);renderTabs();scheduleFit();s.term.focus();fileRows=[];filePage=0;fileSession=s.id;$('remoteFiles').replaceChildren();if(!s.ended&&!s.local)refreshFiles(s,s.directory||'');else copy($('fileMessage'),'连接已结束，重新连接后可查看文件')}
 async function connectServer(p,credentials={}){
  const values={name:p.Name};
  note('正在连接 {name}…',false,values);
  const data=await interactiveConnect(p,credentials),session=await mountSession(data,p);
  if(p.ID===sftpTarget){
   sftpTarget='';
   document.body.classList.remove('files-hidden');
   document.body.classList.toggle('mobile-files-open',mobileSidebar.matches);
   $('toggleFiles').setAttribute('aria-pressed','true');
   scheduleFit();
   requestAnimationFrame(()=>{if(current()===session)$('remoteFiles').focus()});
  }
  note('已连接 {name}',false,values);
  return session;
 }
 async function mountSession(data,p){
  const panel=node('div',undefined,'terminal-panel');$('terminalPanels').append(panel);let term,fit;
  try{term=new window.hamsterTerminal.Terminal({cols:data.Cols||100,rows:data.Rows||30,fontSize,fontFamily:'Consolas,"SFMono-Regular","Microsoft YaHei",monospace',cursorBlink:true,scrollback:5000,convertEol:false,allowProposedApi:false,theme:{background:'#101820',foreground:'#dce6ef',cursor:'#80d5b5',selectionBackground:'#4c7896aa'}});fit=new window.hamsterTerminal.FitAddon();term.loadAddon(fit);term.open(panel)}catch(e){panel.remove();await request('disconnect',{ID:data.ID}).catch(()=>{});throw e}
  const s={id:data.ID,profile:p.ID,name:p.Name,directory:data.Directory||'',term,fit,panel,abort:new AbortController(),ended:false,pending:'',binary:[],sending:false,timer:null,resizeTimer:null,closing:false,ctrl:false,offline:false,retryCount:0,autoLogging:!!data.Logging,local:!!data.Local,shell:data.Shell||''};sessions.set(s.id,s);panel.addEventListener('pointerdown',()=>{if(current()!==s)activate(s.id)});
  if(window.hamsterTerminal.SearchAddon){s.search=new window.hamsterTerminal.SearchAddon();term.loadAddon(s.search)}
  panel.addEventListener('contextmenu',event=>{event.preventDefault();event.stopPropagation();showTerminalMenu(s,event.clientX,event.clientY)},true);
  term.onData(data=>{if(current()!==s)activate(s.id);if(s.ctrl&&data.length===1){const n=data.toUpperCase().charCodeAt(0);if(n>=64&&n<=95)data=String.fromCharCode(n-64);s.ctrl=false;if(current()===s)document.querySelector('[data-key=ctrl]').setAttribute('aria-pressed','false')}if(data.includes('\n')||data.includes('\r')&&data.length>2){queuePaste(s,data);return}sendInput(s,data)});
  term.onBinary(data=>{s.binary.push(btoa(data));flushInput(s)});term.onResize(size=>{clearTimeout(s.resizeTimer);s.resizeTimer=setTimeout(()=>{if(!s.ended&&!s.offline&&current()===s&&document.hasFocus())sendMessage(s,{Action:'resize',Cols:size.cols,Rows:size.rows}).catch(e=>ended(s,e.message))},150)});
  term.attachCustomKeyEventHandler(e=>{if(e.type!=='keydown'||e.isComposing)return true;if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==='c'){copyTerminalText(term.getSelection());return false}if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==='f'){showTerminalSearch(s);return false}if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==='v'){pasteFromClipboard(s);return false}return true});
  activate(s.id);if(data.StreamURL)socket(s,data.StreamURL);else stream(s);return s;
 }
 function ended(s,message){if(s.ended||s.closing)return;s.ended=true;clearTimeout(s.timer);clearTimeout(s.resizeTimer);s.pending='';s.term.writeln('\r\n\x1b[33m['+terminalError(message)+']\x1b[0m');if(current()===s){copy($('sessionStatus'),'已断开');syncReconnect(s);$('disconnect').disabled=true;copy($('fileMessage'),'连接已结束')}renderTabs()}
 function socket(s,address){
  const url=new URL(address,location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';const ws=new WebSocket(url.href);s.ws=ws;ws.binaryType='arraybuffer';
  s.abort.signal.addEventListener('abort',()=>ws.close(),{once:true});
  ws.onmessage=event=>{if(s.closing||s.ws!==ws)return;if(event.data instanceof ArrayBuffer){s.term.write(new Uint8Array(event.data),()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({Action:'ack'}))})}else{try{const value=JSON.parse(event.data);if(value.Exit)ended(s,value.Exit);if(value.HistoryTruncated)note('已恢复最近的终端输出，较早的内容超出后台缓冲区。')}catch{ended(s,'终端消息无效');ws.close()}}};
  ws.onerror=()=>{};ws.onclose=()=>{if(s.ws===ws&&!s.detaching)detached(s)};ws.onopen=()=>{s.offline=false;s.retryCount=0;if(current()===s)copy($('sessionStatus'),'已连接');scheduleFit();setTimeout(()=>{if(!s.ended&&current()===s&&document.hasFocus())sendMessage(s,{Action:'resize',Cols:s.term.cols||100,Rows:s.term.rows||30}).catch(()=>{})},150)};
 }
 function detached(s,message){if(s.closing||s.ended||s.offline)return;s.offline=true;clearTimeout(s.timer);s.pending='';s.binary=[];if(current()===s)copy($('sessionStatus'),'后台保持 · 正在恢复显示');if(s.retryCount<3){s.retryCount++;s.retryTimer=setTimeout(()=>restoreView(s).catch(e=>{if(current()===s)note('终端显示暂时中断，后台会话保留。点击“恢复显示”重试：{error}',true,errorValues(e.message))}),1500*s.retryCount)}if(message)note('{error}。未继续发送输入，后台会话仍保留。',true,errorValues(message))}
 async function restoreView(s){if(s.closing)return;clearTimeout(s.retryTimer);let data;try{data=await request('attach',{ID:s.id})}catch(e){if(e.status===400){ended(s,'会话已结束');return}throw e};s.detaching=true;s.abort.abort();s.abort=new AbortController();s.ended=false;s.offline=false;s.detaching=false;s.term.reset?.();socket(s,data.StreamURL);if(current()===s)copy($('sessionStatus'),'正在恢复显示')}
 async function sendMessage(s,body){
  if(!s.ws)return request(body.Action,{...body,ID:s.id});
  const ws=s.ws;if(ws.readyState===WebSocket.CONNECTING)await new Promise((resolve,reject)=>{const cleanup=()=>{clearTimeout(timer);ws.removeEventListener('open',opened);ws.removeEventListener('close',closed);ws.removeEventListener('error',closed)},opened=()=>{cleanup();resolve()},closed=()=>{cleanup();reject(Error('终端尚未连接'))},timer=setTimeout(closed,10000);ws.addEventListener('open',opened,{once:true});ws.addEventListener('close',closed,{once:true});ws.addEventListener('error',closed,{once:true})});
  if(ws.readyState!==WebSocket.OPEN)throw Error('终端连接已断开');if(ws.bufferedAmount>512*1024)throw Error('网络发送过慢，请稍后分批输入');ws.send(JSON.stringify(body));
 }
 async function stream(s){
  try{const r=await postTerminal('/api/servers/stream',{ID:s.id},s.abort.signal);if(!r.body?.getReader)throw Error('当前浏览器不支持流式终端，请更新浏览器');const reader=r.body.getReader(),decoder=new TextDecoder();let pending='';
   for(;;){const {done,value}=await reader.read();if(done)break;pending+=decoder.decode(value,{stream:true});if(pending.length>256*1024)throw Error('终端输出帧过大');let split;while((split=pending.indexOf('\n\n'))>=0){const frame=pending.slice(0,split);pending=pending.slice(split+2);if(!frame.startsWith('data: '))continue;const data=JSON.parse(frame.slice(6));if(data.Data){const bytes=Uint8Array.from(atob(data.Data),c=>c.charCodeAt(0));await new Promise(resolve=>s.term.write(bytes,resolve))}if(data.Exit)ended(s,data.Exit)}}
   detached(s)
  }catch(e){if(e.name!=='AbortError')detached(s,e.message)}
 }
 function sendInput(s,data){const targets=broadcastIDs.size?[...broadcastIDs].map(id=>sessions.get(id)).filter(t=>t&&!t.ended&&!t.offline):[s];for(const target of targets)queueTerminalInput(target,data)}
 function queueTerminalInput(s,data){if(s.ended||s.offline)return;s.pending+=data;if(s.pending.length>256*1024){s.pending='';note('待发送输入过多，请分批粘贴',true);return}clearTimeout(s.timer);s.timer=setTimeout(()=>flushInput(s),12)}
 async function flushInput(s){if(s.sending||s.ended||!s.pending&&!s.binary.length)return;s.sending=true;try{while((s.pending||s.binary.length)&&!s.ended){if(!s.pending){await sendMessage(s,{Action:'input',Binary:s.binary.shift()});continue}let end=Math.min(12000,s.pending.length);if(end<s.pending.length&&/[\uD800-\uDBFF]/.test(s.pending[end-1]))end--;const data=s.pending.slice(0,end);s.pending=s.pending.slice(end);await sendMessage(s,{Action:'input',Data:data})}}catch(e){s.pending='';s.binary=[];detached(s,e.message);s.abort.abort()}finally{s.sending=false}}
 async function closeSession(s){if(!s.ended&&!await ask({title:'断开终端',text:'断开“{name}”？此终端中正在运行的命令和子进程可能终止。',values:{name:()=>sessionLabel(s)},accept:'断开并关闭'}))return;if(edited?.id===s.id&&editorDirty&&!await ask({title:'有未保存的远程文件',text:'断开后将无法保存当前编辑。是否放弃修改？',accept:'放弃并断开'}))return;s.closing=true;closeTerminalMenu();clearTimeout(s.retryTimer);if(upload?.id===s.id)upload.xhr.abort();if(edited?.id===s.id){editorDirty=false;$('remoteEditor').close()}s.abort.abort();clearTimeout(s.timer);clearTimeout(s.resizeTimer);await request('disconnect',{ID:s.id}).catch(()=>{});s.term.dispose();s.panel.remove();sessions.delete(s.id);if(!sessions.size)window.hamsterDesktop?.terminalFocus?.(false).catch(()=>{});if(activeID===s.id){activeID='';const last=[...sessions.keys()].at(-1);if(last)activate(last)}renderTabs()}
 $('disconnect').onclick=run(()=>{const s=current();if(s)return closeSession(s)});$('reconnect').onclick=run(async()=>{const s=current();if(s&&!s.ended){await restoreView(s);return}if(s?.local){await openLocalTerminal(s.shell);return}const p=profiles.find(p=>p.ID===current()?.profile);if(!p)throw Error('服务器配置已删除，请重新添加');await openConnection(p)});$('clearTerminal').onclick=()=>current()?.term.clear();
 $('terminalFont').onchange=()=>{fontSize=Number($('terminalFont').value);try{localStorage.setItem('hamster.servers.font.v1',String(fontSize))}catch{}for(const s of sessions.values())s.term.options.fontSize=fontSize;scheduleFit()};
 $('toggleFiles').onclick=()=>{const mobile=matchMedia('(max-width:760px)').matches;document.body.classList.toggle(mobile?'mobile-files-open':'files-hidden');$('toggleFiles').setAttribute('aria-pressed',String(mobile?document.body.classList.contains('mobile-files-open'):!document.body.classList.contains('files-hidden')));scheduleFit()};
 for(const b of document.querySelectorAll('[data-key]'))b.onclick=()=>{const s=current();if(!s||s.ended)return;if(b.dataset.key==='ctrl'){s.ctrl=!s.ctrl;b.setAttribute('aria-pressed',String(s.ctrl));s.term.focus();return}sendInput(s,JSON.parse('"'+b.dataset.key+'"'));s.term.focus()};
 let pasteSession=null;function queuePaste(s,text=''){if($('pasteDialog').open){note('请先完成当前粘贴操作',true);return}pasteSession=s;$('pasteText').value=text;copy($('pasteMessage'),'');copy($('pasteTitle'),'粘贴到 {name}',{name:()=>sessionLabel(s)});$('pasteDialog').showModal();$('pasteText').focus()}
 async function pasteFromClipboard(s){if(!s||s.ended||s.offline)return;let text='';try{text=window.hamsterDesktop?.readTerminalClipboard?await window.hamsterDesktop.readTerminalClipboard():await navigator.clipboard.readText()}catch{}queuePaste(s,text)}
 $('pasteTerminal').onclick=()=>pasteFromClipboard(current());$('closePaste').onclick=()=>$('pasteDialog').close();$('sendPaste').onclick=()=>{if(!pasteSession||pasteSession.ended){copy($('pasteMessage'),'连接已经断开');return}const text=$('pasteText').value;if(text.length>128*1024){copy($('pasteMessage'),'一次粘贴最多 128 KB，请分批操作');return}sendInput(pasteSession,text);$('pasteDialog').close();pasteSession.term.focus()};$('pasteDialog').addEventListener('close',()=>{$('pasteText').value=''});
 const join=(dir,name)=>(dir==='/'?'':dir)+'/'+name;
 const fileSize=n=>n<1024?n+' B':n<1024**2?(n/1024).toFixed(1)+' KB':n<1024**3?(n/1024**2).toFixed(1)+' MB':(n/1024**3).toFixed(2)+' GB';
 function fileIcon(dir){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.6');svg.classList.add('file-icon');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',dir?'M3 6h7l2 2h9v12H3Z':'M5 3h9l5 5v13H5ZM14 3v6h5M8 13h8M8 17h6');svg.append(path);return svg}
 async function refreshFiles(s=current(),path=s?.directory||''){
  if(!s||s.ended||s.local)return;const epoch=++fileEpoch;fileSession=s.id;copy($('fileMessage'),'正在读取…');
  try{const r=await request('files',{ID:s.id,Path:path});if(epoch!==fileEpoch||activeID!==s.id)return;s.directory=r.Path;$('remotePath').value=r.Path;fileRows=r.Entries||[];filePage=0;renderFiles();copy($('fileMessage'),'')}catch(e){if(epoch===fileEpoch)showError($('fileMessage'),e.message)}
 }
 function renderFiles(){
  const s=current();if(!s||s.id!==fileSession)return;const query=$('fileSearch').value.toLowerCase(),rows=fileRows.filter(f=>f.Name.toLowerCase().includes(query));filePage=Math.max(0,Math.min(filePage,Math.ceil(rows.length/100)-1));$('remoteFiles').replaceChildren();
  for(const f of rows.slice(filePage*100,(filePage+1)*100)){
   const row=node('div',undefined,'remote-entry'),main=button('',()=>{if(f.Dir)return refreshFiles(s,f.Path)},f.Dir?'双击进入目录':'使用右侧菜单编辑或下载');
   main.className='file-main';
   const metadata=f.Dir?copy(node('small'),'文件夹 · {mode}',{mode:f.Mode}):node('small',fileSize(f.Size)+' · '+f.Mode);
   main.append(node('span',f.Name+(f.Link?' ↗':'')),metadata);
   main.ondblclick=run(()=>f.Dir?refreshFiles(s,f.Path):openEditor(s,f));
   const menu=node('details'),summary=node('summary','⋯'),items=node('div',undefined,'file-menu');
   copyAttribute(summary,'title','文件操作');copyAttribute(summary,'aria-label','{name} 的操作',{name:f.Name});
   const act=(label,fn)=>items.append(button(label,async()=>{menu.open=false;await fn()}));if(f.Dir)act('打开目录',()=>refreshFiles(s,f.Path));else{act('编辑文本',()=>openEditor(s,f));act('下载',async()=>{const r=await request('download',{ID:s.id,Path:f.Path});const a=node('a');a.href=r.URL;a.download=f.Name;document.body.append(a);a.click();a.remove()})}
   act('重命名',async()=>{const name=await ask({title:'重命名远程项目',text:f.Name,rawText:true,input:true,value:f.Name,accept:'重命名'});if(name===null)return;await request('rename',{ID:s.id,Path:f.Path,Name:name});await refreshFiles(s)});
   act('删除',async()=>{if(!await ask({title:'删除远程项目',text:'将直接从服务器删除，不会放入本机回收站。目录仅在为空时可删除。',detail:f.Path,accept:'确认删除'}))return;await request('remove',{ID:s.id,Path:f.Path});await refreshFiles(s)});menu.append(summary,items);row.append(fileIcon(f.Dir),main,menu);$('remoteFiles').append(row)}
  if(!rows.length)$('remoteFiles').append(copy(node('p',undefined,'server-empty'),query?'没有匹配的项目':'这个目录是空的'));
  copy($('filePage'),'{page} / {pages} · {count} 项',{page:filePage+1,pages:Math.max(1,Math.ceil(rows.length/100)),count:rows.length});
  $('filePrevious').disabled=filePage===0;$('fileNext').disabled=(filePage+1)*100>=rows.length;
 }
 $('refreshFiles').onclick=()=>refreshFiles();$('remotePathForm').onsubmit=e=>{e.preventDefault();refreshFiles(current(),$('remotePath').value)};$('remoteUp').onclick=()=>{const s=current();if(s)refreshFiles(s,s.directory.replace(/\/[^/]+\/?$/,'')||'/')};$('fileSearch').oninput=()=>{filePage=0;renderFiles()};$('filePrevious').onclick=()=>{filePage--;renderFiles()};$('fileNext').onclick=()=>{filePage++;renderFiles()};
 $('newRemoteFolder').onclick=run(async()=>{const s=current();if(!s||s.ended)return;const name=await ask({title:'新建远程文件夹',text:s.directory,rawText:true,input:true,accept:'创建'});if(name===null)return;await request('mkdir',{ID:s.id,Path:s.directory,Name:name});await refreshFiles(s)});
 $('newRemoteFile').onclick=run(async()=>{const s=current();if(!s||s.ended)return;const name=await ask({title:'新建远程文件',text:'填写文件名，编辑完成后保存到服务器。',input:true,accept:'打开编辑器'});if(!name)return;if(name==='.'||name==='..'||/[\/\x00\r\n]/.test(name))throw Error('请输入文件名，不能包含路径');await openEditor(s,{Path:join(s.directory,name),Name:name},true)});
 $('uploadRemote').onclick=()=>{if(upload){upload.xhr.abort();return}if(current()&&!current().ended)$('uploadInput').click()};
 $('uploadInput').onchange=run(async()=>{const s=current();if(!s||s.ended)return;const files=[...$('uploadInput').files],directory=s.directory,overwrite=$('uploadOverwrite').checked;$('uploadInput').value='';if(!files.length)return;if(overwrite&&!await ask({title:'覆盖远程同名文件',text:'上传到 {path}。同名普通文件会被替换，请确认这些文件可以覆盖。',values:{path:directory},accept:'确认上传并允许覆盖'}))return;
  copy($('uploadRemote'),'取消上传');let completed=0;try{for(const f of files){if(f.size>32*1024**3){note('{name} 超过单文件 32 GB 上限',true,{name:f.name});return}await new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();upload={id:s.id,xhr};xhr.open('POST','/api/servers/upload?'+new URLSearchParams({id:s.id,path:join(directory,f.name),overwrite:overwrite?'1':'0'}));xhr.setRequestHeader('X-Toolbox-Token',token);xhr.timeout=3600000;xhr.upload.onprogress=e=>{if(activeID===s.id)copy($('fileMessage'),'上传 {name} · {progress}',{name:f.name,progress:e.lengthComputable?Math.round(e.loaded/e.total*100)+'%':fileSize(e.loaded)})};xhr.onload=()=>xhr.status===200?resolve():reject(Error(xhr.responseText||'上传失败'));xhr.onerror=()=>reject(Error('上传连接中断'));xhr.onabort=()=>reject(Error('上传已取消'));xhr.ontimeout=()=>reject(Error('上传超时'));xhr.send(f)});completed++}note('{name}：已上传 {count} 个文件',false,{name:()=>sessionLabel(s),count:completed})}finally{upload=null;copy($('uploadRemote'),'上传');if(current()===s)await refreshFiles(s)}});
 function editorText(){return editor?editor.getText():$('editorSource').value}
 async function openEditor(s,f,isNew=false){
  if(s.ended)throw Error('连接已断开');if(edited&&editorDirty&&!await ask({title:'有未保存的修改',text:'是否放弃当前文件修改并打开另一个文件？',accept:'放弃并打开'}))return;
  const data=isNew?{Text:'',Version:'',Path:f.Path}:await request('read',{ID:s.id,Path:f.Path});edited={id:s.id,name:s.name,path:f.Path,version:data.Version,base:data.Text};editorDirty=false;copy($('editorTitle'),'{name}',{name:f.Name});$('editorLocation').textContent=s.name+' · '+f.Path;copy($('editorMessage'),'');copy($('editorState'),isNew?'新文件，尚未保存':'已读取');$('editorSource').value=data.Text;
  if(!$('remoteEditor').open)$('remoteEditor').showModal();
  if(window.hamsterCodeEditor){if(!editor)editor=window.hamsterCodeEditor.mount({parent:$('editorHost'),source:$('editorSource'),name:f.Name,nonce:document.querySelector('meta[name=server-editor-nonce]').content,themeMode:'dark',onChange:()=>{editorDirty=edited&&editorText()!==edited.base;copy($('editorState'),editorDirty?'有未保存的修改':'已保存')},onSave:saveEditor,onSearch:()=>editor?.search?.()});editor.reset(data.Text,f.Name);editor.resize();editor.view.focus()}else{$('editorSource').hidden=false;$('editorHost').append($('editorSource'))}
 }
 async function saveEditor(asName){if(!edited||editorBusy)return;const previous=edited,target=typeof asName==='string'&&asName?{...edited,path:join(edited.path.slice(0,edited.path.lastIndexOf('/'))||'/',asName),version:''}:edited,text=editorText();editorBusy=true;$('editorSave').disabled=true;editor?.setDisabled(true);try{const r=await request('write',{ID:target.id,Path:target.path,Version:target.version,Text:text});if(edited===previous){edited=target;target.version=r.Version;target.base=text;copy($('editorTitle'),'{name}',{name:target.path.split('/').pop()});$('editorLocation').textContent=target.name+' · '+target.path;editorDirty=false;const savedAt=new Date();copy($('editorState'),'已保存 · {time}',{time:lang=>savedAt.toLocaleTimeString(lang)});copy($('editorMessage'),'')}const s=sessions.get(target.id);if(s&&current()===s)await refreshFiles(s)}catch(e){showError($('editorMessage'),e.message)}finally{editorBusy=false;$('editorSave').disabled=false;editor?.setDisabled(false)}}
 async function closeEditor(){if(editorBusy)return;if(editorDirty&&!await ask({title:'未保存的修改',text:'关闭编辑器会丢失当前修改。',accept:'放弃修改'}))return;editorDirty=false;$('remoteEditor').close()}
 $('editorSave').onclick=()=>saveEditor();$('editorSaveAs').onclick=run(async()=>{if(!edited||editorBusy)return;const name=await ask({title:'另存为远程文件',text:'在同一远程目录保存一个新文件，不覆盖已有名称。',input:true,value:edited.path.split('/').pop(),accept:'另存为'});if(name===null)return;if(!name||name==='.'||name==='..'||/[\/\x00\r\n]/.test(name))throw Error('请输入有效文件名');await saveEditor(name)});$('closeEditor').onclick=closeEditor;$('remoteEditor').addEventListener('cancel',e=>{e.preventDefault();closeEditor()});$('remoteEditor').addEventListener('close',()=>{editor?.setText('');$('editorSource').value='';edited=null;editorDirty=false});$('editorSource').oninput=()=>{editorDirty=true;copy($('editorState'),'有未保存的修改')};
 $('editorReload').onclick=run(async()=>{if(!edited||editorBusy)return;if(editorDirty&&!await ask({title:'重新读取文件',text:'将丢弃当前未保存的修改。',accept:'重新读取'}))return;const s=sessions.get(edited.id);if(!s)throw Error('连接已断开');editorDirty=false;await openEditor(s,{Path:edited.path,Name:edited.path.split('/').pop()})});let darkEditor=true;$('editorTheme').onclick=()=>{darkEditor=!darkEditor;editor?.setTheme(darkEditor?'dark':'light')};
 function renderCommands(){const rows=commands.length?commands:[];$('commandsList').replaceChildren();for(const [i,c]of rows.entries()){const row=node('div',undefined,'command-item'),info=node('div');info.append(node('strong',c.Name),node('code',c.Text));row.append(info,button('插入',()=>{const s=current();if(!s||s.ended)throw Error('请先连接服务器');if(/[\r\n]/.test(c.Text)){queuePaste(s,c.Text);return}sendInput(s,c.Text);$('commandsDialog').close();s.term.focus()}),button('删除',async()=>{if(!await ask({title:'删除常用命令',text:c.Name,rawText:true,accept:'删除'}))return;const next=commands.filter((_,at)=>at!==i);await request('commands',{Commands:next});commands=next;renderCommands()}));$('commandsList').append(row)}if(!rows.length)$('commandsList').append(copy(node('p',undefined,'hint'),'还没有常用命令。可保存 df -h、free -h 等常用命令。'))}
 $('commandLibrary').onclick=()=>{renderCommands();$('commandsDialog').showModal()};$('closeCommands').onclick=()=>$('commandsDialog').close();$('commandForm').onsubmit=async e=>{e.preventDefault();try{await request('commands',{Commands:[...commands,{Name:$('commandName').value,Text:$('commandText').value}]});await load();renderCommands();$('commandForm').reset();copy($('commandMessage'),'常用命令已加密保存')}catch(e){showError($('commandMessage'),e.message)}};
 $('serverHelp').onclick=()=>$('helpDialog').showModal();$('closeHelp').onclick=()=>$('helpDialog').close();
 window.hamsterRemoteLogoutBlocker=()=>editorDirty?'unsaved':null;
 window.addEventListener('beforeunload',e=>{if(editorDirty){e.preventDefault();e.returnValue=''}});window.addEventListener('pagehide',()=>{for(const s of sessions.values()){s.closing=true;s.abort.abort()}upload?.xhr.abort()});

 let menuSession=null,menuSelection='';
 function closeTerminalMenu(focus=false){const previous=menuSession;$('terminalContextMenu').hidden=true;menuSession=null;if(focus&&previous&&!previous.closing)previous.term.focus()}
 function menuIcon(kind){const paths={copy:'M8 3h12v14H8ZM4 7v14h12',paste:'M9 4H5v17h14V4h-4M9 3h6v4H9Z',select:'M4 8V4h4m8 0h4v4m0 8v4h-4M8 20H4v-4M8 8h8v8H8Z',search:'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',clear:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',bottom:'M5 20h14M12 3v12m-5-5 5 5 5-5',export:'M4 14v7h16v-7M12 3v13m-5-5 5 5 5-5',window:'M3 4h18v16H3ZM3 8h18m-7 4h4v4h-4',disconnect:'M5 5l14 14M5 19l14-14'};const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');for(const [k,v]of Object.entries({viewBox:'0 0 24 24',width:'17',height:'17',fill:'none',stroke:'currentColor','stroke-width':'1.6','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',paths[kind]||paths.window);svg.append(path);return svg}
 async function copyTerminalText(text){if(!text){note('请先用鼠标选择终端文字');return}try{if(window.hamsterDesktop?.writeTerminalClipboard)await window.hamsterDesktop.writeTerminalClipboard(text);else if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text);else throw Error('Clipboard unavailable');note('已复制终端文字')}catch{$('terminalCopyText').value=text;$('terminalCopyDialog').showModal();$('terminalCopyText').focus();$('terminalCopyText').select()}}
 $('closeTerminalCopy').onclick=()=>$('terminalCopyDialog').close();$('terminalCopyDialog').addEventListener('close',()=>{$('terminalCopyText').value='';current()?.term.focus()});
 function showTerminalMenu(s,x,y){if(!s||s.closing)return;closeTerminalMenu();menuSession=s;menuSelection=s.term.getSelection();const menu=$('terminalContextMenu');menu.replaceChildren();
  const add=(id,label,icon,action,disabled=false,key='')=>{const b=button('',async()=>{closeTerminalMenu(true);await action()});b.dataset.terminalAction=id;b.setAttribute('role','menuitem');b.disabled=disabled;b.append(menuIcon(icon),copy(node('span'),label));if(key)b.append(node('small',key));menu.append(b)};
  add('copy','复制选中文字','copy',()=>copyTerminalText(menuSelection),!menuSelection,'Ctrl+Shift+C');add('paste','粘贴…','paste',()=>pasteFromClipboard(s),s.ended||s.offline,'Ctrl+Shift+V');add('select-all','全选终端文字','select',()=>s.term.selectAll());add('search','查找终端文字','search',()=>showTerminalSearch(s),false,'Ctrl+Shift+F');
  menu.append(node('hr'));add('clear','清屏','clear',()=>s.term.clear());add('bottom','滚动到底部','bottom',()=>s.term.scrollToBottom());add('export','导出当前缓冲区','export',()=>exportTerminal(s));add('split','切换分屏','window',()=>$('splitTerminal').click());add('broadcast',broadcastIDs.size?'停止广播':'设置广播目标','select',()=>$('broadcastTerminal').click());if(!s.local)add('forward','端口转发','window',()=>$('forwardTerminal').click());add('logging',s.autoLogging?'关闭自动日志':'启用自动日志','export',()=>$('autoLogTerminal').click());menu.append(node('hr'));add('window','独立小窗控制','window',()=>openTerminalWindow(s));add('disconnect','断开连接','disconnect',()=>closeSession(s),false);
  menu.hidden=false;const rect=s.panel.getBoundingClientRect();menu.style.left='0px';menu.style.top='0px';const width=menu.offsetWidth||245,height=menu.offsetHeight||365;menu.style.left=Math.max(8,Math.min(x||rect.left+24,innerWidth-width-8))+'px';menu.style.top=Math.max(8,Math.min(y||rect.top+24,innerHeight-height-8))+'px';[...menu.querySelectorAll('button')].find(b=>!b.disabled)?.focus();
 }
 $('terminalMore').onclick=()=>{const s=current(),r=$('terminalMore').getBoundingClientRect();if(s)showTerminalMenu(s,r.left,r.bottom+5)};
 document.addEventListener('pointerdown',e=>{if(!$('terminalContextMenu').contains(e.target))closeTerminalMenu()});window.addEventListener('resize',()=>closeTerminalMenu());window.addEventListener('blur',()=>closeTerminalMenu());
 $('terminalContextMenu').onkeydown=e=>{const buttons=[...$('terminalContextMenu').querySelectorAll('button:not(:disabled)')];let at=buttons.indexOf(document.activeElement);if(['ArrowDown','ArrowUp','Home','End','Escape','Tab'].includes(e.key)){e.preventDefault();e.stopPropagation();if(e.key==='Escape'||e.key==='Tab'){closeTerminalMenu(true);return}at=e.key==='Home'?0:e.key==='End'?buttons.length-1:(at+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[at]?.focus()}};
 document.addEventListener('keydown',e=>{if((e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')&&current()&&e.target.closest('.xterm')){e.preventDefault();showTerminalMenu(current(),0,0)}});
 function showTerminalSearch(s=current()){if(!s)return;if(s.id!==activeID)activate(s.id);$('terminalSearchBar').hidden=false;$('terminalSearchText').focus();$('terminalSearchText').select();scheduleFit()}
 function searchTerminal(previous=false){const s=current(),text=$('terminalSearchText').value;if(!s?.search||!text){copy($('terminalSearchStatus'),'');return}const found=previous?s.search.findPrevious(text):s.search.findNext(text);copy($('terminalSearchStatus'),found?'已找到':'没有匹配')}
 $('terminalSearchText').oninput=e=>{if(!e.isComposing)searchTerminal()};$('terminalSearchText').onkeydown=e=>{if(e.isComposing||e.keyCode===229)return;if(e.key==='Enter'){e.preventDefault();searchTerminal(e.shiftKey)}if(e.key==='Escape'){e.preventDefault();e.stopPropagation();$('terminalSearchClose').click()}};$('terminalSearchNext').onclick=()=>searchTerminal();$('terminalSearchPrevious').onclick=()=>searchTerminal(true);$('terminalSearchClose').onclick=()=>{$('terminalSearchBar').hidden=true;current()?.search?.clearDecorations?.();current()?.term.focus();scheduleFit()};
 function exportTerminal(s=current()){if(!s)return;const buffer=s.term.buffer?.active;if(!buffer){note('当前终端还没有可导出的内容');return}let text='';for(let i=0;i<buffer.length;i++){const line=buffer.getLine(i);if(!line)continue;if(i&&!line.isWrapped)text+='\n';text+=line.translateToString(true)}const blob=new Blob([text.replace(/\n+$/,'')+'\n'],{type:'text/plain;charset=utf-8'}),url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=(s.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,60)||'server')+'-terminal.txt';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 async function openTerminalWindow(s=current()){if(!s)return;if(window.hamsterDesktop?.openTerminalWindow){await window.hamsterDesktop.openTerminalWindow(s.id);return}const u=new URL('/servers.html',location.href);u.searchParams.set('session',token);u.searchParams.set('terminal',s.id);const popup=window.open(u.href,'hamster-ssh-'+s.id,'popup,width=860,height=560,resizable=yes,scrollbars=no');if(!popup)throw Error('浏览器拦截了小窗，请允许此站点弹出窗口后重试');popup.focus()}
 $('openTerminalWindow').onclick=run(()=>openTerminalWindow());let terminalPinned=false;$('pinTerminalWindow').onclick=run(async()=>{terminalPinned=await window.hamsterDesktop.pinTerminalWindow(!terminalPinned);$('pinTerminalWindow').setAttribute('aria-pressed',String(terminalPinned));copy($('pinTerminalWindow'),terminalPinned?'取消置顶':'置顶')});
 window.addEventListener('online',()=>{for(const s of sessions.values())if(s.offline&&!s.ended)restoreView(s).catch(()=>{})});


 let splitMode=false;const broadcastIDs=new Set();
 $('splitTerminal').onclick=()=>{splitMode=!splitMode;document.body.classList.toggle('terminal-split',splitMode);$('splitTerminal').setAttribute('aria-pressed',String(splitMode));for(const s of sessions.values())s.panel.hidden=!splitMode&&s.id!==activeID;setTimeout(()=>{for(const s of sessions.values())if(!s.panel.hidden)try{s.fit.fit()}catch{}},80)};
 $('broadcastTerminal').onclick=()=>{if(broadcastIDs.size){broadcastIDs.clear();syncBroadcast();return}$('sshBroadcastTargets').replaceChildren();for(const s of sessions.values()){if(s.ended)continue;const label=node('label',undefined,'check'),input=node('input');input.type='checkbox';input.value=s.id;label.append(input,copy(node('span'),'{name} · {id}',{name:()=>sessionLabel(s),id:s.id.slice(-6)}));$('sshBroadcastTargets').append(label)}$('sshBroadcastDialog').showModal()};$('sshBroadcastCancel').onclick=()=>$('sshBroadcastDialog').close();$('sshBroadcastStart').onclick=()=>{const selected=[...$('sshBroadcastTargets').querySelectorAll('input:checked')];if(selected.length<2){note('至少选择两个广播目标',true);return}broadcastIDs.clear();for(const c of selected)broadcastIDs.add(c.value);syncBroadcast();$('sshBroadcastDialog').close()};
 let authResolve=null;function answerChallenge(prompt){$('sshAuthInstruction').textContent=prompt.Instruction||prompt.Title;$('sshAuthFields').replaceChildren();for(const [i,text]of prompt.Questions.entries()){const label=node('label',text),input=node('input');input.type='text';input.autocomplete='off';input.spellcheck=false;input.maxLength=16384;input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('sshAuthSubmit').click()}};if(!prompt.Echo[i])input.className='secret';label.append(input);$('sshAuthFields').append(label)}$('sshAuthDialog').showModal();return new Promise(resolve=>authResolve=resolve)}
 $('sshAuthSubmit').onclick=()=>{const result=[...$('sshAuthFields').querySelectorAll('input')].map(i=>i.value);authResolve?.(result);authResolve=null;$('sshAuthDialog').close()};$('sshAuthCancel').onclick=()=>{authResolve?.(null);authResolve=null;$('sshAuthDialog').close()};$('sshAuthDialog').addEventListener('cancel',e=>{e.preventDefault();$('sshAuthCancel').click()});$('sshAuthDialog').addEventListener('close',()=>$('sshAuthFields').replaceChildren());
 async function interactiveConnect(p,credentials){return runAuthJob('connect-start',{ID:p.ID,Profile:credentials,Cols:100,Rows:30})}
 async function runAuthJob(action,body){const job=await request(action,body);try{for(;;){const status=await request('connect-status',{ID:job.Job});if(status.Done){if(status.Error)throw Error(status.Error);return status.Result}if(status.Prompt){const values=await answerChallenge(status.Prompt);if(values===null)throw Error('已取消连接');await request('connect-answer',{ID:job.Job,Version:status.Prompt.ID,Values:values})}else await new Promise(r=>setTimeout(r,350))}}catch(e){await request('connect-cancel',{ID:job.Job}).catch(()=>{});throw e}}
 function saveDownload(bytes,name){const url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'})),a=node('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 $('transferServers').onclick=()=>$('sshTransferDialog').showModal();$('sshTransferClose').onclick=()=>$('sshTransferDialog').close();$('sshTransferDialog').addEventListener('close',()=>{$('sshTransferPassword').value='';$('sshImportFile').value=''});
 $('sshExport').onclick=run(async()=>{const secrets=$('sshExportSecrets').checked;if(secrets&&!$('sshTransferPassword').value)throw Error('包含凭据的备份需要独立密码');const result=await request('export-config',{IncludeSecrets:secrets,Text:$('sshTransferPassword').value});saveDownload(Uint8Array.from(atob(result.Data),c=>c.charCodeAt(0)),secrets?'servers.hamster-ssh':'servers.json');copy($('sshTransferMessage'),'已导出，请妥善保管备份')});
 $('sshImport').onclick=run(async()=>{const file=$('sshImportFile').files[0];if(!file)throw Error('请选择配置文件');if(file.size>17*1024*1024)throw Error('备份超过 17 MB');if(!await ask({title:'导入服务器配置',text:'将新增服务器与常用命令，不覆盖现有配置，也不会自动连接。',accept:'导入'}))return;const bytes=new Uint8Array(await file.arrayBuffer());let data='';for(const b of bytes)data+=String.fromCharCode(b);const result=await request('import-config',{Binary:btoa(data),Text:$('sshTransferPassword').value});await load();copy($('sshTransferMessage'),'已导入 {count} 台服务器',{count:result.Imported})});
 let forwardSession=null;async function renderForwards(){const rows=await request('forward-list',{ID:forwardSession.id});$('sshForwardList').replaceChildren();for(const f of rows){const row=node('div',undefined,'command-item');row.append(copy(node('span'),f.Kind==='local'?'本地 {listen} → {target}':'远程 {listen} → {target}',{listen:f.Listen,target:f.TargetHost+':'+f.TargetPort}),button('停止',async()=>{await request('forward-delete',{ID:forwardSession.id,Name:f.ID});await renderForwards()}));$('sshForwardList').append(row)}}
 $('forwardTerminal').onclick=run(async()=>{forwardSession=current();if(!forwardSession||forwardSession.ended)throw Error('请先连接服务器');if(forwardSession.local)throw Error('端口转发仅用于 SSH 连接');await renderForwards();$('sshForwardDialog').showModal()});$('sshForwardClose').onclick=()=>$('sshForwardDialog').close();$('sshForwardAdd').onclick=async()=>{try{await request('forward-add',{ID:forwardSession.id,Forward:{Kind:$('sshForwardKind').value,ListenPort:Number($('sshForwardListen').value),TargetHost:$('sshForwardHost').value,TargetPort:Number($('sshForwardPort').value)}});await renderForwards();copy($('sshForwardMessage'),'转发已开启，仅监听回环地址')}catch(e){showError($('sshForwardMessage'),e.message)}};
 $('autoLogTerminal').onclick=run(async()=>{const s=current();if(!s)throw Error('请先连接服务器');const enabled=!s.autoLogging;if(enabled&&!await ask({title:'启用自动日志',text:'终端输出可能包含敏感数据。日志以明文写入工具箱数据目录 ssh-logs，单文件 10 MB，最多 4 个文件；不会记录未回显的键盘输入。',accept:'启用日志'}))return;await request('logging',{ID:s.id,Enabled:enabled});s.autoLogging=enabled;$('autoLogTerminal').setAttribute('aria-pressed',String(enabled));note(enabled?'自动日志已开启':'自动日志已关闭')});

 // An Explorer handoff opens a form only, even with saved credentials or background sessions.
 async function start(){
  await load(!sftpTarget);
  if(!sftpTarget)return;
  params.delete('sftp');
  history.replaceState(history.state,'',location.pathname+'?'+params+location.hash);
  if(sftpTarget==='new')return showProfile();
  const profile=profiles.find(p=>p.ID===sftpTarget);
  if(!profile){sftpTarget='';note('服务器已不存在，请刷新列表',true);return}
  await openConnection(profile,true);
 }
 start().catch(noteError);
})();
