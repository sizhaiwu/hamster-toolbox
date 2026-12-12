const fs=require('node:fs'),vm=require('node:vm');
// Reuse the SSH browser harness so the same terminal, clipboard and socket
// adapters exercise switching between local and SSH sessions.
let harness=fs.readFileSync('tests/servers-check.cjs','utf8').split('(async()=>{')[0];
harness=harness.replace('Profiles:profiles,Commands:commands','Profiles:profiles,Commands:commands,LocalShells:[{ID:"powershell",Name:"Windows PowerShell"},{ID:"cmd",Name:"命令提示符 CMD"}],Sessions:[{ID:"local-restored",Local:true,Shell:"cmd",Name:"本机 · 命令提示符 CMD"}]');
harness=harness.replace("case'probe':",`case'attach':return ok({ID:q.ID,Local:true,Shell:'cmd',Name:'本机 · 命令提示符 CMD',StreamURL:'/server-terminal?ticket=local'});case'local-connect':await new Promise(r=>setTimeout(r,30));return ok({ID:'local-new-'+(++serial),Local:true,Shell:q.Shell,Name:'本机 · Windows PowerShell',StreamURL:'/server-terminal?ticket=local'});case'probe':`);
global.require=require;vm.runInThisContext(harness+`
(async()=>{
 await until(()=>$('sessionTabs').textContent.includes('本机 · 命令提示符 CMD'));
 assert(!$('localTerminalCard').hidden);assert.equal($('localShell').options.length,2);
 assert(d.body.classList.contains('local-terminal-active'));
 assert($('toggleFiles').hidden&&$('forwardTerminal').hidden);
 assert(!calls.some(c=>c.Action==='files'),'local restore must not open SFTP');
 $('terminalMore').click();assert(!d.querySelector('[data-terminal-action=forward]'));
 $('openTerminalWindow').click();await until(()=>smallWindows.includes('local-restored'));
 $('localShell').value='powershell';$('openLocalTerminal').click();assert($('openLocalTerminal').disabled);
 await until(()=>!$('openLocalTerminal').disabled&&$('sessionTabs').textContent.includes('Windows PowerShell'));
 w.hamsterPresentation.apply({language:'en'});
 assert.equal($('localShell').options[1].textContent,'Command Prompt (CMD)');
 assert.equal($('localShell').options[1].value,'cmd');
 assert.equal($('sessionName').textContent,'Local · Windows PowerShell');
 assert.equal($('message').textContent,'Opened Local · Windows PowerShell');
 w.hamsterPresentation.apply({language:'zh-CN'});
 assert.equal(calls.filter(c=>c.Action==='local-connect').length,1);
 assert.equal(w.localStorage.getItem('hamster.servers.localShell.v1'),'powershell');
 const localTerm=terms.at(-1);localTerm.data('你好');await until(()=>calls.some(c=>c.Action==='input'&&c.Data==='你好'));
 // Adding an SSH session must restore its SFTP/forward controls.
 findButton($('serverList'),'连接').click();await until(()=>calls.some(c=>c.Action==='files'));
 assert(!d.body.classList.contains('local-terminal-active'));assert(!$('toggleFiles').hidden&&!$('forwardTerminal').hidden);
 const localTab=[...$('sessionTabs').querySelectorAll('[role=tab]')].find(b=>b.textContent.includes('Windows PowerShell'));localTab.click();
 assert(d.body.classList.contains('local-terminal-active'));assert($('forwardTerminal').hidden);
 const before=calls.filter(c=>c.Action==='disconnect').length;w.dispatchEvent(new w.Event('pagehide'));
 assert.equal(calls.filter(c=>c.Action==='disconnect').length,before,'navigation must preserve local shells');
 console.log('PASS local terminal UI: installed shells, restored local session, independent window, Chinese input, SSH switching and persistent navigation');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{w.dispatchEvent(new w.Event('pagehide'));w.close()});
`,{filename:'servers-local-browser-harness.cjs'});
