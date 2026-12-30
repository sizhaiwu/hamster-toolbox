// One completion notice per executed plan. Store IDs only, never paths or task logs.
(() => {
  const el = id => document.getElementById(id);
  function statusCopy(message,values){
    const status=el('generalSettingsStatus');
    status.toggleAttribute('data-error',values?.error!=null);
    settingsCopy(status,message,values);
    status.scrollTop=0;
  }
  const storageKey = 'hamster.toolbox.task-notices.v1';
  const readKey='hamster.toolbox.task-badges-read.v1';
  let readTasks=new Set();
  let currentTaskKeys=new Set();
  try{const stored=JSON.parse(sessionStorage.getItem(readKey)||'[]');if(Array.isArray(stored))readTasks=new Set(stored.filter(id=>typeof id==='string').slice(-512));}catch{}
  const taskKeys=state=>[state?.TaskID&&'task:'+state.TaskID,state?.PlanID&&'plan:'+state.PlanID].filter(Boolean);
  const isTaskRead=state=>taskKeys(state).some(id=>readTasks.has(id));
  function markTaskRead(state){
    const keys=taskKeys(state);if(!keys.length||keys.every(id=>readTasks.has(id)))return;
    for(const id of keys)readTasks.add(id);
    const kept=[...readTasks].filter(id=>currentTaskKeys.has(id)),limit=Math.max(0,512-kept.length);
    const recent=[...readTasks].filter(id=>!currentTaskKeys.has(id));
    readTasks=new Set([...(limit?recent.slice(-limit):[]),...kept]);
    try{sessionStorage.setItem(readKey,JSON.stringify([...readTasks]));}catch{}
    window.dispatchEvent(new CustomEvent('toolbox-task-read'));
  }
  let newNavigation=false;
  try{newNavigation=performance.getEntriesByType?.('navigation')?.[0]?.type==='navigate';}catch{}
  let records = [];
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
    if (Array.isArray(stored)) records = stored.filter(r => typeof r?.id === 'string').slice(-512);
  } catch {}
  const defaultMediaPreview=window.hamsterDesktop?.mediaSettings?"desktop":"current";
  const cacheSettings=['ThumbnailCacheMB','SheetCacheMB','SheetDiskMB','MetadataDiskMB','CacheRetentionDays'];
  const prefs = {UILanguage:'zh-CN',UITheme:'light',UIAccent:'green',UIFont:'default',CloseDialogOnBackdrop:false,TaskPopup:true, TaskSound:true,BrowserAutoPlay:true,ListVideoPreview:'hover',ListVideoQuality:'auto',ListVideoSeconds:6,AutoHideMediaBars:true,BrowserMuted:false,RememberPlayback:false,RestoreTabs:false,TextOpenMode:'editor',ImagePreviewMode:defaultMediaPreview,VideoPreviewMode:defaultMediaPreview,FontScale:100,ThumbnailCacheMB:256,SheetCacheMB:16,SheetDiskMB:256,MetadataDiskMB:8,CacheRetentionDays:0};
  window.toolboxSettings=prefs;
  let generalAPI,refreshGeneralSettings;
  window.addEventListener('storage',event=>{if(event.key==='hamster.toolbox.general.refresh')refreshGeneralSettings?.().catch(()=>{})});
  let backdropPress=null,backdropReleased=false;
  function outsideDialog(dialog,event){const r=dialog.getBoundingClientRect();return event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom}
  document.addEventListener('pointerdown',event=>{
    backdropPress=null;backdropReleased=false;
    const dialog=event.target;
    if(initialized&&prefs.CloseDialogOnBackdrop&&event.button===0&&dialog instanceof HTMLDialogElement&&dialog.open&&outsideDialog(dialog,event))backdropPress={dialog,pointer:event.pointerId,x:event.clientX,y:event.clientY};
  },true);
  document.addEventListener('pointermove',event=>{if(backdropPress&&event.pointerId===backdropPress.pointer&&Math.hypot(event.clientX-backdropPress.x,event.clientY-backdropPress.y)>8){backdropPress=null;backdropReleased=false}},true);
  document.addEventListener('pointerup',event=>{backdropReleased=Boolean(backdropPress&&event.pointerId===backdropPress.pointer&&event.target===backdropPress.dialog&&outsideDialog(backdropPress.dialog,event))},true);
  document.addEventListener('pointercancel',()=>{backdropPress=null;backdropReleased=false},true);
  document.addEventListener('click',event=>{
    const pressed=backdropPress,ready=backdropReleased;backdropPress=null;backdropReleased=false;
    if(!initialized||!prefs.CloseDialogOnBackdrop||!pressed||!ready||event.target!==pressed.dialog||!pressed.dialog.open||!outsideDialog(pressed.dialog,event))return;
    event.preventDefault();event.stopPropagation();
    if(!pressed.dialog.dispatchEvent(new Event('cancel',{cancelable:true})))return;
    const cancel=pressed.dialog.querySelector('button[id*="close" i],button[id*="cancel" i]');
    if(cancel){if(!cancel.disabled)cancel.click()}else pressed.dialog.close('cancel');
  },true);
  let save, label = () => '工具箱任务', initialized = false, writes = Promise.resolve();
  let context, currentID = '', currentTask, previousFocus;
  const pending = new Map();
  function record(id) {
    let entry = records.find(r => r.id === id);
    if (!entry) { entry = {id}; records.push(entry); records = records.slice(-512); }
    return entry;
  }
  function persist() { try { sessionStorage.setItem(storageKey, JSON.stringify(records)); } catch {} }
  function unlockSound() {
    if (!initialized || !prefs.TaskSound) return;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (Audio && !context) context = new Audio();
      if (context?.state === 'suspended') context.resume().catch(() => {});
    } catch {}
  }
  document.addEventListener('pointerdown', unlockSound, {capture:true});
  document.addEventListener('keydown', unlockSound, {capture:true});
  async function chime() {
    try {
      if (!context || context.state !== 'running') return false;
      const start = context.currentTime;
      for (const [frequency, offset] of [[660,0],[880,0.18]]) {
        const oscillator = context.createOscillator(), gain = context.createGain();
        oscillator.type = 'sine'; oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, start + offset);
        gain.gain.linearRampToValueAtTime(0.12, start + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + offset + 0.28);
        oscillator.connect(gain); gain.connect(context.destination);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
        oscillator.start(start + offset); oscillator.stop(start + offset + 0.3);
      }
      return true;
    } catch { return false; }
  }
  function describe(state) {
    const count = key => Math.max(0, Number(state.Result?.[key]) || 0);
    const success = count('Success'), failed = count('Failed'), skipped = count('Skipped');
    let title = '任务完成', kind = 'success', icon = '✓';
    if (state.Status === 'cancelled') { title = '任务已取消'; kind = 'warning'; icon = '–'; }
    else if (state.Status === 'error' || failed && !success) { title = '任务失败'; kind = 'error'; icon = '!'; }
    else if (failed) { title = '任务完成，部分失败'; kind = 'warning'; icon = '!'; }
    else if (!success && skipped) { title = '任务结束，全部跳过'; kind = 'warning'; icon = '–'; }
    const lines=[['成功 {success} 项 · 跳过 {skipped} 项 · 失败 {failed} 项',{success,skipped,failed}]];
    if (state.Status === 'cancelled') lines.push(['已完成的处理结果会保留。']);
    if (failed || state.Status === 'error') lines.push(['请查看运行日志了解原因。']);
    if (state.Error) lines.push([state.Error]);
    return {title, kind, icon, lines};
  }
  function displayNext() {
    if (el('taskResultDialog').open || !pending.size) return;
    const [id, notice] = pending.entries().next().value;
    pending.delete(id);
    if (record(id).acknowledged) { displayNext(); return; }
    currentID = id;
    currentTask=notice.state;
    const result = describe(notice.state);
    el('taskResultDialog').dataset.kind = result.kind;
    settingsCopy(el('taskResultTitle'),result.title);
    el('taskResultIcon').textContent = result.icon;
    settingsCopy(el('taskResultTool'),label(notice.state.Tool));
    const message=el('taskResultMessage');message.replaceChildren();
    for(const [source,values] of result.lines){
      if(message.childElementCount)message.append('\n');
      const line=document.createElement('span');
      settingsCopy(line,source,values);
      message.append(line);
    }
    el('taskSoundStatus').hidden = !notice.soundBlocked;
    settingsCopy(el('taskSoundStatus'),'提示音未播放：请先点击页面或在通用设置中试听，并检查浏览器是否静音。');
    previousFocus = document.activeElement;
    el('taskResultDialog').showModal();
  }
  // A toolbox that has connected to the task feed takes precedence over
  // Explorer. The browser releases its lock even if the window crashes.
  const presence='hamster.toolbox.task-feed.v1',checking=new Set();
  let leaveFeed;
  function joinFeed(){
    if(leaveFeed||!navigator.locks?.request)return;
    const lifetime=new Promise(resolve=>{leaveFeed=resolve});
    navigator.locks.request(presence,{mode:'shared'},()=>lifetime).catch(()=>{});
  }
  window.addEventListener('pagehide',()=>{leaveFeed?.();leaveFeed=null});
  window.addEventListener('pageshow',()=>{if(observedSnapshot&&el('nav'))joinFeed()});
  function observeOne(state) {
    if (!initialized || !state.PlanID || !['finished','cancelled','error'].includes(state.Status)) return;
    const id = state.PlanID;const entry = record(id);
    if (entry.acknowledged || currentID === id || pending.has(id)) return;
    if(el('entries')&&navigator.locks?.query){
      if(checking.has(id))return;
      checking.add(id);
      navigator.locks.query().then(({held})=>{
        if(held.some(lock=>lock.name===presence)){
          entry.acknowledged=true;
          persist();
        }else notify(state,entry);
      },()=>notify(state,entry)).finally(()=>checking.delete(id));
      return;
    }
    notify(state,entry);
  }
  function notify(state,entry){
    const id=state.PlanID;
    const notice = {state, soundBlocked:false};
    if (prefs.TaskSound && !entry.sounded && !(window.hamsterDesktop&&document.hidden)) {
      entry.sounded = true;
      notice.soundBlocked = !context || context.state !== 'running';
      chime();
    }
    if (prefs.TaskPopup) { pending.set(id, notice); displayNext(); }
    else entry.acknowledged = true;
    persist();
  }
  let observedSnapshot=false;
  function observe(state) {
    currentTaskKeys=new Set([state,...(state.Tasks||[])].flatMap(taskKeys));
    const tasks=[state,...(state.Tasks||[]),...(state.Completed||[])];
    if(!observedSnapshot){
      for(const task of tasks) {
        if(['finished','cancelled','error'].includes(task.Status)){
          const existing=records.some(r=>r.id===task.PlanID);
          if(newNavigation||!existing){if(task.PlanID)record(task.PlanID).acknowledged=true;markTaskRead(task);}
        }else if(task.Status==='ready'&&(task.Total===0||task.Actionable===0))markTaskRead(task);
      }
      persist();
      observedSnapshot=true;
      if(el('nav'))joinFeed();
    }
    // Track active plans so a reload can still report a task that finishes
    // while this page is reconnecting, without replaying old results in new tabs.
    let watchingChanged=false;
    for(const task of tasks)if(task.Status==='running'&&task.PlanID&&!record(task.PlanID).watching){record(task.PlanID).watching=true;watchingChanged=true;}
    if(watchingChanged)persist();
    for(const task of state.Completed||[])observeOne(task);
    for(const task of state.Tasks||[])observeOne(task);
    observeOne(state);
  }
  el('taskResultClose').onclick = () => el('taskResultDialog').close();
  el('taskResultDialog').addEventListener('close', () => {
    if (currentID) record(currentID).acknowledged = true;
    markTaskRead(currentTask);currentTask=null;
    currentID = ''; persist(); previousFocus?.focus(); displayNext();
  });
  let startupRevision=0,startupBusy=false,startupEnabled=false;
  function settingsCopy(node,message,values={}){
    if(window.hamsterPresentation)window.hamsterPresentation.setText(node,message,values);
    else node.textContent=message.replace(/\{([a-z]+)\}/g,(token,key)=>Object.hasOwn(values,key)?values[key]:token);
  }
  function startupStatus(messages,values={}){
    const status=el('autostartStatus');status.replaceChildren();
    for(const message of messages){
      if(!message)continue;
      if(status.childElementCount)status.append(' ');
      const text=document.createElement('span');
      settingsCopy(text,message,values);
      status.append(text);
    }
  }
  function showStartup(state,saved=false){
    startupEnabled=Boolean(state.Enabled);el('AutoStartEnabled').checked=startupEnabled;
    el('autostartOption').hidden=!state.Supported;el('AutoStartEnabled').disabled=startupBusy||!state.Supported||!state.CanEnable&&!startupEnabled;
    const message=state.Message||(saved?'':'仅当前用户登录后在系统托盘运行。');
    startupStatus(saved?[state.Enabled?'已开启。':'已关闭。',message]:[message]);
  }
  async function refreshStartup(){
    if(startupBusy)return;const revision=++startupRevision;el('AutoStartEnabled').disabled=true;startupStatus(['正在读取自启状态…']);
    try{if(!generalAPI)throw Error('请从本机工具箱打开设置');const state=await generalAPI('autostart');if(revision===startupRevision&&el('generalSettingsDialog').open)showStartup(state)}
    catch(error){if(revision===startupRevision&&el('generalSettingsDialog').open){el('AutoStartEnabled').disabled=true;startupStatus(['读取失败：{error}'],{error:error.message})}}
  }
  el('AutoStartEnabled').onchange=async()=>{
    if(startupBusy)return;const enabled=el('AutoStartEnabled').checked,revision=++startupRevision;startupBusy=true;el('AutoStartEnabled').disabled=true;startupStatus(['正在保存自启设置…']);
    try{const state=await generalAPI('autostart',{Enabled:enabled});startupBusy=false;if(revision===startupRevision&&el('generalSettingsDialog').open)showStartup(state,true)}
    catch(error){startupBusy=false;if(revision===startupRevision&&el('generalSettingsDialog').open){el('AutoStartEnabled').checked=startupEnabled;el('AutoStartEnabled').disabled=false;startupStatus(['保存失败：{error}'],{error:error.message})}}
    finally{startupBusy=false;if(revision!==startupRevision&&el('generalSettingsDialog').open&&el('generalTabStartup').getAttribute('aria-selected')==='true')refreshStartup()}
  };
  let desktopRevision=0,desktopRequestBusy=false,desktopState={};
  function showDesktop(state){
    desktopState=state;el('desktopClientSettings').hidden=!state.Supported;
    el('DesktopLaunchMode').value=state.Mode||'desktop';el('DesktopLaunchMode').disabled=desktopRequestBusy||!state.Supported;
    el('DesktopLaunchMode').querySelector('[value=desktop]').disabled=!state.Installed;
    el('desktopClientOpen').disabled=desktopRequestBusy||!state.Installed;el('desktopClientBrowser').disabled=desktopRequestBusy;
    settingsCopy(el('desktopClientInfo'),'内置桌面界面 · 版本 {version}',{version:state.Version||''});
    settingsCopy(el('desktopClientStatus'),state.Message||'');
  }
  async function refreshDesktop(){const revision=++desktopRevision;try{const state=await generalAPI('desktop-client',{Action:'status'});if(revision===desktopRevision)showDesktop(state)}catch(error){if(revision===desktopRevision){el('desktopClientSettings').hidden=true;settingsCopy(el('desktopClientStatus'),error.message)}}}
  async function desktopAction(action,extra={}){if(desktopRequestBusy)return;desktopRequestBusy=true;showDesktop(desktopState);const revision=++desktopRevision;try{const state=await generalAPI('desktop-client',{Action:action,...extra});if(revision===desktopRevision){desktopRequestBusy=false;showDesktop(state)}}catch(error){if(revision===desktopRevision){desktopRequestBusy=false;showDesktop(desktopState);settingsCopy(el('desktopClientStatus'),error.message)}}finally{desktopRequestBusy=false;if(revision!==desktopRevision&&el('generalSettingsDialog').open&&el('generalTabWindow').getAttribute('aria-selected')==='true')refreshDesktop()}}
  el('desktopClientOpen').onclick=()=>desktopAction('open');el('desktopClientBrowser').onclick=()=>desktopAction('browser');el('DesktopLaunchMode').onchange=()=>desktopAction('mode',{Mode:el('DesktopLaunchMode').value});
  let updateRevision=0,updateTimer,lastApplicationUpdate,routeEdited=false;
  function stopUpdateStatus(){updateRevision++;clearTimeout(updateTimer)}
  function applicationUpdateStatus(message,prefix='',values){
    const status=el('applicationUpdateStatus'),copy=document.createElement('span');
    settingsCopy(copy,message,values);status.replaceChildren(prefix,copy);
  }
  function renderApplicationUpdate(state){
    lastApplicationUpdate=state;
    const mode=el('applicationUpdateMode'),download=el('applicationUpdateDownload'),install=el('applicationUpdateInstall'),progress=el('applicationUpdateProgress');
    mode.value=state.Mode||'notify';mode.disabled=!state.Supported;
    el('updateIdleHint').hidden=mode.value!=='idle';
    el('updateChannel').value=state.Channel||'stable';
    el('updateMetered').checked=!state.AllowMetered;
    if(!routeEdited)el('updateRoute').value=state.Route||'';
    for(const id of ['updateMetered','updateChannel','updateSaveRoute','updateRoute'])el(id).disabled=!state.Supported||!!state.Busy;
    el('updateCurrentVersion').textContent=state.Current?'v'+state.Current+(state.CurrentRevision?' · '+state.CurrentRevision:''):'';
    settingsCopy(el('updateLastChecked'),state.Checked?'上次检查 {time}':'',{time:new Date(state.Checked*1000).toLocaleString()});
    el('updateNotes').hidden=!state.Notes;
    el('updateNotesText').textContent=state.Notes||'';
    const schedule=el('updateSchedule'),desktop=!!window.hamsterDesktop?.installUpdate;
    schedule.hidden=!desktop||!state.Ready||(!state.Scheduled&&state.CanInstall!==false);
    settingsCopy(schedule,state.Scheduled?'取消预约':'任务结束后安装并重启');
    el('applicationUpdateCheck').disabled=state.Busy===true;
    download.hidden=!(state.Supported&&!state.Busy&&(!state.Ready&&state.State==='available'||state.State==='error')&&state.Version);
    install.hidden=!(state.Ready&&!state.Busy)||!schedule.hidden;
    settingsCopy(install,window.hamsterDesktop?.installUpdate?'安装并重启':'打开桌面端安装');
    progress.hidden=!(state.State==='downloading'&&state.Size>0);
    if(!progress.hidden){progress.max=state.Size;progress.value=state.Received||0}
    const release=state.Version?'v'+state.Version+(state.Size>0?' · '+(state.Size/1048576).toFixed(1)+' MiB':'')+' · ':'';
    applicationUpdateStatus(state.Message||'',release);
    const detail=el('updateDetail');detail.replaceChildren();
    function line(message,values){const child=document.createElement('div');settingsCopy(child,message,values);detail.append(child)}
    if(state.Scheduled)line('已预约，等待任务结束并保存编辑内容。');
    if(state.Revision&&state.Version)line(state.Revision);
    if(!progress.hidden)line(Math.floor(100*state.Received/state.Size)+'% · '+(state.Received/1048576).toFixed(1)+' MiB');
    if(state.RetryAt)line('下次重试 {time}',{time:new Date(state.RetryAt*1000).toLocaleTimeString()});
    if(state.Fallback)line('已回退到 GitHub 直连');
  }
  async function refreshApplicationUpdate(action='status',mode){
    const revision=++updateRevision;
    clearTimeout(updateTimer);
    try{
      if(!generalAPI)throw Error('请从本机工具箱打开设置');
      if(action==='check'&&lastApplicationUpdate?.Supported===false){
        const version=await generalAPI('version-update',{Force:true});
        if(revision===updateRevision)applicationUpdateStatus(version.Message||'');
        return;
      }
      const payload=action==='preferences'?{Action:action,Channel:el('updateChannel').value,Route:mode==='save'?el('updateRoute').value.trim():lastApplicationUpdate?.Route||'',AllowMetered:!el('updateMetered').checked}:mode?{Action:action,Mode:mode}:{Action:action};
      const state=await generalAPI('application-update',payload);
      if(action==='preferences'&&mode==='save'&&el('updateRoute').value.trim()===payload.Route)routeEdited=false;
      if(revision!==updateRevision)return;
      renderApplicationUpdate(state);
      if((state.Busy||state.Ready||state.RetryAt)&&el('generalSettingsDialog').open&&!el('generalUpdate').hidden)updateTimer=setTimeout(()=>refreshApplicationUpdate(),state.Busy?1200:3000);
    }catch(error){
      if(revision!==updateRevision)return;
      applicationUpdateStatus(error.message);
      if(action==='mode'||action==='preferences'){const message=error.message;await refreshApplicationUpdate();if(revision+1===updateRevision)applicationUpdateStatus('保存失败：{error}','',{error:message})}
    }
  }
  if(el('generalTabUpdate')){
    el('updateChannel').onchange=el('updateMetered').onchange=()=>refreshApplicationUpdate('preferences');
    el('updateRoute').oninput=()=>{routeEdited=true};
    el('updateSaveRoute').onclick=()=>refreshApplicationUpdate('preferences','save');
    el('updateSchedule').onclick=()=>refreshApplicationUpdate(lastApplicationUpdate?.Scheduled?'cancel-schedule':'schedule');
    el('applicationUpdateMode').onchange=()=>refreshApplicationUpdate('mode',el('applicationUpdateMode').value);
    el('applicationUpdateCheck').onclick=()=>refreshApplicationUpdate('check');
    el('applicationUpdateDownload').onclick=()=>refreshApplicationUpdate('download');
    el('applicationUpdateInstall').onclick=async()=>{
      const button=el('applicationUpdateInstall');button.disabled=true;
      try{
        if(window.hamsterDesktop?.installUpdate)await window.hamsterDesktop.installUpdate();
        else await generalAPI('desktop-client',{Action:'open'});
      }catch(error){applicationUpdateStatus(error.message)}finally{button.disabled=false}
    };
  }
  const generalTabList=el('generalTabStartup').parentElement;
  const generalTabs=[...generalTabList.querySelectorAll('[role=tab]')];
  const narrowSettings=window.matchMedia?.('(max-width: 480px)');
  function syncGeneralTabOrientation(){generalTabList.setAttribute('aria-orientation',narrowSettings?.matches?'horizontal':'vertical')}
  syncGeneralTabOrientation();
  narrowSettings?.addEventListener?.('change',syncGeneralTabOrientation);
  function selectGeneralTab(tab){
    const panel=el(tab.getAttribute('aria-controls'));
    if(tab.hidden||!panel.hidden)return;
    for(const button of generalTabs){
      const active=button===tab;
      button.setAttribute('aria-selected',String(active));
      button.tabIndex=active?0:-1;
      el(button.getAttribute('aria-controls')).hidden=!active;
    }
    statusCopy('');
    el('generalSettingsContent').scrollTop=0;
    if(narrowSettings?.matches)tab.scrollIntoView?.({block:'nearest',inline:'nearest'});
    if(panel.id==='generalPerformance')refreshCacheInfo();
    if(panel.id==='generalStartup')refreshStartup();
    if(panel.id==='generalWindow')refreshDesktop();
    if(panel.id==='generalUpdate')refreshApplicationUpdate();else stopUpdateStatus();
  }
  function openLinkedSettings(){if(!initialized||location.hash!=='#settings')return;const u=new URL(location.href);u.hash='';history.replaceState(history.state,'',u.href);el('openGeneralSettings').click();selectGeneralTab(el('generalTabStartup'))}
  window.addEventListener('hashchange',openLinkedSettings);
  el('openNetworkSettings').onclick=async()=>{try{await window.toolboxNetworkSettings.open()}catch(error){statusCopy('打开共享设置失败：{error}',{error:error.message})}};
  for(const tab of generalTabs){
    tab.onclick=()=>selectGeneralTab(tab);
    tab.onkeydown=event=>{
      const vertical=generalTabList.getAttribute('aria-orientation')==='vertical';
      const visible=generalTabs.filter(button=>!button.hidden),index=visible.indexOf(tab);
      let next;
      if(event.key===(vertical?'ArrowDown':'ArrowRight'))next=(index+1)%visible.length;
      if(event.key===(vertical?'ArrowUp':'ArrowLeft'))next=(index+visible.length-1)%visible.length;
      if(event.key==='Home')next=0;
      if(event.key==='End')next=visible.length-1;
      if(next===undefined)return;
      event.preventDefault();
      selectGeneralTab(visible[next]);
      visible[next].focus();
    };
  }
  el('openGeneralSettings').onclick = () => {
    statusCopy('');
    el('generalSettingsDialog').showModal();
    if(el('generalSettingsDialog').hasAttribute('data-layout-only'))return;
    if(!el('generalPerformance').hidden)refreshCacheInfo();
    if(el('generalTabStartup').getAttribute('aria-selected')==='true')refreshStartup();
    if(el('generalTabWindow').getAttribute('aria-selected')==='true')refreshDesktop();
    if(el('generalTabUpdate')?.getAttribute('aria-selected')==='true')refreshApplicationUpdate();
  };
  el('closeGeneralSettings').onclick = () => el('generalSettingsDialog').close();
  el('generalSettingsDialog').addEventListener('close', () => {startupRevision++;desktopRevision++;stopUpdateStatus();el('openGeneralSettings').focus()});
  for(const key of ['ImagePreviewMode','VideoPreviewMode'])el(key).querySelector('[value=desktop]').disabled=!window.hamsterDesktop?.mediaSettings;
  // Keep an invalid draft editable. In particular, an empty number field
  // must never turn into a saved zero (which disables the cache).
  const numberInputs=Object.keys(prefs).map(el).filter(input=>input.type==='number');
  function validateNumber(input){
    const valid=Number.isInteger(input.valueAsNumber)&&input.validity.valid;
    const error=el(input.id+'Error');
    if(valid){
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
      error.hidden=true;
    }else{
      input.setAttribute('aria-invalid','true');
      input.setAttribute('aria-describedby',error.id);
      error.hidden=false;
      settingsCopy(error,'请输入 {min}–{max} 之间的整数',{min:input.min,max:input.max});
    }
    return valid;
  }
  function resetNumberDrafts(){
    for(const input of numberInputs)if(input.hasAttribute('aria-invalid')){
      input.value=prefs[input.id];
      validateNumber(input);
    }
  }
  for(const input of numberInputs){
    const error=document.createElement('span');
    error.id=input.id+'Error';error.className='settings-input-error';error.hidden=true;
    error.setAttribute('role','alert');
    input.closest('label').querySelector('.settings-copy small').before(error);
    const range=input.closest('.cache-limit')?.querySelector('small');
    if(range)range.textContent=input.min+'–'+input.max+' MB';
    input.addEventListener('input',()=>{
      statusCopy('');
      validateNumber(input);
    });
  }
  el('generalSettingsDialog').addEventListener('close',resetNumberDrafts);
  for (const key of Object.keys(prefs)) el(key).onchange = () => {
    const input=el(key);
    if(input.type==='number'&&!validateNumber(input))return;
    const value = input.type==='checkbox'?input.checked:input.type==='number'?input.valueAsNumber:key==='FontScale'||key==='CacheRetentionDays'?Number(input.value):input.value;
    statusCopy('正在保存…');
    input.disabled = true;
    writes = writes.catch(() => {}).then(async () => {
      try {
        await save({[key]:value}); prefs[key] = value; applyGeneralStyle();try{localStorage.setItem('hamster.toolbox.general.refresh',String(Date.now()))}catch{}if(typeof persistTabs==='function')persistTabs();
        statusCopy('已自动保存');
        if(cacheSettings.includes(key))refreshCacheInfo();
      } catch (error) {
        if(input.type==='checkbox')input.checked=prefs[key];else input.value=prefs[key];
        statusCopy('保存失败：{error}',{error:error.message});
      } finally { input.disabled = false; }
    });
  };
  el('testTaskSound').onclick = async () => {
    // A deliberate preview remains available even when automatic sound is disabled.
    const enabled = prefs.TaskSound; prefs.TaskSound = true; unlockSound(); prefs.TaskSound = enabled;
    try { if (context?.state === 'suspended') await context.resume(); } catch {}
    statusCopy(await chime() ? '已播放提示音；没有听到时，请检查系统音量和浏览器静音设置。' : '浏览器暂时无法播放声音，请检查声音权限。');
  };
  let listVideoMode,listVideoSeconds,listVideoQuality;
  function applyGeneralStyle(){
    if(listVideoMode!==prefs.ListVideoPreview||listVideoSeconds!==prefs.ListVideoSeconds||listVideoQuality!==prefs.ListVideoQuality){
      listVideoQuality=prefs.ListVideoQuality;
      el('listVideoQualityRow').hidden=prefs.ListVideoPreview!=='auto';
      listVideoSeconds=prefs.ListVideoSeconds;
      el('listVideoSecondsRow').hidden=prefs.ListVideoPreview==='off';
      listVideoMode=prefs.ListVideoPreview;
      window.dispatchEvent(new Event('toolbox-list-video-preview'));
    }
    document.documentElement.classList.toggle('viewer-bars-pinned',prefs.AutoHideMediaBars===false);
    document.body.dataset.fontScale=String(prefs.FontScale||100);
    document.documentElement.style.setProperty('--user-font-scale',String((prefs.FontScale||100)/100));
    window.hamsterPresentation?.apply({language:prefs.UILanguage,theme:prefs.UITheme,accent:prefs.UIAccent,font:prefs.UIFont,fontScale:prefs.FontScale||100});
  }
  const cacheNames={thumbnails:'缩略图缓存',sheets:'自动预览帧',hover:'悬停短片',images:'图片预览',segments:'视频分段',metadata:'媒体信息'};
  let cacheRevision=0,folderRevision=0,cacheRoot='',parentPath='';
  function cacheSize(bytes){
    if(bytes<1024)return bytes+' B';
    const unit=bytes<1048576?1:bytes<1073741824?2:3;
    return Number((bytes/1024**unit).toFixed(2))+' '+['B','KiB','MiB','GiB'][unit];
  }
  function describeCache(node,item){
    const size=item.Bytes<0?'':cacheSize(item.Bytes)+(item.Limit?' / '+cacheSize(item.Limit):'')+' · ';
    const count=document.createElement('span');
    settingsCopy(count,'{count} 项',{count:item.Count.toLocaleString()});
    node.replaceChildren(size,count);
  }
  function showCache(data){
    if(!data?.Disk||!Array.isArray(data.Memory))return;
    cacheRoot=data.Root||'';
    el('cacheDirectory').textContent=el('cacheDirectory').title=data.Directory||cacheRoot||'—';
    el('cacheError').textContent=data.Error||'';
    el('cacheDiskTotal').textContent=cacheSize(data.Disk.Bytes+data.DiskSheets.Bytes+data.DiskMetadata.Bytes);
    el('cacheLowSpace').hidden=!data.LowSpace;
    el('cacheLocalActions').hidden=el('pruneCacheRow').hidden=!data.Local;
    const {Memory,Disk,Generated}=data.PreviewStats,total=Memory+Disk+Generated;
    el('previewHitRate').textContent=total?Math.round(100*(Memory+Disk)/total)+'%':'—';
    settingsCopy(el('previewCacheBreakdown'),'本次运行 · 内存命中 {memory} · 磁盘命中 {disk} · 新生成 {generated}',{memory:Memory,disk:Disk,generated:Generated});
    for(const [id,item] of [['cacheDisk',data.Disk],['cacheSheet',data.DiskSheets],['cacheMeta',data.DiskMetadata]]){
      describeCache(el(id+'Usage'),item);
      const meter=el(id+'Meter');
      meter.hidden=!item.Limit;
      meter.max=item.Limit||1;meter.value=item.Bytes;
    }
    el('cacheMemoryUsage').textContent=cacheSize(data.Memory.reduce((total,item)=>total+Math.max(0,item.Bytes),0));
    const categories=el('cacheCategories');
    categories.replaceChildren(...data.Memory.map(item=>{
      const row=document.createElement('div'),copy=document.createElement('div'),title=document.createElement('span');
      const usage=document.createElement('small'),clear=document.createElement('button');
      row.className='settings-row';copy.className='settings-copy';
      settingsCopy(title,cacheNames[item.Kind]||item.Kind);describeCache(usage,item);
      clear.type='button';clear.dataset.clearCache=item.Kind;clear.disabled=!item.Count;
      settingsCopy(clear,'清理');
      copy.append(title,usage);row.append(copy,clear);
      return row;
    }));
  }
  async function refreshCacheInfo(refresh=false){
    if(!generalAPI)return;
    const revision=++cacheRevision;
    try{
      const info=await generalAPI('cache-info',{Refresh:refresh});
      if(revision===cacheRevision)showCache(info);
    }catch(error){if(revision===cacheRevision)el('cacheError').textContent=error.message}
  }
  async function clearCache(button,kind){
    button.disabled=true;
    try{
      if(!generalAPI){statusCopy('请从资源管理器打开设置后清理');return}
      await generalAPI('cache-clear',kind?{Kind:kind}:{});
      if(!kind||['all','memory','thumbnails'].includes(kind))window.dispatchEvent(new Event('toolbox-thumbnail-cache-cleared'));
      statusCopy(kind?'缓存已清理':'缩略图缓存已清空');
      await refreshCacheInfo();
    }catch(error){
      statusCopy('清理缓存失败：{error}',{error:error.message});
    }finally{button.disabled=false}
  }
  el('clearThumbnailCache').onclick=()=>clearCache(el('clearThumbnailCache'),'');
  el('refreshCacheInfo').onclick=()=>refreshCacheInfo(true);
  el('openCacheFolder').onclick=async()=>{
    try{await generalAPI('cache-open')}catch(error){el('cacheError').textContent=error.message}
  };
  el('pruneCache').onclick=async()=>{
    const button=el('pruneCache');
    button.disabled=true;
    statusCopy('正在检查缓存…');
    try{
      const result=await generalAPI('cache-prune');
      statusCopy('已清理 {count} 项失效缓存',{count:result.Removed});
      await refreshCacheInfo();
    }catch(error){statusCopy('清理缓存失败：{error}',{error:error.message})}
    finally{button.disabled=false}
  };
  el('generalPerformance').addEventListener('click',event=>{
    const button=event.target.closest('[data-clear-cache]');
    if(button&&!button.disabled)clearCache(button,button.dataset.clearCache);
  });
  function editCacheFolder(open){
    folderRevision++;
    el('cacheFolderEditor').hidden=!open;
    el('changeCacheFolder').setAttribute('aria-expanded',String(open));
    el('cacheFolders').hidden=true;
    el('cacheFolderUp').disabled=true;
    el('restoreCacheFolder').disabled=!cacheRoot;
    if(open){
      el('cacheParent').value=cacheRoot;
      el('cacheParent').focus();
      el('cacheParent').select();
    }
  }
  async function browseCacheFolder(path){
    const revision=++folderRevision;
    try{
      const data=await generalAPI('browse',{Path:path,Kind:'directory'});
      if(revision!==folderRevision)return;
      el('cacheError').textContent='';
      parentPath=data.Parent===data.Path?'':data.Parent;
      el('cacheParent').value=data.Path;
      el('cacheFolderUp').disabled=!data.Path;
      const folders=el('cacheFolders');
      folders.replaceChildren(...data.Dirs.map(dir=>{
        const button=document.createElement('button');
        button.type='button';button.textContent=data.Path?dir.slice(data.Path.length).replace(/^[\\/]/,''):dir;
        button.title=dir;button.onclick=()=>browseCacheFolder(dir);
        return button;
      }));
      folders.hidden=!data.Dirs.length;
      folders.scrollTop=0;
    }catch(error){if(revision===folderRevision)el('cacheError').textContent=error.message}
  }
  async function applyCacheFolder(root){
    if(root===''){el('cacheParent').focus();return}
    const apply=el('applyCacheFolder'),restore=el('restoreCacheFolder');
    apply.disabled=restore.disabled=true;
    try{
      const info=await generalAPI('cache-location',{Root:root||''});
      cacheRevision++;
      showCache(info);editCacheFolder(false);statusCopy('已自动保存');
    }catch(error){el('cacheError').textContent=error.message}
    finally{apply.disabled=false;restore.disabled=!cacheRoot}
  }
  el('changeCacheFolder').onclick=()=>editCacheFolder(el('cacheFolderEditor').hidden);
  el('cancelCacheFolder').onclick=()=>editCacheFolder(false);
  el('browseCacheParent').onclick=()=>browseCacheFolder(el('cacheParent').value.trim());
  el('cacheParent').oninput=()=>{folderRevision++;el('cacheFolders').hidden=true;el('cacheFolderUp').disabled=true};
  el('cacheParent').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();el('browseCacheParent').click()}};
  el('cacheFolderUp').onclick=()=>browseCacheFolder(parentPath);
  el('applyCacheFolder').onclick=()=>applyCacheFolder(el('cacheParent').value.trim());
  el('restoreCacheFolder').onclick=()=>applyCacheFolder(null);
  window.toolboxFeedback = {
    listVideoMode:()=>listVideoMode,
    init(settings, persistSettings, toolLabel,requestAPI) {
      if(requestAPI){generalAPI=requestAPI;refreshGeneralSettings=async()=>window.toolboxFeedback.init(await requestAPI('settings'),persistSettings,toolLabel,requestAPI);window.toolboxNetworkSettings?.configure({read:()=>requestAPI('sharing-status'),save:body=>requestAPI('sharing-save',body),security:body=>requestAPI('workspace-security',body),list:body=>requestAPI('sharing-folders',body)});}
      resetNumberDrafts();
      for(const key of Object.keys(prefs)){if(key==='TextOpenMode')prefs[key]=settings[key]==='system'?'system':'editor';else if(key==='ImagePreviewMode'||key==='VideoPreviewMode')prefs[key]=['current','floating','desktop','mpv','system'].includes(settings[key])?settings[key]:defaultMediaPreview;else if(settings[key]!=null && settings[key]!=='' && settings[key]!==0 || settings[key]===false || (cacheSettings.includes(key))&&settings[key]===0)prefs[key]=settings[key];if(el(key).type==='checkbox')el(key).checked=prefs[key];else el(key).value=prefs[key];}applyGeneralStyle();
      save = persistSettings; label = toolLabel; initialized = true;
      openLinkedSettings();
    },
    async connect(toolboxURL,{observeTasks=true}={}){
      const session=new URL(toolboxURL,location.href).searchParams.get('session');
      const request=async(path,data={})=>{const response=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':session},body:JSON.stringify(data)});if(!response.ok)throw Error((await response.text()).trim());return response.json()};
      generalAPI=async route=>{const response=await fetch('/files/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Hamster-Browser':'1'},body:'{}'});if(!response.ok)throw Error((await response.text()).trim());return response.json()};
      const settings=await request('settings');window.toolboxFeedback.init(settings,change=>request('ui-settings',change),id=>({format:'目录统计命名',rename:'批量重命名',number:'目录批量编号',describe:'媒体信息命名',exif:'清理元数据',pdf:'PDF 图册索引',image:'压缩图片',video:'压缩视频',thumbnail:'视频缩略图',archive:'打包资源',extract:'解压资源'})[id]||'工具箱任务',request);
      generalAPI=request;el('openGeneralSettings').hidden=false;
      if(window.toolboxVersion)request('info').then(info=>window.toolboxVersion.init(info,request)).catch(()=>{});
      if(observeTasks){const poll=async()=>{if(window.toolboxDesktopBackgroundSaving&&Date.now()-(poll.checked||0)<10000)return;poll.checked=Date.now();try{observe(await request('state',{Summary:true}));}catch{}};await poll();setInterval(poll,1500)}
    },
    observe,isTaskRead,markTaskRead
  };
})();
