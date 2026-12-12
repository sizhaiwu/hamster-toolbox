// Browser layout regression. Uses an isolated profile and synthetic Docker hosts.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const playwright=require(process.env.PLAYWRIGHT_MODULE||'playwright');

(async()=>{
  const output=path.resolve('work/docker-mobile-layout');
  await fs.mkdir(output,{recursive:true});
  const data=await fs.mkdtemp(path.join(output,'profile-'));
  await fs.writeFile(path.join(data,'settings.json'),JSON.stringify({Version:1}));
  const executable=path.resolve(process.env.TOOLBOX_LAYOUT_EXE||'hamster-toolbox.exe');
  const server=spawn(executable,['-no-open','-tray=false','-port','0','-data',data],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  try{
    const address=await new Promise((resolve,reject)=>{
      let output='';
      const timer=setTimeout(()=>reject(Error('Layout server did not start')),15000);
      server.on('error',reject);
      server.stdout.on('data',chunk=>{
        output+=chunk;
        const match=output.match(/http:\/\/127\.0\.0\.1:\d+\/\?session=[a-f0-9]+/);
        if(match){clearTimeout(timer);resolve(match[0].replace('/?','/docker.html?'));}
      });
    });
    for(const engine of (process.env.LAYOUT_ENGINES||'chromium,webkit,firefox').split(',')){
      const browser=await playwright[engine].launch(engine==='chromium'?{channel:'chrome'}:{});
      try{
        for(const viewport of [{width:320,height:568},{width:390,height:844},{width:572,height:1064},{width:667,height:375},{width:760,height:568},{width:1440,height:900}]){
          const context=await browser.newContext({viewport});
          await context.route('**/docker.css',async route=>route.fulfill({contentType:'text/css',body:await fs.readFile('web/docker.css','utf8')}));
          await context.route('**/api/docker',route=>{
            const {Action}=route.request().postDataJSON();
            const response={hosts:{Hosts:[{ID:'local',Name:'本机 Docker · Synthetic host',Kind:'local'}],Connected:{local:false}},jobs:[]};
            return route.fulfill({json:response[Action]||{}});
          });
          await context.route('**/api/version-update',route=>route.fulfill({json:{State:'development'}}));
          const page=await context.newPage();
          page.setDefaultTimeout(7000);
          await page.goto(address);
          await page.waitForFunction(()=>window.hamsterPresentation&&document.querySelector('#hostSelect option'));
          for(const language of ['zh-CN','de','en']){
            await page.evaluate(language=>{
              hamsterPresentation.apply({language},false);
              const elements=[document.querySelector('#dockerSidebar'),...document.querySelectorAll('#dockerSidebar *')];
              for(const element of elements)element.style.removeProperty('font-size');
              const sizes=elements.map(element=>[element,parseFloat(getComputedStyle(element).fontSize)]);
              for(const [element,size] of sizes)element.style.fontSize=(size*1.5)+'px';
            },language);
            if(viewport.width<=760)await page.locator('#toggleNav').click();
            const bounds=await page.locator('#dockerSidebar').evaluate(sidebar=>{
              const rect=sidebar.getBoundingClientRect();
              const elements=[...sidebar.querySelectorAll('#dockerNav button,.workspace-return>*')];
              return {left:rect.left,right:rect.right,width:innerWidth,client:sidebar.clientWidth,scroll:sidebar.scrollWidth,
                children:elements.map(element=>{const box=element.getBoundingClientRect();return {id:element.id||element.dataset.page,left:box.left,right:box.right};})};
            });
            assert(bounds.left>=-1&&bounds.right<=bounds.width+1,JSON.stringify(bounds));
            assert(bounds.scroll<=bounds.client+1,`${engine} ${viewport.width} ${language} sidebar overflow: ${JSON.stringify(bounds)}`);
            assert(bounds.children.every(child=>child.left>=bounds.left-1&&child.right<=bounds.right+1),JSON.stringify(bounds));
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page overflow');
            if(viewport.width===390&&language==='zh-CN'){
              await page.locator('#dockerSidebar').evaluate(sidebar=>{sidebar.scrollTop=0;});
              await page.screenshot({path:path.join(output,engine+'-phone-top.png')});
            }
            const back=page.locator('#backToolbox');
            await back.scrollIntoViewIfNeeded();
            const footer=await back.boundingBox();
            assert(footer&&footer.y>=0&&footer.y+footer.height<=viewport.height+1,'footer is reachable by vertical scrolling');
            if(viewport.width===390&&language==='zh-CN')await page.screenshot({path:path.join(output,engine+'-phone.png')});
            if(viewport.width<=760){
              await page.locator('#navBackdrop').click({position:{x:viewport.width-12,y:12}});
              assert(await page.locator('#dockerSidebar').isHidden());
              await page.locator('#toggleNav').click();
              await page.locator('#dockerNav [data-page=containers]').click();
              assert(await page.locator('#dockerSidebar').isHidden(),'navigation closes mobile drawer');
            }
          }
          console.log('PASS',engine,viewport.width+'×'+viewport.height,'single-column navigation, 150% font, three languages, footer access and drawer controls');
          await context.close();
        }
      }finally{await browser.close();}
    }
  }finally{server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
