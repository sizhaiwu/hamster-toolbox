const assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const {createUI,until,requests}=require('./ui-check.cjs');
const {setup,wait}=require('./explorer-check.cjs');
const sharing={Enabled:false,Port:18788,PasswordSet:true,WorkspacePasswordSet:true,Roots:[],URLs:[]};
function exerciseCategoryNavigation(w,media){
 const $=id=>w.document.getElementById(id);
 const first=$('generalTabStartup'),second=$('generalTabAppearance'),list=first.parentElement,content=$('generalSettingsContent');
 const press=(button,key)=>button.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 $('openGeneralSettings').click();
 assert.equal(list.getAttribute('aria-orientation'),'horizontal');
 content.scrollTop=120;press(first,'ArrowRight');
 assert.equal(w.document.activeElement,second);assert.equal(content.scrollTop,0);
 assert.equal($('generalStartup').hidden,true);assert.equal($('generalAppearance').hidden,false);
 media.matches=false;media.changed();
 assert.equal(list.getAttribute('aria-orientation'),'vertical');
 press(second,'ArrowUp');assert.equal(w.document.activeElement,first);
 press(first,'End');assert.equal(w.document.activeElement,$('generalTabUpdate'));
 press($('generalTabUpdate'),'Home');assert.equal(first.getAttribute('aria-selected'),'true');
 $('closeGeneralSettings').click();
}
async function exercise(w,ready){
 const $=id=>w.document.getElementById(id);await ready();
 $('openGeneralSettings').click();$('generalTabNetwork').click();
 assert.equal($('generalNetwork').hidden,false);assert.equal($('generalPlayback').hidden,true);
 $('openNetworkSettings').click();await until(()=>$('sharingDialog').open&&!$('shareSave').disabled,'common sharing dialog loaded');
 assert.equal($('sharePort').value,'18788');assert.match($('workspacePasswordState').textContent,/已设置/);
 $('shareBrowse').click();await until(()=>$('sharePickerError').textContent.includes('个目录')||$('sharePickerEntries').children.length,'directory picker');$('sharePickerCancel').click();
 $('shareCode').value='synthetic-only';$('shareSave').click();await until(()=>$('shareResultDialog').open,'save confirmation');assert.equal($('shareCode').value,'');$('shareResultClose').click();$('sharingClose').click();assert($('generalSettingsDialog').open);
 $('closeGeneralSettings').click();
}
(async()=>{
 const media={matches:true,addEventListener(event,callback){if(event==='change')this.changed=callback}};
 const dom=createUI(15300,true,390,w=>{w.structuredClone=structuredClone;w.matchMedia=()=>media});
 await until(()=>dom.window.document.getElementById('title').textContent&&!dom.window.document.getElementById('preview').disabled,'toolbox ready');
 exerciseCategoryNavigation(dom.window,media);
 await exercise(dom.window,async()=>{});
 for(const path of ['sharing-status','sharing-save','sharing-folders'])assert(requests.some(r=>r.path===path),path);dom.window.close();
 const t=setup(true,{globalFeedback:true,requestHook:({route})=>{if(route==='sharing-status'||route==='sharing-save')return{ok:true,json:async()=>sharing};if(route==='sharing-folders')return{ok:true,json:async()=>({Path:'',Entries:[{Name:'Demo',Path:'E:/demo',Dir:true}],Total:1})}}});
 await exercise(t.w,()=>wait(()=>t.$('entries').children.length,'Explorer ready'));assert.equal(t.errors.length,0,t.errors.join('\n'));t.dom.window.close();
 const html=fs.readFileSync('web/notes.html','utf8').replace('</body>',fs.readFileSync('web/shared-settings.html','utf8')+'</body>');
 const notes=new JSDOM(html,{url:'http://localhost/notes/?session=notes-test-session',runScripts:'outside-only'}),w=notes.window,calls=[];
 w.structuredClone=structuredClone;w.HTMLDialogElement.prototype.showModal=function(){this.open=true};w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};
 w.fetch=async(url,options)=>{calls.push(url);assert.equal(options.headers['X-Toolbox-Token'],'notes-test-session');return{ok:true,json:async()=>url==='/api/settings'?{}:url==='/api/state'?{Status:'idle'}:url==='/api/sharing-folders'?{Path:'',Entries:[{Name:'Demo',Path:'E:/demo',Dir:true}],Total:1}:sharing}};
 for(const file of ['network-settings.js','task-feedback.js','notes-general.js'])w.eval(fs.readFileSync('web/'+file,'utf8'));
 await exercise(w,()=>until(()=>!w.document.getElementById('openGeneralSettings').disabled,'notes settings ready'));assert(calls.includes('/api/sharing-save'));notes.window.close();
 const linked=createUI(15301,true,1024,w=>w.history.replaceState(null,'','/?session=test#settings'));try{const page=linked.window,$=id=>page.document.getElementById(id);await until(()=>$('generalSettingsDialog').open&&!$('preview').disabled&&$('appVersion').textContent.includes('0.1.0'),'tray settings link');assert.equal(page.location.hash,'','settings intent is consumed');assert.equal($('generalTabStartup').getAttribute('aria-selected'),'true');$('closeGeneralSettings').click();const previous=requests.filter(r=>r.path==='settings').length;page.dispatchEvent(new page.StorageEvent('storage',{key:'hamster.toolbox.general.refresh'}));await until(()=>requests.filter(r=>r.path==='settings').length>previous,'settings refreshed');await new Promise(resolve=>setTimeout(resolve,20));assert(!$('generalSettingsDialog').open,'refresh must not reopen a consumed tray intent');page.location.hash='settings';await until(()=>$('generalSettingsDialog').open,'a new settings intent is honored');assert.equal(page.location.hash,'')}finally{linked.window.close()}
 console.log('PASS: Toolbox, Explorer and Notes open/save common remote settings and directory picker through management APIs');
})().catch(error=>{console.error(error);process.exit(1)});
