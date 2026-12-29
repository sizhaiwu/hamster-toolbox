const assert = require('node:assert/strict');
const fs = require('node:fs');
const {setup, wait, activateEntry} = require('./explorer-check.cjs');

const catalog = fs.readFileSync('web/ui-locales.js','utf8');
const presentation = fs.readFileSync('web/ui-presentation.js','utf8');
const languages = ['en','zh-TW','ja','ko','de','fr','es','zh-CN'];

(async () => {
  const {w,d,$,dom,errors} = setup(true,{
    prepare(win) { win.eval(catalog); win.eval(presentation); },
    extraEntries:[{Name:'取消{name}.jpg',Path:'E:\\demo\\取消{name}.jpg',Kind:'image',Size:1234}]
  });
  try {
    const ui=w.hamsterPresentation;
    await wait(()=>$('entries').querySelector('.entry-open') && $('roots').querySelector('.computer-drive'),'drive listing');
    for(const language of languages){
      ui.apply({language},false);
      const drive=$('roots').querySelector('.computer-drive');
      assert.ok(drive.title.includes('C:\\'));
      assert.equal(drive.title,drive.getAttribute('aria-label'));
      assert.ok(drive.title.includes(ui.text('{available} 可用 / {total}',{available:'5.00 GiB',total:'100.00 GiB'})));
      assert.equal($('back').title,ui.text('返回上一个已浏览目录')+' (Alt+ArrowLeft / Backspace)');
      assert.equal($('paste').title,ui.text('先选中文件或目录，点击复制或剪切'));
      if(!/^(zh|ja)/.test(language))assert.doesNotMatch(drive.title+$('back').title+$('paste').title,/\p{Script=Han}/u);
    }
    $('location').value='E:\\demo';$('go').click();
    await wait(()=>d.querySelectorAll('#entries .entry').length===5,'demo listing');
    for(const language of languages){
      ui.apply({language},false);
      await w.navigate('E:\\demo',{remember:false});
      assert.ok($('notice').textContent.includes(ui.text('单击选中，双击打开；也可选中后在“更多”中打开。')));
      $('newFile').click();await wait(()=>$('inlineRenameInput'),'inline name');
      assert.equal($('inlineRenameInput').value,ui.text('新建文件.txt'));
      assert.ok($('inlineRenameInput').value.endsWith('.txt'));
      if(!/^(zh|ja)/.test(language))assert.doesNotMatch($('inlineRenameInput').value+$('notice').textContent,/\p{Script=Han}/u);
      $('inlineRenameInput').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    }
    const card=[...d.querySelectorAll('#entries .entry')].find(c=>c.textContent.includes('取消{name}'));
    const open=card.querySelector('.entry-open'),more=card.querySelector('.entry-more');
    for(const language of languages){
      ui.apply({language},false);
      assert.equal(open.title,ui.text('选择 {name}，双击打开',{name:'取消{name}.jpg'}));
      assert.equal(more.getAttribute('aria-label'),ui.text('更多操作：{name}',{name:'取消{name}.jpg'}));
      assert.equal(more.title,more.getAttribute('aria-label'));
      assert.ok(open.title.includes('取消{name}.jpg'));
      assert.ok(card.textContent.includes('取消{name}.jpg'));
      $('selectMode').click();
      assert.equal(open.getAttribute('aria-label'),ui.text('选择 {name}',{name:'取消{name}.jpg'}));
      $('selectMode').click();
      assert.equal(open.getAttribute('aria-label'),open.title);
    }
    activateEntry(open);
    await wait(()=>d.querySelector('.image-stage'),'image preview');
    const stage=d.querySelector('.image-stage');
    for(const language of languages){
      ui.apply({language},false);
      assert.equal(stage.dataset.loadingText,ui.text('正在加载图片…'));
      if(!/^(zh|ja)/.test(language))assert.doesNotMatch(stage.dataset.loadingText,/\p{Script=Han}/u);
      assert.equal($('viewerTitle').textContent,'取消{name}.jpg');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS Explorer live tooltips, accessibility, selection, image loading and literal file names in eight locales');
  } finally {dom.window.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
