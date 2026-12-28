const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');
const path=require('node:path'),fs=require('node:fs/promises'),assert=require('node:assert/strict');
runPaneTest(async(page,root)=>{
 const d=path.join(root,'streams');await fs.mkdir(d);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await fs.writeFile(path.join(d,'first.txt'),'needle');
 for(let j=0;j<140;j++){
  const sub=path.join(d,'child-'+j);await fs.mkdir(sub);
  await Promise.all(Array.from({length:8},(_,i)=>fs.writeFile(path.join(sub,'child-'+j+'-'+i+'.txt'),'needle')));
 }
 await navigate(page,d,'first.txt');await page.keyboard.press('Control+f');
 const input=page.locator('#search');
 await page.click('#findScopes [data-scope="tree"]');
 await input.fill('content:needle');await input.press('Enter');
 await page.waitForSelector('#findPreview button');
 assert(await page.evaluate(()=>loading));
 await page.click('#cancelSearch');
 await page.waitForFunction(()=>!loading&&!document.querySelector('#findPreview').matches(':popover-open'));
 await input.fill('content:needle');await input.press('Enter');
 await page.waitForSelector('#findPreview button');
 await input.fill('child-85-2.txt');await input.press('Enter');
 await page.waitForFunction(()=>!loading&&total===1&&rows[0].Name==='child-85-2.txt');
 assert.equal(await page.locator('#findPreview').isVisible(),false);
 await input.fill('content:needle');await input.press('Enter');await page.waitForSelector('#findPreview button');
 await page.locator('#findPreview button').filter({hasText:'child-'}).first().click({timeout:4000});
 await page.waitForFunction(()=>!loading&&!displayedSearch&&path.includes('child-'));
 assert.deepEqual(errors,[]);
 console.log('PASS live progress, cancellation, query change and opening early matches');
}).catch(e=>{console.error(e);process.exitCode=1});
