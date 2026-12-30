// Explorer's search field remains the source of truth for tabs and history.
window.explorerSearch=(()=>{
 const el=id=>document.getElementById(id),field=el('search'),panel=el('findPanel'),preview=el('findPreview'),config=el('searchConfig'),filter=el('findFilter');
 const enabled=()=>!!local&&!boot?.Remote&&!window.toolboxDesktopMedia?.standalone;
 const translate=text=>explorerText(text);
 const types={folder:'文件夹',image:'图片',video:'视频',audio:'音频',archive:'压缩包',document:'文档',code:'代码',app:'应用程序'};
 const sizes={'':'不限','0':'空文件','<1mb':'小于 1 MB','1mb..100mb':'1 – 100 MB','>100mb':'大于 100 MB','>1gb':'大于 1 GB','>10gb':'大于 10 GB'};
 const dates={'':'不限',today:'今天',yesterday:'昨天',thisweek:'本周','7d':'最近 7 天','30d':'最近 30 天',thismonth:'本月'};
 const scopes={last:'上次选择',here:'当前目录',tree:'含子目录',pc:'此电脑'};
 const rules={'count:0':'空文件夹','foldersize:>1gb':'文件夹大于 1 GB','total:>100':'文件总数大于 100','width:>=1920':'宽度至少 1920','resolution:1920x1080':'分辨率 1920 × 1080','duration:>10m':'时长超过 10 分钟','archive:split':'分卷压缩包','archive:encrypted':'加密压缩包','content:':'文件内容','tag:':'标签'};
 let rank=false,defaultScope='last',saved=[],byScore=true,activeScope='',timer,tagPaths=[];
 const queryTokens=()=>field.value.match(/(?:[^\s"]+|"[^"]*")+/g)||[];
 const filters=()=>queryTokens().filter(x=>/^(?:type|ext|file|folder|dm|size|tag|content|archive|width|height|resolution|count|total|foldersize|duration|similar):/i.test(x));
 const value=key=>filters().find(x=>x.toLowerCase().startsWith(key+':'))?.slice(key.length+1)||'';
 const scope=()=>activeScope||(!path?'pc':el('searchRecursive').checked?'tree':'here');
 function button(label,run){
  const node=document.createElement('button');node.type='button';node.textContent=translate(label);node.onclick=run;return node;
 }
 function options(id,values){
  const input=el(id);
  input.replaceChildren(...Object.entries(values).map(([k,v])=>new Option(translate(v),k)));
  input.value=Object.keys(values).find(k=>!k)||Object.keys(values)[0];
 }
 function position(node){
  const rect=el('directorySearch').getBoundingClientRect();
  const z=Number(getComputedStyle(node).zoom)||1;
  const left=Math.max(6,Math.min(rect.left,innerWidth-node.getBoundingClientRect().width-6));
  node.style.left=left/z+'px';node.style.top=(rect.bottom+6)/z+'px';
  node.style.maxHeight=Math.max(80,(innerHeight-rect.bottom-14)/z)+'px';
 }
 function hide(){
  panel.hidePopover();filter.setAttribute('aria-expanded','false');
 }
 function open(){
  if(!enabled()||el('directorySearch').hidden)return;
  preview.hidePopover();sync();panel.showPopover();position(panel);filter.setAttribute('aria-expanded','true');requestAnimationFrame(()=>{if(panel.matches(':popover-open'))position(panel)});
 }
 function setTokens(tokens,immediate=true){
  field.value=tokens.join(' ').slice(0,256);byScore=true;
  sync();
  if(immediate)run();
 }
 function change(key,v){
  const rest=queryTokens().filter(x=>!x.toLowerCase().startsWith(key+':'));
  if(v)rest.unshift(key+':'+v);
  setTokens(rest,false);
 }
 function run(){
  hide();clearTimeout(searchTimer);
  const term=field.value.trim();if(!term)field.value='';sync();
  const pc=scope()==='pc'&&term;
  if(pc&&path){
   const old=field.value;field.value=displayedSearch;
   navigate('',{searchOverride:old});
  }else navigate(path,{remember:false});
 }
 function sync(){
  if(!enabled()||!el('findTypes').childElementCount)return;
  const current=scope(),list=filters();
  filter.hidden=false;
  el('searchRecursive').closest('label').hidden=current==='pc';
  explorerCopyAttribute(field,'placeholder',current==='pc'?'搜索此电脑':current==='tree'?'搜索含子目录':'搜索当前目录');
  for(const btn of el('findScopes').children){
   btn.setAttribute('aria-pressed',String(btn.dataset.scope===current));btn.disabled=!path&&btn.dataset.scope!=='pc';
  }
  for(const btn of el('findTypes').children)btn.setAttribute('aria-pressed',String(value('type').split(';').includes(btn.dataset.type)));
  el('findSize').value=value('size');el('findDate').value=value('dm');
  for(const btn of el('findRules').children){
   const token=btn.dataset.token;
   btn.disabled=(current==='pc'||/^(?:\\\\|\/\/)/.test(path))&&!['archive:split','tag:'].includes(token);
   btn.setAttribute('aria-pressed',String(list.includes(token)));
  }
  const chips=el('findTokens');chips.hidden=!list.length;chips.replaceChildren();
  // The full query is editable in the input. Only show chips away from the caret.
  for(const token of list.slice(0,2)){
   const chip=button(rules[token]||token,()=>setTokens(queryTokens().filter(x=>x!==token)));
   chip.textContent+=' ×';chip.title=token;chips.append(chip);
  }
  if(list.length>2)chips.append(button('+'+(list.length-2),open));
  const rest=document.createElement('span');rest.textContent=queryTokens().filter(x=>!list.includes(x)).join(' ');chips.append(rest);
  filter.dataset.count=list.length||'';
  filter.classList.toggle('has-filters',list.length>0);
  el('findSave').disabled=!field.value.trim();
  el('findSaved').replaceChildren();
  for(const [i,record] of saved.entries()){
   const holder=document.createElement('span');
   const go=button(record.term,()=>{
    field.value=record.term;activeScope=record.scope;byScore=true;el('searchRecursive').checked=record.scope==='tree';
    if(record.path&&record.path!==path){hide();field.value=displayedSearch;navigate(record.path,{searchOverride:record.term})}else run()
   });
   go.title=(record.path||translate('此电脑'))+' · '+record.term;
   const remove=button('×',()=>{saved.splice(i,1);persist();sync()});remove.setAttribute('aria-label',translate('删除')+' '+record.term);
   holder.append(go,remove);el('findSaved').append(holder);
  }
  if(panel.matches(':popover-open'))position(panel);
 }
 async function admin(Action,extra={}){return api('search-settings',{Action,...extra})}
 async function persist(){
  try{await admin('favorites',{Saved:saved,Default:defaultScope})}catch(e){say(e.message,true)}
 }
 function status(data){
  const text=data.Busy?'正在建立索引':data.Paused?'索引已暂停':data.Roots?.length?'已建立索引':'未启用索引';
  el('findIndexState').textContent=translate(text)+' · '+(data.Busy?data.Progress:data.Count).toLocaleString()+' '+translate('项')+(data.Skipped?' · '+translate('跳过')+' '+data.Skipped:'')+(data.Problem?' · '+data.Problem:'');
  const pause=el('findPause');pause.textContent=translate(data.Paused?'继续索引':'暂停索引');pause.dataset.action=data.Paused?'resume':'pause';
  pause.disabled=el('findRebuild').disabled=!data.Roots?.length;
  clearTimeout(timer);
  if(data.Busy&&config.open)timer=setTimeout(()=>action('status'),900)
 }
 async function action(name,extra={}){
  const msg=config.querySelector('.find-error');msg.textContent='';
  try{const d=await admin(name,extra);status(d);return d}catch(e){msg.textContent=e.message}
 }
 async function settings(){
  hide();config.showModal();
  el('findClearVisits').disabled=false;const data=await action('status');if(!data)return;
  el('findDefault').value=data.Default||'last';el('findRoots').value=(data.Roots||[]).join('\n');el('findExclude').value=(data.Exclude||[]).join('\n');
  el('findRank').checked=data.Rank;el('findAdd').disabled=!path;
 }
 function badge(title,item){
  title.querySelector('.entry-tags')?.remove();
  let name=title.querySelector('.tagged-name');
  if(!enabled()||!item.Tags?.length){
   if(name)name.replaceWith(...name.childNodes);
   return;
  }
  if(!name){
   name=document.createElement('span');name.className='tagged-name';
   name.append(...title.childNodes);title.append(name);
  }
  const mark=document.createElement('span');
  mark.className='entry-tags';
  mark.textContent=item.Tags[0]+(item.Tags.length>1?' +'+(item.Tags.length-1):'');
  mark.title=translate('标签')+' · '+item.Tags.join(', ');
  title.append(mark);
 }
 function tagLinks(node,tags){
  node.replaceChildren();node.className='detail-tags';
  for(const name of tags){
   const term='tag:'+(/\s/.test(name)?'"'+name+'"':name);
   const link=document.createElement('button');
   link.type='button';link.textContent=name;link.title=term;
   link.onclick=()=>setTokens([term]);
   node.append(link);
  }
 }
 async function tag(items){
  tagPaths=items.map(x=>x.Path);const dlg=el('findTags');dlg.querySelector('.find-error').textContent='';
  el('findTagText').value='';dlg.showModal();el('findTagText').focus();
  if(items.length===1){
   const target=tagPaths;
   try{const data=await admin('tags',{Paths:target});if(tagPaths===target&&!el('findTagText').value)el('findTagText').value=(data.Tags||[]).join(', ')}catch(e){dlg.querySelector('.find-error').textContent=e.message}
  }
 }
 function progress(info){
  if(panel.matches(':popover-open')||el('directorySearch').hidden)return;
  if(!preview.matches(':popover-open')){preview.replaceChildren(document.createElement('strong'));preview.showPopover();position(preview)}
  preview.firstChild.textContent=translate('正在搜索')+' · '+info.Scanned.toLocaleString()+' / '+translate('匹配')+' '+info.Matched.toLocaleString();
  for(const p of (info.Preview||[]).slice(preview.childElementCount-1)){
   const name=p.split(/[\\/]/).pop();const row=button(name,()=>reveal({Name:name,Path:p}));
   const place=document.createElement('small');place.textContent=p.slice(0,-name.length);row.title=p;row.append(place);preview.append(row);
  }
 }
 async function stream(response,signal){
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let chunks=[],result;
  const paths=[];
  while(true){
   const {value,done}=await reader.read();if(done)break;
   signal?.throwIfAborted();
   const parts=value.split('\n');
   for(let i=0;i<parts.length-1;i++){
    chunks.push(parts[i]);const line=JSON.parse(chunks.join(''));chunks=[];
    if(line.Progress){
     // Progress batches carry only new paths. Older servers send a full list.
     paths.length=line.PreviewOffset||0;
     paths.push(...(line.Progress.Preview||[]));
     line.Progress.Preview=paths;
     progress(line.Progress);
    }else result=line
   }
   chunks.push(parts.at(-1));
  }
  if(!result)throw Error(translate('搜索未完成'));
  return result
 }
 function complete(info){
  activeScope='';sync();preview.hidePopover();
  const more=el('findSimilar');
  more.hidden=!info?.Similar;
  if(!more.hidden){
   const on=value('similar')==='on';
   more.textContent=translate(on?'隐藏相似结果':'相似结果')+' '+info.Similar;
   more.disabled=!info.Matched;
  }
 }
 function highlight(title,item){
  if(!enabled()||!displayedSearch)return;
  const terms=(displayedSearch.match(/(?:[^\s"]+|"[^"]*")+/g)||[]).filter(w=>!w.includes(':')).flatMap(t=>t.replace(/^'|"/g,'').split(/[*?]/)).filter(Boolean);
  if(!terms.length)return;
  for(const node of [...title.childNodes]){
   const text=node.textContent,lower=text.toLowerCase(),ranges=[];
   for(const term of terms){const start=lower.indexOf(term.toLowerCase());if(start>=0)ranges.push([start,start+term.length])}
   if(!ranges.length)continue;
   const part=document.createDocumentFragment();let offset=0;
   for(const [start,end] of ranges.sort((a,b)=>a[0]-b[0])){
    if(start<offset)continue;
    const mark=document.createElement('mark');mark.textContent=text.slice(start,end);
    part.append(text.slice(offset,start),mark);offset=end;
   }
   part.append(text.slice(offset));if(node.nodeType===3)node.replaceWith(part);else node.replaceChildren(part);
  }
 }
 function reveal(item){
  const folder=item.Path.slice(0,-item.Name.length);
  navigate(folder.length>3?folder.slice(0,-1):folder,{searchOverride:'',revealName:item.Name,selectionSnapshot:{[directorySelectionMemory]:{paths:[item.Path],anchor:item.Path,focused:item.Path}}})
 }
 function initialize(){
  for(const [k,v] of Object.entries(types)){
   const b=button(v,()=>{const set=new Set(value('type').split(';').filter(Boolean));if(!set.delete(k))set.add(k);change('type',[...set].join(';'))});
   b.dataset.type=k;el('findTypes').append(b)
  }
  options('findSize',sizes);options('findDate',dates);options('findDefault',scopes);
  for(const [token,label] of Object.entries(rules)){
   const btn=button(label,()=>{
    const [k,v]=token.split(':');
    if(!v){hide();field.value=(field.value.trim()+' '+token).trim();field.focus();return}
    change(k,value(k)===v?'':v)
   });btn.title=token;btn.dataset.token=token;el('findRules').append(btn)
  }
  el('findSize').onchange=e=>change('size',e.target.value);el('findDate').onchange=e=>change('dm',e.target.value);
  el('findScopes').onclick=e=>{
   const s=e.target.dataset.scope;if(!s)return;activeScope=s;el('searchRecursive').checked=s==='tree';sync();
  };
  el('findSave').onclick=()=>{
   const record={term:field.value.trim(),scope:scope(),path:scope()==='pc'?'':path};
   saved=[record,...saved.filter(x=>x.term!==record.term||x.path!==record.path||x.scope!==record.scope)].slice(0,12);
   persist();sync()
  };
  el('findSettings').onclick=settings;el('findRun').onclick=run;
  el('findReset').onclick=()=>{field.value='';sync();field.focus();run()};
  el('findAdd').onclick=()=>{const a=el('findRoots');a.value=[...new Set([...a.value.split('\n'),path])].filter(Boolean).join('\n')};
  el('findPause').onclick=e=>action(e.currentTarget.dataset.action);
  el('findRebuild').onclick=()=>action('rebuild');
  el('findClearVisits').onclick=async()=>{if(await action('clear'))el('findClearVisits').disabled=true};
  el('findApply').onclick=async()=>{
   const lines=id=>el(id).value.split('\n').map(x=>x.trim()).filter(Boolean);
   const d=await action('save',{Roots:lines('findRoots'),Exclude:lines('findExclude'),Rank:el('findRank').checked,Default:el('findDefault').value});
   if(d){defaultScope=d.Default;rank=d.Rank;config.close()}
  };
  config.onclose=()=>clearTimeout(timer);
  document.querySelectorAll('.find-close').forEach(b=>b.onclick=()=>b.closest('dialog').close());
  el('findTagSave').onclick=async()=>{
   const dlg=el('findTags'),target=tagPaths;
   const Tags=[...new Set(el('findTagText').value.toLowerCase().split(/[,，;；]/).map(x=>x.trim()).filter(Boolean))];
   el('findTagSave').disabled=true;
   try{
    await admin('tag',{Paths:target,Tags});
    if(tagPaths===target)dlg.close();
    const paths=new Set(target);
    // Virtual rows that are not mounted yet must see the same saved tags.
    for(const item of rows)if(paths.has(item.Path))item.Tags=Tags;
    if(detailsItem&&paths.has(detailsItem.Path))updateExplorerDetailFields(detailsItem);
    for(const {card,open} of selectionCards){
     const item=card.explorerEntry;
     if(!paths.has(item.Path))continue;
     const title=open.querySelector('.entry-title');
     if(title)badge(title,item);
    }
    if(value('tag'))run();
   }catch(e){if(tagPaths===target)dlg.querySelector('.find-error').textContent=e.message}
   finally{el('findTagSave').disabled=false}
  };
  filter.onclick=()=>panel.matches(':popover-open')?hide():open();
  field.addEventListener('input',()=>{hide();sync();byScore=true});
  el('findTokens').addEventListener('pointerdown',e=>{if(e.target.closest('button'))e.preventDefault()});
  field.addEventListener('keydown',e=>{
   if(!enabled()||e.isComposing)return;
   if(e.key==='Enter'){e.preventDefault();e.stopImmediatePropagation();run()}
   if(e.key==='Tab'&&!e.shiftKey&&panel.matches(':popover-open')){e.preventDefault();panel.querySelector('button:not(:disabled)').focus()}
  },true);
  el('searchRecursive').addEventListener('change',()=>{activeScope='';hide();sync()},true);
  new ResizeObserver(()=>{if(panel.matches(':popover-open'))position(panel)}).observe(el('directorySearch'));
  document.addEventListener('pointerdown',e=>{if(!panel.contains(e.target)&&!filter.contains(e.target)&&e.target!==field){hide();}},true);
  panel.addEventListener('keydown',e=>{
   if(e.key==='Escape'){e.stopPropagation();hide();field.focus()}
   if(e.key==='Enter'&&e.target.tagName==='INPUT')run()
  });
  window.addEventListener('resize',()=>{if(panel.matches(':popover-open'))position(panel)});
  el('findSimilar').onclick=()=>{change('similar',value('similar')?'':'on');run()};
 }
 document.addEventListener('DOMContentLoaded',initialize,{once:true});
 return {enabled,settings,tag,badge,tagLinks,highlight,reveal,stream,complete,run,hide,sync,
  async ready(){if(!enabled())return;filter.hidden=false;
   try{const data=await admin('status');rank=data.Rank;defaultScope=data.Default||'last';saved=data.Saved||[]}catch{}
  },
  focus(){if(!enabled())return;
   if(path&&!field.value&&defaultScope!=='last'){activeScope=defaultScope;el('searchRecursive').checked=defaultScope==='tree'}
   open()
  },
  visit(item){if(enabled()&&rank&&item.Version)admin('visit',{Paths:[item.Path]}).catch(()=>{})},
  pending(){preview.hidePopover()},
  close(){hide();preview.hidePopover();activeScope='';byScore=true;el('findSimilar').hidden=true},
  useSort(){byScore=false},relevant:()=>byScore
 };
})();
