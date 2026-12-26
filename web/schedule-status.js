// Only observe new completions in this page lifetime; old history never triggers a notice.
(()=>{const token=new URLSearchParams(location.search).get('session');if(!token)return;let started=Date.now(),seen=new Set(),busy=false,stopped=false;const anchor=document.getElementById('openSchedules');let sound;
async function poll(){if(busy||stopped||document.hidden)return;busy=true;try{const r=await fetch('/api/schedules',{method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':token,'X-Hamster-Poll':'1'},body:'{"Action":"list"}'});if(r.status===403){stopped=true;return}if(!r.ok)return;const data=await r.json();if(!window.toolboxSettings){try{const settings=await fetch("/api/settings",{method:"POST",headers:{"Content-Type":"application/json","X-Toolbox-Token":token},body:"{}"});if(settings.ok)window.toolboxSettings=await settings.json()}catch{}}if(anchor){
const ui=window.hamsterPresentation;
if(ui)ui.setAttribute(anchor,'title',data.Error||'管理脚本与 HTTP 定时任务');else anchor.title=data.Error||'管理脚本与 HTTP 定时任务';
let b=anchor.querySelector('.schedule-badge');if(!b){b=document.createElement('small');b.className='schedule-badge';anchor.append(b)}
const badge=()=>[data.Active?(ui?.text('{count} 运行中',{count:data.Active})||data.Active+' 运行中'):'',data.Queued?(ui?.text('{count} 等待',{count:data.Queued})||data.Queued+' 等待'):''].filter(Boolean).map(v=>' · '+v).join('');
if(ui)ui.setText(b,'{badge}',{badge});else b.textContent=badge();}
let played=false;
for(const run of data.Runs||[]){
  if(run.Status==='running'||seen.has(run.ID))continue;
  seen.add(run.ID);
  if(run.Status==='success'||new Date(run.Finished).getTime()<started)continue;
  if(played||window.toolboxSettings?.TaskSound===false||sound?.state!=='running')continue;
  played=true;
  const osc=sound.createOscillator(),gain=sound.createGain();
  osc.connect(gain);gain.connect(sound.destination);
  gain.gain.setValueAtTime(.06,sound.currentTime);
  gain.gain.exponentialRampToValueAtTime(.001,sound.currentTime+.3);
  osc.frequency.value=330;osc.start();osc.stop(sound.currentTime+.3);
}
seen=new Set((data.Runs||[]).filter(r=>seen.has(r.ID)).map(r=>r.ID));}catch{}finally{busy=false}}
document.addEventListener('pointerdown',()=>{try{if(!sound)sound=new(window.AudioContext||window.webkitAudioContext)();if(sound.state==='suspended')sound.resume()}catch{}},{once:true});poll();setInterval(poll,5000);
})();
