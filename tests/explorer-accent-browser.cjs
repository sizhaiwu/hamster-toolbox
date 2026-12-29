// Run from the repository root with Playwright and Chrome. No live files or service are used.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {setup,wait}=require('./explorer-check.cjs');

// Let the usual Explorer fixture build the actual elements and apply saved preferences.
// Use the same stylesheet order as the desktop app, including its shared theme override.
async function render(page,accent){
 const value={version:1,view:'list',favorites:['E:\\demo','E:\\other'],display:{accent}};
 const systemFavorites=[{Name:'Demo',Path:'E:\\demo',Kind:'folder'}];
 const tabs=['E:\\demo','F:\\demo','G:\\图片和视频'].map((path,i)=>({id:'folder'+i,root:'',path}));
 const workspace=JSON.stringify({version:1,tabs,active:tabs[0].id});
 const {w,d,$,errors}=setup(true,{workspace,preferencesStore:{value},windowsShell:true,systemFavorites});
 try{
  await wait(()=>$('entries').childElementCount,'initial folder');
  await wait(()=>d.querySelector('#entries.list .entry')&&d.querySelector('#favorites .active'),'folder and active shortcut');
  $('searchRecursive').setAttribute('checked','');
  $('entries').querySelector('.entry-open').click();
  $('selectMode').click();
  $('directorySearch').hidden=false;
  Object.defineProperty(d.querySelector('.explorer-command-bar'),'clientWidth',{value:1100});
  w.dispatchEvent(new w.Event('resize'));
  assert.deepEqual(errors,[]);
  const styles=[...d.querySelectorAll('link[rel=stylesheet]')].map(link=>link.getAttribute('href').split('/').pop());
  styles.push('ui-presentation.css');
  d.querySelectorAll('script,link,img').forEach(node=>node.remove());
  await page.setContent('<!doctype html>'+d.documentElement.outerHTML);
  await page.addStyleTag({content:styles.map(name=>fs.readFileSync('web/'+name,'utf8')).join('\n')});
 }finally{w.close()}
}
async function colors(page,selector){
 return page.locator(selector).first().evaluate(node=>{
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  function rgb(color){
   ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
   return Array.from(ctx.getImageData(0,0,1,1).data);
  }
  const style=getComputedStyle(node);
  return {bg:rgb(style.backgroundColor),fg:rgb(style.color)};
 });
}
function contrast({bg,fg}){
 const l=rgb=>rgb.slice(0,3).reduce((sum,v,i)=>{
  const n=v/255;
  return sum+[.2126,.7152,.0722][i]*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
 },.05);
 return Math.max(l(bg),l(fg))/Math.min(l(bg),l(fg));
}
async function check(page,theme,accent){
 const same=(actual,expected,label)=>assert(actual.every((v,i)=>Math.abs(v-expected[i])<=1),label+' '+actual+' vs '+expected);
 await page.mouse.move(0,0);
 await page.evaluate(([theme,accent])=>Object.assign(document.documentElement.dataset,{uiTheme:theme,uiAccent:accent}),[theme,accent]);
 const row='#entries .entry.selected',other='#entries .entry:not(.selected)';
 const selected=(await colors(page,row)).bg;
 const upload=await colors(page,'#upload');
 assert(contrast(upload)>=4.5,'upload button text remains readable');
 assert.deepEqual(upload,await colors(page,'#uploadFolder'),'file and folder uploads share a neutral menu style');
 for(const selector of ['#favorites button.active','.system-favorite.active','#selectMode','.search-scope-control','.layout-shortcut[aria-pressed=true]','.browser-tab.active']){
  const state=await colors(page,selector);
  same(state.bg,selected,selector+' uses the selected tint');
  if(selector!=='.browser-tab.active')assert(contrast(state)>=4.5,selector+' contrast '+contrast(state));
 }
 await page.locator(other+' .entry-open').first().hover();
 const hover=(await colors(page,other)).bg;
 assert.equal((await colors(page,other+' .entry-open')).bg[3],0,'nested button does not obscure the row');
 await page.locator(row+' .entry-open').hover();
 const selectedHover=(await colors(page,row)).bg;
 assert.notDeepEqual(hover,selected);
 assert.notDeepEqual(selectedHover,selected);
 for(const selector of ['#favorites button.active','.search-scope-control','.layout-shortcut[aria-pressed=true]','.browser-tab.active']){
  await page.locator(selector).hover();
  same((await colors(page,selector)).bg,selectedHover,selector+' keeps the selected state on hover');
 }
 for(const selector of ['#favorites .location-button:not(.active)','#roots .computer-drive','#copy','#moreActions>summary']){
  await page.locator(selector).hover();
  same((await colors(page,selector)).bg,hover,selector+' uses the hover tint');
 }
 const idle=page.locator('.browser-tab.has-location:not(.active)');
 const close=idle.locator('.tab-close'),badge=idle.locator('.drive-context');
 const before=await badge.boundingBox();
 assert.equal(await close.evaluate(el=>getComputedStyle(el).opacity),'0');
 await idle.hover();
 same((await colors(page,'.browser-tab.has-location:not(.active)')).bg,hover,'inactive tab hover follows the theme');
 assert.equal(await close.evaluate(el=>getComputedStyle(el).opacity),'1');
 await idle.locator('.tab-more').hover();
 assert.deepEqual(await badge.boundingBox(),before,'drive badge stays put as actions appear');
 return {selected,hover,selectedHover};
}
async function compactTabs(page){
 await render(page,'default');
 await page.evaluate(()=>{
  document.querySelector('#sidebar').hidden=true;
  document.querySelector('#app').style.setProperty('--explorer-zoom','1.25');
  for(const button of document.querySelectorAll('.tab-scroll'))button.hidden=false;
 });
 for(const width of [390,320,270]){
  await page.setViewportSize({width,height:720});
  const tab=page.locator('.browser-tab.active');
  const name=await tab.locator('.location-name').boundingBox();
  const badge=await tab.locator('.drive-context').boundingBox();
  const more=await tab.locator('.tab-more').boundingBox();
  const close=await tab.locator('.tab-close').boundingBox();
  assert(name.width>14&&name.x+name.width<=badge.x&&badge.x+badge.width<=more.x&&more.x+more.width<=close.x,'label and actions fit at '+width);
  assert.equal(await tab.locator('.tab-more').evaluate(el=>getComputedStyle(el).opacity),'1','touch users can always access the menu');
  assert.equal(await tab.evaluate(el=>getComputedStyle(el).borderBottomWidth),'0px');
  assert.equal(await page.locator('#fileTabs').evaluate(el=>el.clientHeight),await page.locator('#fileTabs').evaluate(el=>el.offsetHeight));
 }
}
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1680,height:920}});
  page.setDefaultTimeout(3000);
  for(const accent of ['default','#be3368','#fff000','#0c1322']){
   await render(page,accent);
   const symbol=await page.locator('.browser-tab.active .symbol-folder').boundingBox();
   assert(symbol.width>=14&&symbol.width<24&&symbol.height<24,'folder icon stays inside compact tabs');
   for(const theme of ['light','dark']){
    const blue=await check(page,theme,'blue'),orange=await check(page,theme,'orange');
    if(accent==='default'){
     for(const key of Object.keys(blue))assert.notDeepEqual(blue[key],orange[key],key+' follows General Settings');
    }else assert.deepEqual(blue,orange,'custom accent takes precedence');
   }
  }
  await compactTabs(await browser.newPage({isMobile:true,hasTouch:true}));
  console.log('PASS: Explorer accents, dark and light hover, selection, toolbar contrast and compact desktop/touch tabs');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
