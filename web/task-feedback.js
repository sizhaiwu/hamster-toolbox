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
  function openUpdateSettings(notes=false){
    if(!generalAPI||!el('generalTabUpdate')||el('generalSettingsDialog').hasAttribute('data-layout-only'))return false;
    if(!el('generalSettingsDialog').open)el('openGeneralSettings').click();
    selectGeneralTab(el('generalTabUpdate'));
    if(notes)el('updateNotes').open=true;
    return true;
  }
  function connectUpdateReminder(){
    const desktop=window.hamsterDesktop,card=el('updateReminder');
    if(!desktop?.registerUpdateHost||!card||window!==window.top)return;
    const action=el('updateReminderAction'),later=el('updateReminderLater');
    let id='',pending=false,rendered='';
    function hide(){
      card.hidden=true;
      rendered='';
    }
    function render(state){
      if(!id||state.PromptID!==id||document.hidden||document.fullscreenElement||document.querySelector('dialog:modal')){
        hide();return;
      }
      const blocked=!state.CanInstall||window.hamsterUpdateBlocker?.()||window.hamsterRemoteLogoutBlocker?.();
      const next=!state.Ready?'download':blocked?'schedule':'install';
      // Keep clear of the Explorer file-operation card and its pause/cancel buttons.
      const feedback=el('explorerFeedback')?.getBoundingClientRect();
      const bottom=feedback?.height?Math.max(16,innerHeight-feedback.top+10):16;
      card.style.bottom=bottom+'px';
      card.style.maxHeight=Math.max(0,innerHeight-bottom-16)+'px';
      if(rendered===id+next)return;
      rendered=id+next;
      settingsCopy(el('updateReminderTitle'),state.Ready?'v{version} 已下载，等待安装':'发现新版本 v{version}',{version:state.Version});
      action.dataset.operation=next;
      settingsCopy(action,{install:'安装并重启',schedule:'任务结束后安装并重启',download:'下载安装包'}[next]);
      card.hidden=false;
    }
    desktop.onCommand(async command=>{
      if(command.action!=='update-prompt')return;
      if(command.id!==id){id=command.id;hide()}
      if(!id||pending||!generalAPI||document.hidden||document.fullscreenElement||document.querySelector('dialog:modal'))return;
      pending=true;
      try{render(await generalAPI('application-update',{Action:'status'}))}
      catch{hide()}finally{pending=false}
    });
    el('updateReminderNotes').onclick=()=>openUpdateSettings(true);
    later.onclick=async()=>{
      const current=id;
      if(!current)return;
      hide();
      try{await desktop.deferUpdate(current)}catch{openUpdateSettings()}
    };
    action.onclick=async()=>{
      const current=id,operation=action.dataset.operation;
      if(!current||action.disabled)return;
      action.disabled=later.disabled=true;
      try{
        // Never turn an install click into consent to restart later, or vice versa.
        const state=await generalAPI('application-update',{Action:'status'});
        render(state);
        if(card.hidden||current!==id||operation!==action.dataset.operation)return;
        if(operation==='install'){await desktop.installUpdate();return}
        const result=await generalAPI('application-update',{Action:operation,PromptID:current});
        hide();
        openUpdateSettings();
        renderApplicationUpdate(result);
      }catch(error){
        openUpdateSettings();
        applicationUpdateStatus(error.message);
      }finally{action.disabled=later.disabled=false}
    };
    desktop.registerUpdateHost().catch(()=>{});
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
  // Global defaults and per-video overrides use the same validated choices.
  window.buildCaptionFields=function(host,fields,view,change){
    const locale=document.documentElement.lang||'zh-CN';
    const names=typeof Intl.DisplayNames==='function'?new Intl.DisplayNames(locale,{type:'language'}):null;
    host.replaceChildren();
    for(const field of fields){
      const row=document.createElement('label'),title=document.createElement('span'),select=document.createElement('select');
      if(!change){row.className='settings-row';title.className='settings-copy';select.dataset.cc=field.Key}
      else select.dataset.captionField=field.Key;
      settingsCopy(title,field.Label);
      const language=field.Key==='Language'||field.Key==='Target';
      for(const [value,label] of field.Choices){
        const option=new Option('',value);
        if(language&&value&&names){
          option.dataset.languageCode=value;
          option.textContent=names.of(value);
        }else settingsCopy(option,label);
        select.add(option);
      }
      select.value=view[field.Key];
      if(change)select.onchange=()=>change(field.Key,select.value);
      row.append(title,select);host.append(row);
    }
  };
  const ccText=(key,values)=>window.hamsterPresentation?.text(key,values)??key;
  // Playback settings and application updates have their own save cycles.
  // Keep a draft here so neither of those can change a download route.
  function bindCaptionDownloads(){
    const card=el('captionDownloads');
    if(!card)return;
    const mode=el('captionDownloadMode'),mirror=el('captionMirror'),proxyMode=el('captionProxyMode'),proxy=el('captionProxy');
    const parallel=el('captionParallel'),limit=el('captionLimit'),fallback=el('captionFallback');
    const notice=el('captionDownloadStatus'),results=el('captionRouteResults');
    const fields=[mode,mirror,proxyMode,proxy,parallel,limit,fallback,el('captionTestRoute'),el('captionSaveRoute')];
    let busy=false,dirty=false;
    function status(message,error=false,values){
      notice.toggleAttribute('data-error',error);
      settingsCopy(notice,message,values);
    }
    function rows(){
      el('captionMirrorRow').hidden=mode.value!=='custom';
      el('captionProxyRow').hidden=proxyMode.value!=='custom';
    }
    function changed(){
      dirty=true;
      rows();
      status('');
      results.replaceChildren();
    }
    card.addEventListener('input',changed);
    function validate(){
      if(!limit.checkValidity()){
        status('请输入 {min}–{max} 之间的整数',true,{min:limit.min,max:limit.max});
        limit.focus();return;
      }
      if(mode.value==='custom'&&(!mirror.checkValidity()||!/^https:\/\/[^/\s]/.test(mirror.value.trim())||/[@?#\\\s]/.test(mirror.value.trim()))){
        status('请输入有效的 HTTPS 镜像前缀，不能包含账号、密码或查询参数',true);
        mirror.focus();return;
      }
      if(proxyMode.value==='custom'){
        const port=proxy.value.trim().match(/^(?:\[[\da-fA-F:]+\]|[^:/@?%#\\\s]+):(\d{1,5})$/)?.[1];
        if(!port||+port<1||+port>65535){
          status('HTTP 代理请填写主机和端口，不含账号或密码',true);
          proxy.focus();return;
        }
      }
      return {
        Mode:mode.value,Mirror:mode.value==='custom'?mirror.value.trim():'',
        Proxy:proxyMode.value==='custom'?proxy.value.trim():proxyMode.value,
        Fallback:fallback.checked,Parallel:Number(parallel.value),Limit:limit.valueAsNumber
      };
    }
    function showResults(items){
      status('可用线路 {ok}/{total}',false,{ok:items.filter(x=>x.OK).length,total:items.length});
      for(const item of items){
        const row=document.createElement('small'),value=document.createElement('b');
        if(item.OK)value.textContent=item.MS+' ms';
        else {value.dataset.error='';settingsCopy(value,'连接失败')}
        row.append(item.Name,value);results.append(row);
      }
      if(!el('generalUpdate').hidden&&el('generalSettingsDialog').open)results.scrollIntoView({block:'nearest'});
    }
    async function request(action='load'){
      if(!generalAPI||busy||action==='load'&&dirty)return;
      const test=action==='test',read=action==='load';
      const download=read?null:validate();
      if(!read&&!download)return;
      busy=true;
      for(const field of fields)field.disabled=true;
      results.replaceChildren();
      status(test?'正在检测…':'');
      try{
        const state=await generalAPI('captions',{Action:test?'download-test':'download-settings',...(download?{Download:download}:{})});
        if(test){showResults(state.Results);return}
        const d=state.Download;
        if(!d)throw Error();
        mode.value=d.Mode;mirror.value=d.Mirror||'';
        proxyMode.value=d.Proxy&&d.Proxy!=='direct'?'custom':d.Proxy||'';
        proxy.value=proxyMode.value==='custom'?d.Proxy:'';
        parallel.value=d.Parallel;limit.value=d.Limit;fallback.checked=d.Fallback;
        rows();dirty=false;card.hidden=false;
        if(!read)status('已保存');
      }catch(error){
        const key=error.message;
        const localized=key&&(ccText(key)!==key||document.documentElement.lang==='zh-CN');
        status(localized?key:'无法处理下载设置，请检查后重试。',true);
      }finally{
        busy=false;
        for(const field of fields)field.disabled=false;
      }
    }
    el('captionTestRoute').onclick=()=>request('test');
    el('captionSaveRoute').onclick=()=>request('save');
    el('captionOpenDownloads').onclick=()=>{
      card.hidden=false;
      selectGeneralTab(el('generalTabUpdate'));
      card.scrollIntoView({block:'start'});
    };
    el('captionBackToModels').onclick=async()=>{
      await selectGeneralTab(el('generalTabPlayback'));
      const trigger=el('captionOpenDownloads');
      if(!el('generalPlayback').hidden&&el('generalSettingsDialog').open){
        trigger.scrollIntoView({block:'start'});
        trigger.focus({preventScroll:true});
      }
    };
    return request;
  }
  const captionDownloadSettings=bindCaptionDownloads();
  window.addEventListener('hamster-presentation-change',()=>{
    if(ccAssets&&!el('captionSettings').hidden)ccRender();
    if(typeof Intl.DisplayNames==='function'){
      const names=new Intl.DisplayNames(document.documentElement.lang,{type:'language'});
      for(const option of document.querySelectorAll('option[data-language-code]'))option.textContent=names.of(option.dataset.languageCode);
    }
  });
  const ccSize=bytes=>bytes>=1073741824?(bytes/1073741824).toFixed(2)+' GiB':bytes>=1048576?(bytes/1048576).toFixed(1)+' MiB':Math.max(1,Math.round(bytes/1024))+' KiB';
  const ccAmount=bytes=>bytes<1024?bytes+' B':ccSize(bytes);
  let ccHardware,ccAssets,ccOptions,ccTimer,ccPending={},ccRevision=0;
  const ccField=name=>el('captionSettings').querySelector('[data-cc="'+name+'"]');
  const ccPart=id=>ccAssets?.Components.find(c=>c.ID===id);
  const ccLabel=c=>ccText(c.Label);
  function ccWaiting(key,value){
    if(!ccAssets)return false;
    if(key==='Model')return !ccPart(value)?.Installed||(value.startsWith('qwen')&&!ccPart('sherpa')?.Installed);
    if(key==='Translator')return !ccPart(value||'mt')?.Installed;
    return key==='Device'&&value==='cuda'&&!ccPart('gpu')?.Installed;
  }
  function ccError(message){
    const translated=ccText(message);
    if(translated!==message||document.documentElement.lang==='zh-CN')return translated;
    if(/[一-龥]/.test(message))return ccText('安装失败，请检查文件、存放目录和网络连接。');
    return message;
  }
  let ccRoot='',ccReady=false,ccPreset='',ccVerify=false,ccChecking=false,ccReport;
  function ccIssue(code){
    return ccText(({
      space:'磁盘空间不足，请更换位置或释放空间。',fat32:'FAT32 不支持此大文件，请更换位置。',offline:'离线文件不完整，请核对下方缺件。',hash:'校验失败，请重新下载或修复组件。',
      io:'无法写入模型目录，请更换位置',busy:'字幕处理中，请稍后再试',network:'下载中断，可重试或手动安装。',cancelled:'已取消',
      vc:'缺少 Microsoft Visual C++ x64 运行库。安装后请重启工具箱。',missing:'请在「识别模型」下方下载缺少的组件，或使用手动安装。',
      ffmpeg:'无法解码测试语音，请检查 FFmpeg。',inference:'识别失败，请校验组件或改用 CPU。',translation:'翻译失败，请校验翻译模型。'
    })[code]||'安装失败，请检查文件、存放目录和网络连接。');
  }
  async function ccTest(){
    if(ccChecking||!ccReady||ccAssets.Job.Running)return;
    ccChecking=true;ccReport=null;
    const key=ccTestKey();
    ccRender();
    try{
      const result=await generalAPI('captions',{Action:'diagnose'});
      if(key===ccTestKey())ccReport=result;
    }catch(err){ccReport={Code:'error',Message:ccError(err.message)}}
    finally{ccChecking=false;ccRender()}
  }
  const ccTestKey=()=>JSON.stringify([ccRoot,ccOptions.Model,ccOptions.Engine,ccOptions.Translator,ccOptions.Device,ccOptions.Display,ccOptions.Budget]);
  function ccSetup(node,btn){
    const h=ccHardware,job=ccAssets.Job,box=el('captionSetup');
    box.replaceChildren();
    const add=(line,tag,key,cls='')=>node(line,tag,ccText(key),cls);
    const available=h.AvailableRAM>0?h.AvailableRAM:h.RAM;
    const vram=h.VRAMMeasured||h.FreeVRAM>0?h.FreeVRAM:h.VRAM;
    const cuda=h.CUDA&&vram>=4096&&(!available||available>=3072);
    const low=!!(h.RAM&&h.RAM<8000||available&&available<3072);
    const stats=[h.AvailableRAM>0?'RAM '+ccSize(h.AvailableRAM*1048576):'',h.FreeVRAM>0?'VRAM '+ccSize(h.FreeVRAM*1048576):'',ccAssets.Free>=0?ccSize(ccAssets.Free)+' '+(ccAssets.FAT32?'FAT32':ccText('磁盘')):''].filter(Boolean);
    const vc=h.VCRuntimeMissing||[];
    if(vc.length||h.OpenMPMissing&&ccOptions.Engine!=='lite'){
      const note=node(box,'small',vc.length?ccIssue('vc')+' '+vc.join(', '):ccText('增强翻译缺少 VCOMP140.dll，可改用轻量翻译。'));
      note.dataset.error='';
      btn(box,ccText('微软运行库安装说明'),async()=>{
        try{await generalAPI('captions',{Action:'vc-help'})}
        catch{note.textContent='https://aka.ms/vc14/vc_redist.x64.exe'}
      });
    }
    if(stats.length)node(box,'small',ccText('可用')+' · '+stats.join(' · '));
    if(!ccReady){
      add(box,'strong','快速安装 · 识别与轻量翻译');
      const line=node(box,'div','','cc-actions'),picker=node(line,'select');
      picker.setAttribute('aria-label',ccText('快速安装 · 识别与轻量翻译'));
      const best=low?'base':cuda&&(!ccOptions.Budget||ccOptions.Budget>=4096)&&(ccAssets.Free<0||ccAssets.Free>=6*1073741824)?'turbo':'small';
      for(const id of ['base','small',...(h.CUDA?['turbo']:[])]){
        const label=id==='turbo'?'Whisper Turbo · NVIDIA':ccLabel(ccPart(id))+' · CPU';
        picker.add(new Option((id===best?'✓ ':'')+label,id));
      }
      picker.value=[...picker.options].some(o=>o.value===ccPreset)?ccPreset:best;
      picker.disabled=job.Running;
      const run=btn(line,'',()=>{
        ccPending={};ccVerify=true;
        ccAction('download',{Components:parts(),Component:'preset-'+picker.value});
      },'cc-install cc-preset');
      const hint=node(box,'small');
      const parts=()=>['py',picker.value,'m2m',...(picker.value==='turbo'?['gpu']:[])];
      const refreshPreset=()=>{
        const needed=parts().map(ccPart).filter(c=>!c.Installed);
        const bytes=needed.reduce((sum,c)=>sum+c.Size,0);
        run.textContent=ccText('安装并检测')+(bytes?' · '+ccSize(bytes):'');
        hint.textContent=ccText('自动检测使用内置语音，不读取个人文件。');
        if(picker.value==='turbo'&&!cuda)hint.textContent+=' '+ccText('控制识别占用，给视频播放和翻译留出显存。');
        run.disabled=!!vc.length||job.Running||ccChecking;
      };
      picker.onchange=()=>{ccPreset=picker.value;refreshPreset()};
      refreshPreset();
    }else{
      const line=node(box,'div','','cc-actions');
      add(line,'strong',ccReport?.Code==='ok'?'检测通过':'组件已安装');
      btn(line,ccText(ccChecking?'正在检测…':'检测字幕功能'),ccTest).disabled=job.Running||ccChecking||!!vc.length;
      const out=node(box,'small');
      out.setAttribute('role','status');
      if(ccReport?.Code==='ok'){
        const r=ccReport;
        const tr={quality:'HY-MT 1.8B · CPU',quality7:'HY-MT 7B · CPU',gpu:'HY-MT 1.8B · GPU',gpu7:'HY-MT 7B · GPU',lite:'M2M-100 · CPU'};
        out.textContent=[ccLabel(ccPart(ccOptions.Model))+' · '+(r.Device==='cuda'?'NVIDIA GPU':'CPU'),tr[r.Translation],r.TranslationFallback?ccText('已使用备用翻译引擎'):null].filter(Boolean).join('  /  ');
        out.title=[ccOptions.Model==='kotoba'?'':r.Transcript,r.Chinese].filter(Boolean).join('\n');
      }else if(ccReport){out.dataset.error='';out.textContent=ccReport.Message||ccIssue(ccReport.Code)}
      else out.textContent=ccText('自动检测使用内置语音，不读取个人文件。');
    }
    const folder=el('captionLocation'),list=el('captionInstalled');
    folder.replaceChildren();list.replaceChildren();
    node(folder,'strong',ccRoot);
    add(folder,'small','选择可信的本机文件夹。使用其中的 ai-subtitles，保留原目录，不自动搬移。');
    const line=node(folder,'div','','cc-actions');
    const input=node(line,'input');
    input.type='text';input.placeholder=ccText('本机文件夹路径');
    input.setAttribute('aria-label',input.placeholder);
    let revision=0;
    const browse=btn(line,ccText('浏览'),()=>loadFolders(input.value.trim()));
    browse.disabled=job.Running||ccChecking;
    const change=btn(line,ccText('切换位置'),()=>switchRoot(input.value.trim()));
    change.disabled=true;input.disabled=job.Running||ccChecking;
    input.oninput=()=>{change.disabled=!input.value.trim()||job.Running||ccChecking};
    btn(line,ccText('恢复默认'),()=>switchRoot('')).disabled=job.Running||ccChecking;
    const error=node(folder,'small');error.dataset.error='';
    const dirs=node(folder,'div','','cc-folders');
    async function loadFolders(path){
      const current=++revision;
      try{
        const data=await generalAPI('browse',{Path:path,Kind:'directory'});
        if(current!==revision||!line.isConnected)return;
        error.textContent='';
        dirs.replaceChildren();
        dirs.scrollTop=0;
        input.value=data.Path||'';
        input.oninput();
        if(data.Path)btn(dirs,'↑ '+ccText('上一级目录'),()=>loadFolders(data.Parent===data.Path?'':data.Parent));
        for(const dir of data.Dirs){
          const name=data.Path?dir.slice(data.Path.length).replace(/^[\\/]/,''):dir;
          btn(dirs,name,()=>loadFolders(dir)).title=dir;
        }
      }catch(e){if(current===revision)error.textContent=ccError(e.message)}
    }
    async function switchRoot(path){
      try{
        const state=await generalAPI('captions',{Action:'location',Path:path});
        if(!state.Options)return;
        ccReport=null;ccPending={};ccVerify=false;
        await captionSettings();
      }catch(e){error.textContent=ccError(e.message)}
    }
    for(const c of ccAssets.Components){
      if(!c.Present&&!c.Installed){
        // Keep a place for the result when removal also removes the row.
        if(job.Action==='assets-remove'&&c.ID===job.Component)node(list,'div').dataset.component=c.ID;
        continue;
      }
      const line=node(list,'div','','cc-package');
      line.dataset.component=c.ID;
      const text=node(line,'span',ccLabel(c));
      node(text,'small',c.Installed?ccSize(c.Size):ccText('组件不完整'));
      const actions=node(line,'div','','cc-actions');
      const act=(key,action)=>btn(actions,ccText(key),()=>{
        if(action==='remove'&&!window.confirm(ccText('移除 {model}？使用时需重新下载。',{model:ccLabel(c)})))return;
        ccReport=null;
        ccAction(action,{Component:c.ID});
      });
      act('校验','check');act('修复','repair');
      if(c.CanRemove)act('移除','remove');
      if(c.ID==='mt'||c.ID==='mt7')node(text,'small',ccText('HY-MT 许可不适用于欧盟、英国和韩国，可使用轻量翻译。'));
    }
  }
  // There is a single installer job. Attach its live region to the action
  // that started it, even when the component list is rebuilt after a poll.
  let ccJobOrigin;
  function ccJob(job){
    const managed=['assets-check','assets-repair','assets-remove'].includes(job.Action);
    const owner=managed?el('captionInstalled'):job.Action==='assets-import'?el('captionSources'):null;
    const row=owner&&Array.from(owner.children).find(n=>n.dataset.component===job.Component);
    // A successful import removes the missing component from the manual list.
    const batch=job.Action==='assets-offline-pack'||job.Action==='assets-import'&&ccJobOrigin?.source==='batch';
    const anchor=batch?el('captionBatch'):job.Action==='assets-import'?(row?.querySelector('.cc-actions')||el('captionManual')):row;
    const box=el('captionJob'),msg=el('captionJobText'),bar=el('captionProgress');
    const target=anchor||(job.Action==='assets-download'&&ccJobOrigin?.source==='packages'?el('captionPackages'):el('captionSetup'));
    if(target.nextElementSibling!==box)target.after(box);
    box.classList.toggle('cc-inline',!!anchor);
    box.hidden=!job.Phase;
    msg.toggleAttribute('data-error',!!job.Error);
    const subject=ccLabel(ccPart(job.Component)||{Label:'字幕组件'});
    const message=job.Error?(job.Code&&document.documentElement.lang!=='zh-CN'?ccIssue(job.Code):ccError(job.Error)):ccText(job.Paused?'已暂停':job.Phase);
    const measured=job.Running&&job.Total>0;
    const detail=(job.Running||managed||job.Action==='assets-import')&&!message.includes(subject)?subject:'';
    msg.textContent=[message,detail,measured?Math.min(100,Math.floor(100*job.Done/job.Total))+'%':''].filter(Boolean).join(' · ');
    bar.hidden=!job.Running;
    if(measured){bar.max=job.Total;bar.value=job.Done}
    else bar.removeAttribute('value');
    const transfer=['assets-download','assets-repair','assets-offline-pack'].includes(job.Action);
    const stats=[],source=[];
    if(transfer&&job.Running){
      if(measured)stats.push(ccAmount(job.Done)+' / '+ccAmount(job.Total));
      if(!job.Paused&&job.Speed>0){
        stats.push(ccAmount(job.Speed)+'/s');
        if(job.Total>job.Done){
          const seconds=Math.ceil((job.Total-job.Done)/job.Speed);
          const time=[Math.floor(seconds/3600)||null,Math.floor(seconds/60)%60,seconds%60].filter(x=>x!==null).map(x=>String(x).padStart(2,'0')).join(':');
          stats.push(ccText('预计剩余 {time}',{time}));
        }
      }
      if(job.Source)source.push(job.Source);
      if(job.Switches>0)source.push(ccText('已切换 {count} 次',{count:job.Switches}));
      if(job.Resumed>0)source.push(ccText('已复用 {size}',{size:ccAmount(job.Resumed)}));
    }
    el('captionTransfer').textContent=stats.join(' · ');
    el('captionSource').textContent=source.join(' · ');
    el('captionFile').textContent=[job.Running||job.Error&&!msg.textContent.includes(job.File)?job.File:'',job.Backup?ccText('备份位置')+' · '+job.Backup:''].filter(Boolean).join('\n');
    el('captionPause').hidden=!job.Running||!(job.CanPause||job.Paused);
    el('captionPause').textContent=ccText(job.Paused?'继续':'暂停');
    el('captionPause').onclick=()=>ccAction(job.Paused?'resume':'pause');
    el('captionSwitch').hidden=!job.Running||!job.CanSwitch||job.Paused;
    el('captionSwitch').onclick=()=>ccAction('switch');
    el('captionCancel').hidden=!job.Running;
    el('captionCancel').textContent=ccText(transfer?'取消下载':'取消');
    el('captionCancel').onclick=()=>ccAction('cancel');
    if(ccJobOrigin?.reveal&&!box.hidden&&target!==el('captionSetup')){
      ccJobOrigin.reveal=false;
      requestAnimationFrame(()=>{
        if(!box.hidden&&box.getClientRects().length)box.scrollIntoView({block:'nearest',inline:'nearest'});
      });
    }
  }
  async function ccAction(action,params={}){
    clearTimeout(ccTimer);
    const control=['pause','resume','switch','cancel'].includes(action);
    const controls=el('captionJob').querySelectorAll('button');
    if(action!=='status')settingsCopy(el('captionJobError'),'');
    if(control){
      for(const button of controls)button.disabled=true;
    }else if(action!=='status'){
      let source=action;
      if(action==='download'&&!params.Component?.startsWith('preset-'))source='packages';
      if(action==='import'&&!('Component' in params))source='batch';
      ccJobOrigin={source,reveal:true,applyPending:source==='batch'};
    }
    const revision=++ccRevision;
    try{
      const data=await generalAPI('captions',{Action:'assets-'+action,...params});
      if(revision!==ccRevision)return;
      const wasRunning=ccAssets.Job.Running;
      ccAssets=data;
      if(!data.Job.Running)settingsCopy(el('captionJobError'),'');
      if(data.Job.Running&&wasRunning)ccJob(data.Job);
      else ccRender();
      if(!data.Job.Running&&(wasRunning||['download','offline-pack','import','remove','repair','check'].includes(action))){
        const test=ccVerify&&!data.Job.Error&&!data.Job.Code;
        const apply=ccJobOrigin?.applyPending&&data.Job.Action==='assets-import'&&!data.Job.Error&&!data.Job.Code&&Object.keys(ccPending).length;
        if(ccJobOrigin)ccJobOrigin.applyPending=false;
        ccVerify=false;
        await captionSettings(apply?'save':'settings');
        if(test&&ccReady)await ccTest();
      }
    }catch(err){
      if(control||action==='status'){
        settingsCopy(el('captionJobError'),'操作失败：{error}',{error:ccError(err.message)});
      }else{
        ccVerify=false;
        ccJob({Phase:ccText('操作失败'),Action:'assets-'+action,Component:params.Component,Error:err.message,File:''});
      }
    }finally{
      if(control)for(const button of controls)button.disabled=false;
    }
    if(revision===ccRevision)ccPoll();
  }
  function ccPoll(){
    clearTimeout(ccTimer);
    if(ccAssets?.Job.Running)ccTimer=setTimeout(()=>{
      if(el('generalSettingsDialog').open&&!el('generalPlayback').hidden)ccAction('status');
    },500);
  }
  function ccDescribe(){
    const h=ccHardware;
    if(!h)return;
    const gpu=h.Device==='cuda',onlyCPU=ccField('Device').value==='cpu';
    const original=ccField('Display').value==='original';
    const gib=mib=>Math.round(mib/1024*10)/10+' GiB';
    const route={lite:ccText('多语言翻译用 CPU'),quality:ccText('日语增强翻译用 CPU'),gpu:ccText('日语增强翻译优先用 GPU')};
    const reasons={
      vulkan:ccText('缺少 Vulkan，增强翻译改用 CPU。'),
      driver:ccText('未检测到 NVIDIA CUDA 驱动。AMD 和 Intel 显卡用户可直接使用 CPU，无需下载显卡组件。'),
      component:ccText('还未安装 NVIDIA 加速组件。可以直接使用 CPU，也可在下方安装加速组件。'),
      cpu:ccText('已选择仅 CPU 模式，翻译也随之使用 CPU。'),
      fallback:ccText('GPU 运行失败，已临时切换 CPU。请检查驱动和可用显存，5 分钟后会重试。也可释放模型后重试。'),
      budget:gpu?ccText('显存预算不足，增强翻译改用 CPU。'):ccText('显存预算不足，识别和翻译改用 CPU。')
    };
    el('captionMachine').hidden=false;
    el('captionDevices').textContent=[ccText('本机'),h.Adapter||ccText('未检测到显示设备'),h.VRAM?ccText('显存 ')+gib(h.VRAM):'',h.RAM?ccText('内存 ')+gib(h.RAM):''].filter(Boolean).join(' · ');
    const qwen=ccOptions.Model.startsWith('qwen');
    const translate=original?ccText('仅显示原文'):(route[h.Engine.replace(/7$/,'')]||ccText('多语言翻译用 CPU'));
    el('captionRoute').textContent=ccText('预计使用 ')+(gpu&&!qwen?ccText('NVIDIA 识别'):ccText('CPU 识别'))+' · '+translate;
    el('captionReason').textContent=(reasons[h.Reason]||'')+(h.RAM&&h.RAM<8000?ccText(' 内存较少，建议使用 Base 和轻量翻译。'):'');
    el('captionDeviceHint').textContent=ccField('Model').value.startsWith('qwen')?ccText('Qwen3 仅用 CPU 识别。指定对白语言可帮助选择翻译语言，不能强制识别语种。'):h.CUDA?ccText('自动模式优先使用 NVIDIA。仅 CPU 模式也会关闭翻译加速。'):ccText('当前使用 CPU，建议选择 Base 或 Small。若已配备 NVIDIA 显卡，请更新驱动并重启工具箱。');
    const auto=ccField('Device').querySelector('[value="auto"]');
    auto.textContent=h.CUDA?ccText('自动 · 优先 NVIDIA'):ccText('自动 · 使用 CPU');
    const cuda=ccField('Device').querySelector('[value="cuda"]');
    cuda.disabled=!h.CUDA;
    cuda.textContent=h.CUDA?'NVIDIA CUDA':cuda.selected?ccText('CUDA 不可用 · 使用 CPU'):ccText('NVIDIA CUDA · 不可用');
    const boost=ccField('Engine').querySelector('[value="gpu"]');
    boost.disabled=!h.CUDA||onlyCPU;
    boost.textContent=boost.disabled?(boost.selected?ccText('增强 · 改用 CPU'):ccText('增强 · GPU 不可用')):ccText('增强 · NVIDIA 加速');
    el('captionModelHint').textContent=ccField('Engine').value==='lite'?ccText('轻量翻译使用 CPU，占用较低。日语口语译得生硬时可试增强翻译。'):ccPart(ccField('Translator').value||'mt').Installed?ccText('增强翻译适合日语对白，支持中、英、韩等 32 种输出语言，增加资源占用。其他语言组合使用轻量翻译。'):ccText('下载后切换，期间沿用原翻译设置。');
  }
  function ccModelChoices(){return {
    kotoba:[ccText('日语专用'),ccText('只识别日语，适合清晰对白。自动检测也按日语处理，混合语言请用 Turbo。')],
    qwen06:[ccText('CPU 多语种'),ccText('无需独显，适合尝试多语言口语。按停顿分段，时间定位较粗，短句建议指定语言。')],
    qwen17:[ccText('CPU 高负载'),ccText('可对比复杂对白，下载约 2.24 GiB，占用和延迟高于 0.6B。按停顿分段，建议预生成。')],
    base:[ccText('低占用'),ccText('下载量最小，适合低配电脑。语速快或背景嘈杂时容易漏词。')],
    small:[ccText('日常均衡'),ccText('适合 CPU 处理日常对白。遇到人名、术语或多人对话可能听错。')],
    medium:[ccText('复杂对白'),ccText('Small 漏词较多时可试，适合对比多语言对白。占用更高，CPU 延迟较长。')],
    turbo:[ccText('多语言识别'),ccText('支持多语言听写，适合 NVIDIA 加速。比 Small 更占显存，纯 CPU 可能跟不上播放。')]
  }}
  function ccRecommend(){
    const h=ccHardware||{},budget=Number(ccField('Budget').value);
    const available=h.VRAMMeasured||h.FreeVRAM>0?h.FreeVRAM:h.VRAM;
    if(h.RAM&&h.RAM<8000||h.AvailableRAM>0&&h.AvailableRAM<3072)return ['base',ccText('内存较少，先用最轻的模型。')];
    if(h.Device==='cuda'){
      if(available>=4096&&(!budget||budget>=4096))return ['turbo',ccText('已启用 NVIDIA 加速，显存预算充足，适合多语言听写。')];
      return ['small',ccText('控制识别占用，给视频播放和翻译留出显存。')];
    }
    if(h.Reason==='component'&&available>=4096&&(!budget||budget>=4096))
      return ['small',ccText('当前使用 CPU。安装 NVIDIA 加速组件后可试 Whisper Large V3 Turbo。')];
    return ['small',ccText('使用 CPU 时兼顾速度与准确度，字幕跟不上时可改用 Base。')];
  }
  function ccBatch(node,btn,model,original,enhanced){
    const plan=el('captionBatchPlan');
    plan.replaceChildren();
    const qwen=model.startsWith('qwen');
    const ids=['py',...(qwen?['sherpa']:[]),model];
    const gpu=ccField('Device').value!=='cpu'&&ccHardware.CUDA;
    if(!qwen&&gpu)ids.push('gpu');
    // The runtime requires M2M for non-Japanese speech and translation fallback.
    if(!original)ids.push('m2m');
    if(enhanced){
      ids.push(ccField('Translator').value||'mt');
      if(!gpu||ccField('Engine').value!=='gpu'||ccHardware.VulkanMissing)ids.push('mtcpu');
    }
    const parts=ids.map(ccPart);
    const missing=parts.filter(c=>!c.Installed).map(c=>c.ID);
    const size=parts.reduce((sum,c)=>sum+c.Size,0);
    node(plan,'strong',parts.map(ccLabel).join(' · '));
    if(enhanced){
      const license=node(plan,'small',ccText('HY-MT 许可不适用于欧盟、英国和韩国，可使用轻量翻译。'));
      const translator=ccPart(ccField('Translator').value||'mt');
      btn(license,ccText('模型许可'),()=>ccOpen(translator,'License.txt'),'cc-link');
    }
    const actions=node(plan,'div','','cc-actions');
    const save=btn(actions,ccText('保存离线文件')+' · '+ccSize(size),()=>ccAction('offline-pack',{Components:ids}));
    const load=btn(actions,ccText('批量导入'),()=>ccAction('import',{Components:missing}));
    load.disabled=load.disabled||!missing.length;
    btn(actions,ccText('打开存放目录'),()=>ccOpen({ID:'offline'}));
    if(ccAssets.FAT32&&ids.includes('mt7')){
      save.disabled=true;
      node(plan,'small',ccIssue('fat32')).dataset.error='';
    }
  }
  function ccRender(){
    if(!ccAssets)return;
    const root=el('captionAssets'),rows=el('captionPackages'),manual=el('captionManual'),sources=el('captionSources');
    const {Job:job}=ccAssets;
    for(const key of ['Model','Device','Engine','Translator'])ccField(key).disabled=job.Running;
    const node=(parent,tag,text='',cls='')=>{
      const n=document.createElement(tag);n.className=cls;n.textContent=text;parent.append(n);return n;
    };
    const btn=(parent,text,click,cls='')=>{
      const b=node(parent,'button',text,cls);b.type='button';b.onclick=click;b.disabled=job.Running;return b;
    };
    // Preserve the status and cancel controls across dynamic row replacement.
    const box=el('captionJob');
    if(box.parentElement!==root)el('captionSetup').after(box);
    root.hidden=false;rows.replaceChildren();sources.replaceChildren();
    ccDescribe();
    ccSetup(node,btn);
    const selected=ccField('Model').value;
    const ccModels=ccModelChoices();
    const [recommended,reason]=ccRecommend();
    const advice=el('captionRecommendation'),choices=el('captionChoices');
    advice.replaceChildren();choices.replaceChildren();
    if(ccReady){
      node(advice,'strong',ccText('本机推荐 {model}',{model:ccLabel(ccPart(recommended))}));
      node(advice,'span',reason);
    }
    for(const opt of ccField('Model').options){
      const c=ccPart(opt.value),[focus,tradeoff]=ccModels[c.ID];
      const name=ccLabel(c);
      opt.textContent=name;
      const line=node(choices,'div','','cc-choice');
      const label=node(line,'div');
      node(label,'strong',name);
      node(label,'span',focus+' · '+ccSize(c.Size)+(c.Installed?ccText(' · 已安装'):''));
      node(label,'small',tradeoff);
      if(c.ID===selected)node(line,'strong',ccText('已选择'));
      else {
        const pick=btn(line,ccText('选择'),()=>{
          const model=ccField('Model');
          model.value=c.ID;
          model.dispatchEvent(new Event('change',{bubbles:true}));
        });
        pick.setAttribute('aria-label',ccText('选择 {model}',{model:name}));
      }
    }
    const missing=ids=>ids.map(ccPart).filter(c=>c&&!c.Installed);
    const original=ccField('Display').value==='original';
    const basic=missing(['py',...(selected.startsWith('qwen')?['sherpa']:[]),selected,...(original?[]:['m2m'])]);
    const activate=id=>id==='mtcpu'?'':id==='gpu'?(ccPending.Device||''):['mt','mt7'].includes(id)?id:selected;
    const extras=missing([...(!ccHardware?.CUDA||ccField('Device').value==='cpu'?[]:['gpu']),...('Translator' in ccPending||!original&&ccField('Engine').value!=='lite'?[ccField('Translator').value||'mt']:[])]);
    const enhanced=!original&&ccField('Engine').value!=='lite';
    ccBatch(node,btn,selected,original,enhanced);
    const cpuRuntime=missing(['mtcpu']);
    if(enhanced)extras.push(...cpuRuntime);
    const all=basic.concat(extras);
    if(job.Error&&!all.includes(ccPart(job.Component))&&ccPart(job.Component))all.push(ccPart(job.Component));
    const row=(title,detail,parts,primary=false)=>{
      const line=node(rows,'div','','cc-package'),label=node(line,'span',title);
      node(label,'small',detail);
      if(parts.length){
        const size=ccSize(parts.reduce((n,c)=>n+c.Size,0));
        const run=btn(line,(primary?ccText('下载并使用'):ccText('下载'))+' · '+size,()=>{
          ccVerify=primary&&!ccReady;
          ccAction('download',{Components:parts.map(c=>c.ID),Component:activate(parts[0].ID)});
        },primary?'cc-install':'');
        if(primary&&ccHardware.VCRuntimeMissing?.length||ccAssets.FAT32&&parts.some(c=>c.ID==='mt7'))run.disabled=true;
      }
      return label;
    };
    const [,tradeoff]=ccModels[selected];
    if(!original&&ccField('Engine').value!=='lite'&&ccField('Translator').value==='mt7'&&ccPart('mt7').Installed)
      row('HY-MT 1.5 7B Q4',ccText('已安装，复杂对白可尝试，建议为 GPU 翻译预留 6 GiB。'),[]);
    if(basic.length){
      const current=ccPending.Model&&ccPart(ccOptions.Model).Installed?ccText('安装前继续使用 {model}。',{model:ccLabel(ccPart(ccOptions.Model))})+' ':'';
      const info=row(ccLabel(ccPart(selected)),tradeoff,basic,true);
      node(info,'small',current+ccText('需要安装 ')+basic.map(ccLabel).join(/^(zh|ja)/.test(document.documentElement.lang)?'、':', '));
    }else row(ccLabel(ccPart(selected))+ccText(' 已就绪'),tradeoff,[]);
    for(const c of extras){
      if(c.ID==='mtcpu'){
        if(ccPart(ccField('Translator').value||'mt').Installed)row(ccLabel(c),ccText('无需 Vulkan，适用于 CPU 增强翻译。'),[c]);
      }else if(c.ID==='gpu')row(ccLabel(c),ccField('Device').value==='cuda'?ccText('安装后启用 CUDA'):ccText('可选，未安装时使用 CPU'),[c]);
      else {
        const label=row(ccLabel(c),c.ID==='mt7'?ccText('日译中可试，启动较慢。请先阅读适用地区和模型许可。'):ccText('可选，适合日语口语，计算量较大。下载前请阅读'),[c,...cpuRuntime]);
        btn(label.lastChild,ccText('模型许可'),()=>ccOpen(c,'License.txt'),'cc-link');
        node(label,'small',ccText('HY-MT 许可不适用于欧盟、英国和韩国，可使用轻量翻译。'));
        if(ccAssets.FAT32&&c.ID==='mt7')node(label,'small',ccIssue('fat32')).dataset.error='';
      }
    }
    manual.hidden=!all.length;
    if(job.Error&&['assets-download','assets-import'].includes(job.Action))manual.open=true;
    let copied,reset,copyRequest=0;
    for(const c of all){
      const group=node(sources,'details');
      group.dataset.component=c.ID;
      group.open=c.ID===job.Component&&(!!job.Error||job.Action==='assets-import')||all.length===1;
      node(group,'summary',ccLabel(c)+' · '+ccText('{count} 个文件',{count:c.Files.length}));
      node(group,'div',c.Folder);
      if(c.Missing?.length&&(job.Error||c.Missing.length<c.Files.length))node(group,'small',ccText('缺少文件')+' · '+c.Missing.join(', '));
      const actions=node(group,'div','','cc-actions');
      btn(actions,ccText('打开存放目录'),()=>ccOpen(c));
      btn(actions,ccText('校验并导入'),()=>ccAction('import',{Components:[c.ID],Component:activate(c.ID)}));
      for(const f of c.Files){
        const file=node(group,'div','','cc-source');
        const link=btn(file,f.Name+' ↗ · '+ccSize(f.Size),()=>ccOpen(c,f.Name),'cc-link');
        link.title=f.URL+'\nSHA-256 '+f.Hash;
        const copy=btn(file,ccText('复制链接'),async()=>{
          const request=++copyRequest;
          sources.querySelector('input')?.remove();
          clearTimeout(reset);
          if(copied)copied.textContent=ccText('复制链接');
          try{
            await navigator.clipboard.writeText(f.URL);
            if(request!==copyRequest)return;
            copied=copy;
            copy.textContent=ccText('已复制');
            reset=setTimeout(()=>{copy.textContent=ccText('复制链接')},1800);
          }catch{
            if(request!==copyRequest||!file.isConnected)return;
            copy.textContent=ccText('手动复制');
            copied=copy;
            const field=node(file,'input');
            field.readOnly=true;field.value=f.URL;
            field.setAttribute('aria-label',ccText('请手动复制 {file} 的下载链接',{file:f.Name}));
            field.focus();field.select();
          }
        },'cc-copy');
        copy.setAttribute('aria-label',ccText('复制 {model} 中 {file} 的下载链接',{model:ccLabel(c),file:f.Name}));
      }
    }
    ccJob(job);
    ccPoll();
    desktopSubtitles?.sync();
  }
  async function ccOpen(c,file){
    try{
      await generalAPI('captions',{Action:file?'assets-link':'assets-folder',Component:c.ID,File:file||''});
    }catch(err){ccJobOrigin={reveal:true};ccJob({Action:'assets-import',Component:c.ID,Phase:ccText('打开失败'),Error:err.message,File:file||''})}
  }
  // The sharing page only needs the permission and readiness, not the full model catalog.
  const guestAccess=el('guestCaptionAccess');
  let guestSaving=false,guestRevision=0;
  async function guestCaptionSettings(save=false){
    if(!guestAccess||!generalAPI||guestSaving)return;
    const card=el('guestCaptionCard'),note=el('guestCaptionStatus'),revision=++guestRevision;
    guestSaving=save;
    guestAccess.disabled=true;
    try{
      const result=await generalAPI('captions',{Action:'guest-access',...(save?{Guests:guestAccess.checked}:{})});
      if(revision!==guestRevision||typeof result?.Guests!=='boolean')return;
      card.hidden=false;
      guestAccess.checked=result.Guests;
      const other=ccField('Guests');
      if(other)other.checked=result.Guests;
      note.toggleAttribute('data-error',false);
      settingsCopy(note,result.Ready?'本地模型已就绪':'请在本机「通用设置 → 媒体预览」下载所需字幕模型');
    }catch(error){
      if(revision!==guestRevision||card.hidden)return;
      if(save)guestAccess.checked=!guestAccess.checked;
      note.toggleAttribute('data-error',true);
      settingsCopy(note,'操作失败：{error}',{error:error.message});
    }finally{
      if(revision===guestRevision){guestSaving=false;guestAccess.disabled=false}
    }
  }
  if(guestAccess){
    guestAccess.onchange=()=>guestCaptionSettings(true);
    el('openCaptionSettings').onclick=async()=>{
      await selectGeneralTab(el('generalTabPlayback'));
      if(el('generalSettingsDialog').open&&!el('generalPlayback').hidden){
        el('captionSettings').scrollIntoView({block:'start'});
      }
    };
  }
  // Device enumeration is on demand. Viewing this page never starts capture.
  function bindDesktopSubtitles(){
    const section=el('desktopSubtitleSettings');
    if(!section||typeof window.hamsterDesktop?.openDesktopSubtitles!=='function')return;
    const picker=el('desktopSubtitleDevice'),refresh=el('desktopSubtitleRefresh'),open=el('desktopSubtitleOpen'),status=el('desktopSubtitleStatus');
    let revision=0,loading=false,opening=false,ready=false,running=false,issue='';
    section.hidden=false;
    function render(){
      const busy=opening||loading;
      const preparing=el('captionSettings').dataset.busy||ccAssets?.Job.Running||ccChecking;
      const install=!running&&!ready;
      picker.disabled=busy||running||!picker.options.length;
      refresh.disabled=busy;
      open.disabled=busy||!picker.options.length||(!running&&!!preparing)||(install&&!ccAssets);
      settingsCopy(open,opening?'正在打开…':running?'重新显示字幕窗':install&&ccAssets?'前往安装':'开启桌面字幕');
      status.toggleAttribute('data-error',!!issue);
      settingsCopy(status,issue||(loading?'正在读取播放设备…':running?'关闭字幕窗后可切换播放设备。':install?'本地字幕模型尚未就绪，请先安装并检测。':''));
    }
    function sync(){
      if(ccOptions)ready=ccReady;
      render();
    }
    async function load(){
      if(!generalAPI||opening)return;
      const request=++revision;
      loading=true;issue='';render();
      try{
        const state=await generalAPI('desktop-subtitles',{Action:'devices'});
        if(request!==revision)return;
        if(!Array.isArray(state?.Devices)||(state.Unavailable&&!state.Running))throw Error();
        running=!!state.Running;
        ready=!!state.Ready;
        const last=running?state.DeviceID||'':picker.value;
        const automatic=new Option('','');
        settingsCopy(automatic,'系统默认播放设备');
        picker.replaceChildren(automatic);
        for(const {ID,Name} of state.Devices){
          if(ID&&Name)picker.add(new Option(Name,ID));
        }
        if(last&&![...picker.options].some(o=>o.value===last)){
          if(running)picker.add(new Option(state.DeviceName||last,last));
          else issue='原播放设备已断开，已改为系统默认设备。';
        }
        picker.value=issue?'':last;
      }catch{
        if(request!==revision)return;
        picker.replaceChildren();
        issue='无法读取播放设备，请刷新重试。';
      }finally{
        if(request===revision){loading=false;render()}
      }
    }
    refresh.onclick=load;
    picker.onchange=()=>{issue='';render()};
    open.onclick=async()=>{
      if(open.disabled)return;
      if(!running&&!ready){
        const setup=el('captionSetup');
        setup.scrollIntoView({block:'center'});
        setup.querySelector('select,button')?.focus({preventScroll:true});
        return;
      }
      const id=picker.value,name=picker.selectedOptions[0].text;
      opening=true;issue='';render();
      try{
        if(!await window.hamsterDesktop.openDesktopSubtitles(id,name))throw Error();
        running=true;
        if(!el('generalPlayback').hidden)el('generalSettingsDialog').close();
      }catch{
        issue='无法打开字幕窗，请检查播放设备和字幕模型。';
      }finally{
        opening=false;render();
      }
    };
    return {load,sync};
  }
  const desktopSubtitles=bindDesktopSubtitles();
  async function openDesktopSubtitleSettings(){
    if(!desktopSubtitles||!generalAPI)return;
    const dialog=el('generalSettingsDialog');
    if(!dialog.open)el('openGeneralSettings').click();
    await selectGeneralTab(el('generalTabPlayback'));
    if(dialog.open&&!el('generalPlayback').hidden)el('desktopSubtitleSettings').scrollIntoView({block:'start'});
  }

  async function captionSettings(action='settings',changed){
    const panel=el('captionSettings');
    if(!panel||!generalAPI||panel.dataset.busy)return;
    const inputs=[...panel.querySelectorAll('[data-cc]')],notice=el('captionNotice');
    const controls=[...inputs,...panel.querySelectorAll('button')];
    panel.dataset.busy='1';
    desktopSubtitles?.sync();
    for(const input of controls)input.disabled=true;
    notice.toggleAttribute('data-error',false);
    settingsCopy(notice,action==='settings'?'':action==='warm'?'正在加载本地模型…':'正在处理…');
    try{
      const options=Object.fromEntries(inputs.map(input=>[input.dataset.cc,input.type==='checkbox'?input.checked:['Ahead','Idle','Budget'].includes(input.dataset.cc)?Number(input.value):input.value]));
      if(action==='save'&&ccOptions){
        for(const key of ['Model','Device','Translator']){
          if(options[key]!==ccOptions[key]&&ccWaiting(key,options[key])){
            ccPending[key]=options[key];
            options[key]=ccOptions[key];
          }else delete ccPending[key];
        }
      }
      const state=await generalAPI('captions',{Action:action,...(action==='save'?{Options:options,KeepGuests:changed!=='Guests'}:{})});
      if(!state?.Options)return;
      const previous=ccOptions&&ccTestKey();
      ccReady=state.Ready;
      ccRoot=state.Root;
      panel.hidden=false;
      ccHardware=state.Hardware;
      ccOptions=state.Options;
      if(previous!==ccTestKey()||!ccReady)ccReport=null;
      for(const key of Object.keys(ccPending))if(ccOptions[key]===ccPending[key])delete ccPending[key];
      ccAssets=state.Assets;
      if(ccVerify&&!ccAssets.Job.Running){
        ccVerify=false;
        if(ccReady&&!ccAssets.Job.Error&&!ccAssets.Job.Code)setTimeout(ccTest,0);
      }
      window.buildCaptionFields(el('captionViewFields'),state.Fields,state.Options);
      for(const input of panel.querySelectorAll('[data-cc]')){
        const value=ccPending[input.dataset.cc]??state.Options[input.dataset.cc];
        if(input.type==='checkbox')input.checked=value;else input.value=value;
        input.onchange=()=>captionSettings('save',input.dataset.cc);
      }
      for(const button of panel.querySelectorAll('[data-cc-action]'))button.onclick=()=>captionSettings(button.dataset.ccAction);
      ccRender();
      const size=state.Bytes&&state.Bytes<1048576?Math.ceil(state.Bytes/1024)+' KiB':(state.Bytes/1048576).toFixed(2)+' MiB';
      settingsCopy(el('captionStorage'),'模型组件 · {root}\n字幕缓存 · {size} · {cache}',{root:state.Root,size,cache:state.Cache});
      el('captionCacheFolder').onclick=async()=>{
        try{await generalAPI('captions',{Action:'cache-folder'})}
        catch(e){notice.toggleAttribute('data-error',true);settingsCopy(notice,e.message)}
      };
      const message={settings:'本地模型已就绪',save:'已保存。网页播放中可重新开启字幕应用设置。',warm:'预热完成。识别模型已在 {device} 上加载，空闲 {idle} 秒后释放。',release:'已释放，下一次识别时重新加载。',clear:'已清理字幕缓存。'}[action];
      settingsCopy(notice,Object.keys(ccPending).length?'所选组件尚未安装，安装后再切换。':state.Ready?message:'请在「识别模型」下方下载缺少的组件，或使用手动安装。',
        {device:state.Warmed==='cuda'?'NVIDIA GPU':'CPU',idle:state.Options.Idle});
    }catch(e){
      notice.toggleAttribute('data-error',true);settingsCopy(notice,e.message);
      if(action!=='settings')statusCopy('操作失败：{error}',{error:e.message});
    }finally{
      delete panel.dataset.busy;
      for(const input of controls)if(input.isConnected)input.disabled=false;
      for(const key of ['Model','Device','Engine','Translator'])ccField(key).disabled=!!ccAssets?.Job.Running;
      panel.querySelector('[data-cc="Preload"]').disabled=panel.querySelector('[data-cc="Auto"]').checked;
      desktopSubtitles?.sync();
    }
  }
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
    if(panel.id==='generalNetwork')guestCaptionSettings();
    if(panel.id==='generalStartup')refreshStartup();
    if(panel.id==='generalWindow')refreshDesktop();
    if(panel.id==='generalUpdate'){refreshApplicationUpdate();captionDownloadSettings?.()}else stopUpdateStatus();
    if(panel.id==='generalPlayback'){desktopSubtitles?.load();return captionSettings()}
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
    if(!el('generalPlayback')?.hidden){desktopSubtitles?.load();captionSettings()}
    if(el('generalTabNetwork')?.getAttribute('aria-selected')==='true')guestCaptionSettings();
    if(el('generalTabStartup').getAttribute('aria-selected')==='true')refreshStartup();
    if(el('generalTabWindow').getAttribute('aria-selected')==='true')refreshDesktop();
    if(el('generalTabUpdate')?.getAttribute('aria-selected')==='true'){refreshApplicationUpdate();captionDownloadSettings?.()}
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
    openUpdateSettings,
    openDesktopSubtitleSettings,
    listVideoMode:()=>listVideoMode,
    init(settings, persistSettings, toolLabel,requestAPI) {
      if(!initialized&&requestAPI&&el('generalTabUpdate'))connectUpdateReminder();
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
