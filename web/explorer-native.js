'use strict';

let nativePlayerState=null,nativePlayerTimer=null,nativePlayerInitialized=false,nativePlayerRevision=0;
function nativeDecoderLabel(value){return !value?'等待首帧解码':value==='no'?'CPU 软件解码':'显卡硬解 · {decoder}'}
function nativeText(source,values={}){
  return window.hamsterPresentation?.text(source,values)??source.replace(/\{([a-z]+)\}/g,(token,key)=>values[key]??token);
}
function nativeButtonCopy(control,label){setExplorerCopy(control,label);explorerCopyAttribute(control,'title',label);return control}
function nativeButton(label,action){return nativeButtonCopy(button('',action),label)}
async function nativePlayerAction(action,extra={}){ const revision=++nativePlayerRevision;setExplorerCopy($('nativePlayerError'),'');try{const state=await api('native-player',{Action:action,...extra});if(revision===nativePlayerRevision)renderNativePlayer(state);scheduleNativePlayer();return true}catch(e){if(revision===nativePlayerRevision)setExplorerCopy($('nativePlayerError'),e.message);return false} }
function renderNativePlayer(state){
  nativePlayerState=state;const sessions=state.Sessions||[];
  updateNativeMediaOptions(state);
  setExplorerCopy($('nativePlayer'),sessions.length?'原生播放器 ({count})':'原生播放器',{count:sessions.length});
  setExplorerCopy($('nativePlayerStatus'),state.Available?'mpv 已就绪 · 本机文件直接读取 · 硬件解码优先':'未找到 mpv，请选择程序或按下面指引下载。');
  if(document.activeElement!==$('nativePlayerProgram'))$('nativePlayerProgram').value=state.Program||'';
  if(!$('nativePlayerWindowSize').disabled&&document.activeElement!==$('nativePlayerWindowSize'))$('nativePlayerWindowSize').value=state.WindowSize||'compact';
  if(document.activeElement!==$('nativePlayerRemember'))$('nativePlayerRemember').checked=state.RememberWindows!==false;
  for(const id of ['nativePlayerCascade','nativePlayerTile','nativePlayerPauseAll','nativePlayerMuteAll'])$(id).disabled=!sessions.length;
  if(state.Error)setExplorerCopy($('nativePlayerError'),state.Error);const list=$('nativePlayerSessions');
  const live=new Set(sessions.map(session=>session.ID));for(const row of [...list.children])if(!live.has(row.dataset.id))row.remove();
  for(const session of sessions){
    let row=[...list.children].find(row=>row.dataset.id===session.ID);
    if(row){updateNativePlayerRow(row,session);continue}
    row=document.createElement('div');row.className='native-player-row';row.dataset.id=session.ID;
    const name=document.createElement('strong');name.textContent=session.Name;
    const image=session.Kind==='image';
    const info=document.createElement('span');info.className='native-player-decoder';
    const position=document.createElement('small');
    const actions=document.createElement('div');actions.className='native-player-actions';
    const controls=[...(image?[['放大','zoom-in'],['缩小','zoom-out'],['适应窗口','zoom-reset'],['左转','rotate-left'],['右转','rotate-right']]:[['暂停','pause'],['静音','mute'],['仅此发声','solo-audio']]),['置顶','pin'],['关闭','close']];
    for(const [label,action] of controls){const b=nativeButton(label,async()=>{b.disabled=true;await nativePlayerAction(b.dataset.action,{ID:session.ID});if(b.isConnected)b.disabled=!row._session?.Connected&&action!=='close'});b.dataset.action=action;actions.append(b)}
    if(!image){
      const cc=nativeButton('AI 字幕',()=>nativePlayerAction('captions',{ID:session.ID}));
      cc.dataset.action='captions';actions.append(cc);
    }
    row.append(name,info,position,actions);
    if(!image){const sliders=document.createElement('div');sliders.className='native-player-sliders';
      for(const [key,label,max] of [['seek','进度',session.Duration||0],['volume','音量',100]]){const field=document.createElement('label'),input=document.createElement('input'),value=document.createElement('output');setExplorerCopy(field,label);field.append(input,value);input.type='range';input.min=0;input.max=max;input.step=key==='seek'?0.1:1;input.dataset.control=key;explorerCopyAttribute(input,'aria-label','{name} · {label}',{name:session.Name,label:()=>nativeText(label)});input.oninput=()=>{input.dataset.editing='true';value.textContent=key==='seek'?mediaTime(input.value):input.value+'%'};input.onchange=async()=>{const selected=Number(input.value);input.disabled=true;await nativePlayerAction(key,{ID:session.ID,Value:selected});delete input.dataset.editing;input.disabled=!row._session?.Connected};sliders.append(field)}row.append(sliders)}
    list.append(row);updateNativePlayerRow(row,session);
  }
  if(!sessions.length){const empty=document.createElement('p');empty.className='hint';setExplorerCopy(empty,'右键本机图片或视频，选择“原生悬浮查看/播放（mpv）”。窗口可移到浏览器外，独立调整大小和置顶。');list.append(empty)}
}
function updateNativePlayerRow(row,session){
  row._session=session;const image=session.Kind==='image';setExplorerCopy(row.querySelector('small'),image?'独立窗口':'{time} / {duration}',{time:mediaTime(session.Time),duration:mediaTime(session.Duration)});
  const name=row.querySelector('strong'),duplicate=(nativePlayerState?.Sessions||[]).filter(item=>item.Name===session.Name).length>1,parent=(session.Path||'').replace(/[/\\][^/\\]*$/,'');name.textContent=session.Name+(duplicate&&parent?' · '+parent:'');name.title=session.Path||session.Name;
  const decoder=image?'原生图片查看':nativeDecoderLabel(session.Decoder);
  setExplorerCopy(row.querySelector('.native-player-decoder'),'{details}',{details:()=>[
    nativeText(decoder,{decoder:session.Decoder}),
    session.Codec,
    session.Width&&session.Height&&nativeText('窗口 {width}×{height}',{width:session.Width,height:session.Height})
  ].filter(Boolean).join(' · ')});
  for(const control of row.querySelectorAll('button')){const action=control.dataset.action;
    if(action==='captions'){
      control.setAttribute('aria-pressed',String(!!session.Captions));
      nativeButtonCopy(control,session.Captions?'关闭 AI 字幕':'开启 AI 字幕');
    }
    if(['pause','resume'].includes(action)){control.dataset.action=session.Paused?'resume':'pause';nativeButtonCopy(control,session.Paused?'继续':'暂停')}
    if(['mute','unmute'].includes(action)){control.dataset.action=session.Muted?'unmute':'mute';nativeButtonCopy(control,session.Muted?'开启声音':'静音')}
    if(['pin','unpin'].includes(action)){control.dataset.action=session.OnTop?'unpin':'pin';nativeButtonCopy(control,session.OnTop?'取消置顶':'置顶')}
    control.disabled=!session.Connected&&action!=='close';
  }
  for(const input of row.querySelectorAll('input')){const seek=input.dataset.control==='seek';input.disabled=!session.Connected||(seek&&!session.Duration);if(input.dataset.editing||document.activeElement===input)continue;input.max=seek?(session.Duration||0):100;input.value=seek?(session.Time||0):(session.Volume??100);input.nextElementSibling.textContent=seek?mediaTime(input.value):Math.round(input.value)+'%'}
  updateNativeMediaControls(row,session);
}
function scheduleNativePlayer(){clearTimeout(nativePlayerTimer);if(canUseNativePrograms()&&((nativePlayerState?.Sessions||[]).length||$('nativePlayerDialog').open))nativePlayerTimer=setTimeout(refreshNativePlayer,2000)}
async function refreshNativePlayer(){if(!canUseNativePrograms())return;const revision=nativePlayerRevision;try{const state=await api('native-player',{Action:'status'});if(revision===nativePlayerRevision)renderNativePlayer(state)}catch(e){if(revision===nativePlayerRevision&&$('nativePlayerDialog').open)setExplorerCopy($('nativePlayerError'),e.message)}finally{scheduleNativePlayer()}}
async function openNativeMedia(item,{quiet=false}={}){
  if(!canUseNativePrograms()||!item||item.Dir||!['image','video'].includes(item.Kind))return false;
  stopVideoHover();nativePlayerRevision++;setExplorerCopy($('nativePlayerError'),'');say('正在启动 mpv 原生播放器…');
  try{renderNativePlayer(await api('native-player',{Action:'open',Path:item.Path,Version:item.Version}));scheduleNativePlayer();say(item.Kind==='image'?'已打开原生图片窗口 · 滚轮缩放，Ctrl+左键拖动图片，按 0 复位；左键拖动移动窗口。':'已启动原生悬浮播放 · 直接读文件，硬件解码优先；实际解码方式可在“原生播放器”中查看。');return true}
  catch(e){if(!quiet)$('nativePlayerDialog').showModal();await refreshNativePlayer();setExplorerCopy($('nativePlayerError'),e.message);return false}
}
function initializeNativePlayer(){
  if(nativePlayerInitialized)return;nativePlayerInitialized=true;$('nativePlayer').hidden=!canUseNativePrograms();if(!canUseNativePrograms())return;
  initializeNativeMediaOptions();
  const dialog=$('nativePlayerDialog');
  const openSettings=()=>{dialog.showModal();refreshNativePlayer()};
  $('nativePlayer').onclick=openSettings;
  if($('nativePlaybackSettings')){
    $('nativePlaybackSettings').hidden=false;
    $('openNativePlaybackSettings').onclick=openSettings;
  }
  $('nativePlayerClose').onclick=()=>dialog.close();
  dialog.addEventListener('close',scheduleNativePlayer);
  const configure=async program=>{$('nativePlayerSave').disabled=$('nativePlayerDetect').disabled=true;setExplorerCopy($('nativePlayerError'),'');try{renderNativePlayer(await api('native-player',{Action:'configure',Program:program}));scheduleNativePlayer()}catch(e){setExplorerCopy($('nativePlayerError'),e.message)}finally{$('nativePlayerSave').disabled=$('nativePlayerDetect').disabled=false}};
  $('nativePlayerSave').onclick=()=>configure($('nativePlayerProgram').value);$('nativePlayerDetect').onclick=()=>configure('');
  for(const [id,action] of [['nativePlayerCascade','cascade'],['nativePlayerTile','tile'],['nativePlayerPauseAll','pause-all'],['nativePlayerMuteAll','mute-all']])$(id).onclick=async()=>{const control=$(id);control.disabled=true;await nativePlayerAction(action);control.disabled=!(nativePlayerState?.Sessions||[]).length};
  $('nativePlayerRemember').onchange=async()=>{const control=$('nativePlayerRemember'),enabled=control.checked;control.disabled=true;if(!await nativePlayerAction('remember-windows',{Enabled:enabled}))control.checked=!enabled;control.disabled=false};
  $('nativePlayerWindowSize').onchange=async()=>{const input=$('nativePlayerWindowSize'),previous=nativePlayerState?.WindowSize||'compact';input.disabled=true;setExplorerCopy($('nativePlayerSizeStatus'),'正在保存…');try{const state=await api('native-player',{Action:'window-size',WindowSize:input.value});input.disabled=false;renderNativePlayer(state);setExplorerCopy($('nativePlayerSizeStatus'),'已保存，下次打开窗口生效')}catch(e){input.value=previous;setExplorerCopy($('nativePlayerSizeStatus'),'保存失败：{error}',{error:()=>nativeText(e.message)})}finally{input.disabled=false}};
  window.addEventListener('pagehide',()=>clearTimeout(nativePlayerTimer));refreshNativePlayer();
}
function initializeNativeMediaOptions(){
 const panel=document.createElement('div');panel.className='native-media-options';panel.id='nativeMediaOptions';
 const endRow=document.createElement('label');setExplorerCopy(endRow,'视频结束后（新窗口生效）');const endAction=document.createElement('select');endAction.id='nativeEndAction';explorerCopyAttribute(endAction,'aria-label','mpv 视频播放结束后的动作');for(const [value,label]of [['keep','停留最后一帧（默认）'],['loop','循环当前视频'],['close','关闭当前播放器']]){const option=new Option('',value);setExplorerCopy(option,label);endAction.append(option)}endRow.append(endAction);panel.append(endRow);endAction.onchange=async()=>{const before=nativePlayerState?.EndAction||'keep';endAction.disabled=true;if(!await nativePlayerAction('end-action',{EndAction:endAction.value}))endAction.value=before;endAction.disabled=false};
 const controlsHint=document.createElement('small');controlsHint.className='native-controls-hint';setExplorerCopy(controlsHint,'细进度条配单排控制栏，倍速、全屏放在音量旁边。悬停音量图标展开竖向滑条，点击切换静音。控件半透明悬浮，移开自动收起，不改变画面高度。AB 重复：Ctrl+1 设置 A，Ctrl+2 设置 B，Ctrl+3 取消。');panel.append(controlsHint);
 for(const [id,label,action]of [['nativeRememberMedia','记住原生观看位置与设置（下次打开生效）','remember-media'],['nativeFocusAudio','仅当前原生窗口发声','focus-audio']]){const row=document.createElement('label'),input=document.createElement('input'),caption=document.createElement('span');input.type='checkbox';input.id=id;setExplorerCopy(caption,label);row.append(input,caption);input.onchange=async()=>{const before=!input.checked;input.disabled=true;if(!await nativePlayerAction(action,{Enabled:input.checked}))input.checked=before;input.disabled=false};panel.append(row)}
 const clear=nativeButton('清除原生观看记录',()=>{const dialog=document.createElement('dialog'),title=document.createElement('h3'),text=document.createElement('p');dialog.className='explorer-dialog';setExplorerCopy(title,'清除观看记录');setExplorerCopy(text,'清除 mpv 保存的进度、音量、倍速和音轨选择，不修改媒体文件。继续观看后可能产生新记录。');const actions=document.createElement('div');actions.className='dialog-actions';actions.append(nativeButton('取消',()=>dialog.close()),nativeButton('确认清除',async()=>{dialog.close();await nativePlayerAction('clear-history')}));dialog.append(title,text,actions);dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal()});panel.append(clear);
 $('nativePlayerDialog').insertBefore(panel,$('nativePlayerSessions'));const resume=nativeButton('全部恢复',()=>nativePlayerAction('resume-all'));resume.id='nativePlayerResumeAll';$('nativePlayerPauseAll').parentElement.append(resume);
}
function updateNativeMediaOptions(state){
 const endAction=$('nativeEndAction');if(endAction&&!endAction.disabled&&document.activeElement!==endAction)endAction.value=state.EndAction||'keep';
 for(const [id,key]of [['nativeRememberMedia','RememberMedia'],['nativeFocusAudio','FocusAudio']]){const input=$(id);if(input&&document.activeElement!==input&&!input.disabled)input.checked=Boolean(state[key])}
 if($('nativePlayerResumeAll'))$('nativePlayerResumeAll').disabled=!(state.Sessions||[]).some(s=>s.Kind==='video');
}
function updateNativeMediaControls(row,session){
 if(session.Kind==='image')return;
 let controls=row.querySelector('.native-media-controls');
 if(!controls){controls=document.createElement('div');controls.className='native-media-controls';for(const [key,label]of [['speed','倍速'],['audio-track','音轨'],['subtitle-track','字幕']]){const field=document.createElement('label');setExplorerCopy(field,label);const select=document.createElement('select');select.dataset.nativeMedia=key;explorerCopyAttribute(select,'aria-label','{name} · {label}',{name:session.Name,label:()=>nativeText(label)});select.onchange=async()=>{select.dataset.busy='true';select.disabled=true;const ok=await nativePlayerAction(key,{ID:session.ID,...(key==='speed'?{Value:Number(select.value)}:{Track:Number(select.value)})});delete select.dataset.busy;select.disabled=!row._session?.Connected;if(!ok)updateNativeMediaControls(row,row._session)};field.append(select);controls.append(field)}const metrics=document.createElement('span');metrics.className='native-media-metrics';controls.append(metrics);row.append(controls)}
 for(const select of controls.querySelectorAll('select')){
  if(select===document.activeElement||select.dataset.busy==='true')continue;const key=select.dataset.nativeMedia,tracks=(session.Tracks||[]).filter(t=>t.type===(key==='audio-track'?'audio':'sub'));
  const speed=key==='speed';
  const options=speed?[...new Set([0.25,0.5,0.75,1,1.25,1.5,2,3,4,session.Speed||1])].sort((a,b)=>a-b).map(n=>[String(n),n+'×']):[['0'],...tracks.map(t=>[String(t.id),t.title,t.lang,t.codec])];
  const signature=JSON.stringify(options);if(select.dataset.options!==signature){
   select.replaceChildren(...options.map(([value,label,language,codec])=>{
    const option=new Option(speed?label:'',value);
    if(!speed){
     if(value==='0')setExplorerCopy(option,'停用');
     else setExplorerCopy(option,'{track}',{track:()=>[label||nativeText('轨道 {number}',{number:value}),language,codec].filter(Boolean).join(' · ')});
    }
    return option;
   }));select.dataset.options=signature;
  }
  select.value=key==='speed'?String(session.Speed||1):String(tracks.find(t=>t.selected)?.id||0);select.disabled=!session.Connected||(key!=='speed'&&!tracks.length);
 }
 setExplorerCopy(controls.querySelector('.native-media-metrics'),'{stats}',{stats:()=>[
  session.VideoWidth&&session.VideoHeight&&session.VideoWidth+'×'+session.VideoHeight,
  session.DropMetricsKnown&&nativeText('解码丢帧 {count}',{count:session.DroppedFrames}),
  session.RenderMetricsKnown&&nativeText('显示丢帧 {count}',{count:session.RenderDroppedFrames})
 ].filter(Boolean).join(' · ')});
}
