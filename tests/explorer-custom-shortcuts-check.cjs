'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {setup,wait}=require('./explorer-check.cjs');

async function open(ctx,prefs,options={}){
  const t=setup(true,{globalFeedback:true,preferencesStore:prefs,...options});
  ctx.after(()=>t.w.close());
  const {$,w,d}=t;
  await wait(()=>$('entries').children.length&&!$('generalTabShortcuts').hidden,'initial Explorer');
  t.settings=()=>{$('openGeneralSettings').click();$('generalTabShortcuts').click()};
  t.key=(key,mods={})=>{
    const event=new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...mods});
    d.activeElement.dispatchEvent(event);return event.defaultPrevented;
  };
  t.row=id=>d.querySelector('[data-shortcut="'+id+'"]');
  t.edit=id=>t.row(id).querySelector('.shortcut-chip button').click();
  t.saved=()=>wait(()=>$('shortcutFeedback').textContent==='快捷键已保存','save keyboard preferences');
  return t;
}

test('Keymap editing rejects reserved keys and IME, transfers conflicts with confirmation and persists overrides only',async ctx=>{
  const prefs={},t=await open(ctx,prefs),{$,w}=t;
  t.settings();assert.equal($('generalShortcuts').hidden,false);
  t.edit('newTab');t.key('k',{ctrlKey:true,isComposing:true});
  assert(t.key('F11'));assert($('shortcutFeedback').textContent.includes('不可用'));
  assert(t.key('F5',{ctrlKey:true,shiftKey:true}));assert($('shortcutFeedback').textContent.includes('不可用'));
  assert(t.key('Escape'));assert($('generalSettingsDialog').open);assert(!prefs.value?.shortcuts);
  t.edit('newTab');t.key('w',{ctrlKey:true});
  assert($('shortcutFeedback').textContent.includes('关闭标签页'));assert(!prefs.value?.shortcuts);
  $('shortcutFeedback').querySelector('button:last-child').click();
  assert.equal(w.explorerShortcuts.label('newTab'),'Ctrl+T');
  t.edit('newTab');t.key('w',{ctrlKey:true});$('shortcutFeedback').querySelector('button.primary').click();await t.saved();
  assert.deepEqual(prefs.value.shortcuts,{newTab:['Ctrl+W'],closeTab:['Ctrl+F4']});
  assert.equal($('newTab').getAttribute('aria-keyshortcuts'),'Control+W');
  $('closeGeneralSettings').click();
  assert.equal(t.key('t',{ctrlKey:true}),false);
  assert(t.key('w',{ctrlKey:true}));
  await wait(()=>$('fileTabs').children.length===2,'reassigned shortcut creates a tab');
  const restarted=await open(ctx,prefs);
  assert.equal(restarted.w.explorerShortcuts.label('newTab'),'Ctrl+W');
  restarted.settings();
  restarted.$('shortcutResetAll').click();restarted.$('shortcutFeedback').querySelector('button.primary').click();
  await restarted.saved();assert.deepEqual(prefs.value.shortcuts,{});
  assert.equal(restarted.w.explorerShortcuts.label('closeTab'),'Ctrl+W / Ctrl+F4');
});

test('New shortcuts work in the focused context; search, disabled commands, secondary keys and individual reset',async ctx=>{
  const prefs={},t=await open(ctx,prefs),{$,w}=t;
  let split=0,forwarded;
  w.explorerPanes={toggle:()=>split++,hostAction:()=>false};
  t.settings();
  t.edit('split');t.key('g',{ctrlKey:true});await t.saved();
  t.row('search').querySelector('.shortcut-add').click();t.key('F3');await t.saved();
  t.row('rename').querySelector('.shortcut-chip button:last-child').click();await t.saved();
  assert.deepEqual(prefs.value.shortcuts,{split:['Ctrl+G'],search:['Ctrl+F','F3'],rename:[]});
  $('closeGeneralSettings').click();
  assert(!w.explorerShortcuts.customOpenHint().includes('F2'));
  assert(t.key('g',{ctrlKey:true}));assert.equal(split,1);
  w.explorerPanes.hostAction=id=>{forwarded=id;return true};
  assert(t.key('g',{ctrlKey:true}));assert.equal(forwarded,'split');assert.equal(split,1);
  assert(t.key('F3'));assert.equal(t.d.activeElement,$('search'));
  assert(!t.key('Backspace'));assert(!t.key('F2'));assert(!t.key('Delete'));
  t.settings();
  $('shortcutFilter').value='Ctrl+g';$('shortcutFilter').dispatchEvent(new w.Event('input'));
  assert.equal(t.d.querySelectorAll('.shortcut-row').length,1);
  t.row('split').querySelector('.shortcut-reset').click();await t.saved();
  assert.equal(w.explorerShortcuts.label('split'),'Ctrl+Shift+S');
  assert.equal(t.d.querySelectorAll('.shortcut-row').length,0);
});

test('A tab shortcut cannot intercept ordinary text edits in the search field',async ctx=>{
  const t=await open(ctx,{value:{shortcuts:{newTab:['Ctrl+A','Delete','Backspace'],selectAll:[],remove:[],back:['Alt+ArrowLeft']}}});
  assert.equal(t.w.explorerShortcuts.label('newTab'),'Ctrl+A / Delete / Backspace');
  t.$('search').focus();
  assert(!t.key('a',{ctrlKey:true}));assert(!t.key('Delete'));assert(!t.key('Backspace'));
  assert.equal(t.$('fileTabs').children.length,1);
  t.$('search').blur();assert(t.key('a',{ctrlKey:true}));
  await wait(()=>t.$('fileTabs').children.length===2,'tab command outside text input');
});

test('The permanent-delete binding is separate and still confirms after reassignment',async ctx=>{
  const prefs={},t=await open(ctx,prefs),{$,w}=t;
  assert.equal(w.explorerShortcuts.label('remove'),'Delete');
  assert.equal(w.explorerShortcuts.label('removePermanent'),'Shift+Delete');
  t.settings();t.edit('removePermanent');t.key('F8');await t.saved();
  assert.deepEqual(prefs.value.shortcuts,{removePermanent:['F8']});
  $('closeGeneralSettings').click();
  $('location').value='E:\\demo';$('go').click();
  await wait(()=>!$('newFolder').disabled,'directory');
  const item=t.d.querySelectorAll('.entry-open')[1];item.click();item.focus();
  assert(!t.key('Delete',{shiftKey:true}));assert(!$('deleteDialog').open);
  assert(t.key('F8'));assert($('deleteDialog').open);
  $('deleteCancel').click();
  assert(!t.calls.some(c=>c.route==='mutate'));
});

test('A failed update keeps the old binding. The guest cannot change the owner map.',async ctx=>{
  const t=await open(ctx,{}, {preferenceHook:({body})=>body.shortcuts?{ok:false,status:400,text:async()=>'disk full'}:null});
  t.settings();t.edit('rename');t.key('F6');
  await wait(()=>t.$('shortcutFeedback').textContent.includes('保存失败'),'write failure');
  assert.equal(t.w.explorerShortcuts.label('rename'),'F2');
  const guest=setup(false,{globalFeedback:true});ctx.after(()=>guest.w.close());
  await wait(()=>guest.$('entries').children.length,'guest load');
  assert(guest.$('generalTabShortcuts').hidden);
  assert(guest.$('generalShortcuts').hidden);
  assert(!guest.calls.some(c=>c.route==='preferences'));
});
