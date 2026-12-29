// Explorer-only preferences. The shared dialog is also used by other workspaces.
const explorerOptionDefaults={
  font:'',toolsFirst:'off',darkStyle:'gray',material:'solid',accent:'default',tint:'0',opacity:'15',scale:'100',
  folders:'always',dates:'short',units:'binary',dotfiles:'on',protected:'on',network:'on',recent:'on',
  sizes:'on',single:'off',hover:'off',checks:'off',status:'on',across:'off',swipe:'off',tabs:'on',tools:'on'
};
let explorerOptions={...explorerOptionDefaults},optionsReady=false,layoutUndo=null;
const explorerZoom=()=>Number(explorerOptions.scale)/100;
const optionOn=key=>explorerOptions[key]==='on';
const listDensityLabels={compact:'紧凑',standard:'标准',spacious:'宽松'};
const wallpaperKey='hamster.files.wallpaper';
function loadExplorerOptions(saved){
  explorerOptions={...explorerOptionDefaults};
  for(const key of Object.keys(explorerOptions))if(typeof saved?.[key]==='string')explorerOptions[key]=saved[key];
  if(local)try{showExplorerWallpaper(localStorage.getItem(wallpaperKey))}catch{}
  applyExplorerAppearance();
}
// Pick the more readable foreground for a user-selected button color.
function explorerAccentInk(accent){
  if(accent==='AccentColor')return 'AccentColorText';
  if(!/^#[a-f0-9]{6}$/i.test(accent))return '';
  const [r,g,b]=accent.slice(1).match(/../g).map(hex=>{
    const c=parseInt(hex,16)/255;
    return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;
  });
  return .2126*r+.7152*g+.0722*b>.179?'#000':'#fff';
}
function applyExplorerAppearance(){
  const app=$('app'),opt=explorerOptions;
  document.documentElement.dataset.explorerDark=opt.darkStyle;
  app.dataset.material=opt.material;
  app.dataset.tint=String(+opt.tint>0);
  app.style.setProperty('--explorer-tint',opt.tint+'%');
  app.style.setProperty('--explorer-mask',(100-Number(opt.opacity))+'%');
  app.style.setProperty('--explorer-zoom',String(explorerZoom()));
  if(photoWall)queuePhotoLayout();
  else refreshOrdinaryThumbnails();
  document.body.style.setProperty('--explorer-dialog-zoom',String(explorerZoom()));
  document.body.style.setProperty('--explorer-dialog-font',opt.font?JSON.stringify(opt.font)+',system-ui,sans-serif':'');
  app.classList.toggle('explorer-font',!!opt.font);
  app.style.setProperty('--explorer-font',opt.font?JSON.stringify(opt.font)+',system-ui,sans-serif':'');
  const bar=app.querySelector('.sticky-navigation .toolbar'),nav=app.querySelector('.explorer-navigation');
  if(optionOn('toolsFirst')&&bar.nextElementSibling!==nav)nav.before(bar);
  else if(!optionOn('toolsFirst')&&bar.nextElementSibling===nav)nav.after(bar);
  const accent=opt.accent==='system'?'AccentColor':opt.accent;
  document.body.style.setProperty('--explorer-dialog-accent',accent==='default'?'':accent);
  document.body.style.setProperty('--explorer-dialog-ink',explorerAccentInk(accent));
  app.classList.toggle('custom-accent',accent!=='default');
  app.style.setProperty('--explorer-color',accent==='default'?'var(--ui-accent)':accent);
  $('summary').hidden=!optionOn('status');
  const tabs=app.querySelector('.tabs-row'),toggle=$('sidebarToggle');
  tabs.hidden=$('fileTabs').hidden=$('newTab').hidden=!!window.explorerPanes?.child||!optionOn('tabs');
  const target=tabs.hidden?nav.querySelector('.nav-buttons'):tabs;
  if(toggle.parentElement!==target)target.prepend(toggle);
  explorerOperations.placeEntry();
  bar.hidden=!optionOn('tools');
  if(window.explorerPanes&&!window.explorerPanes.child)window.explorerPanes.notify('appearance',opt);
}
function showExplorerWallpaper(url){
  const listing=$('listingScroll');
  listing.style.setProperty('--explorer-image',url&&/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(url)?'url("'+url+'")':'');
  listing.classList.toggle('has-wallpaper',!!listing.style.getPropertyValue('--explorer-image'));
  if($('optionWallpaperPreview'))$('optionWallpaperPreview').style.backgroundImage=listing.style.getPropertyValue('--explorer-image');
}
async function importExplorerWallpaper(file){
  if(!file)return;
  let image;
  try{
    if(file.size>24*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error();
    image=await createImageBitmap(file);
    const canvas=document.createElement('canvas'),scale=Math.min(1,1600/Math.max(image.width,image.height));
    canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
    const url=canvas.toDataURL('image/jpeg',0.82);
    localStorage.setItem(wallpaperKey,url);showExplorerWallpaper(url);
  }catch{say('无法保存背景图片，请选择较小的 JPG、PNG 或 WebP 图片。',true)}
  finally{image?.close();syncExplorerOptions()}
}
function bindExplorerPointSelection(open,item){
  let timer;
  open.addEventListener('pointerenter',event=>{
    if(!optionOn('single')||!optionOn('hover')||event.pointerType!=='mouse'||event.buttons||event.ctrlKey||event.metaKey||event.shiftKey)return;
    timer=setTimeout(()=>{
      if(loading||mutating||inlineRename||selectionMode||selection.size>1||!open.isConnected||explorerBlockingDialog()||!optionOn('hover')||!optionOn('single'))return;
      selection.clear();selectItem(item,{},true);
    },400);
  });
  for(const name of ['pointerleave','pointerdown','pointercancel'])open.addEventListener(name,()=>clearTimeout(timer));
}
function bindExplorerSwipe(){
  let distance=0,stamp=0,used=false;
  $('listingScroll').addEventListener('wheel',event=>{
    if(!optionOn('swipe')||event.ctrlKey||event.shiftKey||event.altKey||event.metaKey||Math.abs(event.deltaX)<Math.abs(event.deltaY)*2||!event.deltaX)return;
    for(let el=event.target;el&&el!==$('app');el=el.parentElement)
      if(el.scrollWidth>el.clientWidth+1&&/auto|scroll/.test(getComputedStyle(el).overflowX))return;
    if(event.timeStamp-stamp>250){distance=0;used=false}
    stamp=event.timeStamp;
    event.preventDefault();
    if(used)return;
    distance+=event.deltaX*(event.deltaMode===1?16:1);
    if(Math.abs(distance)>=80){used=true;$(distance<0?'back':'forward').click()}
  },{passive:false});
}
function setExplorerOption(key,value){
  explorerOptions[key]=value;
  applyExplorerAppearance();syncExplorerOptions();
  savePreferences({display:{[key]:value}});
  if(key==='single')syncExplorerOpenHints();
  if(key==='scale'||key==='font')window.dispatchEvent(new Event('resize'));
  if(key==='across'){tabTravel.back.length=tabTravel.forward.length=0;updateTabActions()}
  if(key==='folders'&&sortFolders){sortFolders='';persistExplorerLayout()}
  if(['folders','protected','dotfiles'].includes(key)&&!mutating)navigate(path,{remember:false,followSelection:key==='folders'});
  if(['dates','units'].includes(key))syncRecycleDisplay();
  if(key==='units')refreshExplorerSizeUnits();
  if(['dates','network','sizes','checks'].includes(key)){
    detailsItem=null;
    if(!loading&&!mutating)render();
  }
}
function syncExplorerOptions(){
  if(!optionsReady)return;
  const values={...explorerOptions,sidebar:!sidebarCollapsed,details:detailsPaneOpen,density:defaultSizing.listDensity,
    pagination:!showAll,pageSize,
    size:defaultSizing.tileSize,sort:defaultSort,order:defaultOrder,group:shouldGroupEntries(),tree:inlineFolders};
  for(const el of document.querySelectorAll('[data-explorer-option]')){
    const key=el.dataset.explorerOption,value=values[key];
    if(el.type==='checkbox')el.checked=key.startsWith('col-')?listColumns.includes(key.slice(4)):value===true||value==='on';
    else if(key==='accent'&&value.startsWith('#'))el.value='custom';
    else el.value=value;
    if(el.type==='range')el.nextElementSibling.textContent=value+(key==='size'?' px':'%');
  }
  const columns=$('option-resetColumns').closest('.settings-card');
  const order=[...listColumns,...Object.keys(explorerColumns).filter(key=>!listColumns.includes(key))];
  order.forEach((key,index)=>{
    const row=$('option-col-'+key).closest('.settings-row');
    if(columns.children[index]!==row)columns.insertBefore(row,columns.children[index]);
    row.querySelector('.column-up').disabled=index===0||index>=listColumns.length;
    row.querySelector('.column-down').disabled=index>=listColumns.length-1;
  });
  $('option-hover').disabled=!optionOn('single');
  $('option-pageSize').disabled=showAll;
  $('option-dotfiles').disabled=showHidden;
  $('option-network').disabled=!showThumbnails;
  $('option-color').hidden=!explorerOptions.accent.startsWith('#');
  if(!$('option-color').hidden)$('option-color').value=explorerOptions.accent;
  $('optionWallpaperPreview').style.opacity=Number(explorerOptions.opacity)/100;
  $('option-undo').disabled=!layoutUndo;
  const empty=!$('listingScroll').classList.contains('has-wallpaper');
  $('option-clearImage').disabled=$('option-opacity').disabled=empty;
  $('optionWallpaperPreview').hidden=empty;
  $('option-clearLayouts').disabled=layoutSettingsBusy||!folderLayouts.size;
  const density=savedListDensity(rememberedLayout(root,path));
  const override=$('option-inheritDensity').closest('.settings-row');
  override.hidden=!density;
  if(density)setExplorerCopy(override.querySelector('.settings-copy>span'),'此目录单独设置为“{density}”',{density:()=>explorerText(listDensityLabels[density])});
}
function resetExplorerPanels(undo){
  const next=undo?layoutUndo:{sidebarCollapsed:false,detailsPane:false,toolsFirst:'off',tabs:'on',tools:'on'};
  if(!next)return;
  layoutUndo=undo?null:{sidebarCollapsed,detailsPane:detailsPaneOpen,toolsFirst:explorerOptions.toolsFirst,tabs:explorerOptions.tabs,tools:explorerOptions.tools};
  sidebarCollapsed=next.sidebarCollapsed;detailsPaneOpen=next.detailsPane;
  const display={toolsFirst:next.toolsFirst,tabs:next.tabs,tools:next.tools};
  Object.assign(explorerOptions,display);applySidebar();updateDetailsPane();applyExplorerAppearance();syncExplorerOptions();
  saveDisplayOption({sidebarCollapsed,detailsPane:detailsPaneOpen,display});
}
function initializeExplorerOptions(){
  if(optionsReady)return;
  function group(parent,text){
    const heading=document.createElement('h3'),card=document.createElement('div');
    heading.className='settings-group-heading';setExplorerCopy(heading,text);
    card.className='settings-card';$(parent).append(heading,card);return card;
  }
  function row(card,text,hint,control=true){
    const label=document.createElement(control?'label':'div'),copy=document.createElement('span'),title=document.createElement('span');
    label.className='settings-row';copy.className='settings-copy';setExplorerCopy(title,text);copy.append(title);
    if(hint){const help=document.createElement('small');setExplorerCopy(help,hint);copy.append(help)}
    label.append(copy);card.append(label);return label;
  }
  function input(card,key,text,type,choices,action,hint){
    const el=document.createElement(type==='select'?'select':'input');
    el.id='option-'+key;el.dataset.explorerOption=key;
    if(type==='select')for(const [value,name] of Object.entries(choices)){
      const opt=document.createElement('option');opt.value=value;setExplorerCopy(opt,name);el.append(opt);
    }else el.type=type;
    const column=key.startsWith('col-');
    const wrap=row(card,text,hint,!column);wrap.append(el);
    if(column)explorerHint(el,text);
    if(type==='checkbox')el.setAttribute('role','switch');
    if(type==='range'){
      Object.assign(el,choices);const output=document.createElement('output');output.htmlFor.add(el.id);wrap.append(output);
      el.oninput=()=>{
        output.textContent=el.value+(key==='size'?' px':'%');
        if(key==='opacity')$('optionWallpaperPreview').style.opacity=Number(el.value)/100;
      };
    }
    el.onchange=()=>{
      const value=type==='checkbox'?el.checked:el.value;
      if(action)action(value);else setExplorerOption(key,type==='checkbox'?(value?'on':'off'):value);
      syncExplorerOptions();
    };return el;
  }
  const toggle=(card,key,text,action,hint)=>input(card,key,text,'checkbox',null,action,hint);
  const choose=(card,key,text,choices,action)=>input(card,key,text,'select',choices,action);
  function buttons(card,text,items,hint){
    const wrap=row(card,text,hint,false),actions=document.createElement('div');actions.className='explorer-option-buttons';
    for(const [key,label,fn] of items){
      const btn=document.createElement('button');btn.id='option-'+key;btn.type='button';setExplorerCopy(btn,label);btn.onclick=fn;actions.append(btn);
    }
    wrap.append(actions);return actions;
  }
  const visual=group('generalAppearance','资源管理器外观');
  choose(visual,'darkStyle','深色模式样式',{gray:'深灰',black:'纯黑'});
  const color=document.createElement('input');color.id='option-color';color.type='color';color.value='#23765e';
  explorerHint(color,'自定义强调色');color.onchange=()=>setExplorerOption('accent',color.value);
  const accent=choose(visual,'accent','资源管理器强调色',{default:'跟随工具箱',system:'系统强调色',custom:'自定义强调色'},
    value=>setExplorerOption('accent',value==='custom'?color.value:value));
  accent.parentElement.htmlFor=accent.id;accent.parentElement.append(color);
  choose(visual,'material','导航区域背景',{solid:'纯色',soft:'柔和',gradient:'渐变',glass:'毛玻璃'});
  input(visual,'tint','背景着色强度','range',{min:0,max:100,step:1});
  const file=document.createElement('input');file.type='file';file.accept='image/jpeg,image/png,image/webp';file.hidden=true;
  file.onchange=()=>{importExplorerWallpaper(file.files[0]);file.value=''};
  const bg=buttons(visual,'文件列表背景',[['image','选择图片',()=>file.click()],['clearImage','清除',()=>{
    try{localStorage.removeItem(wallpaperKey);showExplorerWallpaper(null);syncExplorerOptions()}catch{say('保存失败，请重试。',true)}
  }]],'背景图片仅保存在当前浏览器中。');
  const swatch=document.createElement('span');swatch.id='optionWallpaperPreview';bg.prepend(swatch,file);
  swatch.style.backgroundImage=$('listingScroll').style.getPropertyValue('--explorer-image');
  input(visual,'opacity','图片不透明度','range',{min:0,max:100,step:1});
  const family=input(visual,'font','资源管理器字体','text',null,value=>{
    if(value.trim()&&!/^[\p{L}\p{M}\p{N} ._-]+$/u.test(value)){say('保存失败，请重试。',true);return}
    setExplorerOption('font',value.trim());
  },'输入本机字体名称，留空跟随工具箱。');
  family.maxLength=64;family.placeholder='Segoe UI';
  choose(visual,'scale','资源管理器缩放',{90:'90%',100:'100%',110:'110%',125:'125%'});
  input(visual,'density','列表密度','select',listDensityLabels,setDefaultListDensity,
    '调整详细列表的行高。当前目录同步更新，其他目录保留单独设置的密度。');
  buttons(visual,'列表密度',[['inheritDensity','跟随默认密度',()=>{
    setDefaultListDensity(defaultSizing.listDensity);
    $('option-density').focus();
  }]]);
  const panels=group('generalAppearance','区域布局');
  toggle(panels,'sidebar','显示侧边栏',value=>{sidebarCollapsed=!value;applySidebar();saveDisplayOption({sidebarCollapsed})});
  toggle(panels,'tabs','显示标签栏');
  toggle(panels,'tools','显示操作栏');
  toggle(panels,'toolsFirst','将操作栏移到地址栏上方');
  buttons(panels,'区域布局',[['reset','恢复默认布局',()=>resetExplorerPanels(false)],['undo','撤销重置',()=>resetExplorerPanels(true)]]);
  const [shown,navigation]=$('explorerBrowseOptions').querySelectorAll('.settings-card');
  toggle(shown,'dotfiles','将点号开头的名称视为隐藏项目',null,'关闭显示隐藏项目后生效。');
  if(boot.Platform==='windows')toggle(shown,'protected','显示 Windows 系统项目');
  toggle(shown,'network','显示网络位置的缩略图');
  toggle(shown,'sizes','自动计算目录大小');
  buttons(shown,'缩略图缓存',[['cache','性能与缓存',()=>$('generalTabPerformance').click()]]);
  toggle(navigation,'single','单击打开文件和文件夹');
  toggle(navigation,'hover','悬停选中项目',null,'仅在单击打开时生效。');
  toggle(navigation,'checks','始终显示选择框');
  toggle(navigation,'status','显示底部项目统计');
  toggle(navigation,'across','跨标签页后退与前进',null,'当前标签页没有更多历史记录时切换标签页。');
  toggle(navigation,'swipe','触控板横向滑动后退或前进');
  toggle(navigation,'details','显示预览与详情',toggleDetailsPane);
  const layout=$('explorerLayoutSettings').querySelector('.settings-card');
  if(windowsShellEnabled())toggle(layout,'recent','在「此电脑」显示最近使用的文件',enabled=>explorerHomePage.setVisible(enabled),
    '需要同时开启 Windows 的最近文件记录和显示。关闭此项会停止读取，不会清空记录。');
  toggle(layout,'pagination','分页显示',enabled=>setExplorerPagination(pageSize,!enabled),
    '关闭后一次显示全部项目，方便全选和框选。大目录会占用更多内存。');
  choose(layout,'pageSize','每页显示条数',Object.fromEntries(explorerPageSizes.map(size=>[size,size+' 条'])),
    value=>setExplorerPagination(Number(value),false));
  input(layout,'size','默认图标大小','range',{min:140,max:420,step:20},value=>{
    defaultSizing.tileSize=Number(value);
    if(!rememberedLayout(root,path)){tileSize=defaultSizing.tileSize;applyExplorerSizing()}
    saveDisplayOption({tileSize:defaultSizing.tileSize});
  });
  function changeSort(sort,order){
    defaultSort=sort;defaultOrder=order;saveDisplayOption({sort,order});
    if(!rememberedLayout(root,path)&&!mutating){
      sortKey=sort;sortOrder=order;updateExplorerSort();navigate(path,{remember:false,followSelection:true});
    }
  }
  choose(layout,'sort','默认排序依据',{name:'名称',modified:'修改时间',type:'类型',size:'文件大小',count:'数量','total-count':'总数量',created:'创建时间',extension:'扩展名',attributes:'属性','image-size':'图像尺寸'},key=>changeSort(key,defaultOrder));
  choose(layout,'order','默认排序方向',{asc:'升序',desc:'降序'},order=>changeSort(defaultSort,order));
  choose(layout,'folders','文件夹顺序',{always:'始终置顶',first:'降序时置底',mixed:'与文件混排'});
  buttons(layout,'所有目录布局',[['clearLayouts','清除全部记忆',async()=>{
    if(!await window.hamsterConfirm(explorerText('清除所有目录的布局记忆？此操作无法撤销。'),{confirmText:'清除',danger:true}))return;
    writeLayoutSetting({forgetLayouts:true},()=>{folderLayouts.clear();restoreCurrentExplorerLayout();syncExplorerOptions()},'已清除所有目录的布局记忆。');
  }]]);
  if(local&&!boot?.Remote&&window.explorerSearch)buttons(layout,'搜索',[['searchOptions','搜索设置',()=>window.explorerSearch.settings()]]);
  const details=group('generalBrowse','详细列表');
  choose(details,'dates','日期和时间',{short:'精确到分',full:'精确到秒'});
  choose(details,'units','大小单位',{binary:'KiB / MiB (1024)',decimal:'KB / MB (1000)'});
  const mirror=id=>value=>{$(id).checked=value;$(id).dispatchEvent(new Event('change'))};
  toggle(details,'group','分组显示',mirror('layoutGroupEntries'));
  toggle(details,'tree','在列表中展开文件夹',mirror('layoutInlineFolders'));
  const columns=group('generalBrowse','显示的列');
  const applyColumns=()=>{syncExplorerColumns();saveDisplayOption({listColumns})};
  for(const [key,[label]] of Object.entries(explorerColumns)){
    const checkbox=toggle(columns,'col-'+key,label,value=>{
      listColumns=value?[...listColumns,key]:listColumns.filter(item=>item!==key);applyColumns();
    });
    const control=checkbox.parentElement;
    const labelNode=document.createElement('label');labelNode.htmlFor=checkbox.id;
    labelNode.append(control.firstElementChild);labelNode.className='settings-copy';control.prepend(labelNode);
    for(const step of [-1,1]){
      const move=button(step<0?'↑':'↓',()=>{
        const current=listColumns.indexOf(key),target=current+step;
        if(current<0||target<0||target>=listColumns.length)return;
        listColumns=[...listColumns];listColumns.splice(current,1);listColumns.splice(target,0,key);
        applyColumns();syncExplorerOptions();
        (move.disabled?checkbox:move).focus({preventScroll:true});
      },step<0?'column-up':'column-down');
      explorerHint(move,step<0?'上移一位':'下移一位');
      checkbox.before(move);
    }
  }
  buttons(columns,'详细列表',[['resetColumns','恢复默认列',()=>{
    listColumns=[...defaultExplorerColumns];listColumnWidths={};applyColumns();applyExplorerColumnWidths();saveExplorerColumnWidths();syncExplorerOptions();
  }]]);
  optionsReady=true;syncExplorerOptions();bindExplorerSwipe();
  for(const id of ['openGeneralSettings','generalTabBrowse','generalTabAppearance','browseDefaultView'])
    $(id).addEventListener(id==='browseDefaultView'?'change':'click',syncExplorerOptions);
}
