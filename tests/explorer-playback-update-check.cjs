// node tests/explorer-playback-update-check.cjs
const assert=require('node:assert/strict');
const {setup,wait}=require('./explorer-check.cjs');

async function check(kind){
  let sequence=0,heartbeat,delayed;
  const leases=new Set();
  const t=setup(true,{
    remoteAdmin:kind==='remote',extraScript:'window.watchPlayback=watchBrowserPlayback;',
    requestHook({route,body}){
      if(route!=='application-update')return;
      if(body.Action==='playback-end'){
        assert(leases.delete(body.PlaybackID));
        return {ok:true,status:204};
      }
      const id=body.PlaybackID||String(++sequence);
      leases.add(id);
      const result={ok:true,status:200,json:async()=>({PlaybackID:id})};
      if(id==='2')return new Promise(resolve=>{delayed=()=>resolve(result)});
      return result;
    }
  });
  const {w,d}=t;
  try{
    await wait(()=>t.$('entries').children.length,'boot');
    if(kind==='desktop')w.hamsterDesktop={};
    const timer=w.setInterval;
    w.setInterval=(fn,ms,...args)=>ms===20000?(heartbeat=fn,0):timer(fn,ms,...args);
    const media=d.createElement('video'),controller=new w.AbortController();
    w.watchPlayback(media,controller.signal);
    const fire=event=>media.dispatchEvent(new w.Event(event));
    const calls=()=>t.calls.filter(c=>c.route==='application-update');
    await media.play();
    if(kind!=='browser'){assert.equal(calls().length,0);return}
    await new Promise(setImmediate);
    assert(leases.has('1'));
    assert.equal(calls()[0].headers['X-Toolbox-Token'],'test');
    await heartbeat();
    assert.equal(calls().at(-1).body.PlaybackID,'1');
    media.paused=true;fire('pause');
    assert.equal(leases.size,0);
    await media.play();
    fire('ended');
    delayed();
    await wait(()=>leases.size===0,'ended before registration returned');
    await media.play();
    await new Promise(setImmediate);
    assert(leases.has('3'));
    w.dispatchEvent(new w.Event('pagehide'));
    assert.equal(leases.size,0);
    w.dispatchEvent(new w.Event('pageshow'));
    await new Promise(setImmediate);
    assert(leases.has('4'));
    controller.abort();
    assert.equal(leases.size,0);
    await media.play();
    assert.equal(sequence,4);
    assert.deepEqual(t.errors,[]);
  }finally{w.close()}
}
(async()=>{
  for(const kind of ['browser','desktop','remote'])await check(kind);
  console.log('PASS buffered playback upgrade hold, heartbeat, pause, end, close, restore, desktop and remote exclusions');
})().catch(error=>{console.error(error);process.exitCode=1});
