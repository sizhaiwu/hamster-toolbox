const assert = require('node:assert/strict');
const {setup,wait} = require('./explorer-check.cjs');

async function check(platform) {
  const t=setup(true,{platform,extraScript: 'window.dragSources=explorerDragSources;'});
  try {
    await wait(()=>t.$('entries').children.length>0,'drive listing');
    const dir=Path=>({Path,Dir:true}),file=Path=>({Path,Dir:false});
    const verify=(items,indices)=>{
      const result=t.w.dragSources(items);
      assert.deepEqual(Array.from(result,item=>items.indexOf(item)),indices);
    };
    if (platform==='windows') {
      verify([file('E:\\A\\file'),dir('e:/a/'),dir('E:\\A\\photos'),file('E:\\a2\\note')],[1,3]);
      verify([dir('\\\\NAS\\Share'),file('//nas/share/docs/file'),file('//nas/share2/photo')],[0,2]);
      verify([dir('\\\\wsl$\\Ubuntu\\home\\A'),file('//wsl.localhost/ubuntu/home/A/note'),file('//wsl$/ubuntu/home/a/note')],[0,2]);
      verify([dir('E:\\A'),dir('e:/a/'),file('E:\\B')],[2]);
      verify([file('D:\\photos'),dir('d:/photos/'),file('E:\\photos')],[1,2]);
    } else {
      verify([dir('/home/A'),file('/home/A/a'),file('/home/a/a'),file('/home/A\\a')],[0,2,3]);
      verify([dir('/'),dir('/tmp/abc'),file('/home/a.txt')],[0]);
    }
    const siblings=Array.from({length:1000},(_,i)=>dir('/folder-'+i));
    verify(siblings,siblings.map((_,i)=>i));
    assert.deepEqual(t.errors,[]);
  } finally {t.dom.window.close()}
}

async function checkSelection() {
  const t=setup(false,{extraEntries:Array.from({length:100},(_,i)=>({Name:'Folder'+i,Path:'Folder'+i,Dir:true,Kind:'file'}))});
  try {
    await wait(()=>t.$('entries').children.length===104,'all entries rendered');
    const buttons=t.d.querySelectorAll('.entry-open');
    buttons[0].click();
    const observer=new t.w.MutationObserver(()=>{});
    observer.observe(t.$('entries'),{attributes:true,subtree:true});
    buttons[1].click();
    const mutations=observer.takeRecords();
    observer.disconnect();
    assert(mutations.every(m=>m.target.closest('.entry')===buttons[0].closest('.entry') ||
      m.target.closest('.entry')===buttons[1].closest('.entry')),'only changed rows should be updated');
    assert.equal(buttons[0].getAttribute('aria-pressed'),null);
    assert.equal(buttons[1].getAttribute('aria-pressed'),'true');
    t.$('selectMode').click();
    const checks=t.d.querySelectorAll('.entry-check input');
    assert.equal(buttons[0].getAttribute('aria-pressed'),'false');
    assert(checks[1].checked);
    checks[1].click();
    assert.equal(buttons[1].getAttribute('aria-pressed'),'false');
    t.$('refresh').click();
    assert([...checks].every(input=>input.disabled),'loading disables controls');
    await wait(()=>!t.$('selectMode').disabled,'refresh finished');
    assert([...t.d.querySelectorAll('.entry-check input')].every(input=>!input.disabled&&!input.checked));
    assert.equal(t.d.querySelectorAll('.entry-open[aria-pressed]').length,0);
    assert.deepEqual(t.errors,[]);
  } finally {t.dom.window.close()}
}

(async()=>{
  await check('windows');
  await check('linux');
  await checkSelection();
  console.log('PASS: nested drag sources, paths and aliases, large selections, ARIA state, refresh and bounded selection mutations');
})().catch(error=>{console.error(error);process.exitCode=1});
