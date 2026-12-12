'use strict';
(()=>{
 const field=document.getElementById('adminPassword'),submit=document.getElementById('adminLogin'),message=document.getElementById('adminError'),show=document.getElementById('adminShow'),factor=document.getElementById('adminFactor');
 const copy=(node,source)=>{
  if(window.hamsterPresentation)window.hamsterPresentation.setText(node,source);
  else node.textContent=source;
 };
 let recovery=false;
 document.getElementById('adminRecovery').onclick=()=>{recovery=!recovery;factor.value='';factor.inputMode=recovery?'text':'numeric';document.getElementById('adminFactorLabel').textContent=recovery?'单次恢复码':'验证器动态码';document.getElementById('adminRecovery').textContent=recovery?'改用验证器动态码':'改用恢复码';document.getElementById('adminFactorHelp').textContent=recovery?'恢复码仍需配合管理员口令，每个恢复码只能使用一次。':'请输入验证器的 6 位动态码；每组动态码只能成功登录一次。';factor.focus()};
 if(new URLSearchParams(location.search).get('reason')==='expired'){
   copy(message,'管理员会话已过期，请重新登录。');
 }
 show.onclick=()=>{const hidden=field.dataset.hidden==='true';field.dataset.hidden=String(!hidden);show.textContent=hidden?'隐藏':'显示'};
 submit.onclick=async()=>{
  if(submit.disabled)return;submit.disabled=true;copy(message,'');
  try{const response=await fetch('/admin/login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Hamster-Browser':'1'},body:JSON.stringify({Password:field.value,Code:factor.value.trim()})});if(!response.ok)throw Error((await response.text()).trim());const result=await response.json();if(result.TwoFactorRequired){document.getElementById('adminFactorRow').hidden=false;factor.value='';factor.focus();return}if(typeof result.URL!=='string'||!result.URL.startsWith('/?session='))throw Error('登录响应无效，请重试');field.value='';factor.value='';location.replace(result.URL);}
  catch(error){copy(message,error.message||'连接失败，请重试')}finally{submit.disabled=false}
 };
 for(const input of [field,factor])input.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();submit.click()}});
})();
