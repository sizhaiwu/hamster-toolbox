// Only local Explorer has an editable keymap. Shared-folder guests keep the
// built-in shortcuts and never subscribe to or write the owner's preferences.
(()=>{
  'use strict';
  const api=window.explorerShortcuts,defaults=explorerShortcutDefaults;
  const names={
    newTab:'新建标签页',closeTab:'关闭标签页',reopenTab:'重新打开关闭的标签页',split:'切换标签页分栏',
    prevTab:'切换到上一个标签页',nextTab:'切换到下一个标签页',tab9:'切换到最后一个标签页',
    search:'搜索当前目录',location:'编辑路径',recent:'最近访问的目录',refresh:'刷新当前目录',
    back:'后退',forward:'前进',up:'上一级',hidden:'显示或隐藏隐藏项目',
    newFolder:'新建文件夹',rename:'重命名',properties:'属性',remove:'移入回收站',removePermanent:'永久删除',selectAll:'全选当前页',cut:'剪切',
    copy:'复制',paste:'粘贴',undo:'撤销文件操作',redo:'重做文件操作'
  };
  const sections=[
    ['标签与分栏',['newTab','closeTab','reopenTab','split','prevTab','nextTab']],
    ['目录导航',['search','location','recent','refresh','back','forward','up','hidden']],
    ['文件操作',['newFolder','rename','properties','remove','removePermanent','selectAll','cut','copy','paste','undo','redo']],
    ['按位置切换标签页',Array.from({length:9},(_,index)=>'tab'+(index+1))]
  ];
  const name=id=>names[id]?explorerText(names[id]):explorerText('切换到第 {number} 个标签页',{number:id.slice(3)});
  const overridesOf=map=>Object.fromEntries(Object.entries(map).filter(([id,keys])=>keys.join()!==defaults[id].join()));
  const modifiers=new Set(['Control','Alt','Shift','Meta','AltGraph']);
  // The desktop shell handles zoom, full screen, help, and hard reload before
  // the renderer sees these keys. Preserve system navigation and bin views too.
  const reserved=/^(?:Alt\+F4|Ctrl\+0|Ctrl\+Shift\+[12346RF]|Ctrl\+Alt\+Delete|Alt\+ArrowDown)$|(?:^|\+)(?:F1|F11|F12)$|^Alt\+Shift\+F4$|(?:Shift|Alt)\+F5$|^Ctrl\+Alt\+.*[FR]$/;
  function validKey(key){
    return typeof key==='string'&&!reserved.test(key)&&
      /^(?:(?:Ctrl\+(?:Alt\+)?|Alt\+)(?:Shift\+)?(?:[A-Z0-9]|Enter|Arrow(?:Up|Down|Left|Right)|PageUp|PageDown|Home|End|Insert|Delete|Backspace|F[2-9]|F10)|Ctrl\+(?:Shift\+)?Tab|Shift\+Delete|Delete|Backspace|Insert|F[2-9]|F10)$/.test(key);
  }
  function decode(overrides){
    const next={...defaults},seen=new Set();
    for(const id of Object.keys(defaults)){
      if(overrides&&Object.hasOwn(overrides,id)){
        const keys=overrides[id];
        if(!Array.isArray(keys)||keys.length>3||!keys.every(validKey))return null;
        next[id]=keys;
      }
      for(const key of next[id]){
        if(seen.has(key))return null;
        seen.add(key);
      }
    }
    return next;
  }

  let panel,groups,filter,feedback,resetAll,channel,capture,busy=false;
  const labelFor=(id,key,action)=>[name(id),key,explorerText(action)].filter(Boolean).join(' · ');
  function iconButton(text,label,run){
    const node=button(text,run);
    node.title=label;node.setAttribute('aria-label',label);
    return node;
  }
  function render(){
    const search=filter.value.trim().toLocaleLowerCase().replace(/\s+/g,'');
    const contents=document.createDocumentFragment();
    for(const [title,ids] of sections){
      const card=document.createElement('div');card.className='settings-card';
      for(const id of ids){
        const keys=api.bindings[id],label=name(id);
        if(search&&![label,...keys].some(text=>text.toLocaleLowerCase().replace(/\s+/g,'').includes(search)))continue;
        const row=document.createElement('div');row.className='shortcut-row';row.dataset.shortcut=id;
        const caption=document.createElement('span');caption.textContent=label;
        const actions=document.createElement('div');actions.className='shortcut-actions';
        keys.forEach((key,index)=>{
          const chip=document.createElement('span');chip.className='shortcut-chip';
          const edit=iconButton(key,labelFor(id,key,'修改快捷键'),()=>listen(edit,id,index));
          const remove=iconButton('×',labelFor(id,key,'移除快捷键'),()=>change(id,keys.filter(k=>k!==key)));
          chip.append(edit,remove);actions.append(chip);
        });
        if(keys.length<3){
          const add=iconButton(keys.length?'+':explorerText('未设置')+'  +',labelFor(id,'','添加快捷键'),()=>listen(add,id,keys.length));
          add.className='shortcut-add';actions.append(add);
        }
        if(defaults[id].join()!==keys.join()){
          const reset=iconButton('↶',labelFor(id,defaults[id].join(' / '),'恢复默认'),()=>change(id,defaults[id]));
          reset.className='shortcut-reset';actions.append(reset);
        }
        row.append(caption,actions);card.append(row);
      }
      if(card.childElementCount){
        const heading=document.createElement('h3');heading.className='settings-group-heading';heading.textContent=explorerText(title);
        contents.append(heading,card);
      }
    }
    if(!contents.childElementCount)contents.append(explorerMessage('没有匹配的快捷键'));
    groups.replaceChildren(contents);
    resetAll.disabled=busy||!Object.keys(overridesOf(api.bindings)).length;
    groups.inert=busy;
  }
  function status(text,values,confirm,run){
    feedback.hidden=!text;feedback.replaceChildren();
    if(!text)return;
    feedback.append(explorerMessage(text,values));
    if(run){
      const accept=explorerAction(confirm,()=>{status('');run()},'primary');
      const cancel=explorerAction('取消',()=>status(''));
      feedback.append(accept,cancel);
    }
  }
  function cancelCapture(){
    if(!capture)return;
    capture.control.textContent=capture.previous;
    capture.control.removeAttribute('aria-pressed');
    capture=null;
  }
  function listen(control,id,index){
    if(busy)return;
    if(capture?.control===control){cancelCapture();status('');return}
    cancelCapture();status('');
    capture={control,id,index,previous:control.textContent};
    control.setAttribute('aria-pressed','true');
    control.textContent=explorerText('按下组合键…');control.focus();
  }
  function record(event){
    if(!capture)return;
    if(!panel.closest('dialog').open||panel.hidden||document.activeElement!==capture.control){cancelCapture();return}
    event.preventDefault();event.stopImmediatePropagation();
    if(event.key==='Escape'){cancelCapture();status('');return}
    if(event.isComposing||event.keyCode===229||event.repeat||modifiers.has(event.key))return;
    const key=explorerShortcutKey(event);
    if(event.getModifierState?.('AltGraph')||!validKey(key)){
      status('此快捷键不可用，请使用 Ctrl、Alt 组合键或功能键。');return;
    }
    const {id,index}=capture;
    cancelCapture();status('');
    const keys=[...api.bindings[id]];
    if(keys.includes(key))return;
    keys[index]=key;
    change(id,keys);
  }
  function change(id,keys){
    if(busy)return;
    const next={...api.bindings,[id]:keys},conflicts=[];
    for(const [other,assigned] of Object.entries(api.bindings)){
      if(other===id)continue;
      const overlap=assigned.filter(key=>keys.includes(key));
      if(!overlap.length)continue;
      next[other]=assigned.filter(key=>!overlap.includes(key));
      conflicts.push(explorerText('{key} 已用于“{action}”。',{key:overlap.join(' / '),action:name(other)}));
    }
    if(conflicts.length)status('{message}',{message:conflicts.join(' ')},'转移到此命令',()=>save(next,id));
    else save(next,id);
  }
  async function save(next,id){
    if(busy)return;
    cancelCapture();busy=true;groups.inert=true;resetAll.disabled=true;
    const shortcuts=overridesOf(next);
    status('正在保存…');
    const saved=await savePreferences({shortcuts});
    busy=false;
    if(saved){
      apply(next);
      channel?.postMessage(shortcuts);
    }
    render();
    status(saved?'快捷键已保存':'保存失败，请重试。');
    if(id&&panel.closest('dialog').open&&!panel.hidden)groups.querySelector('[data-shortcut="'+id+'"] button')?.focus({preventScroll:true});
  }
  function apply(bindings){
    api.bindings=bindings;
    for(const [id,element] of Object.entries({newTab:'newTab',newFolder:'newFolder',search:'openSearch',location:'explorerPathEdit',
        refresh:'refresh',back:'back',forward:'forward',up:'up',hidden:'layoutShowHidden',selectAll:'selectAll',
        cut:'cut',copy:'copy',paste:'paste',undo:'undoFile',redo:'redoFile',rename:'rename',properties:'detailsProperties',remove:'remove',removePermanent:'removePermanent'})){
      const node=$(element);
      if(!node)continue;
      const keys=bindings[id].map(key=>key.replace('Ctrl+','Control+')).join(' ');
      if(keys)node.setAttribute('aria-keyshortcuts',keys);else node.removeAttribute('aria-keyshortcuts');
      if(id==='hidden'){
        const tip=node.closest('label').querySelector('kbd');
        tip.textContent=api.label(id);tip.hidden=!keys;
      }else if(id!=='paste')api.hint(node,api.tips?.[element]||node.dataset.uiTitle||names[id],id);
    }
    window.dispatchEvent(new Event('hamster-explorer-shortcuts'));
  }
  api.initialize=overrides=>{
    if(panel)return;
    panel=$('generalShortcuts');
    if(!panel)return;
    groups=$('shortcutGroups');filter=$('shortcutFilter');feedback=$('shortcutFeedback');resetAll=$('shortcutResetAll');
    const tab=$('generalTabShortcuts');
    tab.hidden=false;
    tab.addEventListener('focus',()=>{if(!panel.hidden)render()});
    tab.addEventListener('click',()=>{cancelCapture();status('');render()});
    panel.closest('dialog').addEventListener('close',()=>{cancelCapture();status('')});
    filter.addEventListener('input',()=>{status('');render()});
    resetAll.onclick=()=>status('恢复所有资源管理器快捷键？',{},'恢复默认',()=>save(defaults));
    window.addEventListener('keydown',record,true);
    document.addEventListener('focusin',event=>{
      if(capture&&event.target!==capture.control){cancelCapture();status('')}
    },true);
    window.addEventListener('blur',cancelCapture);
    window.addEventListener('hamster-presentation-change',()=>{
      if(!panel.hidden){cancelCapture();status('');render()}
    });
    try{channel=new BroadcastChannel('hamster-explorer-shortcuts')}catch{/* Storage may be restricted. */}
    if(channel){
      channel.onmessage=event=>{
        const map=decode(event.data);
        if(!map||busy)return;
        cancelCapture();status('');apply(map);if(!panel.hidden)render();
      };
    }
    apply(decode(overrides)||defaults);
  };
  api.customOpenHint=()=>{
    const ids=['rename','remove','removePermanent','back'];
    if(!ids.some(id=>api.bindings[id].join()!==defaults[id].join()))return '';
    return ids.map(id=>name(id)+' '+(api.label(id)||explorerText('未设置'))).join(' · ');
  };
  api.help=()=>Object.keys(overridesOf(api.bindings)).length
    ?sections.flatMap(([,ids])=>ids.map(id=>[name(id),api.label(id).replaceAll('+',' + ')||explorerText('未设置')])):null;
  // Electron handles Ctrl+F in the main process. Route its find command
  // through the same keymap, including recording and focused split panes.
  api.desktopFind=()=>{
    const focus=document.activeElement;
    if(focus?.matches('iframe.explorer-pane')&&focus.contentWindow?.explorerShortcuts)return focus.contentWindow.explorerShortcuts.desktopFind();
    if($('app').hidden||window.toolboxDesktopMedia?.standalone||!capture&&document.querySelector('dialog[open]'))return false;
    (focus||document).dispatchEvent(new KeyboardEvent('keydown',{key:'f',code:'KeyF',ctrlKey:true,cancelable:true,bubbles:true}));
    return true;
  };
})();
