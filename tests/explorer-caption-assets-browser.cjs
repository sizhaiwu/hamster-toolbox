// Run with a copy of the executable away from developer ai-subtitles.
// CAPTION_DOWNLOAD_TEST=1 opts into fetching the CPU environment and Base.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {runPaneTest}=require('./explorer-panes-browser.cjs');
runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const state=()=>page.evaluate(()=>api('captions',{Action:'settings'}));
  const select=async(key,value)=>{
    await page.selectOption('[data-cc="'+key+'"]',value);
    await page.waitForFunction(()=>!document.querySelector('#captionSettings').dataset.busy);
  };
  await page.click('#openGeneralSettings');
  await page.click('#generalTabPlayback');
  await page.waitForSelector('#captionAssets:not([hidden])');
  const before=await state();
  assert.equal(path.resolve(before.Root),path.join(root,'profile','ai-subtitles'));
  assert.equal(before.Ready,false);
  await page.click('#captionCompare summary');
  assert.equal(await page.locator('#captionChoices .cc-choice').count(),7);
  const modelNames=['Whisper Base','Whisper Small','Whisper Medium','Whisper Large V3 Turbo','Kotoba Whisper v2.0','Qwen3-ASR 0.6B','Qwen3-ASR 1.7B'];
  assert.deepEqual(await page.locator('#captionChoices .cc-choice div strong').allTextContents(),modelNames);
  for(const phrase of ['容易漏词','人名','CPU 延迟','更占显存'])
    assert.ok((await page.innerText('#captionChoices')).includes(phrase));
  await page.getByRole('button',{name:'选择 Whisper Base',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('#captionSettings').dataset.busy);
  assert.equal(await page.locator('[data-cc="Model"]').inputValue(),'base');
  assert.ok(await page.locator('#captionChoices').isVisible());
  await page.click('#captionCompare summary');
  await select('Model','qwen06');
  assert.match(await page.innerText('#captionPackages'),/Sherpa ONNX/);
  assert.equal((await state()).Options.Model,'small');
  await select('Translator','mt7');
  assert.match(await page.innerText('#captionPackages'),/7B Q4/);
  assert.equal((await state()).Options.Translator,'');
  assert.equal((await state()).Assets.Job.Running,false);
  for(const lang of ['en','ko','fr','es','de','ja','zh-TW','zh-CN']){
    await page.evaluate(lang=>window.hamsterPresentation.apply({language:lang},false),lang);
    if(lang==='en')await page.waitForFunction(()=>window.hamsterLocaleCatalogs);
    assert.deepEqual(await page.locator('[data-cc="Model"] option').allTextContents(),modelNames);
    if(['en','ko','fr','es','de'].includes(lang)){
      assert.doesNotMatch(await page.innerText('#captionSettings'),/[一-龥]/,lang);
    }
    assert.equal(await page.locator('[data-cc="Translator"]').inputValue(),'mt7');
  }
  assert.match(await page.innerText('#captionNotice'),/尚未安装/);
  await select('Translator','');
  await select('Model','base');
  assert.equal((await state()).Options.Model,'small');
  assert.match(await page.innerText('#captionPackages'),/Base/);
  assert.equal((await state()).Assets.Job.Running,false);
  await select('Device','cpu');
  await select('Display','original');
  const manual=page.locator('#captionManual');
  await manual.locator(':scope > summary').click();
  const source=manual.locator('details').filter({hasText:'Whisper Base'});
  await source.locator('summary').click();
  const component=before.Assets.Components.find(c=>c.ID==='base');
  assert.equal(component.Folder,path.join(before.Root,'offline','base'));
  assert.ok((await source.innerText()).includes(component.Folder));
  assert.equal(await source.locator('.cc-link').count(),4);
  assert.equal(await source.locator('.cc-copy').count(),4);
  assert.doesNotMatch(await source.locator('.cc-actions').innerText(),/复制/);
  await page.evaluate(()=>{
    window.copiedURLs=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async value=>{window.copiedURLs.push(value)}
    }});
  });
  for(const [i,file] of component.Files.entries()){
    const copy=source.locator('.cc-copy').nth(i);
    assert.ok((await copy.getAttribute('aria-label')).includes(file.Name));
    await copy.click();
    assert.equal(await copy.innerText(),'已复制');
    assert.equal(await source.locator('.cc-copy').filter({hasText:'已复制'}).count(),1);
  }
  assert.deepEqual(await page.evaluate(()=>window.copiedURLs),component.Files.map(f=>f.URL));
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied')}});
  await source.locator('.cc-copy').first().click();
  const fallback=source.locator('input[readonly]');
  assert.equal(await fallback.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),component.Files[0].URL);
  await page.setViewportSize({width:360,height:740});
  assert.ok(await page.locator('#generalSettingsContent').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  await source.getByText('校验并导入').click();
  await page.waitForSelector('#captionJobText[data-error]');
  assert.match(await page.innerText('#captionJobText'),/config.json/);
  assert.ok(await source.locator('.cc-actions + #captionJob').isVisible());
  assert.equal((await state()).Options.Model,'small');
  if(process.env.CAPTION_DOWNLOAD_TEST==='1'){
    await page.click('#captionPackages .cc-install');
    await page.waitForSelector('#captionCancel:visible');
    await page.click('#captionCancel');
    await page.waitForFunction(()=>document.querySelector('#captionJobText').textContent.includes('取消'));
    await page.click('#captionPackages .cc-install');
    await page.waitForFunction(()=>document.querySelector('#captionJobText').textContent.includes('安装完成')&&!document.querySelector('#captionSettings').dataset.busy,null,{timeout:180000});
    const after=await state();
    assert.equal(after.Options.Model,'base');
    assert.equal(after.Ready,true);
    assert.deepEqual(after.Assets.Components.filter(c=>c.Installed).map(c=>c.ID),['py','base']);
    assert.equal((await fs.stat(path.join(before.Root,'base','model.bin'))).size,145217532);
    await select('Model','medium');
    assert.equal((await state()).Options.Model,'base');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS model selection, offline guidance, activation and download isolation');
}).catch(error=>{console.error(error);process.exitCode=1});
