const assert=require('node:assert/strict'),{createUI,until,storage}=require('./ui-check.cjs');
let hold=false,finish;
const advice={image:{Max:64,Recommended:4},video:{Max:16,Recommended:2},exif:{Max:64,Recommended:6},thumbnail:{Max:64,Recommended:3}};
function prepare(w){const base=w.fetch;w.fetch=async(url,options)=>{const result=await base(url,options);if(url!=='/api/defaults')return result;if(hold)await new Promise(resolve=>finish=resolve);return{ok:true,json:async()=>({...await result.json(),WorkerSuggestions:advice})}}}
const dom=createUI(18191,true,1024,prepare),w=dom.window,$=id=>w.document.getElementById(id);
const choose=async tool=>{w.document.querySelector('[data-tool="'+tool+'"]').click();await until(()=>$('title').textContent===({image:'压缩图片',video:'压缩视频'}[tool])&&!$('Workers').disabled,'tool ready')};
(async()=>{
 await until(()=>$('appVersion').textContent.includes('0.1.0')&&!w.document.querySelector('[data-tool=image]').disabled,'boot');await choose('image');assert.equal($('Workers').max,'64');
 $('Workers').value='32';$('Workers').dispatchEvent(new w.Event('input'));await until(()=>storage.Workspaces.image.Workers===32,'manual high concurrency persisted');
 $('recommendWorkers').click();await until(()=>$('Workers').value==='4'&&!$('recommendWorkers').disabled,'recommendation applied');
 hold=true;$('recommendWorkers').click();await until(()=>!!finish,'delayed recommendation');await choose('video');assert.equal($('Workers').max,'16');const before=$('Workers').value;hold=false;finish();await until(()=>!$('recommendWorkers').disabled,'late response');assert.equal($('Workers').value,before,'old tool recommendation changed new tool');
 $('recommendWorkers').click();await until(()=>$('Workers').value==='2'&&!$('recommendWorkers').disabled,'video recommendation');await choose('image');assert.equal($('Workers').value,'4','per-tool concurrency was not retained');
 console.log('PASS worker recommendations: higher limits, manual persistence, explicit application, tool isolation and late-response protection');
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>w.close());
