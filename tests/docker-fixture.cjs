const assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const ID='a'.repeat(64),IMAGE='sha256:'+ID,delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,label){for(let i=0;i<150;i++){if(fn())return;await delay(5)}throw Error('Timed out: '+label)}
function setup(initialConnected={local:true},extra=null,workbench=false){
 const dom=new JSDOM(fs.readFileSync('web/docker.html','utf8'),{url:'http://localhost/docker.html?session=synthetic-docker-token',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,d=w.document,calls=[],errors=[],jobs=[],projects=[];
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true};w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};w.confirm=w.prompt=()=>{throw Error('native prompt forbidden')};w.ResizeObserver=class{observe(){}disconnect(){}};w.URL.createObjectURL=()=> 'blob:synthetic';w.URL.revokeObjectURL=()=>{};w.addEventListener('error',e=>errors.push(e.message));w.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
 const hosts=[{ID:'local',Name:'本机测试',Kind:'local'},{ID:'remote',Name:'远程测试',Kind:'ssh',SSHProfileID:'ssh1'}];let connected={...initialConnected},pending=null;
 w.fetch=async(url,options)=>{
  assert.equal(url,'/api/docker');assert.equal(options.headers['X-Toolbox-Token'],'synthetic-docker-token');const q=JSON.parse(options.body);calls.push(q);let value;
  if(extra&&(value=await extra(q))!==undefined){}
  else if(q.Action==='hosts')value={Hosts:hosts,Connected:connected,SSHProfiles:[{ID:'ssh1',Name:'Demo',Host:'example.test'}]};
  else if(q.Action==='setup-info')value={OS:'windows',Arch:'amd64',Product:'Docker Desktop',Local:q.HostID==='local',CanInstall:q.HostID==='local',CanStart:false,Installed:false,Notice:'Synthetic installation guidance',Documentation:'https://docs.docker.com/desktop/setup/install/windows-install/'};
  else if(q.Action==='jobs')value=jobs.map(j=>({...j,Logs:q.IDs?.includes(j.ID)?j.Logs:null}));
  else if(q.Action==='connect-start')value={ID:'auth-'+q.HostID};
  else if(q.Action==='connect-status')value={Done:true,Result:{Version:'29-fixture',OS:'linux',Info:{NCPU:4}}};
  else if(q.Action==='overview'||q.Action==='connect'){connected[q.HostID]=true;value={Version:'29-fixture',OS:'linux',Info:{Name:'demo',NCPU:4,MemTotal:1024,Containers:1,ContainersRunning:1}}}
  else if(q.Action==='containers'){if(pending){await pending};value=[{Id:ID,Names:['/<img src=x onerror=alert(1)>'],Image:'nginx:fixture',State:'running',Status:'Up',Ports:[]}]}
  else if(q.Action==='images')value=[{Id:IMAGE,RepoTags:['nginx:fixture'],Size:1024}];
  else if(q.Action==='volumes')value={Volumes:[{Name:'demo-data',Driver:'local',Mountpoint:'/demo/data'}]};
  else if(q.Action==='networks')value=[{Id:ID,Name:'demo-network',Driver:'bridge'}];
  else if(q.Action==='projects')value=projects.map(p=>({...p,YAML:'',Env:''}));
  else if(q.Action==='project-read')value=projects.find(p=>p.ID===q.ID);
  else if(q.Action==='project-save'){value={...q.Project,ID:q.Project.ID||'project-1',Version:'v1'};projects.push(value)}
  else if(q.Action==='logs')value={Text:'synthetic log\nsecond line'};
  else if(q.Action==='inspect'||q.Action==='stats')value={Id:ID,Config:{Image:'nginx:fixture'}};
  else if(q.Action==='cancel'){const j=jobs.find(j=>j.ID===q.JobID);j.Status='cancelled';value={OK:true}}
  else{value={ID:'job-'+(jobs.length+1),HostID:q.HostID,Name:q.Action,Status:'running',Logs:['synthetic progress'],Started:new Date().toISOString()};jobs.push(value)}
  return{ok:true,status:200,json:async()=>value,text:async()=>''};
 };
 w.eval(fs.readFileSync('web/ui-actions.js','utf8'));w.eval(fs.readFileSync('web/docker.js','utf8'));if(workbench)w.eval(fs.readFileSync('web/docker-workbench.js','utf8'));
 const $=id=>d.getElementById(id),clickPage=page=>d.querySelector('[data-page='+page+']').click(),submit=id=>$(id).dispatchEvent(new w.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:$(id).querySelector('button[type=submit]')}));
 return{dom,w,d,$,calls,jobs,projects,errors,clickPage,submit,setConnected(id,value){connected[id]=value},setPending(p){pending=p}};
}

module.exports={setup,wait,delay,ID,IMAGE};
