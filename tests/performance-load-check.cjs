// Compare fresh browser contexts on loopback and simulated constrained links.
// Usage: node tests/performance-load-check.cjs before.exe after.exe
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const out=path.resolve('work/perf-acceptance');
const servers=[];
async function start(exe,language){
  const dir=await fs.mkdtemp(path.join(out,'load-'));
  await fs.writeFile(path.join(dir,'settings.json'),JSON.stringify({Version:1,UILanguage:language}));
  const child=spawn(path.resolve(exe),['-no-open','-tray=false','-port','0','-data',dir],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  servers.push(child);
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('startup timeout')),15000);
    let log='';
    child.on('error',reject);
    child.stdout.on('data',chunk=>{
      log+=chunk;
      const match=log.match(/http:\/\/127\.0\.0\.1:\d+\/\?session=[a-f0-9]+/);
      if(match){clearTimeout(timer);resolve(match[0]);}
    });
  });
}
async function measure(browser,url,language,limited){
  const page=await browser.newPage({viewport:{width:390,height:844}});
  try{
    await page.route('**/api/version-update',route=>route.fulfill({json:{State:'development'}}));
    if(limited) {
      // Loopback-only test alias exercises the network host response.
      url=url.replace('127.0.0.1','perf.localhost');
      const cdp=await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:40,downloadThroughput:1250000,uploadThroughput:625000});
    }
    await page.goto(url+'&tool=rename',{waitUntil:'commit'});
    const data=await page.evaluate(()=>new Promise((resolve,reject)=>{
      function frame(){
        const preview=document.querySelector('#preview');
        if(preview&&!preview.disabled&&document.querySelector('#logs .log-message')&&document.querySelector('#Find')?.offsetHeight>0){
          resolve({ms:performance.now(),lang:document.documentElement.lang,bytes:performance.getEntriesByType('resource').filter(e=>/\.(css|js)$/.test(e.name)).reduce((n,e)=>n+e.encodedBodySize,0)});
        }else if(performance.now()>20000) reject(Error('UI timeout'));
        else requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }));
    assert.equal(data.lang,language);
    return data;
  }finally{await page.close();}
}

(async()=>{
  await fs.mkdir(out,{recursive:true});
  const browser=await chromium.launch({channel:'chrome'});
  try{
    const runs=[];
    const localOnly=!!process.env.PERF_LOCAL_ONLY;
    for(const lang of ['zh-CN','en']){
      const urls=await Promise.all(process.argv.slice(2,4).map(exe=>start(exe,lang)));
      for(const limited of localOnly?[false]:[false,true]){
        const samples=localOnly?25:5;
        for(let i=0;i<=samples;i++){
          for(const j of (i%2?[1,0]:[0,1])){
            const run=await measure(browser,urls[j],lang,limited);
            if(i)runs.push({...run,limited,build:j?'after':'before',iteration:i});
          }
        }
        console.log(lang,limited?'limited':'local',runs.slice(-2*samples).map(r=>r.ms.toFixed(1)));
        await fs.writeFile(path.join(out,localOnly?'load-local.json':'load.json'),JSON.stringify(runs,null,2));
      }
    }
  }finally{for(const server of servers)server.kill();await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
