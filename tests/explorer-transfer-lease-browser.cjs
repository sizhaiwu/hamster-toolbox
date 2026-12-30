// node tests/explorer-transfer-lease-browser.cjs <toolbox executable> [chrome|firefox|webkit]
const path=require('node:path');
const fs=require('node:fs/promises');
const assert=require('node:assert/strict');
const {runPaneTest,entry,navigate}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,tmp)=>{
  const plans=[],errors=[];
  let renewals=0;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',req=>{
    const endpoint=new URL(req.url()).pathname;
    if(endpoint.endsWith('/api/transfer-lease'))renewals+=req.postDataJSON().Renew?.length||0;
    if(endpoint.endsWith('/api/transfer-preview'))plans.push(req.postDataJSON().Lease);
  });
  await page.waitForSelector('#entries .entry');
  const [src,target]=['LargeSource','Target'].map(p=>path.join(tmp,p));
  for(const dir of [src,target])await fs.mkdir(dir);
  const names=Array.from({length:1001},(_,i)=>'item-'+String(i).padStart(4,'0')+'.txt');
  for(let i=0;i<names.length;i+=32)await Promise.all(names.slice(i,i+32).map(n=>fs.writeFile(path.join(src,n),n)));
  await page.evaluate(()=>{showAll=true});
  await navigate(page,src,names[0]);
  await page.waitForFunction(()=>rows.length===1001&&paneLease?.id);
  await entry(page,names[0]).click();
  await page.keyboard.press('Control+x');
  await page.waitForFunction(()=>clipboardLease?.id);

  // Block preflight, not the lease endpoint. Clear both the source view
  // and clipboard, then force eviction of the original 1001-row listing.
  let release;
  const gate=new Promise(r=>release=r);
  await page.route('**/api/transfer-preview*',async route=>{await gate;await route.continue()});
  try{
    await page.evaluate(t=>{
      window.leaseJobs=[transferResources([rows[1]],t,'copy'),pasteSelectedResources(t)];
    },target);
    await page.waitForFunction(()=>runningTransfer?.lease?.id&&pendingTransfers[0]?.lease?.id);
    const count=await page.evaluate(async source=>{
      pauseLiveDirectory();
      renewTransferLeases();
      await navigate(runningTransfer.target,{force:true});
      pauseLiveDirectory();
      resourceClipboard=null;
      syncResourceClipboard();
      for(let i=0;i<7;i++)await api('list',{Path:source,PageSize:1000,ShowAll:true,Live:true,Sort:'name',Order:'asc',Force:true});
      return transferLeases.size;
    },src);
    assert.equal(count,2);
  }finally{release()}
  await page.evaluate(()=>Promise.all(window.leaseJobs));
  await page.evaluate(()=>navigate(path,{force:true}));
  await page.waitForFunction(()=>!runningTransfer&&!pendingTransfers.length&&transferLeases.size===1&&paneLease?.id);
  assert.deepEqual((await fs.readdir(target)).sort(),names.slice(0,2));
  await assert.rejects(fs.stat(path.join(src,names[0])),{code:'ENOENT'});
  assert.equal(await fs.readFile(path.join(src,names[1]),'utf8'),names[1]);
  assert.deepEqual(errors,[]);
  assert.equal(new Set(plans.filter(Boolean)).size,2);
  assert.equal(renewals,4);
  console.log('PASS queued copy and cut survive navigation, clipboard replacement and seven large refreshes');
}).catch(e=>{console.error(e);process.exitCode=1});
