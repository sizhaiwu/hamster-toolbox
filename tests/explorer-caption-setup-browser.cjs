// Use a standalone executable away from the developer's model directory.
// CAPTION_SETUP_TEST=1 additionally downloads Base and M2M-100 in the private profile.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {runPaneTest}=require('./explorer-panes-browser.cjs');

runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const state=()=>page.evaluate(()=>api('captions',{Action:'settings'}));
  const custom=path.join(root,'用户 カナ Sample');
  await fs.mkdir(custom);
  const real=process.env.CAPTION_SETUP_TEST==='1';
  let hardware=real?null:{RAM:16000,AvailableRAM:1840,VRAM:16384,VRAMMeasured:true,FreeVRAM:9216,CUDA:true,VCRuntimeMissing:['msvcp140.dll']};
  if(!real)await page.route('**/api/captions',async route=>{
    const action=route.request().postDataJSON().Action;
    if(action==='assets-download')throw Error('unexpected network request');
    if(action!=='settings')return route.continue();
    const response=await route.fetch(),data=await response.json();
    Object.assign(data.Hardware,hardware);
    await route.fulfill({response,json:data});
  });
  const open=async()=>{
    await page.click('#openGeneralSettings');
    await page.click('#generalTabPlayback');
    await page.waitForFunction(()=>!document.querySelector('#captionSettings').dataset.busy&&document.querySelector('#captionSetup select'));
  };
  await open();
  const initial=await state();
  assert.equal(initial.Root,path.join(root,'profile','ai-subtitles'));
  assert.equal(initial.Ready,false);
  const select=page.locator('#captionSetup select');
  const start=page.locator('#captionSetup .cc-preset');
  if(!real){
    assert.equal(await select.inputValue(),'base');
    assert.equal(await start.isDisabled(),true);
    assert.match(await page.innerText('#captionSetup'),/msvcp140.dll/);
    await page.click('#closeGeneralSettings');
    hardware={...hardware,VCRuntimeMissing:[],AvailableRAM:9200,FreeVRAM:512};
    await open();
    assert.equal(await select.inputValue(),'small');
    assert.equal(await start.isEnabled(),true);
    assert.match(await page.innerText('#captionPackages'),/英国和韩国/);
  }
  await page.click('#captionManage summary');
  await page.fill('#captionLocation input',root);
  await page.locator('#captionLocation').getByRole('button',{name:'浏览',exact:true}).click();
  await page.locator('#captionLocation .cc-folders').getByText(path.basename(custom),{exact:true}).click();
  await page.waitForFunction(p=>document.querySelector('#captionLocation input').value===p,custom);
  await page.getByRole('button',{name:'切换位置',exact:true}).click();
  await page.waitForFunction(dir=>document.querySelector('#captionLocation strong').textContent===dir,path.join(custom,'ai-subtitles'));
  assert.equal((await state()).Root,path.join(custom,'ai-subtitles'));
  await page.setViewportSize({width:360,height:780});
  assert.ok(await page.locator('#generalSettingsContent').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  if(real){
    await select.selectOption('base');
    await start.click();
    await page.waitForFunction(()=>document.querySelector('#captionSetup strong')?.textContent==='检测通过'||document.querySelector('#captionAssets [data-error]:not(:empty)'),null,{timeout:240000});
    assert.match(await page.innerText('#captionSetup'),/检测通过[\s\S]*Whisper Base[\s\S]*M2M-100/);
    const ready=await state();
    assert.equal(ready.Ready,true);
    assert.equal(ready.Options.Device,'cpu');
    assert.equal(ready.Options.Engine,'lite');
    const model=page.locator('#captionInstalled .cc-package').filter({hasText:'Whisper Base'});
    await model.getByText('校验',{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#captionJobText').textContent.includes('校验通过'));
    assert.ok(await page.locator('#captionInstalled [data-component="base"] + #captionJob').isVisible());
    page.once('dialog',dialog=>dialog.accept());
    await model.getByText('移除',{exact:true}).click();
    await page.waitForSelector('#captionSetup select');
    assert.equal((await state()).Ready,false);
    assert.equal((await state()).Assets.Components.find(c=>c.ID==='m2m').Installed,true);
    console.log('PASS actual Base + M2M-100 install, recognition, translation, verification and selective removal');
  }else{
    const data=await state();
    data.Ready=true;
    data.Options.Translator='mt7';
    for(const c of data.Assets.Components)c.Present=c.Installed=c.ID!=='mt';
    let saved,download;
    await page.route('**/api/captions',async route=>{
      const req=route.request().postDataJSON();
      const assets=data.Assets;
      if(req.Action==='settings'||req.Action==='save'){
        if(req.Action==='save')saved=req.Options;
        return route.fulfill({json:data});
      }
      if(req.Action==='assets-check'){
        assets.Job={Action:req.Action,Component:req.Component,Phase:'正在校验',Running:true,Done:45,Total:100,File:'model.gguf'};
      }else if(req.Action==='assets-download')download=req;
      await route.fulfill({json:assets});
    });
    await page.click('#generalTabPerformance');
    await page.click('#generalTabPlayback');
    await page.waitForSelector('#captionInstalled [data-component="mt7"]',{state:'attached'});
    if(!await page.locator('#captionManage').evaluate(n=>n.open))await page.click('#captionManage summary');
    const check=page.locator('#captionInstalled [data-component="mt7"]').getByText('校验',{exact:true});
    await check.evaluate(e=>e.scrollIntoView({block:'center'}));
    await check.click();
    const result=page.locator('#captionInstalled [data-component="mt7"] + #captionJob #captionJobText');
    await result.filter({hasText:'45%'}).waitFor();
    await page.waitForFunction(()=>document.querySelector('#captionJobText').getBoundingClientRect().bottom<=document.querySelector('#generalSettingsContent').getBoundingClientRect().bottom);
    const scroll=await page.locator('#generalSettingsContent').evaluate(n=>n.scrollTop);
    Object.assign(data.Assets.Job,{Running:false,Phase:'校验通过',Done:100});
    await result.filter({hasText:'校验通过'}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('#captionSettings').dataset.busy);
    assert.ok(await result.evaluate(n=>{
      const view=document.querySelector('#generalSettingsContent').getBoundingClientRect(),rect=n.getBoundingClientRect();
      return rect.top>=view.top&&rect.bottom<=view.bottom;
    }));
    assert.equal(await page.locator('#generalSettingsContent').evaluate(n=>n.scrollTop),scroll);
    await page.selectOption('[data-cc="Translator"]','');
    await page.waitForFunction(()=>!document.querySelector('#captionSettings').dataset.busy);
    assert.equal(saved.Translator,'mt7');
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/captions')&&r.request().postDataJSON().Action==='assets-download'),
      page.locator('#captionPackages .cc-package').filter({hasText:'1.8B'}).getByRole('button',{name:/^下载/}).click()]);
    assert.equal(download.Component,'mt');
    console.log('PASS inline component verification, stable scroll and pending 1.8B switch');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS local component directory, quick setup and 360px layout');
}).catch(e=>{console.error(e);process.exitCode=1});
