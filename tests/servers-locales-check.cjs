const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(file, 'utf8');
const locales = ['en', 'zh-TW', 'ja', 'ko', 'de', 'fr', 'es'];
const connectionError = '连接失败，请检查主机、端口、网络与 SSH 服务';
const source = read('web/servers.js');
const dom = new JSDOM(read('web/servers.html'), {
  url: 'http://localhost/servers.html?session=fixture',
  runScripts: 'outside-only', pretendToBeVisual: true
});
const w = dom.window, d = w.document, $ = id => d.getElementById(id);
w.matchMedia = () => ({matches: false});
w.ResizeObserver = class { observe() {} };
w.HTMLDialogElement.prototype.showModal = function () { this.open = true };
w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')) };
w.eval(read('web/ui-locales.js'));
w.eval(read('web/ui-presentation.js'));
const ui = w.hamsterPresentation;
const language = language => ui.apply({language}, false);

// The general HTML audit cannot see server errors, terminal exit strings or JS-only dialogs.
function auditMessages() {
  // Catch newly added labels that the global data-ui-copy check would skip altogether.
  for (const el of d.querySelectorAll('*')) {
    for (const child of el.childNodes) {
      if (child.nodeType === w.Node.TEXT_NODE && /\p{Script=Han}/u.test(child.nodeValue)) {
        assert(el.hasAttribute('data-ui-copy'), 'Unmarked terminal text: '+child.nodeValue);
      }
    }
    for (const name of ['title','aria-label','alt','placeholder']) {
      const value = el.getAttribute(name);
      if (value && /\p{Script=Han}/u.test(value)) {
        assert.equal(el.getAttribute('data-ui-'+name), value, 'Unmarked terminal attribute: '+value);
      }
    }
  }
  const keys = new Set();
  const backend = 'cmd/hamster-toolbox';
  for (const file of fs.readdirSync(backend).filter(f => /^servers_.*\.go$/.test(f) && !f.endsWith('_test.go'))) {
    for (const [,message] of read(backend+'/'+file).matchAll(/"([^"\r\n]*)"/g)) {
      if (!/\p{Script=Han}/u.test(message)) continue;
      if (message === '指纹' || message === '本机 · ') continue; // internal check and session prefix
      const key = message.replace('%w','{error}');
      keys.add(key);
      if (message.includes('%w')) assert(source.includes(key), 'Missing wrapped error handler for '+key);
    }
  }
  assert(keys.has(connectionError));
  const backendCount = keys.size;
  for (const [,message] of source.matchAll(/'([^'\r\n]*)'/g)) {
    if (/\p{Script=Han}/u.test(message) && message !== '本机 · ') keys.add(message);
  }
  const params = value => (value.match(/\{[a-z]+\}/g)||[]).sort();
  for (const locale of locales) {
    language(locale);
    for (const key of keys) {
      const translated = ui.text(key);
      const label = locale+' '+key;
      if (locale !== 'en') assert(w.hamsterLocaleCatalogs[locale].has(key), label);
      assert(translated.trim(), label);
      assert.deepEqual(params(translated), params(key), label);
      if (locale !== 'zh-TW' && locale !== 'ja') assert.doesNotMatch(translated, /\p{Script=Han}/u, label);
    }
  }
  console.log('PASS terminal catalogs:', backendCount, 'service messages,', keys.size, 'unique runtime messages,', locales.length, 'translations each');
}

async function testErrors() {
  const profile = {ID:'demo', Name:'编辑', Group:'删除', Host:'example.invalid', Port:22,
    User:'fixture', Auth:'password', Fingerprint:'SHA256:fixture', HasSecret:true};
  const reply = data => ({ok:true,json:async()=>data});
  let failure = connectionError, offline = false;
  w.fetch = async (url, options) => {
    assert.equal(url,'/api/servers');
    const {Action} = JSON.parse(options.body);
    if (offline) throw new TypeError('Failed to fetch');
    switch (Action) {
      case 'list': return reply({Profiles:[profile]});
      case 'connect-start': return reply({Job:'fixture'});
      case 'connect-status': return reply({Done:true, Error:failure});
      case 'connect-cancel': return reply({});
      case 'probe-start': return {ok:false, status:400, text:async()=>failure+'\n'};
      default: throw Error('Unexpected action '+Action);
    }
  };
  language('en');
  w.eval(source);
  const tick = () => new Promise(resolve => w.setTimeout(resolve,0));
  await tick();
  const connect = d.querySelector('#serverList button');
  connect.click();
  await tick();
  assert.equal($('message').getAttribute('role'), 'alert');
  assert.equal($('message').textContent, 'Connection failed. Check the host, port, network, and SSH service.');
  for (const locale of [...locales,'zh-CN']) {
    language(locale);
    assert.equal($('message').textContent, ui.text(connectionError));
    assert.equal(d.querySelector('#serverList strong').textContent, profile.Name);
    assert.equal($('serverGroup').options[1].textContent, profile.Group);
    assert.equal($('toggleServers').getAttribute('aria-label'), $('toggleServers').title);
  }
  language('ko');
  failure = '跳板机连接失败：'+connectionError;
  connect.click();
  await tick();
  assert.equal($('message').textContent,ui.text('跳板机连接失败：{error}',{error:ui.text(connectionError)}));
  assert.match($('message').textContent,/SSH/);
  $('addServer').click();
  $('profileHost').dispatchEvent(new w.Event('input'));
  $('checkFingerprint').click();
  await tick();
  const pass = d.querySelector('[data-reveal=profilePassphrase]');
  pass.click();
  for (const locale of ['zh-CN',...locales]) {
    language(locale);
    assert.equal($('profileError').textContent,$('message').textContent);
    assert.equal($('profileFingerprint').textContent,ui.text('地址已改变，请重新确认'));
    assert.equal($('profileJump').options[0].textContent,ui.text('直连'));
    assert.equal($('profileJump').options[1].textContent,profile.Name);
    assert.equal(pass.title,ui.text('隐藏私钥口令'));
    assert.equal(pass.getAttribute('aria-label'),pass.title);
    assert(pass.querySelector('svg'));
  }
  language('en');
  const raw = 'OS error: /目录/连接 {error} <b>raw</b>';
  failure = '跳板机连接失败：'+raw;
  $('checkFingerprint').click();
  await tick();
  assert.equal($('profileError').textContent,ui.text('跳板机连接失败：{error}',{error:raw}));
  assert(!$('profileError').querySelector('b'));
  $('closeProfile').click();
  $('addServer').click();
  assert.equal(pass.title,ui.text('显示私钥口令'));
  assert.equal(pass.getAttribute('aria-pressed'),'false');
  language('de');
  assert.equal($('profileError').textContent,'');
  $('closeProfile').click();
  offline = true;
  connect.click();
  await tick();
  assert.equal($('message').textContent,ui.text('无法连接到工具箱，请检查网络后重试'));
  console.log('PASS terminal error paths: async SSH job, probe, jump host, network failure, language changes, literal user data and accessibility');
}

async function testContainerTerminal() {
  const {setup, wait, ID} = require('./docker-fixture.cjs');
  let failure;
  const {w, $, errors} = setup({local:true}, q => {
    if(q.Action!=='terminal') return;
    if(failure) throw Error(failure);
    return {URL:'/mock-terminal'};
  });
  try {
    let socket;
    w.WebSocket = class { static OPEN=1; constructor(){ socket=this; this.readyState=1 } send(){} close(){} };
    w.hamsterTerminal = {
      Terminal: class {
        static strings = {};
        open(panel) {
          this.textarea = w.document.createElement('textarea');
          this.textarea.className = 'xterm-helper-textarea';
          this.textarea.setAttribute('aria-label',this.constructor.strings.promptLabel);
          panel.append(this.textarea);
        }
        loadAddon(){} onData(){} focus(){} dispose(){}
      },
      FitAddon: class { fit(){} }
    };
    w.eval(read('web/ui-locales.js'));
    w.eval(read('web/ui-presentation.js'));
    const ui = w.hamsterPresentation;
    ui.apply({language:'en'},false);
    await wait(()=>$('hostSelect').options.length===2,'host list');
    await w.hamsterDockerWorkspace.openTerminal({Id:ID, Names:['/编辑']});
    const input = $('terminalHost').querySelector('textarea');
    assert.equal(input.getAttribute('aria-label'),'Terminal input');
    assert.equal($('terminalTitle').textContent,ui.text('{name} · 容器终端',{name:'编辑'}));
    socket.onopen();
    assert.equal($('terminalStatus').textContent,ui.text('已连接；关闭窗口结束本次容器 Shell，不停止容器'));
    socket.onerror();
    socket.onclose();
    for (const language of [...locales,'zh-CN']) {
      ui.apply({language},false);
      assert.equal($('terminalStatus').textContent,ui.text('连接失败，请检查容器 Shell、网络与代理 WebSocket 支持'));
      assert.equal(input.getAttribute('aria-label'),ui.text('终端输入'));
      assert.equal($('terminalTitle').textContent,ui.text('{name} · 容器终端',{name:'编辑'}));
      if(['en','ko','fr','de','es'].includes(language)) {
        assert.match($('terminalStatus').textContent,/WebSocket/);
        assert.doesNotMatch($('terminalStatus').textContent,/\p{Script=Han}/u);
      }
    }
    const hint='容器未运行，请先启动；启动失败时查看处理建议和日志';
    const raw='Container /测试: not running';
    failure=hint+'：'+raw;
    $('connectTerminal').click();
    await wait(()=>$('terminalStatus').textContent===failure,'container startup error');
    ui.apply({language:'en'},false);
    assert.notEqual(ui.text(hint),hint);
    assert.equal($('terminalStatus').textContent,ui.text(hint)+' '+raw);
    assert.deepEqual(errors,[]);
    console.log('PASS container terminal: live status, failed socket followed by close, screen reader labels and literal container name');
  } finally { w.close() }
}

(async () => {
  try { auditMessages(); await testErrors(); await testContainerTerminal() }
  finally { w.close() }
})().catch(error => { console.error(error); process.exitCode = 1 });
