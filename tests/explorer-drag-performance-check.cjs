// Run with node tests/explorer-drag-performance-check.cjs <executable> <label>.
// Uses real Explorer handlers in Chrome. All file API responses are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function runCase(browser, address, count, prefix) {
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const folder = 'D:\\演示素材\\相册';
  const entries = Array.from({length:count}, (_,i) => {
    const Name = '照片集 ' + String(i+1).padStart(4,'0');
    return {Name,Path:folder+'\\'+Name,Kind:'file',Dir:true,Version:'synthetic-'+i};
  });
  await page.route('**/api/**', route => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    if (['transfer','mutate'].includes(name)) errors.push('Unexpected transfer');
    const response = {
      boot:{Local:true,Separator:'\\',Platform:'windows',ToolboxURL:'/?session=test',Preferences:{pageSize:count,view:'list',favorites:[]}},
      'version-update':{State:'development'}, state:{Status:'idle'}, 'system-favorites':[],
      list:{Path:folder,Parent:'D:\\演示素材',Entries:entries,Total:count,Offset:0}
    };
    return route.fulfill({json:response[name] || {}});
  });
  await page.goto(address);
  await page.waitForFunction(n => document.querySelectorAll('#entries .entry').length===n &&
    !document.getElementById('selectMode').disabled, count, {timeout:10000});
  await page.evaluate(() => document.fonts.ready);
  const samples = await page.evaluate(async count => {
    const get = id => document.getElementById(id);
    const buttons = [...get('entries').querySelectorAll('.entry-open')];
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const clickMs = [], dragStartMs = [];
    for (let i=0; i<10; i++) {
      await frame();
      const start = performance.now();
      for (let j=0; j<10; j++) buttons[j].click();
      if (i) clickMs.push((performance.now()-start)/10);
      if (get('entries').querySelectorAll('.entry.selected').length!==1 ||
          buttons[9].getAttribute('aria-pressed')!=='true') throw Error('Selection failed');
    }
    const observer = new MutationObserver(()=>{});
    observer.observe(get('entries'), {attributes:true,subtree:true});
    buttons[0].click();
    const writes = observer.takeRecords().length;
    observer.disconnect();
    get('selectMode').click();
    get('selectAll').click();
    if (get('entries').querySelectorAll('.entry.selected input:checked').length!==count) throw Error('Select all failed');
    for (let i=0; i<10; i++) {
      await frame();
      const event = new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()});
      const start = performance.now();
      buttons[0].dispatchEvent(event);
      if (i) dragStartMs.push(performance.now()-start);
      if (!document.body.classList.contains('explorer-resource-dragging') || event.defaultPrevented) throw Error('Drag failed');
      buttons[0].dispatchEvent(new DragEvent('dragend',{bubbles:true}));
      if (document.body.classList.contains('explorer-resource-dragging')) throw Error('Drag state leaked');
    }
    return {count,clickMs,dragStartMs,writes};
  }, count);
  if (count===1000) await page.screenshot({path:prefix+'.png'});
  await page.close();
  assert.deepEqual(errors,[]);
  return samples;
}

(async()=>{
  const [, ,exe='hamster-toolbox.exe',label='trial'] = process.argv;
  assert.match(label,/^[A-Za-z0-9_-]+$/);
  const output=path.resolve('work/perf-acceptance');
  const prefix=path.join(output,'explorer-'+label);
  await fs.mkdir(output,{recursive:true});
  const data=await fs.mkdtemp(path.join(output,'explorer-profile-'));
  await fs.writeFile(path.join(data,'settings.json'),'{"Version":1}');
  const server=spawn(path.resolve(exe),['-no-open','-tray=false','-port','0','-data',data],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  try {
    const address=await new Promise((resolve,reject)=>{
      let log='';
      const timer=setTimeout(()=>reject(Error('Timed out starting Explorer')),15000);
      server.on('error',reject);
      server.stdout.on('data',chunk=>{
        log+=chunk;
        const match=log.match(/http:\/\/127\.0\.0\.1:\d+\/\?session=[a-f0-9]+/);
        if(match){clearTimeout(timer);resolve(match[0].replace('/?','/files/?'))}
      });
    });
    const browser=await chromium.launch({channel:'chrome'});
    try {
      const results={browser:browser.version(),cases:[]};
      for (const count of [50,200,1000]) {
        const samples=await runCase(browser,address,count,prefix);
        results.cases.push(samples);
        console.log(samples);
      }
      await fs.writeFile(prefix+'.json',JSON.stringify(results,null,2)+'\n');
    } finally {await browser.close()}
  } finally {server.kill()}
})().catch(error=>{console.error(error);process.exitCode=1});
