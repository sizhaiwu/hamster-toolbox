const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const {setup: setupExplorer, wait, activateEntry} = require('./explorer-check.cjs');
const {setup: setupNotes, unlock: unlockNotes, input: inputNote} = require('./private-notes-check.cjs');
const {setup: setupDocker, wait: waitDocker, ID: containerID} = require('./docker-fixture.cjs');
const {JSDOM} = require('jsdom');
const {createUI, setState, storage: toolboxSettings} = require('./ui-check.cjs');

const catalogs = fs.readFileSync('web/ui-locales.js', 'utf8');
const presentation = fs.readFileSync('web/ui-presentation.js', 'utf8');
const languages = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'de', 'fr', 'es'];
const loadPresentation = w => {
  w.eval(catalogs);
  w.eval(presentation);
  return w.hamsterPresentation;
};
const reply = value => ({ok:true, status:200, json:async () => value});

test('each catalog entry has seven translations with the same named arguments', () => {
  const {window:w}=new JSDOM('',{url:'http://localhost/',runScripts:'outside-only'});
  try {
    const ui=loadPresentation(w),tables=w.hamsterLocaleCatalogs;
    const keys=new Set(Object.values(tables).flatMap(t=>[...t.keys()]));
    const tokens=s=>(s.match(/\{[a-z]+\}/g)||[]).sort().join(' ');
    for(const language of languages.slice(1)){
      ui.apply({language},false);
      for(const key of keys){
        // English also has an inline dictionary, loaded before the secondary catalogs.
        const literal=tables[language]?.get(key);
        const translated=literal || (language==='en' && ui.text(key));
        assert(translated&&translated.trim(),language+' missing '+key);
        if(!literal)assert.notEqual(translated,key,'Missing inline translation for '+key);
        assert.equal(tokens(translated),tokens(key),language+' arguments for '+key);
      }
    }
    assert.equal(tables.fr.get('覆盖已有文件'),'Écraser les fichiers existants');
    assert.equal(tables.ko.get('覆盖已有文件'),'기존 파일 덮어쓰기');
    assert.equal(tables.ko.get('清空日志'),'로그 지우기');
    assert.equal(tables.en.get('网络地址'),'Network address');
    assert.equal(tables.en.get('搜索任务名称'),'Search by task name');
    for (const [source,translation] of tables.ko){
      if(translation==='자주 묻는 질문')assert.match(source,/常见问题/);
    }
  } finally {w.close()}
});

test('server validations and run log messages have translations at the point of display',()=>{
  const {window:w}=new JSDOM('',{url:'http://localhost/',runScripts:'outside-only'});
  const errors=[
    '连接失败，请检查主机、端口、网络与 SSH 服务',
    '请填写 1–60 字的密码名称','请输入密码，不能包含换行或空字符',
    '名称已存在，请换一个容易区分的名称','名称不合法，请不要包含路径或特殊字符',
    '无法访问或执行操作：请检查权限、名称是否重复、共享是否变化；未授权访问共享外目录',
    'Dockerfile 不能为空，最多 256 KB；附加文本文件最多 100 个','互斥路径需为绝对路径',
    '验证码不正确，请检查验证器时间','不是受支持的加密笔记备份，或文件已损坏；原笔记未变',
    '分卷大小请填写如 10k、500m、3g（不含小数）','管理员口令至少 8 个字符，最多 512 字节',
    '访问密码至少8个字符，最多512字节','解压密码校验失败，请重新输入或选择其他常用密码',
    '请填写任务名称（最多 200 字节）','笔记已锁定，请重新解锁',
  ];
  const logs=[
    '打包已取消，保留已完成的结果','跳过：example.zip · 重名内容均已按规则跳过',
    '跳过：33.jpg · 文件实际为网址快捷方式，无法清理媒体元数据',
    '失败：example.mp4 · 清理后章节时间变化，保留原件',
    '失败：example.mp4 · 清理后轨道或章节数量变化，保留原件',
    '失败：example.mp4 · 清理后轨道参数变化，保留原件',
    '失败：example.mp4 · 清理后时长不符合预期，保留原件',
    '解压已取消，已完成的文件保留','PDF 生成已取消','清理已取消，未执行后续目录改名',
    '原压缩包已保留：存在跳过或未全部独立写出的内容',
  ];
  try{
    const ui=loadPresentation(w);
    for(const language of languages){
      ui.apply({language},false);
      const check=(source,display)=>{
        if(language==='zh-CN')return assert.equal(display,source);
        assert.notEqual(display,source,language+' '+source);
        if(!['zh-TW','ja'].includes(language))assert.doesNotMatch(display,/\p{Script=Han}/u);
      };
      for(const error of errors)check(error,ui.text(error));
      for(const message of logs){
        const line='12:00:00 '+message,display=ui.taskLog(line);
        assert(display.startsWith('12:00:00 '));
        if(message.includes('example.zip'))assert(display.includes('example.zip'));
        check(line,display);
      }
      const name='测试 · $& {name}';
      assert(ui.text('{name}（副本）',{name}).includes(name));
      assert(ui.text('恢复草稿：{title}',{title:name}).includes(name));
    }
  }finally{w.close()}
});

test('tooltips, validation and logs update in place and preserve user file names',async()=>{
  const {window:w}=createUI(18055,true,390,w=>loadPresentation(w));
  const $=id=>w.document.getElementById(id);
  const ui=w.hamsterPresentation;
  try {
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'tools ready');
    const buttons=[...$('nav').querySelectorAll('button[data-tool]')];
    assert.equal(buttons.length,12);
    const path='D:/个人/文件 · 取消任务.zip',reason='重名内容均已按规则跳过';
    const line='12:34:56 跳过：'+path+' · '+reason;
    const validation='请填写 1–60 字的密码名称';
    w.showMessage('扫描失败：{error}',true,{error:()=>ui.text(validation)});
    for(const language of languages){
      ui.apply({language},false);
      assert.equal($('toggleSidebar').getAttribute('aria-label'),$('toggleSidebar').title);
      assert($('message').textContent.includes(ui.text(validation)));
      assert(ui.taskLog(line).includes(path+' · '+ui.text(reason)));
      const validationFailure='清理后章节时间变化，保留原件';
      assert(ui.taskLog('失败：'+path+' · '+validationFailure).endsWith(path+' · '+ui.text(validationFailure)));
      assert(ui.taskLog(line).startsWith('12:34:56 '));
      if(!['zh-CN','zh-TW','ja'].includes(language)){
        for(const b of [...buttons,$('toggleSidebar')])assert(b.title&&!/[\u3400-\u9fff]/.test(b.title),language+' '+b.title);
        assert(!/[\u3400-\u9fff]/.test($('message').textContent));
      }
    }
    w.renderToolTasks([{Tool:'archive',Status:'ready',Total:17,Actionable:12,Conflicts:5}]);
    const archive=buttons.find(b=>b.dataset.tool==='archive');
    ui.apply({language:'en'},false);
    assert(archive.title.includes('Total 17, actionable 12, skipped 5'));
    ui.apply({language:'zh-CN'},false);
    assert(archive.title.includes('共 17 项，可执行 12 项，跳过 5 项'));
    assert.equal(ui.taskLog(line),line);
    await new Promise(resolve=>setImmediate(resolve));
  } finally {w.close()}
});

test('metadata cleanup localizes image, video and skipped shortcut rows together', async () => {
  const previous=structuredClone(toolboxSettings);
  const {window:w}=createUI(18056,true,1024,loadPresentation);
  const $=id=>w.document.getElementById(id);
  try {
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'toolbox ready');
    await w.selectTool('exif');
    const rows=[
      {Source:'E:/原图.jpg',Target:'E:/out/原图.jpg',Note:'图片元数据清理；原图保留'},
      {Source:'E:/保留.mp4',Target:'E:/out/保留.mp4',Note:'清理视频标签，保留内嵌封面，不重新编码'},
      {Source:'E:/移除.mp4',Target:'E:/out/移除.mp4',Note:'清理视频标签和内嵌封面，不重新编码'},
      {Source:'E:/33.jpg',Target:'',Conflict:'文件实际为网址快捷方式，无法清理媒体元数据'}
    ];
    w.renderItems(rows,rows.length,'ready');
    for(const language of languages) {
      w.hamsterPresentation.apply({language},false);
      const rendered=[...$('items').querySelectorAll('tr')];
      assert.equal(rendered.length,rows.length);
      rows.forEach(({Source,Note,Conflict},index)=>{
        const source=Note||Conflict;
        const detail=rendered[index].querySelector('.preview-result-detail').textContent;
        assert.equal(rendered[index].querySelector('code').textContent,Source);
        assert.equal(detail,language==='zh-CN'?source:w.hamsterLocaleCatalogs[language].get(source),language+' '+source);
        if(Conflict)assert.equal(rendered[index].querySelector('.video-command'),null);
      });
    }
  } finally {w.close();Object.assign(toolboxSettings,previous);}
});

test('composed archive previews and native command failures localize with parameters intact', async () => {
  const previous=structuredClone(toolboxSettings);
  const error='附加文件与打包标记需要临时准备，请使用页面顶部的完整 CLI 命令';
  const source='E:/用户目录/原文件.zip',target='E:/用户目录/F_002.7z.001';
  const command="& 'E:/工具/7z.exe' 'a' 'E:/用户目录/F_002.7z.001'";
  let fail=true;
  const {window:w}=createUI(18032,true,1024,w=>{
    loadPresentation(w);
    const fetch=w.fetch;
    w.fetch=(url,request)=>url==='/api/native-commands'?Promise.resolve(fail
      ?{ok:false,status:400,text:async()=>error}
      :reply([{Label:'7-Zip · 纯净打包（不含后续校验）',PowerShell:command}])):fetch(url,request);
  });
  const $=id=>w.document.getElementById(id);
  try {
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'toolbox ready');
    await w.selectTool('archive');
    const notes=[
      '每项独立打包 · 完成后校验 · 保留原资源 · 首卷 10k，后续每卷 3g · 加密并隐藏文件名 · 附加 3 个文件 · 加入本次打包标记',
      '每项独立打包 · 完成后校验 · 保留原资源 · 每卷 2g',
      '每项独立打包 · 完成后校验 · 保留原资源',
      '7-Zip 解压 · 重名文件自动改名 · 保留原压缩包 · 7 个文件 / 12.34MB',
      '7-Zip 解压 · 跳过重名文件 · 完整解压且无跳过后将原包及分卷移入回收站 · 7 个文件 / 大小解压时确认',
      '7-Zip 解压 · 覆盖同名文件 · 完整解压且无跳过后永久删除原包及分卷 · 7 个文件 / 12.34MB'
    ];
    w.renderItems(notes.map(Note=>({Source:source,Target:target,Note})),notes.length,'ready');
    const detail=w.videoCommandDetails({Source:source},'fixture');
    $('items').querySelector('td').append(detail);
    w.hamsterPresentation.apply({language:'en'},false);
    detail.open=true;
    await wait(()=>detail.querySelector('.hint').textContent.includes('Extra files and archive markers'),'translated command error');
    assert.equal(detail.querySelector('textarea').hidden,true);
    for(const language of languages){
      w.hamsterPresentation.apply({language},false);
      const descriptions=[...$('items').querySelectorAll('.preview-result-detail')].map(el=>el.textContent);
      assert.match(descriptions[0],/10k/);assert.match(descriptions[0],/3g/);assert.match(descriptions[0],/3/);
      assert.match(descriptions[1],/2g/);assert.match(descriptions[3],/12\.34MB/);
      assert.equal($('items').querySelector('code').textContent,source);
      if(language==='zh-CN')assert.deepEqual(descriptions,notes);
      if(['en','ko','de','fr','es'].includes(language)){
        assert(descriptions.every(text=>! /\p{Script=Han}/u.test(text)),language+': '+descriptions.join('\n'));
        assert(!/\p{Script=Han}/u.test(detail.querySelector('.hint').textContent));
      }
    }
    detail.open=false;
    await new Promise(resolve=>w.setTimeout(resolve,10));
    fail=false;
    w.hamsterPresentation.apply({language:'en'},false);
    detail.open=true;
    await wait(()=>!detail.querySelector('textarea').hidden,'retry command');
    assert.equal(detail.querySelector('textarea').value,command);
    assert.equal(detail.querySelector('option').textContent,'7-Zip · Create archive without subsequent verification');
    const conflict='压缩包已加密，请填写解压密码后重新扫描';
    w.renderItems([{Source:source,Target:target,Conflict:conflict}],1,'ready');
    const conflictRow=$('items').querySelector('tr');
    for(const language of languages){
      w.hamsterPresentation.apply({language},false);
      assert.equal(conflictRow.lastChild.className,'bad');
      assert.equal(conflictRow.querySelector('code').textContent,source);
      assert.equal(conflictRow.querySelector('.video-command'),null);
      if(language==='en'){
        assert.equal(conflictRow.querySelector('.terminal-status').textContent,'Skip');
        assert.equal(conflictRow.querySelector('.preview-result-detail').textContent,'This archive is encrypted. Enter the extraction password and scan again.');
      }
      if(!language.startsWith('zh'))assert(!conflictRow.querySelector('.preview-result-detail').textContent.includes('压缩包已加密'));
    }
  }finally{w.close();Object.assign(toolboxSettings,previous);}
});

test('password actions, picker paths and task badges translate after interactions', async () => {
  const previous=structuredClone(toolboxSettings);
  const secret='synthetic-secret';
  const path='E:/用户目录/附件.txt';
  let entries=[{ID:'fixture',Name:'我的密码'}];
  let schedulerPoll;
  const {window:w}=createUI(18030,true,390,w=>{
    loadPresentation(w);
    const fetch=w.fetch;
    w.fetch=(url,request)=>{
      if(url==='/api/passwords')return Promise.resolve(reply(entries));
      if(url==='/api/password-get')return Promise.resolve(reply({Password:secret}));
      if(url==='/api/password-delete'){entries=[];return Promise.resolve(reply({ok:true}));}
      if(url==='/api/browse')return Promise.resolve(reply({Path:'E:/用户目录',Parent:'E:/',Dirs:[],Files:[path]}));
      if(url==='/api/schedules')return Promise.resolve(reply({Active:2,Queued:3,Runs:[]}));
      return fetch(url,request);
    };
  });
  const $=id=>w.document.getElementById(id);
  try {
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'toolbox ready');
    w.hamsterPresentation.apply({language:'en'},false);
    await w.selectTool('archive');
    for(const language of languages){
      w.hamsterPresentation.apply({language},false);
      assert.match($('outputPathHint').textContent,/archives/,language);
    }
    w.hamsterPresentation.apply({language:'en'},false);
    $('toggleArchivePassword').click();
    assert.equal($('toggleArchivePassword').textContent,'Hide password');
    assert.equal($('toggleArchivePassword').getAttribute('aria-label'),'Hide archive password');
    await $('manageArchivePasswords').onclick();
    assert.equal($('passwordEditorTitle').textContent,'Add saved password');
    const row=$('passwordList').querySelector('.saved-password-row');
    assert.equal(row.querySelector('b').textContent,'我的密码');
    assert.deepEqual([...row.querySelectorAll('button')].map(b=>b.textContent),['Use','Edit','Delete']);
    await row.querySelectorAll('button')[1].onclick();
    $('togglePasswordValue').click();
    assert.equal($('passwordEditorTitle').textContent,'Edit saved password');
    assert.equal($('PasswordValue').value,secret);
    w.hamsterPresentation.apply({language:'ko'},false);
    assert.equal($('togglePasswordValue').textContent,'비밀번호 숨기기');
    assert.equal($('passwordEditorTitle').textContent,'저장된 비밀번호 편집');
    assert.equal($('PasswordName').value,'我的密码');
    assert.equal($('PasswordValue').value,secret);
    await row.querySelectorAll('button')[2].onclick();
    assert.match($('passwordList').textContent,/저장된 비밀번호가 없습니다/);
    $('closePasswordDialog').click();
    w.hamsterPresentation.apply({language:'en'},false);
    $('addArchiveExtra').click();
    await wait(()=>$('folderList').querySelector('.file-choice'),'picker files');
    assert.equal($('pickerTitle').textContent,'Select a file to add to each archive');
    assert.equal($('folderList').querySelector('.file-choice').textContent,'Select file · '+path);
    w.hamsterPresentation.apply({language:'fr'},false);
    assert.equal($('folderList').querySelector('.file-choice').textContent,'Choisir le fichier · '+path);
    $('folderList').querySelector('.file-choice').click();
    assert.equal($('ArchiveExtras').value,path);
    const interval=w.setInterval;
    Object.defineProperty(w.document,'hidden',{value:false,configurable:true});
    w.setInterval=callback=>{schedulerPoll=callback;return 0;};
    w.eval(fs.readFileSync('web/schedule-status.js','utf8'));
    w.setInterval=interval;
    await schedulerPoll();
    await wait(()=>$('openSchedules').querySelector('.schedule-badge'),'scheduler badge');
    assert.equal($('openSchedules').querySelector('.schedule-badge').textContent,' · 2 en cours · 3 en attente');
    w.hamsterPresentation.apply({language:'en'},false);
    assert.equal($('openSchedules').querySelector('.schedule-badge').textContent,' · 2 running · 3 queued');
  }finally{w.close();Object.assign(toolboxSettings,previous);}
});

test('extraction phases, ETA and counts follow language without changing progress', async () => {
  const previous=structuredClone(toolboxSettings);
  const {window:w}=createUI(18031,true,1024,w=>loadPresentation(w));
  const $=id=>w.document.getElementById(id);
  try {
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'toolbox ready');
    await w.selectTool('extract');
    const task={Status:'running',Operation:{Tool:'extract',Source:'E:/用户目录/中文.zip',Phase:'publish',ItemNumber:2,ItemTotal:3,Percent:60,PercentKnown:true,FilesDone:3,FilesTotal:5,Started:new Date(Date.now()-65000).toISOString(),PhaseStarted:new Date(Date.now()-10000).toISOString()}};
    w.hamsterPresentation.apply({language:'en'},false);
    w.renderExtractProgress(task,true);
    assert.equal($('extractProgressLabel').textContent,'Current archive · 2 / 3');
    assert.equal($('extractProgressSource').textContent,'中文.zip');
    assert.equal($('extractProgressPhase').textContent,'Writing output files');
    assert.match($('extractProgressDetail').textContent,/Elapsed 1m 5s · Processed 3 \/ 5 files · Estimated time left/);
    for(const language of languages){
      w.hamsterPresentation.apply({language},false);
      assert.equal($('extractProgressBar').value,60);
      assert.equal($('extractProgressSource').title,task.Operation.Source);
      assert.match($('extractProgressDetail').textContent,/3 \/ 5/);
      if(!language.startsWith('zh')&&language!=='ja')assert(!/[已用处理剩余]/.test($('extractProgressDetail').textContent));
    }
    task.Operation.PercentKnown=false;
    w.hamsterPresentation.apply({language:'en'},false);
    w.renderExtractProgress(task,true);
    assert.equal($('extractProgressPercent').textContent,'In progress');
    assert.equal($('extractProgressBar').getAttribute('aria-valuetext'),'Writing output files, progress unavailable');
  }finally{w.close();Object.assign(toolboxSettings,previous);}
});

test('dependency metadata and verification states follow the selected locale', async () => {
  const backend = fs.readFileSync('internal/toolbox/dependencies.go','utf8').split('func dependencyLocation')[0];
  const copy = [...backend.matchAll(/\b(?:Name|Purpose|Instructions)\s*(?::|=)\s*"([^"]+)"/g)]
    .map(match=>match[1]).filter(value=>/\p{Script=Han}/u.test(value));
  assert(copy.length>=20,'audits purposes and installation instructions for Windows and Unix');
  const program = 'E:/合成工具/magick.exe';
  const version = 'ImageMagick 7.1 fixture 版本';
  const imageMagick = {
    Key:'Magick',Name:'ImageMagick',Purpose:'处理图片',Path:program,Available:true,Message:'已找到',
    Instructions:copy.find(value=>value.startsWith('普通 Windows 电脑')),
    DownloadURL:'https://example.test/download',GuideURL:'https://example.test/install'
  };
  const font = {
    Key:'Font',Name:'中文字体',Purpose:'显示 PDF 目录的中文标题',Path:'',Available:false,Message:'字体文件不存在',
    Instructions:copy.find(value=>value.startsWith('通常会自动找到'))
  };
  let verification = '可用 · '+version;
  const originalSettings=structuredClone(toolboxSettings);
  const {window:w}=createUI(18029,true,1024,w=>{
    loadPresentation(w);
    const fetch=w.fetch;
    w.fetch=(url,request)=>{
      if(url!=='/api/dependencies')return fetch(url,request);
      const {Config,Verify}=JSON.parse(request.body);
      if(Config.Tool==='image')return Promise.resolve(reply([Verify?{
        ...imageMagick,Available:verification.startsWith('可用'),Message:verification
      }:imageMagick]));
      if(Config.Tool==='pdf')return Promise.resolve(reply([imageMagick,font]));
      return fetch(url,request);
    };
  });
  const $=id=>w.document.getElementById(id);
  try {
    for(const language of languages.slice(1)){
      const catalog=w.hamsterLocaleCatalogs[language];
      for(const source of copy) assert(catalog.get(source),language+': '+source);
    }
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'toolbox ready');
    const ui=w.hamsterPresentation;
    ui.apply({language:'en'},false);
    await w.selectTool('image');
    const card=$('dependency-help-Magick').closest('.dependency-card');
    const purpose=card.querySelector(':scope > p');
    const instructions=card.querySelector('.dependency-instructions');
    assert.equal(card.querySelector('b').textContent,'ImageMagick');
    assert.equal(purpose.textContent,'Process images');
    assert.match(instructions.textContent,/use the x64 installer/);
    assert.equal($('dependency-status-Magick').textContent,'Found');
    const checking=w.inspectDependencies(true);
    assert.equal($('checkDependencies').textContent,'Checking…');
    await checking;
    assert.equal($('checkDependencies').textContent,'Check for availability');
    assert.equal($('dependency-status-Magick').textContent,'Available · '+version);
    assert.equal($('Magick').value,program);
    ui.apply({language:'ko'},false);
    assert.equal(purpose.textContent,'이미지 처리');
    assert.equal($('dependency-status-Magick').textContent,'사용 가능 · '+version);
    verification='选中的文件不是 ImageMagick，请重新选择';
    await w.inspectDependencies(true);
    assert.match($('dependency-status-Magick').textContent,/ImageMagick이 아닙니다/);
    assert.equal($('dependency-help-Magick').open,true);
    assert.equal($('preview').disabled,true);
    await w.selectTool('pdf');
    assert.match($('dependencySummary').textContent,/중국어 글꼴/);
    ui.apply({language:'en'},false);
    assert.match($('dependencySummary').textContent,/Set up CJK font/);
    assert.equal($('dependency-status-Font').textContent,'Font file not found');
    assert.equal($('dependency-help-Font').closest('.dependency-card').querySelector('b').textContent,'CJK font');
  }finally{
    w.close();
    Object.assign(toolboxSettings,originalSettings);
  }
});

test('preview and run log controls localize after folding, fullscreen and language changes', async () => {
  const {window:w}=createUI(18026,true,1024,w=>{
    loadPresentation(w).apply({language:'en'});
    w.localStorage.setItem('hamster.terminal.fold.v1',JSON.stringify({previewSection:true}));
  });
  const $=id=>w.document.getElementById(id);
  try {
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'toolbox ready');
    const ui=w.hamsterPresentation;
    ui.apply({language:'en'},false);
    assert.equal($('previewCollapse').textContent,'Expand');
    assert.equal($('previewCollapse').title,'Expand processing preview');
    $('previewFullscreen').click();
    assert.equal($('previewCollapse').textContent,'Collapse');
    assert.equal($('previewFullscreen').textContent,'Exit full screen');
    assert.equal($('previewFullscreen').getAttribute('aria-label'),'Exit full-screen processing preview');
    assert.equal($('previewSection').getAttribute('aria-labelledby'),'previewSectionTitle');
    ui.apply({language:'ko'},false);
    assert.equal($('previewFullscreen').textContent,'전체 화면 나가기');
    assert.equal($('previewFullscreen').title,'전체 화면 나가기(Esc)');
    assert.equal($('previewSectionTitle').textContent.trim(),'처리 결과 미리보기');
    w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal($('previewCollapse').textContent,'펼치기');
    assert.equal($('previewFullscreen').textContent,'전체 화면');
    assert.equal($('previewSection').hasAttribute('aria-labelledby'),false);
    ui.apply({language:'en'},false);
    $('logsFullscreen').click();
    assert.equal($('logsFullscreen').getAttribute('aria-label'),'Exit full-screen run log');
    $('logsCollapse').click();
    assert.equal($('logsCollapse').textContent,'Expand');
    assert.equal($('logsCollapse').getAttribute('aria-expanded'),'false');
    assert.equal($('logsFullscreen').textContent,'Full screen');
    assert.equal($('logsFullscreen').title,'View run log in full screen (Esc to exit)');
    $('logsCollapse').click();
    $('followLogs').click();
    assert.equal($('followLogs').textContent,'Resume following');
    assert.equal($('followLogs').getAttribute('aria-pressed'),'false');
  }finally{w.close()}
});

test('running task history localizes the record and file statuses and preserves paths', async () => {
  const root='E:/演示资源';
  const file='未完成.mp4';
  const record={
    ID:'fixture-thumbnail',Tool:'thumbnail',Status:'running',Started:'2026-03-04T13:00:00Z',
    Config:{Root:root,Output:root+'/预览'},Independent:true,Done:1,Total:2,
    Result:{Success:1,Failed:0,Skipped:0},Logs:[]
  };
  const {window:w}=createUI(18027,true,1024,w=>{
    loadPresentation(w);
    const fetch=w.fetch;
    w.fetch=(url,request)=>{
      if(url==='/api/task-history')return Promise.resolve(reply({Records:[record],Keep:50}));
      if(url==='/api/task-history-detail')return Promise.resolve(reply({
        Record:record,Offset:0,Total:1,CanRetry:false,
        Items:[{Status:'pending',Item:{Source:root+'/'+file}}]
      }));
      return fetch(url,request);
    };
  });
  const $=id=>w.document.getElementById(id);
  try {
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'toolbox ready');
    const ui=w.hamsterPresentation;
    ui.apply({language:'en'},false);
    await $('openTaskHistory').onclick();
    assert.equal($('taskHistoryList').querySelector('b').textContent,'Video thumbnails · Running · 1/2');
    assert.equal($('taskHistoryHeading').textContent,'Video thumbnails · Running');
    assert.equal($('taskHistoryItems').querySelector('span').textContent,'Incomplete');
    assert.equal($('retryTaskHistory').textContent,'Rescan failed or incomplete files');
    assert.match($('taskHistoryDialog').querySelector('p.hint').textContent,/Remove sensitive information/);
    ui.apply({language:'ko'},false);
    assert.match($('taskHistoryHeading').textContent,/실행 중$/);
    assert.equal($('taskHistoryItems').querySelector('span').textContent,'미완료');
    assert.equal($('taskHistoryItems').querySelector('b').textContent,file);
    assert.equal($('taskHistoryRoot').textContent,root);
    assert.equal($('taskHistoryOutput').textContent,record.Config.Output);
    assert.equal($('retryTaskHistory').disabled,true);
  }finally{w.close()}
});

test('result comparisons and command help translate without changing paths or executable text', async () => {
  const source='E:/合成目录/原名称';
  const target=source+' [2P-3MB]';
  const command="& 'E:/测试工具.exe' --config '含空格 路径.json'";
  const {window:w}=createUI(18028,true,1024,w=>{
    loadPresentation(w);
    const fetch=w.fetch;
    w.fetch=(url,request)=>{
      if(url==='/api/cli-commands')return Promise.resolve(reply({
        Preview:command,Execute:command+' --execute',
        Notice:'PowerShell 命令。预览只扫描；执行命令会重新扫描，并按当前参数处理整个目录。保留工具箱的校验、回退与安全防护。命令不包含密码，请先在终端设置环境变量 TOOLBOX_ARCHIVE_PASSWORD。'
      }));
      if(url==='/api/native-commands')return Promise.resolve(reply([{Label:'ffprobe',PowerShell:command}]));
      return fetch(url,request);
    };
  });
  const $=id=>w.document.getElementById(id);
  try {
    await wait(()=>$('builtInReady').hidden===false&&!$('preview').disabled,'toolbox ready');
    const ui=w.hamsterPresentation;
    ui.apply({language:'en'},false);
    w.renderItems([{Source:source,Target:target,Note:'媒体数量 / 总大小'}],1,'ready');
    const row=$('items').querySelector('tr');
    const paths=row.querySelector('details');
    paths.open=true;
    assert.deepEqual([...row.querySelectorAll('.preview-name-label')].map(node=>node.textContent),['Original','After']);
    assert.equal(row.querySelector('.preview-result-detail').textContent,'Media count / total size');
    assert.equal(paths.querySelector('summary').textContent,'Full paths');
    assert.deepEqual([...paths.querySelectorAll('code')].map(node=>node.textContent),[source,target]);
    assert.equal(row.querySelector('mark').textContent,' [2P-3MB]');
    await $('showCLI').onclick();
    assert.match($('cliNotice').textContent,/^PowerShell command\. Preview scans the directory\./);
    assert.match($('cliNotice').textContent,/TOOLBOX_ARCHIVE_PASSWORD/);
    assert.equal($('cliCode').value,command);
    await $('copyCLI').onclick();
    assert.match($('cliMessage').textContent,/^Copied\./);
    $('cliAction').value='Execute';
    $('cliAction').onchange();
    assert.equal($('cliMessage').textContent,'');
    const details=w.videoCommandDetails({Source:source},'synthetic-plan');
    row.firstChild.append(details);
    details.open=true;
    await wait(()=>!details.querySelector('textarea').hidden,'native command ready');
    assert.equal(details.querySelector('summary').textContent,'View or copy the native command (advanced)');
    assert.match(details.querySelector('.hint').textContent,/This command uses the settings from the last scan/);
    assert.equal(details.querySelector('textarea').value,command);
    ui.apply({language:'fr'},false);
    assert.equal(paths.open,true);
    assert.equal(paths.querySelector('summary').textContent,'Chemins complets');
    assert.equal(row.querySelector('.preview-result-detail').textContent,'Nombre de médias / taille totale');
    assert.match($('cliNotice').textContent,/^Commande PowerShell\./);
    assert.equal($('cliCode').value,command+' --execute');
    assert.equal(details.querySelector('textarea').value,command);
  }finally{w.close()}
});

test('desktop shortcut rows and thumbnail cache feedback localize at runtime', async () => {
  let command,cacheAttempts=0;
  const fixture=setupExplorer(true,{
    globalFeedback:true,generalSettings:{UILanguage:'ko',ThumbnailCacheMB:0,TaskSound:false},
    prepare:loadPresentation,
    requestHook:({route})=>route==='cache-clear'?(++cacheAttempts===1
      ? reply({OK:true})
      : {ok:false,status:500,text:async()=> 'fixture cache error'}):null
  });
  const {w,d,$}=fixture;
  try{
    await wait(()=>d.body.dataset.fontScale&&d.documentElement.lang==='ko','settings loaded');
    w.hamsterDesktop={
      onChange(){},onCommand:handler=>{command=handler;},settings:async()=>({zoom:100})
    };
    w.eval(fs.readFileSync('web/desktop-experience.js','utf8'));
    await wait(()=>$('desktopExperienceSettings'),'desktop settings');
    const desktopPanel=$('desktopExperienceSettings');
    const originalValues=[...desktopPanel.querySelectorAll('input,select')].map(input=>[input.value,input.checked]);
    for(const language of languages){
      w.hamsterPresentation.apply({language},false);
      assert.deepEqual([...desktopPanel.querySelectorAll('input,select')].map(input=>[input.value,input.checked]),originalValues);
      const hint=desktopPanel.querySelector('small').textContent;
      if(language==='en'){
        assert.match(hint,/Workspace restore remembers pages, folders/);
        assert(!/\p{Script=Han}/u.test(desktopPanel.textContent),desktopPanel.textContent);
      }
      if(!language.startsWith('zh'))assert(!hint.includes('笔记仍需解锁'),language+': '+hint);
    }
    w.hamsterPresentation.apply({language:'ko'},false);
    command({action:'shortcuts'});
    const dialog=d.querySelector('.desktop-help[open]');
    const rows=[...dialog.querySelectorAll('tr')];
    assert.equal(rows.length,22);
    assert(rows.some(row=>row.cells[1].textContent==='Ctrl + Shift + S'));
    assert.equal(rows[0].cells[0].textContent,'화면 확대');
    assert(rows.some(row=>row.cells[1].textContent==='스페이스바 / J L'));
    assert(rows.some(row=>row.cells[1].textContent==='← ↑ / → ↓'));
    assert(rows.some(row=>row.cells[1].textContent==='Shift + ← →'));
    assert(rows.some(row=>row.cells[1].textContent==='Shift + ↑ ↓ / M / F'));
    assert(rows.some(row=>row.cells[1].textContent.includes('Ctrl + W')));
    assert(rows.some(row=>row.cells[1].textContent==='Ctrl + 1–8'));
    assert(rows.every(row=>/[가-힣]/.test(row.cells[0].textContent)),dialog.textContent);
    assert.equal(rows[3].cells[1].textContent,'Ctrl + F');
    dialog.close();
    $('openGeneralSettings').click();
    $('generalTabPerformance').click();
    const cacheHelp=$('ThumbnailCacheMB').closest('label').querySelector('small');
    assert.match(cacheHelp.textContent,/오래된 항목부터 자동으로 삭제합니다/);
    assert.match($('clearThumbnailCache').closest('.settings-row').textContent,/원본 파일과 동영상은 원래 위치에 그대로 남습니다/);
    assert.equal($('ThumbnailCacheMB').value,'0');
    await $('clearThumbnailCache').onclick();
    assert.equal($('generalSettingsStatus').textContent,'썸네일 캐시를 지웠습니다');
    w.hamsterPresentation.apply({language:'de'},false);
    assert.equal($('generalSettingsStatus').textContent,'Cache für Vorschaubilder geleert');
    assert.equal(rows[0].cells[0].textContent,'Vergrößern');
    assert.equal(rows[3].cells[1].textContent,'Ctrl + F');
    await $('clearThumbnailCache').onclick();
    assert.match($('generalSettingsStatus').textContent,/Cache konnte nicht geleert werden: fixture cache error/);
    $('closeGeneralSettings').click();
    $('openGeneralSettings').click();
    w.hamsterPresentation.apply({language:'ko'},false);
    assert.equal($('generalSettingsStatus').textContent,'');
    assert.equal(cacheAttempts,2);
  }finally{w.close()}
});

test('Notes editor lock, save status and timestamp description follow the current language', async () => {
  const fixture=setupNotes(true);
  const {w,$,data}=fixture;
  try{
    const ui=loadPresentation(w);
    ui.apply({language:'ko'});
    await unlockNotes(fixture);
    assert.equal($('saveStatus').textContent,'암호화하여 저장됨');
    assert.match($('lastSavedAt').title,/^마지막 저장: /);
    $('toggleNoteLock').click();
    await wait(()=>!$('toggleNoteLock').disabled&&$('markdown').readOnly,'note edit lock');
    assert.equal($('toggleNoteLock').textContent,'편집 잠금 해제');
    assert.match($('notice').textContent,/읽기와 내보내기는 계속 사용할 수 있습니다/);
    assert.equal($('saveStatus').textContent,'편집 잠김');
    assert(!$('exportMarkdown').disabled);
    ui.apply({language:'fr'},false);
    assert.equal($('toggleNoteLock').textContent,'Déverrouiller la modification');
    assert.equal($('saveStatus').textContent,'Modification verrouillée');
    $('toggleNoteLock').click();
    await wait(()=>!$('markdown').readOnly,'unlock editing');
    ui.apply({language:'ko'},false);
    data.savedAt='2026-03-04T13:00:00Z';
    inputNote(fixture,'markdown','literal 用户内容');
    assert.equal($('saveStatus').textContent,'저장 대기 중…');
    await $('save').onclick();
    await wait(()=>$('lastSavedAt').dateTime===data.savedAt.replace('Z','.000Z'),'saved timestamp');
    assert.equal($('saveStatus').textContent,'암호화하여 저장됨');
    assert.equal($('markdown').value,'literal 用户内容');
    $('lock').click();
    await wait(()=>$('workspace').hidden,'vault locked');
    ui.apply({language:'de'},false);
    assert.equal($('lastSavedAt').textContent,'');
  }finally{w.close()}
});

test('both media lists localize their titles and accessible labels without changing names or counts', async () => {
  const video={Name:'视频列表.mp4',Path:'E:\\demo\\视频列表.mp4',Kind:'video',Size:1024};
  const fixture=setupExplorer(true,{extraEntries:[video]});
  const {w,d,$}=fixture;
  try{
    const ui=loadPresentation(w);
    ui.apply({language:'ko'});
    await wait(()=>$('entries').children.length,'initial listing');
    await w.navigate('E:\\demo',{force:true});
    activateEntry(d.querySelector('[data-kind=image] .entry-open'));
    $('viewerQueueToggle').click();
    assert.equal($('viewerQueueTitle').textContent,'이미지 목록 · 2개');
    const first=$('viewerQueueItems').firstElementChild;
    assert.equal(first.getAttribute('aria-label'),'演示.jpg 보기');
    ui.apply({language:'en'},false);
    assert.equal($('viewerQueueTitle').textContent,'Images · 2 items');
    assert.equal($('viewerQueueItems').firstElementChild,first);
    $('viewerClose').click();
    ui.apply({language:'ko'},false);
    activateEntry(d.querySelector('[data-kind=video] .entry-open'));
    if($('viewerQueue').hidden)$('viewerQueueToggle').click();
    assert.equal($('viewerQueueTitle').textContent,'동영상 목록 · 1개');
    assert.equal($('viewerQueueItems').firstElementChild.getAttribute('aria-label'),video.Name+' 보기');
    assert.equal($('viewerCounter').textContent,'1 / 1');
    ui.apply({language:'ja'},false);
    assert.equal($('viewerQueueTitle').textContent,'動画一覧 · 1 件');
    assert.equal($('viewerTitle').textContent,video.Name);
  }finally{w.close()}
});

test('marked page text and accessibility labels have entries in every supported language', () => {
  const pages=['index','explorer','schedules','docker','notes','servers','shared-settings','remote-login'];
  const authored=new Set();
  for(const page of pages){
    const {window:w}=new JSDOM(fs.readFileSync('web/'+page+'.html','utf8'));
    for(const element of w.document.querySelectorAll('[data-ui-copy]')){
      for(const child of element.childNodes){
        if(child.nodeType===w.Node.TEXT_NODE)authored.add(child.nodeValue.trim());
      }
      for(const name of ['alt','aria-label','placeholder','title'])authored.add(element.getAttribute('data-ui-'+name));
    }
    w.close();
  }
  const {window:w}=new JSDOM('',{url:'http://localhost',runScripts:'outside-only'});
  try{
    const ui=loadPresentation(w);
    for(const language of languages.slice(1)){
      ui.apply({language},false);
      for(const source of authored){
        if(!source||!/\p{Script=Han}/u.test(source))continue;
        if(language==='en'){
          assert.notEqual(ui.text(source),source,`${language}: ${source}`);
          continue;
        }
        const catalog=w.hamsterLocaleCatalogs[language];
        const section=source.endsWith(' · 仓鼠工具箱')?source.slice(0,-' · 仓鼠工具箱'.length):null;
        assert(catalog.has(source)||section&&catalog.has(section),`${language}: ${source}`);
      }
    }
  }finally{w.close()}
});

test('remote session and sign-in feedback follow the selected language', async () => {
  const {window:w}=new JSDOM(fs.readFileSync('web/remote-login.html','utf8'),{
    url:'http://localhost/admin/?reason=expired',runScripts:'outside-only'
  });
  const $=id=>w.document.getElementById(id);
  try{
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
    w.fetch=async url=>{
      assert.equal(url,'/admin/login');
      return {ok:false,status:401,text:async()=> '管理员口令不正确\n'};
    };
    const ui=loadPresentation(w);
    ui.apply({language:'fr'});
    w.eval(fs.readFileSync('web/remote-login.js','utf8'));
    w.eval(fs.readFileSync('web/remote-workspace.js','utf8'));
    assert.equal($('remoteSessionMenu').querySelector('summary').textContent,'Session distante');
    assert.equal(w.document.querySelector('img').alt,'Hamster Toolbox');
    $('adminPassword').value='fixture-only';
    await $('adminLogin').onclick();
    assert.equal($('adminError').textContent,'Phrase secrète administrateur incorrecte');
    w.toolboxRemoteSessionExpired();
    ui.apply({language:'de'});
    assert.equal($('remoteExpiredTitle').textContent,'Administratorsitzung abgelaufen');
    assert.equal($('adminError').textContent,'Das Administratorpasswort ist falsch');
    assert.equal($('adminPassword').value,'fixture-only');
    assert.equal($('remoteSessionExpired').querySelector('a').getAttribute('href'),'/admin/?reason=expired');
  }finally{w.close()}
});

test('hover preview labels and failures follow language while preserving media behavior', async () => {
  let fail=false;
  const item={Name:'用户文件.mp4',Path:'E:\\demo\\用户文件.mp4',Kind:'video'};
  const fixture=setupExplorer(true,{
    extraEntries:[item],
    hoverHook:()=>fail?{ok:false,status:503,text:async()=>''}:{ok:true,blob:async()=>new fixture.w.Blob(['synthetic clip'])}
  });
  const {w,d,$}=fixture;
  try{
    const ui=loadPresentation(w);
    ui.apply({language:'en'},false);
    Object.defineProperty(d,'hidden',{value:false,configurable:true});
    await wait(()=>$('entries').children.length,'Explorer ready');
    if(!$('go').hidden){$('location').value='E:\\demo';$('go').click();await wait(()=>!$('newFolder').disabled,'folder ready');}
    const card=[...$('entries').children].find(card=>card.textContent.includes(item.Name));
    const open=card.querySelector('.entry-open');
    const hover=()=>open.dispatchEvent(new w.MouseEvent('mouseenter'));
    hover();
    assert.equal(card.querySelector('.hover-preview-label').textContent,'Preparing preview…');
    ui.apply({language:'ko'},false);
    assert.equal(card.querySelector('.hover-preview-label').textContent,'미리보기 준비 중…');
    await wait(()=>card.querySelector('.hover-preview')?.src.startsWith('blob:'),'hover clip');
    const media=card.querySelector('.hover-preview');
    assert(media.muted&&media.loop&&media.playsInline);
    assert.equal(card.querySelector('.hover-preview-label').textContent,'미리보기 불러오는 중…');
    media.dispatchEvent(new w.Event('playing'));
    ui.apply({language:'en'},false);
    assert.equal(card.querySelector('.hover-preview-label').textContent,'Muted preview');
    assert(open.title.includes(item.Name));
    assert(!/选择|双击打开/.test(open.title));
    open.dispatchEvent(new w.MouseEvent('mouseleave'));
    assert(!media.hasAttribute('src'));
    fail=true;hover();
    await wait(()=>card.querySelector('.hover-preview-error'),'hover failure');
    const badge=card.querySelector('.hover-preview-error');
    assert.equal(badge.textContent,'Preview failed. Click to play.');
    assert.equal(badge.title,'Could not load preview, HTTP 503');
    for(const language of languages){
      ui.apply({language},false);
      assert(badge.title.includes('503'));
      assert($('notice').textContent.includes('503'));
      assert(card.textContent.includes(item.Name));
      assert(!card.querySelector('.hover-preview'));
      if(['en','ko','de','fr','es'].includes(language))assert(!/\p{Script=Han}/u.test(badge.textContent+badge.title+$('notice').textContent));
    }
    ui.apply({language:'en'},false);
    await $('hoverPreview').onclick();
    assert.equal($('hoverPreview').textContent,'Hover preview off');
    assert.equal($('hoverPreview').getAttribute('aria-pressed'),'false');
  }finally{w.close()}
});

test('floating media controls translate in place without changing the file, pin state or mute state', async () => {
  const fixture=setupExplorer(true);
  const {w,d}=fixture;
  try{
    const ui=loadPresentation(w);
    ui.apply({language:'de'});
    await wait(()=>fixture.$('entries').children.length,'Explorer ready');
    const item={Name:'关闭悬浮窗口.mp4',Path:'E:\\demo\\关闭悬浮窗口.mp4',Kind:'video',Size:1024};
    const {node,media}=w.openFloatingMedia(item);
    const close=node.querySelector('.floating-close');
    assert.equal(close.getAttribute('aria-label'),'Schwebendes Fenster schließen');
    const pin=node.querySelector('[aria-pressed=false]');
    pin.click();
    const source=media.src;
    media.muted=true;
    ui.apply({language:'ja'});
    assert.equal(close.getAttribute('aria-label'),'フローティングウィンドウを閉じる');
    assert.equal(node.querySelector('strong').textContent,item.Name);
    assert.equal(pin.getAttribute('aria-pressed'),'true');
    assert.equal(media.muted,true);
    assert.equal(media.src,source);
    assert.equal(d.querySelector('.floating-count').textContent,'フローティングウィンドウ：1');
    w.HTMLMediaElement.prototype.play=()=>Promise.reject(new w.DOMException('synthetic autoplay block','NotAllowedError'));
    const blocked=w.openFloatingMedia({...item,Name:'自动播放.mp4'});
    await wait(()=>blocked.node.querySelector('.floating-video-help').textContent.includes('自動再生'),'autoplay feedback');
    for(const language of languages){
      ui.apply({language},false);
      const help=blocked.node.querySelector('.floating-video-help').textContent;
      if(['en','ko','de','fr','es'].includes(language))assert(!/\p{Script=Han}/u.test(help),language+': '+help);
      assert.equal(blocked.node.querySelector('strong').textContent,'自动播放.mp4');
    }
  }finally{w.close()}
});

test('native player translates its status and control labels while keeping track values and file names', async () => {
  const session={
    ID:'native-fixture',Name:'静音.mp4',Path:'E:\\demo\\静音.mp4',Kind:'video',Connected:true,Paused:true,
    Decoder:'d3d11va',Codec:'h264',Width:640,Height:480,Volume:50,Duration:90,Time:12,
    DropMetricsKnown:true,DroppedFrames:3,Tracks:[
      {id:7,type:'audio',title:'继续',lang:'jpn',codec:'aac',selected:true},
      {id:9,type:'audio'}
    ]
  };
  const fixture=setupExplorer(true,{nativePlayerHook:()=>reply({Available:true,Sessions:[session]})});
  const {w,$}=fixture;
  try{
    const ui=loadPresentation(w);
    ui.apply({language:'de'});
    await wait(()=>$('nativePlayerSessions').querySelector('[data-id]'),'native player state');
    const row=$('nativePlayerSessions').querySelector('[data-id]');
    const details=row.querySelector('.native-player-decoder');
    const track=row.querySelector('[data-native-media=audio-track]');
    assert.match($('nativePlayerStatus').textContent,/mpv ist bereit/);
    assert.match(details.textContent,/Hardwaredecodierung · d3d11va · h264 · Fenster 640×480/);
    assert.equal(row.querySelector('[data-action=resume]').textContent,'Fortsetzen');
    assert.equal(track.value,'7');
    ui.apply({language:'ja'});
    assert.equal(row.querySelector('strong').textContent,'静音.mp4');
    assert.equal(track.options[1].textContent,'继续 · jpn · aac');
    assert.equal(track.options[2].textContent,'トラック 9');
    assert.equal(track.value,'7');
    assert.equal(track.getAttribute('aria-label'),'静音.mp4 · 音声トラック');
    assert.equal(row.querySelector('[data-action=resume]').textContent,'再開');
    assert.match(row.querySelector('.native-media-metrics').textContent,/デコード時のドロップ：3/);
  }finally{w.close()}
});

test('task results keep counts and diagnostics across all supported languages', async () => {
  const initial=toolboxSettings.TaskSound;
  toolboxSettings.TaskSound=false;
  setState({Status:'idle',Items:[],Logs:[]});
  const {window:w}=createUI(18025,true,1024,w=>loadPresentation(w));
  const $=id=>w.document.getElementById(id);
  try{
    await wait(()=>w.document.body.dataset.fontScale&&!$('preview').disabled,'Toolbox ready');
    await w.poll();
    const diagnostic='fixture [任务数据]';
    setState({PlanID:'locale-task-result',Tool:'image',Status:'finished',Result:{Success:2,Failed:3,Skipped:5},Logs:[],Items:[],Error:diagnostic});
    await w.poll();
    assert($('taskResultDialog').open);
    const source='成功 {success} 项 · 跳过 {skipped} 项 · 失败 {failed} 项';
    const summaries=new Set();
    for(const language of languages){
      w.hamsterPresentation.apply({language},false);
      const [summary,followup,error]=$('taskResultMessage').querySelectorAll('span');
      if(language!=='zh-CN')assert(w.hamsterLocaleCatalogs[language].has(source),language);
      assert.deepEqual(summary.textContent.match(/\d+/g).sort(),['2','3','5']);
      assert.equal(error.textContent,diagnostic);
      assert(followup.textContent);
      summaries.add(summary.textContent);
    }
    assert.equal(summaries.size,languages.length);
  }finally{
    w.close();
    if(initial===undefined)delete toolboxSettings.TaskSound;
    else toolboxSettings.TaskSound=initial;
    setState({Status:'idle',Items:[],Logs:[]});
  }
});

test('runtime file labels stay localized and pinned names remain literal', async () => {
  const explorer = setupExplorer(true, {
    globalFeedback:true,
    systemFavorites:[
      {Name:'桌面', Path:'E:\\desktop', Kind:'computer', BuiltIn:true},
      {Name:'桌面', Path:'E:\\pinned-by-user', Kind:'folder'}
    ],
    requestHook:({route}) => route === 'windows-locations'
      ? reply({WSL:[{Name:'Ubuntu-22.04', Path:'\\\\wsl$\\Ubuntu-22.04', Kind:'terminal'}], Mapped:[], Saved:[]})
      : undefined,

  });
  const {$, d, w, dom} = explorer;
  try {
    const ui = loadPresentation(w);
    await wait(() => $('systemFavorites').children.length === 2 && d.querySelector('.explorer-network-empty'), 'runtime labels');
    $('location').value = 'E:\\demo';
    $('go').click();
    await wait(() => d.querySelector('[data-kind=image] .entry-open'), 'image fixture');
    d.querySelector('[data-kind=image] .entry-open').dispatchEvent(new w.MouseEvent('contextmenu', {bubbles:true, cancelable:true}));
    const items = () => Array.from($('contextMenu').querySelectorAll('[role=menuitem]'), b => b.textContent);

    const expected = ['桌面', '桌面', 'Desktop', 'デスクトップ', '바탕 화면', 'Desktop', 'Bureau', 'Escritorio'];
    for (const [index, language] of languages.entries()) {
      ui.apply({language});
      assert.equal($('systemFavorites').firstElementChild.textContent, expected[index], language);
      assert.equal($('systemFavorites').lastElementChild.textContent, '桌面', language);
      assert.equal($('explorerWSLList').querySelector('.explorer-place-open').textContent, 'Ubuntu-22.04');
      assert(items().includes(ui.text('按默认方式打开')), language);
    }
    ui.apply({language:'en'});
    assert.match(d.querySelector('.explorer-network-empty').textContent, /SFTP.*WebDAV.*FTP/);
    assert(!$('openVersionInfo'));


    assert(items().includes('Copy full path'));
    assert.match($('summary').textContent, /^Items: \d+/);
    assert.equal($('contextMenu').querySelector('button[title="Cut (Ctrl+X)"]').textContent, 'Cut');
    assert.equal($('search').placeholder, 'Search this folder');
    $('searchRecursive').checked = true;
    $('searchRecursive').dispatchEvent(new w.Event('change'));
    assert.equal($('search').placeholder, 'Search subfolders too');
    assert.equal($('searchRecursive').getAttribute('aria-label'), 'Include subfolders in search');
    ui.apply({language:'de'});
    assert.equal($('search').placeholder, 'Auch Unterordner durchsuchen');
    ui.apply({language:'zh-CN'});
    assert.equal($('search').placeholder, '搜索含子目录');

    assert(items().includes('复制完整路径'));
    assert.match($('summary').textContent, /^\d+ 项/);
    assert.deepEqual(explorer.errors, []);
  } finally {
    dom.window.close();
  }
});

test('Notes gate translates the response state after load and a language change', async () => {
  const {$, w, dom} = setupNotes(true);
  try {
    const ui = loadPresentation(w);
    await wait(() => $('gateTitle').textContent === '解锁私密笔记', 'existing vault');
    ui.apply({language:'en'});
    assert.equal($('gateTitle').textContent, 'Unlock private notes');
    assert.equal($('gateHelp').textContent, 'Enter your master password to open your local notes.');
    ui.apply({language:'ja'});
    assert.equal($('gateTitle').textContent, 'プライベートノートのロックを解除');
    ui.apply({language:'zh-CN'});
    assert.equal($('gateHelp').textContent, '输入主密码，继续查看本地笔记。');
  } finally {
    dom.window.close();
  }
});

test('Explorer headers, open column menu, size controls and preview help follow the current language', async () => {
  const {w,d,$,dom}=setupExplorer(true,{globalFeedback:true,directorySizeHook:()=>reply({Size:32,Files:2,Directories:1,Skipped:0,Complete:true})});
  try {
    const ui=loadPresentation(w);
    await wait(()=>$('entries').children.length,'Explorer initial entries');
    $('location').value='E:\\demo';
    $('go').click();
    await wait(()=>d.querySelector('.entry[data-kind=image]'),'image fixture');
    ui.apply({language:'en'});
    d.querySelector('.layout-shortcut[data-layout=list]').click();
    $('listColumnsButton').click();
    const menu=$('listColumnsMenu'),size=$('listHeader').querySelector('[data-list-column=size]');
    assert.match(menu.textContent,/Duration.*Date modified.*Reset columns/);
    assert.equal(size.textContent.replace(/[↑↓]/g,''),'Size');
    const calculate=d.querySelector('.entry-size');
    assert.equal(calculate.textContent,'Calculate');
    calculate.click();
    await wait(()=>calculate.textContent==='32 B','directory size');
    assert.match(calculate.title,/2 files, 1 subfolders/);
    ui.apply({language:'fr'});
    assert.match(menu.textContent,/Durée.*Date de modification.*Réinitialiser les colonnes/);
    assert.equal(size.textContent.replace(/[↑↓]/g,''),'Taille');
    assert.match(calculate.title,/2 fichiers/);
    $('listColumnsButton').click();
    activateEntry(d.querySelector('[data-kind=image] .entry-open'));
    await wait(()=>$('viewer').open,'image preview');
    assert.match($('viewerHint').textContent,/Molette ou pincement/);
    ui.apply({language:'en'});
    assert.match($('viewerHint').textContent,/Scroll or pinch to zoom/);
    $('imagePreviewMode').value='continuous';
    $('imagePreviewMode').dispatchEvent(new w.Event('change'));
    assert.match($('viewerHint').textContent,/Adjacent images appear side by side/);
    assert.equal($('viewerTitle').textContent,'演示.jpg');

    w.hamsterDesktop={mediaSettings:async()=>({remember:false,focusAudio:false}),onCommand:()=>{}};
    w.eval(fs.readFileSync('web/desktop-media.js','utf8'));
    await wait(()=>$('desktopMediaSettings'),'desktop media controls');
    assert.match($('desktopMediaSettings').textContent,/Images and videos open in a separate preview window by default/);
    ui.apply({language:'ja'});
    assert.match($('desktopMediaSettings').textContent,/画像と動画は既定で別のプレビューウィンドウで開きます/);
  } finally {
    dom.window.close();
  }
});

test('Docker settings translate generated labels and keep registry names and confirmation payloads', async () => {
  const registry = {ID:'fixture', Name:'团队仓库', Server:'registry.example.test', Username:'tester'};
  const daemonFile = 'E:\\测试\\daemon.json';
  const fixture = setupDocker({local:true}, q => ({
    hosts:{Hosts:[{ID:'local', Name:'本机 Docker', Kind:'local'}], Connected:{local:true}},
    preferences:{DefaultBind:'127.0.0.1', DefaultRestart:'unless-stopped', LogMaxMB:20, LogFiles:3},
    registries:[registry],
    'engine-settings':{
      Settings:{LogMaxMB:20, LogFiles:3}, File:daemonFile, Desktop:true,
      Notice:'引擎暂不可用，仍可恢复配置后重启。'
    }
  })[q.Action], true);
  const {$, w, dom, clickPage, calls} = fixture;
  try {
    const ui = loadPresentation(w);
    ui.apply({language:'en'});
    await waitDocker(() => $('hostSelect').value === 'local', 'Docker hosts');
    clickPage('settings');
    await waitDocker(() => $('engineMirrors'), 'engine settings');
    const panel = $('workbenchContent');
    assert.match(panel.textContent, /Defaults for new apps/);
    assert.match(panel.textContent, /Engine settings/);
    assert(panel.textContent.includes(daemonFile));
    assert(panel.textContent.includes(registry.Name));
    assert.equal($('hostSelect').options[0].textContent, 'Local Docker');
    ui.apply({language:'de'});
    assert.match(panel.textContent, /Engine-Einstellungen/);
    assert(panel.textContent.includes(daemonFile));
    assert(panel.textContent.includes(registry.Name));
    ui.apply({language:'en'});
    Array.from(panel.querySelectorAll('button')).find(button => button.textContent === 'Restart engine').click();
    await waitDocker(() => $('confirmDialog').open, 'confirmation dialog');
    assert.equal($('confirmWord').textContent, 'Restart Docker');
    $('confirmInput').value = 'Restart Docker';
    $('confirmInput').dispatchEvent(new w.Event('input'));
    $('confirmAccept').click();
    await waitDocker(() => calls.some(q => q.Action === 'engine-restart' && q.Confirm === '重启 Docker'), 'restart request');
  } finally {
    dom.window.close();
  }
});

test('installed Docker apps translate status, guidance and confirmation while action rules use state', async () => {
  const project={ID:'uptime-fixture',Name:'我的监控',Version:'v1',ApplicationID:'uptime-kuma',Application:{Version:'2'}};
  const app={Project:project,Name:'Uptime Kuma',Running:1,Total:1,State:'running',Access:'127.0.0.1:3001',
    URL:'http://127.0.0.1:3001/',Endpoints:['0.0.0.0:3001/tcp'],Instructions:'首次打开创建管理员，再添加需要监控的网站或服务。'};
  let rows=[app,{...app,Project:{...project,ID:'empty-fixture',Name:'Empty app'},Running:0,Total:0,State:'not-created',
    Access:'尚未确认运行中的应用访问端口，请查看容器状态和实际端口映射',URL:'',Endpoints:[]}];
  const {w,$,dom,calls,clickPage,submit}=setupDocker({local:true},q=>{
    if(q.Action==='apps-list')return rows;
    if(q.Action==='app-catalog')return [];
  },true);
  try {
    const ui=loadPresentation(w);
    ui.apply({language:'en'});
    await waitDocker(()=>$('hostSelect').value==='local','Docker hosts');
    clickPage('apps');
    await waitDocker(()=>$('workbenchContent').querySelectorAll('article').length===2,'installed apps');
    const [running,empty]=$('workbenchContent').querySelectorAll('article');
    const button=(card,label)=>Array.from(card.querySelectorAll('button')).find(b=>b.textContent===label);
    assert.equal(running.querySelector('h2').textContent,project.Name);
    assert.equal(running.querySelector('code').textContent,'127.0.0.1:3001');
    assert.equal(running.querySelector('a').textContent,'Open app ↗');
    assert.match(running.textContent,/Containers 1\/1.*Create an administrator account.*Published ports: 0\.0\.0\.0:3001\/tcp/);
    assert.match(empty.textContent,/Configuration only.*The app’s published port could not be confirmed/);
    assert(button(running,'Start').disabled);
    assert(button(empty,'Remove containers only').disabled);
    assert(!button(empty,'Remove configuration').disabled);
    ui.apply({language:'de'});
    assert.match(running.textContent,/Beim ersten Aufruf|beim ersten Aufruf/);
    assert(button(empty,'Nur Container entfernen').disabled);
    ui.apply({language:'en'});
    button(running,'Uninstall app').click();
    await waitDocker(()=>$('confirmDialog').open,'uninstall confirmation');
    assert.equal($('confirmWord').textContent,'Uninstall app');
    $('confirmInput').value='Uninstall app';
    submit('confirmForm');
    await waitDocker(()=>calls.some(q=>q.Action==='app-uninstall'&&q.Confirm==='卸载应用'),'canonical confirmation');

    rows=[{...app,State:'uninstalling',Operation:{ID:'removal',Status:'running'}}];
    w.hamsterDockerWorkbench.jobsChanged();
    await waitDocker(()=>$('workbenchContent').textContent.includes('Uninstalling'),'app busy state');
    const busy=$('workbenchContent').querySelector('article');
    assert(!button(busy,'View job progress').disabled);
    assert(button(busy,'Uninstall app').disabled);
  } finally {
    dom.window.close();
  }
});

test('all built-in script templates include descriptions, effects and field labels in every locale', () => {
  const notes = setupNotes(false);
  try {
    const ui = loadPresentation(notes.w);
    const source = fs.readFileSync('cmd/hamster-toolbox/schedules_library.go', 'utf8').split('func libraryExistingPath')[0];
    const messages = [...new Set(Array.from(source.matchAll(/(?:Name|Category|Description|Effect|Label|Placeholder): "([^"]+)"/g), match => match[1]))]
      .filter(message => /[\u3400-\u9fff]/.test(message));
    assert(messages.length >= 45);
    for (const language of languages.slice(1)) {
      const catalog = notes.w.hamsterLocaleCatalogs[language];
      for (const message of messages) assert(catalog.has(message), `${language}: ${message}`);
      ui.apply({language});
      assert.match(ui.text('共 {count} 个模板，按当前系统生成 PowerShell 或 sh 脚本；网络请求直接使用内置请求功能。',{count:13}), /13/);
    }
  } finally {
    notes.dom.window.close();
  }
});

test('scheduled run previews translate weekdays without changing the server time or form values', async () => {
  const {window:w}=new JSDOM(fs.readFileSync('web/schedules.html','utf8'),{
    url:'http://localhost/schedules.html?session=test',runScripts:'outside-only',pretendToBeVisual:true
  });
  const $=id=>w.document.getElementById(id),calls=[];
  try{
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
    w.fetch=async(_,request)=>{
      const call=JSON.parse(request.body);
      calls.push(call);
      return reply(call.Action==='preview'
        ? {Times:['2026-12-14（周一）09:00:00'],Now:'2026-12-13 23:00:00',Timezone:'CST UTC+08:00'}
        : {Jobs:[],Runs:[],Platform:'windows'});
    };
    const ui=loadPresentation(w);
    ui.apply({language:'en'});
    w.eval(fs.readFileSync('web/schedules.js','utf8'));
    $('create').click();
    await wait(()=>$('scheduleTimes').children.length===1,'schedule preview');
    assert.equal($('save').textContent,'Save task');
    assert.equal($('period').selectedOptions[0].textContent,'Daily');
    assert.equal($('scheduleTimes').textContent,'2026-12-14 (Mon) 09:00:00');
    assert.match($('schedulePreviewHint').textContent,/2026-12-13 23:00:00 \(CST UTC\+08:00\)/);
    ui.apply({language:'ja'});
    assert.equal($('scheduleTimes').textContent,'2026-12-14（月）09:00:00');
    assert.equal($('period').value,'day');
    assert.equal($('hour').value,'9');
    assert.equal(calls.filter(call=>call.Action==='preview').length,1);
  }finally{w.close()}
});

test('Korean schedules translate task state and confirmation while preserving names', async () => {
  const {window:w}=new JSDOM(fs.readFileSync('web/schedules.html','utf8'),{
    url:'http://localhost/schedules.html?session=test',runScripts:'outside-only',pretendToBeVisual:true
  });
  const $=id=>w.document.getElementById(id),calls=[];
  const name='测试 작업 [https://example.test/?a=1&b=2]';
  try{
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
    w.HTMLDialogElement.prototype.close=function(value){this.returnValue=value;this.open=false;this.dispatchEvent(new w.Event('close'))};
    w.fetch=async(_,request)=>{
      const call=JSON.parse(request.body);
      calls.push(call);
      return reply({Jobs:[{ID:'test-http',Name:name,Kind:'http',Method:'GET',Enabled:true}],Runs:[],Platform:'windows'});
    };
    loadPresentation(w).apply({language:'ko'});
    w.eval(fs.readFileSync('web/schedules.js','utf8'));
    const row=()=>w.document.querySelector('#jobs tr[data-job-id]');
    await wait(row,'task list');
    assert.match(row().textContent,/GET 요청.*활성화됨/);
    assert.equal($('taskPageInfo').textContent,'총 1개 중 1~1개 표시');
    assert.equal($('runPageInfo').textContent,'총 0개');
    const select=row().querySelector('input');
    select.click();
    assert.equal($('selectedCount').textContent,'1개 선택됨');
    [...row().querySelectorAll('button')].find(button=>button.textContent.trim()==='실행').click();
    assert.match($('scheduleConfirmDialog').textContent,/이 작업을 지금 실행할까요/);
    assert.equal($('acceptScheduleConfirm').textContent.trim(),'실행 확인');
    assert.equal($('scheduleConfirmItems').textContent,name);
    $('cancelScheduleConfirm').click();
    assert(!$('scheduleConfirmDialog').open);
    await new Promise(resolve=>setImmediate(resolve));
    assert(!calls.some(call=>call.Action==='run'));
    w.hamsterPresentation.apply({language:'fr'});
    assert.equal($('taskPageInfo').textContent,'Affichage de 1 à 1 sur 1');
    assert.equal($('selectedCount').textContent,'Sélection : 1');
    const selectedInput=row().querySelector('input');
    assert.equal(selectedInput.getAttribute('aria-label'),'Sélectionner la tâche '+name);
    assert(selectedInput.checked);
  }finally{w.close()}
});

test('bundled Docker app descriptions and setup instructions have all supported translations', () => {
  const {Apps:apps}=JSON.parse(fs.readFileSync('catalog/docker-apps.json','utf8'));
  const {window:w}=new JSDOM('',{runScripts:'outside-only'});
  try{
    w.eval(catalogs);
    const fields=['Description','FirstSteps'];
    for(const language of languages.slice(1)){
      const translations=w.hamsterLocaleCatalogs[language];
      for(const app of apps){
        for(const field of fields){
          const source=app[field];
          if(/[\u3400-\u9fff]/.test(source))assert(translations.get(source),`${language}: ${app.ID} ${field}`);
        }
      }
    }
  }finally{w.close()}
});

test('Notes backup details localize in place and preserve the directory and pending form fields', async () => {
  const fixture=setupNotes(true);
  const {$,w}=fixture;
  try{
    const location='E:\\笔记\\备份';
    const fetch=w.fetch;
    w.fetch=(url,options)=>url.endsWith('/backup-status')
      ? Promise.resolve(reply({Settings:{Enabled:true,IntervalMinutes:30,Keep:10},Count:3,Directory:location,LastBackup:'2026-12-12T05:25:52Z'}))
      : fetch(url,options);
    const ui=loadPresentation(w);
    ui.apply({language:'en'});
    await unlockNotes(fixture);
    $('security').click();
    await wait(()=>$('backupStatus').textContent.includes(location),'backup metadata');
    assert.match($('autoLockHelp').textContent,/Unlock again/);
    assert.match($('backupStatus').textContent,/Last backup: .* · 3 copies/);
    $('autoBackupKeep').value='11';
    ui.apply({language:'fr'});
    assert.match($('backupStatus').textContent,/Dernière sauvegarde/);
    assert($('backupStatus').textContent.includes(location));
    assert.equal($('autoBackupKeep').value,'11');
  }finally{w.close()}
});

test('Docker resource details and mobile column labels update without relabeling user input', async () => {
  const project='我的项目',volume='我的数据',name='我的容器';
  const {w,d,$,clickPage,calls}=setupDocker({local:true},q=>{
    if(q.Action==='volumes')return {Volumes:[{Name:volume,Driver:'local',Mountpoint:'/data/文件',RelationsKnown:true,UsedBy:[name]}]};
    if(q.Action==='containers')return [{Id:containerID,Names:['/'+name],State:'running'}];
    if(q.Action==='container-settings')return {Name:name,State:{Status:'running',Health:{Status:'healthy'}},Project:project};
    if(q.Action==='inspect')return {Config:{Env:['TOKEN=fixture-secret']}};
  });
  try{
    const ui=loadPresentation(w);
    ui.apply({language:'en'});
    w.eval(fs.readFileSync('web/docker-container.js','utf8'));
    w.eval(fs.readFileSync('web/docker-inspector.js','utf8'));
    await waitDocker(()=>$('overviewCards').children.length===4,'overview');
    assert.match($('overviewCards').textContent,/Total containers/);
    clickPage('volumes');
    await waitDocker(()=>$('resourceTable').textContent.includes(volume),'volume table');
    const driver=d.querySelector('td[data-label="Driver"]');
    assert.equal(driver.textContent,'local');
    assert.match($('resourceTable').textContent,/Used by: 我的容器/);
    ui.apply({language:'fr'});
    assert.equal(driver.dataset.label,'Pilote');
    ui.apply({language:'en'});
    clickPage('containers');
    await waitDocker(()=>$('resourceTable').textContent.includes(name),'container table');
    const row={Id:containerID,Names:['/'+name],State:'running'};
    await w.hamsterDockerContainer.open(row,'diagnose');
    const dialog=$('containerManageDialog');
    assert.match(dialog.textContent,/Status and troubleshooting/);
    assert.match(dialog.textContent,/Compose project 我的项目/);
    assert.match(dialog.textContent,/Healthy/);
    await w.hamsterDockerContainer.open(row,'configuration');
    const eye=Array.from(dialog.querySelectorAll('button')).find(b=>b.textContent.trim()==='Show');
    assert(eye);
    eye.click();
    await waitDocker(()=>dialog.textContent.includes('fixture-secret'),'show masked copy');
    ui.apply({language:'fr'});
    assert.equal(eye.getAttribute('aria-pressed'),'true');
    eye.click();
    await waitDocker(()=>!dialog.textContent.includes('fixture-secret'),'hide masked copy');
    assert(!calls.some(call=>['restart','start','stop','container-update'].includes(call.Action)));
  }finally{w.close()}
});

test('Korean Docker backup, creation fields and container details use technical labels', async () => {
  const name='fixture-container';
  const row={Id:containerID,Names:['/'+name],State:'running'};
  const {w,d,$,clickPage,calls}=setupDocker({local:true},q=>{
    if(q.Action==='containers')return [row];
    if(q.Action==='backups-list')return [];
    if(q.Action==='container-settings')return {Name:name,State:{Status:'running'},Project:'fixture-project',Entrypoint:['/fixture/start']};
    if(q.Action==='inspect')return {Config:{Env:['TZ=Asia/Shanghai']}};
  });
  try{
    loadPresentation(w).apply({language:'ko'});
    for(const file of ['docker-workbench','docker-container','docker-inspector','docker-advanced']){
      w.eval(fs.readFileSync('web/'+file+'.js','utf8'));
    }
    await waitDocker(()=>$('overviewCards').children.length===4,'overview');
    clickPage('containers');
    await waitDocker(()=>$('resourceTable').textContent.includes(name),'container table');
    const checkbox=d.querySelector('tbody .row-check input');
    assert.equal(checkbox.getAttribute('aria-label'),name+' 선택');
    checkbox.click();
    assert.match($('listCount').textContent,/선택/);
    $('openDockerBackups').click();
    await waitDocker(()=>$('dockerBackupsDialog')?.textContent.includes('디렉터리 백업이 없습니다'),'empty backup list');
    assert.equal($('dockerBackupsDialog').querySelector('h2').textContent,'디렉터리 백업 및 복원');
    $('dockerBackupsDialog').close();
    $('addResource').click();
    assert.equal($('createDialog').querySelector('h2').textContent,'컨테이너 만들기');
    assert.equal($('createSavedRegistry').options[0].textContent,'저장된 로그인 정보 사용 안 함');
    assert.equal($('createSavedRegistry').value,'');
    $('addPort').click();
    $('addMount').click();
    assert.match($('portRows').textContent,/호스트 포트/);
    assert.equal($('portRows').querySelector('input').value,'127.0.0.1');
    assert.equal($('portRows').querySelector('select').value,'tcp');
    assert.equal($('mountRows').querySelector('select').value,'volume');
    $('createDialog').close();
    await w.hamsterDockerContainer.open(row,'configuration');
    assert.match($('containerManageDialog').textContent,/컨테이너 상세 정보/);
    assert.match($('containerManageDialog').textContent,/비활성화됨/);
    assert.match($('containerManageDialog').textContent,/Docker 기본값/);
    assert.match($('containerManageDialog').textContent,/\/fixture\/start/);
    assert.match($('containerManageDialog').textContent,/Asia\/Shanghai/);
    assert(!calls.some(call=>['create','backup-restore'].includes(call.Action)));
  }finally{w.close()}
});

test('Korean Notes translates unlock errors, encrypted trash and attachment actions', async () => {
  const fixture=setupNotes(true),{w,$,data}=fixture;
  const attachment={ID:'abcdef0123456789abcdef0123456789',Name:'测试.png',Mime:'image/png',Size:4};
  try{
    loadPresentation(w).apply({language:'ko'});
    const request=w.fetch;
    w.fetch=async(url,options)=>url.endsWith('/unlock')
      ? {ok:false,status:400,text:async()=> '主密码或验证码不正确\n'}
      : request(url,options);
    await wait(()=>!$('unlock').disabled,'notes ready');
    $('master').value='fixture-incorrect';
    $('unlockForm').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    await wait(()=>$('notice').textContent.includes('마스터 비밀번호 또는 인증 코드가 올바르지 않습니다'),'localized authentication failure');
    assert.equal($('master').value,'fixture-incorrect');
    w.fetch=request;
    data.notes[0].Attachments=[attachment];
    data.attachmentContent='dGVzdA==';
    await unlockNotes(fixture);
    assert.match($('editorHint').textContent,/10분간 사용하지 않으면 자동 잠금/);
    assert.match($('noteAttachments').textContent,/测试\.png/);
    assert.deepEqual([...$('noteAttachments').querySelectorAll('button')].map(button=>button.textContent),['이미지 보기','다운로드','제거']);
    $('openTrash').click();
    await wait(()=>$('trashList').textContent.includes('휴지통이 비어 있습니다'),'localized empty trash');
    assert.equal($('trashDialog').querySelector('h2').textContent,'암호화된 휴지통');
  }finally{w.close()}
});

test('tool scans localize rendered log lines, empty previews, and failures', async () => {
  toolboxSettings.UILanguage='en';
  let scanFails=false;
  const raw='12:00:00 失败：E:/测试/<img> · 原始错误';
  const logs=['12:00:01 清理预览：0 个非媒体文件；执行前请核对文件清单','12:00:02 扫描完成：0 项',raw];
  const dom=createUI(18018,true,1024,w=>{
    loadPresentation(w).apply({language:'en'});
    const fetch=w.fetch;
    w.fetch=(url,request)=>{
      if(url!=='/api/plan')return fetch(url,request);
      const config=JSON.parse(request.body);
      setState(scanFails
        ? {Config:config,Tool:config.Tool,Status:'error',Total:0,Error:'输入目录不存在',Logs:[]}
        : {Config:config,Tool:config.Tool,Status:'ready',Total:0,Actionable:0,Conflicts:0,Logs:logs});
      return Promise.resolve(reply({ok:true}));
    };
  });
  const w=dom.window,$=id=>w.document.getElementById(id);
  try{
    await wait(()=>w.document.body.dataset.fontScale&&!$('preview').disabled,'toolbox ready');
    w.hamsterPresentation.apply({language:'en'});
    $('Root').value='E:/fixture';
    await $('preview').onclick();
    await wait(()=>$('message').textContent.startsWith('Scan complete.'),'empty scan');
    assert.match($('logs').textContent,/Cleanup preview: 0 non-media files/);
    assert.match($('logs').textContent,/Scan complete: 0 items/);
    assert.match($('logs').textContent,/E:\/测试\/<img> · 原始错误/);
    assert.equal($('logs').querySelector('img'),null);
    assert.equal($('logs').querySelectorAll('.log-success').length,1);
    w.hamsterPresentation.apply({language:'fr'});
    assert.match($('logs').textContent,/Aperçu du nettoyage/);
    w.hamsterPresentation.apply({language:'en'});
    scanFails=true;
    await $('preview').onclick();
    await wait(()=>$('message').textContent==='Scan failed: Input folder does not exist','scan failure');
    assert.equal(w.document.querySelector('[data-tool="format"] .tool-task-badge').textContent,'Failed');
  }finally{setState({Tool:'',Status:'idle',Logs:[]});w.close();delete toolboxSettings.UILanguage}
});

test('sharing presents localized login controls and leaves the copied address alone', async () => {
  toolboxSettings.UILanguage='en';
  const dom=createUI(18019,true,1024,w=>loadPresentation(w).apply({language:'en'}));
  const w=dom.window,$=id=>w.document.getElementById(id),url='http://192.0.2.10:18788/';
  try{
    await wait(()=>w.document.body.dataset.fontScale&&!$('preview').disabled,'toolbox ready');
    w.hamsterPresentation.apply({language:'en'});
    w.structuredClone=structuredClone;
    const status={Enabled:true,Port:18788,WorkspaceEnabled:true,WorkspacePasswordSet:true,Workspace2FAEnabled:true,URLs:[url]};
    w.toolboxNetworkSettings.configure({read:async()=>status,save:async()=>status});
    await w.toolboxNetworkSettings.open();
    const [admin,link]=$('shareURLs').querySelectorAll('a');
    const copy=$('shareURLs').querySelector('button');
    assert(admin,$('shareError').textContent);
    assert.equal(admin.textContent,'Toolbox admin sign-in');
    assert.equal(admin.href,new URL('/admin/',url).href);
    assert.equal($('workspaceMFAOpen').textContent,'Manage two-step verification');
    assert.match($('workspaceMFAState').textContent,/authenticator or recovery code/);
    assert.equal(copy.textContent,'Copy address');
    let copied;
    w.navigator.clipboard.writeText=async value=>{copied=value};
    w.hamsterPresentation.apply({language:'fr'});
    assert.equal(copy.textContent,'Copier l’adresse');
    await copy.onclick();
    assert.equal(copied,url);
    assert.equal(link.textContent,url);
    w.hamsterPresentation.apply({language:'ko'});
    $('shareSave').click();
    await wait(()=>$('shareResultDialog').open,'sharing result');
    assert.equal($('shareResultTitle').textContent,'저장 완료');
    assert.match($('shareResultMessage').textContent,/로컬 네트워크 공유가 켜졌습니다/);
    assert.equal($('shareResultClose').textContent.trim(),'확인');
  }finally{w.close();delete toolboxSettings.UILanguage}
});

test('Explorer properties and editor dock localize labels in place and keep user text intact', async () => {
  const name='隐藏',path='E:\\fixture\\'+name;
  const fixture=setupExplorer(true,{
    prepare:w=>loadPresentation(w).apply({language:'en'}),
    propertiesHook:()=>reply({Name:name,Path:path,Dir:true,Accessed:'2026-12-12T05:49:00Z',ReadOnly:false,Hidden:false}),
    requestHook:({route})=>route==='text-open'?reply({Text:'draft',Revision:'1',Encoding:'UTF-8'}):undefined
  });
  const {$,w}=fixture;
  try{
    await wait(()=>$('entries').children.length,'Explorer ready');
    $('location').value='E:\\fixture';$('go').click();
    await wait(()=>!$('newFolder').disabled,'fixture directory');
    $('entries').querySelector('.entry-open').click();$('rename').click();
    assert.equal($('inlineRenameInput').getAttribute('aria-label'),'Rename');
    assert(!w.document.querySelector('dialog[open]'));
    $('inlineRenameInput').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    await w.eval('showResourceProperties()');
    assert.equal($('propertiesName').textContent,'隐藏');
    assert.match($('propertiesList').textContent,/TypeFolderLocation/);
    assert.match($('propertiesList').textContent,/Not calculatedCalculate/);
    assert.match($('propertiesList').textContent,/Date accessed/);
    assert($('propertiesList').textContent.includes(path));
    $('propertiesClose').click();
    await w.openTextEditor({Name:'测试.txt',Path:'E:\\fixture\\测试.txt',Kind:'text'});
    $('fileEditorMinimize').click();
    assert.equal($('fileEditorDockLabel').textContent,'Editor · 1 open');
    w.hamsterPresentation.apply({language:'zh-TW'});
    assert.equal($('fileEditorDockLabel').textContent,'編輯器 · 1 個檔案');
    $('fileEditorDock').click();
    assert.equal($('fileEditorContent').value,'draft');
  }finally{w.close()}
});

test('Docker registries and in-flight image searches follow language and retain registry IDs', async () => {
  let resolveSearch;
  const registry={ID:'dockerhub',Name:'Docker Hub 官方仓库',Server:'docker.io'};
  const {w,$,clickPage,calls}=setupDocker({local:true},q=>{
    if(q.Action==='hosts')return {Hosts:[{ID:'local',Name:'本机 Docker',Kind:'local'}],Connected:{local:true}};
    if(q.Action==='registries')return [registry,{ID:'custom',Name:'团队仓库',Server:'example.test',Username:'匿名'}];
    if(q.Action==='image-sources')return [];
    if(q.Action==='hub-search')return new Promise(resolve=>{resolveSearch=resolve});
  },true);
  try{
    const ui=loadPresentation(w);ui.apply({language:'en'});
    await waitDocker(()=>$('overviewCards').children.length===4,'overview');
    clickPage('registries');
    await waitDocker(()=>$('workbenchContent').textContent.includes('Official Docker Hub registry'),'translated registry');
    assert.match($('workbenchContent').textContent,/Namespace: Any · Account: Anonymous · No saved password/);
    assert.match($('workbenchContent').textContent,/Account: 匿名/);
    await w.hamsterDockerWorkspace.mutate('compose-restart',{ID:'fixture-project'});
    assert.equal($('notice').textContent,'Local Docker: Restart project started. Track progress in Jobs.');
    assert.equal(calls.find(q=>q.Action==='compose-restart').ID,'fixture-project');
    clickPage('online');
    await waitDocker(()=>$('onlineQuery'),'image search');
    $('onlineQuery').value='nginx';
    $('onlineSearch').click();
    await waitDocker(()=>resolveSearch,'search starts');
    assert.match($('onlineStatus').textContent,/Searching images · Official Docker Hub registry/);
    ui.apply({language:'fr'});
    assert.match($('onlineStatus').textContent,/Recherche d’images en cours · Registre officiel Docker Hub/);
    assert.equal($('onlineRegistry').value,'dockerhub');
    assert.equal($('onlineQuery').value,'nginx');
    resolveSearch({Items:[{namespace:'library',name:'nginx'}]});
    await waitDocker(()=>$('onlineStatus').classList.contains('success'),'search completes');
  }finally{w.close()}
});
