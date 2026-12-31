// Exercise the desktop bridge and real UI, without downloading or running an installer.
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');

runPaneTest(async page=>{
  const errors=[],calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  const state={Supported:true,Ready:true,CanInstall:true,Mode:'download',State:'ready',
    PromptID:'0.4.0/1/ready',Version:'0.4.0',Channel:'stable',Notes:'<b>Update</b>'};
  await page.route('**/api/application-update',route=>{
    const body=route.request().postDataJSON();
    calls.push(body);
    if(body.Action==='schedule')state.Scheduled=true;
    return route.fulfill({json:state});
  });
  await page.addInitScript(()=>{
    if(window!==top)return;
    const handlers=[];
    window.installs=0;
    window.deliver=id=>Promise.all(handlers.map(f=>f({action:'update-prompt',id})));
    window.hamsterDesktop={
      settings:async()=>({}),onChange(){},onCommand(fn){handlers.push(fn)},
      registerUpdateHost:async()=>{window.subscribed=true},
      deferUpdate:async id=>{window.deferred=id},
      installUpdate:async()=>{window.installs++},workspace:async()=>{},stopFind:async()=>{}
    };
  });
  const card=page.locator('#updateReminder'),action=page.locator('#updateReminderAction');
  const deliver=()=>page.evaluate(id=>window.deliver(id),state.PromptID);
  const url=new URL(page.url());
  for(const path of ['/','/files/']){
    url.pathname=path;
    await page.goto(url.href);
    await page.waitForFunction(()=>window.subscribed&&
      (location.pathname==='/'?!document.querySelector('#preview').disabled:!document.querySelector('#openGeneralSettings').hidden));
    await deliver();
    await card.waitFor();
    assert.equal(await action.textContent(),'安装并重启');
    assert.equal(await page.evaluate(()=>window.installs),0);
    await page.locator('#updateReminderNotes').click();
    await page.locator('#updateNotes[open] #updateNotesText').waitFor();
    assert.equal(await page.locator('#updateNotesText').textContent(),state.Notes);
    await page.locator('#closeGeneralSettings').click();
    await deliver();
    await page.locator('#updateReminderLater').click();
    await card.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.deferred),state.PromptID);
    await deliver();
    await action.click();
    await page.waitForFunction(()=>window.installs===1);
  }
  // A transfer starts between notification and click. Do not implicitly schedule a restart.
  state.CanInstall=false;
  await action.click();
  await page.waitForFunction(()=>document.querySelector('#updateReminderAction').dataset.operation==='schedule');
  assert(!calls.some(c=>c.Action==='schedule'));
  assert.equal(await page.evaluate(()=>window.installs),1);
  await page.setViewportSize({width:350,height:560});
  await deliver();
  const box=await card.boundingBox();
  assert(box.x>=0&&box.y>=0&&box.x+box.width<=350&&box.y+box.height<=560);
  await action.click();
  await page.locator('#updateSchedule').waitFor();
  assert.equal(await page.locator('#updateSchedule').textContent(),'取消预约');
  assert.deepEqual(calls.filter(c=>c.Action==='schedule'),[{Action:'schedule',PromptID:state.PromptID}]);
  await page.locator('#closeGeneralSettings').click();
  Object.assign(state,{Mode:'notify',Ready:false,Scheduled:false,State:'available',PromptID:'0.4.0/2/available'});
  await deliver();
  assert.equal(await action.textContent(),'下载安装包');
  assert(!calls.some(c=>c.Action==='download'));
  await action.click();
  await page.locator('#generalUpdate').waitFor();
  assert.deepEqual(calls.filter(c=>c.Action==='download'),[{Action:'download',PromptID:state.PromptID}]);
  assert.equal(await page.evaluate(()=>window.installs),1);
  assert.deepEqual(errors,[]);
  console.log('PASS desktop upgrade reminder in toolbox and Explorer, notes, snooze, explicit install and guarded scheduling');
}).catch(error=>{console.error(error);process.exitCode=1});
