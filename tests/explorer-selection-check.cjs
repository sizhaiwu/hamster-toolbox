const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');
const ready=async t=>wait(()=>t.$('entries').children.length>0&&!t.$('refresh').disabled,'browser ready');
const go=async(t,path)=>{t.$('location').value=path;t.$('go').click();await wait(()=>!t.$('newFolder').disabled&&t.$('location').value===path,'directory ready')};
const click=(t,index,modifiers={})=>t.d.querySelectorAll('.entry-open')[index].dispatchEvent(new t.w.MouseEvent('click',{bubbles:true,...modifiers}));
const picked=t=>t.d.querySelectorAll('.entry.selected').length;
const checksVisible=t=>[...t.d.querySelectorAll('.entry-check')].some(label=>!label.hidden);
async function checkSizeUnits(){
 const t=setup(true,{
  extraScript:'window.flushPreferences=()=>preferenceWrites;',
  extraEntries:[{Name:'mb.bin',Path:'E:\\demo\\mb.bin',Kind:'file',Size:1000000},{Name:'gb.bin',Path:'E:\\demo\\gb.bin',Kind:'file',Size:1000000000}],
  directorySizeHook:async()=>({ok:true,json:async()=>({Size:1000000,Complete:true,Files:1,Directories:0})})
 });
 const choose=(key,value)=>{const input=t.$('option-'+key);input.value=value;input.dispatchEvent(new t.w.Event('change'))};
 const groups=()=>[...t.d.querySelectorAll('.entry-group-heading')].map(el=>el.textContent);
 const free=()=>t.d.querySelector('.computer-drive-space').textContent;
 try{
  await ready(t);
  assert.equal(free(),'5.00 GiB');
  choose('units','decimal');
  assert.equal(free(),'5.37 GB');
  assert.match(t.d.querySelector('.computer-drive').title,/5\.37 GB.*107\.37 GB/);
  assert.match(t.d.querySelector('.entry-open').title,/5\.37 GB.*107\.37 GB/);
  assert.match(t.d.querySelector('.disk-usage').textContent,/5\.37 GB.*107\.37 GB/);
  await go(t,'E:\\demo');
  t.$('option-details').click();click(t,1);
  const preview=t.$('detailsPreview').querySelector('img');
  assert.match(t.$('summary').textContent,/12\.35 KB/);
  choose('units','binary');
  assert.equal(free(),'5.00 GiB');
  assert.match(t.$('summary').textContent,/12\.06 KiB/);
  assert.match(t.$('detailsFields').textContent,/12\.06 KiB/);
  assert(preview?.isConnected,'changing units keeps the detail preview loaded');
  assert.equal(t.d.querySelector('.entry.selected .entry-meta').textContent,'12.06 KiB');
  t.$('option-group').click();choose('sort','size');
  await wait(()=>!t.$('newFolder').disabled&&groups().includes('小于 1 MiB'),'group by file size');
  assert.deepEqual(groups(),['文件夹','小于 1 MiB','1 MiB 至 1 GiB']);
  click(t,0);const folder=t.d.querySelector('.entry-size');
  folder.click();
  await wait(()=>folder.textContent==='976.56 KiB','manual folder size');
  const reads=()=>t.calls.filter(call=>['list','properties-size'].includes(call.route)).length;
  const before=reads();
  choose('units','decimal');
  assert.deepEqual(groups(),['文件夹','小于 1 MB','1 MB 至 1 GB','1 GB 及以上']);
  assert(folder.isConnected);
  assert.equal(folder.textContent,'1.00 MB');
  assert.match(t.$('summary').textContent,/1\.00 MB/);
  click(t,1,{ctrlKey:true});
  assert.match(t.$('summary').textContent,/1\.01 MB/);
  choose('units','binary');
  assert.match(t.$('summary').textContent,/988\.62 KiB/);
  assert.equal(reads(),before,'changing units must reuse the current listing and folder sizes');
  folder.click();choose('units','decimal');
  assert.equal(folder.getAttribute('aria-busy'),'true','an active size request should continue');
  folder.click();
  assert.equal(folder.textContent,'1.00 MB','cancelling restores the previous value in the current unit');
  assert.deepEqual(t.errors,[]);
 }finally{await t.w.flushPreferences();t.dom.window.close()}
}
(async()=>{
 await checkSizeUnits();
 const t=setup(true);await ready(t);assert.equal(t.$('openLocal').disabled,true);assert.equal(t.$('selectMode').disabled,false);assert.equal(t.$('backToolbox').hidden,false);assert.equal(t.$('backToolbox').getAttribute('href'),'/?session=test');
 await go(t,'E:\\demo');assert.equal(checksVisible(t),false,'previews must not be covered by checkboxes');assert.equal(t.$('selectAll').hidden,true);
 for(const id of ['back','forward','up','refresh','newTab','sidebarToggle'])assert(t.$(id).querySelector('svg.control-icon'),id+' uses a consistent vector icon');
 click(t,1,{ctrlKey:true});click(t,2,{ctrlKey:true});assert.equal(picked(t),2);assert.equal(t.$('viewer').open,false);assert.equal(checksVisible(t),false,'Ctrl multiselect keeps thumbnails clear');assert(t.$('summary').textContent.includes('已选 2 项'));
 click(t,1,{metaKey:true});assert.equal(picked(t),1,'Cmd can remove an item from selection');
 click(t,0,{ctrlKey:true});assert.equal(picked(t),2);assert.equal(t.d.querySelectorAll('#fileTabs [role=tab]').length,1,'Ctrl on folders selects instead of opening another tab');assert.equal(t.$('location').value,'E:\\demo');
 t.$('selectMode').click();assert.equal(checksVisible(t),true);assert.equal(t.$('selectMode').getAttribute('aria-pressed'),'true');assert.equal(t.$('selectAll').hidden,false);
 click(t,3);assert.equal(picked(t),3);assert.equal(t.$('viewer').open,false,'selection-mode clicks must not preview');
 t.$('clearSelection').click();assert.equal(picked(t),0);click(t,0);click(t,2,{shiftKey:true});assert.equal(picked(t),3,'Shift selects the continuous range');
 t.$('selectAll').click();assert.equal(picked(t),4);t.d.querySelector('.layout-shortcut[data-layout=list]').click();assert(t.$('entries').classList.contains('selecting'));assert(t.$('listHeader').classList.contains('selecting'));assert.equal(picked(t),4);
 t.$('selectMode').click();assert.equal(picked(t),0);assert.equal(checksVisible(t),false);assert.equal(t.$('rename').disabled,true);assert.equal(t.$('selectMode').getAttribute('aria-pressed'),'false');
 click(t,1);assert.equal(t.$('viewer').open,false,'single click only selects');assert.equal(picked(t),1);assert.equal(checksVisible(t),false);assert([...t.d.querySelectorAll('.entry-check input')].every(input=>!input.checked),'normal selection must not tick hidden corner checkboxes');assert.equal(t.$('openSelected').hidden,false);t.$('openSelected').click();assert.equal(t.$('viewer').open,true,'explicit open works on touch devices');t.$('viewerClose').click();const imageButton=t.d.querySelectorAll('.entry-open')[1];imageButton.dispatchEvent(new t.w.MouseEvent('dblclick',{bubbles:true,cancelable:true}));assert(t.$('viewer').open,'double click opens');t.$('viewerClose').click();imageButton.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));assert(t.$('viewer').open,'Enter opens selected resource');t.$('viewerClose').click();
 const touchDown=new t.w.Event('pointerdown',{bubbles:true});Object.defineProperty(touchDown,'pointerType',{value:'touch'});imageButton.dispatchEvent(touchDown);imageButton.click();assert(!t.$('viewer').open,'first touch selects');imageButton.click();assert(t.$('viewer').open,'double tap opens');t.$('viewerClose').click();t.$('view').focus();t.d.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));assert.equal(picked(t),4);
 t.$('view').focus();t.d.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(picked(t),0);
 t.$('search').focus();t.d.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));assert.equal(picked(t),0,'Ctrl+A in a text field must not select files');
 t.$('selectMode').click();t.d.querySelector('.entry-check input').focus();t.d.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));assert.equal(picked(t),4,'Ctrl+A works when a selection checkbox has focus');t.d.dispatchEvent(new t.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(picked(t),0);assert.equal(checksVisible(t),false);
 t.$('selectMode').click();t.$('refresh').click();await wait(()=>t.$('selectMode').getAttribute('aria-pressed')==='false','refresh leaves selection mode');assert.equal(checksVisible(t),false);
 t.$('openLocal').click();await wait(()=>t.calls.some(call=>call.route==='open-local')&&!t.$('openLocal').disabled,'native directory launch');assert.deepEqual(t.calls.find(call=>call.route==='open-local').body,{Path:'E:\\demo'});assert(t.$('notice').textContent.includes('本机系统文件管理器'));
 assert.equal(t.errors.length,0);t.dom.window.close();
 const guest=setup(false);await ready(guest);assert.equal(guest.$('openLocal').hidden,true);assert.equal(guest.$('backToolbox').hidden,true);assert.equal(guest.$('backToolbox').hasAttribute('href'),false);assert.equal(checksVisible(guest),false);guest.$('selectMode').click();click(guest,1);assert.equal(guest.$('download').disabled,false);assert.equal(guest.$('remove').disabled,true);assert(!guest.calls.some(call=>call.route==='open-local'));guest.dom.window.close();
 const failed=setup(true,{openLocalHook:()=>({ok:false,status:400,text:async()=> '没有可用的桌面环境'})});await ready(failed);await go(failed,'E:\\demo');failed.$('openLocal').click();await wait(()=>failed.$('notice').textContent.includes('没有可用的桌面环境')&&!failed.$('openLocal').disabled,'native failure is visible');assert(failed.$('notice').classList.contains('error'));failed.dom.window.close();
 console.log('PASS: unobstructed previews, explicit selection mode, Ctrl/Cmd/range/all selection, normal previews, native-folder action and owner-only return link');
})().catch(error=>{console.error(error);process.exitCode=1});
