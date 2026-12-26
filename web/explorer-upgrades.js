'use strict';
let previewPagingAbort=null,previewPageBusy=false,resourceClipboard=null,transferAction='move',transferController=null;
const uploadRelativePaths=new WeakMap();
let quickExtract=null,quickExtractSequence=0,quickExtractInitialized=false;
async function quickExtractAPI(route,body={},signal){
 if(!local||!boot?.ToolboxURL)throw Error('只有本机或管理员工作台可以直接解压');
 const token=new URL(boot.ToolboxURL,location.href).searchParams.get('session');
 const controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();const timeout=setTimeout(()=>controller.abort(),15000);
 try{const response=await fetch('/api/'+route,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Toolbox-Token':token,'X-Toolbox-Tool':'extract'},body:JSON.stringify(body),signal:controller.signal});
 if(!response.ok){const error=Error((await response.text()).trim());error.status=response.status;throw error}return await response.json();
 }catch(e){if(e.name==='AbortError'&&!signal?.aborted)throw Error('请求超时；已开始的任务可能仍在运行，可重新打开窗口查看。');throw e}finally{clearTimeout(timeout);signal?.removeEventListener('abort',abort)}
}
function quickExtractCurrent(context){return context===quickExtract}
function quickExtractLocked(){return Boolean(quickExtract?.loading||quickExtract?.request||['scanning','running'].includes(quickExtract?.status))}
function updateQuickExtractControls(){
 const ctx=quickExtract,locked=quickExtractLocked();
 for(const id of ['quickExtractOutput','quickExtractLayout','quickExtractConflict','quickExtractPassword','quickExtractProgram','quickExtractSaved'])$(id).disabled=locked;
 $('quickExtractRemember').disabled=locked||!ctx?.memorySupported;
 $('quickExtractScan').disabled=!ctx||locked;$('quickExtractRun').disabled=!ctx?.planID||ctx.status!=='ready'||locked;
 $('quickExtractAdvanced').disabled=!ctx||locked;$('quickExtractCancel').hidden=!ctx?.taskID||!['scanning','running'].includes(ctx.status);$('quickExtractCancel').disabled=Boolean(ctx?.request);
}
function invalidateQuickExtract(){const ctx=quickExtract;if(!ctx)return;ctx.planID='';ctx.target='';ctx.secretRevision++;setExplorerCopy($('quickExtractError'),'');$('quickExtractPreview').hidden=true;setExplorerCopy($('quickExtractStatus'),'参数已修改，请重新扫描预览。');updateQuickExtractControls()}
async function openArchiveExtraction(item){
 if(!local||!item||item.Dir||item.Kind!=='archive'||!item.Version||loading||mutating)return;
 if(quickExtractLocked()){ $('quickExtractDialog').showModal();return }
 if(quickExtract){clearTimeout(quickExtract.timer);quickExtract.controller.abort()}
 const at=Math.max(item.Path.lastIndexOf('\\'),item.Path.lastIndexOf('/'));if(at<0)return;
 const ctx={sequence:++quickExtractSequence,item:{...item},parent:item.Path.slice(0,at+1),root,controller:new AbortController(),loading:true,status:'idle',secretRevision:0};quickExtract=ctx;
 $('quickExtractName').textContent=item.Name;$('quickExtractName').title=item.Path;$('quickExtractOutput').value='';$('quickExtractLayout').value='separate';$('quickExtractConflict').value='rename';$('quickExtractPassword').value='';$('quickExtractSaved').replaceChildren(new Option('手动输入或不使用密码',''));$('quickExtractProgram').value='';
 setExplorerCopy($('quickExtractError'),'');setExplorerCopy($('quickExtractStatus'),'正在读取解压设置…');$('quickExtractPreview').hidden=$('quickExtractProgress').hidden=$('quickExtractLogDetails').hidden=$('quickExtractOpenOutput').hidden=true;setExplorerCopy($('quickExtractLogs'),'');setQuickExtractSecret(false);$('quickExtractDialog').showModal();updateQuickExtractControls();
 const results=await Promise.allSettled(['defaults','settings','passwords','password-memory','state'].map(route=>quickExtractAPI(route,route==='password-memory'?{Tool:'extract'}:route==='state'?{Summary:true}:{},ctx.controller.signal)));
 if(!quickExtractCurrent(ctx))return;
 const [defaults,settings,passwords,memory,active]=results;
 ctx.memorySupported=memory.status==='fulfilled'&&memory.value.Supported;$('quickExtractRemember').checked=Boolean(ctx.memorySupported&&memory.value.Remember);
 $('quickExtractRemember').parentElement.hidden=!ctx.memorySupported;
 if(defaults.status==='fulfilled')$('quickExtractProgram').value=defaults.value.SevenZip||'';
 if(settings.status==='fulfilled')$('quickExtractProgram').value=settings.value.Workspaces?.extract?.SevenZip||$('quickExtractProgram').value;
 if(passwords.status==='fulfilled'&&Array.isArray(passwords.value))for(const entry of passwords.value)$('quickExtractSaved').append(new Option(entry.Name,entry.ID));
 if(memory.status==='fulfilled'&&memory.value.Remember&&$('quickExtractDialog').open){$('quickExtractPassword').value=memory.value.Password||'';$('quickExtractSaved').value=memory.value.SavedID||''}
 ctx.loading=false;setExplorerCopy($('quickExtractStatus'),'先扫描核对输出位置，再开始解压。默认保留原压缩包。');
 if(defaults.status==='rejected')setExplorerCopy($('quickExtractError'),'无法读取组件设置：{error}',{error:()=>explorerText(defaults.reason.message)});
 const existing=active.status==='fulfilled'?active.value:null;
 if(existing?.TaskID&&['scanning','running','ready'].includes(existing.Status)&&existing.Config?.ExtractSource&&sameBrowserPath(existing.Config.ExtractSource,item.Path)){
  ctx.taskID=existing.TaskID;ctx.status=existing.Status;$('quickExtractOutput').value=existing.Config.Output||'';$('quickExtractLayout').value=existing.Config.ExtractLayout||'separate';$('quickExtractConflict').value=existing.Config.ExtractConflict==='skip'?'skip':'rename';
  // Only reattach to the safe operation this dialog can represent.
  if(existing.Config.ExtractDeleteSource||existing.Config.ExtractConflict==='overwrite'){ctx.status='external';ctx.taskID='';setExplorerCopy($('quickExtractError'),'此压缩包正在使用高级解压选项，请通过“完整工具”查看和控制。')}else await pollQuickExtract(ctx);
 }
 updateQuickExtractControls();
}
function setQuickExtractSecret(visible){const field=$('quickExtractPassword'),eye=$('quickExtractEye'),start=field.selectionStart,end=field.selectionEnd;field.dataset.secretHidden=String(!visible);field.type=window.CSS?.supports?.('-webkit-text-security','disc')||visible?'text':'password';setExplorerCopy(eye,visible?'隐藏':'显示');eye.setAttribute('aria-pressed',String(visible));explorerCopyAttribute(eye,'aria-label',visible?'隐藏解压密码':'显示解压密码');try{field.setSelectionRange(start,end)}catch{}}
function scheduleQuickExtract(ctx){clearTimeout(ctx.timer);if(quickExtractCurrent(ctx)&&['scanning','running'].includes(ctx.status))ctx.timer=setTimeout(()=>pollQuickExtract(ctx),900)}
async function pollQuickExtract(ctx){
 if(!quickExtractCurrent(ctx)||ctx.polling)return;ctx.polling=true;
 try{
  const state=await quickExtractAPI('state',{Summary:true},ctx.controller.signal);if(!quickExtractCurrent(ctx))return;
  if(state.TaskID!==ctx.taskID){ctx.status='changed';ctx.planID='';setExplorerCopy($('quickExtractError'),'解压任务已在其他页面更新，请重新扫描。');return}
  ctx.status=state.Status;const operation=state.Operation,progress=$('quickExtractProgress');progress.hidden=!['scanning','running'].includes(state.Status);
  const phase=({extract:'正在解压',validate:'检查解压结果',publish:'写入输出文件',cleanup:'清理原压缩包',complete:'本包处理完成'})[operation?.Phase]||'正在解压';
  if(operation?.PercentKnown&&Number.isFinite(operation.Percent)){progress.value=Math.max(0,Math.min(100,operation.Percent));setExplorerCopy($('quickExtractStatus'),operation.FilesDone?'{phase} · {percent}% · {count} 个文件':'{phase} · {percent}%',{phase:()=>explorerText(phase),percent:Math.round(operation.Percent),count:operation.FilesDone})}
  else{progress.removeAttribute('value');setExplorerCopy($('quickExtractStatus'),state.Status==='scanning'?'正在扫描压缩包…':state.Status==='running'?'{phase}，请稍候…':state.Status==='ready'?'预览就绪，请核对后点击“开始解压”。':'',{phase:()=>explorerText(phase)})}
  if(state.Logs?.length){$('quickExtractLogDetails').hidden=false;const lines=state.Logs.slice(-100);setExplorerCopy($('quickExtractLogs'),'{lines}',{lines:()=>lines.map(line=>window.hamsterPresentation?.taskLog?.(line)??line).join('\n')})}
  let preview;
  if(state.PlanID&&(state.Status==='ready'||!ctx.target)){preview=await quickExtractAPI('preview',{PlanID:state.PlanID,Limit:100},ctx.controller.signal);if(!quickExtractCurrent(ctx))return;ctx.target=preview.Items?.[0]?.Target||''}
  if(state.Status==='ready'){
   ctx.target=preview.Items?.[0]?.Target||'';ctx.planID=state.Actionable>0&&state.Conflicts===0?state.PlanID:'';
   $('quickExtractPreview').hidden=false;setExplorerCopy($('quickExtractPreview'),'{lines}',{lines:()=>(preview.Items||[]).map(item=>[explorerText('压缩包：{name}',{name:item.Source}),explorerText('解压到：{path}',{path:item.Target}),explorerText(item.Conflict||item.Note||'')].join('\n')).join('\n\n')});
   if(!ctx.planID)setExplorerCopy($('quickExtractError'),state.Conflicts?'存在无法解压的项目，请检查预览中的密码、分卷或格式提示。':'没有可解压的项目。');
  }
  if(['finished','cancelled','error'].includes(state.Status)){
   ctx.planID='';progress.hidden=true;const result=state.Result||{};
   const summary='{status} · 成功 {done} · 跳过 {skipped} · 失败 {failed}',counts={status:()=>explorerText(state.Status==='cancelled'?'已停止':state.Status==='error'?'解压失败':'任务完成'),done:result.Success||0,skipped:result.Skipped||0,failed:result.Failed||0};setExplorerCopy($('quickExtractStatus'),summary,counts);
   if(state.Error)setExplorerCopy($('quickExtractError'),state.Error);
   $('quickExtractOpenOutput').hidden=!(ctx.target&&(result.Success||result.Skipped));
   if(!ctx.notified){ctx.notified=true;if(sameBrowserPath(path,ctx.parent)&&root===ctx.root)await navigate(path,{remember:false,page:offset,force:true});if(!$('quickExtractDialog').open)say(summary,Boolean(result.Failed||state.Error),false,counts);}
  }
 }catch(e){if(quickExtractCurrent(ctx)&&e.name!=='AbortError'){if(e.status===401||e.status===403){ctx.status='expired';ctx.planID=''}setExplorerCopy($('quickExtractError'),'状态读取失败：{error}；已开始的任务会继续运行，可稍后重试或在任务历史查看。',{error:()=>explorerText(e.message)})}}
 finally{ctx.polling=false;if(quickExtractCurrent(ctx)){updateQuickExtractControls();scheduleQuickExtract(ctx)}}
}
async function scanQuickExtract(){
 const ctx=quickExtract;if(!ctx||quickExtractLocked())return;
 const config={Tool:'extract',Root:ctx.parent,ExtractSource:ctx.item.Path,Output:$('quickExtractOutput').value.trim(),SevenZip:$('quickExtractProgram').value.trim(),Recursive:false,ExtractLayout:$('quickExtractLayout').value,ExtractConflict:$('quickExtractConflict').value,ExtractPassword:$('quickExtractPassword').value,ExtractDeleteSource:false};
 const memory={Tool:'extract',Remember:$('quickExtractRemember').checked,Password:config.ExtractPassword,SavedID:$('quickExtractSaved').value};
 ctx.request=true;ctx.planID='';ctx.target='';ctx.notified=false;setExplorerCopy($('quickExtractError'),'');$('quickExtractOpenOutput').hidden=true;updateQuickExtractControls();
 try{
  await api('properties',{Path:ctx.item.Path,Version:ctx.item.Version},ctx.root,ctx.controller.signal);
  if(!quickExtractCurrent(ctx))return;
  if(ctx.memorySupported)await quickExtractAPI('password-memory-save',memory,ctx.controller.signal);
  if(!quickExtractCurrent(ctx))return;
  const accepted=await quickExtractAPI('plan',config,ctx.controller.signal);if(!quickExtractCurrent(ctx))return;
  if(typeof accepted.TaskID!=='string'||!accepted.TaskID)throw Error('未收到有效任务编号，请重新打开窗口查看状态。');
  ctx.taskID=accepted.TaskID;ctx.status='scanning';await pollQuickExtract(ctx);
 }catch(e){if(quickExtractCurrent(ctx)&&e.name!=='AbortError')setExplorerCopy($('quickExtractError'),e.message)}
 finally{if(quickExtractCurrent(ctx)){ctx.request=false;updateQuickExtractControls()}}
}
function initializeQuickExtraction(){
 if(quickExtractInitialized)return;quickExtractInitialized=true;
 $('quickExtractClose').onclick=()=>$('quickExtractDialog').close();$('quickExtractDialog').addEventListener('close',()=>{$('quickExtractPassword').value='';$('quickExtractSaved').value='';setQuickExtractSecret(false)});
 $('quickExtractEye').onclick=()=>setQuickExtractSecret($('quickExtractPassword').dataset.secretHidden==='true');
 for(const id of ['quickExtractOutput','quickExtractProgram','quickExtractPassword'])$(id).oninput=()=>{if(id==='quickExtractPassword')$('quickExtractSaved').value='';invalidateQuickExtract()};
 for(const id of ['quickExtractLayout','quickExtractConflict'])$(id).onchange=invalidateQuickExtract;
 $('quickExtractRemember').onchange=invalidateQuickExtract;
 $('quickExtractSaved').onchange=async()=>{const ctx=quickExtract,id=$('quickExtractSaved').value;if(!ctx)return;invalidateQuickExtract();const revision=ctx.secretRevision;
  if(!id){$('quickExtractPassword').value='';return}
  ctx.request=true;updateQuickExtractControls();try{const saved=await quickExtractAPI('password-get',{ID:id},ctx.controller.signal);if(quickExtractCurrent(ctx)&&revision===ctx.secretRevision&&$('quickExtractDialog').open){$('quickExtractPassword').value=saved.Password||'';setQuickExtractSecret(false)}}catch(e){if(quickExtractCurrent(ctx))setExplorerCopy($('quickExtractError'),e.message)}finally{if(quickExtractCurrent(ctx)){ctx.request=false;updateQuickExtractControls()}}
 };
 $('quickExtractScan').onclick=scanQuickExtract;
 $('quickExtractRun').onclick=async()=>{const ctx=quickExtract;if(!ctx?.planID||quickExtractLocked())return;ctx.request=true;updateQuickExtractControls();setExplorerCopy($('quickExtractError'),'');try{await quickExtractAPI('execute',{PlanID:ctx.planID},ctx.controller.signal);if(quickExtractCurrent(ctx)){ctx.status='running';ctx.planID='';await pollQuickExtract(ctx)}}catch(e){if(quickExtractCurrent(ctx))setExplorerCopy($('quickExtractError'),e.message)}finally{if(quickExtractCurrent(ctx)){ctx.request=false;updateQuickExtractControls()}}};
 $('quickExtractCancel').onclick=async()=>{const ctx=quickExtract;if(!ctx?.taskID||ctx.request)return;ctx.request=true;updateQuickExtractControls();try{await quickExtractAPI('cancel',{TaskID:ctx.taskID},ctx.controller.signal);if(quickExtractCurrent(ctx))await pollQuickExtract(ctx)}catch(e){if(quickExtractCurrent(ctx))setExplorerCopy($('quickExtractError'),e.message)}finally{if(quickExtractCurrent(ctx)){ctx.request=false;updateQuickExtractControls()}}};
 $('quickExtractOpenOutput').onclick=()=>{const ctx=quickExtract;if(!ctx?.target)return;$('quickExtractDialog').close();navigate(ctx.target,{remember:true})};
 $('quickExtractAdvanced').onclick=()=>{if(quickExtract?.item)openFullArchiveExtraction(quickExtract.item)};
 window.addEventListener('pagehide',()=>{if(quickExtract){clearTimeout(quickExtract.timer);quickExtract.controller.abort()}});
}
function canPreviewPage(step){return step<0?offset>0:offset+rows.length<total}
async function previewBeyondPage(step){
 if(previewPageBusy||!canPreviewPage(step))return;
 const item=rows[previewIndex],kind=item?.Kind;if(!kind)return;
 const id=previewRequest,currentRoot=root,currentPath=path,controller=new AbortController();previewPagingAbort=controller;previewPageBusy=true;
 $('viewerPrevious').disabled=$('viewerNext').disabled=true;viewerNotice(step>0?'正在读取下一页…':'正在读取上一页…');
 try{
  for(let next=offset+step*pageSize;next>=0&&next<total;next+=step*pageSize){
   const data=await api('list',{Path:currentPath,Search:$('search').value,Sort:sortKey,Order:sortOrder,Recursive:$('searchRecursive').checked,PageSize:pageSize,Offset:next,...(!showHidden&&{HideHidden:true})},currentRoot,controller.signal);
   if(controller.signal.aborted||id!==previewRequest||root!==currentRoot||path!==currentPath)return;
   const candidates=data.Entries||[];let index=step>0?candidates.findIndex(x=>!x.Dir&&x.Kind===kind):candidates.findLastIndex(x=>!x.Dir&&x.Kind===kind);
   if(index<0)continue;
   rows=candidates;total=data.Total;offset=data.Offset??next;selection.clear();render();rememberTab();persistTabs();$('page').textContent=Math.floor(offset/pageSize)+1+' / '+Math.ceil(total/pageSize);$('previous').disabled=offset===0;$('next').disabled=offset+rows.length>=total;
   previewPagingAbort=null;await preview(index);return;
  }
  viewerNotice(step>0?'已经是最后一个{kind}。':'已经是第一个{kind}。',{kind:()=>explorerText(kind==='video'?'视频':kind==='image'?'图片':'同类文件')});
 }catch(e){if(e.name!=='AbortError'&&id===previewRequest)viewerNotice('读取失败：{error}',{error:()=>explorerText(e.message)})}
 finally{previewPageBusy=false;if(previewPagingAbort===controller)previewPagingAbort=null;if($('viewer').open&&id===previewRequest){$('viewerPrevious').disabled=step<0||previewNeighbor(-1)<0&&!canPreviewPage(-1);$('viewerNext').disabled=step>0||previewNeighbor(1)<0&&!canPreviewPage(1)}}
}
function playbackBookmarkKey(item,itemRoot){return 'hamster.playback.'+JSON.stringify([local?'local':itemRoot,item.Path,item.Size,item.Modified||''])}
function installPlaybackBookmark(media,playback,item,itemRoot,id){
  if(window.toolboxDesktopMedia?.installBookmark(media,playback,item,itemRoot,id))return;
 if(!window.toolboxSettings?.RememberPlayback)return;
 const key=playbackBookmarkKey(item,itemRoot);let at=0,lastWrite=0;
 try{at=Math.max(0,Number(localStorage.getItem(key))||0)}catch{}
 media.dataset.resumeAt=String(at);
 media.addEventListener('loadedmetadata',()=>{if(id!==previewRequest||!at||!media.src.includes('/raw?'))return;if(at<media.duration-3)media.currentTime=at;at=0;media.dataset.resumeAt='0'});
 media.addEventListener('timeupdate',()=>{if(id!==previewRequest||Date.now()-lastWrite<2500)return;lastWrite=Date.now();const p=playback.position();try{if(p.duration&&p.time>=p.duration-3)localStorage.removeItem(key);else localStorage.setItem(key,String(p.time));const keys=Object.keys(localStorage).filter(k=>k.startsWith('hamster.playback.'));while(keys.length>500)localStorage.removeItem(keys.shift())}catch{}});
}
function showToolboxLauncher(folder){
 if(!local||!folder)return;
 $('toolboxLaunchPath').textContent=folder;$('toolboxLaunchTools').replaceChildren();
 for(const [id,name]of [['format','目录统计命名'],['rename','批量重命名'],['number','目录批量编号'],['describe','媒体信息命名'],['exif','清理元数据'],['pdf','PDF 图册索引'],['image','压缩图片'],['video','压缩视频'],['thumbnail','视频缩略图'],['archive','打包资源'],['extract','解压资源']]){
  const b=document.createElement('a'),url=new URL(boot.ToolboxURL,location.href);url.searchParams.set('tool',id);url.searchParams.set('root',folder);b.href=url.href;b.className='button-link';b.textContent=name;$('toolboxLaunchTools').append(b)
 }$('toolboxLaunchDialog').showModal();
}
function openFullArchiveExtraction(item){
 if(!local||!item||item.Dir||item.Kind!=='archive'||!item.Version||loading||mutating)return;
 const at=Math.max(item.Path.lastIndexOf('\\'),item.Path.lastIndexOf('/'));if(at<0)return;
 const url=new URL(boot.ToolboxURL,location.href);url.searchParams.set('tool','extract');url.searchParams.set('root',item.Path.slice(0,at+1));url.searchParams.set('extract-source',item.Path);
 window.open(url.href,'_blank','noopener');
}
function canPasteResources(target=path){return Boolean(resourceClipboard?.items.length&&resourceClipboard.root===root&&writable()&&(target||!local&&root)&&!loading&&!mutating)}
function syncResourceClipboard(){
 const items=selected(),stable=items.length>0&&items.every(item=>item.Version&&item.Kind!=='drive'),ready=!loading&&!mutating;
 $('copy').hidden=$('cut').hidden=!items.length;$('copy').disabled=$('cut').disabled=!stable||!ready||!writable();
 $('paste').disabled=!canPasteResources();
 const clip=resourceClipboard,values={count:clip?.items.length,names:locale=>clip?.items.slice(0,3).map(item=>item.Name).join(!locale||/^(zh|ja)/.test(locale)?'、':', ')};
 $('clipboardStatus').hidden=!clip;setExplorerCopy($('clipboardStatus'),clip?(clip.action==='move'?'已剪切 {count} 项':'已复制 {count} 项'):'',values);
 explorerCopyAttribute($('paste'),'title',clip?(clip.action==='move'?'将剪切的 {count} 项放到当前目录：{names}':'将复制的 {count} 项放到当前目录：{names}'):'先选中文件或目录，点击复制或剪切',values);
 $('paste').classList.toggle('clipboard-ready',!$('paste').disabled);
}
function copySelectedResources(action){
 if(loading||mutating)return;
 const items=selected();
 if(!items.length){say(action==='move'?'请先选中要剪切的文件或目录。':'请先选中要复制的文件或目录。',true);return}
 if(items.some(item=>!item.Version||item.Kind==='drive')){say('所选项目尚不能安全复制或剪切，请刷新目录后重新选择；不能复制整个磁盘。',true);return}
 if(!writable()){say('此共享为只读，不能在当前共享内剪切或粘贴。',true);return}
 resourceClipboard={action,root,items:items.map(x=>({...x}))};syncResourceClipboard();say(action==='move'?'已剪切 {count} 项；进入目标目录后点击顶部“粘贴”，或右键目录粘贴。':'已复制 {count} 项；进入目标目录后点击顶部“粘贴”，或右键目录粘贴。',false,false,{count:items.length})
}
function openTransferPicker(action){transferAction=action;setExplorerCopy($('moveDialog').querySelector('h2'),action==='copy'?'选择复制目标文件夹':'选择移动目标文件夹');setExplorerCopy($('moveSave'),action==='copy'?'复制到这里':'移动到这里');$('moveDialog').showModal();browseMove(path)}
const fileUndo=[],fileRedo=[];
function rememberFileChange(tokens){
  if(!local||!tokens.length)return;
  fileRedo.length=0;fileUndo.push(tokens);
  if(fileUndo.length>40)fileUndo.shift();
}
function updateFileHistory(){
  for(const [id,stack] of [['undoFile',fileUndo],['redoFile',fileRedo]]){
    $(id).hidden=!local;
    $(id).disabled=mutating||loading||!stack.length;
  }
}
// Keep only the last interrupted operation in this tab. Large lists use a
// single read-only field, never thousands of interactive DOM nodes.
let lastTransferDetails=null;
function saveTransferDetails(done,pending,skipped=[],backups=[]){
  lastTransferDetails={done,pending,skipped,backups};
  $('lastTransferDetails').hidden=false;
}
function showTransferDetails(){
  if(!lastTransferDetails)return;
  const {done,pending,skipped,backups}=lastTransferDetails;
  $('moreActions').open=false;
  const dialog=document.createElement('dialog'),heading=document.createElement('h2');
  dialog.className='transfer-details explorer-dialog';
  setExplorerCopy(heading,'上次中断的传输');
  explorerCopyAttribute(dialog,'aria-label','上次中断的传输');
  const groups=document.createElement('div'),paths=document.createElement('textarea');
  groups.className='transfer-groups';paths.readOnly=true;paths.spellcheck=false;paths.translate=false;
  for(const [label,entries] of [['未完成或需核对（{count}）',pending],['已完成（{count}）',done],['已跳过（{count}）',skipped],['备份位置（{count}）',backups]]){
    if(!entries.length)continue;
    const values={count:entries.length};
    const action=explorerAction(label,()=>{
      for(const tab of groups.children)tab.setAttribute('aria-pressed',String(tab===action));
      explorerCopyAttribute(paths,'aria-label',label,values);
      paths.value=entries.join('\n');paths.scrollTop=0;
    },'',values);
    groups.append(action);
  }
  const actions=document.createElement('div');actions.className='dialog-actions';
  actions.append(explorerAction('关闭',()=>dialog.close()));
  dialog.append(heading,groups,paths,actions);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);groups.firstElementChild?.click();dialog.showModal();
}
function transferErrorText(error){
  const text=String(error||'');
  for(const label of ['副本已保存，源文件未全部移除，请核对：{error}','源目录已变化，保留源文件：{error}','替换失败，原文件保留在备份目录：{error}']){
    const prefix=label.slice(0,label.indexOf('{error}'));
    if(text.startsWith(prefix))return explorerText(label,{error:()=>transferErrorText(text.slice(prefix.length))});
  }
  const backup=/^原文件仍在备份目录 (.+?): (.+)$/.exec(text);
  if(backup)return explorerText('原文件仍在备份目录 {path}: {error}',{path:backup[1],error:()=>explorerText(backup[2])});
  if(/Failed to fetch|NetworkError|Load failed/i.test(text))return explorerText('网络连接失败');
  return explorerText(text);
}
async function replayFiles(redo){
  const source=redo?fileRedo:fileUndo,target=redo?fileUndo:fileRedo;
  if(!local||mutating||loading||!source.length)return;
  closeContextMenu();mutating=true;actions();
  const tokens=source.at(-1);
  let failure='',completed=0;
  try{
    if(tokens.length===1){
      await api('file-history',{ID:tokens[0],Redo:redo});
      completed=1;
    }else{
      const result=await api('file-history',{IDs:[...tokens].reverse(),Redo:redo,Apply:true});
      completed=result.Completed||0;
      if(!result.OK)failure=result.Error||'文件操作记录已过期';
    }
  }catch(error){
    failure=error.message;
    // An expired group has made no changes and cannot be retried.
    if(error.status===409)tokens.length=0;
  }finally{
    if(completed)target.push(tokens.splice(-completed).reverse());
    if(!tokens.length)source.pop();
    mutating=false;
    if(failure)await refreshAfterOperation('{error}',{error:()=>transferErrorText(failure)},{page:offset},true);
    else await refreshAfterOperation(redo?'已重做文件操作':'已撤销文件操作',{},{page:offset});
    actions();
  }
}
let cancelRequested=false;
async function cancelTransfer(){
  if(!activeTransferID){
    transferController?.abort();uploadRequest?.abort();return;
  }
  const id=activeTransferID;
  if(cancelRequested)return;
  cancelRequested=true;
  $('cancelUpload').disabled=$('pauseTransfer').disabled=true;
  say('正在取消传输，正在核对已完成的项目…');
  // Keep the response stream alive for the committed paths and undo token.
  try{await api('transfer-control',{ID:id,Cancel:true})}
  catch(e){
    if(id!==activeTransferID)return;
    if(e.status===404)return;
    cancelRequested=false;
    $('cancelUpload').disabled=$('pauseTransfer').disabled=false;
    say(e.message,true);
  }
}
let activeTransferID='',pausedTransfer=false;
function clearTransferPause(){
  cancelRequested=false;
  $('cancelUpload').disabled=false;
  activeTransferID='';
  pausedTransfer=false;
  $('pauseTransfer').hidden=true;
  $('pauseTransfer').disabled=false;
  setExplorerCopy($('pauseTransfer'),'暂停传输');
}
async function toggleTransferPause(){
  const id=activeTransferID,button=$('pauseTransfer'),pause=!pausedTransfer;
  if(!id||button.disabled)return;
  button.disabled=true;
  try{
    await api('transfer-control',{ID:id,Paused:pause});
    if(id!==activeTransferID||cancelRequested)return;
    pausedTransfer=pause;
    say(pause?'传输已暂停':'正在继续传输…');
    setExplorerCopy(button,pause?'继续传输':'暂停传输');
  }catch(error){if(id===activeTransferID&&error.status!==404)say(error.message,true)}
  finally{if(id===activeTransferID&&!cancelRequested)button.disabled=false}
}
function chooseTransferConflict(item,other,action){
 return new Promise(resolve=>{
  const dialog=document.createElement('dialog');dialog.className='transfer-conflict-dialog explorer-dialog';explorerCopyAttribute(dialog,'aria-label','目标存在同名项目');
  const heading=document.createElement('h2');setExplorerCopy(heading,'目标存在同名项目');const name=document.createElement('p');name.textContent=item.Name;
  const label=document.createElement('label');setExplorerCopy(label,'如何处理？');const select=document.createElement('select');select.id='transferConflictPolicy';explorerCopyAttribute(select,'aria-label','同名处理方式');
  const bothDirs=item.Dir&&other.Dir!==false;
  const mismatch=typeof other.Dir==='boolean'&&!!item.Dir!==other.Dir;
  const options=[['rename','保留两份（自动改名）'],['skip',bothDirs?'合并目录，跳过同名文件':'跳过']];
  if(!other.Same&&!mismatch)options.push(['overwrite',bothDirs?'合并目录，替换同名文件并备份原文件':'替换并备份原文件']);
  if(other.Same&&action==='move')options.shift();
  for(const [value,text]of options){const option=document.createElement('option');option.value=value;setExplorerCopy(option,text);select.append(option)}
  label.append(select);
  dialog.append(heading,name);
  if(!item.Dir&&other.Dir===false){
    for(const [key,entry]of [['源文件：{size} · {date}',item],['目标文件：{size} · {date}',other]]){
      dialog.append(explorerMessage(key,{size:bytes(entry.Size),date:new Date(entry.Modified).toLocaleString()}),document.createElement('br'));
    }
  }
  const apply=document.createElement('label'),box=document.createElement('input');box.type='checkbox';box.id='applyTransferPolicy';
  apply.className='transfer-apply';apply.append(box,explorerMessage('对后续同类冲突使用相同选择'));
  const hint=document.createElement('p');hint.className='hint';setExplorerCopy(hint,'替换前会校验副本，原文件保存在目标旁的 .toolbox-replaced-… 目录中。');
  let choice=null;const actions=document.createElement('div');actions.className='dialog-actions';actions.append(explorerAction('取消',()=>dialog.close()),explorerAction('继续',()=>{choice={policy:select.value,apply:box.checked};dialog.close()},'primary'));
  dialog.append(label,apply);if(options.some(([key])=>key==='overwrite'))dialog.append(hint);
  dialog.append(actions);dialog.addEventListener('close',()=>{dialog.remove();resolve(choice)},{once:true});document.body.append(dialog);dialog.showModal();
 });
}
async function streamTransfer(item,target,action,requestRoot,signal,conflict='',expected='',batch=null){
 const body=batch?{Target:target,Items:batch.files.map(({Path,Version})=>({Path,Version}))}:{Action:action,Path:item.Path,Target:target,Version:item.Version,Conflict:conflict,Expected:expected};
 const response=await fetch(endpoint(batch?'api/transfer-batch':'api/transfer',{},requestRoot),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Hamster-Browser':'1'},body:JSON.stringify(body),signal});
 if(response.status===409&&!conflict){
   if(batch)return null;
   const error=Error('目标存在同名项目');error.conflict=true;error.other=response.json?await response.json():{};throw error;
 }
 if(!response.ok)throw Error((await response.text()).trim());const reader=response.body.getReader(),decoder=new TextDecoder();let pending='',finished=false;
 let result={};
 const consume=line=>{
   if(!line.trim())return;
   const data=JSON.parse(line);
   if(data.Error&&!data.Finished)throw Error(data.Error);
   if(data.Control){activeTransferID=data.Control;$('pauseTransfer').hidden=false}
   if(data.Finished){finished=true;result=data;return}
   if(pausedTransfer||cancelRequested)return;
   if(batch&&Number.isInteger(data.Copied)){
     say('正在复制：{name} · {index}/{total}',false,false,{name:batch.files[Math.min(data.Copied,batch.files.length-1)].Name,index:batch.start+data.Copied,total:batch.total});
   }
   if(data.Total>0){
     const percent=Math.min(100,Math.floor(data.Done/data.Total*100));
     $('uploadBar').value=percent;
     if(data.Phase==='verify'||data.Phase==='cleanup'){
       say(data.Phase==='verify'?'正在校验副本：{name} · {percent}%':'正在核对并清理源文件：{name} · {percent}%',false,false,{name:item.Name,percent});
     }else if(!batch&&data.Done===data.Total&&!data.Phase){
       say('正在校验副本：{name}；校验成功后才发布并处理源文件。',false,false,{name:item.Name});
     }else if(!batch&&data.Phase==='copy'&&percent<100){
       say(action==='copy'?'正在复制：{name} · {percent}%':'正在移动：{name} · {percent}%',false,false,{name:item.Name,percent});
     }
   }
 };
 try{while(true){const {value,done}=await reader.read();pending+=decoder.decode(value||new Uint8Array(),{stream:!done});const lines=pending.split('\n');pending=lines.pop();for(const line of lines)consume(line);if(done)break}if(pending)consume(pending);if(!finished)throw Error('传输未完成，请核对目标目录。');return result}
 finally{
  if(cancelRequested&&transferController?.signal===signal)transferController.abort();
  clearTransferPause();if(!finished)await reader.cancel?.().catch(()=>{});reader.releaseLock();
 }
}
async function transferResources(items,target,action,requestRoot=root,clipboard=null){
 if(mutating||!items.length)return;
 mutating=true;transferController=new AbortController();actions();$('uploadProgress').hidden=false;
 const {signal}=transferController,policies=new Map(),backups=[],tokens=[];
 let completed=0,message='',values={},bad=false,skipped=0,batchUntil=0,resumeAt=0,historyUnavailable=false;
 const donePaths=[],pendingPaths=[],skippedPaths=[];
 function rememberResult(result){
   if(result.History)tokens.push(result.History);
   if(result.HistoryUnavailable)historyUnavailable=true;
   if(result.Backup)backups.push(result.Backup);
   for(const path of result.SkippedPaths||[])skippedPaths.push(path);
 }
 try{
  while(completed<items.length){
   if(signal.aborted)throw new DOMException('cancelled','AbortError');
   const item=items[completed];
   say(action==='copy'?'正在复制：{name} · {index}/{total}':'正在移动：{name} · {index}/{total}',false,false,{name:item.Name,index:completed+1,total:items.length});
   $('uploadBar').value=0;
   if(local&&action==='copy'&&completed>=batchUntil&&items.length-completed>=8){
     const batch=[];
     for(const entry of items.slice(completed,completed+64)){
       if(entry.Dir||entry.Size>1048576||entry.Network)break;
       batch.push(entry);
     }
     if(batch.length>=8){
       batchUntil=completed+batch.length;
       const result=await streamTransfer(item,target,action,requestRoot,signal,'','',{files:batch,start:completed,total:items.length});
       if(result){
         rememberResult(result);
         if(result.PartialError||result.Cancelled||result.Copied!==batch.length){
           const done=new Set(result.CompletedPaths||[]);
           for(const entry of batch)(done.has(entry.Path)?donePaths:pendingPaths).push(entry.Path);
           resumeAt=batchUntil;
           if(!pendingPaths.length)completed=batchUntil;
           throw Error(result.Cancelled?'已取消，已完成的副本保留。':result.PartialError||'传输未完成，请核对目标目录。');
         }
         donePaths.push(...batch.map(entry=>entry.Path));
         completed+=batch.length;
         continue;
       }
     }
   }
   const dest=join(target,item.Name);
   let result;
   try{result=await streamTransfer(item,dest,action,requestRoot,signal)}
   catch(e){
    if(!e.conflict)throw e;
    const key=[!!item.Dir,!!e.other.Dir,!!e.other.Same].join('/');
    const choice=policies.get(key)||await chooseTransferConflict(item,e.other,action);
    if(!choice)throw new DOMException('cancelled','AbortError');
    if(choice.apply)policies.set(key,choice);
    result=await streamTransfer(item,dest,action,requestRoot,signal,choice.policy,e.other.Expected);
   }
   rememberResult(result);
   skipped+=result.Skipped||0;
   if(result.Error||result.Cancelled){
     for(const path of result.CompletedPaths||[])donePaths.push(path);
     for(const path of result.PendingPaths||[])pendingPaths.push(path);
     if(!pendingPaths.length)pendingPaths.push(item.Path);
     throw Error(result.Cancelled?'已取消，已完成的副本保留。':result.Error);
   }
   if(!result.Skipped)donePaths.push(item.Path);
   else if(!result.SkippedPaths?.length)skippedPaths.push(item.Path);
   completed++;
  }
  message='传输完成：{count} 项{skip}{backup}';values={count:completed,skip:()=>skipped?explorerText('；跳过 {count} 个同名文件，移动时这些源文件保留',{count:skipped}):'',backup:()=>backups.length?explorerText('；原文件备份：{paths}',{paths:backups.join('；')}):''};
  if(clipboard?.action==='move'&&clipboard===resourceClipboard&&!skipped)resourceClipboard=null;
 }catch(e){
  if(!pendingPaths.length)pendingPaths.push(...items.slice(completed).map(item=>item.Path));
  else pendingPaths.push(...items.slice(resumeAt||completed+1).map(item=>item.Path));
  message='传输未全部完成：已完成 {count} 项；{error}';
  values={count:donePaths.length,error:()=>transferErrorText(e.name==='AbortError'?'已取消，已完成的副本保留。':e.message)};
  bad=true;
 }finally{
  const interrupted=bad;
  if(interrupted)saveTransferDetails(donePaths,pendingPaths,skippedPaths,backups);
  if(historyUnavailable||tokens.length>2048){
    const original=message,args=values;
    message='{result}。本次无法完整撤销，请核对文件。';
    values={result:()=>explorerText(original,args)};bad=true;
    // Never offer an apparently complete undo for an incomplete token set.
    tokens.length=0;fileRedo.length=0;
  }
  rememberFileChange(tokens);clearTransferPause();mutating=false;transferController=null;$('uploadProgress').hidden=true;
  await refreshAfterOperation(message,values,{page:offset},bad,interrupted);actions();
 }
}
function pasteSelectedResources(target=path){
 if(!resourceClipboard){say('请先复制或剪切文件，再点击粘贴。',true);return}
 if(resourceClipboard.root!==root){say('请在同一共享范围内粘贴；本机可跨盘复制。',true);return}
 if(!canPasteResources(target)){say('请先打开可修改的目标目录，等待当前操作完成后再粘贴。',true);return}
 return transferResources(resourceClipboard.items,target,resourceClipboard.action,root,resourceClipboard)
}

const explorerResourceDragType='application/x-hamster-explorer-items';
let explorerResourceDrag=null,explorerTouchPress=null,explorerDragBadge=null,explorerDropHighlight=null;
function setExplorerDropFolder(element,folder,folderRoot=root){
 if((folder||folderRoot)&&!isExplorerNetworkServer(folder)){
  element.dataset.dropFolder=folder;element.dataset.dropRoot=folderRoot;
 }
}
function explorerDragPath(value){
 const windows=separator()==='\\',clean=(windows?value.replaceAll('\\','/'):value).replace(/\/+$/,'');
 if(!windows)return clean;
 const wsl=clean.match(/^\/\/wsl(?:\.localhost|\$)\/([^/]+)(\/.*)?$/i);
 return wsl?'//wsl$/'+wsl[1].toLowerCase()+(wsl[2]||''):clean.toLowerCase();
}
function explorerDragPathWithin(parent,child){
 const a=explorerDragPath(parent),b=explorerDragPath(child);
 return a===b||b.startsWith(a+'/');
}
function explorerDragParent(value){
 const windows=separator()==='\\',index=windows?Math.max(value.lastIndexOf('/'),value.lastIndexOf('\\')):value.lastIndexOf('/');
 return index<0?'':value.slice(0,index);
}
function explorerDragVolume(value){
 return explorerDragPath(value).match(/^(?:[a-z]:|\/\/[^/]+\/[^/]+)/)?.[0]||'';
}
function explorerDragSources(items){
 // Recursive search can select a folder and its contents. Index folders once
 // instead of normalizing every pair of paths on the UI thread.
 if(items.length<2||!items.some(item=>item.Dir))return items;
 const paths=items.map(item=>explorerDragPath(item.Path)),folders=new Map();
 for(const [i,item] of items.entries()){
  if(item.Dir)folders.set(paths[i],(folders.get(paths[i])||0)+1);
 }
 return items.filter((item,i)=>{
  const key=paths[i];
  // Exclude the item itself, but keep the existing rule for aliased paths.
  if((folders.get(key)||0)>(item.Dir?1:0))return false;
  for(let slash=key.indexOf('/');slash>=0;slash=key.indexOf('/',slash+1)){
   if(folders.has(key.slice(0,slash)))return false;
  }
  return true;
 });
}
function beginExplorerResourceDrag(item,kind){
 if(!item||loading||mutating||!writable()||document.querySelector('dialog[open]'))return false;
 const items=selection.has(item.Path)?selected():[item];
 if(!items.length||items.some(entry=>!entry.Version||['drive','network-share'].includes(entry.Kind)))return false;
 const sources=explorerDragSources(items);
 if(!sources.length)return false;
 closeContextMenu();stopVideoHover();
 explorerResourceDrag={kind,root,path,tab:activeFileTab,items:sources.map(({Path,Name,Dir,Version})=>({Path,Name,Dir,Version}))};
 document.body.classList.add('explorer-resource-dragging');
 return true;
}
function clearExplorerDragVisuals(){
 explorerDropHighlight?.classList.remove('explorer-folder-drop-target');explorerDropHighlight=null;
 if(explorerDragBadge)explorerDragBadge.hidden=true;
}
function cancelExplorerResourceDrag(){
 clearTimeout(explorerTouchPress?.timer);explorerTouchPress=null;explorerResourceDrag=null;
 clearExplorerDragVisuals();document.body.classList.remove('explorer-resource-dragging');
}
function planExplorerResourceDrop(element,event){
 const drag=explorerResourceDrag;
 if(!drag||root!==drag.root||activeFileTab!==drag.tab||loading||mutating||!writable()||document.querySelector('dialog[open]'))return null;
 const tagged=element?.closest?.('[data-drop-folder]'),entry=element?.closest?.('.entry,.entry-inline');
 const background=!entry&&element?.closest?.('#entries');
 const target=tagged||background;
 const folder=tagged?tagged.dataset.dropFolder:path,folderRoot=tagged?tagged.dataset.dropRoot:root;
 if(!target||folderRoot!==drag.root||!folder&&!folderRoot||isExplorerNetworkServer(folder))return null;
 if(drag.items.some(item=>item.Dir&&explorerDragPathWithin(item.Path,folder)))return null;
 const items=drag.items.filter(item=>explorerDragPath(explorerDragParent(item.Path))!==explorerDragPath(folder));
 if(!items.length)return null;
 const crossVolume=separator()==='\\'&&items.some(item=>explorerDragVolume(item.Path)!==explorerDragVolume(folder));
 const action=event.ctrlKey||event.metaKey?'copy':event.shiftKey?'move':crossVolume?'copy':'move';
 return {items,folder,folderRoot,action,target};
}
function updateExplorerResourceDrag(element,event){
 const plan=planExplorerResourceDrop(element,event),target=plan?.target||null;
 if(explorerDropHighlight!==target){clearExplorerDragVisuals();explorerDropHighlight=target;explorerDropHighlight?.classList.add('explorer-folder-drop-target')}
 if(!Number.isFinite(event.clientX)||!Number.isFinite(event.clientY))return plan;
 if(!explorerDragBadge){explorerDragBadge=document.createElement('div');explorerDragBadge.className='explorer-drag-badge';explorerDragBadge.setAttribute('aria-hidden','true');document.body.append(explorerDragBadge)}
 setExplorerCopy(explorerDragBadge,plan?(plan.action==='copy'?'复制 {count} 项':'移动 {count} 项'):'拖到目标文件夹',{count:plan?.items.length});
 explorerDragBadge.style.left=Math.max(0,Math.min(event.clientX+14,innerWidth-108))+'px';
 explorerDragBadge.style.top=Math.max(0,Math.min(event.clientY+18,innerHeight-35))+'px';
 explorerDragBadge.hidden=false;
 return plan;
}
function finishExplorerResourceDrag(element,event){
 const plan=planExplorerResourceDrop(element,event);
 cancelExplorerResourceDrag();
 if(plan)return transferResources(plan.items,plan.folder,plan.action,plan.folderRoot);
}
async function finishExplorerNativeDrop(event){
 const drag=explorerResourceDrag,plan=planExplorerResourceDrop(event.target,event);
 cancelExplorerResourceDrag();
 if(!plan)return;
 try{
  const files=await window.hamsterDesktop.droppedPaths([...event.dataTransfer.files]);
  const paths=new Set(files.map(file=>explorerDragPath(file.Path)));
  if(paths.size!==drag.items.length||drag.items.some(item=>!paths.has(explorerDragPath(item.Path)))){
   say('拖放内容已变化，请重新拖动所选文件。',true);return;
  }
  if(activeFileTab!==drag.tab||root!==drag.root||path!==drag.path||loading||mutating)return;
  await transferResources(plan.items,plan.folder,plan.action,plan.folderRoot);
 }catch(error){say(error.message,true)}
}
function initializeExplorerResourceDrag(){
 const entries=$('entries');
 const internal=event=>explorerResourceDrag?.kind==='mouse'&&event.dataTransfer?.types?.includes(explorerResourceDragType);
 const native=event=>explorerResourceDrag?.kind==='native'&&event.dataTransfer?.types?.includes('Files');
 entries.addEventListener('dragstart',event=>{
  const item=event.target.closest('.entry-open')?.closest('.entry')?.explorerEntry;
  const useNative=canUseNativePrograms()&&window.hamsterDesktop?.startFileDrag;
  if(!event.dataTransfer||!beginExplorerResourceDrag(item,useNative?'native':'mouse')){event.preventDefault();return}
  if(useNative){
   event.preventDefault();
   const drag=explorerResourceDrag;
   window.hamsterDesktop.startFileDrag(drag.items.map(({Path,Version})=>({Path,Version}))).catch(error=>{
    if(explorerResourceDrag===drag)say(error.message,true);
   }).finally(()=>{
    // A drop sent by Windows can arrive just after the native loop returns.
    setTimeout(()=>{if(explorerResourceDrag===drag)cancelExplorerResourceDrag()},120);
   });
   return;
  }
  event.dataTransfer.setData(explorerResourceDragType,'1');event.dataTransfer.effectAllowed='copyMove';
  updateExplorerResourceDrag(null,event);
 });
 window.addEventListener('dragover',event=>{
  const systemDrag=native(event);
  if(!systemDrag&&!internal(event))return;
  event.preventDefault();event.stopPropagation();
  const plan=updateExplorerResourceDrag(event.target,event);
  // Windows offers a copy as the transport. Internal drops still apply the Explorer action.
  event.dataTransfer.dropEffect=plan?(systemDrag?'copy':plan.action):'none';
 },true);
 window.addEventListener('drop',event=>{
  const systemDrag=native(event);
  if(!systemDrag&&!internal(event))return;
  event.preventDefault();event.stopPropagation();
  if(systemDrag)finishExplorerNativeDrop(event);else finishExplorerResourceDrag(event.target,event);
 },true);
 document.addEventListener('dragleave',event=>{if((internal(event)||native(event))&&!event.relatedTarget)clearExplorerDragVisuals()});
 document.addEventListener('dragend',()=>{if(explorerResourceDrag?.kind!=='native')cancelExplorerResourceDrag()});
 entries.addEventListener('touchstart',event=>{
  if(event.touches.length!==1||explorerResourceDrag)return;
  const handle=event.target.closest('.entry-open'),item=handle?.closest('.entry')?.explorerEntry;
  if(!item?.Version||!writable()||loading||mutating)return;
  const touch=event.touches[0],press={handle,id:touch.identifier,clientX:touch.clientX,clientY:touch.clientY,moved:false};
  clearTimeout(explorerTouchPress?.timer);explorerTouchPress=press;
  press.timer=setTimeout(()=>{
   if(explorerTouchPress!==press)return;
   if(beginExplorerResourceDrag(item,'touch'))updateExplorerResourceDrag(null,press);else cancelExplorerResourceDrag();
  },420);
 },{passive:true});
 document.addEventListener('touchmove',event=>{
  const press=explorerTouchPress;if(!press)return;
  if(event.touches.length!==1){cancelExplorerResourceDrag();return}
  const touch=event.touches[0];if(touch.identifier!==press.id)return;
  if(explorerResourceDrag?.kind!=='touch'){
   if(Math.hypot(touch.clientX-press.clientX,touch.clientY-press.clientY)>8)cancelExplorerResourceDrag();
   return;
  }
  event.preventDefault();
  if(Math.hypot(touch.clientX-press.clientX,touch.clientY-press.clientY)>8)press.moved=true;
  updateExplorerResourceDrag(document.elementFromPoint(touch.clientX,touch.clientY),touch);
 },{passive:false});
 document.addEventListener('touchend',event=>{
  const press=explorerTouchPress;if(!press)return;
  const touch=Array.from(event.changedTouches).find(touch=>touch.identifier===press.id);
  if(!touch)return;
  if(explorerResourceDrag?.kind==='touch'){
   event.preventDefault();
   if(press.moved||Math.hypot(touch.clientX-press.clientX,touch.clientY-press.clientY)>8){
    finishExplorerResourceDrag(document.elementFromPoint(touch.clientX,touch.clientY),touch);
   }else{
    cancelExplorerResourceDrag();
    press.handle.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:touch.clientX,clientY:touch.clientY}));
   }
  }else cancelExplorerResourceDrag();
 },{passive:false});
 document.addEventListener('touchcancel',cancelExplorerResourceDrag);
 document.addEventListener('contextmenu',event=>{if(explorerResourceDrag?.kind==='touch'){event.preventDefault();event.stopImmediatePropagation()}},true);
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&(explorerResourceDrag||explorerTouchPress)){event.preventDefault();event.stopImmediatePropagation();cancelExplorerResourceDrag()}
 },true);
 window.addEventListener('blur',()=>{if(explorerResourceDrag?.kind!=='native')cancelExplorerResourceDrag()});
 window.addEventListener('pagehide',cancelExplorerResourceDrag);
}

async function sampleUploadFile(file){const first=new Uint8Array(await file.slice(0,65536).arrayBuffer()),last=new Uint8Array(await file.slice(Math.max(65536,file.size-65536)).arrayBuffer());let binary='';for(const data of [first,last])for(let i=0;i<data.length;i+=8192)binary+=String.fromCharCode(...data.subarray(i,i+8192));return btoa(binary)}
async function uploadResumableFiles(files,directories=[]){
 if(mutating||!files.length&&!directories.length)return;mutating=true;const folder=path,itemRoot=root;transferController=new AbortController();actions();$('uploadProgress').hidden=false;let completed=0,failed=[];
 const uploaded=new Set();
 const uploadError=e=>/Failed to fetch|NetworkError|Load failed/i.test(e.message)?'网络中断，请重新选择相同文件续传':e.message;
 try{for(const directory of directories){await api('upload-init',{Path:folder,RelativePath:directory,Directory:true,Size:0,Sample:''},itemRoot,transferController.signal)}for(const file of files){
  if(transferController.signal.aborted)throw new DOMException('cancelled','AbortError');const relative=uploadRelativePaths.get(file)||file.webkitRelativePath||file.name;say('正在上传 {name} · {index}/{total}',false,false,{name:relative,index:completed+failed.length+1,total:files.length});
  try{const session=await api('upload-init',{Path:folder,RelativePath:relative,Size:file.size,Modified:file.lastModified||0,Sample:await sampleUploadFile(file)},itemRoot,transferController.signal);let offset=session.Offset;if(typeof session.ID!=='string'||!Number.isInteger(offset)||offset<0||offset>file.size)throw Error('上传响应无效，请重新选择文件续传');
   while(offset<file.size){const start=offset,chunk=file.slice(start,Math.min(file.size,start+4*1024*1024));offset=await new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();uploadRequest=xhr;xhr.open('POST',endpoint('api/upload-chunk',{id:session.ID,offset:start},itemRoot));xhr.setRequestHeader('X-Hamster-Browser','1');xhr.upload.onprogress=e=>{if(e.lengthComputable)$('uploadBar').value=(start+e.loaded)/Math.max(1,file.size)*100};xhr.onload=()=>{if(xhr.status!==200){reject(Error(xhr.responseText||'本段上传失败'));return}try{resolve(JSON.parse(xhr.responseText).Offset)}catch{reject(Error('上传响应无效'))}};xhr.onerror=()=>reject(Error('网络中断，请重新选择相同文件续传'));xhr.onabort=()=>reject(new DOMException('cancelled','AbortError'));xhr.send(chunk)})}
   const finish=await fetch(endpoint('api/upload-finish',{id:session.ID},itemRoot),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Hamster-Browser':'1'},body:'{}',signal:transferController.signal});if(!finish.ok)throw Error((await finish.text()).trim());
   completed++;uploaded.add(file);
  }catch(e){
   if(e.name==='AbortError')throw e;
   const failure={relative,error:uploadError(e)};
   if(failure.error.includes('网络')){failed.unshift(failure);break}
   failed.push(failure);
  }
 }}catch(e){failed.unshift(e.name==='AbortError'?'已取消，断点保留 7 天；重新选择相同文件或文件夹继续。':uploadError(e))}
 finally{
  mutating=false;uploadRequest=null;transferController=null;$('uploadProgress').hidden=true;$('uploadInput').value='';$('uploadFolderInput').value='';
  // A cancellation or a lost connection can leave many files unattempted.
  // The error list explains the interruption, not the number of files left.
  const values={done:completed,failed:files.length-completed,
   errors:()=>failed.slice(0,5).map(item=>typeof item==='string'?explorerText(item):item.relative+'：'+explorerText(item.error)).join('；'),
   more:()=>failed.length>5?explorerText('；其余项目请重新选择后续传'):''};
  const message=!failed.length?'上传完成 {done} 项':files.length?'上传完成 {done} 项；未完成 {failed} 项：{errors}{more}':'{errors}{more}';
  if(failed.length){
    const name=file=>uploadRelativePaths.get(file)||file.webkitRelativePath||file.name;
    const pending=files.filter(file=>!uploaded.has(file)).map(name);
    saveTransferDetails([...uploaded].map(name),pending.length?pending:directories);
  }
  await refreshAfterOperation(message,values,{},Boolean(failed.length),Boolean(failed.length));actions();
 }
}
function initializeExplorerUpgrades(){
 initializeQuickExtraction();
 initializeExplorerResourceDrag();
 $('copy').onclick=()=>copySelectedResources('copy');$('cut').onclick=()=>copySelectedResources('move');$('paste').onclick=()=>pasteSelectedResources();syncResourceClipboard();
 $('toolboxLaunchClose').onclick=()=>$('toolboxLaunchDialog').close();
 $('copyTo').onclick=()=>openTransferPicker('copy');$('move').onclick=()=>openTransferPicker('move');
 $('moveSave').onclick=async()=>{if(!moveReady||mutating)return;const items=selected(),target=movePath;$('moveDialog').close();await transferResources(items,target,transferAction)};
 $('pauseTransfer').onclick=toggleTransferPause;
 $('undoFile').onclick=()=>replayFiles(false);
 $('redoFile').onclick=()=>replayFiles(true);
 $('cancelUpload').onclick=cancelTransfer;
 $('lastTransferDetails').onclick=$('noticeDetails').onclick=showTransferDetails;
 $('uploadInput').onchange=()=>uploadResumableFiles([...$('uploadInput').files]);$('uploadFolder').onclick=()=>$('uploadFolderInput').click();$('uploadFolderInput').onchange=()=>uploadResumableFiles([...$('uploadFolderInput').files]);
 $('entries').addEventListener('dragover',event=>{if(writable()&&path&&!mutating)event.preventDefault()});$('entries').addEventListener('drop',async event=>{
  if(!writable()||!path||mutating)return;event.preventDefault();const originalPath=path,originalRoot=root,files=[],directories=[];
  const collect=async(entry,prefix='')=>{const relative=prefix+entry.name;if(entry.isFile){const file=await new Promise((resolve,reject)=>entry.file(resolve,reject));uploadRelativePaths.set(file,relative);files.push(file)}else if(entry.isDirectory){directories.push(relative);const reader=entry.createReader();for(;;){const entries=await new Promise((resolve,reject)=>reader.readEntries(resolve,reject));if(!entries.length)break;for(const child of entries)await collect(child,relative+'/')}}};
  try{const entries=[...(event.dataTransfer?.items||[])].map(item=>item.webkitGetAsEntry?.()).filter(Boolean);if(entries.length){for(const entry of entries)await collect(entry)}else files.push(...(event.dataTransfer?.files||[]));if(path!==originalPath||root!==originalRoot){say('目标目录已变化，请重新拖入文件。',true);return}await uploadResumableFiles(files,directories)}catch(e){say('读取拖入的文件夹失败：{error}',true,false,{error:()=>explorerText(e.message)})}
 });
}
