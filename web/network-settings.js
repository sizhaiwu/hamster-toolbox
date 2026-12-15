// Shared by Toolbox, Explorer and Notes. No guest credentials grant configuration access.
(()=>{
 const $=id=>document.getElementById(id);
 function showCopy(node,message,values={}){
   if(window.hamsterPresentation)window.hamsterPresentation.setText(node,message,values);
   else node.textContent=message.replace(/\{([a-z]+)\}/g,(token,key)=>Object.hasOwn(values,key)?String(values[key]):token);
 }
 function shareAttribute(node,name,source,values={}){
   if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(node,name,source,values);
   else node.setAttribute(name,source.replace('{name}',values.name));
 }
 for(const [id,source] of [
   ['shareRoots','还没有共享目录，可在下方选择或粘贴路径添加。'],
   ['shareURLs','开启共享并保存后，这里会显示可复制的访问地址。'],
   ['sharePickerEntries','此处没有可选目录']
 ])shareAttribute($(id),'data-empty-text',source);
 const button=(text,onclick,className='')=>{const b=document.createElement('button');b.type='button';if(text)showCopy(b,text);b.onclick=onclick;b.className=className;const icon={移除:'trash',复制地址:'copy'}[text];if(icon){b.dataset.actionIcon=icon;window.toolboxActions?.decorate(b)}return b};
 const sameBrowserPath=(a,b)=>{const key=p=>{let s=p.replace(/\\/g,'/').replace(/\/+$/,'');return /^[a-z]:|^\/\//i.test(s)?s.toLowerCase():s};return key(a)===key(b)};
 let local=false,access=null,path='',shareRoots=[],shareLimit=128,openRevision=0;
 let sharePickerState={path:'',parent:'',offset:0,total:0,selected:new Set(),revision:0};
 const api=async(route,body={})=>{if(!access)throw Error('设置连接尚未就绪');if(route==='boot')return {Sharing:await access.read()};if(route==='sharing')return access.save(body);if(route==='security'&&access.security)return access.security(body);if(route==='list')return access.list(body);throw Error('未知设置请求')};
function renderShare(status){
  showCopy($('copyDialog').querySelector('h2'),'访问地址');showCopy($('copyDialog').querySelector('p'),'复制此地址到同一内网设备的浏览器。');
  renderMFAState(Boolean(status.Workspace2FAEnabled));$('workspaceMFAOpen').disabled=!status.WorkspacePasswordSet;
  shareRoots=structuredClone(status.Roots||[]);
  shareLimit=status.MaxRoots||128;$('shareEnabled').checked=status.StartupEnabled??status.Enabled;
  $('sharePort').value=status.Port;$('shareCode').value='';$('workspaceEnabled').checked=Boolean(status.WorkspaceEnabled);$('workspaceHTTP').checked=Boolean(status.WorkspaceHTTP);$('workspacePassword').value='';
  showCopy($('workspacePasswordState'),status.WorkspacePasswordSet?'已设置管理员口令；留空保留。':'首次开启需要设置独立管理员口令。');
  $('shareOverlay').checked=Boolean(status.OverlayEnabled);$('sharePublicURL').value=status.PublicURL||'';$('shareProxies').value=(status.TrustedProxies||[]).join(', ');
  showCopy($('passwordState'),status.PasswordSet?'已设置口令；留空保留。修改共享后，已登录设备需要重新登录。':'尚未设置访问口令。');
  drawShareRoots(status.Unavailable||{});$('shareURLs').replaceChildren();
  showCopy($('shareStatus'),status.Enabled?'共享运行中 · 下次启动工具箱会自动开启':status.StartupEnabled?'自动共享已保存 · 当前未运行':'共享已关闭 · 下次启动保持关闭');
  $('shareStatus').classList.toggle('error',Boolean(status.Error));
  showCopy($('shareError'),status.Error||'');
  if(status.Enabled&&!(status.URLs||[]).length){const p=document.createElement('p');showCopy(p,'共享已开启，暂未发现内网IPv4地址，请检查网卡或Wi-Fi。');$('shareURLs').append(p)}
  for(const url of [...new Set([...(status.URLs||[]),...(status.Enabled&&status.PublicURL?[status.PublicURL+'/']:[])])]){const row=document.createElement('div');row.className='share-url';const link=document.createElement('a');link.href=url;link.textContent=url;link.target='_blank';link.rel='noopener noreferrer';if(status.WorkspaceEnabled){const admin=document.createElement('a');admin.href=new URL('/admin/',url).href;showCopy(admin,'完整工具箱登录');admin.target='_blank';admin.rel='noopener noreferrer';row.append(admin)}row.append(link,button('复制地址',async()=>{try{await navigator.clipboard.writeText(url)}catch{$('copyValue').value=url;$('copyDialog').showModal();$('copyValue').select()}}));$('shareURLs').append(row)}
}
let mfaEpoch=0,mfaSetupID='',mfaCodes=[],mfaBusy=false;
function renderMFAState(enabled){showCopy($('workspaceMFAState'),enabled?'已启用：管理员口令 + 动态码 / 恢复码':'未启用：仅使用管理员口令（可选开启）');showCopy($('workspaceMFAOpen'),enabled?'管理两步验证':'启用两步验证')}
const cancelMFA=id=>{if(id)void api('security',{Action:'cancel',SetupID:id}).catch(()=>{})};
async function mfaAction(action,body={}){return api('security',{Action:action,...body})}
$('workspaceMFAOpen').onclick=async()=>{
 const epoch=++mfaEpoch;showCopy($('workspaceMFAError'),'');showCopy($('workspaceMFAStatus'),'正在读取安全设置…');$('workspaceMFASetup').hidden=$('workspaceMFADisableSection').hidden=true;$('workspaceMFAStart').hidden=true;$('workspaceMFAPasswordRow').hidden=false;$('workspaceMFADialog').showModal();
 try{const value=await mfaAction('status');if(epoch!==mfaEpoch||!$('workspaceMFADialog').open)return;renderMFAState(value.Enabled);showCopy($('workspaceMFAStatus'),value.Enabled?(Number.isInteger(value.RecoveryRemaining)?'已启用 · 剩余 {count} 个恢复码':'已启用'):'尚未启用，可按需绑定验证器',{count:value.RecoveryRemaining});showCopy($('workspaceMFAError'),value.Error||'');$('workspaceMFAStart').hidden=!!value.Enabled;$('workspaceMFADisableSection').hidden=!value.Enabled}catch(e){if(epoch===mfaEpoch)showCopy($('workspaceMFAError'),e.message)}
};
$('workspaceMFAClose').onclick=()=>$('workspaceMFADialog').close();
async function withMFA(action){if(mfaBusy)return;mfaBusy=true;for(const id of ['workspaceMFAStart','workspaceMFAEnable','workspaceMFADisable'])$(id).disabled=true;showCopy($('workspaceMFAError'),'');try{await action()}catch(e){if($('workspaceMFADialog').open)showCopy($('workspaceMFAError'),e.message)}finally{mfaBusy=false;for(const id of ['workspaceMFAStart','workspaceMFAEnable','workspaceMFADisable'])$(id).disabled=false}}
$('workspaceMFAStart').onclick=()=>void withMFA(async()=>{const epoch=mfaEpoch,value=await mfaAction('start',{Password:$('workspaceMFAPassword').value});if(epoch!==mfaEpoch||!$('workspaceMFADialog').open){cancelMFA(value.SetupID);return}mfaSetupID=value.SetupID;mfaCodes=value.RecoveryCodes||[];$('workspaceMFAPassword').value='';$('workspaceMFAPasswordRow').hidden=true;$('workspaceMFAQR').src='data:image/png;base64,'+value.QR;$('workspaceMFASecret').textContent=value.Secret;$('workspaceMFACodes').textContent=mfaCodes.join('\n');$('workspaceMFAStart').hidden=true;$('workspaceMFASetup').hidden=false;showCopy($('workspaceMFAStatus'),'待确认绑定：尚未启用，取消不会改变登录方式')});
$('workspaceMFADownload').onclick=()=>{if(!mfaCodes.length)return;const url=URL.createObjectURL(new Blob(['Hamster Toolbox - Remote administrator recovery codes\nEach code requires the administrator password and works once.\n\n'+mfaCodes.join('\n')],{type:'text/plain;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='hamster-admin-recovery-codes.txt';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)};
$('workspaceMFAEnable').onclick=()=>void withMFA(async()=>{if(!$('workspaceMFARecoverySaved').checked)throw Error('请先保存恢复码并勾选确认');const code=$('workspaceMFACode').value.trim();if(!/^\d{6}$/.test(code))throw Error('请输入验证器的 6 位动态码');const epoch=mfaEpoch;await mfaAction('enable',{SetupID:mfaSetupID,Code:code,RecoverySaved:true});if(epoch!==mfaEpoch)return;mfaSetupID='';renderMFAState(true);$('workspaceMFADialog').close();showCopy($('shareError'),'两步验证已启用。远程登录请使用管理员口令及下一组动态码，或单次恢复码。')});
$('workspaceMFADisable').onclick=()=>void withMFA(async()=>{if(!$('workspaceMFADisableConfirm').checked)throw Error('请勾选确认关闭两步验证');const epoch=mfaEpoch;await mfaAction('disable',{Password:$('workspaceMFAPassword').value,Confirm:'关闭两步验证'});if(epoch!==mfaEpoch)return;renderMFAState(false);$('workspaceMFADialog').close();showCopy($('shareError'),'两步验证已关闭。远程管理员需重新登录。')});
$('workspaceMFADialog').addEventListener('close',()=>{mfaEpoch++;cancelMFA(mfaSetupID);mfaSetupID='';mfaCodes=[];$('workspaceMFAPassword').value=$('workspaceMFACode').value='';$('workspaceMFAQR').removeAttribute('src');$('workspaceMFASecret').textContent=$('workspaceMFACodes').textContent='';$('workspaceMFARecoverySaved').checked=$('workspaceMFADisableConfirm').checked=false;$('workspaceMFASetup').hidden=true});
function drawShareRoots(unavailable={}){
  const container=$('shareRoots');
  container.replaceChildren();
  for(const [index,item] of shareRoots.entries()){
    const row=document.createElement('div');
    row.className='share-root';
    const body=document.createElement('div');
    const label=document.createElement('label');
    showCopy(label,'显示名称');
    const name=document.createElement('input');
    name.type='text';
    name.value=item.Name||'';
    name.maxLength=80;
    name.oninput=()=>item.Name=name.value;
    label.append(name);
    const location=document.createElement('p');
    location.className='share-root-path';
    location.title=location.textContent=item.Path;

    const writable=document.createElement('label');
    writable.className='check share-permission';
    const checkbox=document.createElement('input');
    checkbox.type='checkbox';
    checkbox.checked=item.Writable;
    const permissionText=document.createElement('span');
    permissionText.className='share-permission-text';
    const permissionBadge=document.createElement('small');
    permissionBadge.className='share-permission-badge';
    const permissionLabel=document.createElement('span');
    showCopy(permissionLabel,'允许修改');
    permissionText.append(permissionLabel,permissionBadge);
    const updatePermission=()=>{
      item.Writable=checkbox.checked;
      showCopy(permissionBadge,item.Writable?'可修改':'只读');
      permissionBadge.classList.toggle('writable',item.Writable);
      const description=item.Writable?'可上传、新建、移动、改名和删除':'仅可查看、播放和下载';
      shareAttribute(writable,'title',description);
    };
    checkbox.onchange=updatePermission;
    updatePermission();
    writable.append(checkbox,permissionText);
    body.append(label,location,writable);
    if(unavailable[item.ID]){
      const warning=document.createElement('p');
      warning.className='error';
      showCopy(warning,unavailable[item.ID]);
      body.append(warning);
    }
    const remove=button('移除',()=>{
      shareRoots.splice(index,1);
      drawShareRoots(unavailable);
    },'share-root-remove');
    const description='从共享列表移除，不会删除本机目录';
    shareAttribute(remove,'title',description);
    row.append(body,remove);
    container.append(row);
  }
  showCopy($('shareCount'),'{count} / {limit} 个目录',{count:shareRoots.length,limit:shareLimit});
  $('shareAdd').disabled=shareRoots.length>=shareLimit;
}
async function openNetworkSettings(){
 if(!local)throw Error('请从工具箱的通用设置打开');
 const revision=++openRevision;path=access.initialPath?.()||'';
 showCopy($('shareError'),'');showCopy($('shareStatus'),'正在读取已保存的共享设置…');$('shareSave').disabled=true;$('shareAddPath').value=path;$('sharingDialog').showModal();$('sharingDialog').scrollTop=0;$('sharingDialog').querySelector('.sharing-settings-body').scrollTop=0;
 try{const value=await api('boot');if(revision!==openRevision||!$('sharingDialog').open)return;renderShare(value.Sharing);$('shareSave').disabled=false}catch(e){if(revision===openRevision)showCopy($('shareError'),e.message)}
};$('sharingClose').onclick=()=>$('sharingDialog').close();$('workspaceShowPassword').onclick=()=>{const input=$('workspacePassword'),hidden=input.dataset.hidden==='true';input.dataset.hidden=String(!hidden);showCopy($('workspaceShowPassword'),hidden?'隐藏':'显示')};$('shareShowCode').onclick=()=>{const hidden=$('shareCode').dataset.hidden==='true';$('shareCode').dataset.hidden=String(!hidden);showCopy($('shareShowCode'),hidden?'隐藏口令':'显示口令')};$('shareAdd').onclick=()=>{const value=$('shareAddPath').value.trim();if(!value)return;if(shareRoots.length>=shareLimit){showCopy($('shareError'),'最多共享 {count} 个资源目录',{count:shareLimit});return}if(shareRoots.some(item=>item.Path.replace(/[\\/]+$/,'').toLowerCase()===value.replace(/[\\/]+$/,'').toLowerCase())){showCopy($('shareError'),'这个目录已经添加，请直接修改列表中的设置');return}shareRoots.push({Name:value.replace(/[\\/]$/,'').split(/[\\/]/).pop(),Path:value,Writable:false});$('shareAddPath').value='';drawShareRoots()};$('shareSave').onclick=saveSharingSettings;$('copyClose').onclick=()=>$('copyDialog').close();

let shareSaving=false;
function showSharingResult(kind,title,message,values){
  if(!$('sharingDialog').open)return;
  const dialog=$('shareResultDialog');dialog.dataset.result=kind;showCopy($('shareResultTitle'),title);showCopy($('shareResultMessage'),message,values);$('shareResultIcon').textContent=kind==='error'?'!':kind==='warning'?'!':'✓';
  if(!dialog.open)dialog.showModal();
}
$('shareResultClose').onclick=()=>$('shareResultDialog').close();
$('shareResultDialog').addEventListener('close',()=>{if($('sharingDialog').open&&!$('shareSave').disabled)$('shareSave').focus({preventScroll:true})});
async function saveSharingSettings(){
  if(!local||shareSaving||!$('sharingDialog').open)return;
  shareSaving=true;$('shareSave').disabled=true;showCopy($('shareSave'),'正在保存…');showCopy($('shareError'),'');
  try{
    const status=await api('sharing',{Enabled:$('shareEnabled').checked,WorkspaceEnabled:$('workspaceEnabled').checked,WorkspaceHTTP:$('workspaceHTTP').checked,WorkspacePassword:$('workspacePassword').value,OverlayEnabled:$('shareOverlay').checked,PublicURL:$('sharePublicURL').value.trim(),TrustedProxies:$('shareProxies').value.split(/[,，\n]/).map(value=>value.trim()).filter(Boolean),Port:Number($('sharePort').value),Password:$('shareCode').value,Roots:shareRoots});
    renderShare(status);
    const missing=Object.keys(status.Unavailable||{}).length;
    let kind='success',title='保存成功',message=status.Enabled?'内网共享已开启，可以使用共享设置中的访问地址连接。\n修改共享后，已登录设备需要重新登录。':'设置已保存，内网共享已关闭，下次启动也保持关闭。';
    let values;
    if(status.Error){kind='warning';title='共享状态需要核对';message=status.Error}
    else if(missing){kind='warning';title='已保存，部分目录不可用';message=status.Enabled?'共享已开启。有 {count} 个目录暂不可用，请检查磁盘或路径；配置已保留。':'共享已关闭。有 {count} 个目录暂不可用，请检查磁盘或路径；配置已保留。';values={count:missing}}
    $('shareError').classList.toggle('error',kind!=='success');showCopy($('shareError'),message,values);showSharingResult(kind,title,message,values);
  }catch(e){$('shareCode').value='';$('workspacePassword').value='';$('shareError').classList.add('error');showCopy($('shareError'),e.message);showSharingResult('error','保存失败',e.message)}
  finally{shareSaving=false;$('shareSave').disabled=false;showCopy($('shareSave'),'保存并应用')}
}

function addSharedPaths(paths){
  const fresh=[];for(const p of paths){if(!p||shareRoots.some(item=>sameBrowserPath(item.Path,p))||fresh.some(other=>sameBrowserPath(other,p)))continue;fresh.push(p)}
  if(shareRoots.length+fresh.length>shareLimit)throw Error(window.hamsterPresentation?.text('最多共享 {count} 个资源目录',{count:shareLimit})||'最多共享'+shareLimit+'个目录，请减少本次选择');
  for(const p of fresh)shareRoots.push({Name:p.replace(/[\\/]+$/,'').split(/[\\/]/).pop()||p,Path:p,Writable:false});
  drawShareRoots();return fresh.length;
}
async function browseSharePicker(next,page=0){
  const id=++sharePickerState.revision;showCopy($('sharePickerError'),'');showCopy($('sharePickerStatus'),'正在读取目录…');$('sharePickerCurrent').disabled=true;
  try{const data=await api('list',{Path:next,Sort:'name',Offset:page,DirectoriesOnly:true},'');if(id!==sharePickerState.revision||!$('sharePicker').open)return;Object.assign(sharePickerState,{path:data.Path,parent:data.Parent,offset:data.Offset||0,total:data.Total||0});$('sharePickerPath').value=data.Path;$('sharePickerEntries').dataset.locations=String(!data.Path);$('sharePickerEntries').replaceChildren();showCopy($('sharePickerStatus'),data.Path?'{count} 个目录':'{count} 个位置',{count:data.Total||0});$('sharePickerUp').disabled=!data.Path;
    for(const item of data.Entries||[]){if(!item.Dir)continue;const row=document.createElement('div');row.className='picker-folder';const check=document.createElement('input');check.type='checkbox';check.checked=sharePickerState.selected.has(item.Path);shareAttribute(check,'aria-label','选择共享目录 {name}',{name:item.Name});check.onchange=()=>{if(check.checked)sharePickerState.selected.add(item.Path);else sharePickerState.selected.delete(item.Path);updateSharePickerSelection()};const select=document.createElement('label');select.className='share-picker-check';shareAttribute(select,'title','选择 {name}',{name:item.Name});select.append(check);const open=button('',()=>browseSharePicker(item.Path)),name=document.createElement('span');name.className='share-picker-name';name.textContent=item.Name;open.append(name);open.dataset.actionIcon=data.Path?'folder':'disk';open.title=item.Name;window.toolboxActions?.decorate(open);row.append(select,open);$('sharePickerEntries').append(row)}
    $('sharePickerCurrent').disabled=!data.Path;$('sharePickerPages').hidden=sharePickerState.total<=200;$('sharePickerPrevious').disabled=!sharePickerState.offset;$('sharePickerNext').disabled=sharePickerState.offset+200>=sharePickerState.total;$('sharePickerPage').textContent=(Math.floor(sharePickerState.offset/200)+1)+' / '+Math.max(1,Math.ceil(sharePickerState.total/200));showCopy($('sharePickerError'),data.Truncated?'目录过大，仅展示前20000项，可输入具体子目录路径。':'');updateSharePickerSelection();
  }catch(e){if(id===sharePickerState.revision){showCopy($('sharePickerStatus'),'读取失败，可重试');showCopy($('sharePickerError'),e.message)}}
}
function updateSharePickerSelection(){const count=sharePickerState.selected.size;$('sharePickerSelected').disabled=!count;showCopy($('sharePickerSelected'),'添加所选（{count}）',{count});showCopy($('sharePickerSelection'),count?'已选择 {count} 个':'未选择',{count});$('sharePickerSelected').classList.toggle('primary',count>0);$('sharePickerCurrent').classList.toggle('primary',!count)}

  $('shareBrowse').onclick=()=>{sharePickerState.selected.clear();$('sharePicker').showModal();updateSharePickerSelection();browseSharePicker($('shareAddPath').value.trim()||'')};
  $('sharePickerHome').onclick=()=>browseSharePicker('');$('sharePickerUp').onclick=()=>browseSharePicker(sharePickerState.parent);$('sharePickerGo').onclick=()=>browseSharePicker($('sharePickerPath').value.trim());$('sharePickerPath').onkeydown=e=>{if(e.key==='Enter')$('sharePickerGo').click()};
  $('sharePickerPath').oninput=()=>{sharePickerState.revision++;$('sharePickerCurrent').disabled=true;showCopy($('sharePickerError'),'请点击前往或按 Enter，确认共享目录。')};
  $('sharePickerPrevious').onclick=()=>browseSharePicker(sharePickerState.path,Math.max(0,sharePickerState.offset-200));$('sharePickerNext').onclick=()=>browseSharePicker(sharePickerState.path,sharePickerState.offset+200);
  const choose=paths=>{try{addSharedPaths(paths);$('shareAddPath').value='';$('sharePicker').close()}catch(e){showCopy($('sharePickerError'),e.message)}};
  $('sharePicker').addEventListener('close',()=>{sharePickerState.revision++});
  $('sharePickerCurrent').onclick=()=>choose([sharePickerState.path]);$('sharePickerSelected').onclick=()=>choose([...sharePickerState.selected]);$('sharePickerCancel').onclick=()=>$('sharePicker').close();
  $('shareAdd').onclick=()=>{try{const p=$('shareAddPath').value.trim();if(!p)return;const added=addSharedPaths([p]);showCopy($('shareError'),added?'':'这个目录已经添加，请直接修改列表中的设置');if(added)$('shareAddPath').value=''}catch(e){showCopy($('shareError'),e.message)}};
 $('sharingDialog').addEventListener('close',()=>{openRevision++;$('shareCode').value='';$('workspacePassword').value='';document.getElementById('openNetworkSettings')?.focus()});
 window.toolboxNetworkSettings={configure(value){access=value;local=Boolean(value)},open:openNetworkSettings};
})();
