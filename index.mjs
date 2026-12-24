import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {generate} from './ai.mjs';
const host='127.0.0.1:3497';
const base=new URL('.',import.meta.url);
const page=readFileSync(new URL('daily.html',base));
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
 res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'");
 res.setHeader('X-Content-Type-Options','nosniff');
 const fail=(code,s)=>{res.writeHead(code,{'Content-Type':'text/plain;charset=utf-8'});res.end(s)};
 if(req.headers.host!==host)return fail(403,'仅本机访问');
 if(req.url==='/'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});return res.end(page)}
 if(req.method!=='POST'||req.headers.origin!==`http://${host}`||req.headers['x-daily']!=='1')return fail(403,'请从本机日报页面操作');
 if(req.url==='/model')return fail(200,process.env.DAILY_MODEL||'');
 if(req.url==='/models'){
  models=[...new Set([process.env.DAILY_MODEL,...await catalog()].filter(Boolean))];
  return fail(200,JSON.stringify(models));
 }
 if(req.url==='/summarize'){
  const model=decodeModel(req.headers['x-model']);
  if(!models.includes(model))return fail(403,'请选择网关目录中的模型');
  if(busy)return fail(429,'正在处理其他请求');
  busy=true;
  try{
   let input='';req.setEncoding('utf8');
   for await(const chunk of req){input+=chunk;if(input.length>60000)return fail(413,'素材过长，请精简后重试')}
    return fail(200,await generate(input,fetch,{DAILY_MODEL:model,DAILY_GATEWAY_KEY:process.env.DAILY_GATEWAY_KEY}));
  }catch{return fail(502,'模型未返回完整日报，请检查网关、模型与授权。原稿已保留。')}
  finally{busy=false}
 }
 const [,mode,date]=/^\/(daily|week|month)\/(\d{4}-\d\d-\d\d)$/.exec(req.url)||[];
 if(!date)return fail(400,'日期无效');
 if(busy)return fail(429,'正在生成另一份日报，请稍后再试');
 busy=true;
 execFile('node',[fileURLToPath(new URL('daily.mjs',base)),date,mode],{timeout:120000,maxBuffer:16*1024*1024},(err,out)=>{
  busy=false;
  if(err)return fail(500,'读取失败，请检查日期、Node 24、Magpie 命令及会话权限。');
  res.writeHead(200,{'Content-Type':'application/json'});res.end(out);
 });
});
server.on('error',e=>console.error('gateway-daily:',e.code));
server.listen(3497,'127.0.0.1');
export default {id:'gateway-daily',server:async()=>({})};
function decodeModel(value){try{return decodeURIComponent(value||'')}catch{return ''}}
