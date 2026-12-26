const assert = require('node:assert/strict');
const fs = require('node:fs');
const {setup,wait} = require('./explorer-check.cjs');

const languages=['en','zh-TW','ja','ko','de','fr','es','zh-CN'];
const preferencesStore={value:{display:{single:'on',checks:'on'}}};
const file='取消{name}.jpg',video='demo.mp4';
const options={
  preferencesStore,
  prepare(win){
    win.eval(fs.readFileSync('web/ui-locales.js','utf8'));
    win.eval(fs.readFileSync('web/ui-presentation.js','utf8'));
  },
  extraEntries:[
    {Name:file,Path:'E:\\demo\\'+file,Kind:'image',Size:123},
    {Name:video,Path:'E:\\demo\\'+video,Kind:'video',Size:456},
    {Name:'Z:\\',Path:'Z:\\',Kind:'drive',Dir:true,Locked:true}
  ]
};

(async()=>{
  const {w,d,$,dom,errors,calls}=setup(true,options);
  const ui=w.hamsterPresentation;
  const entry=name=>[...d.querySelectorAll('#entries .entry')].find(card=>card.dataset.path.endsWith(name));
  try{
    await wait(()=>entry('C:\\')&&!$('selectMode').disabled,'drives');
    const drive=entry('C:\\').querySelector('.entry-open');
    assert(drive.title.includes('单击打开'));
    assert(drive.title.includes('5.00 GiB'));
    assert.equal(drive.getAttribute('aria-label'),drive.title);
    assert.equal($('openSelected').title,'打开选中的项目（Enter）');
    $('location').value='E:\\demo';$('go').click();
    await wait(()=>entry(file)&&!$('selectMode').disabled,'directory');
    const card=entry(file),open=card.querySelector('.entry-open'),clip=entry(video).querySelector('.entry-open');
    const checkbox=card.querySelector('input');
    checkbox.click();
    assert(checkbox.checked&&card.classList.contains('selected'));
    const lists=calls.filter(c=>c.route==='list').length;
    for(const language of languages){
      ui.apply({language},false);
      assert.equal(open.title,ui.text('单击打开 {name}',{name:file}));
      assert.equal(open.getAttribute('aria-label'),open.title);
      assert.equal(clip.title,ui.text('单击打开 {name}，悬停可静音预览',{name:video}));
      assert.equal(clip.getAttribute('aria-label'),ui.text('单击打开 {name}',{name:video}));
      assert.equal(entry('Z:\\').querySelector('.entry-open').title,ui.text('{drive} 已被 BitLocker 锁定',{drive:'Z:\\'}));
      assert.equal($('browserHelp').title,ui.text('查看单击打开和多选的操作说明'));
      assert.ok($('notice').textContent.includes(ui.text('单击打开，选择模式下单击选中。')));
      if(!/^(zh|ja)/.test(language))assert.doesNotMatch(clip.title+$('notice').textContent+$('browserHelp').title,/\p{Script=Han}/u);
    }
    $('option-single').click();
    assert.equal(open.title,'选择 '+file+'，双击打开');
    assert.match($('notice').textContent,/单击选中，双击打开/);
    $('browserHelp').click();
    assert.match($('notice').textContent,/双击打开.*F2/);
    $('option-single').click();
    assert.match($('notice').textContent,/单击打开.*F2.*Ctrl/);
    assert(!$('noticeToast').hidden);
    assert.equal(open,entry(file).querySelector('.entry-open'));
    assert(checkbox.checked&&card.classList.contains('selected'));
    assert.equal(calls.filter(c=>c.route==='list').length,lists);
    $('hoverPreview').click();
    assert.equal(clip.title,'单击打开 '+video);
    $('selectMode').click();
    assert.equal(open.getAttribute('aria-label'),'选择 '+file);
    assert.equal(open.title,'选择 '+file);
    $('selectMode').click();
    assert.equal(open.title,'单击打开 '+file);
    entry('相册').querySelector('.entry-open').click();
    await wait(()=>$('location').value.endsWith('相册')&&!$('selectMode').disabled,'single-click navigation');
    assert.match($('notice').textContent,/单击打开，选择模式下单击选中/);
    assert.doesNotMatch($('notice').textContent,/双击/);
    assert.deepEqual(errors,[]);
    console.log('PASS single-click Explorer hints, drive capacity, videos, live preference and language changes, selection and navigation');
  }finally{dom.window.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
