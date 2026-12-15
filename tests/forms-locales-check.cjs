const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const {setup:docker, wait} = require('./docker-fixture.cjs');
const {setup:notes, unlock} = require('./private-notes-check.cjs');

const source = file => fs.readFileSync('web/' + file, 'utf8');
const languages = ['en','ko','ja','fr','de','es','zh-TW','zh-CN'];
function presentation(w) {
  w.eval(source('ui-locales.js'));
  w.eval(source('ui-presentation.js'));
  return w.hamsterPresentation;
}

function checkCopy(ui, language, key, actual, values) {
  assert.equal(actual, ui.text(key, values));
  if (language !== 'zh-CN') assert.notEqual(actual, key);
  if (!['zh-CN','zh-TW','ja'].includes(language)) assert.doesNotMatch(actual, /[\u4e00-\u9fff]/);
}

test('Docker Hub updates labels and statistics while preserving repository data and commands', async () => {
  const t = docker({local:true}, async q => {
    if (q.Action === 'hub-details') return {
      Repository:{namespace:'demo',name:'app',description:'删除',pull_count:1225,star_count:2,is_official:true,url:'https://hub.docker.com/r/demo/app'}
    };
    if (q.Action === 'registries') return [];
  }, true);
  const {$,w} = t;
  try {
    const ui = presentation(w);
    w.eval(source('docker-discovery.js'));
    await wait(() => $('overviewCards').children.length === 4, 'Docker host');
    await w.hamsterDockerDiscovery.openImage('demo/app');
    const command = $('hubInfoActions').querySelector('input');
    for (const language of languages) {
      ui.apply({language});
      const pulls = (1225).toLocaleString(language);
      checkCopy(ui,language,'Docker Official Image · 累计拉取 {pulls} · 收藏 {stars} · 更新 {date}',
        $('hubInfoMeta').textContent,{pulls,stars:2,date:ui.text('未提供')});
      checkCopy(ui,language,'发布者未提供完整说明。',$('hubInfoBody').textContent);
      checkCopy(ui,language,'镜像拉取命令',command.getAttribute('aria-label'));
      assert.equal($('hubInfoActions').querySelector('a').textContent,ui.text('Docker Hub 原文 ↗'));
      assert.equal(command.value,'docker pull demo/app:latest');
      assert.equal($('hubInfoSummary').textContent,'删除');
    }
    $('hubInfoDialog').close();
    await w.hamsterDockerWorkspace.openDetail('stats',{Id:'abc'});
    for (const language of languages) {
      ui.apply({language});
      const output = $('detailText').textContent;
      assert.ok(output.includes(ui.text('网络接收 / 发送')));
      assert.ok(output.includes(ui.text('当前版本未提供可计算的数据')));
      assert.equal(JSON.parse(output.slice(output.indexOf('{'))).Config.Image,'nginx:fixture');
    }
  } finally { w.close(); }
});

test('Docker localizes new fields and destructive confirmation words without changing payloads', async () => {
  const t = docker();
  const {$,w,calls} = t;
  try {
    const ui = presentation(w);
    await wait(() => $('hostSelect').options.length === 2 && !$('overview').hidden, 'overview');
    t.clickPage('containers');
    await wait(() => $('resourceTable').textContent.includes('nginx:fixture'), 'fixtures');
    $('addResource').click();
    $('addPort').click();
    $('addMount').click();
    const labels = $('portRows').querySelectorAll('label');
    const [kind,source] = $('mountRows').querySelectorAll('select,input');
    kind.value = 'bind';
    source.value = 'D:\\数据\\删除';
    for (const language of languages) {
      ui.apply({language});
      checkCopy(ui,language,'绑定地址',labels[0].firstChild.textContent);
      checkCopy(ui,language,'主机目录',kind.selectedOptions[0].textContent);
      checkCopy(ui,language,'卷名或主机绝对目录',source.placeholder);
      assert.equal(source.value,'D:\\数据\\删除');
      assert.equal(kind.value,'bind');
    }
    $('createDialog').close();
    t.clickPage('volumes');
    await wait(() => $('resourceTable').textContent.includes('demo-data'),'volumes');
    [...$('resourceTable').querySelectorAll('button')].find(b => b.textContent === '删除').click();
    await wait(() => $('confirmDialog').open,'volume confirmation');
    for (const language of languages) {
      ui.apply({language});
      checkCopy(ui,language,'删除',$('confirmWord').textContent);
      checkCopy(ui,language,'存储卷 {name} 中的数据将永久删除，无法通过工具箱找回。',$('confirmText').textContent,{name:'demo-data'});
    }
    ui.apply({language:'en'});
    $('confirmInput').value = 'wrong';
    t.submit('confirmForm');
    assert.equal($('confirmDialog').open,true);
    assert(!calls.some(q => q.Action === 'remove-volume'));
    $('confirmInput').value = $('confirmWord').textContent;
    t.submit('confirmForm');
    await wait(() => calls.some(q => q.Action === 'remove-volume'),'mock confirmation');
    assert.equal(calls.find(q => q.Action === 'remove-volume').Confirm,'删除');
  } finally {w.close()}
});

test('Notes keeps literal category names distinct from the translated default option', async () => {
  const t = notes(true);
  const {w,$} = t;
  try {
    const ui = presentation(w);
    t.data.notes[0].Category = '全部分类';
    await unlock(t);
    const select = $('categoryFilter');
    select.value = '全部分类';
    for (const language of languages) {
      ui.apply({language});
      checkCopy(ui,language,'全部分类',select.options[0].textContent);
      assert.equal(select.options[0].value,'');
      assert.equal(select.value,'全部分类');
      assert.equal(select.selectedOptions[0].textContent,'全部分类');
    }
  } finally {w.close()}
});

test('Sharing empty states and permission hints change language without changing a folder', async () => {
  const {window:w} = new JSDOM(source('shared-settings.html'),{url:'http://localhost/',runScripts:'outside-only'});
  const $ = id => w.document.getElementById(id);
  try {
    w.HTMLDialogElement.prototype.showModal = function(){this.open=true};
    w.structuredClone = structuredClone;
    const ui = presentation(w);
    w.eval(source('network-settings.js'));
    w.toolboxNetworkSettings.configure({read:async()=>({Enabled:false,Roots:[{Name:'删除',Path:'D:\\删除'}]})});
    await w.toolboxNetworkSettings.open();
    const writable = $('shareRoots').querySelector('.share-permission');
    for (const language of languages) {
      ui.apply({language});
      checkCopy(ui,language,'还没有共享目录，可在下方选择或粘贴路径添加。',$('shareRoots').dataset.emptyText);
      checkCopy(ui,language,'开启共享并保存后，这里会显示可复制的访问地址。',$('shareURLs').dataset.emptyText);
      checkCopy(ui,language,'此处没有可选目录',$('sharePickerEntries').dataset.emptyText);
      checkCopy(ui,language,'仅可查看、播放和下载',writable.title);
      assert.equal($('shareRoots').querySelector('input').value,'删除');
    }
  } finally {w.close()}
});

test('Schedule confirmation translates the warning and retains task names', async () => {
  const {window:w} = new JSDOM(source('schedules.html'),{url:'http://localhost/',runScripts:'outside-only'});
  const $ = id => w.document.getElementById(id);
  try {
    const ui = presentation(w);
    w.HTMLDialogElement.prototype.showModal = function(){this.open=true};
    w.fetch = async (_,options) => {
      assert.equal(JSON.parse(options.body).Action,'list');
      return {ok:true,json:async()=>({Jobs:[{ID:'fixture',Kind:'http',Name:'删除',Method:'GET',Enabled:true,Period:'day',AtHour:9}],Runs:[],Platform:'windows'})};
    };
    w.eval(source('schedules.js'));
    await wait(() => $('jobs').querySelector('input[type=checkbox]'),'task');
    $('jobs').querySelector('input[type=checkbox]').click();
    $('batchOperation').value='delete';
    $('applyBatch').click();
    assert.equal($('scheduleConfirmDialog').open,true);
    for(const language of languages){
      ui.apply({language});
      checkCopy(ui,language,'删除所选计划任务？已有执行记录保留，运行中的任务不会删除。',$('scheduleConfirmMessage').textContent);
      assert.equal($('scheduleConfirmItems').textContent,'删除');
    }
  } finally {w.close()}
});
