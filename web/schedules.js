(()=>{
'use strict';const $=id=>document.getElementById(id),token=new URLSearchParams(location.search).get('session')||'';
$('back').href='/?session='+encodeURIComponent(token);let data={Jobs:[],Runs:[]},editing=false,loading=false,platform='';
let taskPage=0,sortKey='',sortDirection=1;const selectedJobs=new Set();let visibleJobs=[];
try{const size=localStorage.getItem('hamster.schedules.page-size.v1');if(['20','50','100'].includes(size))$('pageSize').value=size}catch{}
let runPage=0;
try{const size=localStorage.getItem('hamster.schedules.history-page-size.v1');if(['20','50','100'].includes(size))$('runPageSize').value=size}catch{}
let logJob=null,logRunID='',logEpoch=0,logPending=false;
const status={running:'运行中',success:'成功',failed:'失败',timeout:'超时',cancelled:'已停止',interrupted:'中断'};
const date=v=>v&&!v.startsWith('0001-')?new Date(v).toLocaleString():'—';
async function api(body){const r=await fetch('/api/schedules',{method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':token,...(['list','logs','detail'].includes(body.Action)?{'X-Hamster-Poll':'1'}:{})},body:JSON.stringify(body)});if(!r.ok){const error=Error((await r.text()).trim());error.status=r.status;throw error}return r.json()}
function node(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n}
function interpolate(source,values){
 return source.replace(/\{([a-z]+)\}/g,(token,key)=>Object.hasOwn(values,key)?(typeof values[key]==='function'?values[key]():values[key]):token);
}
function scheduleText(source,values={}){
 return window.hamsterPresentation?.text(source,values)??interpolate(source,values);
}
function scheduleCopy(element,source,values={}){
 if(window.hamsterPresentation)window.hamsterPresentation.setText(element,source,values);
 else {
  const value=interpolate(source,values);
  const child=Array.from(element.childNodes).find(item=>item.nodeType===Node.TEXT_NODE);
  if(child)child.nodeValue=value;
  else if(value)element.append(value);
 }
 return element;
}
function scheduleAttribute(element,name,source,values={}){
 if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(element,name,source,values);
 else element.setAttribute(name,interpolate(source,values));
}
function showPageRange(element,count,offset,size){
 scheduleCopy(element,count?'共 {count} 条，显示 {first}–{last} 条':'共 {count} 条',{
  count,first:offset+1,last:Math.min(offset+size,count)
 });
}
function button(text,action){const b=scheduleCopy(node('button'),text);b.type='button';const icon={执行:'play',编辑:'edit',日志:'file',复制:'copy',删除:'trash',停止:'stop',取消等待:'close'}[text];if(icon){b.dataset.actionIcon=icon;window.toolboxActions?.decorate(b)}b.onclick=async()=>{b.disabled=true;try{await action();await refresh()}catch(e){scheduleCopy($('message'),e.message)}finally{b.disabled=false}};return b}
let scheduleDecision=null;
function askSchedule({title,message,names=[],action='确认',danger=false,values}){
 if(scheduleDecision)return Promise.resolve(false);
 const dialog=$('scheduleConfirmDialog'),previousEditing=editing;editing=true;
 scheduleCopy($('scheduleConfirmTitle'),title,values);scheduleCopy($('scheduleConfirmMessage'),message);scheduleCopy($('acceptScheduleConfirm'),action);$('acceptScheduleConfirm').classList.toggle('danger-action',danger);$('scheduleConfirmItems').replaceChildren();for(const name of names)$('scheduleConfirmItems').append(node('li',name));
 dialog.returnValue='cancel';dialog.showModal();$('cancelScheduleConfirm').focus();return new Promise(resolve=>{scheduleDecision={resolve,previousEditing}});
}
$('cancelScheduleConfirm').onclick=()=>$('scheduleConfirmDialog').close('cancel');$('acceptScheduleConfirm').onclick=()=>$('scheduleConfirmDialog').close('accept');$('scheduleConfirmDialog').addEventListener('close',()=>{const pending=scheduleDecision;scheduleDecision=null;if(pending){editing=pending.previousEditing;pending.resolve($('scheduleConfirmDialog').returnValue==='accept')}});
function render(){
 $('examplesHint').hidden=!(data.Jobs||[]).some(j=>j.ID.startsWith('example-'));$('jobs').replaceChildren();scheduleCopy($('summary'),'{count} 个任务 · {active} 个运行中 · {queued} 个等待',{count:data.Jobs?.length||0,active:data.Active||0,queued:data.Queued||0});
 for(const id of selectedJobs)if(!(data.Jobs||[]).some(j=>j.ID===id))selectedJobs.delete(id);
 renderTaskTable();
 renderRunHistory();
 if($('output').open&&$('logAuto').checked)renderTaskLogs();
}
function renderRunHistory(){
 const runs=data.Runs||[],size=Number($('runPageSize').value),pages=Math.max(1,Math.ceil(runs.length/size));
 runPage=Math.max(0,Math.min(runPage,pages-1));const offset=runPage*size;
 $('runs').replaceChildren();$('allRunCount').textContent='（'+runs.length+'）';
 for(const r of runs.slice(offset,offset+size)){const b=button('',()=>openTaskLogs({ID:r.JobID,Name:r.Name},r.ID));b.className='run';b.append(node('span',r.Name),node('span',date(r.Started)),scheduleCopy(node('span',undefined,r.Status),status[r.Status]||r.Status));$('runs').append(b)}
 if(!runs.length)$('runs').append(scheduleCopy(node('p',undefined,'muted'),'执行后会在这里显示结果。'));
 showPageRange($('runPageInfo'),runs.length,offset,size);
 $('runPageNumber').textContent=(runPage+1)+' / '+pages;
 $('firstRuns').disabled=$('previousRuns').disabled=runPage===0;
 $('lastRuns').disabled=$('nextRuns').disabled=runPage>=pages-1;
}
$('runPageSize').onchange=()=>{runPage=0;try{localStorage.setItem('hamster.schedules.history-page-size.v1',$('runPageSize').value)}catch{}renderRunHistory()};
$('firstRuns').onclick=()=>{runPage=0;renderRunHistory()};$('previousRuns').onclick=()=>{runPage--;renderRunHistory()};$('nextRuns').onclick=()=>{runPage++;renderRunHistory()};$('lastRuns').onclick=()=>{runPage=Math.max(0,Math.ceil((data.Runs||[]).length/Number($('runPageSize').value))-1);renderRunHistory()};
function renderTaskTable(){
 const query=$('taskSearch').value.trim().toLocaleLowerCase(),filter=$('statusFilter').value;
 let jobs=(data.Jobs||[]).map(j=>({...j,last:(data.Runs||[]).find(r=>r.JobID===j.ID),running:(data.Runs||[]).some(r=>r.JobID===j.ID&&r.Status==='running')}));
 jobs=jobs.filter(j=>j.Name.toLocaleLowerCase().includes(query)&&(filter==='all'||filter==='enabled'&&j.Enabled||filter==='paused'&&!j.Enabled||filter==='running'&&j.running||filter==='queued'&&j.Queued||filter==='invalid'&&!!j.Error||filter==='failed'&&['failed','timeout','interrupted','cancelled'].includes(j.last?.Status)));
 if(sortKey)jobs.sort((a,b)=>{let n=0;if(sortKey==='name')n=a.Name.localeCompare(b.Name,'zh-CN',{numeric:true});else if(sortKey==='status')n=(a.running?2:a.Enabled?1:0)-(b.running?2:b.Enabled?1:0);else if(sortKey==='next')n=(a.Enabled?Date.parse(a.Next)||0:0)-(b.Enabled?Date.parse(b.Next)||0:0);else if(sortKey==='last')n=(Date.parse(a.last?.Started)||0)-(Date.parse(b.last?.Started)||0);return n*sortDirection});
 const size=Number($('pageSize').value),pages=Math.max(1,Math.ceil(jobs.length/size));taskPage=Math.min(taskPage,pages-1);const offset=taskPage*size;
 $('jobs').replaceChildren();visibleJobs=jobs.slice(offset,offset+size).map(j=>j.ID);
 for(const j of jobs.slice(offset,offset+size)){
  const row=node('tr');row.dataset.jobId=j.ID;
  const cell=(label,content,cls)=>{const td=node('td',undefined,cls);if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(td,'data-label',label);else td.dataset.label=label;if(typeof content==='string')td.textContent=content;else td.append(content);row.append(td);return td};
  const checkbox=node('input');checkbox.type='checkbox';checkbox.checked=selectedJobs.has(j.ID);scheduleAttribute(checkbox,'aria-label','选择任务 {name}',{name:j.Name});checkbox.onchange=()=>{if(checkbox.checked)selectedJobs.add(j.ID);else selectedJobs.delete(j.ID);syncTaskSelection()};cell('选择',checkbox,'task-select-cell');
  const name=node('strong',j.Name,'task-name');const nameCell=cell('任务名称',name);if(j.Error)nameCell.append(scheduleCopy(node('small',undefined,'job-error failed'),j.Error)); cell('类型',scheduleCopy(node('span'),j.Kind==='http'?'{method} 请求':'{shell} 脚本',{method:j.Method,shell:j.Shell}),'task-type');
  const stateButton=button(j.running?'运行中':j.Queued?'等待执行':j.Error?'需处理':j.Enabled?'已启用':'已暂停',()=>api({Action:'toggle',ID:j.ID}));stateButton.className='task-state '+(j.running?'state-running':j.Enabled?'state-enabled':'state-paused');scheduleAttribute(stateButton,'title',j.Error||(j.running?'请先停止当前任务':j.Enabled?'点击暂停此任务':'点击启用此任务'));stateButton.disabled=j.running;cell('状态',stateButton);
  cell('执行周期',scheduleCopy(node('span'),...describePeriod(j)),'task-cycle');cell('下次执行时间',j.Enabled?date(j.Next):'—','task-date');const lastCell=cell('上次执行时间',j.last?date(j.last.Started):'—','task-date');if(j.last)lastCell.append(scheduleCopy(node('small',undefined,'last-result '+j.last.Status),status[j.last.Status]||j.last.Status));
  const actions=node('div',undefined,'task-row-actions');
  actions.append(button('执行',async()=>{if(await askSchedule({title:'执行任务',message:'现在执行此任务？脚本或请求可能修改文件和外部服务。',names:[j.Name],action:'确认执行'}))await api({Action:'run',ID:j.ID})}),button('编辑',async()=>open(await api({Action:'detail',ID:j.ID}))),button('日志',()=>openTaskLogs(j)),button('复制',async()=>{const copy=await api({Action:'detail',ID:j.ID});copy.ID='';copy.Name=scheduleText('{name}（副本）',{name:copy.Name});copy.Enabled=false;open(copy)}),button('删除',async()=>{if(await askSchedule({title:'删除任务',message:'删除此计划任务？已有执行记录保留，已处理的文件不会回滚。',names:[j.Name],action:'确认删除',danger:true}))await api({Action:'delete',ID:j.ID})}));
  if(j.running||j.Queued)actions.append(button(j.Queued?'取消等待':'停止',()=>api({Action:'cancel',ID:j.ID})));cell('操作',actions,'task-operations');$('jobs').append(row)
 }
 if(!jobs.length){const tr=node('tr'),td=scheduleCopy(node('td',undefined,'table-empty'),data.Jobs?.length?'没有匹配的任务，请调整搜索或筛选条件。':'还没有计划任务。点击“添加任务”开始。');td.colSpan=8;tr.append(td);$('jobs').append(tr)}
 syncTaskSelection();
 showPageRange($('taskPageInfo'),jobs.length,offset,size);$('taskPageNumber').textContent=(taskPage+1)+' / '+pages;$('previousTasks').disabled=taskPage===0;$('nextTasks').disabled=taskPage>=pages-1;
 for(const b of document.querySelectorAll('[data-job-sort]')){const selected=b.dataset.jobSort===sortKey;b.closest('th').setAttribute('aria-sort',selected?(sortDirection===1?'ascending':'descending'):'none');b.dataset.direction=selected?(sortDirection===1?'↑':'↓'):'↕'}
}
$('taskSearch').addEventListener('input',()=>{taskPage=0;selectedJobs.clear();renderTaskTable()});$('statusFilter').onchange=()=>{taskPage=0;selectedJobs.clear();renderTaskTable()};$('pageSize').onchange=()=>{taskPage=0;try{localStorage.setItem('hamster.schedules.page-size.v1',$('pageSize').value)}catch{}renderTaskTable()};$('previousTasks').onclick=()=>{taskPage=Math.max(0,taskPage-1);renderTaskTable()};$('nextTasks').onclick=()=>{taskPage++;renderTaskTable()};for(const b of document.querySelectorAll('[data-job-sort]'))b.onclick=()=>{if(sortKey===b.dataset.jobSort)sortDirection*=-1;else{sortKey=b.dataset.jobSort;sortDirection=1}taskPage=0;renderTaskTable()};
function syncTaskSelection(){const count=visibleJobs.filter(id=>selectedJobs.has(id)).length;$('selectPage').checked=!!visibleJobs.length&&count===visibleJobs.length;$('selectPage').indeterminate=count>0&&count<visibleJobs.length;$('selectPage').disabled=!visibleJobs.length;scheduleCopy($('selectedCount'),'已选 {count} 项',{count:selectedJobs.size});$('applyBatch').disabled=!selectedJobs.size;$('clearSelection').disabled=!selectedJobs.size}
$('selectPage').onchange=()=>{for(const id of visibleJobs){if($('selectPage').checked)selectedJobs.add(id);else selectedJobs.delete(id)}renderTaskTable()};$('clearSelection').onclick=()=>{selectedJobs.clear();renderTaskTable()};
$('applyBatch').onclick=async()=>{const operation=$('batchOperation').value,ids=[...selectedJobs];if(!ids.length)return;if(operation==='export'){openTransfer('export');return}if(['run','delete'].includes(operation)&&!await askSchedule({title:operation==='run'?'批量执行 · {count} 项':'批量删除 · {count} 项',values:{count:ids.length},message:operation==='run'?'现在执行所选任务？脚本或请求可能修改文件和外部服务。超过并发数会排队，同一任务不会重复入队。':'删除所选计划任务？已有执行记录保留，运行中的任务不会删除。',names:ids.map(id=>(data.Jobs||[]).find(j=>j.ID===id)?.Name||'已不存在的任务'),action:operation==='run'?'确认执行':'确认删除',danger:operation==='delete'}))return;$('applyBatch').disabled=true;try{const result=await api({Action:'batch',Operation:operation,IDs:ids});const rows=result.Results||[];const counts={ok:rows.filter(r=>r.OK).length,failed:rows.filter(r=>!r.OK).length};scheduleCopy($('batchResultSummary'),'成功 {ok} 项，未成功 {failed} 项。',counts);$('batchResults').replaceChildren();for(const r of rows){const line=node('p');line.append(r.Name?node('strong',r.Name):scheduleCopy(node('strong'),'任务已不存在'),scheduleCopy(node('span',undefined,r.OK?'success':'failed'),' · {result}',{result:()=>scheduleText(r.OK?(r.Queued?'已排队':operation==='run'?'已启动':'成功'):r.Error||'失败')}));$('batchResults').append(line)}if(operation==='delete')for(const r of rows)if(r.OK)selectedJobs.delete(r.ID);if(operation==='run'){selectedJobs.clear();for(const r of rows)if(!r.OK&&(data.Jobs||[]).some(j=>j.ID===r.ID))selectedJobs.add(r.ID);if(selectedJobs.size)scheduleCopy($('batchResultSummary'),'成功 {ok} 项，未成功 {failed} 项。 已保留未执行成功项的选择，稍后重试可避免重复执行已启动项。',counts)}$('batchResultDialog').showModal();await refresh()}catch(error){scheduleCopy($('message'),error.message)}finally{syncTaskSelection()}};$('closeBatchResult').onclick=()=>$('batchResultDialog').close();
let transferMode='',transferPayload=null,transferExport=null,transferEpoch=0,importInFlight=false,importResultOrigin=0;
function showImportResult(result,error,origin){
 importResultOrigin=origin;const failed=Boolean(error),count=result?.Count||0,issues=result?.Issues||[];
 scheduleCopy($('importResultTitle'),failed?(error.status?'导入失败':'暂未确认导入结果'):count?(issues.length?'导入完成（部分跳过）':'导入完成'):'未新增任何任务');
 $('importResultDialog').dataset.result=failed?'failed':count?'success':'warning';
 scheduleCopy($('importResultSummary'),failed?(error.status?'导入请求失败，请查看下面的原因。':'未能确认服务器是否已完成导入。请先刷新任务列表核对，再决定是否重试，避免重复导入。'):count?'已导入 {count} 项，跳过 {skipped} 项。新任务全部暂停，请检查后再启用。':'已导入 {count} 项，跳过 {skipped} 项。请查看跳过原因；已有任务未被覆盖。',{count,skipped:issues.length});
 $('importResultCounts').hidden=failed;$('importSuccessCount').textContent=String(count);$('importSkippedCount').textContent=String(issues.length);$('importResultItems').replaceChildren();
 for(const name of result?.Names||[])$('importResultItems').append(scheduleCopy(node('p',undefined,'success'),'已导入 · {name}',{name}));
 for(const issue of issues){const line=node('p');line.append(node('strong',issue.Name),scheduleCopy(node('span'),' · {result}',{result:()=>scheduleText(issue.Reason||'')}));$('importResultItems').append(line)}
 if(error)$('importResultItems').append(scheduleCopy(node('p',undefined,'failed'),error.message));
 $('importResultDetails').open=failed||issues.length>0;
 if(!$('importResultDialog').open)$('importResultDialog').showModal();$('ackImportResult').focus();
}
$('closeImportResult').onclick=()=>$('importResultDialog').close();$('ackImportResult').onclick=()=>$('importResultDialog').close();$('importResultDialog').addEventListener('close',()=>{if($('transferDialog').open&&importResultOrigin===transferEpoch)$('transferDialog').close();$('tasksTab').click()});
async function completeImport(epoch){
 if(importInFlight)return;importInFlight=true;const payload=transferPayload,conflict=$('importConflict').value;scheduleCopy($('confirmTransfer'),'正在导入…');scheduleCopy($('transferStatus'),'正在导入，请稍候…');$('importFile').disabled=true;$('importConflict').disabled=true;
 try{const result=await api({Action:'import',Payload:payload,Conflict:conflict});
  if(epoch===transferEpoch){reportTransfer(result);scheduleCopy($('transferStatus'),'已导入 {count} 项，均为暂停状态；跳过 {skipped} 项。',{count:result.Count,skipped:result.Issues.length});transferPayload=null}
  if(result.Count){$('taskSearch').value='';$('statusFilter').value='all';taskPage=0;selectedJobs.clear()}
  showImportResult(result,null,epoch);await refresh();
 }catch(error){if(epoch===transferEpoch)scheduleCopy($('transferStatus'),error.message);showImportResult(null,error,epoch)}
 finally{importInFlight=false;$('importFile').disabled=false;$('importConflict').disabled=false;if(epoch===transferEpoch){$('confirmTransfer').disabled=true;scheduleCopy($('confirmTransfer'),'导入已结束')}}
}
function reportTransfer(result){$('transferReport').replaceChildren();for(const warning of result.Warnings||[])$('transferReport').append(scheduleCopy(node('p',undefined,'failed'),warning));for(const name of result.Names||[])$('transferReport').append(scheduleCopy(node('p',undefined,'success'),'可导入 · {name}',{name}));for(const issue of result.Issues||[]){const p=node('p');p.append(node('strong',issue.Name),scheduleCopy(node('span'),' · {result}',{result:()=>scheduleText(issue.Reason||'')}));$('transferReport').append(p)}}
function openTransfer(mode){transferEpoch++;transferMode=mode;transferPayload=null;transferExport=null;editing=true;$('importFile').value='';scheduleCopy($('transferStatus'),'');$('transferReport').replaceChildren();scheduleCopy($('transferTitle'),mode==='import'?'导入计划任务':'导出计划任务');$('importOptions').hidden=mode!=='import';$('exportOptions').hidden=mode!=='export';$('exportScope').value=selectedJobs.size?'selected':'all';$('exportScope').querySelector('[value=selected]').disabled=!selectedJobs.size;$('exportFormat').value='toolbox';scheduleCopy($('confirmTransfer'),mode==='import'?'确认导入（全部暂停）':'生成并下载');$('confirmTransfer').disabled=mode==='import';if(mode==='import'&&importInFlight){$('confirmTransfer').disabled=true;$('importFile').disabled=true;$('importConflict').disabled=true;scheduleCopy($('transferStatus'),'上一份文件正在导入，完成后会显示结果，请勿重复提交。')}$('transferDialog').showModal()}
async function previewImport(){const epoch=++transferEpoch;$('confirmTransfer').disabled=true;$('transferReport').replaceChildren();if(!transferPayload){scheduleCopy($('transferStatus'),'请先选择 JSON 文件。');return}scheduleCopy($('transferStatus'),'正在检查文件…');try{const r=await api({Action:'import-preview',Payload:transferPayload,Conflict:$('importConflict').value});if(epoch!==transferEpoch||!$('transferDialog').open)return;reportTransfer(r);scheduleCopy($('transferStatus'),'可导入 {count} 项，跳过 {skipped} 项。确认后新增，不修改原任务。',{count:r.Count,skipped:r.Issues.length});$('confirmTransfer').disabled=!r.Count}catch(e){if(epoch===transferEpoch)scheduleCopy($('transferStatus'),e.message)}}
$('importTasks').onclick=()=>openTransfer('import');$('exportTasks').onclick=()=>openTransfer('export');$('closeTransfer').onclick=()=>$('transferDialog').close();$('transferDialog').addEventListener('close',()=>{transferEpoch++;transferPayload=null;transferExport=null;$('importFile').value='';editing=false});
$('importFile').onchange=async()=>{const file=$('importFile').files[0],epoch=++transferEpoch;transferPayload=null;$('confirmTransfer').disabled=true;if(!file)return;try{if(file.size>16*1024*1024)throw Error('导入文件不能超过 16 MB');const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());if(epoch!==transferEpoch||!$('transferDialog').open)return;transferPayload=JSON.parse(text.replace(/^\uFEFF/,''));await previewImport()}catch(e){if(epoch===transferEpoch)scheduleCopy($('transferStatus'),'读取失败：请使用 UTF-8 JSON 文件。{error}',{error:()=>scheduleText(e.message)})}};$('importConflict').onchange=previewImport;
function resetExport(){transferEpoch++;transferExport=null;$('transferReport').replaceChildren();scheduleCopy($('transferStatus'),'');$('confirmTransfer').disabled=false;scheduleCopy($('confirmTransfer'),'生成并下载')}$('exportFormat').onchange=resetExport;$('exportScope').onchange=resetExport;
function downloadTransfer(result){const format=$('exportFormat').value,blob=new Blob([JSON.stringify(result.Data,null,2)],{type:'application/json;charset=utf-8'}),url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=format==='bt'?'baota-crontab.json':'hamster-schedules.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);scheduleCopy($('transferStatus'),'已导出 {count} 项。请妥善保管下载文件。',{count:result.Count})}
$('confirmTransfer').onclick=async()=>{const epoch=++transferEpoch;$('confirmTransfer').disabled=true;try{if(transferMode==='import'){await completeImport(epoch);return}
 if(transferExport){downloadTransfer(transferExport);$('confirmTransfer').disabled=false;return}
 const ids=$('exportScope').value==='selected'?[...selectedJobs]:[];if($('exportScope').value==='selected'&&!ids.length)throw Error('请先选择任务');const result=await api({Action:'export',Format:$('exportFormat').value,IDs:ids});if(epoch!==transferEpoch)return;reportTransfer(result);if(result.Issues.length||(result.Warnings||[]).length){transferExport=result;scheduleCopy($('transferStatus'),result.Issues.length?'可导出 {count} 项，以下 {failed} 项无法转换。可改用工具箱完整格式。':'可导出 {count} 项。请核对下方宝塔执行行为差异后确认下载。',{count:result.Count,failed:result.Issues.length});scheduleCopy($('confirmTransfer'),'下载可兼容的 {count} 项',{count:result.Count});$('confirmTransfer').disabled=!result.Count;return}downloadTransfer(result);$('confirmTransfer').disabled=false;
 }catch(error){if(epoch===transferEpoch){scheduleCopy($('transferStatus'),error.message);$('confirmTransfer').disabled=false}}};
let logRange='all',logClearing=false;
try{$('logAuto').checked=localStorage.getItem('hamster.schedules.logs.auto.v1')!=='false'}catch{}
function openTaskLogs(job,selectedID=''){
 logJob={ID:job.ID,Name:job.Name};logRunID=selectedID;logEpoch++;logPending=false;logRange='all';logClearing=false;
 $('logMode').value=selectedID?'single':'combined';$('logDates').hidden=true;$('logFrom').value='';$('logTo').value='';for(const b of document.querySelectorAll('[data-log-range]'))b.setAttribute('aria-pressed',String(b.dataset.logRange==='all'));
 scheduleCopy($('logTitle'),'查看日志 · {name}',{name:job.Name});$('logRecords').replaceChildren();updateLogText('正在读取日志…',false);scheduleCopy($('runInfo'),'');scheduleCopy($('logNotice'),'');scheduleCopy($('logLocation'),'');scheduleCopy($('logStats'),'');$('clearLogs').disabled=true;
 if(!$('output').open)$('output').showModal();renderTaskLogs();
}
function updateLogText(source,copyable){
 const log=$('log'),previous=log.scrollTop,atBottom=log.scrollHeight-log.clientHeight-previous<24;
 const before=log.textContent;
 if(copyable)scheduleCopy(log,'{output}',{output:source});
 else scheduleCopy(log,source);
 if(log.textContent!==before)log.scrollTop=atBottom?log.scrollHeight:previous;
 $('copyLog').disabled=!copyable;
}
function filteredLogRecords(){const records=(data.Runs||[]).filter(r=>r.JobID===logJob.ID);return records}
function renderTaskLogs(){
 if(!logJob||!$('output').open||logClearing)return;
 const combined=$('logMode').value==='combined',job=(data.Jobs||[]).find(j=>j.ID===logJob.ID),records=filteredLogRecords();
 $('runFromLog').disabled=!job||job.Queued||records.some(r=>r.Status==='running');scheduleAttribute($('runFromLog'),'title',!job?'此任务已删除':job.Queued?'此任务已在等待队列':records.some(r=>r.Status==='running')?'此任务正在运行':'立即执行当前任务');
 if(!job&&!records.length){$('logRecords').replaceChildren();$('logLayout').classList.add('combined-log');$('logRecords').hidden=true;scheduleCopy($('logStats'),'共 {count} 条记录',{count:0});$('clearLogs').disabled=true;scheduleCopy($('runInfo'),'任务已删除');updateLogText('此任务已删除，保留的日志已清空。',false);return}
 $('logLayout').classList.toggle('combined-log',combined);$('logRecords').hidden=combined;for(const b of document.querySelectorAll('[data-log-range]'))b.disabled=!combined;$('logDates').hidden=!combined||logRange!=='custom';
 if(combined){if(!logPending)loadCombinedLog();return}
 $('logRecords').replaceChildren();scheduleCopy($('logStats'),'共 {count} 条执行记录',{count:records.length});$('clearLogs').disabled=!records.some(r=>r.Status!=='running');
 if(!records.length){logRunID='';logEpoch++;logPending=false;scheduleCopy($('runInfo'),'此任务还没有执行记录。');updateLogText('可以点击上方“执行任务”，或等待下次计划执行。',false);return}
 if(!records.some(r=>r.ID===logRunID)){logRunID=records[0].ID;logEpoch++;logPending=false;updateLogText('正在读取日志…',false)}
 for(const r of records){const b=node('button',undefined,'log-record');b.type='button';b.setAttribute('aria-pressed',String(r.ID===logRunID));b.append(node('span',date(r.Started)),scheduleCopy(node('small',undefined,r.Status),status[r.Status]||r.Status));b.onclick=()=>{logRunID=r.ID;reloadLogView()};$('logRecords').append(b)}
 const selected=records.find(r=>r.ID===logRunID);if(selected&&!logPending)loadTaskLog(selected);
}
async function loadCombinedLog(){
 const epoch=++logEpoch,jobID=logJob.ID;logPending=true;
 if(logRange==='custom'&&(!$('logFrom').value||!$('logTo').value)){scheduleCopy($('runInfo'),'请选择开始与结束日期，再点击查询。');updateLogText('',false);logPending=false;return}
 try{const result=await api({Action:'logs',ID:jobID,Params:{range:logRange,from:$('logFrom').value,to:$('logTo').value}});if(epoch!==logEpoch||!$('output').open||logJob?.ID!==jobID)return;
 scheduleCopy($('logLocation'),'日志目录：{directory}',{directory:result.Directory});$('logLocation').title=result.Directory;scheduleCopy($('logStats'),'共 {count} 条 · {size} KB',{count:result.Total,size:((result.Bytes||0)/1024).toFixed(1)});$('clearLogs').disabled=!result.Completed;
 scheduleCopy($('runInfo'),result.Truncated?'显示 {matched} / {total} 条 · 从早到晚排列 · {zone} · 已截取末尾约 1 MB':'显示 {matched} / {total} 条 · 从早到晚排列 · {zone}',{matched:result.Matched,total:result.Total,zone:result.Timezone});updateLogText(result.Output||(result.Total?'此时间范围内没有执行记录。':'此任务还没有执行记录。'),Boolean(result.Output));
 }catch(error){if(epoch===logEpoch&&$('output').open){scheduleCopy($('runInfo'),'读取日志失败：{error}',{error:()=>scheduleText(error.message)});$('copyLog').disabled=true}}
 finally{if(epoch===logEpoch)logPending=false}
}
async function loadTaskLog(selected){
 const epoch=++logEpoch,jobID=logJob.ID;logPending=true;
 try{const r=await api({Action:'detail',ID:selected.ID});if(epoch!==logEpoch||!$('output').open||logJob?.ID!==jobID)return;
 if(r.JobID!==jobID)throw Error('日志不属于当前任务');scheduleCopy($('runInfo'),r.Finished&&!r.Finished.startsWith('0001-')?'{start} · {status} · 结束：{end}':'{start} · {status}',{start:date(r.Started),status:()=>scheduleText(status[r.Status]||r.Status),end:date(r.Finished)});updateLogText(r.Output||(r.Status==='running'?'执行中，暂无输出；有新输出时会自动显示。':'无输出'),Boolean(r.Output));
 }catch(error){if(epoch===logEpoch&&$('output').open){scheduleCopy($('runInfo'),'读取日志失败：{error}',{error:()=>scheduleText(error.message)});$('copyLog').disabled=true}}
 finally{if(epoch===logEpoch)logPending=false}
}
function reloadLogView(){logEpoch++;logPending=false;renderTaskLogs()}
$('logMode').onchange=reloadLogView;$('logAuto').onchange=()=>{try{localStorage.setItem('hamster.schedules.logs.auto.v1',String($('logAuto').checked))}catch{}logEpoch++;logPending=false;if($('logAuto').checked)renderTaskLogs()};
for(const b of document.querySelectorAll('[data-log-range]'))b.onclick=()=>{logRange=b.dataset.logRange;for(const tab of document.querySelectorAll('[data-log-range]'))tab.setAttribute('aria-pressed',String(tab===b));reloadLogView()};$('applyLogDates').onclick=reloadLogView;
$('clearLogs').onclick=async()=>{if(!logJob||logClearing)return;const job={...logJob};if(!await askSchedule({title:'清空任务日志',message:'清空此任务全部已结束的执行记录和日志？不受当前时间筛选限制，清空后无法恢复。正在运行的记录与输出保留，任务配置和执行周期不变。',names:[job.Name],action:'确认清空',danger:true}))return;
 if(logJob?.ID!==job.ID||!$('output').open)return;logClearing=true;logEpoch++;logPending=false;$('clearLogs').disabled=true;
 try{const result=await api({Action:'clear-logs',ID:job.ID});if(logJob?.ID!==job.ID||!$('output').open)return;logRunID='';scheduleCopy($('logNotice'),result.PendingFiles?'已清空 {count} 条已结束记录。其中 {pending} 个日志文件暂时被占用，重启时会再次尝试清理。':'已清空 {count} 条已结束记录。',{count:result.Count,pending:result.PendingFiles})}
 catch(error){if(logJob?.ID===job.ID&&$('output').open)scheduleCopy($('logNotice'),'清空失败：{error}',{error:()=>scheduleText(error.message)})}
 finally{logClearing=false;await refresh();if(logJob?.ID===job.ID&&$('output').open&&!$('logAuto').checked)renderTaskLogs()}
};
$('runFromLog').onclick=async()=>{if(!logJob)return;const job={...logJob};if(!await askSchedule({title:'执行任务',message:'立即执行此任务？脚本或请求可能修改文件和外部服务。',names:[job.Name],action:'确认执行'}))return;$('runFromLog').disabled=true;try{await api({Action:'run',ID:job.ID});if(logJob?.ID===job.ID)scheduleCopy($('logNotice'),'任务已提交，可在日志中查看进度。');await refresh();if(logJob?.ID===job.ID&&$('output').open&&!$('logAuto').checked)reloadLogView()}catch(error){if(logJob?.ID===job.ID){scheduleCopy($('logNotice'),error.message);$('runFromLog').disabled=false}}};

async function refresh(){if(loading)return;loading=true;try{data=await api({Action:'list'});platform=data.Platform;scheduleCopy($('message'),data.Error||'');render()}catch(e){scheduleCopy($('message'),e.message)}finally{loading=false}}
function describePeriod(j){
 const clock=String(j.AtHour||0).padStart(2,'0')+':'+String(j.AtMinute||0).padStart(2,'0');
 const weekdays=['星期日','星期一','星期二','星期三','星期四','星期五','星期六'];
 const minute=j.AtMinute,every=j.Every;
 switch(j.Period){
  case 'day':return ['每天 {clock}',{clock}];
  case 'day-n':return ['每 {every} 天 {clock}',{every,clock}];
  case 'hour':return ['每小时第 {minute} 分钟',{minute}];
  case 'hour-n':return ['每 {every} 小时，第 {minute} 分钟',{every,minute}];
  case 'minute-n':return ['每 {every} 分钟',{every}];
  case 'second-n':return ['每 {every} 秒',{every}];
  case 'week':return ['{day} {clock}',{day:()=>window.hamsterPresentation?.text(weekdays[j.Weekday]||'—')||weekdays[j.Weekday]||'—',clock}];
  case 'month':return ['每月 {day} 日 {clock}',{day:j.Day,clock}];
  default:return j.Interval?['固定间隔 {seconds} 秒',{seconds:j.Interval}]:['{cron}',{cron:j.Cron||''}];
 }
}
let previewTimer,previewEpoch=0;
function scheduleFields(){const period=$('period').value;return {Period:period==='interval'?'':period,Every:Number($('every').value),AtHour:$('hour').disabled?0:Number($('hour').value),AtMinute:$('minute').disabled?0:Number($('minute').value),Day:Number($('day').value),Weekday:Number($('weekday').value),Interval:period==='interval'?Math.round(Number($('minutes').value)*60):0,Cron:$('cron').value}}
function queueSchedulePreview(){
 clearTimeout(previewTimer);const epoch=++previewEpoch,j=scheduleFields();
 const [period,values]=describePeriod(j);
 scheduleCopy($('scheduleDescription'),j.Period==='cron'?'按照自定义 Cron 规则执行。':'{period}执行。',{period:()=>window.hamsterPresentation?.text(period,values)||interpolate(period,values)});
 $('scheduleTimes').replaceChildren();scheduleCopy($('schedulePreviewHint'),'正在计算接下来的执行时间…');
 const inputs=[...$('periodFields').querySelectorAll('input,select'),$('cron')].filter(el=>!el.disabled);
 if(inputs.some(el=>!el.value||!el.checkValidity())){scheduleCopy($('schedulePreviewHint'),'请先填写有效的周期参数。');return}
 previewTimer=setTimeout(async()=>{if(!$('editor').open||epoch!==previewEpoch)return;
 try{const result=await api({Action:'preview',Job:j});if(epoch!==previewEpoch||!$('editor').open)return;
 for(const time of result.Times||[]){
  const parts=/^(\d{4}-\d\d-\d\d)（(周[日一二三四五六])）(\d\d:\d\d:\d\d)$/.exec(time);
  const weekday=parts?.[2];
  $('scheduleTimes').append(parts?scheduleCopy(node('li'),'{date}（{weekday}）{clock}',{date:parts[1],weekday:()=>window.hamsterPresentation?.text(weekday)||weekday,clock:parts[3]}):node('li',time));
 }
 scheduleCopy($('schedulePreviewHint'),'按服务端当前时间 {time} 推算接下来 5 次（{zone}）。仅作示例，保存并启用后才执行；任务未完成时不会重复运行。',{time:result.Now,zone:result.Timezone});
 }catch(error){if(epoch===previewEpoch&&$('editor').open)scheduleCopy($('schedulePreviewHint'),'无法生成执行时间：{error}',{error:error.message})}
 },250);
}
function fields(){$('retryPOSTField').hidden=$('method').value!=='POST';const p=$('period').value;$('httpFields').hidden=$('kind').value!=='http';$('scriptFields').hidden=$('kind').value!=='script';
 $('periodFields').hidden=p==='cron';const limits={'day-n':[31,'天'],'hour-n':[24,'小时'],'minute-n':[60,'分钟'],'second-n':[59,'秒']};
 const visibility={everyField:!!limits[p],weekField:p==='week',dayField:p==='month',hourField:['day','day-n','week','month'].includes(p),minuteField:['day','day-n','hour','hour-n','week','month'].includes(p),intervalFields:p==='interval',cronField:p==='cron'};
 for(const [id,visible]of Object.entries(visibility)){$(id).hidden=!visible;for(const input of $(id).querySelectorAll('input,select'))input.disabled=!visible}
 if(limits[p]){$('every').max=limits[p][0];scheduleCopy($('everyUnit'),limits[p][1])}
 scheduleCopy($('periodHint'),({'day-n':'按日历日步长执行，从每月 1 日重新计数。例如 N=2：1、3、5 日……。','hour-n':'按小时步长执行，每天从 0 点重新计数。例如 N=2：0、2、4 点……。','minute-n':'按分钟步长执行，每小时从第 0 分钟重新计数。','second-n':'高频执行：工具箱运行后每 N 秒触发，同一任务未结束时跳过，不补跑。建议先手动测试。','month':'没有所选日期的月份会跳过。','interval':'保留旧任务的固定间隔，从启动或执行时重新计时。'})[p]||'按服务端电脑本地时间执行。');
}
function restorePeriod(j){
 if(j.Period){$('period').value=j.Period;$('every').value=j.Every||1;$('hour').value=j.AtHour||0;$('minute').value=j.AtMinute||0;$('day').value=j.Day||1;$('weekday').value=j.Weekday??1;$('cron').value=j.Cron||'';return}
 if(j.Interval){$('period').value='interval';$('minutes').value=j.Interval/60;return}
 const f=(j.Cron||'').trim().split(/\s+/),num=v=>/^\d+$/.test(v||'');
 $('period').value='cron';$('cron').value=j.Cron||'';
 if(f.length===5&&num(f[0])){$('minute').value=Number(f[0]);if(num(f[1])){$('hour').value=Number(f[1]);if(f[2]==='*'&&f[3]==='*'&&f[4]==='*')$('period').value='day';else if(f[2]==='*'&&f[3]==='*'&&num(f[4])){$('period').value='week';$('weekday').value=Number(f[4])%7}else if(num(f[2])&&f[3]==='*'&&f[4]==='*'){$('period').value='month';$('day').value=Number(f[2])}}else if(f.slice(1).every(v=>v==='*'))$('period').value='hour'}
}
function open(j){$('form').reset();scheduleCopy($('formError'),'');$('jobID').value=j?.ID||'';scheduleCopy($('editorTitle'),j?.ID?'编辑计划任务':'新建计划任务');$('shell').replaceChildren();for(const name of platform==='windows'?['powershell','cmd','sh','bash']:['sh','bash']){const o=node('option',name);o.value=name;$('shell').append(o)}
 if(j){for(const [id,key]of Object.entries({name:'Name',kind:'Kind',shell:'Shell',script:'Script',directory:'Directory',url:'URL',method:'Method',body:'Body',timeout:'Timeout',expectedStatus:'ExpectedStatus',responseContains:'ResponseContains',retryCount:'RetryCount',retryDelay:'RetryDelay'}))$(id).value=j[key]||'';$('headers').value=JSON.stringify(j.Headers||{},null,2);$('enabled').checked=j.Enabled;$('retryCount').value=String(j.RetryCount||0);$('retryDelay').value=j.RetryDelay||5;$('retryPOST').checked=!!j.RetryPOST;$('readPaths').value=(j.ReadPaths||[]).join('\n');$('writePaths').value=(j.WritePaths||[]).join('\n');restorePeriod(j);}
 fields();editing=true;$('editor').showModal();$('name').focus();queueSchedulePreview();
}
window.addEventListener('hamster-schedule-overlay',event=>{editing=Boolean(event.detail)});window.addEventListener('hamster-schedule-template',event=>{const job={...event.detail,ID:'',Enabled:false};open(job)});
$('create').onclick=()=>open();$('refresh').onclick=refresh;$('kind').onchange=fields;$('method').onchange=fields;$('period').onchange=()=>{fields();queueSchedulePreview()};for(const id of ['every','weekday','day','hour','minute','minutes','cron'])$(id).addEventListener('input',queueSchedulePreview);$('close').onclick=()=>$('editor').close();$('editor').onclose=()=>{editing=false;clearTimeout(previewTimer);previewEpoch++};$('closeOutput').onclick=()=>$('output').close();$('output').addEventListener('close',()=>{logEpoch++;logPending=false;logJob=null;logRunID=''});$('refreshLogs').onclick=async()=>{await refresh();if(!$('logAuto').checked)reloadLogView()};$('copyLog').onclick=async()=>{try{await navigator.clipboard.writeText($('log').textContent);scheduleCopy($('copyLog'),'已复制');setTimeout(()=>scheduleCopy($('copyLog'),'复制日志'),1500)}catch{scheduleCopy($('logNotice'),'请选中输出后复制')}};
$('form').onsubmit=async e=>{e.preventDefault();$('save').disabled=true;try{let headers={};if($('headers').value.trim()){headers=JSON.parse($('headers').value);if(!headers||Array.isArray(headers)||typeof headers!=='object'||Object.values(headers).some(v=>typeof v!=='string'))throw Error('请求头需为 JSON 对象，值为字符串')}
 const job={Name:$('name').value,Kind:$('kind').value,Shell:$('shell').value,Script:$('script').value,Directory:$('directory').value,URL:$('url').value,Method:$('method').value,Body:$('body').value,Headers:headers,Timeout:Number($('timeout').value),Enabled:$('enabled').checked,ExpectedStatus:$('kind').value==='http'?Number($('expectedStatus').value):0,ResponseContains:$('kind').value==='http'?$('responseContains').value:'',RetryCount:$('kind').value==='http'?Number($('retryCount').value):0,RetryDelay:Number($('retryDelay').value),RetryPOST:$('retryPOST').checked,ReadPaths:$('kind').value==='script'?$('readPaths').value.split(/\r?\n/).map(p=>p.trim()).filter(Boolean):[],WritePaths:$('kind').value==='script'?$('writePaths').value.split(/\r?\n/).map(p=>p.trim()).filter(Boolean):[],...scheduleFields()};await api({Action:'save',ID:$('jobID').value,Job:job});$('editor').close();await refresh()}catch(e){scheduleCopy($('formError'),e.message)}finally{$('save').disabled=false}};
refresh();setInterval(()=>{if(!document.hidden&&!editing)refresh()},4000);
})();
