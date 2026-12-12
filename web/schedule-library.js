(()=>{
'use strict';const $=id=>document.getElementById(id),token=new URLSearchParams(location.search).get('session')||'';let catalog=[],current=null,epoch=0,loading=false;
const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n};
const translate=message=>window.hamsterPresentation?.text(message)??message;
function copy(node,message,values={}){
 if(window.hamsterPresentation)window.hamsterPresentation.setText(node,message,values);
 else node.textContent=message.replace(/\{([a-z]+)\}/g,(token,key)=>Object.hasOwn(values,key)?values[key]:token);
 return node;
}
const label=(tag,message)=>copy(el(tag),message);
async function api(body){const r=await fetch('/api/schedules',{method:'POST',headers:{'Content-Type':'application/json','X-Toolbox-Token':token},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.json()}
function showView(library){$('tasksView').hidden=library;$('libraryView').hidden=!library;$('tasksTab').setAttribute('aria-pressed',String(!library));$('libraryTab').setAttribute('aria-pressed',String(library));if(library)load()}
async function load(){
 if(catalog.length){render();return}
 if(loading)return;
 loading=true;copy($('libraryStatus'),'正在加载模板…');
 try{
  const result=await api({Action:'library'});
  catalog=result.Templates||[];
  for(const category of new Set(catalog.map(t=>t.Category))){
   const option=label('option',category);option.value=category;$('libraryCategory').append(option);
  }
  render();
 }catch(error){copy($('libraryStatus'),'加载失败：{error}',{error:error.message})}
 finally{loading=false}
}
function render(){
 const query=$('librarySearch').value.trim().toLocaleLowerCase(),category=$('libraryCategory').value;
 const templates=catalog.filter(t=>{
  if(category&&t.Category!==category)return false;
  if(!query)return true;
  const terms=[t.Name,t.Description,t.Category];
  return [...terms,...terms.map(translate)].join(' ').toLocaleLowerCase().includes(query);
 });
 $('libraryCards').replaceChildren();
 copy($('libraryStatus'),'共 {count} 个模板，按当前系统生成 PowerShell 或 sh 脚本；网络请求直接使用内置请求功能。',{count:templates.length});
 for(const t of templates){
  const card=el('article');card.className='library-card';
  const effect=label('span',t.Effect),button=label('button','使用模板');effect.className='library-effect';
  button.type='button';button.dataset.actionIcon='code';window.toolboxActions?.decorate(button);button.onclick=()=>open(t);
  card.append(label('small',t.Category),label('h3',t.Name),label('p',t.Description),effect,button);
  $('libraryCards').append(card);
 }
 if(!templates.length)$('libraryCards').append(label('p','没有匹配的模板，请换个关键词。'));
}
function open(t){
 epoch++;current=t;
 copy($('libraryTitle'),t.Name);copy($('libraryDescription'),t.Description);copy($('libraryEffect'),t.Effect);
 $('libraryError').textContent='';$('libraryParams').replaceChildren();$('buildLibrary').disabled=false;
 for(const field of t.Fields||[]){
  const row=label('label',field.Label);
  let input;
  if(field.Type==='select'){
   input=el('select');
   for(const value of field.Options||[]){
    const option=label('option',({preview:'只扫描预览（推荐）',execute:'扫描并执行（会修改文件）'})[value]||value);
    option.value=value;input.append(option);
   }
  }else if(field.Type==='textarea'){
   input=el('textarea');input.rows=5;input.maxLength=65536;
  }else{
   input=el('input');input.type=field.Type||'text';input.maxLength=4096;
   if(input.type==='number'){input.min='1';input.max=field.Key==='days'?'36500':'1048576';input.step='1'}
  }
  input.dataset.param=field.Key;input.value=field.Default||'';input.required=Boolean(field.Required);
  if(field.Placeholder){
   if(window.hamsterPresentation)window.hamsterPresentation.setAttribute(input,'placeholder',field.Placeholder);
   else input.placeholder=field.Placeholder;
  }
  if(['root','output','file'].includes(field.Key)){
   const group=el('span');group.className='path-input';
   const mode=field.Key==='file'?'file':'dir',pick=label('button',mode==='file'?'选择文件':'选择目录');
   pick.type='button';pick.onclick=()=>window.dispatchEvent(new CustomEvent('hamster-schedule-pick',{detail:{input,mode}}));
   group.append(input,pick);row.append(group);
  }else row.append(input);
  $('libraryParams').append(row);
 }
 window.dispatchEvent(new CustomEvent('hamster-schedule-overlay',{detail:true}));$('libraryDialog').showModal();
}
window.addEventListener('hamster-presentation-change',()=>{
 if(catalog.length&&!$('libraryView').hidden&&$('librarySearch').value.trim())render();
});
$('libraryTab').onclick=()=>showView(true);$('tasksTab').onclick=()=>showView(false);$('librarySearch').addEventListener('input',render);$('libraryCategory').onchange=render;$('closeLibrary').onclick=()=>$('libraryDialog').close();$('libraryDialog').addEventListener('close',()=>{epoch++;current=null;$('libraryParams').replaceChildren();window.dispatchEvent(new CustomEvent('hamster-schedule-overlay',{detail:false}))});
$('libraryForm').onsubmit=async event=>{event.preventDefault();if(!current)return;const version=++epoch,template=current,params={};for(const input of $('libraryParams').querySelectorAll('[data-param]'))params[input.dataset.param]=input.value;$('buildLibrary').disabled=true;$('libraryError').textContent='';try{const result=await api({Action:'template-build',TemplateID:template.ID,Params:params});if(version!==epoch||!$('libraryDialog').open)return;const job={...result.Job,ID:'',Enabled:false};if(job.Name===template.Name)job.Name=translate(template.Name);$('libraryDialog').close();window.dispatchEvent(new CustomEvent('hamster-schedule-template',{detail:job}));showView(false)}catch(error){if(version===epoch&&$('libraryDialog').open)copy($('libraryError'),error.message.trim())}finally{if(version===epoch)$('buildLibrary').disabled=false}};
})();
