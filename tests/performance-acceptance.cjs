// Usage: node tests/performance-acceptance.cjs <isolated-build.exe> before|after
// All mutations stay inside a new synthetic work directory. Keep screenshots for review.
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');
const pw = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const [exe, label] = process.argv.slice(2);
assert(['before','after'].includes(label));
const out=path.resolve('work/perf-acceptance');
const file=s=>path.join(out,label+'-'+s);

async function assess(browser, engine, url, dir) {
  const mobile=engine!=='chromium';
  const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1600,height:980}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(15000);
  await page.route('**/api/version-update',route=>route.fulfill({json:{State:'development'}}));
  await page.goto(url+'&tool=rename');
  await page.waitForFunction(()=>window.poll && !document.querySelector('#preview').disabled && document.querySelector('#logs .log-message'));
  const js=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>/\.(css|js)$/.test(e.name)).map(e=>({name:new URL(e.name).pathname,encoded:e.encodedBodySize,decoded:e.decodedBodySize})));
  const input=path.join(dir,'samples-'+engine);
  await fs.mkdir(input);
  const names=Array.from({length:105},(_,i)=>'IMG_'+String(i+1).padStart(4,'0')+'.txt');
  for(const name of names)await fs.writeFile(path.join(input,name),'样本 '+name);
  await page.fill('#Root',input);
  await page.fill('#Find','IMG_');
  await page.fill('#Replace','Photo_');
  await page.click('#preview');
  await page.waitForFunction(()=>!document.querySelector('#execute').disabled && document.querySelectorAll('#items tr').length===100);
  if(label==='after')assert.equal(await page.locator('#previewFilter').evaluate(el=>getComputedStyle(el).colorScheme),'dark');
  assert.deepEqual((await fs.readdir(input)).sort(),names);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'viewport overflow');
  await page.screenshot({path:file(engine+'-preview.png')});
  await page.click('#previewNext');
  await page.waitForFunction(()=>document.querySelectorAll('#items tr').length===5);
  await page.click('#execute');
  await page.waitForFunction(()=>document.querySelector('#statusBadge').dataset.status==='finished');
  const renamed=names.map(n=>n.replace('IMG_','Photo_'));
  assert.deepEqual((await fs.readdir(input)).sort(),renamed);
  for(const [i,name] of renamed.entries())assert.equal(await fs.readFile(path.join(input,name),'utf8'),'样本 '+names[i]);
  const result=await page.evaluate(async()=>{
    const state=await api('state',{Summary:true});
    const next=await api('state',{Summary:true,LogTaskID:state.TaskID,LogCursor:state.LogCursor});
    const exported=await api('log');
    return {success:state.Result.Success,full:state.Logs.length,delta:next.Logs.length,
        exportMatches:exported===state.Logs.join('\n'),rows:document.querySelectorAll('#logs .terminal-log-line').length};
  });
  assert.equal(result.success,105);
  assert(result.exportMatches && result.rows===result.full && result.full>0);
  if(label==='after')assert.equal(result.delta,0);
  await page.screenshot({path:file(engine+'-finished.png')});
  assert.deepEqual(errors,[]);
  await page.close();
  return {engine,version:browser.version(),js,result};
}

// Isolate the UI thread from network variance. Simulate one new entry per
// poll in a rolling window. Use the actual request to select the reply format.
async function logCost(browser,url){
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.addInitScript(()=>{
    const interval=window.setInterval;
    window.setInterval=(fn,ms,...rest)=>ms===1200?0:interval(fn,ms,...rest);
  });
  await page.route('**/api/version-update',route=>route.fulfill({json:{State:'development'}}));
  await page.goto(url+'&tool=format');
  await page.waitForFunction(()=>window.poll && document.querySelector('#logs .log-message'));
  const stats=await page.evaluate(async()=>{
    const original=window.fetch;
    const line=i=>'12:15:00 完成：D:/samples/旅行照片/IMG_'+i+'.jpg → D:/samples/旅行照片/Photo_'+i+'.jpg';
    const items=Array.from({length:3000},(_,i)=>line(i+1));
    let cursor=items.length;
    window.fetch=(url,opts)=>{
      if(url!=='/api/state')return original(url,opts);
      const req=JSON.parse(opts.body);
      const delta=req.LogTaskID==='bench' && req.LogCursor===cursor-1;
      const body=JSON.stringify({Status:'running',TaskID:'bench',Tool:'format',Total:5000,Done:cursor,
        Logs:delta?[items.at(-1)]:items,LogCursor:cursor,LogRetained:delta?2999:0});
      return Promise.resolve({ok:true,json:async()=>JSON.parse(body)});
    };
    const box=document.getElementById('logs'), samples=[];
    await poll();
    document.querySelector('#logsFullscreen').click();
    for(let i=0;i<18;i++){
      items.shift();items.push(line(++cursor));
      const old=box.children[1];
      const start=performance.now();
      await poll();
      const bottom=box.scrollHeight-box.scrollTop-box.clientHeight;
      const ms=performance.now()-start;
      if(box.children.length!==3000 || !box.textContent.includes('IMG_'+cursor+'.jpg') || bottom>2)throw Error('log state mismatch '+bottom);
      if(i>=3)samples.push({ms,reused:old===box.firstElementChild});
    }
    const expected=items.map(l=>hamsterPresentation.taskLog(l));
    const actual=Array.from(box.children,row=>row.textContent);
    if(expected.some((line,i)=>line!==actual[i]))throw Error('unexpected log contents');
    hamsterPresentation.apply({language:'zh-CN'},false);
    if(items.some((l,i)=>box.children[i].textContent!==l))throw Error('language change lost content');
    return samples;
  });
  if(label==='after')assert(stats.every(x=>x.reused));
  await page.screenshot({path:file('logs.png')});
  await page.close();
  return stats;
}

(async()=>{
  await fs.mkdir(out,{recursive:true});
  const dir=await fs.mkdtemp(path.join(out,'qa-'));
  const profile=path.join(dir,'profile');
  await fs.mkdir(profile);
  await fs.writeFile(path.join(profile,'settings.json'),JSON.stringify({Version:1,UILanguage:'en',TaskPopup:false,TaskSound:false}));
  const program=path.join(dir,'toolbox.exe');
  await fs.copyFile(path.resolve(exe),program);
  const proc=spawn(program,['-no-open','-tray=false','-port','0','-data',profile],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  try {
    const url=await new Promise((resolve,reject)=>{
      let log='';
      const timer=setTimeout(()=>reject(Error('server timeout')),15000);
      proc.on('error',reject);
      proc.stdout.on('data',chunk=>{
        log+=chunk;
        const match=log.match(/http:\/\/127\.0\.0\.1:\d+\/\?session=[a-f0-9]+/);
        if(match){clearTimeout(timer);resolve(match[0]);}
      });
    });
    const report={label,runs:[]};
    for(const engine of (process.env.PERF_ENGINES||'chromium,webkit,firefox').split(',')){
      const browser=await pw[engine].launch(engine==='chromium'?{channel:'chrome'}:{});
      try{
        const run=await assess(browser,engine,url,await fs.mkdtemp(path.join(out,'samples-')));
        report.runs.push(run);
        console.log(engine,run.result);
        if(engine==='chromium') {
          report.poll=await logCost(browser,url);
          console.log('rolling log update ms',report.poll.map(x=>x.ms.toFixed(1)));
        }
        await fs.writeFile(file('results.json'),JSON.stringify(report,null,2));
      }finally{await browser.close()}
    }
  }finally{proc.kill()}
})().catch(e=>{console.error(e);process.exitCode=1});
