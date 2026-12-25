import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {compose,options,prepare} from './quality.mjs';
import {reports,settings} from './reports.mjs';
import {renderReport} from './layout.mjs';
import {scheduler} from './scheduler.mjs';
import {filters} from './filters.mjs';
import {remoteConfig,setRemote,transfer,autoPush} from './remote.mjs';
const tasks=scheduler();
const host='127.0.0.1:3497';
const pageKey=randomUUID();
const base=new URL('.',import.meta.url);
let busy=false;
let models=[];
async function catalog(){
 const headers=process.env.DAILY_GATEWAY_KEY?{Authorization:`Bearer ${process.env.DAILY_GATEWAY_KEY}`} : {};
 try{
  const r=await fetch('http://127.0.0.1:3425/v1/models',{headers,redirect:'error',signal:AbortSignal.timeout(5000)});
  if(r.ok)return (await r.json()).data.map(m=>m.id).filter(id=>typeof id==='string'&&id);
 }catch{}
 return [];
}
const server=createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.setHeader('Content-Security-Policy',`default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' http://${host}; base-uri 'none'; form-action 'none'`);
 res.setHeader('X-Content-Type-Options','nosniff');
 const fail=(code,s)=>{res.writeHead(code,{'Content-Type':'text/plain;charset=utf-8'});res.end(s)};
 if(req.headers.host!==host)return fail(403,'仅本机访问');
 if(req.url.split('?')[0]==='/'&&req.method==='GET'){
  res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
  return res.end(readFileSync(new URL('daily.html',base),'utf8')
   .replace('/*REPORT_FORMATTER*/',()=>renderReport.toString()+'\n'+prepare.toString()).replace('__DAILY_PAGE_KEY__',pageKey)
   .replace('/*MARKDOWN_RENDERER*/',()=>readFileSync(new URL('vendor/dist/markdown-it.min.js',base),'utf8')));
 }
 // A sandboxed frame has an opaque origin. Never allow cross-origin reads of the page itself.
 const origin=req.headers.origin;
 if(origin==='null'&&req.method==='OPTIONS'&&req.headers['access-control-request-method']==='POST'){
  res.writeHead(204,{'Access-Control-Allow-Origin':'null','Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'X-Daily, X-Model, X-Period, X-Daily-Page, X-Quality, Content-Type','Vary':'Origin'});return res.end();
 }
 const embedded=(origin==='null'||!origin)&&req.headers['x-daily-page']===pageKey;
 if(req.method!=='POST'||(origin!==`http://${host}`&&!embedded)||req.headers['x-daily']!=='1')return fail(403,'请刷新并从日报页面操作');
 if(embedded&&origin==='null'){res.setHeader('Access-Control-Allow-Origin','null');res.setHeader('Vary','Origin')}
 if(req.url==='/filters'){
  try{
   let body='';for await(const chunk of req){body+=chunk;if(body.length>1024)return fail(413,'内容过长')}
   return fail(200,JSON.stringify(filters(JSON.parse(body||'{}').rules)));
  }catch{return fail(400,'无法读写过滤设置')}
 }
 if(req.url==='/reports'){
  try{
   let body='';req.setEncoding('utf8');
   for await(const chunk of req){body+=chunk;if(body.length>500000)return fail(413,'内容过长')}
   const input=JSON.parse(body);delete input.task;
   if(input.action==='remote'){
    const {directory}=settings();if(directory!==input.directory)return fail(409,'报告目录已变更，请刷新');
    const cfg=remoteConfig(directory);
    if(input.op==='get')return fail(200,JSON.stringify(cfg));
    if(input.op==='check')return fail(200,JSON.stringify(await transfer(directory,input.config)));
    if(JSON.stringify(input.previous)!==JSON.stringify(cfg))return fail(409,'远端配置已更新，请刷新后重试');
    if(input.op==='save')return fail(200,JSON.stringify(setRemote(directory,input.config)));
    if(input.op!=='push'||!cfg)return fail(400,'请先保存远端仓库');
    const report=reports({action:'open',mode:'week',directory,name:input.name});
    return fail(200,JSON.stringify(await transfer(directory,cfg,report)));
   }
   const out=reports(input);
   if(input.action==='save'&&input.mode==='week')await autoPush(input.directory,out);
   return fail(200,JSON.stringify(out));
  }catch(e){return fail(400,e.code?'无法读写，请检查路径、权限和磁盘空间':e.message)}
 }
 if(req.url==='/tasks'){
  try{
   let body='';req.setEncoding('utf8');
   for await(const chunk of req){body+=chunk;if(body.length>12000)return fail(413,'请求过长')}
   const input=JSON.parse(body);
   if(input.action==='configure')return fail(200,JSON.stringify(tasks.configure(input.config,models)));
   if(input.action==='run'){
    if(busy)return fail(429,'正在处理其他请求');
    if(input.mode!=='collect'&&input.model!==tasks.view().config.models[input.mode])return fail(409,'模型设置已变更，请刷新');
    if(input.mode==='daily'&&input.model&&JSON.stringify(input.quality)!==JSON.stringify(tasks.view().config.quality))return fail(409,'日报质量设置已更新，请刷新');
    return fail(200,JSON.stringify(await tasks.start(input.mode,input.date)));
   }
   return fail(200,JSON.stringify(tasks.view()));
  }catch(e){return fail(400,e.code?'无法读写任务设置':e.message)}
 }
 if(req.url==='/model')return fail(200,process.env.DAILY_MODEL||'');
 if(req.url==='/diagnostics'){
  const ids=await catalog(),config=tasks.view().config;
  const rows=[{name:'网关模型目录',value:ids.length?`可访问，共 ${ids.length} 个模型`:'不可达、未授权或目录为空'}];
  for(const [m,label] of Object.entries({daily:'日报',week:'周报',month:'月报'})){
   const id=config.models[m];rows.push({name:label+'模型',value:id?id+(ids.includes(id)?' · 已列出，未试调':' · 目录未确认'):'仅本地'});
  }
  rows.push({name:'定时采集',value:config.enabled.includes('collect')?`每 ${config.interval} 分钟`:'未开启，周报仍会按需补采'});
  execFile('node',[fileURLToPath(new URL('daily.mjs',base)),'--diagnostics'],{timeout:20000},(err,out)=>{
   try{rows.push(...JSON.parse(out))}catch{rows.push({name:'本地检查',value:'未完成，请检查 Node、Magpie CLI 和目录权限'})}
   fail(200,JSON.stringify(rows));
  });return;
 }
 if(req.url==='/models'){
  models=[...new Set([process.env.DAILY_MODEL,...await catalog()].filter(Boolean))];
  return fail(200,JSON.stringify(models));
 }
 if(req.url==='/summarize'){
  const model=decodeModel(req.headers['x-model']);
  if(!models.includes(model))return fail(403,'请选择网关目录中的模型');
  if(busy||tasks.view().running)return fail(429,'正在处理其他请求');
  busy=true;
  try{
   let input='';req.setEncoding('utf8');
   for await(const chunk of req){input+=chunk;if(input.length>60000)return fail(413,'素材过长，请精简后重试')}
    const mode=req.headers['x-period']||'daily';
    if(!['daily','week','month'].includes(mode))return fail(400,'无效周期');
    const quality=tasks.view().config.quality;
    if(mode==='daily'&&req.headers['x-quality']!==encodeURIComponent(JSON.stringify(quality)))return fail(409,'生成模式已更新，请刷新后重新预览');
    return fail(200,await compose({input,mode,model,cfg:settings(),quality:options(quality,models)}));
  }catch(e){return fail(502,e.quality||e.gateway?e.message:'模型未返回完整报告，原稿已保留。')}
  finally{busy=false}
 }
 const [,mode,date]=/^\/(daily|week|month)\/(\d{4}-\d\d-\d\d)$/.exec(req.url)||[];
 if(!date)return fail(400,'日期无效');
 if(busy||tasks.view().running)return fail(429,'正在生成另一份日报，请稍后再试');
 busy=true;
 execFile('node',[fileURLToPath(new URL('daily.mjs',base)),date,mode,...(req.headers['x-period']===mode?['--review']:[])],{timeout:mode==='week'?420000:120000,maxBuffer:16*1024*1024},(err,out)=>{
  busy=false;
  if(err)return fail(500,'读取失败，请检查日期、Node 24、Magpie 命令及会话权限。');
  res.writeHead(200,{'Content-Type':'application/json'});res.end(out);
 });
});
server.on('error',e=>console.error('gateway-daily:',e.code));
server.listen(3497,'127.0.0.1',()=>{
 const tick=()=>{if(!busy)tasks.tick().catch(()=>console.error('gateway-daily: 任务调度异常'))};
 const timer=setInterval(tick,15000);timer.unref();server.once('close',()=>clearInterval(timer));tick();
});
export default {id:'gateway-daily',server:async()=>({})};
function decodeModel(value){try{return decodeURIComponent(value||'')}catch{return ''}}
