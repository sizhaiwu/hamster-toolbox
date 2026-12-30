// Windows with Chrome and Playwright: node tests/servers-workspace-browser.cjs <toolbox.exe>
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function drag(page,selector,x,y){
  const rect=await page.locator(selector).boundingBox();
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.mouse.down();
  await page.mouse.move(rect.x+rect.width/2+x,rect.y+rect.height/2+y,{steps:8});
  await page.mouse.up();
  await sleep(250);
}
runPaneTest(async page=>{
  const errors=[],sizes=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('websocket',socket=>{
    const sent=[];sizes.push(sent);
    socket.on('framesent',({payload})=>{
      const data=JSON.parse(payload);
      if(data.Action==='resize')sent.push(data);
    });
  });
  const url=new URL(page.url());
  assert(url.searchParams.has('session'),'Missing test session');
  url.pathname='/servers.html';
  await page.goto(url.href);
  await page.selectOption('#localShell','cmd');
  await page.click('#openLocalTerminal');
  const panes=page.locator('.terminal-panel');
  await panes.first().locator('.xterm-helper-textarea').waitFor({state:'attached'});
  await page.click('#quickLocal');
  await panes.nth(1).waitFor();
  await page.click('#splitTerminal');
  await page.waitForSelector('#splitResize');
  await sleep(400);
  assert.equal(sizes.length,2);
  assert(sizes.every(s=>s.length>0),'each visible shell receives dimensions');
  const before=sizes.map(s=>s.at(-1).Cols);
  await drag(page,'#splitResize',130,0);
  const after=sizes.map(s=>s.at(-1).Cols);
  assert(after[0]>before[0]&&after[1]<before[1],'both shells track the divider');
  for(const i of [0,1]){
    await panes.nth(i).locator('.pane-heading').click();
    assert(await panes.nth(i).evaluate(el=>el.classList.contains('active')));
    await page.keyboard.type('echo PANEL'+i+'-%COMSPEC%');
    await page.keyboard.press('Enter');
    await page.waitForFunction(i=>new RegExp('PANEL'+i+'-.*cmd.exe','i').test(document.querySelectorAll('.terminal-panel')[i].querySelector('.xterm-rows').textContent),i);
    assert(!(await panes.nth(1-i).textContent()).includes('PANEL'+i+'-'));
  }
  console.log('CMD split columns',before,after);
  if(process.env.TERMINAL_SHOTS)await page.screenshot({path:process.env.TERMINAL_SHOTS+'/split.png'});
  await page.setViewportSize({width:390,height:780});
  await page.waitForSelector('#splitResize[aria-orientation=horizontal]');
  await page.selectOption('#terminalFont','28');
  await drag(page,'#splitResize',0,-70);
  assert(sizes.every(s=>s.at(-1).Cols>=20&&s.at(-1).Rows>=5));
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.TERMINAL_SHOTS)await page.screenshot({path:process.env.TERMINAL_SHOTS+'/narrow.png'});
  await page.click('#splitTerminal');
  assert.equal(await page.locator('.terminal-panel:visible').count(),1);
  // Keep the real browser and xterm but replace network and filesystem access for SSH.
  await page.setViewportSize({width:1280,height:760});
  await page.route('**/api/servers',async route=>{
    const {Action,ID}=route.request().postDataJSON();
    let json={};
    if(Action==='list')json={Sessions:[{ID:'qa1',Name:'SSH Alpha'},{ID:'qa2',Name:'SSH Bravo'}]};
    if(Action==='attach')json={ID,Directory:'/home/'+ID,StreamURL:'/test-socket/'+ID};
    if(Action==='files')json={Path:'/home/'+ID,Entries:Array.from({length:30},(_,i)=>({
      Name:ID+'-sample-'+i+'.txt',Path:'/home/'+ID+'/sample-'+i+'.txt',Mode:'-rw-r--r--',Size:2048
    }))};
    await route.fulfill({json});
  });
  await page.routeWebSocket('**/test-socket/*',socket=>socket.onMessage(()=>{}));
  await page.goto(url.href);
  await page.waitForSelector('#remoteFiles .remote-entry');
  await page.click('#splitTerminal');
  const width=async()=>Math.round((await page.locator('#filePane').boundingBox()).width);
  const start=await width();
  await drag(page,'#fileResize',-66,0);
  assert(await width()>start+50);
  await page.locator('#fileResize').press('Home');
  await sleep(180);
  assert.equal(await width(),start);
  await page.fill('#fileSearch','sample-21');
  await page.click('#sessionTabs .session-tab:first-child [role=tab]');
  await page.waitForSelector('#remoteFiles .remote-entry');
  assert.equal(await page.inputValue('#fileSearch'),'');
  await page.click('#sessionTabs .session-tab:last-child [role=tab]');
  assert.equal(await page.inputValue('#fileSearch'),'sample-21');
  if(process.env.TERMINAL_SHOTS)await page.screenshot({path:process.env.TERMINAL_SHOTS+'/ssh.png'});
  await page.setViewportSize({width:360,height:700});
  await page.click('#toggleFiles');
  assert(await page.locator('#filePane').isVisible());
  assert.equal(await page.locator('#remoteFiles .remote-entry').count(),1);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.click('#toggleFiles');
  assert(await page.locator('#terminalPanels').isVisible());
  assert.deepEqual(errors,[]);
  console.log('PASS two real CMDs, isolated input, split resizing, narrow layout, large font, simulated SSH sidebar resizing and filtering');
}).catch(e=>{console.error(e.message);process.exitCode=1});
