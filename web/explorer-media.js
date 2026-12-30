'use strict';

let imageViewer=null,imagePreviewMode='single',continuousImageCount=1,viewerHeaderTracking=false;
function viewerNotice(label,values){
  const message=document.createElement('span');
  setExplorerCopy(message,label,values);
  $('viewerHint').replaceChildren(message);
}
function showImagePreviewHint(compatible=false,neighborsFailed=false){
  const hint=$('viewerHint');
  const messages=[imagePreviewMode==='continuous'?'左右拼接相邻图片 · 点击两侧图片切换 · R / Shift+R 旋转':'滚轮 / 双指缩放 · 放大后拖动 · R / Shift+R 旋转 · ← ↑ / → ↓ 切换'];
  if(compatible)messages.unshift('兼容预览 · 下载可取得原图');
  if(neighborsFailed)messages.push('相邻图片暂不可用，可单独切换查看');
  hint.replaceChildren();
  for(const message of messages){
    if(hint.childElementCount)hint.append(' · ');
    const part=document.createElement('span');
    setExplorerCopy(part,message);hint.append(part);
  }
}

// Encoded bytes only, scoped to this page/session. Never persist private media.
const viewerImageCache=new Map(),viewerImagePending=new Map();
let viewerImageCacheBytes=0,viewerImageSourceCleanup=null,viewerImagePrefetch=null;
const viewerImageCacheLimit=16*1024*1024,viewerImageItemLimit=8*1024*1024;
function viewerImageKey(item,itemRoot){return JSON.stringify([itemRoot,item.Path,item.Version,item.Size,item.Modified])}
function retireViewerImage(entry){if(!entry)return;entry.retired=true;entry.decodedImage?.removeAttribute('src');entry.decodedImage=null;entry.decodedBytes=0;if(entry.url&&!entry.references){URL.revokeObjectURL(entry.url);entry.url=null}}
function desktopViewerImageURL(entry){if(!entry.url)entry.url=URL.createObjectURL(entry.blob);return entry.url}
async function jpegDimensions(blob){
  const data=new DataView(await blob.slice(0,524288).arrayBuffer());
  if(data.byteLength<4||data.getUint16(0)!==0xffd8)return;
  for(let p=2;p+4<data.byteLength;){
    if(data.getUint8(p)!==0xff)break;
    const marker=data.getUint8(p+1);
    if(marker===0xff){p++;continue}
    if(marker===0xda||marker===0xd9)break;
    if(marker===0x01||marker>=0xd0&&marker<=0xd7){p+=2;continue}
    const length=data.getUint16(p+2);
    if(length<2||p+2+length>data.byteLength)break;
    if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&length>=7)
      return {width:data.getUint16(p+7),height:data.getUint16(p+5)};
    p+=2+length;
  }
}
async function predecodeDesktopImage(key,blob,signal){
  if(!window.hamsterDesktop?.mediaSettings||!blob.type.includes('jpeg')||signal.aborted||typeof blob.slice!=='function')return;
  const entry=viewerImageCache.get(key);if(!entry||entry.decodedImage)return;
  try{
    const size=await jpegDimensions(blob),pixels=size&&size.width*size.height;
    const bytes=pixels*4,budget=32*1024*1024;if(!pixels||bytes>budget||signal.aborted||viewerImageCache.get(key)!==entry)return;
    const decoded=[...viewerImageCache.values()].filter(e=>e.decodedImage);let total=decoded.reduce((n,e)=>n+(e.decodedBytes||0),0);
    for(const previous of decoded){if(total+bytes<=budget&&decoded.filter(e=>e.decodedImage).length<2)break;previous.decodedImage.removeAttribute('src');previous.decodedImage=null;total-=previous.decodedBytes||0;previous.decodedBytes=0}
    const img=new Image();img.decoding='async';entry.decodedImage=img;entry.decodedBytes=bytes;img.src=desktopViewerImageURL(entry);await img.decode?.();if(signal.aborted||entry.retired){img.removeAttribute('src');entry.decodedImage=null;entry.decodedBytes=0}
  }catch{if(entry){entry.decodedImage?.removeAttribute('src');entry.decodedImage=null;entry.decodedBytes=0}}
}
function stopViewerImagePrefetch(except=''){if(viewerImagePrefetch&&viewerImagePrefetch.key!==except){clearTimeout(viewerImagePrefetch.timer);viewerImagePrefetch.controller.abort();viewerImagePrefetch=null}}
function clearViewerImageCache(){stopViewerImagePrefetch();viewerImageSourceCleanup?.();for(const entry of viewerImagePending.values())entry.controller.abort();viewerImagePending.clear();for(const entry of viewerImageCache.values())retireViewerImage(entry);viewerImageCache.clear();viewerImageCacheBytes=0}
async function cachedViewerImage(item,itemRoot,signal,priority='high'){
  if(!(item.Size>0&&item.Size<=viewerImageItemLimit)||signal.aborted)return null;
  const key=viewerImageKey(item,itemRoot),cached=viewerImageCache.get(key);
  if(cached&&cached.expires>Date.now()){viewerImageCache.delete(key);viewerImageCache.set(key,cached);return cached.blob}
  if(cached){viewerImageCache.delete(key);viewerImageCacheBytes-=cached.blob.size;retireViewerImage(cached)}
  let entry=viewerImagePending.get(key);
  if(!entry||entry.controller.signal.aborted){
    entry={controller:new AbortController()};const request=entry,timeout=setTimeout(()=>request.controller.abort(),15000);
    entry.promise=(async()=>{
      const response=await fetch(endpoint('raw',{path:item.Path},itemRoot),{credentials:'same-origin',signal:request.controller.signal,priority});
      if(!response.ok||!response.body?.getReader){request.controller.abort();return null}
      if(Number(response.headers.get('Content-Length'))>viewerImageItemLimit){await response.body.cancel();return null}
      const type=response.headers.get('Content-Type')||'';if(!type.startsWith('image/')){await response.body.cancel();return null}
      const reader=response.body.getReader(),parts=[];let size=0;
      try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>viewerImageItemLimit){await reader.cancel();return null}parts.push(part.value)}}finally{reader.releaseLock()}
      if(request.controller.signal.aborted||!size)return null;
      const blob=new Blob(parts,{type});
      while(viewerImageCache.size>=6||viewerImageCacheBytes+size>viewerImageCacheLimit){const oldest=viewerImageCache.keys().next().value,previous=viewerImageCache.get(oldest);viewerImageCacheBytes-=previous.blob.size;retireViewerImage(previous);viewerImageCache.delete(oldest)}
      viewerImageCache.set(key,{blob,expires:Date.now()+120000});viewerImageCacheBytes+=size;return blob;
    })().finally(()=>{clearTimeout(timeout);if(viewerImagePending.get(key)===request)viewerImagePending.delete(key)});
    viewerImagePending.set(key,entry);
  }
  const abort=()=>entry.controller.abort();signal.addEventListener('abort',abort,{once:true});
  try{return await entry.promise}finally{signal.removeEventListener('abort',abort)}
}
function installViewerImageSource(img,item,itemRoot,isCurrent){
  viewerImageSourceCleanup?.();
  const controller=new AbortController(),key=viewerImageKey(item,itemRoot);let objectURL=null,sharedEntry=null,alive=true;
  stopViewerImagePrefetch(key);
  const active=()=>alive&&!controller.signal.aborted&&isCurrent()&&!img.dataset.compatible;
  const direct=()=>{if(active())img.src=endpoint('raw',{path:item.Path},itemRoot)};
  if(item.Size>0&&item.Size<=viewerImageItemLimit){cachedViewerImage(item,itemRoot,controller.signal).then(blob=>{if(!active())return;if(blob){const entry=viewerImageCache.get(key);if(window.hamsterDesktop?.mediaSettings&&entry){sharedEntry=entry;entry.references=(entry.references||0)+1;objectURL=desktopViewerImageURL(entry)}else objectURL=URL.createObjectURL(blob);img.src=objectURL}else direct()}).catch(()=>direct())}else direct();
  const prefetch=()=>{
    if(!active()||imagePreviewMode==='continuous'||document.hidden||navigator.connection?.saveData||/^(slow-)?2g$/.test(navigator.connection?.effectiveType||''))return;
    stopViewerImagePrefetch();const next=previewNeighbor(1),neighbor=rows[next];
    if(!neighbor||neighbor.Kind!=='image'||!(neighbor.Size>0&&neighbor.Size<=(canUseNativePrograms()?4:2)*1024*1024))return;
    const pending={key:viewerImageKey(neighbor,itemRoot),controller:new AbortController()};viewerImagePrefetch=pending;
    pending.timer=setTimeout(async()=>{if(!active()||document.hidden)return;try{const blob=await cachedViewerImage(neighbor,itemRoot,pending.controller.signal,'low');if(blob)await predecodeDesktopImage(viewerImageKey(neighbor,itemRoot),blob,pending.controller.signal);if(window.hamsterDesktop?.mediaSettings&&active()&&!document.hidden&&!pending.controller.signal.aborted){const previous=rows[previewNeighbor(-1)];if(previous?.Kind==='image'&&previous.Size>0&&previous.Size<=4*1024*1024){const before=await cachedViewerImage(previous,itemRoot,pending.controller.signal,'low');if(before)await predecodeDesktopImage(viewerImageKey(previous,itemRoot),before,pending.controller.signal)}}}catch{}finally{if(viewerImagePrefetch===pending)viewerImagePrefetch=null}},250);
  };
  // Start speculative IO only after the current image has loaded.
  img.addEventListener('load',prefetch);
  viewerImageSourceCleanup=()=>{alive=false;controller.abort();img.removeEventListener('load',prefetch);if(sharedEntry){sharedEntry.references=Math.max(0,(sharedEntry.references||0)-1);if(sharedEntry.retired&&!sharedEntry.references&&sharedEntry.url){URL.revokeObjectURL(sharedEntry.url);sharedEntry.url=null}}else if(objectURL)URL.revokeObjectURL(objectURL);viewerImageSourceCleanup=null};
}
let viewerImageHelpInstalled=false;
let filmstripRows=null,filmstripKind='',filmstripRoot='',filmstripCollapsed=false,filmstripItems=[];
let videoPlayback=null;
let videoHover=null,hoverLifecycleInstalled=false,hoverPreviewEnabled=true,lastHoverTouch=0;
const listVideoSeconds=()=>window.toolboxSettings?.ListVideoSeconds||6;
// Only cards inside the viewport hold decoded frames. A single timer draws
// all visible sheets; the page never opens one video decoder per thumbnail.
const listVideoPreviews=(()=>{
  const visible=new Map(),active=new Set();
  const concurrency=Math.max(1,Math.min(4,Math.floor((navigator.hardwareConcurrency||6)/3)));
  const memory=(navigator.deviceMemory<=4?48:96)*1024*1024;
  const scale=()=>explorerZoom()*(window.devicePixelRatio||1);
  const iconSize=icon=>Math.max(icon.clientWidth,icon.clientHeight);
  let observer,resizeObserver,timer,settle,lastScale,background=false,enabled=false;
  function allowed(){
    return enabled&&!settle&&!background&&!document.hidden&&!window.toolboxDesktopBackgroundSaving&&
      !loading&&!mutating&&!selectionMode&&!explorerBlockingDialog();
  }
  function dispose(job){
    job.controller?.abort();
    job.bitmap?.close();job.bitmap=null;
    job.canvas?.remove();job.canvas=job.ctx=null;
    job.card.classList.remove('auto-previewing');
  }
  function pause(cancel=true){
    clearInterval(timer);timer=null;
    if(cancel)for(const job of active)job.controller.abort();
  }
  function leave(card){
    const job=visible.get(card);
    if(!job)return;
    resizeObserver?.unobserve(job.icon);
    visible.delete(card);dispose(job);
  }
  function release(card){
    if(!observer)return;
    observer?.unobserve(card);
    delete card.previewTarget;
    leave(card);
    if(!visible.size)pause();
  }
  function reset(){
    clearTimeout(settle);settle=null;
    observer?.disconnect();observer=null;
    resizeObserver?.disconnect();resizeObserver=null;
    pause();
    for(const job of visible.values())dispose(job);
    visible.clear();
  }
  function draw(job,now){
    const frame=Math.floor((now-job.started)*job.frames/job.span)%job.frames;
    if(frame===job.frame)return;
    job.frame=frame;
    const {width:w,height:h}=job.canvas;
    job.ctx.drawImage(job.bitmap,(frame%6)*w,Math.floor(frame/6)*h,w,h,0,0,w,h);
  }
  const sizes=[[64,'small'],[96,'dense'],[128,'medium'],[160,'grid'],[224,'large'],[320,'retina']];
  function sheetOptions(pixels,seconds,budget){
    const manual=Number(window.toolboxSettings?.ListVideoQuality)||0;
    const wanted=manual||Math.max(64,pixels*1.2);
    // A decoded bitmap takes up to 4 bytes per pixel. Prefer a shorter
    // sequence over upscaling blurry frames on a high-density display.
    let n=sizes.findIndex(([edge])=>edge>=wanted);
    if(n<0)n=sizes.length-1;
    while(n>0&&sizes[n][0]**2*4*6*(manual?2:Math.min(4,seconds+1))>budget)n--;
    const [edge,sheet]=sizes[n];
    const rows=Math.max(2,Math.min(6,seconds+1,Math.floor(budget/(edge*edge*4*6))));
    return {edge,sheet,rows,seconds};
  }
  function plan(){
    lastScale=scale();
    // Reserve a few slots in dense views. A partially visible row should
    // not change the cache key every time one card enters the viewport.
    const count=visible.size<=12?visible.size:Math.ceil(visible.size/8)*8;
    const budget=memory/count,seconds=listVideoSeconds();
    for(const job of visible.values()){
      job.size=iconSize(job.icon);
      const target=sheetOptions(job.size*lastScale,seconds,budget);
      if(job.target?.edge!==target.edge||job.target?.rows!==target.rows)job.failed=false;
      job.target=target;
    }
  }
  function ready(job){
    // A sharper sheet can keep playing as long as it fits. This also avoids
    // replacing a good sheet over a minor change in the planned frame count.
    if(!job.bitmap||job.edge<job.target.edge)return false;
    if(job.edge===job.target.edge&&job.frames===job.target.rows*6)return true;
    return job.bitmap.width*job.bitmap.height*4*visible.size<=memory;
  }
  async function decodeSheet(blob,edge,rows,sourceEdge,signal){
    if(sourceEdge<=edge)return createImageBitmap(blob);
    // A cached higher-resolution sheet has the same 6 × rows layout. Round
    // each tile, not the entire sheet, to keep source rectangles pixel aligned.
    const size=await jpegDimensions(blob);
    if(signal.aborted)return;
    if(!size||size.width%6||size.height%rows)throw Error('invalid sheet dimensions');
    const w=size.width/6,h=size.height/rows,ratio=Math.min(1,edge/Math.max(w,h));
    return createImageBitmap(blob,{
      resizeWidth:6*Math.max(1,Math.round(w*ratio)),
      resizeHeight:rows*Math.max(1,Math.round(h*ratio)),resizeQuality:'high'
    });
  }
  async function load(job){
    active.add(job);
    const controller=job.controller=new AbortController(),signal=controller.signal;
    const {edge,sheet,rows,seconds}=job.target,item=job.card.explorerEntry;
    const timeout=setTimeout(()=>{job.failed=true;controller.abort()},20000);
    let bitmap;
    try{
      const response=await fetch(endpoint('video-preview',{path:item.Path,sheet,rows,seconds},job.root),{credentials:'same-origin',signal});
      if(response.status===429){job.retry=performance.now()+400;return}
      if(!response.ok)throw Error('preview unavailable');
      const blob=await response.blob();
      if(signal.aborted)return;
      if(!blob.size||blob.size>2*1024*1024)throw Error('invalid preview');
      bitmap=await decodeSheet(blob,edge,rows,Number(response.headers.get('X-Preview-Edge')),signal);
      if(signal.aborted||!job.card.isConnected||visible.get(job.card)!==job)return;
      if(bitmap.width%6||bitmap.height%rows)throw Error('invalid sheet dimensions');
      const canvas=document.createElement('canvas');
      canvas.className='auto-video-frame';canvas.setAttribute('aria-hidden','true');
      canvas.width=bitmap.width/6;canvas.height=bitmap.height/rows;
      // Keep playing the old sheet until the first replacement frame is ready.
      const now=performance.now();
      const replacement={canvas,bitmap,edge,frames:rows*6,ctx:canvas.getContext('2d',{alpha:false}),
        span:1000*(Number(response.headers.get('X-Preview-Duration'))||seconds),started:job.bitmap?job.started:now};
      draw(replacement,now);
      if(job.canvas)job.canvas.replaceWith(canvas);else job.icon.append(canvas);
      job.bitmap?.close();Object.assign(job,replacement);bitmap=null;
      job.card.classList.add('auto-previewing');
    }catch{
      if(!signal.aborted)job.failed=true;
    }finally{
      bitmap?.close();
      clearTimeout(timeout);job.controller=null;active.delete(job);
      if(visible.size&&allowed())pump();
    }
  }
  function pump(){
    const now=performance.now();
    while(active.size<concurrency){
      let next;
      for(const job of visible.values()){
        if(!job.target||ready(job)||active.has(job)||job.failed||job.retry>now||!job.card.isConnected)continue;
        if(!next||job.priority>next.priority)next=job;
        if(next.priority===2)break;
      }
      if(!next)return;
      load(next);
    }
  }
  function tick(){
    if(!allowed()){pause(!settle);return}
    if(lastScale!==scale()){scheduleLayout();return}
    const now=performance.now();
    for(const job of visible.values())if(job.bitmap)draw(job,now);
    pump();
    if(!active.size){
      for(const job of visible.values())if(job.bitmap||!job.failed)return;
      pause();
    }
  }
  function sync(){
    if(!visible.size||settle)return;
    if(!allowed()){pause();return}
    plan();
    if(!timer)timer=setInterval(tick,Math.round(1000/Math.min(12,6+6/listVideoSeconds())));
    pump();
  }
  function watch({card,icon,itemRoot}){
    if(!enabled||card.explorerEntry.Kind!=='video'||(card.explorerEntry.Network&&!optionOn('network')))return;
    card.previewTarget={icon,root:itemRoot};
    if(!resizeObserver&&typeof ResizeObserver==='function')resizeObserver=new ResizeObserver(entries=>{
      for(const {target} of entries){
        const job=visible.get(target.closest('.entry'));
        // Initial delivery may precede the first plan while settings are open.
        // Only debounce changes to an already measured tile.
        if(job?.target&&job.icon===target&&job.size!==iconSize(target)){scheduleLayout();break}
      }
    });
    observer??=new IntersectionObserver((entries,source)=>{
      if(source!==observer)return;
      for(const {target:card,isIntersecting,intersectionRatio} of entries){
        if(isIntersecting&&intersectionRatio>=0.05&&card.isConnected){
          if(!visible.has(card)){
            visible.set(card,{card,...card.previewTarget});
            resizeObserver?.observe(card.previewTarget.icon);
          }
          visible.get(card).priority=intersectionRatio>=.99?2:intersectionRatio>=.5?1:0;
        }else leave(card);
      }
      if(visible.size)sync();else pause();
    },{threshold:[.05,.5,.99]});
    observer.observe(card);
  }
  function configure(mode){
    reset();
    enabled=mode==='auto'&&typeof IntersectionObserver==='function'&&typeof createImageBitmap==='function';
    if(enabled)for(const c of selectionCards)if(c.meta)watch(c);
  }
  function scheduleLayout(){
    if(!enabled||!observer)return;
    // Stop drawing and admission while moving. Only leaving cards cancel IO.
    if(!settle)pause(false);
    clearTimeout(settle);settle=setTimeout(()=>{settle=null;sync()},160);
  }
  window.addEventListener('resize',scheduleLayout);
  window.addEventListener('scroll',event=>{
    if(event.target===window||event.target===document||event.target.contains?.($('entries')))scheduleLayout();
  },{passive:true,capture:true});
  function suspend(){
    pause();
    for(const job of visible.values()){dispose(job);job.frame=-1}
  }
  document.addEventListener('visibilitychange',()=>document.hidden?suspend():sync());
  document.addEventListener('toggle',sync,true);
  document.addEventListener('close',sync,true);
  function setBackground(value){
    background=value;
    if(value)suspend();else sync();
  }
  for(const [event,value] of [['hamster-desktop-background',true],['hamster-desktop-foreground',false]]){
    window.addEventListener(event,()=>{
      setBackground(value);
      if(!window.explorerPanes?.child)window.explorerPanes?.notify('previewBackground',value);
    });
  }
  window.addEventListener('pagehide',suspend);
  window.addEventListener('pageshow',sync);
  return {configure,reset,watch,release,sync,setBackground};
})();
function stopVideoHover(){
  const active=videoHover;videoHover=null;if(!active)return;
  clearTimeout(active.delay);clearTimeout(active.timeout);active.controller?.abort();active.card.classList.remove('hover-playing');active.badge?.remove();
  if(active.media){active.media.onplaying=active.media.onerror=null;active.media.pause();active.media.removeAttribute('src');active.media.load();active.media.remove()}
  if(active.objectURL)URL.revokeObjectURL(active.objectURL);
}
function videoHoverAllowed(){
  return hoverPreviewEnabled&&!document.hidden&&!loading&&!mutating&&!selectionMode&&!explorerBlockingDialog();
}
function updateHoverPreviewControl(){
  const toggle=$('hoverPreview');if(!toggle)return;
  for(const controls of selectionCards)if(controls.card.explorerEntry.Kind==='video')syncEntryOpenHint(controls);
  const automatic=window.toolboxFeedback?.listVideoMode?.()==='auto';
  toggle.setAttribute('aria-pressed',String(automatic||hoverPreviewEnabled));
  setExplorerCopy(toggle,automatic?'自动预览：开':hoverPreviewEnabled?'悬停预览：开':'悬停预览：关');
  explorerCopyAttribute(toggle,'title',automatic?'全部自动预览（静音）':hoverPreviewEnabled?'鼠标停留约半秒后播放静音短片；点击关闭以减少流量':'点击开启视频静音悬停预览');
}
function installVideoHover(open,icon,card,item,itemRoot){
  const enter=event=>{
    if(event.pointerType==='touch'){lastHoverTouch=Date.now();return}
    if(event.type.startsWith('pointer')&&event.pointerType!=='mouse'||event.sourceCapabilities?.firesTouchEvents||Date.now()-lastHoverTouch<1500||!videoHoverAllowed()||event.ctrlKey||event.metaKey||videoHover?.card===card)return;
    stopVideoHover();const active={card};videoHover=active;
    const badge=document.createElement('span');active.badge=badge;badge.className='hover-preview-label';setExplorerCopy(badge,'准备预览…');badge.setAttribute('aria-hidden','true');card.append(badge);
    active.delay=setTimeout(()=>{
      if(videoHover!==active||!open.isConnected||!videoHoverAllowed()){if(videoHover===active)stopVideoHover();return}
      const media=document.createElement('video');active.media=media;active.controller=new AbortController();
      media.className='hover-preview';media.muted=media.defaultMuted=true;media.setAttribute('muted','');media.playsInline=true;media.setAttribute('playsinline','');media.loop=true;media.preload='none';media.setAttribute('aria-hidden','true');media.tabIndex=-1;
      setExplorerCopy(badge,'加载预览…');
      const fail=error=>{
        if(videoHover!==active||active.failed)return;
        active.failed=true;clearTimeout(active.timeout);active.controller.abort();
        media.onplaying=media.onerror=null;media.pause();media.removeAttribute('src');media.load();media.remove();
        if(active.objectURL){URL.revokeObjectURL(active.objectURL);active.objectURL=null}
        card.classList.remove('hover-playing');
        const reason=error?.name==='NotAllowedError'?'浏览器阻止自动播放':error instanceof Error?error.message:'当前浏览器无法播放预览短片';
        const reasonCopy=()=>{
          const http=reason.match(/^无法读取预览，HTTP (\d+)$/);
          return window.hamsterPresentation?.text(http?'无法读取预览，HTTP {status}':reason,http?{status:http[1]}:{})||reason;
        };
        setExplorerCopy(badge,'预览失败，点击播放');badge.classList.add('hover-preview-error');
        explorerCopyAttribute(badge,'title','{reason}',{reason:reasonCopy});
        explorerCopyAttribute(icon,'title','{reason}',{reason:reasonCopy});
        say('悬停预览失败：{reason}；可点击视频使用完整播放器。',true,false,{reason:reasonCopy});
      };
      media.onplaying=()=>{if(videoHover===active){clearTimeout(active.timeout);card.classList.add('hover-playing');setExplorerCopy(badge,'静音预览')}};
      media.onerror=fail;icon.append(media);active.timeout=setTimeout(()=>fail(Error('读取预览超时，请稍后重试')),20000);
      fetch(endpoint('video-preview',{path:item.Path,seconds:listVideoSeconds()},itemRoot),{credentials:'same-origin',signal:active.controller.signal}).then(async response=>{
        if(!response.ok){const reason=(await response.text()).trim().split('\n')[0].slice(0,180);throw Error(reason||'无法读取预览，HTTP '+response.status)}
        const clip=await response.blob();if(videoHover!==active||active.controller.signal.aborted)return;
        if(clip.size===0||clip.size>2*1024*1024)throw Error('预览短片为空或过大');
        active.objectURL=URL.createObjectURL(clip);media.src=active.objectURL;await media.play();
      }).catch(error=>{if(error.name!=='AbortError')fail(error)});
    },450);
  };
  for(const type of ['pointerenter','pointermove','mouseenter','mousemove'])open.addEventListener(type,enter);
  for(const type of ['pointerleave','mouseleave'])open.addEventListener(type,()=>{if(videoHover?.card===card)stopVideoHover()});
}
let viewerQueueOpen=false,viewerQueueRows=null,viewerQueueKind='',viewerQueueRoot='';
function viewerArrowStep(key){
  if(key==='ArrowLeft'||key==='ArrowUp')return -1;
  if(key==='ArrowRight'||key==='ArrowDown')return 1;
  return 0;
}
function viewerShortcutBlocked(event){
  return event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||event.isComposing||event.keyCode===229;
}
async function handleViewerListKey(event,items,position,list){
  if(viewerShortcutBlocked(event)||event.shiftKey)return;
  const step=viewerArrowStep(event.key);
  if(!step&&event.key!=='Home'&&event.key!=='End')return;
  event.preventDefault();event.stopPropagation();
  const next=items[step?position+step:event.key==='Home'?0:items.length-1];
  if(next)await preview(next.index);
  else if(step)await advance(step);
  if($('viewer').open)list.querySelector('[aria-current=true]')?.focus({preventScroll:true});
}
function clearViewerQueue(){viewerQueueRows=null;for(const card of $('viewerQueueItems').children)releaseListingVideo(card);$('viewerQueueItems').replaceChildren();$('viewerQueue').hidden=true}
function updateViewerQueue(){
  const kind=rows[previewIndex]?.Kind,available=['image','video'].includes(kind),items=available?rows.map((item,index)=>({item,index})).filter(({item})=>!item.Dir&&item.Kind===kind):[];
  $('viewerQueueToggle').hidden=!available;$('viewerQueue').hidden=!available||!viewerQueueOpen;$('viewerQueueToggle').setAttribute('aria-expanded',String(available&&viewerQueueOpen));explorerCopyAttribute($('viewerQueueToggle'),'aria-label',viewerQueueOpen?'隐藏文件列表':'显示文件列表');
  setExplorerCopy($('viewerCounter'),available?(!showAll&&total>pageSize?'第 {page} 页 · {current} / {count}':'{current} / {count}'):'文件预览',{
    page:Math.floor(offset/pageSize)+1,current:items.findIndex(entry=>entry.index===previewIndex)+1,count:items.length
  });
  if(!available||!viewerQueueOpen){clearViewerQueue();return}
  setExplorerCopy($('viewerQueueTitle'),kind==='video'?'视频列表 · {count} 项':'图片列表 · {count} 项',{count:items.length});
  if(viewerQueueRows!==rows||viewerQueueKind!==kind||viewerQueueRoot!==root){
    clearViewerQueue();$('viewerQueue').hidden=false;
    viewerQueueRows=rows;viewerQueueKind=kind;viewerQueueRoot=root;const list=$('viewerQueueItems');
    for(const [position,{item,index}]of items.entries()){
      const b=button('',()=>preview(index),'queue-item');b.dataset.index=index;b.title=item.Name;explorerCopyAttribute(b,'aria-label','查看 {name}',{name:item.Name});
      const number=document.createElement('span');number.className='queue-number';number.textContent=position+1;
      const thumbnail=document.createElement('span');thumbnail.className='queue-thumbnail';const img=document.createElement('img');img.alt='';img.width=64;img.height=48;
      loadMediaThumbnail(img,item,root,()=>{thumbnail.replaceChildren(explorerIcon(item.Kind))});thumbnail.append(img);
      const labels=document.createElement('span');labels.className='queue-labels';const name=document.createElement('span');name.textContent=item.Name;const size=document.createElement('small');size.textContent=bytes(item.Size);labels.append(name,size);b.append(number,thumbnail,labels);
      if(kind==='video'){const duration=document.createElement('span');duration.className='queue-duration';size.append(document.createTextNode(' · '),duration);watchListingVideo(b,duration,item,root)}
      b.onkeydown=event=>handleViewerListKey(event,items,position,list);list.append(b);
    }
  }
  for(const b of $('viewerQueueItems').children){const current=Number(b.dataset.index)===previewIndex;b.setAttribute('aria-current',String(current));b.tabIndex=current?0:-1}
  requestAnimationFrame(()=>{const list=$('viewerQueueItems'),current=list.querySelector('[aria-current=true]');if(!$('viewerQueue').hidden&&current){const box=current.getBoundingClientRect(),area=list.getBoundingClientRect();if(box.top<area.top||box.bottom>area.bottom)list.scrollTop+=box.top-area.top-(area.height-box.height)/2}});
}
function disposeVideoPlayback(){videoPlayback?.dispose();videoPlayback=null}
const mediaTime=value=>{value=Math.max(0,Math.floor(Number(value)||0));const h=Math.floor(value/3600),m=Math.floor(value/60)%60,s=value%60;return(h?h+':':'')+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0')};
// Only visible/nearby videos are probed. Leaving a directory releases the queue
// and its requests; a bounded cache avoids probing the same files on return.
let listingMediaObserver=null,listingMediaQueue=[],listingMediaActive=new Map(),listingMediaGeneration=0;
let folderPreviewObserver=null;
const folderPreviewQueue=new Set(),activeFolderPreviews=new Map();

// Only grid layouts give the stack a box. Switching to a list automatically
// stops pending work and leaves the ordinary folder symbol in place.
function watchFolderPreview(icon,item,itemRoot){
  if(typeof IntersectionObserver!=='function'||(local&&item.ManualSize))return;
  if(!folderPreviewObserver){
    const observer=new IntersectionObserver(entries=>{
      if(observer!==folderPreviewObserver)return;
      for(const {target,isIntersecting} of entries){
        const task=target.previewTask;
        if(!task||task.done)continue;
        if(isIntersecting)folderPreviewQueue.add(task);
        else{
          folderPreviewQueue.delete(task);
          activeFolderPreviews.get(task)?.abort();
        }
      }
      pumpFolderPreviews();
    });
    folderPreviewObserver=observer;
  }
  const stack=document.createElement('span');
  stack.className='folder-stack';stack.setAttribute('aria-hidden','true');
  stack.previewTask={stack,item,itemRoot};
  icon.append(stack);folderPreviewObserver.observe(stack);
}
function pumpFolderPreviews(){
  if(document.hidden)return;
  for(const task of folderPreviewQueue){
    if(activeFolderPreviews.size>=3)break;
    if(activeFolderPreviews.has(task))continue;
    folderPreviewQueue.delete(task);
    if(!task.stack.isConnected||task.done)continue;
    const controller=new AbortController();
    activeFolderPreviews.set(task,controller);
    loadFolderPreview(task,controller.signal).catch(()=>{}).finally(()=>{
      activeFolderPreviews.delete(task);
      if(!controller.signal.aborted){
        task.done=true;
        folderPreviewObserver?.unobserve(task.stack);
      }
      pumpFolderPreviews();
    });
  }
}
document.addEventListener('visibilitychange',pumpFolderPreviews);
async function loadFolderPreview({stack,item,itemRoot},signal){
  const paths=await api('folder-previews',{Path:item.Path,Version:item.Version},itemRoot,signal);
  if(!Array.isArray(paths))return;
  const searchCover=!!displayedSearch;
  for(const path of paths){
    if(signal.aborted||!stack.isConnected||stack.childElementCount>=2)return;
    const url=endpoint('thumb',searchCover?{path,size:96,cover:1}:{path},itemRoot);
    if(stack.firstElementChild?.getAttribute('src')===url)continue;
    // Use only small, cached thumbnails. Never fetch an original as fallback.
    const img=new Image();img.alt='';img.draggable=false;img.decoding='async';img.fetchPriority='low';
    const ok=await new Promise(resolve=>{
      const finish=success=>{
        img.onload=img.onerror=null;
        signal.removeEventListener('abort',abort);
        resolve(success);
      };
      const abort=()=>{img.removeAttribute('src');finish(false)};
      signal.addEventListener('abort',abort,{once:true});
      img.onload=()=>finish(true);img.onerror=()=>finish(false);
      img.src=url;
    });
    if(!ok||signal.aborted||!stack.isConnected)continue;
    stack.append(img);stack.parentElement.classList.add('has-folder-preview');
  }
}
const listingMediaCache=new Map();
function releaseListingVideo(card){
  const task=card.mediaInfoTask;if(!task)return;
  task.done=true;task.visible=false;task.queued=false;listingMediaObserver?.unobserve(card);listingMediaQueue=listingMediaQueue.filter(value=>value!==task);listingMediaActive.get(task)?.abort();card.mediaInfoTask=null;
}
function stopListingMedia(){
  listVideoPreviews.reset();
  stopPhotoReads();
  shortcutIcons.reset();
  folderPreviewObserver?.disconnect();folderPreviewObserver=null;
  folderPreviewQueue.clear();
  for(const controller of activeFolderPreviews.values())controller.abort();
  activeFolderPreviews.clear();
  listingMediaGeneration++;listingMediaObserver?.disconnect();listingMediaObserver=null;listingMediaQueue=[];
  for(const controller of listingMediaActive.values())controller.abort();listingMediaActive.clear();
}
function watchListingVideo(card,label,item,itemRoot){
  label.textContent='—';explorerCopyAttribute(label,'title','时长将在进入可视区域后读取');
  if(typeof IntersectionObserver!=='function'){explorerCopyAttribute(label,'title','当前浏览器不支持按需读取，可右键查看属性');return}
  if(!listingMediaObserver)listingMediaObserver=new IntersectionObserver(entries=>{
    for(const entry of entries){const task=entry.target.mediaInfoTask;if(!task)continue;
      task.visible=entry.isIntersecting;
      if(entry.isIntersecting){if(!task.queued&&!task.done&&!listingMediaActive.has(task)){task.queued=true;listingMediaQueue.push(task)}}
      else{task.queued=false;listingMediaQueue=listingMediaQueue.filter(value=>value!==task);listingMediaActive.get(task)?.abort()}
    }pumpListingMedia();
  },{rootMargin:'180px 0px'});
  const task={card,label,item,itemRoot,generation:listingMediaGeneration,key:JSON.stringify([itemRoot,item.Path,item.Size,item.Modified||'']),queued:false,done:false};card.mediaInfoTask=task;
  listingMediaObserver.observe(card);
}
function pumpListingMedia(){
  while(listingMediaActive.size<2&&listingMediaQueue.length){const task=listingMediaQueue.shift();task.queued=false;
    if(task.generation!==listingMediaGeneration||!task.card.isConnected||task.done)continue;
    if([...listingMediaActive.keys()].some(active=>active.key===task.key)){task.queued=true;listingMediaQueue.unshift(task);break}
    const apply=info=>{task.done=true;const time=info?.Duration>0?mediaTime(info.Duration):'',size=info?.Width&&info.Height?' · '+info.Width+' × '+info.Height:'';setExplorerCopy(task.label,time||'未知');explorerCopyAttribute(task.label,'title',info?(time?'时长 {time}{size}':'未提供时长{size}'):'未能读取时长，可右键查看属性或用本机播放器打开',{time,size});listingMediaObserver?.unobserve(task.card)};
    const cached=listingMediaCache.get(task.key);if(cached&&cached.expires>Date.now()){listingMediaCache.delete(task.key);listingMediaCache.set(task.key,cached);apply(cached.info);continue}
    const controller=new AbortController();listingMediaActive.set(task,controller);task.label.textContent='…';
    api('media-info',{Path:task.item.Path},task.itemRoot,controller.signal).then(info=>{
      if(controller.signal.aborted||task.generation!==listingMediaGeneration)return;
      listingMediaCache.delete(task.key);listingMediaCache.set(task.key,{info,expires:Date.now()+300000});while(listingMediaCache.size>512)listingMediaCache.delete(listingMediaCache.keys().next().value);apply(info);
    }).catch(error=>{if(error.name!=='AbortError'&&!controller.signal.aborted&&task.generation===listingMediaGeneration){listingMediaCache.delete(task.key);listingMediaCache.set(task.key,{info:null,expires:Date.now()+30000});while(listingMediaCache.size>512)listingMediaCache.delete(listingMediaCache.keys().next().value);apply(null)}}).finally(()=>{listingMediaActive.delete(task);if(controller.signal.aborted&&task.visible&&!task.done&&task.generation===listingMediaGeneration&&!task.queued){task.queued=true;listingMediaQueue.push(task)}pumpListingMedia()});
  }
}
const lowBandwidthQualityLabels=Object.freeze({'low-360':'360p',low:'480p','low-720':'720p'});
function installVideoPlayback(media,wrap,help,item,itemRoot,id){
  disposeVideoPlayback();const playback=createVideoPlayback(media,wrap,help,item,itemRoot,()=>id===previewRequest),toggle=$('viewerVideoOptions');
  const qualityHost=$('viewerQuality'),toggleLabel=$('viewerVideoOptionsLabel');
  qualityHost.append(playback.qualitySelect);qualityHost.hidden=false;
  const panel=document.createElement('div');panel.id='videoPreviewOptions';panel.className='video-preview-options';panel.hidden=true;panel.setAttribute('role','region');explorerCopyAttribute(panel,'aria-label','视频播放选项');
  const heading=document.createElement('div');heading.className='video-options-heading';const title=document.createElement('strong');setExplorerCopy(title,'播放选项');const close=button('✕',()=>{show(false);toggle.focus({preventScroll:true})});explorerCopyAttribute(close,'aria-label','关闭播放选项');heading.append(title,close);
  const actions=wrap.querySelector('.compat-actions');panel.append(heading,actions,help);wrap.append(panel);toggle.hidden=false;let disposed=false,lastWarning='';
  function show(open){if(disposed)return;panel.hidden=!open;toggle.setAttribute('aria-expanded',String(open))}
  function sync(){
    if(disposed||id!==previewRequest)return;
    const mode=wrap.dataset.playbackMode,streaming=mode!=='native',message=wrap.dataset.playbackNotice||'';
    const warning=/无法|未成功|未能|不可用|阻止|限制|读取较慢|读取中断|会话已过期|转码繁忙/.test(message);
    const quality=lowBandwidthQualityLabels[mode];
    setExplorerCopy(toggleLabel,quality?'低带宽 {quality}':streaming?'兼容播放':'播放选项',{quality});
    toggle.title=help.textContent;
    toggle.classList.toggle('is-compatible',streaming);toggle.classList.toggle('has-warning',warning);
    if(warning&&message!==lastWarning)show(true);
    lastWarning=warning?message:'';
  }
  const observer=new MutationObserver(sync);observer.observe(wrap,{attributes:true,attributeFilter:['data-playback-mode','data-playback-notice']});observer.observe(help,{childList:true,subtree:true,characterData:true});toggle.onclick=()=>show(panel.hidden);show(false);sync();
  videoPlayback={...playback,dispose(){disposed=true;observer.disconnect();playback.dispose();playback.qualitySelect.remove();qualityHost.hidden=true;toggle.onclick=null;toggle.setAttribute('aria-expanded','false');setExplorerCopy(toggleLabel,'播放选项');toggle.classList.remove('is-compatible','has-warning');panel.remove()}};
  return videoPlayback;
}
function createVideoPlayback(media,wrap,help,item,itemRoot,isCurrent=()=>true){
  wrap.dataset.playbackMode='native';
  const appleMobile=/iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  // iOS playback expects a seekable file or a native HLS stream.
  const mobileHLS=appleMobile&&Boolean(media.canPlayType('application/vnd.apple.mpegurl'));
  const controller=new AbortController();let info=null,infoPromise=null,mode='native',baseTime=0,disposed=false,seeking=false,seekTimer,slowTimer,bufferTimer=null,manualOriginal=false,requested=false,wantsPlay=false,playRevision=0,switchRevision=0,restoreNative=null,lastPosition=0,networkNotice=false,sourceProbe=null;
  let pendingMode='';
  function setHelp(source,values){
    wrap.dataset.playbackNotice=source;
    help.replaceChildren();
    setExplorerCopy(help,source,values);
  }
  function appendHelp(source){
    wrap.dataset.playbackNotice=(wrap.dataset.playbackNotice||'')+' '+source;
    const message=document.createElement('span');
    setExplorerCopy(message,source);
    help.append(' ',message);
  }
  function playbackButton(label,action){
    const control=button(label,action);
    setExplorerCopy(control,label);explorerCopyAttribute(control,'title',label);
    return control;
  }
  function setCompatibleLabel(label){setExplorerCopy(compatible,label);explorerCopyAttribute(compatible,'title',label)}

  const rememberPlay=()=>{wantsPlay=true},rememberPause=()=>{if(media.paused&&!media.error)wantsPlay=false};media.addEventListener('play',rememberPlay);media.addEventListener('pause',rememberPause);
  const active=()=>!disposed&&isCurrent();
  function requestPlay(){
    if(!active())return;
    wantsPlay=true;
    const revision=++playRevision,source=media.src;
    const current=()=>active()&&revision===playRevision&&media.src===source;
    try{
      const playing=media.play();
      playing?.catch?.(async error=>{
        if(!current()||!wantsPlay||['AbortError','NotSupportedError'].includes(error.name))return;
        if(error.name==='NotAllowedError'&&!media.muted){
          media.muted=true;
          try{await media.play();if(current())appendHelp('浏览器限制有声自动播放，已静音播放；可在播放器中开启声音。');}
          catch{if(current())appendHelp('浏览器阻止自动播放，请点击播放器的播放按钮。');}
        }else appendHelp('自动播放未成功，请点击播放器的播放按钮。');
      });
    }catch{if(current())appendHelp('请点击播放器的播放按钮。');}
  }
  function getInfo(){
    if(infoPromise)return infoPromise;
    const probe=new AbortController(),cancel=()=>probe.abort();
    controller.signal.addEventListener('abort',cancel,{once:true});
    const timeout=setTimeout(cancel,20000);
    const pending=api('media-info',{Path:item.Path},itemRoot,probe.signal).then(value=>{
      if(active())info=value;
      return value;
    }).catch(error=>{
      if(infoPromise===pending)infoPromise=null;
      if(probe.signal.aborted&&!controller.signal.aborted)throw Error('读取视频信息超时');
      throw error;
    }).finally(()=>{
      clearTimeout(timeout);controller.signal.removeEventListener('abort',cancel);
    });
    infoPromise=pending;
    return pending;
  }
  function clearNativeRestore(){if(restoreNative){media.removeEventListener('loadedmetadata',restoreNative);restoreNative=null}}
  function clearBufferWait(){clearTimeout(bufferTimer);bufferTimer=null;clearTimeout(slowTimer)}
  function cancelSourceProbe(){const probe=sourceProbe;sourceProbe=null;probe?.abort()}
  function resetSourceChecks(){cancelSourceProbe();clearTimeout(seekTimer);clearBufferWait();clearNativeRestore();seeking=false}
  function currentPosition(){
    if(restoreNative||media.error&&!media.currentTime)return lastPosition;
    return baseTime+(media.currentTime||0);
  }
  function loadOriginal(start,play=true){
    switchRevision++;playRevision++;resetSourceChecks();manualOriginal=true;mode='native';pendingMode='';wrap.dataset.playbackMode=mode;baseTime=0;
    lastPosition=Math.max(0,Number(start)||0);original.hidden=true;retry.hidden=true;reconnect.hidden=true;networkNotice=false;
    showStreamControls(false);
    setCompatibleLabel('兼容播放');qualitySelect.value='native';
    if(lastPosition>0){
      const target=lastPosition;
      restoreNative=()=>{clearNativeRestore();try{media.currentTime=Number.isFinite(media.duration)?Math.min(target,Math.max(0,media.duration-0.1)):target}catch{}};
      media.addEventListener('loadedmetadata',restoreNative);
    }
    media.preload='metadata';media.src=endpoint('raw',{path:item.Path},itemRoot);media.load();setHelp('原始播放。可在播放选项中切换兼容播放。');
    watchInitialBuffer();if(play)requestPlay();
  }
  function showNetworkWait(failed=false){
    if(!active())return;
    clearBufferWait();networkNotice=true;reconnect.hidden=false;
    setHelp(failed?'视频读取中断，请检查网络后点击“重新连接”。':'网络或文件读取较慢，正在等待缓冲。可点击“重新连接”。');
  }
  function watchInitialBuffer(){slowTimer=setTimeout(()=>{if(active()&&!media.error&&media.readyState===0)showNetworkWait()},8000)}
  function waiting(){
    if(networkNotice||bufferTimer!==null||media.paused||media.ended)return;
    bufferTimer=setTimeout(()=>{bufferTimer=null;if(!media.paused&&!media.ended&&!media.error&&media.readyState<3)showNetworkWait()},8000);
  }
  function playing(){
    if(!active())return;
    clearBufferWait();cancelSourceProbe();reconnect.hidden=true;
    if(networkNotice){networkNotice=false;if(lowBandwidthQualityLabels[mode])lowBandwidthHint(mode);else setHelp(mode==='native'?'原始播放；网络缓冲已恢复。':'兼容播放；网络缓冲已恢复。')}
  }
  media.addEventListener('waiting',waiting);media.addEventListener('stalled',waiting);media.addEventListener('playing',playing);
  const actions=document.createElement('div');actions.className='compat-actions';actions.setAttribute('role','group');explorerCopyAttribute(actions,'aria-label','播放方式');
  const lowBandwidthHint=mode=>setHelp('低带宽播放 · 最高 {quality} · 实时转码。',{quality:lowBandwidthQualityLabels[mode]});
  const qualitySelect=document.createElement('select');qualitySelect.className='playback-quality';
  explorerCopyAttribute(qualitySelect,'aria-label','视频画质');explorerCopyAttribute(qualitySelect,'title','选择画质，从当前位置切换');
  for(const [value,label] of [['','兼容画质'],['native','原始画质'],['low-360','360p · 省流'],['low','480p · 均衡'],['low-720','720p · 清晰']]){
    const option=document.createElement('option');option.value=value;setExplorerCopy(option,label);
    option.disabled=!value;qualitySelect.append(option);
  }
  qualitySelect.value='native';
  qualitySelect.onchange=()=>{
    const selected=qualitySelect.value;
    if(selected==='native')loadOriginal(currentPosition(),wantsPlay);
    else if(lowBandwidthQualityLabels[selected])startStreamPlayback(selected,wantsPlay,currentPosition(),true);
  };
  const compatible=playbackButton('兼容播放',()=>startStreamPlayback('auto',true,currentPosition()));
  const original=playbackButton('原始播放',()=>loadOriginal(currentPosition(),lowBandwidthQualityLabels[mode]||lowBandwidthQualityLabels[pendingMode]?wantsPlay:true));original.hidden=true;
  const retry=playbackButton('强兼容播放',()=>startStreamPlayback('convert',true,currentPosition()));retry.hidden=true;
  const reconnect=playbackButton('重新连接',()=>{
    const position=currentPosition();
    if(mode==='native')loadOriginal(position,wantsPlay);
    else startStreamPlayback(mode,wantsPlay,position);
  });reconnect.hidden=true;
  actions.append(qualitySelect,compatible,original,retry,reconnect);wrap.append(actions);
  const controls=document.createElement('div');controls.className='stream-controls';controls.hidden=true;
  controls.setAttribute('role','group');explorerCopyAttribute(controls,'aria-label','视频播放控制');
  function togglePlayback(){if(media.paused||media.ended)resumePlayback();else media.pause()}
  const playButton=button('',togglePlayback,'stream-control-button');
  const onVideoClick=()=>{if(mode!=='native')togglePlayback()};
  media.addEventListener('click',onVideoClick);
  const seek=document.createElement('div');seek.className='compat-seek';
  const slider=document.createElement('input');slider.type='range';slider.min='0';slider.step='1';explorerCopyAttribute(slider,'aria-label','完整视频进度');
  const position=document.createElement('output');explorerCopyAttribute(position,'aria-label','播放时间');seek.append(slider,position);explorerCopyAttribute(seek,'title','全片进度');
  const mute=button('',()=>{const silent=media.muted||media.volume===0;if(media.volume===0)media.volume=1;media.muted=!silent},'stream-control-button');
  const volume=document.createElement('input');volume.className='stream-volume';volume.type='range';volume.min='0';volume.max='1';volume.step='0.05';explorerCopyAttribute(volume,'aria-label','音量');
  volume.oninput=()=>{media.volume=Number(volume.value);media.muted=false};
  const fullscreenTarget=wrap.closest('.viewer-surface')||wrap;
  const fullscreen=button('',async()=>{
    try{
      if(document.fullscreenElement===fullscreenTarget)await document.exitFullscreen();
      else if(media.webkitDisplayingFullscreen)media.webkitExitFullscreen?.();
      else if(fullscreenTarget.requestFullscreen)await fullscreenTarget.requestFullscreen();
      else if(media.webkitEnterFullscreen)media.webkitEnterFullscreen();
      else setHelp('当前浏览器无法全屏，可横屏查看。');
    }catch{setHelp('当前浏览器未允许全屏。')}
  },'stream-control-button');
  controls.append(playButton,seek,mute,volume,fullscreen);wrap.insertBefore(controls,help);
  // Range inputs can retain a focus ring after a mouse or touch interaction.
  // Keep their focus for accessibility and show the ring again for keyboard use.
  controls.addEventListener('pointerdown',()=>{controls.dataset.pointerFocus=''});
  function clearPointerFocus(){delete controls.dataset.pointerFocus}
  controls.addEventListener('focusout',event=>{
    if(!controls.contains(event.relatedTarget))clearPointerFocus();
  });
  document.addEventListener('keydown',clearPointerFocus,true);
  function setControlIcon(button,kind,label){
    if(button.dataset.icon===kind)return;
    button.dataset.icon=kind;
    button.replaceChildren(window.toolboxActions.icon(kind));
    explorerCopyAttribute(button,'title',label);explorerCopyAttribute(button,'aria-label',label);
  }
  function syncStreamControls(){
    const paused=media.paused||media.ended,silent=media.muted||media.volume===0;
    const expanded=document.fullscreenElement===fullscreenTarget||media.webkitDisplayingFullscreen;
    setControlIcon(playButton,paused?'play':'pause',paused?'播放':'暂停');
    setControlIcon(mute,silent?'mute':'volume',silent?'取消静音':'静音');
    setControlIcon(fullscreen,expanded?'collapse':'expand',expanded?'退出全屏':'全屏');
    volume.value=silent?0:media.volume;
  }
  const controlEvents=['play','pause','ended','volumechange','webkitbeginfullscreen','webkitendfullscreen'];
  for(const event of controlEvents)media.addEventListener(event,syncStreamControls);
  document.addEventListener('fullscreenchange',syncStreamControls);
  function showStreamControls(streaming){media.controls=!streaming;controls.hidden=!streaming;if(!streaming)clearPointerFocus();syncStreamControls()}
  function resumePlayback(){
    if(mode!=='native'&&(media.error||media.ended)){
      const time=currentPosition(),end=info?.Duration||0;
      startStreamPlayback(mode,true,media.ended&&end&&time>=end-1?0:time);
    }else requestPlay();
  }
  function showTime(value){
    const duration=info?.Duration||0,time=mediaTime(value),total=duration?mediaTime(duration):()=>explorerText('未知');
    position.textContent=time+' / '+total;
    explorerCopyAttribute(slider,'aria-valuetext','{time}，全片 {total}',{time,total});
  }
  slider.oninput=()=>{seeking=true;showTime(slider.value)};
  slider.onchange=()=>{seeking=false;clearTimeout(seekTimer);const target=Number(slider.value);seekTimer=setTimeout(()=>startStreamPlayback(mode,!media.paused,target),250)};
  media.ontimeupdate=()=>{
    if(!restoreNative&&!media.error&&media.readyState>=1)lastPosition=currentPosition();
    if(mode==='native'||seeking)return;
    const time=Math.min(info?.Duration||Infinity,currentPosition());slider.value=time;showTime(time);
  };
  async function startStreamPlayback(nextMode,play,start=0,preserveIntent=false){
    if(!active()||nextMode==='native')return;
    requested=true;pendingMode=nextMode;
    qualitySelect.value=lowBandwidthQualityLabels[nextMode]?nextMode:'';
    const revision=++switchRevision;resetSourceChecks();original.hidden=false;
    if(!info)setHelp('正在读取视频信息…');
    try{if(!info)info=await getInfo();if(!active()||revision!==switchRevision)return;networkNotice=false;reconnect.hidden=true;
      if(preserveIntent)play=wantsPlay&&!media.ended;
      mode=nextMode;wrap.dataset.playbackMode=mode;baseTime=Math.max(0,Math.min(Number(start)||0,Math.max(0,(info.Duration||Infinity)-0.1)));clearTimeout(slowTimer);clearTimeout(seekTimer);
      lastPosition=baseTime;retry.hidden=mode!=='auto';setCompatibleLabel(mode==='auto'?'重新兼容播放':'兼容播放');slider.disabled=!info.Duration;slider.max=Math.max(0,(info.Duration||0)-0.1);slider.value=baseTime;showTime(baseTime);
      const route=mobileHLS&&lowBandwidthQualityLabels[mode]&&info.Duration>0?'media-play.m3u8':'media-play';
      playRevision++;media.preload=play?'metadata':'none';media.src=endpoint(route,{path:item.Path,mode,start:baseTime.toFixed(3)},itemRoot);media.load();
      showStreamControls(true);
      const copy=mode==='auto'&&info.VideoCodec==='h264'&&['yuv420p','yuvj420p'].includes(info.PixelFormat);
      if(lowBandwidthQualityLabels[mode])lowBandwidthHint(mode);else setHelp(copy?'兼容播放 · 复制画面，修复封装；原文件不变。':'兼容播放 · 按需转换，最高 720p；原文件不变。');
      if(play){watchInitialBuffer();requestPlay()}
    }catch(e){if(active()&&revision===switchRevision&&e.name!=='AbortError'){qualitySelect.value=mode==='native'||lowBandwidthQualityLabels[mode]?mode:'';reconnect.hidden=false;setHelp(lowBandwidthQualityLabels[nextMode]?'低带宽播放暂不可用：{error}。请重新选择播放方式。':'兼容播放暂不可用：{error}。请重新选择播放方式。',{error:()=>window.hamsterPresentation?.text(e.message)||e.message});original.hidden=mode==='native'}}
    finally{if(revision===switchRevision)pendingMode=''}
  }
  async function checkMediaAccess(){
    const revision=switchRevision,source=media.src;
    sourceProbe?.abort();
    const probe=new AbortController();sourceProbe=probe;
    const timeout=setTimeout(()=>probe.abort(),5000);
    let response;
    try{response=await fetch(source,{method:'HEAD',signal:probe.signal,cache:'no-store',redirect:'manual'})}catch{}
    finally{clearTimeout(timeout)}
    if(!active()||sourceProbe!==probe||revision!==switchRevision||source!==media.src)return undefined;
    sourceProbe=null;
    return response||null;
  }
  async function checkOriginalAccess(){
    // Some browsers report an HTTP failure as an unsupported media source.
    const response=await checkMediaAccess();
    if(response===undefined)return false;
    if(response?.ok&&!/^text\/html\b/i.test(response.headers?.get('Content-Type')||''))return true;
    showNetworkWait(true);
    if(response?.status===401||response?.type==='opaqueredirect')setHelp('共享或远程会话已过期，请刷新页面并重新登录。');
    else if(response?.status===403||response?.status===404)setHelp('视频无法读取，请检查文件是否仍在共享目录中，以及当前账号是否有访问权限。');
    return false;
  }
  media.onerror=async()=>{
    if(!active()||pendingMode)return;
    const code=media.error?.code;
    if(code===1)return;
    if(code!==3&&code!==4){showNetworkWait(true);return}
    if(mode==='native'){
      if(code===4){
        showNetworkWait(true);
        if(!await checkOriginalAccess())return;
      }
      setHelp('当前设备无法直接播放，正在尝试兼容播放…');
      startStreamPlayback('auto',wantsPlay,currentPosition()||Number(media.dataset.resumeAt)||0,true);
      return;
    }
    clearBufferWait();networkNotice=true;reconnect.hidden=false;
    if(lowBandwidthQualityLabels[mode]){
      setHelp('低带宽播放未能启动，可重新连接或切回原始播放。');
      const response=await checkMediaAccess();
      if(response?.status===429)setHelp('转码繁忙，请关闭其他兼容或低带宽预览，再点击“重新连接”。');
      else if(response?.status===401||response?.type==='opaqueredirect')setHelp('共享或远程会话已过期，请刷新页面并重新登录。');
      return;
    }
    setHelp(mode==='auto'?'兼容流未能播放，可重新连接；持续失败时可试用“强兼容播放”。':'兼容播放未能启动，可重新连接或下载原视频查看。');
  };
  // Fragmented MP4 alone is not a failure. Wait for actual metadata; slow
  // loading must not discard a valid original stream and start a transcode.
  let fragmented=false;
  function repairTimeline(){if(active()&&fragmented&&mode==='native'&&!manualOriginal&&!requested&&media.readyState>=1&&(!Number.isFinite(media.duration)||media.duration<=0))startStreamPlayback('auto',wantsPlay&&!media.ended,Number(media.dataset.resumeAt)||media.currentTime||0,true)}
  media.addEventListener('loadedmetadata',repairTimeline);media.addEventListener('durationchange',repairTimeline);
  if(/\.(mp4|m4v|mov|f4v)$/i.test(item.Name))api('media-info',{Path:item.Path,Lightweight:true},itemRoot,controller.signal).then(value=>{if(active()){fragmented=Boolean(value.Fragmented);repairTimeline()}}).catch(()=>{});
  watchInitialBuffer();
  return {
    qualitySelect,
    play:resumePlayback,
    seek(value){if(!active()||!Number.isFinite(value))return;const duration=info?.Duration||media.duration||0,target=Math.max(0,duration?Math.min(value,duration-0.1):value);if(mode==='native'){try{media.currentTime=target}catch{}}else startStreamPlayback(mode,!media.paused,target)},
    position:()=>({time:currentPosition(),duration:info?.Duration||media.duration||0}),
    dispose(){
      disposed=true;playRevision++;switchRevision++;resetSourceChecks();controller.abort();
      media.removeEventListener('loadedmetadata',repairTimeline);media.removeEventListener('durationchange',repairTimeline);
      media.removeEventListener('waiting',waiting);media.removeEventListener('stalled',waiting);media.removeEventListener('playing',playing);
      media.removeEventListener('click',onVideoClick);
      for(const event of controlEvents)media.removeEventListener(event,syncStreamControls);
      document.removeEventListener('fullscreenchange',syncStreamControls);
      document.removeEventListener('keydown',clearPointerFocus,true);
      media.onerror=null;media.ontimeupdate=null;media.removeEventListener('play',rememberPlay);media.removeEventListener('pause',rememberPause);
    }
  };
}
const thumbnailLevels=[96,128,192,256,384,512];
function thumbnailLevel(cssPixels,zoom=explorerZoom()){
  const pixels=cssPixels*zoom*(window.devicePixelRatio||1);
  return thumbnailLevels.find(n=>n>=pixels)||512;
}
function refreshOrdinaryThumbnails(){
  if(view!=='photos')for(const {card} of selectionCards)if(card.photoImage)loadOrdinaryThumbnail(card);
}
function showThumbnailFallback(card){
  const img=card.photoImage;
  if(!img?.parentNode)return;
  card.photoFallback=explorerIcon(card.explorerEntry.Kind);
  img.replaceWith(card.photoFallback);
}
function loadOrdinaryThumbnail(card){
  const {icon,itemRoot}=card.photoMedia,item=card.explorerEntry,img=card.photoImage;
  const level=item.Kind==='image'?thumbnailLevel(view==='grid'?tileSize*.5:42*(1+(tileSize-180)/320)):1;
  if(card.ordinarySize>=level)return;
  card.ordinarySize=level;
  if(card.photoFallback){card.photoFallback.remove();card.photoFallback=null;icon.prepend(img)}
  delete img.dataset.original;img.onload=null;
  loadMediaThumbnail(img,item,itemRoot,()=>showThumbnailFallback(card),level);
}
// A failed preview is not a request to download a large original. Keep the
// browser codec fallback only for small, local files (e.g. unsupported PNGs).
function allowOriginalThumbnail(item){
  return item.Kind==='image'&&local&&!boot?.Remote&&!item.Network&&item.Size>0&&item.Size<=2*1024*1024;
}
let thumbnailGeneration=0;
function listingThumbnailURL(item,itemRoot,level){
  const params={path:item.Path};
  if(item.Kind==='image')params.size=level;
  // Browsers may keep decoded resources after the disk cache is cleared.
  if(thumbnailGeneration)params.generation=thumbnailGeneration;
  return endpoint('thumb',params,itemRoot);
}
function loadMediaThumbnail(img,item,itemRoot,onFailure,size=thumbnailLevel(96)){
  img.setAttribute('loading','lazy');img.decoding='async';
  img.fetchPriority='low';
  img.onerror=()=>{if(allowOriginalThumbnail(item)&&!img.dataset.original){img.dataset.original='1';img.src=endpoint('raw',{path:item.Path},itemRoot);return}onFailure()};
  img.src=listingThumbnailURL(item,itemRoot,size);
}

// Retain detached, decoded tiles only. Never retain an album through a
// thumbnail's parent or its event handlers. Server-side bytes are cached separately.
const photoCache=new Map(),photoFlights=new Map();
let photoCacheBytes=0,photoWork=[],photoTrimTimer;
function clearPhotoCache(){
  thumbnailGeneration=Date.now();
  stopPhotoThumbnails();
  clearTimeout(photoTrimTimer);photoCache.clear();photoCacheBytes=0;photoAspects.clear();
  for(const {card} of selectionCards)card.photoLoadedKey=null;
  if(photoWall)queuePhotoLayout();
}
window.addEventListener('toolbox-thumbnail-cache-cleared',()=>{
  clearPhotoCache();
  window.explorerPanes?.notify('clearThumbnails');
});
function takePhoto(key){
  const hit=photoCache.get(key);
  if(hit){photoCacheBytes-=hit.bytes;photoCache.delete(key)}
  return hit;
}
function trimPhotoCache(bytes,count){
  while(photoCacheBytes>bytes||photoCache.size>count){
    const entry=takePhoto(photoCache.keys().next().value);
    if(!entry.img.isConnected)entry.img.removeAttribute('src');
  }
}
// A minimized window or a hidden pane should not hold offscreen decoded
// images indefinitely. Don't touch the displayed image or an active editor.
let imageIdleTimer;
document.addEventListener('visibilitychange',()=>{
  clearTimeout(imageIdleTimer);
  if(document.hidden)imageIdleTimer=setTimeout(()=>{
    if(!document.hidden)return;
    trimPhotoCache(0,0);
    for(const [key,entry] of viewerImageCache){
      if(entry.references)continue;
      viewerImageCache.delete(key);viewerImageCacheBytes-=entry.blob.size;retireViewerImage(entry);
    }
  },15000);
});
function cancelPhotoThumbnail(card){
  const task=photoFlights.get(card);
  if(task){
    photoFlights.delete(card);
    task.img.onload=task.img.onerror=null;task.img.removeAttribute('src');
  }
}
function releasePhotoThumbnail(card){
  cancelPhotoThumbnail(card);
  const img=card.photoImage,key=card.photoLoadedKey;
  if(img&&!img.complete)img.removeAttribute('src');
  if(key&&local&&!boot?.Remote&&img?.naturalWidth&&!img.dataset.original){
    const bytes=img.naturalWidth*img.naturalHeight*4;
    img.remove();takePhoto(key);
    photoCache.set(key,{img,bytes});photoCacheBytes+=bytes;
    // Keep a return viewport during active scrolling, then shed old tiles.
    trimPhotoCache(24*1024*1024,256);
    clearTimeout(photoTrimTimer);
    photoTrimTimer=setTimeout(()=>trimPhotoCache(12*1024*1024,128),10000);
  }
  card.photoLoadedKey=null;card.photoLoadedSize=0;
}
function stopPhotoThumbnails(){
  photoWork=[];
  for(const card of photoFlights.keys())cancelPhotoThumbnail(card);
}
function showPhotoThumbnail({card,level,key,img}){
  const old=card.photoImage;
  if(card.photoFallback){card.photoFallback.remove();card.photoFallback=null}
  if(!old.complete)old.removeAttribute('src');
  if(old.parentNode)old.replaceWith(img);else card.photoMedia.icon.prepend(img);
  card.photoImage=img;card.photoLoadedKey=key;card.photoLoadedSize=level;
  if(!card.photoAspect){
    setPhotoAspect(card,img.naturalWidth,img.naturalHeight);
    queuePhotoLayout();
  }
}
function syncPhotoThumbnails(ordered,visibleCount,width,zoom){
  photoWork=[];
  const wanted=new Set(ordered);
  for(const card of photoFlights.keys())if(!wanted.has(card))cancelPhotoThumbnail(card);
  for(const [index,card] of ordered.entries()){
    if(card.classList.contains('photo-pending'))continue;
    const item=card.explorerEntry,itemRoot=card.photoMedia.itemRoot;
    const level=item.Kind==='image'?thumbnailLevel(Math.max(width,card.photoHeight),zoom):1;
    if(card.photoLoadedSize>=level)continue;
    const current=photoFlights.get(card);
    if(current?.level>=level)continue;
    if(current)cancelPhotoThumbnail(card);
    const key=photoKey(item,itemRoot)+'/'+level,hit=takePhoto(key);
    if(hit)showPhotoThumbnail({card,level,key,img:hit.img});
    else photoWork.push({card,item,itemRoot,level,key,visible:index<visibleCount});
  }
  pumpPhotoThumbnails();
}
function pumpPhotoThumbnails(){
  while(photoFlights.size<6&&photoWork.length){
    const task=photoWork.shift(),{card,item,itemRoot,level,visible}=task;
    if(!card.isConnected||!card.photoImage||photoFlights.has(card))continue;
    const img=task.img=new Image();
    img.alt='';img.draggable=false;img.decoding='async';img.fetchPriority=visible?'high':'low';
    photoFlights.set(card,task);
    const finish=ok=>{
      if(photoFlights.get(card)!==task)return;
      photoFlights.delete(card);img.onload=img.onerror=null;
      if(card.isConnected&&card.photoImage){
        if(ok)showPhotoThumbnail(task);
        else{
          card.photoLoadedSize=level;
          if(!card.photoLoadedKey)showThumbnailFallback(card);
        }
      }
      pumpPhotoThumbnails();
    };
    img.onload=()=>finish(true);
    img.onerror=()=>{
      if(allowOriginalThumbnail(item)&&!img.dataset.original&&!card.photoLoadedKey){
        img.dataset.original='1';img.src=endpoint('raw',{path:item.Path},itemRoot);return;
      }
      finish(false);
    };
    img.src=listingThumbnailURL(item,itemRoot,level);
  }
}
function clearViewerFilmstrip(){filmstripRows=null;filmstripKind='';filmstripItems=[];for(const img of $('viewerThumbnails').querySelectorAll('img')){img.onerror=null;img.removeAttribute('src')}$('viewerThumbnails').replaceChildren();$('viewerFilmstrip').hidden=true;$('toggleFilmstrip').hidden=true}
function centerViewerThumbnail(){
  const rail=$('viewerThumbnails'),current=rail.querySelector('[aria-current=true]');
  if(!current||!$('viewer').open||$('viewerFilmstrip').hidden)return;
  const box=current.getBoundingClientRect(),area=rail.getBoundingClientRect();
  if(area.width<=0||box.width<=0)return;
  const target=Math.max(0,Math.min(Math.max(0,rail.scrollWidth-rail.clientWidth),rail.scrollLeft+box.left-area.left-(area.width-box.width)/2));
  if(Math.abs(target-rail.scrollLeft)>.5)rail.scrollLeft=target;
}
function updateViewerFilmstrip(){
  const kind=rows[previewIndex]?.Kind,hasStrip=['image','video'].includes(kind);
  if(!hasStrip){clearViewerFilmstrip();return}
  if(filmstripRows!==rows||filmstripKind!==kind||filmstripRoot!==root){
    filmstripRows=rows;filmstripKind=kind;filmstripRoot=root;filmstripItems=rows.map((item,index)=>({item,index})).filter(({item})=>!item.Dir&&item.Kind===kind);
    const rail=$('viewerThumbnails');rail.replaceChildren();
    for(const [position,{item,index}] of filmstripItems.entries()){
      const thumb=button('',()=>preview(index),'filmstrip-thumb');thumb.dataset.index=index;thumb.title=item.Name;explorerCopyAttribute(thumb,'aria-label','查看第 {index} / {total} 项：{name}',{index:position+1,total:filmstripItems.length,name:item.Name});
      const img=document.createElement('img');img.alt='';img.width=80;img.height=60;
      const number=document.createElement('span');number.className='filmstrip-number';number.textContent=position+1;
      loadMediaThumbnail(img,item,root,()=>{const fallback=document.createElement('span');fallback.className='filmstrip-placeholder';fallback.textContent=icons[kind]||'▧';img.replaceWith(fallback)});
      thumb.append(img,number);
      thumb.onkeydown=event=>handleViewerListKey(event,filmstripItems,position,rail);
      rail.append(thumb);
    }
  }
  const position=filmstripItems.findIndex(entry=>entry.index===previewIndex),visible=filmstripItems.length>1;
  setExplorerCopy($('viewerPosition'),!showAll&&total>pageSize?'本页 {index} / {total}':'{index} / {total}',{index:position+1,total:filmstripItems.length});
  $('toggleFilmstrip').hidden=!visible;setExplorerCopy($('toggleFilmstripLabel'),filmstripCollapsed?'显示缩略图':'隐藏缩略图');$('toggleFilmstrip').setAttribute('aria-expanded',String(!filmstripCollapsed));
  $('viewerFilmstrip').hidden=!visible||filmstripCollapsed;
  if(kind!=='video'||$('viewerFilmstrip').hidden)$('viewerFilmstrip').classList.remove('video-rail-visible');
  for(const thumb of $('viewerThumbnails').children){const current=Number(thumb.dataset.index)===previewIndex;thumb.setAttribute('aria-current',String(current));thumb.tabIndex=current?0:-1}
  requestAnimationFrame(centerViewerThumbnail);
}
function disposeImageViewer(){viewerImageSourceCleanup?.();imageViewer?.dispose();imageViewer=null}
function installImageViewer(img){
  disposeImageViewer();
  const stage=document.createElement('div');stage.className='image-stage';explorerCopyAttribute(stage,'aria-label','图片缩放、拖动与旋转区域');explorerCopyAttribute(stage,'data-loading-text','正在加载图片…');stage.tabIndex=0;img.style.visibility='hidden';stage.append(img);$('viewerBody').append(stage);
  const neighbors=[];let neighborLimit=0;
  const pointers=new Map();let scale=1,fit=1,x=0,y=0,rotation=0,disposed=false,decoded=false,initialized=false,loadRevision=0,gesture=null,lastTap=0,lastTouch=0,smoothTimer=null,pendingSnapshot=null;
  const dimensions=()=>{const w=stage.clientWidth,h=stage.clientHeight,nw=img.naturalWidth,nh=img.naturalHeight;return decoded&&w>0&&h>0&&nw>0&&nh>0?{w,h,nw,nh,vw:rotation%180?nh:nw,vh:rotation%180?nw:nh}:null};
  function loading(){stopSmoothZoom(false);releaseNeighbors();loadRevision++;decoded=initialized=false;img.style.visibility='hidden';stage.setAttribute('aria-busy','true');$('zoomValue').textContent='…';for(const id of ['zoomIn','zoomOut','zoomFit','zoomActual','rotateLeft','rotateRight'])$(id).disabled=true;}
  function releaseNeighbor(entry){entry.node.onload=entry.node.onerror=entry.node.onclick=entry.node.onkeydown=null;entry.node.removeAttribute('src');entry.node.remove()}
  function releaseNeighbors(){for(const entry of neighbors)releaseNeighbor(entry);neighbors.length=0;neighborLimit=0}
  function updateNeighbors(){
    const continuous=imagePreviewMode==='continuous';stage.classList.toggle('continuous-images',continuous);
    if(!continuous){releaseNeighbors();return}if(!initialized)return;
    const size=dimensions();if(!size)return;const displayWidth=size.vw*scale;
    if(neighborLimit!==continuousImageCount){
      const desired=[];
      for(const direction of [-1,1]){let index=previewIndex;for(let distance=1;distance<=continuousImageCount;distance++){index+=direction;while(rows[index]&&(rows[index].Dir||rows[index].Kind!=='image'))index+=direction;if(!rows[index])break;desired.push({index,direction,distance})}}
      const wanted=new Set(desired.map(entry=>entry.index));for(let i=neighbors.length-1;i>=0;i--)if(!wanted.has(neighbors[i].index)){releaseNeighbor(neighbors[i]);neighbors.splice(i,1)}
      for(const {index,direction,distance} of desired){
        if(neighbors.some(entry=>entry.index===index))continue;const item=rows[index];
        const node=document.createElement('img'),entry={node,index,direction,distance,ready:false,failed:false,started:false,source:0};neighbors.push(entry);node.className='continuous-neighbor';node.dataset.neighborIndex=index;node.dataset.neighborDistance=distance;node.alt=item.Name;node.draggable=false;node.decoding='async';node.fetchPriority='low';node.style.visibility='hidden';node.tabIndex=0;node.setAttribute('role','button');const label=distance===1?(direction<0?'查看上一张：{name}':'查看下一张：{name}'):(direction<0?'查看前{count}张：{name}':'查看后{count}张：{name}');explorerHint(node,label,{count:distance,name:item.Name});
        const actions=distance===1&&item.Size>0&&item.Size<=4*1024*1024?['raw','image-preview','thumb']:['image-preview','thumb'];
        const active=()=>!disposed&&imagePreviewMode==='continuous'&&neighbors.includes(entry);
        entry.load=()=>{if(!entry.started&&active()){entry.started=true;node.src=endpoint(actions[0],{path:item.Path},root)}};
        node.onload=()=>{const source=entry.source;const reveal=()=>{if(!active()||source!==entry.source||!node.naturalWidth||!node.naturalHeight)return;entry.ready=true;updateNeighbors()};if(typeof node.decode==='function')node.decode().then(reveal,reveal);else reveal()};
        node.onerror=()=>{if(!active())return;entry.ready=false;node.style.visibility='hidden';entry.source++;if(entry.source<actions.length)node.src=endpoint(actions[entry.source],{path:item.Path},root);else{entry.failed=true;node.tabIndex=-1;showImagePreviewHint(Boolean(img.dataset.compatible),true);updateNeighbors()}};
        node.onclick=event=>{if(event.detail===0&&active())preview(index)};node.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();if(active())preview(index)}};stage.append(node);
      }
      neighborLimit=continuousImageCount;
    }
    for(const direction of [-1,1]){
      let edge=displayWidth/2;
      for(const entry of neighbors.filter(entry=>entry.direction===direction).sort((a,b)=>a.distance-b.distance)){
        const boundary=stage.clientWidth/2+x+direction*edge,visible=direction<0?boundary>0:boundary<stage.clientWidth;
        // Only decode pictures that can reach the viewport; resolve the nearest first.
        if(!entry.started&&visible)entry.load();if(!entry.ready&&!entry.failed)break;
        const baseWidth=entry.failed?size.vw:size.vh*entry.node.naturalWidth/entry.node.naturalHeight;
        if(entry.ready){entry.node.style.width=baseWidth+'px';entry.node.style.height=size.vh+'px';entry.node.style.transform=`translate(-50%,-50%) translate(${x+direction*(edge+baseWidth*scale/2)}px,${y}px) scale(${scale})`;if(entry.node.style.visibility==='visible'||!stage.classList.contains('smooth-zoom'))entry.node.style.visibility='visible'}edge+=baseWidth*scale;
      }
    }
  }
  function apply(){if(disposed)return;const size=dimensions();if(!size)return;const {w,h,nw,nh,vw,vh}=size;const mx=Math.max(0,(vw*scale-w)/2),my=Math.max(0,(vh*scale-h)/2);x=Math.max(-mx,Math.min(mx,x));y=Math.max(-my,Math.min(my,y));img.style.width=nw+'px';img.style.height=nh+'px';img.style.transform=`translate(-50%,-50%) translate(${x}px,${y}px)${rotation?` rotate(${rotation}deg)`:""} scale(${scale})`;$('zoomValue').textContent=Math.round(scale*100)+'%';stage.classList.toggle('zoomed',scale>fit*1.01);$('zoomOut').disabled=scale<=Math.min(fit,0.1);$('zoomIn').disabled=scale>=8;$('zoomFit').disabled=$('zoomActual').disabled=$('rotateLeft').disabled=$('rotateRight').disabled=false;stage.dataset.rotation=String(rotation);initialized=true;stage.setAttribute('aria-busy','false');img.style.visibility='visible';updateNeighbors()}

  function stopSmoothZoom(freeze){
    if(!stage.classList.contains('smooth-zoom'))return;
    if(freeze&&initialized&&typeof window.DOMMatrixReadOnly==='function')try{const transform=getComputedStyle(img).transform;if(transform&&transform!=='none'){const matrix=new window.DOMMatrixReadOnly(transform),actual=Math.hypot(matrix.a,matrix.b);if(Number.isFinite(actual)&&actual>0){scale=actual;x=matrix.e+img.naturalWidth/2;y=matrix.f+img.naturalHeight/2}}}catch{}
    clearTimeout(smoothTimer);smoothTimer=null;stage.classList.remove('smooth-zoom');if(freeze&&!disposed)apply();
  }
  function startSmoothZoom(){
    if(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches){stopSmoothZoom(false);return}
    clearTimeout(smoothTimer);stage.classList.add('smooth-zoom');smoothTimer=setTimeout(()=>{smoothTimer=null;stage.classList.remove('smooth-zoom');if(!disposed)apply()},180);
  }
  function reset(smooth=false){if(disposed)return;const size=dimensions();if(!size)return;if(smooth)startSmoothZoom();else stopSmoothZoom(false);const {w,h,vw,vh}=size;fit=Math.min(1,w/vw,h/vh);scale=fit;x=y=0;apply()}
  function rotate(direction){if(disposed||!initialized)return;stopSmoothZoom(false);rotation=(rotation+direction*90+360)%360;pointers.clear();gesture=null;lastTap=0;reset()}
  function zoom(value,cx,cy,smooth=true){if(!initialized||disposed)return;if(smooth)startSmoothZoom();else stopSmoothZoom(false);const box=stage.getBoundingClientRect();const ax=(cx??box.left+box.width/2)-box.left-box.width/2,ay=(cy??box.top+box.height/2)-box.top-box.height/2;const next=Math.max(Math.min(fit,0.1),Math.min(8,value));x=ax-(ax-x)*next/scale;y=ay-(ay-y)*next/scale;scale=next;apply()}
  function toggle(cx,cy){if(scale>fit*1.01)reset(true);else zoom(Math.max(1,fit*2),cx,cy)}

  stage.addEventListener('wheel',e=>{e.preventDefault();const unit=e.deltaMode===1?16:e.deltaMode===2?stage.clientHeight:1;zoom(scale*Math.exp(-Math.max(-120,Math.min(120,e.deltaY*unit))*0.0025),e.clientX,e.clientY)},{passive:false});
  stage.ondblclick=e=>{if(Date.now()-lastTouch<500)return;e.preventDefault();toggle(e.clientX,e.clientY)};
  stage.addEventListener('pointerdown',e=>{if(e.button!==0)return;stopSmoothZoom(true);stage.setPointerCapture?.(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});if(pointers.size===1)gesture={startX:e.clientX,startY:e.clientY,x,y,moved:false,pinch:false,neighbor:Number(e.target.closest?.('[data-neighbor-index]')?.dataset.neighborIndex??-1)};if(pointers.size===2){const [a,b]=[...pointers.values()];gesture={distance:Math.hypot(a.x-b.x,a.y-b.y),scale,pinch:true,moved:true}}});
  stage.addEventListener('pointermove',e=>{if(!pointers.has(e.pointerId)||!gesture)return;pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});if(pointers.size>=2){const [a,b]=[...pointers.values()];if(gesture.distance>0)zoom(gesture.scale*Math.hypot(a.x-b.x,a.y-b.y)/gesture.distance,(a.x+b.x)/2,(a.y+b.y)/2,false);return}if(gesture.pinch)return;const dx=e.clientX-gesture.startX,dy=e.clientY-gesture.startY;if(Math.hypot(dx,dy)>8)gesture.moved=true;if(scale>fit*1.01){x=gesture.x+dx;y=gesture.y+dy;apply()}});
  stage.addEventListener('pointerup',e=>{if(!pointers.has(e.pointerId))return;const g=gesture;pointers.delete(e.pointerId);if(!pointers.size&&g&&!g.pinch){const dx=e.clientX-g.startX,dy=e.clientY-g.startY;if(scale<=fit*1.01&&Math.abs(dx)>60&&Math.abs(dy)<80)advance(dx<0?1:-1);else if(!g.moved&&g.neighbor>=0&&imagePreviewMode==='continuous'){preview(g.neighbor)}else if(e.pointerType==='touch'&&!g.moved){lastTouch=Date.now();if(lastTouch-lastTap<330){toggle(e.clientX,e.clientY);lastTap=0}else lastTap=lastTouch}}if(!pointers.size)gesture=null});
  stage.addEventListener('pointercancel',e=>{pointers.delete(e.pointerId);if(!pointers.size)gesture=null});
  img.onload=()=>{const revision=++loadRevision;const reveal=()=>{if(disposed||revision!==loadRevision)return;decoded=true;reset();if(pendingSnapshot){const saved=pendingSnapshot;pendingSnapshot=null;imageViewer?.restore?.(saved)}showImagePreviewHint(Boolean(img.dataset.compatible))};if(typeof img.decode==='function')img.decode().then(reveal,reveal);else reveal()};
  $('zoomIn').onclick=()=>zoom(scale*1.25);$('zoomOut').onclick=()=>zoom(scale/1.25);$('zoomFit').onclick=()=>reset(true);$('zoomActual').onclick=()=>zoom(1);$('rotateLeft').onclick=()=>rotate(-1);$('rotateRight').onclick=()=>rotate(1);
  const resize=()=>{stopSmoothZoom(false);if(!initialized||scale<=fit*1.01)reset();else apply();centerViewerThumbnail()};let observer;if(typeof ResizeObserver!=='undefined'){observer=new ResizeObserver(resize);observer.observe(stage)}else addEventListener('resize',resize);
  imageViewer={loading,snapshot(){return initialized&&!disposed?{zoom:scale,x,y,rotation}:null},restore(saved){if(disposed||!saved)return;if(!initialized){pendingSnapshot=saved;return}rotation=[0,90,180,270].includes(saved.rotation)?saved.rotation:0;reset();if(Number.isFinite(saved.zoom))scale=Math.max(Math.min(fit,0.1),Math.min(8,saved.zoom));x=Number.isFinite(saved.x)?saved.x:0;y=Number.isFinite(saved.y)?saved.y:0;apply()},modeChanged(){if(disposed)return;stopSmoothZoom(true);if(imagePreviewMode!=='continuous')releaseNeighbors();apply()},dispose(){disposed=true;stopSmoothZoom(false);releaseNeighbors();loadRevision++;observer?.disconnect();removeEventListener('resize',resize);img.onload=img.onerror=null;img.removeAttribute('src')},key(e){if(!initialized)return false;if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key.toLowerCase()==='r'){rotate(e.shiftKey?-1:1);return true}if(['+','='].includes(e.key)){zoom(scale*1.25);return true}if(e.key==='-'){zoom(scale/1.25);return true}if(e.key==='0'){reset(true);return true}if(scale>fit*1.01&&e.key.startsWith('Arrow')){stopSmoothZoom(true);if(e.key==='ArrowLeft')x+=60;if(e.key==='ArrowRight')x-=60;if(e.key==='ArrowUp')y+=60;if(e.key==='ArrowDown')y-=60;apply();return true}return false}};
  loading();if(img.complete&&img.naturalWidth>0)img.onload();
}
document.addEventListener('keydown',event=>{
 const viewer=$('viewer'),kind=rows[previewIndex]?.Kind;
 if(!viewer?.open||viewerShortcutBlocked(event)||!['image','video'].includes(kind))return;
 const focus=document.activeElement;
 for(const node of [focus,event.target]){
   if(node?.isContentEditable||node?.closest?.('input,textarea,select,video,[role=slider],.video-preview-options,dialog:not(#viewer)'))return;
 }
 // Zoomed images consume arrows for panning. Otherwise the same four keys
 // use the viewer buttons' same-kind and cross-page navigation.
 if(kind==='image'&&imageViewer?.key(event)){event.preventDefault();return}
 const step=viewerArrowStep(event.key);
 // A single video with no other pages keeps its playback shortcuts.
 const onlyVideo=kind==='video'&&filmstripItems.length===1&&(showAll||total<=pageSize);
 if(step&&!event.shiftKey&&!onlyVideo){event.preventDefault();advance(step);return}
 if(kind!=='video')return;
 const media=$('viewerBody').querySelector('video');if(!media||!videoPlayback)return;const key=event.key.toLowerCase();
 if(key===' '){if(focus?.matches('button,a,[role=button]'))return;event.preventDefault();if(media.paused)videoPlayback.play();else media.pause()}
 else if(key==='j'||key==='l'){event.preventDefault();videoPlayback.seek(videoPlayback.position().time+(key==='l'?5:-5))}
 else if(key==='arrowleft'||key==='arrowright'){event.preventDefault();videoPlayback.seek(videoPlayback.position().time+step*(event.shiftKey?1:5))}
 else if(key==='arrowup'||key==='arrowdown'){event.preventDefault();media.volume=Math.max(0,Math.min(1,media.volume-step*0.05))}
 else if(key==='m'){event.preventDefault();media.muted=!media.muted}
 else if(key==='f'){event.preventDefault();$('mediaFullscreen').click()}
});

function configureImagePreview(item){
  const image=item?.Kind==='image',video=item?.Kind==='video',media=image||video,dock=$('viewerImageActions'),footer=$('viewer').querySelector('.viewer-footer'),tools=$('viewerTools'),hint=$('viewerHint');
  explorerCopyAttribute($('toggleFilmstrip'),'title',window.toolboxSettings?.AutoHideMediaBars===false?'显示或隐藏画面下方的缩略图栏':'显示或隐藏缩略图；电脑端将鼠标移到画面底部可显示');
  $('viewerImageHelp').open=false;$('viewerImageHelp').hidden=video;$('viewerVideoOptions').hidden=!video;$('continuousCountControl').hidden=imagePreviewMode!=='continuous';$('viewer').classList.toggle('continuous-preview',image&&imagePreviewMode==='continuous');
  const strip=$('viewerFilmstrip'),imageHint=$('viewerImageHint'),stripParent=media?$('viewerBody').parentElement:$('viewerSurface');
  if(media){if(tools.parentElement!==dock)dock.prepend(tools);if(hint.parentElement!==imageHint)imageHint.append(hint)}
  else{if(hint.parentElement!==footer)footer.prepend(hint);if(tools.parentElement!==footer)footer.append(tools)}
  if(strip.parentElement!==stripParent)stripParent.append(strip);
  if(dock.hidden!==!media)dock.hidden=!media;if(footer.hidden!==media)footer.hidden=media;
}
function sameBrowserPath(a,b){const normalize=p=>p.replace(/[\\/]+$/,'')||'/';return separator()==='\\'?normalize(a).toLowerCase()===normalize(b).toLowerCase():normalize(a)===normalize(b)}
let compactViewerSlots=null,compactViewerInstalled=false;
function configureCompactViewer(){
  const menu=$('viewerMore'),panel=$('viewerMorePanel');if(!menu||!panel)return;
  const viewer=$('viewer'),pin=$('viewerPin');
  const saveSlot=node=>{const slot=document.createComment('preview-action');node.before(slot);return{node,slot}};
  if(!compactViewerSlots)compactViewerSlots=['viewerInfo','viewerTextActions','viewerQueueToggle','viewerNative','viewerDownload','viewerVideoOptions','viewerImageActions'].map(id=>saveSlot($(id)));
  if(pin&&!compactViewerSlots.some(item=>item.node===pin))compactViewerSlots.push(saveSlot(pin));
  const videoWideWidth=pin?1260:1180;
  const media=['image','video'].includes(viewer.dataset.kind);
  const root=document.documentElement;
  const extraWidth=media&&(!root.lang.startsWith('zh')||root.dataset.uiFont==='mono'||root.dataset.uiFont==='serif')?160:0;
  const wideWidth=(viewer.dataset.kind==='image'?1560:viewer.dataset.kind==='video'?videoWideWidth:760)+extraWidth;
  const width=viewer.open&&viewer.classList.contains('pane-preview')&&!document.fullscreenElement?viewer.clientWidth:window.innerWidth;
  const compact=width<=wideWidth||Boolean(window.matchMedia?.('(max-height:500px) and (pointer:coarse)').matches);
  viewer.classList.toggle('viewer-compact',compact);
  // iOS Chrome's normal browser view already reserves the top safe area.
  // Keep the inset for Safari, standalone launches and actual fullscreen.
  const immersive=Boolean(document.fullscreenElement||document.webkitFullscreenElement||navigator.standalone||window.matchMedia?.('(display-mode: standalone), (display-mode: fullscreen)').matches);
  viewer.classList.toggle('ios-chrome-browser',/\bCriOS\//.test(navigator.userAgent)&&!immersive);
  const files=$('viewerMoreFiles');
  for(const {node,slot} of compactViewerSlots){if(compact){const target=['viewerQueueToggle','viewerNative','viewerDownload','viewerVideoOptions','viewerPin'].includes(node.id)?files:panel;if(node.parentElement!==target)target.append(node)}else if(node.parentNode!==slot.parentNode)slot.after(node)}
  if(compact)panel.insertBefore(files,$('viewerTextActions'));
  const name=$('viewerMoreName');name.title=name.textContent=$('viewerTitle').textContent;
  if(!compact)menu.open=false;
  updateViewerHeaderGeometry();
}
function updateViewerHeaderGeometry(){
  if(!$('viewer').open)return;
  const height=Math.ceil($('viewer').querySelector('.viewer-header').getBoundingClientRect().height),surface=$('viewerSurface');
  if(height>0&&surface.style.getPropertyValue('--viewer-header-height')!==height+'px')surface.style.setProperty('--viewer-header-height',height+'px');
}
function installVideoFilmstripHover(){
  const main=$('viewerBody').parentElement,strip=$('viewerFilmstrip'),viewer=$('viewer');
  const hide=()=>strip.classList.remove('video-rail-visible');
  main.addEventListener('pointermove',event=>{
    if(event.pointerType!=='mouse'||event.buttons||viewer.dataset.kind!=='video'||strip.hidden)return;
    // Only the exposed bottom padding targets main. Keep the rail open while
    // crossing the playback controls without intercepting their pointer events.
    if(event.target===main)strip.classList.add('video-rail-visible');
    else if(strip.classList.contains('video-rail-visible')&&!strip.contains(event.target)&&
      event.clientY<strip.getBoundingClientRect().top)hide();
  });
  main.addEventListener('pointerleave',hide);
  viewer.addEventListener('close',hide);
}
function initializeMediaTools(){
  configureCompactViewer();
  if(!compactViewerInstalled){
  compactViewerInstalled=true;
  installVideoFilmstripHover();
  $('viewerQuality').append(window.toolboxActions.icon('layers'));
  window.addEventListener('resize',configureCompactViewer);
  window.addEventListener('hamster-presentation-change',configureCompactViewer);
  document.addEventListener('fullscreenchange',configureCompactViewer);
  document.addEventListener('webkitfullscreenchange',configureCompactViewer);
  window.matchMedia?.('(display-mode: standalone), (display-mode: fullscreen)').addEventListener?.('change',configureCompactViewer);
  const more=$('viewerMore');
  document.addEventListener('pointerdown',event=>{if(more.open&&!more.contains(event.target))more.open=false});
  more.addEventListener('keydown',event=>{if(event.key==='Escape'&&more.open){event.preventDefault();event.stopPropagation();more.open=false;more.querySelector('summary').focus({preventScroll:true})}});
  more.addEventListener('click',event=>{if(['viewerQueueToggle','viewerDownload','viewerNative','viewerVideoOptions','mediaFullscreen'].includes(event.target.closest('button')?.id))more.open=false});
  $('viewer').addEventListener('close',()=>{more.open=false});
  }
  // One persistent observer handles wrapped tools, fullscreen and UI scaling.
  // Only overlay panel offsets change; the image/video viewport stays stable.
  if(!viewerHeaderTracking){
    viewerHeaderTracking=true;
    if(typeof ResizeObserver!=='undefined')new ResizeObserver(updateViewerHeaderGeometry).observe($('viewer').querySelector('.viewer-header'));
    window.addEventListener('resize',updateViewerHeaderGeometry);
  }
  try{const saved=localStorage.getItem('hamster.files.video-speed.v1');if([...$('videoSpeed').options].some(option=>option.value===saved))$('videoSpeed').value=saved}catch{}
  document.addEventListener('pointerdown',event=>{const panel=$('videoPreviewOptions');if(panel&&!panel.hidden&&!panel.contains(event.target)&&!$('viewerVideoOptions').contains(event.target)){panel.hidden=true;$('viewerVideoOptions').setAttribute('aria-expanded','false')}});
  document.addEventListener('keydown',event=>{const panel=$('videoPreviewOptions');if(event.key==='Escape'&&panel&&!panel.hidden&&event.target.closest?.('dialog')===$('viewer')){event.preventDefault();event.stopPropagation();panel.hidden=true;$('viewerVideoOptions').setAttribute('aria-expanded','false');$('viewerVideoOptions').focus({preventScroll:true})}},true);

  try{imagePreviewMode=localStorage.getItem('hamster.files.image-preview-mode.v1')==='continuous'?'continuous':'single'}catch{}
  try{const saved=Number(localStorage.getItem('hamster.files.image-preview-count.v1'));if(Number.isInteger(saved)&&saved>=1&&saved<=10)continuousImageCount=saved}catch{}
  $('continuousImageCount').value=continuousImageCount;$('continuousCountControl').hidden=imagePreviewMode!=='continuous';
  const changeContinuousCount=normalize=>{const raw=Number($('continuousImageCount').value);if(!Number.isInteger(raw)||raw<1||raw>10){if(normalize)$('continuousImageCount').value=continuousImageCount;return}if(raw===continuousImageCount)return;continuousImageCount=raw;try{localStorage.setItem('hamster.files.image-preview-count.v1',String(raw))}catch{}imageViewer?.modeChanged()};$('continuousImageCount').oninput=()=>changeContinuousCount(false);$('continuousImageCount').onchange=()=>changeContinuousCount(true);
  $('imagePreviewMode').value=imagePreviewMode;$('imagePreviewMode').onchange=()=>{imagePreviewMode=$('imagePreviewMode').value==='continuous'?'continuous':'single';try{localStorage.setItem('hamster.files.image-preview-mode.v1',imagePreviewMode)}catch{}$('continuousCountControl').hidden=imagePreviewMode!=='continuous';if(imagePreviewMode==='continuous')stopViewerImagePrefetch();$('viewer').classList.toggle('continuous-preview',rows[previewIndex]?.Kind==='image'&&imagePreviewMode==='continuous');showImagePreviewHint(Boolean($('viewerBody').querySelector('.image-stage>img:not(.continuous-neighbor)')?.dataset.compatible));imageViewer?.modeChanged()};
  initializeNativePlayer();
  const applyListMode=()=>{
    const mode=window.toolboxFeedback?.listVideoMode?.();
    if(mode)hoverPreviewEnabled=mode==='hover';
    stopVideoHover();listVideoPreviews.configure(mode);updateHoverPreviewControl();
  };
  applyListMode();
  if(!hoverLifecycleInstalled)window.addEventListener('toolbox-list-video-preview',applyListMode);
  $('hoverPreview').onclick=async()=>{
    const mode=window.toolboxFeedback?.listVideoMode?.(),select=$('ListVideoPreview');
    if(mode&&select){
      if(!select.disabled){select.value=mode==='off'?'hover':'off';select.dispatchEvent(new Event('change'))}
      return;
    }
    stopVideoHover();const previous=hoverPreviewEnabled;hoverPreviewEnabled=!previous;
    updateHoverPreviewControl();cacheExplorerView();
    if(!await savePreferences({hoverPreview:hoverPreviewEnabled})){hoverPreviewEnabled=previous;updateHoverPreviewControl();cacheExplorerView()}
  };
  if(!hoverLifecycleInstalled){hoverLifecycleInstalled=true;window.addEventListener('scroll',stopVideoHover,{passive:true,capture:true});window.addEventListener('blur',stopVideoHover);window.addEventListener('pagehide',()=>{stopVideoHover();clearViewerImageCache()});document.addEventListener('visibilitychange',()=>{if(document.hidden){stopVideoHover();stopViewerImagePrefetch()}});document.addEventListener('pointerdown',event=>{if(event.pointerType==='touch')lastHoverTouch=Date.now();stopVideoHover()},{capture:true});document.addEventListener('touchstart',()=>{lastHoverTouch=Date.now();stopVideoHover()},{passive:true,capture:true})}
  $('viewerQueueToggle').onclick=()=>{viewerQueueOpen=!viewerQueueOpen;updateViewerQueue()};$('viewerQueueClose').onclick=()=>{viewerQueueOpen=false;updateViewerQueue();$('viewerQueueToggle').focus()};
  $('toggleFilmstrip').onclick=()=>{filmstripCollapsed=!filmstripCollapsed;updateViewerFilmstrip()};
  if(!viewerImageHelpInstalled){viewerImageHelpInstalled=true;const imageHelp=$('viewerImageHelp');
    document.addEventListener('pointerdown',event=>{if(imageHelp.open&&!imageHelp.contains(event.target))imageHelp.open=false});
    imageHelp.addEventListener('keydown',event=>{if(event.key==='Escape'&&imageHelp.open){event.preventDefault();event.stopPropagation();imageHelp.open=false;imageHelp.querySelector('summary').focus()}});
  }
  $('viewerThumbnails').onwheel=event=>{const rail=$('viewerThumbnails');if(event.ctrlKey||event.metaKey||Math.abs(event.deltaX)>=Math.abs(event.deltaY))return;const factor=event.deltaMode===1?32:event.deltaMode===2?rail.clientWidth:1;const next=Math.max(0,Math.min(rail.scrollWidth-rail.clientWidth,rail.scrollLeft+event.deltaY*factor));if(next!==rail.scrollLeft){event.preventDefault();rail.scrollLeft=next}};
  $('mediaFullscreen').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else if($('viewerSurface').requestFullscreen)await $('viewerSurface').requestFullscreen();else{const video=$('viewerBody').querySelector('video');if(video?.webkitEnterFullscreen)video.webkitEnterFullscreen();else viewerNotice('当前浏览器不支持全屏，可横屏查看')}}catch{viewerNotice('当前设备未允许全屏')}};

}
