// node tests/explorer-task-notices-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const assert=require('node:assert/strict');
const {runPaneTest}=require('./explorer-panes-browser.cjs');

async function check(page){
  await page.waitForFunction(()=>window.toolboxFeedback&&document.body.dataset.fontScale);
  const opened=page.waitForEvent('popup');
  await page.evaluate(()=>{window.open(boot.ToolboxURL,'_blank')});
  const main=await opened;
  async function waitForToolbox(expected){
    for(let i=0;i<100;i++){
      const present=await page.evaluate(async()=> (await navigator.locks.query()).held.some(l=>l.name==='hamster.toolbox.task-feed.v1'));
      if(present===expected)return;
      await page.waitForTimeout(50);
    }
    assert.fail('toolbox presence did not change to '+expected);
  }
  await waitForToolbox(true);
  const complete=(target,id)=>target.evaluate(id=>{
    const task={Tool:'image',PlanID:id,TaskID:id,Status:'finished',Result:{Success:1}};
    window.toolboxFeedback.observe(task);
    window.toolboxFeedback.observe(task);
  },id);
  await complete(page,'both');
  await complete(main,'both');
  await main.locator('#taskResultDialog[open]').waitFor();
  await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('hamster.toolbox.task-notices.v1')||'[]')
    .some(r=>r.id==='both'&&r.acknowledged));
  assert.equal(await page.locator('#taskResultDialog[open]').count(),0);
  await main.close();
  await waitForToolbox(false);
  await complete(page,'both');
  await complete(page,'alone');
  await page.locator('#taskResultDialog[open]').waitFor();
  await page.click('#taskResultClose');
  await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('hamster.toolbox.task-notices.v1'))
    .some(r=>r.id==='alone'&&r.acknowledged));
  assert.equal(await page.locator('#taskResultDialog[open]').count(),0);
  console.log('PASS toolbox gets the sole completion, standalone Explorer resumes without replay');
}
runPaneTest(check).catch(error=>{console.error(error);process.exitCode=1});
