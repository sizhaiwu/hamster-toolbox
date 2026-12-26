const fs = require('node:fs'), vm = require('node:vm');

// Use the same terminal and server API adapters as the full SSH workspace test.
const harness = fs.readFileSync('tests/servers-check.cjs','utf8').split('(async()=>{')[0]
  .replace('Profiles:profiles,Commands:commands',
    "Profiles:profiles,Commands:commands,Sessions:[{ID:'unrelated',Name:'Other terminal'}]")
  .replace("w.eval(fs.readFileSync('web/servers.js','utf8'));", `
    profiles[0].ID='a'.repeat(48);
    if(scenario==='untrusted')profiles[0].Fingerprint='';
    const target=scenario==='missing'?'b'.repeat(48):scenario==='new'?'new':profiles[0].ID;
    const mobile=scenario==='mobile';
    w.matchMedia=()=>({matches:mobile});
    dom.reconfigure({url:w.location.href+'&sftp='+target});
    w.eval(fs.readFileSync('web/servers.js','utf8'));`);

async function exercise(scenario) {
  return vm.runInNewContext(harness+`
    (async()=>{
      try {
        await until(()=>$('profileDialog').open||$('message').textContent);
        assert.equal(w.location.search,'?session=synthetic','consume the handoff once');
        assert.equal(calls.map(c=>c.Action).join(','),'list','do not attach, probe or connect automatically');
        if(scenario==='missing'){
          assert.match($('message').textContent,/服务器已不存在/);
          assert(!$('profileDialog').open);
          return;
        }
        if(scenario==='untrusted'){
          assert(!$('checkFingerprint').disabled);
          assert.match($('profileError').textContent,/指纹/);
          $('connectProfile').click();
          assert.equal(calls.length,1);
          return;
        }
        if(scenario==='new'){
          assert.equal($('profileID').value,'');
          $('profileName').value='Fixture';
          $('profileHost').value='example.invalid';
          $('profileUser').value='fixture';
          $('connectProfile').click();
          assert.match($('profileError').textContent,/指纹/);
          assert.equal(calls.length,1);
          $('checkFingerprint').click();
          await until(()=>$('decisionDialog').open);
          $('decisionOK').click();
          await until(()=>$('profileFingerprint').textContent==='SHA256:confirmed');
          $('connectProfile').click();
        }else{
          assert.equal($('profileID').value,target);
          assert.equal($('profileHost').value,profiles[0].Host);
          assert.equal($('profilePassword').value,'');
          assert($('profileHost').disabled);
          assert.equal($('profileFingerprint').textContent,profiles[0].Fingerprint);
          $('saveProfile').click();
        }
        await until(()=>!$('profileDialog').open&&$('remoteFiles').children.length&&d.activeElement===$('remoteFiles'));
        assert.equal(calls.find(c=>c.Action==='connect-start').ID,target);
        assert.equal(calls.filter(c=>c.Action==='save').length,scenario==='new'?1:0);
        assert.equal($('toggleFiles').getAttribute('aria-pressed'),'true');
        assert.equal(d.body.classList.contains('mobile-files-open'),mobile);
        assert(!d.body.classList.contains('files-hidden'));
        if(mobile){
          $('toggleFiles').click();
          assert(!d.body.classList.contains('mobile-files-open'));
        }
      }finally{
        w.dispatchEvent(new w.Event('pagehide'));
        w.close();
      }
    })()
  `, {require,scenario,console,setTimeout,clearTimeout,TextDecoder,TextEncoder,ReadableStream});
}

(async()=>{
  for(const scenario of ['desktop','mobile','new','untrusted','missing'])await exercise(scenario);
  console.log('PASS Explorer SFTP handoff: explicit connection, fingerprint checks, missing profiles, desktop and mobile file panes');
})().catch(error=>{console.error(error);process.exitCode=1});
