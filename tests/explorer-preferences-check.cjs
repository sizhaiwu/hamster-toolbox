const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
const ready=async t=>wait(()=>t.$('entries').children.length>0,'browser initialized');
const enter=async(t,path)=>{t.$('location').value=path;t.$('go').click();await wait(()=>t.$('location').value===path&&!t.$('newFolder').disabled,'directory entered')};
const legacy={
 'hamster.files.favorites':JSON.stringify(['E:\\legacy']),
 'hamster.files.view':JSON.stringify({view:'list',tileSize:290})
};
(async()=>{
 const store={value:null};let active=0,maxActive=0;
 const first=setup(true,{url:'http://localhost:18001/files/?session=first',preferencesStore:store,preferenceHook:async()=>{active++;maxActive=Math.max(active,maxActive);await new Promise(r=>setTimeout(r,15));active--;}});
 await ready(first);await enter(first,'E:\\demo');first.$('favorite').click();
 await wait(()=>store.value?.favorites.includes('E:\\demo')&&first.$('notice').textContent.includes('已添加到快速访问'),'favorite acknowledged by server');
 assert(first.$('notice').textContent.includes('重启后仍会保留'));
 first.$('tileSize').value='320';first.$('tileSize').dispatchEvent(new first.w.Event('input'));first.$('tileSize').dispatchEvent(new first.w.Event('change'));
 first.d.querySelector('.layout-shortcut[data-layout=list]').click();first.d.querySelector('.layout-shortcut[data-layout=grid]').click();first.d.querySelector('.layout-shortcut[data-layout=list]').click();
 await wait(()=>store.value?.tileSize===320&&store.value.view==='list'&&first.calls.filter(c=>c.route==='preferences').length===5&&active===0,'rapid changes saved in order');
 assert.equal(maxActive,1,'preference writes must be serialized');
 assert.deepEqual(store.value.favorites,['E:\\demo']);first.dom.window.close();

 // A fresh browser origin has no local storage, but receives owner settings on boot.
 const restarted=setup(true,{url:'http://localhost:18002/files/?session=second',preferencesStore:store,storage:legacy});await ready(restarted);
 assert.equal(restarted.$('favorites').querySelector('.location-name').textContent,'demo');assert.equal(restarted.$('tileSize').value,'320');assert(restarted.$('entries').classList.contains('list'));
 assert.equal(restarted.calls.filter(c=>c.route==='preferences').length,0,'stale browser cache must not replace server settings');
 await enter(restarted,'E:\\demo');assert(restarted.$('favorite').disabled,'adding an existing quick access location does not remove it');restarted.$('favorites').querySelector('.quick-access-more').click();[...restarted.$('contextMenu').children].find(b=>b.textContent==='从快速访问取消固定').click();await wait(()=>store.value.favorites.length===0&&!restarted.$('favorite').disabled,'favorite removed');restarted.dom.window.close();
 const empty=setup(true,{url:'http://localhost:18003/files/?session=third',preferencesStore:store,storage:legacy});await ready(empty);assert.equal(empty.$('favorites').children.length,0,'removed favorites must not reappear from stale cache');assert.equal(empty.calls.filter(c=>c.route==='preferences').length,0);empty.dom.window.close();
 console.log('PASS: favorites and display settings survive changed ports; ordered partial saves and intentional removals');

 const migratedStore={value:null};const migrated=setup(true,{preferencesStore:migratedStore,storage:legacy});await ready(migrated);
 assert.deepEqual(migratedStore.value.favorites,['E:\\legacy']);assert.equal(migratedStore.value.tileSize,290);assert.equal(migratedStore.value.view,'list');assert.equal(migrated.calls.filter(c=>c.route==='preferences').length,1);migrated.dom.window.close();
 const failed=setup(true,{preferencesStore:{value:null},preferenceHook:async()=>({ok:false,status:400,text:async()=> '数据目录无法写入'})});await ready(failed);await enter(failed,'E:\\demo');failed.$('favorite').click();await wait(()=>!failed.$('favorite').disabled&&failed.$('notice').classList.contains('error'),'failed save is visible');assert.equal(failed.$('favorites').children.length,0,'failed favorite must roll back');assert(failed.$('notice').textContent.includes('保存失败'));assert(failed.$('notice').textContent.includes('数据目录无法写入'));assert.equal(failed.errors.length,0);failed.dom.window.close();
 const damaged=setup(true,{preferencesError:'资源管理器设置文件损坏，已保留原文件',storage:legacy});await ready(damaged);assert(damaged.$('notice').textContent.includes('设置文件损坏'));assert.equal(damaged.calls.filter(c=>c.route==='preferences').length,0,'do not automatically overwrite a damaged settings file');damaged.dom.window.close();
 console.log('PASS: legacy migration, acknowledged favorites, visible save failures and damaged-settings protection');

 const guest=setup(false,{preferencesStore:store,storage:legacy});await ready(guest);assert.equal(guest.$('favorites').children.length,0);assert.equal(guest.$('favorite').hidden,true);guest.d.querySelector('.layout-shortcut[data-layout=photos]').click();guest.$('detailsToggle').click();guest.$('tileSize').dispatchEvent(new guest.w.Event('change'));assert.equal(guest.calls.filter(c=>c.route==='preferences').length,0,'guest settings must remain in their own browser');assert.equal(JSON.parse(guest.w.localStorage.getItem('hamster.files.view')).view,'photos');assert.equal(JSON.parse(guest.w.localStorage.getItem('hamster.files.view')).detailsPane,true);assert.equal(guest.errors.length,0);guest.dom.window.close();
 console.log('PASS: guest display preferences stay local and private owner favorites remain hidden');

 const gapStore={value:{version:1,view:'grid',tileSize:220,favorites:[]}},gap=setup(true,{preferencesStore:gapStore});await ready(gap);
 assert.equal(gap.$('tileGap').value,'16','old settings use default spacing');
 const listingCalls=gap.calls.filter(c=>c.route==='list').length;
 gap.$('tileGap').value='0';gap.$('tileGap').dispatchEvent(new gap.w.Event('input'));gap.$('tileGap').dispatchEvent(new gap.w.Event('change'));
 await wait(()=>gapStore.value.tileGap===0,'zero spacing saved');assert.equal(gap.$('entries').style.getPropertyValue('--tile-gap'),'0px');assert.equal(gap.$('entries').style.getPropertyValue('--tile-width'),'220px');assert.equal(gap.calls.filter(c=>c.route==='list').length,listingCalls,'spacing changes do not rescan files');gap.dom.window.close();
 const gapRestart=setup(true,{url:'http://localhost:19001/files/?session=new',preferencesStore:gapStore});await ready(gapRestart);assert.equal(gapRestart.$('tileGap').value,'0');gapRestart.d.querySelector('.layout-shortcut[data-layout=list]').click();gapRestart.$('view').click();gapRestart.$('layoutOptions').querySelector('[data-list-density=compact]').click();assert(!gapRestart.$('viewOptions').hidden);assert(gapRestart.$('tileGapControl').hidden);gapRestart.$('detailsToggle').click();await wait(()=>gapStore.value.view==='compact'&&gapStore.value.detailsPane,'layout and pane saved');gapRestart.dom.window.close();
 const layoutRestart=setup(true,{url:'http://localhost:19002/files/?session=new',preferencesStore:gapStore});await ready(layoutRestart);assert(layoutRestart.$('entries').classList.contains('compact'));assert(!layoutRestart.$('detailsPane').hidden);assert.equal(layoutRestart.$('detailsToggle').getAttribute('aria-expanded'),'true');layoutRestart.dom.window.close();
 const guestGap=setup(false);await ready(guestGap);guestGap.$('tileGap').value='6';guestGap.$('tileGap').dispatchEvent(new guestGap.w.Event('input'));guestGap.$('tileGap').dispatchEvent(new guestGap.w.Event('change'));assert.equal(JSON.parse(guestGap.w.localStorage.getItem('hamster.files.view')).tileGap,6);assert(!guestGap.calls.some(c=>c.route==='preferences'));const guestStorage=guestGap.w.localStorage.getItem('hamster.files.view');guestGap.dom.window.close();
 const guestReload=setup(false,{storage:{'hamster.files.view':guestStorage}});await ready(guestReload);assert.equal(guestReload.$('tileGap').value,'6');assert.equal(guestReload.errors.length,0);guestReload.dom.window.close();
 const photoStore={value:{version:1,view:'photos',tileSize:180,tileGap:24,favorites:[]}},photos=setup(true,{preferencesStore:photoStore});await ready(photos);
 assert.equal(photos.$('tileGap').value,'4','photos have a separate compact default');
 photos.$('tileGap').value='0';photos.$('tileGap').dispatchEvent(new photos.w.Event('input'));photos.$('tileGap').dispatchEvent(new photos.w.Event('change'));
 const wheel=(target,deltaY,ctrlKey)=>target.dispatchEvent(new photos.w.WheelEvent('wheel',{deltaY,ctrlKey,bubbles:true,cancelable:true}));
 const entry=photos.$('entries').querySelector('.entry-open'),photoListCalls=photos.calls.filter(c=>c.route==='list').length;
 assert(wheel(entry,-100,false));assert(wheel(photos.$('search'),-100,true));assert.equal(photos.$('tileSize').value,'180');
 assert(!wheel(entry,-100,true));assert(!wheel(entry,-100,true));assert.equal(photos.$('tileSize').value,'220');
 await wait(()=>photoStore.value.photoGap===0&&photoStore.value.tileSize===220,'photo gap and wheel size saved');
 assert.equal(photos.calls.filter(c=>c.route==='preferences'&&c.body.tileSize===220).length,1,'rapid scrolling saves once');assert.equal(photoStore.value.tileGap,24);assert.equal(photos.calls.filter(c=>c.route==='list').length,photoListCalls);
 photos.d.querySelector('.layout-shortcut[data-layout=grid]').click();assert.equal(photos.$('tileGap').value,'24');await wait(()=>photoStore.value.view==='grid','grid saved');photos.dom.window.close();
 console.log('PASS: independent gap, zero-spacing restart, legacy defaults, no rescans, list isolation and guest-local persistence');

 const settings={value:null},directories=setup(true,{preferencesStore:settings});await ready(directories);
 const layout=(t,mode)=>t.d.querySelector(`.layout-shortcut[data-layout=${mode}]`).click();
 const sort=async(t,key,direction)=>{t.$('sortTrigger').click();t.d.querySelector(`[data-sort-value=${key}]`).click();t.$('sortTrigger').click();t.d.querySelector(`[data-order-value=${direction}]`).click();await wait(()=>t.calls.filter(c=>c.route==='list').at(-1)?.body.Order===direction&&t.$('cancelSearch').hidden,'sort finished')};
 await enter(directories,'E:\\photos');layout(directories,'photos');await sort(directories,'modified','desc');
 directories.$('entries').dispatchEvent(new directories.w.WheelEvent('wheel',{deltaY:-100,ctrlKey:true,bubbles:true,cancelable:true}));
 await enter(directories,'E:\\documents');layout(directories,'list');await sort(directories,'name','asc');
 await wait(()=>settings.value?.folderLayouts?.some(item=>item.path==='E:\\documents'&&item.layout.order==='asc'),'folder layout saved');
 assert.equal(settings.value.folderLayouts.find(item=>item.path==='E:\\photos').layout.tileSize,200,'leaving before zoom debounce saves zoom for the correct folder');
 await enter(directories,'E:\\photos');assert(directories.$('entries').classList.contains('photos'));assert.equal(directories.$('tileSize').value,'200');assert.equal(directories.calls.filter(c=>c.route==='list').at(-1).body.Sort,'modified');directories.dom.window.close();
 const remembered=setup(true,{preferencesStore:settings,url:'http://localhost:19003/files/?session=new',globalFeedback:true});await ready(remembered);
 await enter(remembered,'E:\\photos');assert(remembered.$('entries').classList.contains('photos'));assert.equal(remembered.calls.filter(c=>c.route==='list').at(-1).body.Order,'desc');
 await enter(remembered,'E:\\documents');assert(remembered.$('entries').classList.contains('list'));assert.equal(remembered.calls.filter(c=>c.route==='list').at(-1).body.Sort,'name');
 remembered.$('back').click();await wait(()=>remembered.$('location').value==='E:\\photos'&&remembered.$('entries').classList.contains('photos'),'back restores photos');
 assert(!remembered.$('layoutOptions').contains(remembered.$('rememberLayouts')),'directory layout memory stays in general settings');
 const openLayoutSettings=t=>{t.$('openGeneralSettings').click();assert(t.$('generalSettingsDialog').open);if(!t.$('explorerLayoutSettings').parentElement.hidden)return;t.$('generalTabBrowse').click();assert(!t.$('generalBrowse').hidden)};
 openLayoutSettings(remembered);assert(remembered.$('generalBrowse').contains(remembered.$('rememberLayouts')));assert(remembered.$('generalBrowse').contains(remembered.$('forgetLayout')));
 remembered.$('rememberLayouts').click();await wait(()=>settings.value?.rememberLayouts===false&&!remembered.$('rememberLayouts').disabled,'layout setting saved');assert(!remembered.$('rememberLayouts').checked);remembered.$('closeGeneralSettings').click();await enter(remembered,'E:\\documents');assert(remembered.$('entries').classList.contains('photos'),'disabled memory leaves the current layout');
 openLayoutSettings(remembered);remembered.$('rememberLayouts').click();await wait(()=>remembered.$('entries').classList.contains('list')&&remembered.$('cancelSearch').hidden&&!remembered.$('forgetLayout').disabled,'re-enable restores directory layout');
 remembered.$('forgetLayout').click();await wait(()=>settings.value?.folderLayouts?.length===1&&remembered.$('forgetLayout').disabled,'clear only the active directory');assert.equal(settings.value.folderLayouts[0].path,'E:\\photos');assert.match(remembered.$('layoutSettingsStatus').textContent,/已清除/);remembered.dom.window.close();

 const roots=[{ID:'a',Name:'相册'},{ID:'b',Name:'文档'}],shared=setup(false,{roots});await ready(shared);
 const chooseRoot=(t,name)=>[...t.$('roots').children].find(button=>button.textContent===name).click();
 layout(shared,'photos');chooseRoot(shared,'文档');await wait(()=>shared.$('location').value==='文档','second share');layout(shared,'list');chooseRoot(shared,'相册');await wait(()=>shared.$('location').value==='相册'&&shared.$('entries').classList.contains('photos'),'root layout restored');
 assert(!shared.calls.some(c=>c.route==='preferences'));const storage=Object.fromEntries(Object.keys(shared.w.localStorage).map(key=>[key,shared.w.localStorage.getItem(key)]));shared.dom.window.close();
 const sharedReload=setup(false,{roots,storage,globalFeedback:true});await ready(sharedReload);assert(sharedReload.$('entries').classList.contains('photos'));chooseRoot(sharedReload,'文档');await wait(()=>sharedReload.$('entries').classList.contains('list'),'separate share preference survives reload');
 openLayoutSettings(sharedReload);assert(sharedReload.$('generalTabNetwork').parentElement.hidden);assert(sharedReload.$('generalNetwork').hidden);assert(sharedReload.$('FontScale').closest('[role=tabpanel]').hidden);assert(sharedReload.$('explorerBrowseOptions').hidden);assert(sharedReload.$('browseDefaultViewRow').hidden);sharedReload.$('rememberLayouts').click();await wait(()=>!sharedReload.$('rememberLayouts').checked&&!sharedReload.$('rememberLayouts').disabled,'guest setting saved in browser');assert(!sharedReload.calls.some(c=>c.route==='preferences'||c.route==='settings'));sharedReload.dom.window.close();
 console.log('PASS: per-folder layout, sort and zoom, port restart, back, toggle/reset and share root isolation');

 const rememberedFolder='E:\\demo',extraFolder='E:\\other',browseStore={value:{view:'grid',tileSize:180,favorites:[],folderLayouts:[{path:rememberedFolder,layout:{view:'list',sort:'name',order:'asc',tileSize:180,tileGap:16,photoGap:4}}]}};
 const browse=setup(true,{globalFeedback:true,preferencesStore:browseStore});
 try{
   await ready(browse);await enter(browse,rememberedFolder);
   assert(browse.$('entries').querySelector('[data-kind=image] img'));
   openLayoutSettings(browse);
   browse.$('browseShowThumbnails').click();browse.$('browseDoubleClickUp').click();
   browse.$('browseShowExtensions').click();assert(!browse.$('layoutShowExtensions').checked);
   browse.$('browseDefaultView').value='photos';browse.$('browseDefaultView').dispatchEvent(new browse.w.Event('change'));
   await wait(()=>browseStore.value.view==='photos','browse settings saved');
   assert.equal(browseStore.value.showThumbnails,false);
   assert.equal(browseStore.value.doubleClickUp,true);
   assert(!browse.$('entries').querySelector('[data-kind=image] img'));
   assert(browse.$('entries').classList.contains('list'),'default view preserves the directory override');
   browse.$('closeGeneralSettings').click();await enter(browse,extraFolder);
   assert(browse.$('entries').classList.contains('photos'),'unremembered directory uses the selected default');
   browse.$('entries').dispatchEvent(new browse.w.MouseEvent('dblclick',{bubbles:true}));
   await wait(()=>browse.calls.filter(c=>c.route==='list').at(-1).body.Path===''&&browse.$('cancelSearch').hidden,'blank area double-click goes to the parent');
 }finally{browse.w.close()}
 const browseReload=setup(true,{preferencesStore:browseStore});
 try{
   await ready(browseReload);await enter(browseReload,extraFolder);
   assert(browseReload.$('entries').classList.contains('photos'));
   assert(!browseReload.$('entries').querySelector('[data-kind=image] img'));
   assert(browseReload.$('browseDoubleClickUp').checked);
 }finally{browseReload.w.close()}

 const systemEntries=[{Path:'E:\\desktop',Name:'桌面',Kind:'computer'},{Path:'E:\\pinned',Name:'<b>固定的目录</b>',Kind:'folder'}];
 const owner=setup(true,{systemFavorites:systemEntries});await wait(()=>!owner.$('systemLocations').hidden,'system favorites loaded');
 assert.equal(owner.$('systemFavorites').children.length,2);assert.equal(owner.$('systemFavorites').querySelector('b'),null,'shell display names remain plain text');
 owner.$('systemFavorites').lastElementChild.click();await wait(()=>owner.$('location').value==='E:\\pinned'&&owner.$('systemFavorites').lastElementChild.classList.contains('active'),'pinned folder opens normally');
 owner.$('refreshSystemFavorites').click();await wait(()=>owner.calls.filter(c=>c.route==='system-favorites').length===2&&!owner.$('refreshSystemFavorites').disabled,'read-only refresh');
 assert(!owner.calls.some(c=>c.route==='preferences'),'system favorites stay separate from toolbox quick access');owner.dom.window.close();
 const groupStore={value:{version:1,view:'grid',tileSize:180,favorites:['E:\\demo']}};
 const groups=setup(true,{preferencesStore:groupStore,systemFavorites:systemEntries});
 await ready(groups);await wait(()=>!groups.$('systemLocations').hidden,'sidebar groups ready');
 const trigger=(t,key)=>t.d.querySelector('[data-sidebar-group='+key+']');
 trigger(groups,'quickAccess').click();trigger(groups,'system').click();
 assert(groups.$('quickAccessBody').hidden&&groups.$('systemFavorites').hidden);
 assert.equal(trigger(groups,'quickAccess').getAttribute('aria-expanded'),'false');
 assert(!groups.$('roots').hidden);
 await wait(()=>groupStore.value.sidebarGroups?.system===false,'independent group states saved');
 groups.$('refreshSystemFavorites').click();
 await wait(()=>groups.calls.filter(c=>c.route==='system-favorites').length===2&&!groups.$('refreshSystemFavorites').disabled,'refresh collapsed group');
 assert(groups.$('systemFavorites').hidden,'refresh leaves the group collapsed');groups.dom.window.close();
 const groupReload=setup(true,{url:'http://localhost:19004/files/?session=reload',preferencesStore:groupStore,systemFavorites:systemEntries});
 await ready(groupReload);assert(groupReload.$('quickAccessBody').hidden&&groupReload.$('systemFavorites').hidden);
 trigger(groupReload,'quickAccess').click();assert(!groupReload.$('quickAccessBody').hidden&&groupReload.$('systemFavorites').hidden);
 assert.equal(groupReload.$('favorites').children.length,1,'quick access shortcuts remain available');
 await wait(()=>groupStore.value.sidebarGroups.quickAccess===true,'expanded group saved');groupReload.dom.window.close();
 const sharedGroups=setup(false);await ready(sharedGroups);trigger(sharedGroups,'roots').click();
 assert(sharedGroups.$('roots').hidden);
 assert.equal(JSON.parse(sharedGroups.w.localStorage.getItem('hamster.files.view')).sidebarGroups.roots,false);
 assert(!sharedGroups.calls.some(c=>c.route==='preferences'));sharedGroups.dom.window.close();
 for(const [isLocal,remoteAdmin] of [[false,false],[true,true]]){
  const scoped=setup(isLocal,{remoteAdmin,systemFavorites:systemEntries});await ready(scoped);assert(scoped.$('systemLocations').hidden);assert(!scoped.calls.some(c=>c.route==='system-favorites'));scoped.dom.window.close();
 }
 console.log('PASS: native favorite tiles, safe display names, navigation and refresh, guest and remote isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
