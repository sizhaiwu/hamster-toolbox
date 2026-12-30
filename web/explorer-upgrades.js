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
  if(state.TaskID!==ctx.taskID){explorerOperations.finish(ctx.operationRow,{failed:true,done:0});ctx.status='changed';ctx.planID='';setExplorerCopy($('quickExtractError'),'解压任务已在其他页面更新，请重新扫描。');return}
  ctx.status=state.Status;const operation=state.Operation,progress=$('quickExtractProgress');progress.hidden=!['scanning','running'].includes(state.Status);
  if(state.Status==='running'){
    if(!ctx.operationRow||ctx.operationRow.result)ctx.operationRow=explorerOperations.begin('解压',ctx.item.Name);
    explorerOperations.update(ctx.operationRow,0,operation?.PercentKnown?operation.Percent:0);
  }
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
   explorerOperations.finish(ctx.operationRow,{done:result.Success||0,failed:!!(result.Failed||state.Error||state.Status==='error'),cancelled:state.Status==='cancelled',skipped:result.Skipped});
   const summary='{status} · 成功 {done} · 跳过 {skipped} · 失败 {failed}',counts={status:()=>explorerText(state.Status==='cancelled'?'已停止':state.Status==='error'?'解压失败':'任务完成'),done:result.Success||0,skipped:result.Skipped||0,failed:result.Failed||0};setExplorerCopy($('quickExtractStatus'),summary,counts);
   if(state.Error)setExplorerCopy($('quickExtractError'),state.Error);
   $('quickExtractOpenOutput').hidden=!(ctx.target&&(result.Success||result.Skipped));
   if(!ctx.notified){ctx.notified=true;if(sameBrowserPath(path,ctx.parent)&&root===ctx.root)await navigate(path,{remember:false,page:offset,force:true,reuseFolderSizes:true});if(!$('quickExtractDialog').open)say(summary,Boolean(result.Failed||state.Error),false,counts);}
  }
 }catch(e){if(quickExtractCurrent(ctx)&&e.name!=='AbortError'){if(e.status===401||e.status===403){ctx.status='expired';ctx.planID='';explorerOperations.finish(ctx.operationRow,{done:0,failed:true})}setExplorerCopy($('quickExtractError'),'状态读取失败：{error}；已开始的任务会继续运行，可稍后重试或在任务历史查看。',{error:()=>explorerText(e.message)})}}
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
 $('quickExtractRun').onclick=async()=>{const ctx=quickExtract;if(!ctx?.planID||quickExtractLocked())return;ctx.request=true;updateQuickExtractControls();setExplorerCopy($('quickExtractError'),'');try{await quickExtractAPI('execute',{PlanID:ctx.planID},ctx.controller.signal);if(quickExtractCurrent(ctx)){ctx.status='running';ctx.planID='';ctx.operationRow=explorerOperations.begin('解压',ctx.item.Name);await pollQuickExtract(ctx)}}catch(e){if(quickExtractCurrent(ctx))setExplorerCopy($('quickExtractError'),e.message)}finally{if(quickExtractCurrent(ctx)){ctx.request=false;updateQuickExtractControls()}}};
 $('quickExtractCancel').onclick=async()=>{const ctx=quickExtract;if(!ctx?.taskID||ctx.request)return;ctx.request=true;updateQuickExtractControls();try{await quickExtractAPI('cancel',{TaskID:ctx.taskID},ctx.controller.signal);if(quickExtractCurrent(ctx))await pollQuickExtract(ctx)}catch(e){if(quickExtractCurrent(ctx))setExplorerCopy($('quickExtractError'),e.message)}finally{if(quickExtractCurrent(ctx)){ctx.request=false;updateQuickExtractControls()}}};
 $('quickExtractOpenOutput').onclick=()=>{const ctx=quickExtract;if(!ctx?.target)return;$('quickExtractDialog').close();navigate(ctx.target,{remember:true})};
 $('quickExtractAdvanced').onclick=()=>{if(quickExtract?.item)openFullArchiveExtraction(quickExtract.item)};
 window.addEventListener('pagehide',()=>{if(quickExtract){clearTimeout(quickExtract.timer);quickExtract.controller.abort()}});
}
function canPreviewPage(step){return !showAll&&(step<0?offset>0:offset+rows.length<total)}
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
   rows=candidates;total=data.Total;offset=data.Offset??next;selection.clear();render();rememberTab();persistTabs();syncExplorerPagination();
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
let markedCut=null;
function syncCutMarks(clip){
 // A cut belongs to the source paths across tabs and reloads, independent of
 // the current selection. A partial move replaces the clipboard with leftovers.
 const source=clip?.action==='move'&&clip.root===root?clip:null;
 if(!source&&!markedCut)return;
 if(markedCut?.source!==source)markedCut=source?{source,paths:new Set(source.items.map(item=>explorerDragPath(item.Path)))}:null;
 for(const row of selectionCards){
   const cut=Boolean(markedCut?.paths.has(row.cutPath??=explorerDragPath(row.path)));
   if(cut===Boolean(row.cutMark))continue;
   row.card.classList.toggle('clipboard-cut',cut);
   if(cut){
     const mark=document.createElement('span');
     mark.className='entry-cut-mark';mark.append(controlIcon('cut'));
     row.open.querySelector('.entry-icon').append(mark);row.cutMark=mark;
     row.open.setAttribute('aria-describedby','clipboardStatus');
   }else{
     row.cutMark.remove();row.cutMark=null;
     row.open.removeAttribute('aria-describedby');
   }
 }
}
function cancelPendingCut(){
 const clip=resourceClipboard;
 if(clip?.action!=='move'||localTransferUses(clip)||window.explorerPanes?.other('using',clip))return false;
 resourceClipboard=null;
 window.explorerPanes?.notify('clipboard',null);
 if(clip.notice===noticeRevision)say('');
 return true;
}
// Hold the exact snapshots the user saw, never re-list by path on expiry.
// A pane, the shared clipboard and each queued transfer have independent
// lifetimes. Renew without waiting behind a paused transfer's write lock.
const transferLeases=new Set();
let paneLease,clipboardLease,leasedClipboard,leaseTimer;
function renewTransferLeases(){
 const Renew=Array.from(transferLeases,l=>l.id).filter(Boolean);
 if(Renew.length)void api('transfer-lease',{Renew},'').catch(()=>{});
}
function releaseTransferLease(lease,replace=false){
 if(!lease||!transferLeases.delete(lease))return;
 if(!transferLeases.size){clearInterval(leaseTimer);leaseTimer=null}
 if(replace)return lease.id;
 if(lease.id)void api('transfer-lease',{Release:[lease.id]},'').catch(()=>{});
}
function holdTransferLease(items,batch,release){
 if(!local||!boot?.TransferLeases||!batch&&!items?.length)return;
 const lease={id:''};
 transferLeases.add(lease);
 if(!leaseTimer)leaseTimer=setInterval(renewTransferLeases,120000);
 lease.ready=(async()=>{
   for(let i=0;i<(batch?1:items.length);i+=16384){
     const body=batch?{Batch:batch,Release:release?[release]:undefined}:{Versions:items.slice(i,i+16384).map(item=>item.Version),Append:lease.id};
     const data=await api('transfer-lease',body,'');
     if(!data.ID)break;
     if(!transferLeases.has(lease)){
       void api('transfer-lease',{Release:[data.ID]},'').catch(()=>{});
       return;
     }
     lease.id=data.ID;
   }
 })().catch(()=>{}); // Cache limits and older servers retain normal validation.
 return lease;
}
function holdListingReferences(data){
 const release=releaseTransferLease(paneLease,!!data.ReferenceBatch);
 paneLease=holdTransferLease(null,data.ReferenceBatch,release);
}
function syncClipboardLease(clip){
 if(window.explorerPanes?.child||leasedClipboard===clip)return;
 leasedClipboard=clip;
 const old=clipboardLease;
 clipboardLease=holdTransferLease(clip?.items);
 if(clipboardLease)void clipboardLease.ready.then(()=>releaseTransferLease(old));
 else releaseTransferLease(old);
}
function clearTransferLeases(){
 for(const lease of transferLeases)releaseTransferLease(lease);
 leasedClipboard=clipboardLease=paneLease=null;
}
window.addEventListener('pagehide',event=>{if(!event.persisted)clearTransferLeases()});
function syncResourceClipboard(){
 syncClipboardLease(resourceClipboard);
 const items=selected(),stable=items.length>0&&items.every(item=>item.Version&&item.Kind!=='drive'),ready=!loading&&!mutating;
 $('copy').hidden=$('cut').hidden=!items.length;$('copy').disabled=$('cut').disabled=!stable||!ready||!writable();
 $('paste').disabled=!canPasteResources();
 const clip=resourceClipboard,values={count:clip?.items.length,names:locale=>clip?.items.slice(0,3).map(item=>item.Name).join(!locale||/^(zh|ja)/.test(locale)?'、':', ')};
 syncCutMarks(clip);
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
 resourceClipboard={action,root,items:items.map(x=>({...x}))};syncResourceClipboard();
 window.explorerPanes?.notify('clipboard',resourceClipboard);
 say(action==='move'?'已剪切 {count} 项；进入目标目录后点击顶部“粘贴”，或右键目录粘贴。':'已复制 {count} 项；进入目标目录后点击顶部“粘贴”，或右键目录粘贴。',false,false,{count:items.length});
 resourceClipboard.notice=noticeRevision;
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
    $(id).hidden=!local||!stack.length;
    $(id).disabled=mutating||transferBusy()||loading||!stack.length;
  }
  explorerOperations.render();
}
// The toolbar links to the latest interruption. Each retained operation
// owns its details and may hand its original reference lease to one retry.
let lastTransferDetails=null;
function expireRetry(details){
  clearTimeout(details.timer);
  releaseTransferLease(details.lease);details.lease=null;
  const job=details.move||details.copy;
  if(job)job.retry=[];
}
function discardTransferDetails(details){
  if(!details)return;
  expireRetry(details);
  if(details===lastTransferDetails){
    lastTransferDetails=null;$('lastTransferDetails').hidden=$('noticeDetails').hidden=true;
  }
}
function saveTransferDetails(done,pending,skipped=[],backups=[],move=null,copy=null){
  const retry=(move||copy)?.retry;
  const details={done,pending,skipped,backups,move,copy,lease:holdTransferLease(retry)};
  if(retry?.length)details.timer=setTimeout(()=>expireRetry(details),30*60*1000);
  lastTransferDetails=details;
  $('lastTransferDetails').hidden=false;
  $('noticeDetails').onclick=()=>showTransferDetails();
  return details;
}
function showTransferDetails(details=lastTransferDetails){
  if(!details)return;
  const {done=[],pending=[],skipped=[],backups,move}=details;
  $('moreActions').open=false;
  const dialog=document.createElement('dialog'),heading=document.createElement('h2');
  dialog.className='transfer-details explorer-dialog';
  const job=move||details.copy;
  const title=details.completed?'备份位置（{count}）':details===lastTransferDetails?'上次中断的传输':'传输未全部完成';
  setExplorerCopy(heading,title,{count:backups.length});
  explorerCopyAttribute(dialog,'aria-label',title,{count:backups.length});
  const groups=document.createElement('div'),paths=document.createElement('textarea');
  groups.className='transfer-groups';paths.readOnly=true;paths.spellcheck=false;paths.translate=false;
  const sections=move?[
    ['问题位置与原因（{count}）',move.issues,issue=>issue.path+'\n'+moveIssueText(issue)],
    ['未完成或需核对（{count}）',pending],['未开始（{count}）',move.waiting],
    ['已移动的目录（{count}）',move.folders],['已单独移动的文件（{count}）',move.files],
    ['未完成目录中已移走的文件（{count}）',move.partial]
  ]:[['未完成或需核对（{count}）',pending],['已完成（{count}）',done]];
  sections.push(['已跳过（{count}）',skipped],['备份位置（{count}）',backups]);
  const actions=document.createElement('div');actions.className='dialog-actions';
  let retry;
  if(job?.retry.length&&local&&root===job.root){
    // Only offer the original, untouched selections with their original versions.
    // Show the exact list and destination before starting a fresh conflict policy.
    sections.push(['可重试（{count}）',job.retry,item=>item.Path]);
    retry=explorerAction(move?'重试移动 {count} 项':'重试复制 {count} 项',()=>{
      if(mutating||loading||!local||root!==job.root||!job.retry.length)return;
      const items=job.retry,clip=resourceClipboard?.items===items?resourceClipboard:null;
      dialog.close();
      transferResources(items,job.target,move?'move':'copy',job.root,clip,details);
    },'primary',{count:job.retry.length});
    actions.append(retry);
  }
  for(const [label,entries,format] of details.completed?[]:sections){
    if(!entries.length)continue;
    const values={count:entries.length};
    const action=explorerAction(label,()=>{
      for(const tab of groups.children)tab.setAttribute('aria-pressed',String(tab===action));
      explorerCopyAttribute(paths,'aria-label',label,values);
      if(retry)retry.hidden=entries!==job.retry;
      paths.value=format?entries.map(format).join(entries===move?.issues?'\n\n':'\n'):entries.join('\n');
      paths.scrollTop=0;
    },'',values);
    groups.append(action);
  }
  actions.append(explorerAction('关闭',()=>dialog.close()));
  dialog.append(heading);
  if(job&&local){
    const destination=document.createElement('p');
    setExplorerCopy(destination,move?'移动目标：{path}':'复制目标：{path}',{path:job.target});dialog.append(destination);
  }
  if(details.completed){
    explorerCopyAttribute(paths,'aria-label',title,{count:backups.length});
    paths.value=backups.join('\n');
  }else dialog.append(groups);
  dialog.append(paths,actions);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);groups.firstElementChild?.click();dialog.showModal();
}
function moveIssueText(issue){
  const kind={access:'访问被拒绝，请检查文件占用、权限和只读属性。',busy:'文件或目录正在使用，请先关闭占用它的程序。','not-empty':'目录内仍有内容，已保留该目录。'}[issue.kind];
  const reason=()=>kind?explorerText(kind):transferErrorText(issue.error);
  if(issue.cleanup&&kind)return explorerText(issue.dir?'未能清理源目录。{reason}':'副本已保存，源文件已保留。{reason}',{reason});
  return reason();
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
async function replayFiles(redo,group){
  const source=redo?fileRedo:fileUndo,target=redo?fileUndo:fileRedo;
  const tokens=group||source.at(-1);
  if(!local||mutating||transferBusy()||loading||!tokens?.length||!source.includes(tokens))return;
  closeContextMenu();mutating=true;actions();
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
    // A panel command can refer to an older operation. Keep the identity
    // of a fully replayed group so redo targets the same row.
    if(completed&&completed===tokens.length){
      source.splice(source.indexOf(tokens),1);
      target.push(tokens.reverse());
    }else{
      if(completed)target.push(tokens.splice(-completed).reverse());
      if(!tokens.length)source.splice(source.indexOf(tokens),1);
    }
    if(completed)pendingMovedSelection=null;
    mutating=false;
    if(failure)await refreshAfterOperation('{error}',{error:()=>transferErrorText(failure)},{page:offset},true);
    else await refreshAfterOperation(redo?'已重做文件操作':'已撤销文件操作',{},{page:offset});
    actions();
  }
}
// Transfers own their source versions, destination and controls. Unlike a
// foreground mutation, they must never lock navigation or reuse the next tab.
const pendingTransfers=[];
let runningTransfer=null;
function transferBusy(){return !!transferController||pendingTransfers.length>0}
const transferConflictNotice='此项目正用于传输，请等待传输完成后重试';
function transferPathKey(value){
 // Shared paths always use slashes, including on a Windows server.
 return !local&&boot?.Platform==='windows'?explorerDragPath(value).toLowerCase():explorerDragPath(value);
}
function uploadRelativeName(file){return uploadRelativePaths.get(file)||file.webkitRelativePath||file.name}
// Keep exact paths separate from their parents. Moving a folder must protect
// its contents, but moving a file must not freeze its siblings. Counts handle
// nested selections, duplicate targets and partially completed batches.
function transferPathIndex(items,target,directories){
 const paths=new Map(),parents=new Map();
 function adjust(map,key,delta){
   const count=(map.get(key)||0)+delta;
   if(count)map.set(key,count);else map.delete(key);
 }
 function track(value,delta){
   const key=transferPathKey(value);
   adjust(paths,key,delta);
   for(let i=key.indexOf('/');i>=0;i=key.indexOf('/',i+1))adjust(parents,key.slice(0,i),delta);
 }
 function reserve(item,delta){
   if(item.Path)track(item.Path,delta);
   const name=typeof item==='string'?item:item.Path?item.Name:uploadRelativeName(item);
   track(join(target,name),delta);
 }
 for(const item of items)reserve(item,1);
 for(const dir of directories)reserve(dir,1);
 return {
   has(key,includeChildren){
     if(paths.has(key)||includeChildren&&parents.has(key))return true;
     for(let i=key.indexOf('/');i>=0;i=key.indexOf('/',i+1))if(paths.has(key.slice(0,i)))return true;
     return false;
   },
   release(item){reserve(item,-1)}
 };
}
function transferPathBusy(value,includeChildren=true,itemRoot=root){
 return localTransferPathBusy(value,includeChildren,itemRoot)||!!window.explorerPanes?.other('locked',value,includeChildren,itemRoot);
}
function localTransferPathBusy(value,includeChildren,itemRoot){
 if(!transferBusy())return false;
 const key=transferPathKey(value);
 if(transferController&&runningTransfer?.requestRoot===itemRoot&&runningTransfer.paths.has(key,includeChildren))return true;
 return pendingTransfers.some(job=>job.requestRoot===itemRoot&&job.paths.has(key,includeChildren));
}
function preserveMutationSelection(){
 if(runningTransfer?.requestRoot===root&&sameBrowserPath(path,runningTransfer.target))runningTransfer.keepSelection=true;
 if(movedSelectionFor(root,path))pendingMovedSelection=null;
}
let releaseFrame=0;
function releaseTransferItem(item){
 runningTransfer.paths.release(item);
 // Refresh only the affected commands, at most once per frame even when
 // the server completes a whole small-file batch in one response.
 if(!releaseFrame)releaseFrame=requestAnimationFrame(()=>{releaseFrame=0;updateMutationActions(selected())});
}
// Re-listing the same large folder for every moved item churns the server's
// bounded version cache. Coalesce those watch events until this batch ends.
function transferTouchesListing(state){
 return localTransferTouchesListing(state)||!!window.explorerPanes?.other('touches',state);
}
function localTransferTouchesListing(state){
 const job=runningTransfer;
 if(!job||state.root!==job.requestRoot||!transferController)return false;
 const folder=explorerDragPath(state.folder);
 if(job.touched.has(folder))return true;
 if(state.recursive&&state.search)for(const location of job.touched)if(!folder||location.startsWith(folder+'/'))return true;
 return false;
}
function localTransferUses(clip){
 return runningTransfer?.clipboard===clip||pendingTransfers.some(job=>job.clipboard===clip);
}
function enqueueExplorerTransfer(label,items,requestRoot,target,run,clipboard=null,directories=[],retained=null){
 if(mutating||!items.length)return;
 if(clipboard?.action==='move'&&(localTransferUses(clipboard)||window.explorerPanes?.other('using',clipboard)))return;
 return new Promise((resolve,reject)=>{
   const touched=new Set([explorerDragPath(target)]);
   for(const item of items)if(item.Path)touched.add(explorerDragPath(explorerDragParent(item.Path)));
   const job={items,requestRoot,target,touched,run,resolve,reject,clipboard,paths:transferPathIndex(items,target,directories),tab:activeFileTab,revision:requestID,notice:noticeRevision};
   if(items[0].Version)job.lease=retained||holdTransferLease(items);
   job.cancel=()=>{
     const index=pendingTransfers.indexOf(job);
     if(index<0)return;
     pendingTransfers.splice(index,1);
     releaseTransferLease(job.lease);
     window.explorerPanes?.notify('update');
     explorerOperations.finish(job.task,{cancelled:true,done:0});
     actions();resolve();
   };
   job.task=explorerOperations.queueTransfer(label,items,job.cancel);
   pendingTransfers.push(job);
   window.explorerPanes?.notify('update');
   if(runningTransfer){actions();say('已加入传输队列')}
   else void runExplorerTransfers();
 });
}
async function runExplorerTransfers(){
 while(pendingTransfers.length){
   const job=runningTransfer=pendingTransfers.shift();
   transferController=new AbortController();
   explorerOperations.beginTransfer(job.task,job.items);
   actions();
   try{await job.run(job.task);job.resolve()}
   catch(error){
     explorerOperations.finish(job.task,{failed:true,done:0,error:error.message});
     job.reject(error);
   }finally{
     if(job.task.details?.lease)void job.task.details.lease.ready.then(()=>releaseTransferLease(job.lease));
     else releaseTransferLease(job.lease);
     transferController=null;runningTransfer=null;clearTransferPause();actions();
     window.explorerPanes?.notify('update');
   }
 }
}
function discardExplorerTransfers(){
 for(const job of [...pendingTransfers])job.cancel();
 if(!runningTransfer)return;
 runningTransfer.discarded=true;
 transferController?.abort();uploadRequest?.abort();
}
function refreshTransferResult(message,values,failed,details){
 const job=runningTransfer;
 const here=!viewingRecycleBin()&&root===job.requestRoot;
 const original=here&&job.tab===activeFileTab&&job.revision===requestID;
 const destination=here&&sameBrowserPath(path,job.target);
 // Never cancel a newer navigation or dismiss a viewer, menu or rename.
 // A watch recheck can update affected rows later without moving focus.
 if((original||destination)&&!liveDirectoryBlocked()&&!document.activeElement?.matches('input,textarea,select,[contenteditable]')){
   return refreshAfterOperation(message,values,{page:offset,scroll:window.scrollY},failed,details);
 }
 say(message,failed,false,values);
 if(details)$('noticeDetails').hidden=false;
 if(here&&!loading&&(original||destination||job.items.some(item=>item.Path&&sameBrowserPath(explorerDragParent(item.Path),path))))scheduleLiveDirectory(true,100);
}
let cancelRequested=false,releaseQueue=null;
function waitTransferTurn(signal){
  if(signal.aborted)throw new DOMException('cancelled','AbortError');
  if(!pausedTransfer)return;
  return new Promise((resolve,reject)=>{
    const cancel=()=>{releaseQueue=null;reject(new DOMException('cancelled','AbortError'))};
    releaseQueue=()=>{releaseQueue=null;signal.removeEventListener('abort',cancel);resolve()};
    signal.addEventListener('abort',cancel,{once:true});
  });
}
async function cancelTransfer(){
  if(!activeTransferID){
    transferController?.abort();uploadRequest?.abort();return;
  }
  const id=activeTransferID;
  if(cancelRequested)return;
  cancelRequested=true;
  $('cancelUpload').disabled=$('pauseTransfer').disabled=true;
  explorerOperations.controls();
  say('正在取消传输，正在核对已完成的项目…',false,true);
  // Keep the response stream alive for the committed paths and undo token.
  try{await api('transfer-control',{ID:id,Cancel:true},runningTransfer.requestRoot)}
  catch(e){
    if(id!==activeTransferID)return;
    if(e.status===404)return;
    cancelRequested=false;
    $('cancelUpload').disabled=$('pauseTransfer').disabled=false;
    explorerOperations.controls();
    say(e.message,true);
  }
}
let activeTransferID='',pausedTransfer=false;
function clearTransferPause(finished=true){
  cancelRequested=false;
  $('cancelUpload').disabled=false;
  activeTransferID='';
  if(finished){pausedTransfer=false;releaseQueue?.();$('pauseTransfer').hidden=true}
  $('pauseTransfer').disabled=false;
  if(finished)setExplorerCopy($('pauseTransfer'),'暂停');
}
async function toggleTransferPause(){
  const id=activeTransferID,button=$('pauseTransfer'),pause=!pausedTransfer,controller=transferController;
  if(!controller||button.disabled||controller.signal.aborted)return;
  button.disabled=true;
  explorerOperations.controls();
  try{
    if(id)await api('transfer-control',{ID:id,Paused:pause},runningTransfer.requestRoot);
    if(controller!==transferController||id!==activeTransferID||cancelRequested)return;
    pausedTransfer=pause;
    if(!pause)releaseQueue?.();
    say(pause?'传输已暂停':'正在继续传输…',false,true);
  }catch(error){if(id===activeTransferID&&error.status!==404)say(error.message,true)}
  finally{if(controller===transferController&&!cancelRequested){button.disabled=false;explorerOperations.controls()}}
}
// Plan the whole selection before writing. Conflicts are referenced by position
// within a short-lived server plan, never by a path typed into the dialog.
async function previewTransfer(items,target,action,requestRoot,signal,plans){
 if(!boot.TransferPreview)return;
 const lease=runningTransfer?.lease;
 if(lease)await lease.ready;
 const rows=[],first=new Map();
 // An item already in the destination owns its name, even if it occurs
 // later in recursive search results. Reserve names across all batches.
 const key=name=>separator()==='\\'||['windows','darwin'].includes(boot.Platform)?name.toUpperCase():name;
 for(const item of items){
   const name=key(item.Name);
   if(!first.has(name)||sameBrowserPath(item.Path,join(target,item.Name)))first.set(name,item);
 }
 let firstPlan;
 explorerOperations.phase('正在检查同名项目');
 for(let start=0;start<items.length;start+=64){
  await waitTransferTurn(signal);
  const duplicates=[];
  const batch=items.slice(start,start+64).map((item,i)=>{
   const {Path,Version,Name}=item;
   if(first.get(key(Name))!==item)duplicates.push(i);
   return {Path,Version,Target:join(target,Name)};
  });
  // The first live plan ties later batches to the same keep-both name index.
  const data=await api('transfer-preview',{Action:action,Items:batch,Continue:firstPlan,...(duplicates.length&&{Duplicates:duplicates}),...(lease?.id&&{Lease:lease.id})},requestRoot,signal);
  for(const plan of data.Plans||[]){
   const index=start+plan.Index;
   plans.set(index,plan);
   if(plan.Error)continue;
   firstPlan??=plan.ID;
   plan.Policies=[];
   if(duplicates.includes(plan.Index)){
    const item=items[index];
    plan.Policies.push('rename');
    rows.push({name:item.Path,conflict:item,peer:first.get(key(item.Name)),choices:['rename','skip'],plan,position:0});
    continue;
   }
   for(const conflict of plan.Conflicts||[]){
    const choices=['rename','overwrite','skip'].filter(policy=>{
     if(policy==='overwrite')return !conflict.Same&&!!conflict.Dir===!!conflict.ExistingDir;
     return policy!=='rename'||!conflict.Same||action!=='move';
    });
    const name=items[index].Name+(conflict.Rel&&conflict.Rel!=='.'?separator()+conflict.Rel.split('/').join(separator()):'');
    const position=plan.Policies.push(choices[0])-1;
    rows.push({name,conflict,choices,plan,position});
   }
  }
 }
 if(rows.length){
  explorerOperations.phase('等待确认');
  if(!await chooseTransferPlans(rows,target,signal,requestRoot)){
   transferController.abort();
   throw new DOMException('cancelled','AbortError');
  }
 }
}

function chooseTransferPlans(rows,target,signal,requestRoot){
 return new Promise(resolve=>{
  const element=(tag,cls)=>{const e=document.createElement(tag);e.className=cls;return e};
  const dialog=element('dialog','transfer-conflict-dialog transfer-comparison explorer-dialog');
  const heading=element('h2','');heading.id='transferComparisonTitle';
  dialog.setAttribute('aria-labelledby',heading.id);
  setExplorerCopy(heading,'有些名称已被占用');
  const folder=local?target:[sharedLocationName(requestRoot),target].filter(Boolean).join('/');
  const summary=element('p','conflict-summary');summary.title=folder;
  setExplorerCopy(summary,'“{folder}”中有 {count} 个同名项目。',{folder,count:rows.length});
  const bulk=element('div','conflict-bulk'),list=element('div','conflict-list');
  list.setAttribute('role','list');list.tabIndex=0;
  const options=[['rename','保留两份','全部保留两份'],['overwrite','替换','全部替换'],['skip','跳过','全部跳过同名项']];
  const mounted=[];
  const retention=element('div','conflict-retention'),keep=element('input',''),retentionLabel=element('label','');
  keep.type='checkbox';keep.id='keepReplacedFiles';
  const cost=element('span',''),warning=explorerMessage('不保留旧文件，本次传输无法撤销。');
  retentionLabel.append(keep,explorerMessage('保留被替换的旧文件以便撤销'),cost);
  retention.append(retentionLabel,warning);
  function updateRetention(){
   if(!local)return;
   let count=0,size=0;
   for(const row of rows)if(row.plan.Policies[row.position]==='overwrite'){
    count++;size+=row.conflict.ExistingSize||0;
   }
   retention.hidden=!count;
   cost.textContent='('+bytes(size)+')';
   warning.hidden=keep.checked;
   const label=count&&!keep.checked?'替换且不备份':'继续';
   setExplorerCopy(proceed,label);
   explorerCopyAttribute(proceed,'title',label);
  }
  keep.onchange=updateRetention;
  function refreshChoice(row){
   for(const button of row.group.children)button.setAttribute('aria-pressed',String(button.dataset.policy===row.plan.Policies[row.position]));
  }
  for(const [policy,,label]of options){
   const button=explorerAction(label,()=>{
    for(const row of rows)if(row.choices.includes(policy))row.plan.Policies[row.position]=policy;
    for(const row of mounted)refreshChoice(row);
    updateRetention();
   });
   button.dataset.policy=policy;
   button.disabled=!rows.some(row=>row.choices.includes(policy));
   bulk.append(button);
  }
  function renderRow(row){
   const {name,conflict:c,choices,position,plan}=row;
   const item=element('div','conflict-row'),info=element('div','conflict-info');
   item.setAttribute('role','listitem');
   const title=element('div','conflict-name');
   const pathLabel=document.createElement('bdi');
   pathLabel.textContent=name;title.append(pathLabel);title.title=name;info.append(title);
   const newer=Date.parse(c.Modified)-Date.parse(c.ExistingModified);
   for(const existing of [false,true]){
    const line=element('div','conflict-meta');
    if(existing&&row.peer){
     line.classList.add('conflict-name');line.title=row.peer.Path;
     line.append(explorerMessage('同批同名：{path}',{path:row.peer.Path}));
     info.append(line);continue;
    }
    const dir=existing?c.ExistingDir:c.Dir;
    line.append(explorerMessage(existing?'已有的：{size} · {date}':'此项目：{size} · {date}',{
     size:()=>dir?explorerText('文件夹'):bytes(existing?c.ExistingSize:c.Size),
     date:formatExplorerDate(existing?c.ExistingModified:c.Modified)
    }));
    if(existing?newer<0:newer>0){
     const badge=explorerMessage('较新');badge.className='conflict-newer';line.append(badge);
    }
    info.append(line);
   }
   const group=row.group=element('div','conflict-choices');
   group.setAttribute('role','group');group.setAttribute('aria-label',name);
   for(const [policy,label]of options){
    const button=explorerAction(label,()=>{plan.Policies[position]=policy;refreshChoice(row);updateRetention()});
    button.dataset.policy=policy;button.disabled=!choices.includes(policy);group.append(button);
   }
   refreshChoice(row);
   item.append(explorerIcon(explorerIconKind({Name:name,Dir:c.Dir})),info,group);
   return item;
  }
  // Decisions live in the plans. Keep overlapping rows (and keyboard focus)
  // intact when moving the window, including large scrollbar jumps.
  const limit=40,windowed=rows.length>limit;
  const before=element('div',''),after=element('div','');
  let start=0,height=0,observer;
  if(windowed){list.classList.add('windowed');list.append(before,after)}
  function mount(index){
   const row=rows[index],item=renderRow(row);
   item.setAttribute('aria-posinset',index+1);
   item.setAttribute('aria-setsize',rows.length);
   return item;
  }
  function unmount(row){
   row.group.parentElement.remove();row.group=null;
  }
  function draw(from){
   const end=Math.min(rows.length,from+limit);
   while(mounted.length&&start<from){unmount(mounted.shift());start++}
   while(mounted.length&&start+mounted.length>end)unmount(mounted.pop());
   if(!mounted.length)start=from;
   while(start>from){before.after(mount(--start));mounted.unshift(rows[start])}
   const batch=document.createDocumentFragment();
   for(let i=start+mounted.length;i<end;i++){batch.append(mount(i));mounted.push(rows[i])}
   list.insertBefore(batch,windowed?after:null);
   before.style.height=start*height+'px';
   after.style.height=(rows.length-end)*height+'px';
  }
  draw(0);
  function measure(){
   const next=(after.offsetTop-before.offsetTop-before.offsetHeight)/mounted.length;
   if(next<=0||next===height)return;
   const anchor=height?list.scrollTop/height:0;
   height=next;draw(start);list.scrollTop=anchor*height;
  }
  if(windowed)list.addEventListener('scroll',()=>{
   if(!height)return;
   const top=list.scrollTop,visible=Math.ceil(list.clientHeight/height);
   const from=Math.floor(top/height);
   if(from>=start+5&&from+visible<start+limit-5)return;
   const next=Math.max(0,Math.min(rows.length-limit,from-12));
   if(next!==start)draw(next);
  });
  const hint=element('div','hint conflict-hint');
  if(rows.some(row=>row.plan.Merge))hint.append(explorerMessage('同名文件夹会合并，子文件的冲突已列出。'));
  if(local)hint.append(retention);
  else if(rows.some(row=>row.choices.includes('overwrite')))hint.append(explorerMessage('替换前会校验副本，原文件保存在目标旁的 .toolbox-replaced-… 目录中。'));
  if(rows.some(row=>row.choices.length<3))hint.append(explorerMessage('批量操作只影响支持该选项的项目。'));
  let confirmed=false;
  const cancel=()=>dialog.close();
  const actions=element('div','dialog-actions');
  const proceed=explorerAction('继续',()=>{
   if(local&&!keep.checked){
    for(const {plan,position} of rows)if(plan.Policies[position]==='overwrite')plan.Policies[position]='replace';
   }
   confirmed=true;dialog.close();
  },'primary');
  updateRetention();
  actions.append(explorerAction('取消',cancel),proceed);
  dialog.append(heading,summary,bulk,list,hint,actions);
  dialog.addEventListener('close',()=>{
   observer?.disconnect();signal.removeEventListener('abort',cancel);dialog.remove();resolve(confirmed&&!signal.aborted);
  },{once:true});
  document.body.append(dialog);dialog.showModal();
  if(windowed){
   measure();
   if(window.ResizeObserver){observer=new ResizeObserver(measure);observer.observe(list)}
  }
  signal.addEventListener('abort',cancel,{once:true});
  if(signal.aborted)cancel();else list.focus({preventScroll:true});
 });
}

function chooseTransferConflict(item,other,action,signal){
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
  const abort=()=>dialog.close();
  dialog.append(actions);dialog.addEventListener('close',()=>{
    signal?.removeEventListener('abort',abort);dialog.remove();resolve(signal?.aborted?null:choice);
  },{once:true});
  document.body.append(dialog);dialog.showModal();
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 });
}
async function streamTransfer(item,target,action,requestRoot,signal,conflict='',expected='',batch=null,plan=null){
 const body=batch?{Target:target,Items:batch.files.map(({Path,Version})=>({Path,Version}))}:{Action:action,Path:item.Path,Target:target,Version:item.Version,Conflict:conflict,Expected:expected};
 if(plan)Object.assign(body,{Conflict:'planned',Plan:plan.ID,Policies:plan.Policies});
 const response=await fetch(endpoint(batch?'api/transfer-batch':'api/transfer',{},requestRoot),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Hamster-Browser':'1'},body:JSON.stringify(body),signal});
 if(response.status===401&&!signal.aborted)expireExplorerSession('transfer');
 if(response.status===409&&!conflict&&!plan){
   if(batch)return null;
   const error=Error('目标存在同名项目');error.conflict=true;error.other=response.json?await response.json():{};throw error;
 }
 if(!response.ok){
   const message=(await response.text()).trim();
   // The server rejected the item before starting the stream. Only the
   // existing independent-move check can let the remaining items proceed.
   if(boot.TransferPreview&&action==='move'&&response.status===400&&!batch)return {Error:message,CanContinue:true};
   throw Error(message);
 }
 const reader=response.body.getReader(),decoder=new TextDecoder();let pending='',finished=false;
 let result={};
 const consume=line=>{
   if(!line.trim())return;
   const data=JSON.parse(line);
   if(data.Error&&!data.Finished)throw Error(data.Error);
   if(data.Control){
     activeTransferID=data.Control;
     if($('pauseTransfer').hidden){$('pauseTransfer').hidden=false;explorerOperations.render()}
     // A pause between two requests can race the next control frame.
     if(pausedTransfer){pausedTransfer=false;void toggleTransferPause()}
   }
   if(data.Finished){
     if(data.SpaceRequired>0&&Number.isFinite(data.SpaceFree)){
       data[batch?'PartialError':'Error']=explorerText('目标空间不足，需 {need}，可用 {free}，当前项目尚未开始',{need:bytes(data.SpaceRequired),free:bytes(data.SpaceFree)});
     }
     finished=true;result=data;return
   }
   if(pausedTransfer||cancelRequested)return;
   explorerOperations.progress(data,batch);
   // Supersede a stale notice, never a newer result from a foreground write.
   if(data.Total>0&&(data.Phase==='verify'||data.Phase==='cleanup')&&($('noticeToast').hidden||runningTransfer.notice===noticeRevision)){
     const percent=Math.min(100,Math.floor(data.Done/data.Total*100));
     say(data.Phase==='verify'?'正在校验副本：{name} · {percent}%':'正在核对并清理源文件：{name} · {percent}%',false,true,{name:item.Name,percent});
   }
 };
 try{while(true){const {value,done}=await reader.read();pending+=decoder.decode(value||new Uint8Array(),{stream:!done});const lines=pending.split('\n');pending=lines.pop();for(const line of lines)consume(line);if(done)break}if(pending)consume(pending);if(!finished)throw Error('传输未完成，请核对目标目录。');return result}
 finally{
  if(cancelRequested&&transferController?.signal===signal)transferController.abort();
  clearTransferPause(false);if(!finished)await reader.cancel?.().catch(()=>{});reader.releaseLock();
 }
}
// Search results and desktop drops can contain nested sources or two items
// with the same destination. Never continue past a failure in such a plan.
function independentMoves(items,target){
 if(explorerDragSources(items).length!==items.length)return false;
 const destinations=new Set(items.map(item=>explorerDragPath(join(target,item.Name))));
 if(destinations.size!==items.length)return false;
 for(const item of items){
   if(item.Dir&&explorerDragPathWithin(item.Path,target))return false;
   const source=explorerDragPath(item.Path);
   for(let end=source.length;end>0;end=source.lastIndexOf('/',end-1)){
     if(destinations.has(source.slice(0,end)))return false;
   }
 }
 return true;
}
function transferResources(items,target,action,requestRoot=root,clipboard=null,details=lastTransferDetails){
 if(mutating||!items.length)return;
 const retry=(details?.move||details?.copy)?.retry===items;
 const snapshot=items.map(({Path,Name,Version,Dir,Size,Modified,Network})=>({Path,Name,Version,Dir,Size,Modified,Network}));
 const label=action==='copy'?'复制':clipboard?'剪切':'移动';
 const result=enqueueExplorerTransfer(label,snapshot,requestRoot,target,
   task=>executeExplorerTransfer(task,snapshot,target,action,requestRoot,clipboard),clipboard,[],retry?details.lease:null);
 if(retry&&result){
   details.lease=null; // The queued job now owns the lease.
   expireRetry(details);
 }
 return result;
}
async function executeExplorerTransfer(task,items,target,action,requestRoot,clipboard){
 const {signal}=transferController,policies=new Map(),plans=new Map(),backups=[],tokens=[];
 let index=0,message='',values={},bad=false,skipped=0,batchUntil=0,resumeAt=0,historyUnavailable=false,replaced=0;
 const donePaths=[],pendingPaths=[],skippedPaths=[],skippedItems=[],movedNames=[];
 const move=action==='move'?{target,root:requestRoot,issues:[],folders:[],files:[],partial:[],waiting:[],retry:[]}:null;
 let independent,attempting=false,stopped='',safeStart=0;
 function recordMoveIssue(item,result){
   const cancelled=result.Cancelled||signal.aborted;
   move.issues.push({path:result.FailedPath||item.Path,kind:cancelled?'':result.FailureKind,
     dir:result.FailedDir,cleanup:result.FailedPhase==='cleanup',
     error:cancelled?'已取消，已完成的副本保留。':result.Error});
   for(const file of result.CompletedPaths||[])move.partial.push(file);
   if(result.PendingPaths?.length){
     for(const file of result.PendingPaths)pendingPaths.push(file);
   }else pendingPaths.push(result.FailedPath||item.Path);
   if(!local||cancelled||(!result.CanContinue&&!result.CanRetry))return false;
   independent??=independentMoves(items,target);
   if(!independent)return false;
   if(result.CanRetry===true&&!result.History&&!result.Backup&&!result.CompletedPaths?.length)move.retry.push(item);
   return result.CanContinue===true;
 }
 function rememberResult(result){
   replaced+=result.Replaced||0;
   if(result.History)tokens.push(result.History);
   if(result.HistoryUnavailable)historyUnavailable=true;
   if(result.Backup)backups.push(result.Backup);
   for(const path of result.SkippedPaths||[])skippedPaths.push(path);
 }
 try{
  await previewTransfer(items,target,action,requestRoot,signal,plans);
  while(index<items.length){
   await waitTransferTurn(signal);
   const item=items[index];
   explorerOperations.next(index,item.Name);
   if(local&&action==='copy'&&index>=batchUntil&&items.length-index>=8){
     const batch=[];
     for(const entry of items.slice(index,index+64)){
       if(plans.has(index+batch.length)||entry.Dir||entry.Size>1048576||entry.Network)break;
       batch.push(entry);
     }
     if(batch.length>=8){
       batchUntil=index+batch.length;
       safeStart=batchUntil; // A disconnected stream may already have published files.
       const result=await streamTransfer(item,target,action,requestRoot,signal,'','',{files:batch,start:index,total:items.length});
       if(result){
         rememberResult(result);
         if(result.PartialError||result.Cancelled||result.Copied!==batch.length){
           const done=new Set(result.CompletedPaths||[]);
           if(result.SpaceRequired||Array.isArray(result.CompletedPaths)&&done.size===result.Copied)safeStart=index;
           for(const entry of batch)(done.has(entry.Path)?donePaths:pendingPaths).push(entry.Path);
           resumeAt=batchUntil;
           if(!pendingPaths.length)index=batchUntil;
           throw Error(result.Cancelled?'已取消，已完成的副本保留。':result.PartialError||'传输未完成，请核对目标目录。');
         }
         for(const entry of batch){
           donePaths.push(entry.Path);
           releaseTransferItem(entry);
         }
         index+=batch.length;
         continue;
       }
     }
   }
   attempting=true;
   const dest=join(target,item.Name);
   const plan=plans.get(index);
   let result,hadConflict=!!plan;
   try{
    safeStart=index+1;
    if(plan?.Error)result={Error:plan.Error,CanContinue:true};
    else result=await streamTransfer(item,dest,action,requestRoot,signal,'','',null,plan);
    plans.delete(index);
   }
   catch(e){
    if(!e.conflict)throw e;
    // A collision that appeared after review must never inherit an older
    // decision. Re-scan it with the same checks before writing anything.
    if(boot.TransferPreview)throw Error('同名项目已变化，请重新检查冲突');
    hadConflict=true;
    explorerOperations.phase('等待确认');
    const key=[!!item.Dir,!!e.other.Dir,!!e.other.Same].join('/');
    const choice=policies.get(key)||await chooseTransferConflict(item,e.other,action,signal);
    if(!choice){transferController.abort();throw new DOMException('cancelled','AbortError')}
    await waitTransferTurn(signal);
    if(choice.apply)policies.set(key,choice);
    result=await streamTransfer(item,dest,action,requestRoot,signal,choice.policy,e.other.Expected);
   }
   rememberResult(result);
   releaseTransferItem(item);
   if(result.Cancelled)transferController.abort();
   skipped+=result.Skipped||0;
   attempting=false;
   if(result.Error||result.Cancelled){
     if(move){
       const proceed=recordMoveIssue(item,result);
       index++;
       if(!proceed)break;
       continue;
     }
     if(result.SpaceRequired&&!result.History&&!result.Backup&&!result.CompletedPaths?.length)safeStart=index;
     for(const path of result.CompletedPaths||[])donePaths.push(path);
     for(const path of result.PendingPaths||[])pendingPaths.push(path);
     if(!pendingPaths.length)pendingPaths.push(item.Path);
     throw Error(result.Cancelled?'已取消，已完成的副本保留。':result.Error);
   }
   if(!result.Skipped){
     donePaths.push(item.Path);
     if(move){
       (item.Dir?move.folders:move.files).push(item.Path);
       // Never infer the final name after a conflict (especially keep-both).
       const name=result.TargetName||(!hadConflict&&item.Name);
       if(name)movedNames.push(name);
     }
   }
   else {
     if(!result.SkippedPaths?.length)skippedPaths.push(item.Path);
     if(!result.History&&!result.HistoryUnavailable&&!result.Copied)skippedItems.push(item);
   }
   index++;
  }
  message='传输完成：{count} 项{skip}{backup}';values={count:index,skip:()=>skipped?explorerText('；跳过 {count} 个同名文件，移动时这些源文件保留',{count:skipped}):'',backup:()=>backups.length?explorerText('；已备份到 {count} 个位置',{count:backups.length}):''};
 }catch(e){
  bad=true;
  stopped=e.name==='AbortError'?'已取消，已完成的副本保留。':e.message;
  if(move){
    if(attempting)recordMoveIssue(items[index++],{Error:stopped});
  }else{
    // A partial item or batch already contributed its own paths. Append the
    // untouched tail without exceeding the engine's argument limit.
    const start=pendingPaths.length?(resumeAt||index+1):index;
    for(let i=start;i<items.length;i++)pendingPaths.push(items[i].Path);
    message='传输未全部完成：已完成 {count} 项；{error}';
    values={count:donePaths.length,error:()=>transferErrorText(stopped)};
  }
 }finally{
  if(runningTransfer.discarded){
    explorerOperations.finish(task,{cancelled:true,done:donePaths.length});
    return;
  }
  const unused=Array.from(plans.values(),plan=>plan.ID).filter(Boolean);
  for(let i=0;i<unused.length;i+=64)void api('transfer-preview',{Release:unused.slice(i,i+64)},requestRoot).catch(()=>{});
  if(move&&(bad||move.issues.length)){
    bad=true;
    const waiting=items.slice(index);
    move.waiting=waiting.map(item=>item.Path);
    if(local&&waiting.length&&(independent??independentMoves(items,target)))move.retry=move.retry.concat(waiting);
    message='移动未全部完成：已完成 {done}/{total} 项{partial}{waiting}{skip}。{error}';
    values={done:donePaths.length,total:items.length,
      partial:()=>move.partial.length?explorerText('；未完成目录中已移走 {count} 个文件',{count:move.partial.length}):'',
      waiting:()=>waiting.length?explorerText('；{count} 项未开始',{count:waiting.length}):'',
      skip:()=>skipped?explorerText('；跳过 {count} 个同名文件，移动时这些源文件保留',{count:skipped}):'',
      error:()=>stopped?transferErrorText(stopped):moveIssueText(move.issues.at(-1))};
  }
  if(move&&clipboard&&clipboard===resourceClipboard){
    // Do not paste completed or partially published items again.
    const remaining=bad?move.retry:skippedItems;
    resourceClipboard=remaining.length?{...clipboard,items:remaining}:null;
    window.explorerPanes?.notify('clipboard',resourceClipboard);
  }
  const interrupted=bad;
  if(interrupted){
    let copy=null;
    if(!move&&local){
      const completed=new Set(donePaths);
      const retry=safeStart<items.length&&independentMoves(items,target)?
        items.slice(safeStart).filter(item=>!completed.has(item.Path)):[];
      copy={target,root:requestRoot,retry};
    }
    task.details=saveTransferDetails(donePaths,pendingPaths,skippedPaths,backups,move,copy);
  }
  // A successful replacement must not discard an earlier retry snapshot.
  else if(backups.length)task.backupDetails={completed:true,backups};
  const details=interrupted||!!task.backupDetails;
  const backupDetails=task.backupDetails;
  if(backupDetails)$('noticeDetails').onclick=()=>showTransferDetails(backupDetails);
  if(replaced){
    // Never offer an undo for just the other items of this same transfer.
    tokens.length=0;fileRedo.length=0;
    const original=message,args=values;
    message='{result} · 已替换 {count} 个文件，未备份';
    values={result:()=>explorerText(original,args),count:replaced};
  }else if(historyUnavailable||tokens.length>2048){
    const original=message,args=values;
    message='{result}。本次无法完整撤销，请核对文件。';
    values={result:()=>explorerText(original,args)};bad=true;
    // Never offer an apparently complete undo for an incomplete token set.
    tokens.length=0;fileRedo.length=0;
  }
  rememberFileChange(tokens);clearTransferPause();transferController=null;
  // A user editing another item in the destination owns focus and selection.
  // Do not let a late transfer result replace a rename's explicit selection.
  const editingHere=root===requestRoot&&sameBrowserPath(path,target)&&
    (mutating||inlineRename||$('deleteDialog').open||runningTransfer.keepSelection);
  if(move)rememberMovedSelection(requestRoot,target,editingHere?[]:movedNames);
  explorerOperations.finish(task,{failed:bad,cancelled:signal.aborted,done:donePaths.length,skipped,tokens});
  await refreshTransferResult(message,values,bad,details);
 }
}
function pasteSelectedResources(target=path){
 if(!resourceClipboard){say('请先复制或剪切文件，再点击粘贴。',true);return}
 if(resourceClipboard.root!==root){say('请在同一共享范围内粘贴；本机可跨盘复制。',true);return}
 if(!canPasteResources(target)){say('请先打开可修改的目标目录，等待当前操作完成后再粘贴。',true);return}
 return transferResources(resourceClipboard.items,target,resourceClipboard.action,root,resourceClipboard)
}

// Use logical cells, including those outside the mounted viewport. The two
// open edges mirror getBoundingClientRect hit testing even in the gutters.
function explorerMarqueeGrid({left,top,width,height,stepX,stepY,columns,groups},count,keyAt){
 const sections=groups||[{start:0,end:count,top:0}];
 return (x0,y0,x1,y1,hit)=>{
  if(x1<=left||x0>=left+(columns-1)*stepX+width)return;
  const startColumn=columns===1?0:Math.max(0,Math.floor((x0-left-width)/stepX)+1);
  const endColumn=columns===1?1:Math.min(columns,Math.ceil((x1-left)/stepX));
  if(startColumn>=endColumn)return;
  // A group starts a fresh line after its heading. Skip preceding groups
  // without walking thousands of headers on every pointermove.
  let low=0,high=sections.length;
  while(low<high){
   const mid=(low+high)>>>1;
   if(top+sections[mid].top<=y0)low=mid+1;else high=mid;
  }
  for(let g=Math.max(0,low-1);g<sections.length;g++){
   const section=sections[g],origin=top+section.top;
   if(origin>=y1)break;
   const first=Math.max(0,Math.floor((y0-origin-height)/stepY)+1);
   const end=Math.min(Math.ceil((section.end-section.start)/columns),Math.ceil((y1-origin)/stepY));
   for(let row=first;row<end;row++){
    const base=section.start+row*columns,limit=Math.min(base+endColumn,section.end);
    for(let i=base+startColumn;i<limit;i++)hit(keyAt(i));
   }
  }
 };
}
function explorerMarqueeBounds(rect,left){
 if(listingWindow?.photos)return listingWindow.marquee(rect,left);
 const cell=listingWindow?.geometry();
 if(!cell)return;
 const top=cell.top-rect.top;
 const grid=explorerMarqueeGrid({...cell,left:cell.left-left,top},rows.length,i=>rows[i].Path);
 // An expanded folder adds a variable-height panel between two list rows.
 // Measure that interval directly. The next sibling may be a heading or
 // a spacer, and the preceding groups use up space before the folder.
 const panel=expandedFolder?.panel,next=panel?.nextElementSibling;
 if(!next)return grid;
 const from=panel.getBoundingClientRect().top-rect.top;
 const extra=next.getBoundingClientRect().top-rect.top-from;
 const logical=y=>y<=from?y:Math.max(from,y-extra);
 return (x0,y0,x1,y1,hit)=>grid(x0,logical(y0),x1,logical(y1),hit);
}

// Work in viewport pixels so a zoomed listing and its fixed overlay agree.
// Cache row rectangles in content coordinates. Scrolling then only moves the
// origin, without remeasuring every row on every pointer event.
function bindExplorerMarquee(container,{enabled,blank,items,bounds:virtualBounds,selection,apply,top=()=>0,focusTarget}){
 let cancel=null,suppressClick=false;
 const swallow=event=>{
  if(suppressClick&&(event.detail||event.pointerType)){event.preventDefault();event.stopImmediatePropagation()}
 };
 container.addEventListener('click',swallow,true);
 container.addEventListener('dblclick',swallow,true);
 container.addEventListener('pointerdown',down=>{
  cancel?.();suppressClick=false;
  const allowed=()=>enabled()&&!explorerBlockingDialog()&&!document.body.classList.contains('nav-open');
  if(down.defaultPrevented||down.pointerType!=='mouse'||down.isPrimary===false||down.button!==0||down.altKey||!allowed()||!blank(down))return;
  const box=container.getBoundingClientRect();
  const zoom=container.currentCSSZoom||(container.offsetWidth?box.width/container.offsetWidth:1);
  if(container.offsetHeight>container.clientHeight&&down.clientY>=box.top+container.clientHeight*zoom)return;
  down.preventDefault(); // The empty part of a list row is inside a draggable button.
  // Cancelling pointerdown also suppresses the browser's focus transfer
  // between panes. Move keyboard focus without scrolling or selecting a row.
  focusTarget?.focus({preventScroll:true});
  const pointer=down.pointerId,startX=down.clientX-box.left+container.scrollLeft*zoom,startY=down.clientY-box.top;
  const initial=new Set(selection()),toggle=down.ctrlKey||down.metaKey,add=down.shiftKey;
  const controller=new AbortController(),options={signal:controller.signal,capture:true};
  let rectangle,geometry,queued=false,x=down.clientX,y=down.clientY,previous=initial;
  function finish(abort){
   if(controller.signal.aborted)return;
   controller.abort();cancel=null;
   if(container.hasPointerCapture?.(pointer))container.releasePointerCapture(pointer);
   if(!rectangle)return;
   rectangle.remove();document.body.classList.remove('explorer-marquee-active');
   if(abort)apply(initial,null,true);
  }
  cancel=()=>finish(true);
  function schedule(){
   if(!rectangle||queued)return;
   queued=true;requestAnimationFrame(()=>{queued=false;if(!controller.signal.aborted)paint(false)});
  }
  function paint(final){
   if(!allowed())return cancel?.();
   const rect=container.getBoundingClientRect(),left=rect.left-container.scrollLeft*zoom;
   const l=Math.max(0,rect.left),r=Math.min(innerWidth,rect.right);
   const t=Math.max(0,top(),rect.top),b=Math.min(innerHeight,rect.bottom);
   if(l>=r||t>=b)return cancel?.();
   if(!geometry||geometry.width!==rect.width||geometry.height!==rect.height){
    const bounds=virtualBounds?.(rect,left)??Array.from(items(),({card,path})=>{
     const row=card.getBoundingClientRect();
     return {path,l:row.left-left,r:row.right-left,t:row.top-rect.top,b:row.bottom-rect.top};
    });
    geometry={width:rect.width,height:rect.height,bounds};
   }
   const endX=Math.max(l,Math.min(r,x))-left,endY=Math.max(t,Math.min(b,y))-rect.top;
   const x0=Math.min(startX,endX),x1=Math.max(startX,endX),y0=Math.min(startY,endY),y1=Math.max(startY,endY);
   const visibleX=Math.max(l,left+x0),visibleY=Math.max(t,rect.top+y0);
   Object.assign(rectangle.style,{left:visibleX+'px',top:visibleY+'px',
    width:Math.max(1,Math.min(r,left+x1)-visibleX)+'px',height:Math.max(1,Math.min(b,rect.top+y1)-visibleY)+'px'});
   // Always combine with the selection at pointerdown, even when reversing.
   const next=new Set(toggle||add?initial:[]);
   let anchor='';
   const hit=path=>{
    if(toggle&&initial.has(path))next.delete(path);
    else{next.add(path);anchor=path}
   };
   if(typeof geometry.bounds==='function')geometry.bounds(x0,y0,x1,y1,hit);
   else for(const row of geometry.bounds){
    if(row.r>x0&&row.l<x1&&row.b>y0&&row.t<y1)hit(row.path);
   }
   if(final||next.size!==previous.size||[...next].some(key=>!previous.has(key))){
    previous=next;apply(next,anchor||next.values().next().value||'',final);
   }
   if(final)return;
   const speed=distance=>Math.ceil(24*Math.max(0,Math.min(1,1-distance/32)));
   const dy=rect.top<t-1&&y<t+32?-speed(y-t):rect.bottom>b+1?speed(b-y):0;
   if(dy)window.scrollBy({top:dy,behavior:'instant'});
   if(container.scrollWidth>container.clientWidth)container.scrollLeft+=(speed(r-x)-speed(x-l))/zoom;
   // The scroll event schedules the next frame, including while the mouse is still.
  }
  function update(event){
   x=event.clientX;y=event.clientY;
   if(rectangle||Math.hypot(x-down.clientX,y-down.clientY)<4)return;
   suppressClick=true;
   if(event.isTrusted&&event.buttons)container.setPointerCapture?.(pointer);
   rectangle=document.createElement('div');rectangle.className='explorer-marquee';rectangle.setAttribute('aria-hidden','true');
   rectangle.style.color=getComputedStyle(container).getPropertyValue('--explorer-color');
   document.body.append(rectangle);document.body.classList.add('explorer-marquee-active');
   stopVideoHover();closeContextMenu();
  }
  document.addEventListener('pointermove',event=>{
   if(event.pointerId!==pointer)return;
   if(event.isTrusted&&!(event.buttons&1))return cancel?.();
   update(event);schedule();
  },options);
  document.addEventListener('pointerup',event=>{
   if(event.pointerId!==pointer)return;
   update(event);if(rectangle)paint(true);finish(false);
  },options);
  for(const name of ['pointercancel','lostpointercapture'])document.addEventListener(name,event=>{
   if(event.pointerId===pointer)cancel?.();
  },options);
  window.addEventListener('keydown',event=>{
   if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();cancel?.()}
  },options);
  window.addEventListener('scroll',schedule,options);
  for(const name of ['blur','resize','pagehide'])window.addEventListener(name,cancel,{signal:controller.signal});
 });
 return ()=>cancel?.();
}

// The name column can span most of the window. Permit a marquee in its
// whitespace, but keep the file name, icon, controls and selected rows draggable.
function explorerMarqueeBlank(event){
 const node=event.target;
 if(node===$('entries')||node===$('listingScroll'))return true;
 if(!isListLayout()||node.closest('.entry.selected,.entry-icon,.entry-inline'))return false;
 if(node.matches('.entry,.entry-open'))return true;
 const field=node.closest('.entry-open > span');
 if(!field)return false;
 const text=document.createRange();text.selectNodeContents(field);
 return !!text.getClientRects&&!Array.from(text.getClientRects()).some(r=>event.clientX>=r.left-3&&event.clientX<=r.right+3&&event.clientY>=r.top-3&&event.clientY<=r.bottom+3);
}
let cancelFileMarquee;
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
 if(!item||loading||mutating||inlineRename||!writable()||explorerBlockingDialog())return false;
 const items=selection.has(item.Path)?selected():[item];
 if(!items.length||items.some(entry=>!entry.Version||['drive','network-share'].includes(entry.Kind)))return false;
 const sources=explorerDragSources(items);
 if(!sources.length||((transferBusy()||window.explorerPanes?.other('busy'))&&sources.some(entry=>transferPathBusy(entry.Path,true,root))))return false;
 activeExplorerDrag()?.cancel();
 closeContextMenu();stopVideoHover();
 const drag={
  kind,root,path,tab:activeFileTab,preview:sources.includes(item)?item:sources[0],
  sourceCard:selectionCards.find(row=>row.card.explorerEntry===item)?.card,
  items:sources.map(({Path,Name,Dir,Version,Size,Network})=>({Path,Name,Dir,Version,Size,Network})),
  current:()=>explorerResourceDrag===drag&&!window.closed&&activeFileTab===drag.tab&&root===drag.root&&path===drag.path&&
    !loading&&!mutating&&!inlineRename&&writable()&&!explorerBlockingDialog(),
  cancel(){if(explorerResourceDrag===drag)cancelExplorerResourceDrag()},
  recheck(){if(!window.closed&&activeFileTab===drag.tab&&root===drag.root&&path===drag.path)scheduleLiveDirectory(true,60)}
 };
 // Only the desktop main frame has a native bridge. Validate files in the
 // originating frame, without exposing that bridge to any embedded viewer.
 if(kind==='native')drag.readPaths=files=>window.hamsterDesktop.droppedPaths(files);
 explorerResourceDrag=drag;
 document.body.classList.add('explorer-resource-dragging');
 return true;
}
function activeExplorerDrag(){
 return explorerResourceDrag||window.explorerPanes?.currentDrag?.();
}
let explorerDragScroll=0;
function clearExplorerDragVisuals(){
 if(explorerDragScroll)cancelAnimationFrame(explorerDragScroll);
 explorerDragScroll=0;
 explorerDropHighlight?.classList.remove('explorer-folder-drop-target','explorer-pane-drop-target');explorerDropHighlight=null;
 if(explorerDragBadge){explorerDragBadge.hidden=true;explorerDragBadge.replaceChildren()}
}
function cancelExplorerResourceDrag(){
 cancelFileMarquee?.();
 const pinned=explorerResourceDrag?.sourceCard;
 explorerResourceDrag?.stopPointer?.();
 explorerResourceDrag?.clearTarget?.();
 clearTimeout(explorerTouchPress?.timer);explorerTouchPress=null;explorerResourceDrag=null;
 clearExplorerDragVisuals();document.body.classList.remove('explorer-resource-dragging');
 if(pinned)listingWindow?.schedule();
}
function planExplorerResourceDrop(element,event,drag=activeExplorerDrag()){
 if(!drag?.current()||root!==drag.root||loading||mutating||inlineRename||viewingRecycleBin()||
    !writable()||$('app').hidden||explorerBlockingDialog())return null;
 const tagged=element?.closest?.('[data-drop-folder]');
 // A file row is part of the containing directory's drop surface. A folder
 // that cannot receive drops (e.g. a locked drive) must never fall through.
 if(!tagged&&element?.closest?.('.entry')?.explorerEntry?.Dir)return null;
 const target=tagged||element?.closest?.('#listingScroll,#detailsPane');
 const folder=tagged?tagged.dataset.dropFolder:path,folderRoot=tagged?tagged.dataset.dropRoot:root;
 if(!target||folderRoot!==drag.root||!folder&&!folderRoot||isExplorerNetworkServer(folder))return null;
 const copy=!!(event.ctrlKey||event.metaKey);
 // Dragover can fire repeatedly over the same directory with thousands of
 // selected files. Cache only pure path comparisons, never locks or rights.
 if(drag.hover?.folder!==folder||drag.hover.copy!==copy){
  const key=explorerDragPath(folder),volume=explorerDragVolume(folder);
  const recursive=drag.items.some(item=>item.Dir&&explorerDragPathWithin(item.Path,folder));
  const items=recursive?[]:copy?drag.items:drag.items.filter(item=>explorerDragPath(explorerDragParent(item.Path))!==key);
  const crossVolume=separator()==='\\'&&(!volume||items.some(item=>explorerDragVolume(item.Path)!==volume));
  drag.hover={folder,copy,items,crossVolume};
 }
 const {items,crossVolume}=drag.hover;
 if(!items.length)return null;
 if((transferBusy()||window.explorerPanes?.other('busy'))&&items.some(item=>
   transferPathBusy(item.Path,true,folderRoot)||transferPathBusy(join(folder,item.Name),true,folderRoot)))return null;
 const action=copy?'copy':event.shiftKey?'move':crossVolume?'copy':'move';
 return {items,folder,folderRoot,action,target};
}
function scrollDuringExplorerDrag(element,event,drag){
 cancelAnimationFrame(explorerDragScroll);
 const list=element?.closest('#listingScroll');
 if(!list)return;
 const top=Math.max(0,$('listHeadingBar').getBoundingClientRect().bottom,document.querySelector('.sticky-navigation').getBoundingClientRect().bottom);
 const bottom=Math.min(innerHeight,document.querySelector('.explorer-footer').getBoundingClientRect().top||innerHeight);
 const {clientX:x,clientY:y}=event;
 const dy=y<top+28?-12:y>bottom-28?12:0;
 if(!dy)return;
 explorerDragScroll=requestAnimationFrame(()=>{
  if(!drag.current()||drag.kind!=='pointer'||drag.clearTarget!==clearExplorerDragVisuals)return;
  const previous=scrollY;
  window.scrollBy({top:dy,behavior:'instant'});
  if(scrollY!==previous)updateExplorerResourceDrag(document.elementFromPoint(x,y),event);
 });
}
function drawExplorerDragBadge(drag){
 const icon=document.createElement('div'),name=document.createElement('strong'),info=document.createElement('div');
 icon.className='drag-art';info.className='drag-operation';
 name.dir='auto';name.textContent=drag.preview.Name;
 const image=drag.image;
 if(image?.naturalWidth&&image.naturalHeight){
  // Snapshot a loaded thumbnail without fetching the original.
  const canvas=document.createElement('canvas');canvas.width=canvas.height=88;
  const side=Math.min(image.naturalWidth,image.naturalHeight);
  canvas.getContext('2d').drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,0,0,88,88);
  icon.append(canvas);
 }else icon.append(explorerIcon(explorerIconKind(drag.preview)));
 if(drag.items.length>1){
  const count=document.createElement('sup');count.textContent=String(drag.items.length);icon.append(count);
 }
 info.append(document.createElement('span'),document.createElement('bdi'));
 explorerDragBadge.replaceChildren(icon,name,info);
}
function updateExplorerResourceDrag(element,event){
 const drag=activeExplorerDrag();
 if(!drag)return null;
 if(drag.clearTarget!==clearExplorerDragVisuals){
  drag.clearTarget?.();drag.clearTarget=clearExplorerDragVisuals;
 }
 const plan=planExplorerResourceDrop(element,event,drag),target=plan?.target||null;
 const changed=explorerDropHighlight!==target;
 if(changed){
  explorerDropHighlight?.classList.remove('explorer-folder-drop-target','explorer-pane-drop-target');
  explorerDropHighlight=target;
  target?.classList.add(target.hasAttribute('data-drop-folder')?'explorer-folder-drop-target':'explorer-pane-drop-target');
 }
 if(!Number.isFinite(event.clientX)||!Number.isFinite(event.clientY))return plan;
 if(drag.kind==='pointer')scrollDuringExplorerDrag(element,event,drag);
 if(!explorerDragBadge){
  explorerDragBadge=document.createElement('div');explorerDragBadge.className='explorer-drag-badge';
  explorerDragBadge.setAttribute('aria-hidden','true');explorerDragBadge.hidden=true;
  document.body.append(explorerDragBadge);
 }
 if(changed||explorerDragBadge.hidden||explorerDragBadge.dataset.action!==(plan?.action||'')||explorerDragBadge.dataset.count!==String(plan?.items.length||0)){
  if(explorerDragBadge.hidden)drawExplorerDragBadge(drag);
  const [action,destination]=explorerDragBadge.lastElementChild.children;
  setExplorerCopy(action,plan?(plan.action==='copy'?'复制 {count} 项':'移动 {count} 项'):'拖到目标文件夹',{count:plan?.items.length});
  destination.textContent=plan?locationDetails({root:plan.folderRoot,path:plan.folder}).name:'';
  explorerDragBadge.dataset.action=plan?.action||'';
  explorerDragBadge.dataset.count=String(plan?.items.length||0);
  explorerDragBadge.hidden=false;
 }
 const place=(point,size,limit)=>Math.max(4,point+size+20<limit?point+14:point-size-14)+'px';
 explorerDragBadge.style.left=place(event.clientX,explorerDragBadge.offsetWidth,innerWidth);
 explorerDragBadge.style.top=place(event.clientY,explorerDragBadge.offsetHeight,innerHeight);
 return plan;
}
async function finishExplorerResourceDrag(element,event){
 const drag=activeExplorerDrag();
 if(!drag||drag.dropping)return;
 const plan=planExplorerResourceDrop(element,event,drag);
 if(!plan){drag.cancel();return}
 const across=drag!==explorerResourceDrag;
 drag.dropping=true;
 drag.clearTarget?.();
 try{
  if(drag.kind==='native'){
   const tab=activeFileTab,revision=requestID;
   const files=await drag.readPaths([...event.dataTransfer.files]);
   if(!drag.current())return;
   const paths=new Set(files.map(file=>explorerDragPath(file.Path)));
   const latest=element.isConnected&&planExplorerResourceDrop(element,event,drag);
   if(tab!==activeFileTab||revision!==requestID||!latest||latest.folder!==plan.folder||
      paths.size!==drag.items.length||drag.items.some(item=>!paths.has(explorerDragPath(item.Path)))){
    say('拖放内容已变化，请重新拖动所选文件。',true);return;
   }
  }
  drag.cancel();
  if(across)window.focus();
  await transferResources(plan.items,plan.folder,plan.action,plan.folderRoot);
  if(across&&plan.action==='move')drag.recheck();
 }catch(error){say(error.message,true)}finally{drag.cancel()}
}
// Electron includes the first absolute path in its OS drag image. Keep the
// pointer inside the desktop window until a native drag is actually needed.
function trackExplorerDesktopDrag(entries,id,drag,startNative){
 if(id==null||!entries.setPointerCapture)return false;
 try{entries.setPointerCapture(id)}catch{return false}
 if(!entries.hasPointerCapture(id))return false;
 drag.kind='pointer';
 let last;
 const controller=new AbortController(),options={signal:controller.signal};
 drag.stopPointer=()=>{
  controller.abort();
  if(entries.hasPointerCapture(id))entries.releasePointerCapture(id);
  drag.stopPointer=null;
 };
 const route=(event,drop)=>{
  last=event;
  if(!drag.current()){drag.cancel();return}
  const {clientX:x,clientY:y}=event;
  if(x<0||y<0||x>=innerWidth||y>=innerHeight){
   if(drop){drag.cancel();return}
   drag.stopPointer();drag.clearTarget?.();drag.kind='native';startNative();return;
  }
  const target=document.elementFromPoint(x,y);
  if(target?.matches('iframe.explorer-pane')&&window.explorerPanes?.pointerDrag(target,event,drop))return;
  if(drop)void finishExplorerResourceDrag(target,event);
  else updateExplorerResourceDrag(target,event);
 };
 for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{
  if(last&&!e.repeat&&['Control','Meta','Shift'].includes(e.key)){
   const {clientX,clientY}=last,{ctrlKey,shiftKey,metaKey}=e;
   route({clientX,clientY,ctrlKey,shiftKey,metaKey},false);
  }
 },options);
 entries.addEventListener('pointermove',e=>{
  if(e.pointerId===id){if(e.buttons&1)route(e,false);else drag.cancel()}
 },options);
 entries.addEventListener('pointerup',e=>{
  if(e.pointerId===id&&e.button===0){drag.stopPointer();route(e,true)}
 },options);
 for(const type of ['pointercancel','lostpointercapture'])entries.addEventListener(type,e=>{
  if(e.pointerId===id)drag.cancel();
 },options);
 return true;
}
function initializeExplorerResourceDrag(){
 const entries=$('entries');
 entries.tabIndex=-1;
 const navigation=document.querySelector('.sticky-navigation');
 cancelFileMarquee=bindExplorerMarquee($('listingScroll'),{
  focusTarget:entries,
  enabled:()=>!loading&&!mutating&&!explorerResourceDrag&&!viewingRecycleBin()&&selectionCards.length>0,
  blank:explorerMarqueeBlank,items:()=>selectionCards,bounds:explorerMarqueeBounds,selection:()=>selection,
  top:()=>Math.max(navigation.getBoundingClientRect().bottom,$('listHeadingBar').getBoundingClientRect().bottom),
  apply(next,anchor,final){
   selection=next;
   if(final&&anchor!==null){
    selectionAnchor=anchor;
    if(anchor)selectionCards.find(row=>row.path===anchor)?.open.focus({preventScroll:true});
   }
   actions();
  }
 });
 const internal=event=>event.dataTransfer?.types?.includes(explorerResourceDragType);
 const native=event=>activeExplorerDrag()?.kind==='native'&&event.dataTransfer?.types?.includes('Files');
 let mousePointer,suppressDragClick=false;
 entries.addEventListener('pointerdown',event=>{
  suppressDragClick=false;
  mousePointer=event.pointerType==='mouse'&&event.button===0?event.pointerId:null;
 });
 // Releasing capture, including after Escape, can synthesize a click on the listing.
 for(const type of ['click','dblclick'])entries.addEventListener(type,event=>{
  if(suppressDragClick&&event.detail){event.preventDefault();event.stopImmediatePropagation()}
 },true);
 entries.addEventListener('dragstart',event=>{
  const item=event.target.closest('.entry-open')?.closest('.entry')?.explorerEntry;
  const useNative=canUseNativePrograms()&&window.hamsterDesktop?.startFileDrag;
  if(!event.dataTransfer||!beginExplorerResourceDrag(item,useNative?'native':'mouse')){event.preventDefault();return}
  const drag=explorerResourceDrag;
  if(drag.preview===item)drag.image=event.target.closest('.entry')?.photoImage;
  if(useNative){
   event.preventDefault();
   const startNative=()=>window.hamsterDesktop.startFileDrag(drag.items.map(({Path,Version})=>({Path,Version}))).catch(error=>{
    if(explorerResourceDrag===drag)say(error.message,true);
   }).finally(()=>{
    // A drop sent by Windows can arrive just after the native loop returns.
    setTimeout(()=>{if(!drag.dropping)drag.cancel()},120);
   });
   if(trackExplorerDesktopDrag(entries,mousePointer,drag,startNative)){
    suppressDragClick=true;updateExplorerResourceDrag(null,event);
   }
   else startNative();
   return;
  }
  const blank=document.createElement('canvas');blank.width=blank.height=1;
  event.dataTransfer.setDragImage?.(blank,0,0);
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
  void finishExplorerResourceDrag(event.target,event);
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
  if(event.key!=='Escape')return;
  const drag=activeExplorerDrag();
  if(!drag&&!explorerTouchPress)return;
  event.preventDefault();event.stopImmediatePropagation();
  if(drag)drag.cancel();else cancelExplorerResourceDrag();
 },true);
 window.addEventListener('blur',()=>{if(explorerResourceDrag?.kind!=='native')cancelExplorerResourceDrag()});
 window.addEventListener('pagehide',cancelExplorerResourceDrag);
}

async function sampleUploadFile(file){const first=new Uint8Array(await file.slice(0,65536).arrayBuffer()),last=new Uint8Array(await file.slice(Math.max(65536,file.size-65536)).arrayBuffer());let binary='';for(const data of [first,last])for(let i=0;i<data.length;i+=8192)binary+=String.fromCharCode(...data.subarray(i,i+8192));return btoa(binary)}
function uploadResumableFiles(files,directories=[]){
 const folder=path,itemRoot=root;
 return enqueueExplorerTransfer('上传',files.length?files:directories,itemRoot,folder,
   task=>executeExplorerUpload(task,files,directories,folder,itemRoot),null,files.length?directories:[]);
}
async function executeExplorerUpload(task,files,directories,folder,itemRoot){
 const {signal}=transferController;
 let completed=0,foldersDone=0,failed=[];
 const uploaded=new Set();
 const uploadError=e=>/Failed to fetch|NetworkError|Load failed/i.test(e.message)?'网络中断，请重新选择相同文件续传':e.message;
 try{for(const directory of directories){
   await waitTransferTurn(signal);
   if(!files.length)explorerOperations.next(foldersDone,directory);
   await api('upload-init',{Path:folder,RelativePath:directory,Directory:true,Size:0,Sample:''},itemRoot,signal);
   releaseTransferItem(directory);
   foldersDone++;
 }for(const file of files){
  await waitTransferTurn(signal);
  const relative=uploadRelativeName(file);
  explorerOperations.next(completed+failed.length,file.name);
  try{const session=await api('upload-init',{Path:folder,RelativePath:relative,Size:file.size,Modified:file.lastModified||0,Sample:await sampleUploadFile(file)},itemRoot,transferController.signal);let offset=session.Offset;if(typeof session.ID!=='string'||!Number.isInteger(offset)||offset<0||offset>file.size)throw Error('上传响应无效，请重新选择文件续传');
   explorerOperations.resumeAt(offset);
   while(offset<file.size){
    await waitTransferTurn(signal);
    const start=offset,chunk=file.slice(start,Math.min(file.size,start+4*1024*1024));offset=await new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();uploadRequest=xhr;xhr.open('POST',endpoint('api/upload-chunk',{id:session.ID,offset:start},itemRoot));xhr.setRequestHeader('X-Hamster-Browser','1');xhr.upload.onprogress=e=>{if(e.lengthComputable)explorerOperations.progress({Done:start+e.loaded,Total:file.size})};xhr.onload=()=>{if(xhr.status===401&&!signal.aborted)expireExplorerSession('upload-chunk');if(xhr.status!==200){reject(Error(xhr.responseText||'本段上传失败'));return}try{resolve(JSON.parse(xhr.responseText).Offset)}catch{reject(Error('上传响应无效'))}};xhr.onerror=()=>reject(Error('网络中断，请重新选择相同文件续传'));xhr.onabort=()=>reject(new DOMException('cancelled','AbortError'));xhr.send(chunk)})}
   await waitTransferTurn(signal);
   explorerOperations.progress({Done:file.size,Total:file.size});
   const finish=await fetch(endpoint('api/upload-finish',{id:session.ID},itemRoot),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Hamster-Browser':'1'},body:'{}',signal:transferController.signal});if(finish.status===401&&!signal.aborted)expireExplorerSession('upload-finish');
   if(!finish.ok)throw Error((await finish.text()).trim());
   completed++;uploaded.add(file);
  }catch(e){
   if(e.name==='AbortError')throw e;
   const failure={relative,error:uploadError(e)};
   if(failure.error.includes('网络')){failed.unshift(failure);break}
   failed.push(failure);
  }finally{releaseTransferItem(file)}
 }}catch(e){failed.unshift(e.name==='AbortError'?'已取消，断点保留 7 天；重新选择相同文件或文件夹继续。':uploadError(e))}
 finally{
  uploadRequest=null;transferController=null;clearTransferPause();$('uploadInput').value='';$('uploadFolderInput').value='';
  if(runningTransfer.discarded){explorerOperations.finish(task,{cancelled:true,done:completed});return}
  // A cancellation or a lost connection can leave many files unattempted.
  // The error list explains the interruption, not the number of files left.
  const values={done:completed,failed:files.length-completed,
   errors:()=>failed.slice(0,5).map(item=>typeof item==='string'?explorerText(item):item.relative+'：'+explorerText(item.error)).join('；'),
   more:()=>failed.length>5?explorerText('；其余项目请重新选择后续传'):''};
  const message=!failed.length?'上传完成 {done} 项':files.length?'上传完成 {done} 项；未完成 {failed} 项：{errors}{more}':'{errors}{more}';
  if(failed.length){
    const pending=files.filter(file=>!uploaded.has(file)).map(uploadRelativeName);
    task.details=saveTransferDetails([...uploaded].map(uploadRelativeName),pending.length?pending:directories);
  }
  explorerOperations.finish(task,{failed:!!failed.length,done:files.length?completed:foldersDone,cancelled:signal.aborted});
  await refreshTransferResult(message,values,Boolean(failed.length),Boolean(failed.length));
 }
}
function initializeExplorerUpgrades(){
 $('backToolbox').onclick=event=>{
  if(!local||!boot?.ToolboxURL||!(transferBusy()||window.explorerPanes?.other('busy')))return;
  event.preventDefault();
  // Leaving this document would disconnect the current stream and discard
  // queued items. Keep beforeunload guards for actual closes and reloads.
  if(window.hamsterDesktop?.showToolbox){
   window.hamsterDesktop.showToolbox().catch(error=>say(error.message,true));
  }else window.open(boot.ToolboxURL,'_blank','noopener,noreferrer');
 };
 explorerOperations.init();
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
 $('lastTransferDetails').onclick=$('noticeDetails').onclick=()=>showTransferDetails();
 $('uploadInput').onchange=()=>uploadResumableFiles([...$('uploadInput').files]);$('uploadFolder').onclick=()=>$('uploadFolderInput').click();$('uploadFolderInput').onchange=()=>uploadResumableFiles([...$('uploadFolderInput').files]);
 $('entries').addEventListener('dragover',event=>{if(writable()&&path&&!mutating)event.preventDefault()});$('entries').addEventListener('drop',async event=>{
  if(!writable()||!path||mutating)return;event.preventDefault();const originalPath=path,originalRoot=root,files=[],directories=[];
  const collect=async(entry,prefix='')=>{const relative=prefix+entry.name;if(entry.isFile){const file=await new Promise((resolve,reject)=>entry.file(resolve,reject));uploadRelativePaths.set(file,relative);files.push(file)}else if(entry.isDirectory){directories.push(relative);const reader=entry.createReader();for(;;){const entries=await new Promise((resolve,reject)=>reader.readEntries(resolve,reject));if(!entries.length)break;for(const child of entries)await collect(child,relative+'/')}}};
  try{const entries=[...(event.dataTransfer?.items||[])].map(item=>item.webkitGetAsEntry?.()).filter(Boolean);if(entries.length){for(const entry of entries)await collect(entry)}else files.push(...(event.dataTransfer?.files||[]));if(path!==originalPath||root!==originalRoot){say('目标目录已变化，请重新拖入文件。',true);return}await uploadResumableFiles(files,directories)}catch(e){say('读取拖入的文件夹失败：{error}',true,false,{error:()=>explorerText(e.message)})}
 });
}
