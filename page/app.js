(()=>{
const retry=document.getElementById('retry'),message=document.getElementById('message');
retry.onclick=()=>location.reload();
function explain(text){message.textContent=text;retry.hidden=false}
async function launch(){
 message.textContent='正在等待 Magpie 确认连接（0.7.1）…';
 const timer=setTimeout(()=>explain('Magpie 未确认连接，请重新进入插件。'),5000);
 try{
  if(!window.magpie?.ready)throw Error('bridge');
  await window.magpie.ready;
  clearTimeout(timer);
  retry.hidden=true;
  const service=window.magpie.service;
  const url=new URL(service||'http://127.0.0.1:3497/',location.href);
  if(!['http:','https:'].includes(url.protocol))throw Error('service');
  if(!url.pathname.endsWith('/'))url.pathname+='/';
  message.textContent='Magpie 已连接，正在打开日报…';
  // Finish loading the bridge document before navigating its frame.
  const open=()=>setTimeout(()=>{
   try{location.replace(url.href)}catch{explain('无法打开日报服务。');return}
   setTimeout(()=>explain('日报服务未打开，请检查本机服务。'),5000);
  },250);
  if(document.readyState==='complete')open();else window.addEventListener('load',open,{once:true});
 }catch{clearTimeout(timer);explain('未能连接 Magpie 插件服务，请重新打开插件。')}
}
launch();
})();
