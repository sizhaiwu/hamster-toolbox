const assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const dom=new JSDOM('<!doctype html><input id="other"><div id="generalWindow"></div>',{url:'http://localhost/',runScripts:'outside-only'}),w=dom.window,d=w.document;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));let command,calls=[],hold=false,release;
w.hamsterDesktop={settings:async()=>({zoom:100}),onChange(){},onCommand:fn=>command=fn,stopFind:async()=>calls.push({stop:true}),find:async(text,forward,revision)=>{calls.push({text,forward,revision});d.getElementById('other').focus();if(hold)await new Promise(resolve=>release=resolve);command({action:'find-result',revision,matches:3,activeMatchOrdinal:1});return calls.length}};
w.eval(fs.readFileSync('web/desktop-experience.js','utf8'));
const key=(field,value,extra={})=>field.dispatchEvent(new w.KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true,...extra}));
(async()=>{
 command({action:'find'});const field=d.querySelector('.desktop-find input'),bar=field.parentElement;
 for(const char of 'alpha'){field.value+=char;field.setSelectionRange(field.value.length,field.value.length);field.dispatchEvent(new w.InputEvent('input',{bubbles:true}));await wait(220);assert.equal(d.activeElement,field)}
 assert.equal(calls.length,0,'typing must not start/stop native search or disrupt IME');assert.equal(field.value,'alpha');assert.equal(field.selectionStart,5);
 key(field,'Enter');await wait(0);assert.equal(calls.at(-1).text,'alpha');assert.equal(d.activeElement,field,'submit must restore input focus');assert.equal(field.selectionStart,5);
 const before=calls.length;field.dispatchEvent(new w.CompositionEvent('compositionstart'));
 for(const text of ['c','ca','cang','仓鼠']){field.value=text;field.dispatchEvent(new w.InputEvent('input',{isComposing:true}));await wait(220);assert.equal(calls.length,before,'native start/stop during composition can cancel the OS candidate window')}
 key(field,'Escape',{isComposing:true});assert(!bar.hidden);key(field,'Enter',{isComposing:true});assert.equal(calls.length,before,'candidate commit must not submit');
 field.dispatchEvent(new w.CompositionEvent('compositionend'));field.dispatchEvent(new w.InputEvent('input'));await wait(220);assert.equal(calls.length,before,'commit must not immediately steal IME focus');key(field,'Enter',{keyCode:229});assert.equal(calls.length,before,'legacy IME commit must not submit');key(field,'Escape',{keyCode:229});assert(!bar.hidden);
 key(field,'Enter');await wait(0);assert.equal(calls.at(-1).text,'仓鼠');assert.equal(d.activeElement,field);key(field,'Enter',{shiftKey:true});await wait(0);assert.equal(calls.at(-1).forward,false);
 field.value='中文';field.dispatchEvent(new w.InputEvent('input'));[...bar.querySelectorAll('button')].find(b=>b.textContent==='查找').click();await wait(0);assert.equal(calls.at(-1).text,'中文','mouse search must submit');
 hold=true;field.value='old';key(field,'Enter');await wait(0);field.focus();field.value='new';field.dispatchEvent(new w.InputEvent('input'));release();await wait(0);assert.equal(field.value,'new');assert.equal(bar.querySelector('small').textContent,'Enter 查找','old result must not replace the new query status');
 key(field,'Escape');assert(bar.hidden);const stopped=calls.length;await wait(220);assert.equal(calls.length,stopped);command({action:'find-result',revision:calls.findLast(c=>c.text)?.revision,matches:99,activeMatchOrdinal:99});assert(bar.hidden);
 command({action:'find'});hold=true;key(field,'Enter');await wait(0);const other=d.getElementById('other');other.dispatchEvent(new w.Event('pointerdown',{bubbles:true}));other.focus();release();await wait(0);assert.equal(d.activeElement,other,'late search stole focus after an outside click');
 w.addEventListener('hamster-explorer-find',event=>{event.preventDefault();other.focus()},{once:true});
 command({action:'find'});assert(bar.hidden);assert.equal(d.activeElement,other,'Explorer owns its search shortcut');
 console.log('PASS desktop find: no native calls during typing/IME/commit, Enter and button submit, legacy IME keys, restored caret/focus, Shift+Enter, stale results, close and outside focus');
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>w.close());
