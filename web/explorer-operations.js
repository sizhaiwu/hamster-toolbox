// File operations live in this Explorer window, across its folder tabs.
// Keep summaries only. The existing history stacks own the actual undo handles.
const explorerOperations=(()=>{
 const icons={复制:'copy',剪切:'cut',移动:'cut',上传:'upload',重命名:'edit',新建文件夹:'folderOpen',新建文件:'file',
   移入回收站:'trash',永久删除:'trash',还原:'restoreAll',清空回收站:'emptyBin',解压:'archive'};
 let records=[],active=null,initialized=false,timer=0;
 const time=()=>performance.now();
 const text=(node,value)=>{
   if(node.textContent===value)return;
   if(node.firstChild?.nodeType===3)node.firstChild.data=value;else node.textContent=value;
 };
 // Small files cycle through copy, verification and cleanup several times
 // per second. Only expose a subphase if it actually lasts long enough.
 const phaseDelay=550;
 function setPhase(op,label){
   if(op.phase===label)return;
   op.phase=label;op.phaseSince=time();op.stage=null;
 }
 function transientPhase(op){
   return (op.phase==='正在校验'||op.phase==='正在清理源文件')&&time()-op.phaseSince<phaseDelay;
 }
 const clock=seconds=>{
   const n=Math.max(0,Math.ceil(seconds)),pad=x=>String(x).padStart(2,'0');
   return (n>=3600?Math.floor(n/3600)+':':'')+pad(Math.floor(n/60)%60)+':'+pad(n%60);
 };
 function title(op){
   // The queue and history identify the batch by its first item. Only the
   // running task follows the current source, without retaining file objects.
   const name=op===active?op.currentName??op.name:op.name;
   return [explorerText(op.label),name,op.total>1?explorerText('{count} 项',{count:op.total}):''].filter(Boolean).join(' · ');
 }
 function metric(op){
   const speed=op.speed>0?bytes(Math.round(op.speed))+'/s':'';
   const status=cancelRequested?'正在取消':pausedTransfer?'已暂停':transientPhase(op)?'传输中':op.phase;
   const stage=status==='传输中'?op.percent:status===op.phase?op.stage:null;
   const phasePercent=Number.isFinite(stage)?' '+stage+'%':'';
   const count=op.files&&op.total===1?explorerText('已处理 {done} / {total} 个文件',op.files):explorerText('已处理 {done}/{total} 项',{done:op.done,total:op.total});
   const parts=[status?explorerText(status)+phasePercent:'',count];
   const rate=!status||status==='传输中'?speed:'';
   const estimate=rate&&op.remaining>0?explorerText(op.bytesTotal||op.total===1?'剩余约 {time}':'预计本阶段剩余约 {time}',{time:clock(op.remaining/op.speed)}):'';
   const detail=[rate,estimate].filter(Boolean).join(' · ');
   return {rate,summary:[parts.filter(Boolean).join(' · '),detail].filter(Boolean).join('\n')};
 }
 function describe(op){
   if(op===active)return metric(op).summary;
   if(!op.result)return [explorerText('已处理 {done}/{total} 项',{done:op.done,total:op.total}),op.phase&&explorerText(op.phase)].filter(Boolean).join(' · ');
   const info=[explorerText(op.result)];
   if(op.tokens?.length&&fileRedo.includes(op.tokens))info[0]=explorerText('已撤销');
   if(op.done!==op.total)info.push(explorerText('已处理 {done}/{total} 项',{done:op.done,total:op.total}));
   if(op.skipped)info.push(explorerText('已跳过 {count} 项',{count:op.skipped}));
   info.push(clock(op.elapsed));
   if(op.error)info.push(transferErrorText(op.error));
   return info.join(' · ');
 }
 function position(){
   if($('operationsPanel').hidden)return;
   const rect=$('operationsButton').getBoundingClientRect();
   const top=Math.max(8,Math.min(rect.bottom+6,innerHeight*.36));
   $('operationsPanel').style.setProperty('--ops-top',top+'px');
 }
 function open(show){
   $('operationsPanel').hidden=!show;
   $('operationsButton').setAttribute('aria-expanded',String(show));
   if(show){position();render();$('operationsList').scrollTop=0}
 }
 function placeEntry(){
   const tabs=document.querySelector('.tabs-row'),entry=$('operationsButton');
   const parent=!tabs.hidden?tabs:document.querySelector(viewingRecycleBin()?'.bin-heading':'.explorer-navigation .nav-buttons');
   if(entry.parentElement!==parent)parent.append(entry);
   position();
 }
 function begin(label,name,total=1){
   const op={label,name,total,done:0,percent:0,started:time(),phase:'正在准备'};
   records.unshift(op);
   render();
   return op;
 }
 function queueTransfer(label,items,cancel){
   const first=items[0],name=typeof first==='string'?first:first?.Name||first?.name;
   const op=begin(label,name,items.length);
   op.phase='等待传输';op.cancelPending=cancel;render();
   return op;
 }
 function beginTransfer(op,items){
   active=op;
   op.started=time();
   delete op.cancelPending;
   op.phase='正在准备';
   const sizes=items.map(x=>x.Dir?NaN:(x.Size??x.size));
   active.bytesTotal=sizes.every(Number.isFinite)?sizes.reduce((a,b)=>a+b,0):0;
   active.base=active.current=active.sampleBytes=active.loaded=0;
   active.sampleTime=time();
   $('operationIcon').replaceChildren(controlIcon(icons[op.label]));
   $('uploadProgress').hidden=false;
   // Local copy/move can pause only once the server has issued a handle.
   // Uploads pause between chunks. Shared transfers have no server control.
   $('pauseTransfer').hidden=op.label!=='上传';
   controls();
   return active;
 }
 function finish(op,{failed=false,cancelled=false,done=op.total,skipped=0,tokens,error='',details=false}={}){
   if(!op||op.result)return;
   scheduleDriveSpace();
   delete op.cancelPending;
   op.result=cancelled?'已取消':failed?'未完成':'已完成';
   if(records.length>40){
     let count=0;
     records=records.filter(item=>!item.result||++count<=40);
   }
   op.done=done;op.skipped=skipped;op.tokens=tokens;op.error=cancelled?'':error;
   op.elapsed=(time()-op.started)/1000;
   // Only the most recent interrupted transfer owns a retry snapshot.
   if(details){for(const previous of records)previous.details=false;op.details=true}
   if(op===active){
     delete op.currentName;
     active=null;clearTimeout(timer);timer=0;
     $('uploadProgress').hidden=true;
     $('operationsButton').classList.remove('is-transferring');
     $('operationRate').hidden=$('operationRing').hidden=true;
   }
   render();
 }
 function draw(){
   timer=0;
   const op=active;
   if(!op)return;
   scheduleDriveSpace(true);
   const {rate,summary}=metric(op);
   if(transientPhase(op)&&!pausedTransfer&&!cancelRequested)schedule();
   const caption=title(op);
   const heading=$('operationTitle');
   if(heading.title!==caption){text(heading,caption);heading.title=caption}
   text($('operationInfo'),summary);
   if($('uploadBar').value!==op.percent)$('uploadBar').value=op.percent;
   text($('operationRate'),rate||op.percent+'%');
   $('operationsButton').classList.add('is-transferring');
   $('operationRate').hidden=$('operationRing').hidden=false;
   $('operationRing').style.setProperty('--progress',op.percent+'%');
   if(!$('operationsPanel').hidden&&op.row){
     const name=op.row.querySelector('.operation-name'),bar=op.row.querySelector('progress');
     if(name.title!==caption){
       text(name,caption);name.title=caption;
       bar.setAttribute('aria-label',caption);
     }
     const status=op.row.querySelector('.operation-status');
     text(status,summary);status.title=summary;
     bar.value=op.percent;
   }
 }
 function schedule(){
   if(!timer)timer=setTimeout(draw,180);
 }
 function next(index,name){
   const op=active;
   op.currentName=name;
   op.base+=op.current;op.current=0;op.done=index;op.index=index;op.stage=null;op.files=null;
   setPhase(op,index?'传输中':'正在准备');
   op.remaining=op.bytesTotal?Math.max(0,op.bytesTotal-op.base):0;
   op.percent=Math.max(op.percent,Math.min(99,Math.floor(100*(op.bytesTotal?op.base/op.bytesTotal:index/op.total))));
   schedule();
 }
 // The copy, verify and cleanup counters can each span the same bytes.
 // Only positive deltas in the copy phase contribute to rate and ETA.
 function progress(data,batch){
   const op=active;
   if(!op||pausedTransfer||cancelRequested)return;
   if(data.FilesTotal>0)op.files={done:data.FilesDone,total:data.FilesTotal};
   if(data.Phase==='files'){
     // A tree of empty files has no byte counter. Use verified file count.
     if(data.Total>0){
       setPhase(op,'传输中');
       op.percent=Math.max(op.percent,Math.min(99,Math.floor(100*(op.index+data.Done/data.Total)/op.total)));
     }
     schedule();return;
   }
   if(batch&&Number.isInteger(data.Copied))op.done=op.index+data.Copied;
   if(data.Phase==='verify'||data.Phase==='cleanup'){
     setPhase(op,data.Phase==='verify'?'正在校验':'正在清理源文件');
     op.stage=data.Total>0?Math.min(100,Math.floor(data.Done/data.Total*100)):null;
   }else if(data.Total>0&&Number.isFinite(data.Done)){
     setPhase(op,'传输中');
     const current=Math.min(data.Total,Math.max(0,data.Done));
     const count=batch?.files.length||1;
     op.loaded+=Math.max(0,current-op.current);
     op.current=Math.max(current,op.current);
     const fraction=op.bytesTotal?(op.base+current)/op.bytesTotal:(op.index+count*current/data.Total)/op.total;
     op.percent=Math.max(op.percent,Math.min(99,Math.floor(100*fraction)));
     const now=time(),ms=now-op.sampleTime;
     if(ms>=900){
       const rate=(op.loaded-op.sampleBytes)*1000/ms;
       op.speed=op.speed?op.speed*.75+rate*.25:rate;
       op.sampleTime=now;op.sampleBytes=op.loaded;
     }
     op.remaining=op.bytesTotal?op.bytesTotal-op.base-current:data.Total-current;
   }
   schedule();
 }
 function controls(){
   if(!active)return;
   active.sampleTime=time();active.sampleBytes=active.loaded;active.speed=0;
   setExplorerCopy($('pauseTransfer'),pausedTransfer?'继续':'暂停');
   clearTimeout(timer);draw();render();
 }
 function render(){
   if(!initialized||$('operationsPanel').hidden)return;
   const list=$('operationsList'),scroll=list.scrollTop;
   const focused=document.activeElement,focusOp=records.find(op=>op.row?.contains(focused)),action=focused?.dataset.action;
   $('operationsEmpty').hidden=records.length>0;
   $('clearOperations').disabled=!records.some(op=>op.result);
   $('pauseQueue').hidden=!active||$('pauseTransfer').hidden;
   $('pauseQueue').disabled=$('pauseTransfer').disabled;
   setExplorerCopy($('pauseQueue'),pausedTransfer?'继续队列':'暂停队列');
   const rows=records.map(op=>{
     const row=document.createElement('div');row.className='operation-item';op.row=row;
     if(op===active)row.classList.add('operation-active');
     const body=document.createElement('div');body.className='operation-description';
     const name=document.createElement('div'),status=document.createElement('div');
     name.className='operation-name';name.dir='auto';name.title=name.textContent=title(op);
     status.className='operation-status';status.title=status.textContent=describe(op);
     if(op.result==='未完成')status.classList.add('operation-error');
     body.append(name,status);
     const actions=document.createElement('div');actions.className='operation-actions';
     function command(action,label,run,disabled=false){
       const btn=explorerAction(label,run);btn.type='button';btn.dataset.action=action;btn.disabled=disabled;
       actions.append(btn);
     }
     if(!op.result){
       const bar=document.createElement('progress');bar.max=100;bar.value=op.percent;
       bar.setAttribute('aria-label',name.textContent);body.append(bar);
       if(op===active){
         if(!$('pauseTransfer').hidden)command('pause',pausedTransfer?'继续':'暂停',toggleTransferPause,$('pauseTransfer').disabled);
         command('cancel','取消',cancelTransfer,$('cancelUpload').disabled);
       }else if(op.cancelPending)command('cancel','取消',op.cancelPending);
     }else{
       if(op.details&&lastTransferDetails)command('details','查看明细',()=>{open(false);showTransferDetails()});
       if(op.backupDetails)command('details','查看明细',()=>{open(false);showTransferDetails(op.backupDetails)});
       if(op.tokens?.length&&(fileUndo.includes(op.tokens)||fileRedo.includes(op.tokens))){
         const redo=fileRedo.includes(op.tokens);
         command(redo?'redo':'undo',redo?'重做':'撤销',()=>replayFiles(redo,op.tokens),mutating||transferBusy()||loading||viewingRecycleBin());
       }
     }
     row.append(controlIcon(icons[op.label]),body,actions);
     return row;
   });
   list.replaceChildren(...rows);list.scrollTop=scroll;
   if(action&&focusOp)focusOp.row.querySelector('[data-action="'+action+'"]')?.focus({preventScroll:true});
 }
 function init(){
   if(initialized)return;
   initialized=true;
   $('operationsButton').onclick=()=>open($('operationsPanel').hidden);
   $('operationOpen').onclick=()=>open(true);
   $('closeOperations').onclick=()=>{open(false);$('operationsButton').focus()};
   $('clearOperations').onclick=()=>{records=records.filter(op=>!op.result);render()};
   $('pauseQueue').onclick=toggleTransferPause;
   document.addEventListener('pointerdown',event=>{
     if(!$('operationsPanel').hidden&&!event.target.closest?.('#operationsPanel,#operationsButton,#operationOpen'))open(false);
   });
   document.addEventListener('keydown',event=>{
     if(event.key==='Escape'&&!$('operationsPanel').hidden&&!explorerBlockingDialog()){
       event.preventDefault();event.stopPropagation();open(false);$('operationsButton').focus();
     }
   },true);
   window.addEventListener('resize',position);
   window.addEventListener('hamster-presentation-change',()=>{position();if(active)controls();else render()});
 }
 function update(op,done,percent=done/Math.max(1,op.total)*100){
   if(!op||op.result)return;
   op.done=done;op.percent=percent;op.phase='';
   if(!$('operationsPanel').hidden&&op.row){
     text(op.row.querySelector('.operation-status'),describe(op));
     op.row.querySelector('progress').value=percent;
   }
 }
 return {init,begin,finish,update,queueTransfer,beginTransfer,progress,next,controls,render,placeEntry,
   reset(){records=[];open(false);$('operationsList').replaceChildren()},
   phase(label){if(active){setPhase(active,label);schedule()}},
   resumeAt(offset){if(active)active.current=offset}
 };
})();
