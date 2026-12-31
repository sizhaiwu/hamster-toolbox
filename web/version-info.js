// Shared by the toolbox and the owner's Explorer; guests have no version API.
(() => {
  const $=id=>document.getElementById(id),entry=$('openVersionInfo');
  if(!entry)return;
  const releases='https://github.com/sizhaiwu/hamster-toolbox/releases';
  const dialog=document.createElement('dialog');dialog.id='versionInfoDialog';dialog.setAttribute('aria-labelledby','versionInfoTitle');
  dialog.innerHTML='<div class="version-heading"><h2 id="versionInfoTitle" data-ui-copy>关于与更新</h2><button id="closeVersionInfo" type="button" data-ui-copy>关闭</button></div><dl class="version-facts"><div><dt data-ui-copy>当前版本</dt><dd id="versionCurrent"></dd></div><div id="versionBuildRow" hidden><dt data-ui-copy>构建时间</dt><dd id="versionBuild"></dd></div><div><dt data-ui-copy>最新正式版</dt><dd id="versionLatest">尚未检查</dd></div></dl><p id="versionCheckStatus" role="status"></p><p class="version-note" data-ui-copy>仅检查版本，不会自动下载或替换文件。更新前请完成任务并退出工具箱。</p><div class="version-actions"><button id="checkVersionUpdate" class="primary" type="button" data-ui-copy>检查更新</button><a id="versionReleaseLink" href="'+releases+'" target="_blank" rel="noopener noreferrer" data-ui-copy>打开发布页 ↗</a></div>';
  document.body.append(dialog);
  let api,busy=false,initialized=false;
  const interpolate=(message,values={})=>message.replace(/\{([a-z]+)\}/g,(token,key)=>Object.hasOwn(values,key)?values[key]:token);
  function copy(node,message,values){
    if(window.hamsterPresentation)window.hamsterPresentation.setText(node,message,values);
    else node.textContent=interpolate(message,values);
  }
  function versionText(info){
    if(!info||info==='dev')return ['开发版',{}];
    const version=info.replace(/^[vV]/,'');
    return [version.split('+')[0].includes('-')?'v{version}（开发版）':'v{version}',{version}];
  }
  function render(state){
    if(state.Latest)copy($('versionLatest'),'{version}',{version:state.Latest});
    else copy($('versionLatest'),({unpublished:'暂无正式版',unavailable:'检查失败'})[state.State]||'暂未获取');
    copy($('versionCheckStatus'),state.Message||'暂时无法获取版本信息，请打开发布页查看。');
    $('versionInfoDialog').dataset.state=state.State||'unavailable';
    $('versionBadge').hidden=!state.Available;copy($('versionBadge'),state.Available?'有新版':'');
    const tooltip=state.Available?'发现 {version}，点击查看更新':'查看当前版本、最新正式版与更新入口';
    const values={version:state.Latest};
    if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(entry,'title',tooltip,values);
    else entry.title=interpolate(tooltip,values);
    $('versionReleaseLink').href=releases;
  }
  async function check(force=false){
    if(busy||!api)return;busy=true;$('checkVersionUpdate').disabled=true;copy($('versionCheckStatus'),'正在检查 GitHub 正式版本…');
    try{render(await api('version-update',{Force:force}))}
    catch{render({State:'unavailable',Message:'暂时无法检查更新，请检查网络或打开发布页查看。'})}
    finally{busy=false;$('checkVersionUpdate').disabled=false}
  }
  entry.onclick=()=>{
    if(window.hamsterDesktop?.installUpdate&&window.toolboxFeedback?.openUpdateSettings?.())return;
    dialog.showModal();
  };$('closeVersionInfo').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>entry.focus());$('checkVersionUpdate').onclick=()=>check(true);
  copy($('versionLatest'),'尚未检查');
  window.toolboxVersion={init(info,request){
    if(initialized)return;initialized=true;api=request;
    const [message,values]=versionText(info.Version);
    copy($('versionCurrent'),message,values);copy($('appVersion')||$('sidebarVersion'),message,values);
    const built=info.BuildTime&&info.BuildTime!=='unknown'?info.BuildTime:'';
    $('versionBuildRow').hidden=!built;$('versionBuild').textContent=built;
    entry.hidden=false;const links=entry.closest('[data-version-links]');if(links)links.hidden=false;check();
  }};
})();
