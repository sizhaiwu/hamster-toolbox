const assert=require('node:assert/strict');
const {setup,wait,contextActions}=require('./explorer-check.cjs');
async function ready(t){await wait(()=>t.$('entries').children.length,'initial listing');if(!t.$('go').hidden){t.$('location').value='E:\\demo';t.$('go').click();await wait(()=>!t.$('newFolder').disabled,'directory ready')}}
function menu(t,index){
 t.d.querySelectorAll('.entry-more')[index].click();
 const actions=contextActions(t);
 for(const action of actions)assert.doesNotMatch(action.textContent.trim(),/(?:…|\.{3})$/,'built-in menu captions must not end with an ellipsis');
 return actions.find(b=>!b.hasAttribute('aria-haspopup')&&['打开方式','其他播放器／程序'].includes(b.textContent));
}
(async()=>{
 let release;const t=setup(true,{openWithHook:()=>new Promise(resolve=>release=()=>resolve({ok:true,json:async()=>({OK:true,Cancelled:true})}))});await ready(t);assert.equal(menu(t,0),undefined,'folders keep the file-manager action');menu(t,1).click();assert(t.$('openWithDialog').open);t.$('openWithNative').click();await wait(()=>Boolean(release),'native chooser pending');const request=t.calls.find(c=>c.route==='open-with');assert.equal(request.body.Path,'E:\\demo\\演示.jpg');assert.equal(request.body.Version,'fixture-version');assert.equal(request.body.Program,'');assert.equal(t.$('openWithNative').disabled,true,'do not stack native chooser windows');assert.equal(t.$('openWithSave').disabled,true);release();await wait(()=>t.$('notice').textContent==='已取消选择程序','native cancellation');assert.equal(t.$('notice').classList.contains('error'),false);assert.equal(t.errors.length,0);t.dom.window.close();
 const linux=setup(true,{platform:'linux'});await ready(linux);menu(linux,3).click();assert(linux.$('openWithDialog').open);assert.equal(linux.$('openWithName').textContent,'<svg onload="alert(1)">.txt');assert.equal(linux.$('openWithName').querySelectorAll('svg').length,0);linux.$('openWithSave').click();assert(linux.$('openWithError').textContent.includes('完整路径'));linux.$('openWithProgram').value='/usr/bin/editor';linux.$('openWithSave').click();await wait(()=>!linux.$('openWithDialog').open,'custom editor requested');assert.equal(linux.calls.find(c=>c.route==='open-with').body.Program,'/usr/bin/editor');assert.equal(linux.errors.length,0);linux.dom.window.close();
 const failed=setup(true,{openWithHook:()=>({ok:false,status:400,text:async()=>'文件已变化，请刷新后重新选择'})});await ready(failed);menu(failed,1).click();failed.$('openWithNative').click();await wait(()=>failed.$('openWithError').textContent.includes('文件已变化'),'native launch validation feedback');failed.dom.window.close();
 const guest=setup(false);await ready(guest);assert.equal(menu(guest,1),undefined,'a guest cannot launch host programs');assert(!guest.calls.some(c=>c.route==='open-with'));guest.dom.window.close();
 console.log('PASS: owner-only Open With, original version reference, cancellation, pending chooser guard, Linux editor selection, safe filenames and launch errors');
})().catch(e=>{console.error(e);process.exitCode=1});
