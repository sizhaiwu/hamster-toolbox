'use strict';
// Use the same table as the Go tray. Keep the lookup scoped to application
// strings, never paths, task names, external output or the window title.
function createLocale(table,initial) {
 const [header,...rows]=table.trim().split(/\r?\n/);
 const languages=header.split('\t'),messages=new Map();
 for(const row of rows){
  const fields=row.replaceAll('\\n','\n').split('\t');
  if(fields.length===languages.length)messages.set(fields[0],fields);
 }
 let index=0;
 function select(lang){
  const next=languages.indexOf(lang);
  if(next<0||next===index)return false;
  index=next;
  return true;
 }
 select(initial);
 function text(source,values={}){
  const template=messages.get(source)?.[index]||source;
  return template.replace(/\{([a-z]+)\}/g,(key,name)=>Object.hasOwn(values,name)?String(values[name]):key);
 }
 return {select,text};
}
function launchArguments(args) {
 const value=key=>args.find(v=>v.startsWith(key+'='))?.slice(key.length+1);
 const address=value('--toolbox-url'),profile=value('--toolbox-profile');
 if(!address||!profile)throw Error('请从仓鼠工具箱启动桌面客户端。');
 const u=new URL(address);
 if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||u.username||u.password||!/^\/[a-z/.-]*$/i.test(u.pathname)||!/^[a-f0-9]{32,128}$/.test(u.searchParams.get('session')||''))throw Error('工具箱本机地址无效。');
 return {url:u.href,origin:u.origin,profile,backendTray:args.includes('--toolbox-tray'),language:value('--toolbox-language')};
}
function navigationAllowed(address,origin) {try{return new URL(address).origin===origin}catch{return false}}
function externalAllowed(address) {try{const u=new URL(address);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password&&!['127.0.0.1','localhost','[::1]'].includes(u.hostname)}catch{return false}}
function dockerExternalAllowed(address,source,origin){try{const u=new URL(address),page=new URL(source);return trustedPage(source,origin)&&page.pathname==='/docker.html'&&['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&u.origin!==origin&&!u.searchParams.has('session')}catch{return false}}
function webPreferences() {return {nodeIntegration:false,nodeIntegrationInWorker:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,spellcheck:false};}
function permissionAllowed(permission,address,origin) {return ['clipboard-sanitized-write','fullscreen'].includes(permission)&&navigationAllowed(address,origin);}
function samePage(a,b){try{const x=new URL(a),y=new URL(b);x.searchParams.sort();y.searchParams.sort();return x.origin===y.origin&&x.pathname===y.pathname&&x.search===y.search&&x.hash===y.hash}catch{return false}}
function windowBounds(state,area){const finite=(n,fallback)=>Number.isFinite(Number(n))&&Number(n)>0?Number(n):fallback;return {width:Math.round(Math.min(Math.max(320,finite(area.width,1280)),Math.max(390,finite(state.width,1280)))),height:Math.round(Math.min(Math.max(320,finite(area.height,860)),Math.max(400,finite(state.height,860))))}}
function trustedPage(address,origin){try{const u=new URL(address);return u.origin===origin&&['/','/index.html','/files/','/notes/','/notes/notes.html','/schedules.html','/servers.html','/docker.html'].includes(u.pathname)}catch{return false}}
function displayBounds(state,areas){
 state=state&&typeof state==='object'?state:{};
 const first=areas[0]||{x:0,y:0,width:1280,height:860};
 const positioned=Number.isFinite(state.x)&&Number.isFinite(state.y);
 const area=positioned?(areas.find(a=>state.x<a.x+a.width&&state.x+(Number(state.width)||800)>a.x&&state.y<a.y+a.height&&state.y+(Number(state.height)||600)>a.y)||first):first;
 const bounds=windowBounds(state,area);
 if(positioned){bounds.x=Math.round(Math.max(area.x,Math.min(state.x,area.x+area.width-bounds.width)));bounds.y=Math.round(Math.max(area.y,Math.min(state.y,area.y+area.height-bounds.height)))}
 return bounds;
}
function trayAddress(address,destination){
 const paths={toolbox:'/',files:'/files/',notes:'/notes/',schedules:'/schedules.html',settings:'/#settings'},base=new URL(address);
 if(!Object.hasOwn(paths,destination)||base.protocol!=='http:'||base.hostname!=='127.0.0.1'||!base.port||base.username||base.password||!/^[a-f0-9]{32,128}$/.test(base.searchParams.get('session')||''))throw Error('托盘入口无效');
 const target=new URL(paths[destination],base);target.searchParams.set('session',base.searchParams.get('session'));return target.href;
}
function validExplorerSort(value){return ['name','modified','type','size','created','extension','attributes','image-size'].includes(value)}
module.exports={createLocale,samePage,windowBounds,displayBounds,trustedPage,launchArguments,navigationAllowed,externalAllowed,dockerExternalAllowed,webPreferences,permissionAllowed,trayAddress,validExplorerSort};
