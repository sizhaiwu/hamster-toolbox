'use strict';

// The outer Explorer owns the tabs, workspace, clipboard and sidebar. Each
// secondary column runs the normal file viewer in its own browsing context.
// No session, paths, selections or transfer tokens go into the frame URL.
window.explorerPanes=(()=>{
 const limit=4,frames=new Map();
 const host=window.parent!==window?window.parent.explorerPanes?.connect(window):null;
 const child=Boolean(host);
 if(child)document.documentElement.classList.add('explorer-embedded');
 let rail,observer,scheduled=0,weights=[],layoutKey='',ready=false,resizing;
 let primaryScroll,scrollRange,mirroredY=0;
 // activeFileTab owns the primary listing. Shared controls instead follow the
 // last focused pane, even while keyboard focus is in the sidebar or tab strip.
 let focused='';
 const focusedID=()=>frames.has(focused)?focused:activeFileTab;
 const groupTabs=group=>group?fileTabs.filter(t=>!t.bin&&t.group===group):[];
 const siblings=()=>groupTabs(activeTab()?.group).filter(t=>t.id!==activeFileTab);
 const dirty=()=>mutating||transferBusy()||editorTabs.some(tabDirty)||savingEditor()||!!inlineRename||Boolean(document.querySelector('dialog[open]'));
 const peer={
   dirty,
   drag:()=>explorerResourceDrag,
   pointerDrag(event,drop){
     const target=document.elementFromPoint(event.clientX,event.clientY);
     if(drop)void finishExplorerResourceDrag(target,event);
     else updateExplorerResourceDrag(target,event);
   },
   busy:()=>transferBusy(),
   locked:(...args)=>localTransferPathBusy(...args),
   touches:state=>localTransferTouchesListing(state),
   using:clip=>localTransferUses(clip),
   clipboard(clip){resourceClipboard=clip;syncResourceClipboard()},
   clipboardKey(action,event){explorerClipboardShortcut(action,event)},
   update(){updateMutationActions(selected())},
   driveSpace(progress){if(!child)scheduleDriveSpace(progress)},
   applySpace(spaces){applyDriveSpace(spaces)},
   refresh(){$('refresh').click()},
   setFocused(value){document.querySelector('#app>main').classList.toggle('pane-focused',value)},
   navigate(folder,options){
     if(explorerBlockingDialog()||inlineRename)return false;
     return navigate(folder,options);
   },
   appearance(options){Object.assign(explorerOptions,options);applyExplorerAppearance()},
   clearThumbnails(){clearPhotoCache()},
   pagination(size,all){setExplorerPagination(size,all,true)},
   snapshot(){
     if(!ready)return;
     rememberTab();
     return activeTab();
   }
 };
 function clients(){
   return [peer,...Array.from(frames.values(),record=>record.client).filter(Boolean)];
 }
 // The source owns the drag until drop or cancellation. Only live panes in
 // this window can find it. File names and versions never travel in drag data.
 function currentDrag(){
   if(child)return host.drag();
   if(explorerResourceDrag&&explorerResourceDrag.kind!=='touch')return explorerResourceDrag;
   for(const record of frames.values()){
     const drag=record.client?.drag();
     if(drag&&drag.kind!=='touch')return drag;
   }
 }
 function pointerDrag(frame,event,drop){
   const record=[...frames.values()].find(r=>r.frame===frame);
   if(!record?.client)return false;
   const box=frame.getBoundingClientRect(),{ctrlKey,metaKey,shiftKey}=event;
   record.client.pointerDrag({clientX:event.clientX-box.left,clientY:event.clientY-box.top,ctrlKey,metaKey,shiftKey},drop);
   return true;
 }
 function someOther(source,key,args){
   return clients().some(client=>client!==source&&client[key](...args));
 }
 function other(key,...args){
   return child?host.other(key,args):frames.size>0&&someOther(peer,key,args);
 }
 function broadcast(source,key,args){
   for(const client of clients())if(client!==source)client[key](...args);
 }
 function notify(key,...args){
   if(child)host.notify(key,args);
   else if(frames.size)broadcast(peer,key,args);
 }
 function connect(source){
   // Only accept a live frame created here, never arbitrary message senders.
   const record=[...frames.values()].find(r=>r.frame.contentWindow===source);
   if(!record||child)return;
   record.connected=true;
   const id=record.id,valid=()=>frames.get(id)===record;
   return {
     initial(){
       const tab=fileTabs.find(t=>t.id===id);
       if(!valid()||!tab||tab.bin)return;
       return {...tab,group:undefined};
     },
     attach(client){
       if(!valid())return;
       record.client=client;
       client.clipboard(resourceClipboard);
       client.appearance(explorerOptions);
       client.pagination(pageSize,showAll);
       client.setFocused(focused===id);
       if(record.pending){
         const {folder,options}=record.pending;
         delete record.pending;
         client.navigate(folder,options);
       }
     },
     save(state){if(valid())receive(record,state,true)},
     open(location){if(valid())return openFileTab(location)},
     pin(folder,add){if(valid())return setQuickAccess(folder,add)},
     pinned(folder){return valid()&&inQuickAccess(folder)},
     action(key){if(valid())paneShortcut(id,key)},
     drag(){if(valid()&&record.client)return currentDrag()},
     notify(key,args){if(valid()&&record.client)broadcast(record.client,key,args)},
     other(key,args){return valid()&&!!record.client&&someOther(record.client,key,args)},
     focus(){if(valid()){closeContextMenu();markFocused(id)}},
     expire(){if(valid())expireExplorerSession('boot',true)}
   };
 }
 function restore(){
   const tab=host.initial();
   if(!tab||!allowedLocation(tab))throw Error(explorerText('分栏加载失败，请重新打开该标签页。'));
   fileTabs=[tab];activeFileTab=tab.id;
 }
 function publish(){if(child&&activeTab())host.save(activeTab())}
 function receive(record,state,save){
   const tab=fileTabs.find(t=>t.id===record.id);
   if(!tab||!state||tab.id!==state.id||tab.id===activeFileTab||!allowedLocation(state))return;
   const changed=tab.path!==state.path||tab.root!==state.root;
   Object.assign(tab,restoreHistoryLocation(state),{back:state.back.slice(),forward:state.forward.slice()});
   if(!save)return;
   if(changed){
     renderTabs();
     if(focused===record.id)syncExplorerSidebarSelection();
   }
   persistTabs();
 }
 function canLeave(id=null){
   if(child)return true;
   for(const record of frames.values())if(!id||record.id===id){
     if(record.client?.dirty()){say('请先完成其他分栏中的操作或保存编辑，再关闭分栏。',true);return false}
     receive(record,record.client?.snapshot(),false);
   }
   return true;
 }
 function remove(record){
   resizing?.cancel();
   currentDrag()?.cancel();
   frames.delete(record.id);
   document.getElementById(record.id)?.setAttribute('aria-controls','entries');
   record.frame.remove();record.separator.remove();
 }
 function reset(){
   if($('viewer').classList.contains('pane-preview')&&$('viewer').open)$('viewer').close();
   for(const record of frames.values())remove(record);
   markFocused('',true);
   if(rail)rail.hidden=true;
   document.body.classList.remove('explorer-split');
   document.documentElement.style.removeProperty('--pane-reserved');
   layoutKey='';
 }
 function markFocused(id,redraw=false){
   const next=frames.has(id)?id:'',changed=next!==focused;
   if(!changed&&!redraw)return;
   focused=next;
   const current=focusedID(),split=frames.size>0;
   for(const tab of fileTabs){
     const label=document.getElementById(tab.id);
     if(!label)continue;
     const selected=tab.id===current;
     label.parentElement.classList.toggle('pane-focused',split&&selected);
     label.parentElement.classList.toggle('active',selected);
     label.setAttribute('aria-selected',String(selected));
     label.tabIndex=selected?0:-1;
   }
   peer.setFocused(split&&!focused);
   for(const record of frames.values()){
     record.frame.classList.toggle('pane-focused',record.id===focused);
     record.client?.setFocused(record.id===focused);
   }
   if(changed){
     syncExplorerSidebarSelection();
     requestAnimationFrame(revealActiveFileTab);
   }
 }
 function openPrimaryPreview(){
   if(!frames.size)return false;
   // A modal in the host document would also disable its sibling frames.
   // Block only controls covered by the preview, leaving shared tabs accessible.
   const viewer=$('viewer');
   const covered=document.querySelectorAll('#app>main :is(.explorer-command-bar,.explorer-content,.explorer-footer,.back-top):not([inert])');
   viewer.classList.add('pane-preview');
   viewer.show();
   for(const area of covered)area.inert=true;
   viewer.addEventListener('close',()=>{
     for(const area of covered)area.inert=false;
     viewer.classList.remove('pane-preview');
   },{once:true});
   configureCompactViewer();
   return true;
 }
 function navigateSidebar(folder,options){
   const target=frames.get(focused);
   if(!target){
     if($('viewer').open&&$('viewer').classList.contains('pane-preview'))$('viewer').close();
     return navigate(folder,options);
   }
   target.frame.focus();
   if(target.client)return target.client.navigate(folder,options);
   // The tab can be clicked before its embedded explorer has finished booting.
   target.pending={folder,options};
 }
 function interceptSwitch(id){
   if(child||!frames.size)return false;
   if(activeTab()&&!rail.hidden){
     const target=frames.get(id);
     if(target){target.frame.focus();markFocused(id);return true}
     if(id===activeFileTab){document.getElementById(id)?.focus();markFocused(id);return true}
   }
   if(!canLeave())return true;
   reset();return false;
 }
 function paneShortcut(id,key){
   if(mutating||explorerBlockingDialog())return;
   const current=fileTabs.findIndex(t=>t.id===id);
   if(current<0)return;
   if(key==='closeTab')return closeFileTab(id);
   if(key==='newTab')return openFileTab(fileTabs[current]);
   if(key==='prevTab'||key==='nextTab'){
     const index=(current+(key==='nextTab'?1:-1)+fileTabs.length)%fileTabs.length;
     return switchFileTab(fileTabs[index].id);
   }
   if(/^tab[1-9]$/.test(key)){
     const tab=key==='tab9'?fileTabs.at(-1):fileTabs[Number(key.slice(3))-1];
     if(tab)return switchFileTab(tab.id);
   }else explorerShortcuts.run(key);
 }
 function hostAction(key){
   if(child)host.action(key);
   else if(frames.has(focused))paneShortcut(focused,key);
   else return false;
   return true;
 }
 function routeClipboardKey(action,event){
   // A shared tab, sidebar button or divider can hold keyboard focus in the
   // primary document while the user is working in a secondary pane.
   const target=frames.get(focused);
   if(!target)return false;
   target.client?.clipboardKey(action,event);
   return true;
 }
 function change(tab,action){
   if(mutating||!tab||tab.bin)return;
   const anchor=activeTab();
   if(action==='join'){
     if(!anchor||anchor.bin||tab.group||anchor.id===tab.id)return;
     if(groupTabs(anchor.group).length>=limit){say('每组最多并排显示 4 个标签页',true);return}
     anchor.group??=tabID();tab.group=anchor.group;
   }else{
     if(!canLeave(action==='leave'&&tab.id!==activeFileTab?tab.id:null))return;
     if(action==='leave')delete tab.group;
     else for(const member of groupTabs(tab.group))delete member.group;
   }
   renderTabs();persistTabs();
   if(action==='join'&&rail.hidden)say('窗口太窄，已保留分栏组，拉宽窗口后自动并排显示。');
 }
 function toggle(){
   if(child){host.action('split');return}
   const current=activeTab();
   if(!current||current.bin||mutating||!optionOn('tabs'))return;
   if(current.group)return change(current,'dissolve');
   const at=fileTabs.indexOf(current);
   let other=[...fileTabs.slice(at+1),...fileTabs.slice(0,at).reverse()].find(t=>!t.bin&&!t.group);
   if(!other){
     if(fileTabs.length>=maxFileTabs){say('最多打开20个标签页，请先关闭不需要的标签。',true);return}
     rememberTab();
     other={...current,id:tabID(),back:[...current.back],forward:[...current.forward]};
     fileTabs.splice(at+1,0,other);
   }
   change(other,'join');
 }
 function menu(menu,tab){
   if(child||tab.bin)return;
   const current=activeTab();
   const add=(action,label,run,enabled=true)=>{
     const button=contextMenuButton(label,()=>{closeContextMenu();run()},enabled&&!mutating,'columnsView');
     button.dataset.paneAction=action;menu.append(button);
   };
   if(tab.group){
     add('leave','移出分栏组',()=>change(tab,'leave'));
     add('dissolve','取消分栏',()=>change(tab,'dissolve'));
   }else if(tab===current)add('split','并排显示标签页',toggle);
   else if(current&&!current.bin){
     const full=groupTabs(current.group).length>=limit;
     add('join',full?'每组最多并排显示 4 个标签页':current.group?'加入当前分栏组':'与当前标签分栏',()=>change(tab,'join'),!full);
   }
 }
 function addFrame(tab){
   const separator=document.createElement('div'),frame=document.createElement('iframe');
   separator.tabIndex=0;separator.className='pane-separator';separator.setAttribute('role','separator');
   separator.setAttribute('aria-orientation','vertical');explorerHint(separator,'拖动调整分栏宽度');
   frame.className='explorer-pane';frame.referrerPolicy='no-referrer';
   frame.id='pane-'+tab.id;
   const record={id:tab.id,frame,separator};
   frames.set(tab.id,record);
   frame.src=location.pathname;
   frame.addEventListener('load',()=>{
     // The document load event can precede the initial directory request.
     if(frames.get(tab.id)===record&&!record.connected)say('分栏加载失败，请重新打开该标签页。',true);
   });
   rail.append(separator,frame);
   const clamp=delta=>{
     const index=record.index,min=record.min;
     return Math.max(min-weights[index],Math.min(weights[index+1]-min,delta));
   };
   const adjust=delta=>{
     const index=record.index,shift=clamp(delta);
     weights[index]+=shift;weights[index+1]-=shift;
     schedule();
   };
   // Move only the guide while captured. Resizing an iframe on every mouse
   // move repeatedly changes its responsive layout and repaints its contents.
   separator.onpointerdown=e=>{
     if(e.button!==0||resizing)return;
     e.preventDefault();
     separator.focus({preventScroll:true});
     const start=e.clientX,id=e.pointerId,controller=new AbortController();
     const options={signal:controller.signal};
     const cancel=()=>{
       controller.abort();resizing=null;
       separator.classList.remove('resizing');separator.style.removeProperty('transform');
       if(separator.hasPointerCapture(id))separator.releasePointerCapture(id);
     };
     resizing={cancel};
     separator.setPointerCapture(id);separator.classList.add('resizing');
     separator.addEventListener('pointermove',event=>{
       if(event.pointerId===id)separator.style.transform='translateX('+clamp(event.clientX-start)+'px)';
     },options);
     separator.addEventListener('pointerup',event=>{
       if(event.pointerId!==id)return;
       cancel();adjust(event.clientX-start);
     },options);
     separator.addEventListener('lostpointercapture',cancel,options);
     separator.addEventListener('pointercancel',cancel,options);
     window.addEventListener('blur',cancel,options);
     window.addEventListener('keydown',event=>{
       if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();cancel()}
     },{...options,capture:true});
   };
   separator.ondblclick=()=>{layoutKey='';schedule()};
   separator.onkeydown=e=>{
     if(!['ArrowLeft','ArrowRight','Home'].includes(e.key))return;
     e.preventDefault();
     if(e.key==='Home')separator.ondblclick();else adjust(e.key==='ArrowLeft'?-24:24);
   };
   return record;
 }
 // The first listing uses document scrolling (including history restoration,
 // marquee autoscroll and virtual rows). Mirror its range at the pane edge.
 function syncPrimaryScroll(){
   if(rail.hidden||primaryScroll.hidden)return;
   if(Math.abs(primaryScroll.scrollTop-window.scrollY)>.5)primaryScroll.scrollTop=window.scrollY;
   mirroredY=primaryScroll.scrollTop;
 }
 function sizePrimaryScroll(){
   if(rail.hidden)return;
   const doc=document.scrollingElement;
   const range=doc.scrollHeight-doc.clientHeight;
   primaryScroll.hidden=range<=0;
   scrollRange.style.height='calc(100% + '+Math.max(0,range)+'px)';
   syncPrimaryScroll();
 }
 function createPrimaryScroll(){
   primaryScroll=document.createElement('div');primaryScroll.id='primaryPaneScroll';
   primaryScroll.tabIndex=-1;primaryScroll.setAttribute('aria-hidden','true');
   scrollRange=document.createElement('div');
   primaryScroll.append(scrollRange);rail.append(primaryScroll);
   primaryScroll.addEventListener('pointerdown',()=>markFocused(activeFileTab));
   primaryScroll.addEventListener('scroll',()=>{
     if(rail.hidden||primaryScroll.hidden||primaryScroll.scrollTop===mirroredY)return;
     window.scrollTo({top:primaryScroll.scrollTop,behavior:'instant'});
   },{passive:true});
   window.addEventListener('scroll',syncPrimaryScroll,{passive:true});
   if(window.ResizeObserver){
     const resize=new ResizeObserver(sizePrimaryScroll);
     resize.observe(document.querySelector('#app>main'));resize.observe(rail);
   }
 }
 function schedule(){if(!scheduled)scheduled=requestAnimationFrame(()=>{scheduled=0;layout()})}
 function layout(){
   if(!rail||!activeTab())return;
   const others=siblings(),count=others.length+1;
   if(!others.length){if(frames.size)reset();return}
   const main=document.querySelector('#app>main'),tabs=document.querySelector('.tabs-row');
   const zoom=explorerZoom(),width=innerWidth-main.getBoundingClientRect().left;
   const min=Math.ceil(310*Math.max(1,zoom)),gap=7;
   const room=width-gap*others.length;
   const visible=innerWidth>760&&!tabs.hidden&&room>=count*min;
   if(!visible){
     if(!frames.size||clients().slice(1).some(c=>c.dirty()))return;
     for(const record of frames.values())receive(record,record.client?.snapshot(),false);
     reset();return;
   }
   for(const record of frames.values())if(!others.some(tab=>tab.id===record.id))remove(record);
   const key=[activeFileTab,...others.map(t=>t.id)].join('|');
   if(key!==layoutKey){
     resizing?.cancel();weights=Array(count).fill(room/count);layoutKey=key;
   }else if(Math.abs(weights.reduce((a,b)=>a+b,0)-room)>.01||weights.some(w=>w<min)){
     resizing?.cancel();
     // Keep the user's proportions when the sidebar or window changes size.
     const spare=weights.map(w=>Math.max(0,w-min)),total=spare.reduce((a,b)=>a+b,0);
     weights=spare.map(w=>min+(room-count*min)*(total?w/total:1/count));
   }
   const reserved=width-weights[0];
   document.body.classList.add('explorer-split');
   document.documentElement.style.setProperty('--pane-reserved',(reserved/zoom)+'px');
   rail.hidden=false;rail.style.width=reserved+'px';rail.style.top=tabs.getBoundingClientRect().bottom+'px';
   const viewer=$('viewer');
   viewer.style.setProperty('--pane-left',main.getBoundingClientRect().left+'px');
   viewer.style.setProperty('--pane-top',rail.style.top);
   viewer.style.setProperty('--pane-right',rail.style.width);
   if(viewer.open&&viewer.classList.contains('pane-preview'))configureCompactViewer();
   others.forEach((tab,i)=>{
     const record=frames.get(tab.id)||addFrame(tab);
     record.index=i;record.min=min;
     record.separator.style.order=i*2;record.frame.style.order=i*2+1;
     record.separator.setAttribute('aria-valuenow',String(Math.round(weights[i]/(weights[i]+weights[i+1])*100)));
     record.frame.style.width=weights[i+1]+'px';
     explorerCopyAttribute(record.frame,'title','分栏 {number}',{number:i+2});
     document.getElementById(tab.id)?.setAttribute('aria-controls',record.frame.id);
   });
   markFocused(focused,true);
   sizePrimaryScroll();
 }
 function render(){
   if(child||window.toolboxDesktopMedia?.standalone)return;
   if(!rail){
     rail=document.createElement('div');rail.id='explorerPanes';rail.hidden=true;document.body.append(rail);
     createPrimaryScroll();
     $('paneToggle').onclick=toggle;
     if(window.ResizeObserver){
       observer=new ResizeObserver(schedule);
       observer.observe(document.querySelector('.tabs-row'));observer.observe($('sidebar'));
     }
     window.addEventListener('resize',schedule);
     function focusPrimary(event){
       if(frames.size&&event.target.closest?.('#app>main,#viewer')&&!event.target.closest('.tabs-row'))markFocused(activeFileTab);
     }
     document.addEventListener('pointerdown',focusPrimary,true);
     document.addEventListener('focusin',focusPrimary,true);
     const viewer=$('viewer');
     window.addEventListener('keydown',event=>{
       if(event.key==='Escape'&&!event.defaultPrevented&&!focused&&viewer.open&&
          viewer.classList.contains('pane-preview')&&!document.fullscreenElement&&!document.querySelector('dialog:modal')){
         event.preventDefault();viewer.close();
       }
     });
   }
   const groups=[...new Set(fileTabs.map(t=>t.group).filter(Boolean))];
   for(const group of groups){
     const members=groupTabs(group);
     if(members.length===1){delete members[0].group;continue}
     for(const tab of members){
       const label=document.getElementById(tab.id);
       if(!label)continue;
       label.parentElement.dataset.paneGroup=String(groups.indexOf(group)+1);
       label.dataset.groupNumber=label.parentElement.dataset.paneGroup;
     }
   }
   const toggleButton=$('paneToggle'),grouped=!!activeTab()?.group;
   toggleButton.hidden=false;toggleButton.disabled=mutating||!!activeTab()?.bin;
   toggleButton.setAttribute('aria-pressed',String(grouped));
   explorerHint(toggleButton,grouped?'取消分栏':'并排显示标签页');
   layout();
 }
 if(child){
   window.addEventListener('pointerdown',()=>host.focus(),true);
   window.addEventListener('focus',()=>host.focus());
   window.addEventListener('hamster-explorer-ready',()=>{ready=true;host.attach(peer)},{once:true});
 }
 return {child,connect,restore,publish,hostAction,open:location=>host.open(location),
   focusedID,navigateSidebar,routeClipboardKey,openPrimaryPreview,pin:(folder,add)=>host.pin(folder,add),pinned:folder=>host.pinned(folder),
   toggle,render,menu,canLeave,interceptSwitch,other,notify,reset,schedule,currentDrag,pointerDrag,
   expire(){if(child)host.expire();else reset()},
   refresh(id){const record=frames.get(id);if(!record)return false;record.client?.refresh();return true}};
})();
