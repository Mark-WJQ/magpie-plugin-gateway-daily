import fs from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {reports,settings,keyFor} from './reports.mjs';
import {generate} from './ai.mjs';
import {renderReport} from './layout.mjs';
import {autoPush} from './remote.mjs';
import {compose,options,prepare,defaults} from './quality.mjs';

const minute=60000,day=1440*minute,offset=480*minute;
const stamp=t=>new Date(t+offset).toISOString().slice(0,16).replace('T',' ');
const titles={collect:'采集',daily:'日报',week:'周报',month:'月报'};
const modes=Object.keys(titles);
const shared=model=>({daily:model,week:model,month:model});
export const initial=()=>({interval:30,daily:'21:00',week:'16:30',month:'18:00',weekday:5,days:[1,2,3,4,5,6,0],enabled:[],models:shared(''),quality:{...defaults},retry:3,catchup:true});
function check(ok,msg){if(!ok)throw Error(msg)}
function valid(config,models){
 const c=Object.fromEntries(Object.keys(initial()).map(k=>[k,config[k]]));
 c.quality=options(c.quality,models);
 check([15,30,60,120].includes(c.interval)&&Number.isInteger(c.retry)&&c.retry>=0&&c.retry<=3&&typeof c.catchup==='boolean','采集或重试设置无效');
 check(Array.isArray(c.enabled)&&c.enabled.every(m=>modes.includes(m)),'任务无效');
 check(['daily','week','month'].every(m=>/^([01]\d|2[0-3]):[0-5]\d$/.test(c[m])),'时间无效');
 const wd=d=>Number.isInteger(d)&&d>=0&&d<=6;
 check(wd(c.weekday)&&Array.isArray(c.days)&&c.days.length&&c.days.every(wd),'请选择日报执行日');
 check(c.models&&typeof c.models==='object','请刷新后分别设置各周期模型');
 c.models=Object.fromEntries(['daily','week','month'].map(m=>{
  const value=c.models[m];check(typeof value==='string'&&(value===''||models.includes(value)),titles[m]+'模型不在目录中，请重新选择');return [m,value];
 }));return c;
}
export function slot(mode,c,t,forward){
 if(mode==='collect')return (Math.floor(t/(c.interval*minute))+(forward?1:0))*c.interval*minute;
 const [h,m]=c[mode].split(':').map(Number);
 let at=Math.floor((t+offset)/day)*day-offset+(h*60+m)*minute;
 for(let n=0;n<34;n++,at+=forward?day:-day){
  const wd=new Date(at+offset).getUTCDay();
  if((forward?at>t:at<=t)&&(mode==='daily'?c.days.includes(wd):mode==='week'?wd===c.weekday:new Date(at+offset+day).getUTCDate()===1))return at;
 }
 throw Error('无法计算执行时间');
}
function collect(date,mode){
 return new Promise((resolve,reject)=>execFile('node',[fileURLToPath(new URL('daily.mjs',import.meta.url)),date,mode],{timeout:mode==='week'?420000:120000,maxBuffer:16*1024*1024},(err,out)=>{
  if(err)return reject(Error('采集失败，请检查 Node、Magpie 及会话授权'));
  try{resolve(JSON.parse(out))}catch{reject(Error('摘要解析失败'))}
 }));
}
export async function execute(mode,date,model,log,reader=collect,ai=generate,quality=defaults){
 const cfg=settings();
 const result=await reader(date,mode==='collect'?'daily':mode);
 const items=result.items.filter(x=>x.basis!=='待核对');log.count=items.length;
 if(mode==='week'&&result.coverage){log.coverage=result.coverage;log.missing=result.missing.length;log.warnings=result.warnings.length}
 if(result.errors||result.usageFailed||result.cache?.failures)throw Error('数据读取不完整，请检查授权、网关或缓存');
 if(mode==='collect'){log.status=items.length?'采集完成':'无可用素材';return}
 if(!items.length){log.status='无可用素材';return}
 const title=titles[mode];
 let body;
 if(model){
  const prepared=prepare(result,items,title),input=JSON.stringify(prepared);
  if(prepared.说明)result.compressed=log.compressed=true;
  check(input.length<=60000,'素材过长，请使用预览模式精简');
  try{body=await compose({input,mode,model,log,cfg,ai,quality})}catch(e){if(e.quality||e.gateway)throw e;throw Error('模型调用异常，未生成报告')}
 }else{
  body=[...new Set(items.map(x=>[[x.day,x.project,x.topic].filter(Boolean).join(' · '),...x.highlights].join('\n')))].map((s,i)=>`${i+1}. ${s}`).join('\n\n');
 }
 const text=renderReport(cfg,{...result,mode,title},items,body,!!model);
 const out=reports({action:'save',mode,date,directory:cfg.directory,text,task:true});
 log.path=out.path;log.status=out.name.includes('-AI-')?'已另存副本':'已保存';log.missing=result.missing?.length||0;
 if(out.git)log.status+=' · Git '+out.git.commit;
 if(out.gitError)log.status=out.gitError;
 if(mode==='week'){
  await autoPush(cfg.directory,out);
  if(out.remote)log.status+=' · 远端 '+out.remote.commit;
  if(out.remoteError)log.status+=' · 远端未确认：'+out.remoteError;
 }
}
export function scheduler({run=execute,clock=Date.now,root=process.env.DAILY_DATA_DIR||join(homedir(),'.local/share/magpie-gateway-daily')}={}){
 const path=join(root,'tasks.json');
 let running=null;
 const state=fs.existsSync(path)?JSON.parse(fs.readFileSync(path,'utf8')):{config:initial(),log:[],slots:{}};
 state.config.models??=shared(state.config.model||'');delete state.config.model;
 state.config.quality??={...defaults,level:state.config.enabled.includes('daily')?'fast':'standard'};
 function persist(){
  fs.mkdirSync(root,{recursive:true,mode:0o700});const tmp=join(root,randomUUID()+'.tmp');
  fs.writeFileSync(tmp,JSON.stringify(state),{flag:'wx',mode:0o600});fs.renameSync(tmp,path);
 }
 function view(){
  const next={};for(const m of state.config.enabled)next[m]=stamp(state.slots[m]?.retryAt||slot(m,state.config,clock(),true));
  return {config:state.config,log:state.log,next,running};
 }
 function configure(config,models){
  check(!running,'任务执行中');const c=valid(config,models);
  const oldSlots=structuredClone(state.slots),oldConfig=state.config;
  for(const m of modes){
   if(!c.enabled.includes(m))delete state.slots[m];
   else if(!state.slots[m]||c[m]!==state.config[m]||m==='collect'&&c.interval!==state.config.interval||m==='week'&&c.weekday!==state.config.weekday||m==='daily'&&String(c.days)!==String(state.config.days))state.slots[m]={at:slot(m,c,clock(),false)};
  }
  state.config=c;
  try{persist()}catch(e){state.config=oldConfig;state.slots=oldSlots;throw e}
  return view();
 }
 async function start(mode,date,trigger='手动',scheduled=null){
  check(!running,'已有任务执行中');check(modes.includes(mode),'任务无效');keyFor('daily',date);check(date<=stamp(clock()).slice(0,10),'不能执行未来日期');
  const model=mode==='collect'?'':state.config.models[mode];
  const log={mode,date,trigger,model,time:stamp(clock()),status:'执行中',count:0};running=mode;
  try{
   state.log.unshift(log);state.log.length=Math.min(100,state.log.length);persist();
   try{await run(mode,date,model,log,undefined,undefined,state.config.quality)}catch(e){
    log.status='失败';log.error=e.code?'文件读写失败':e.message.slice(0,120);
    if(!e.quality&&!e.noRetry&&scheduled&&scheduled.tries<=state.config.retry)scheduled.retryAt=clock()+minute*5;
   }
   persist();return log;
  }finally{running=null}
 }
 async function tick(){
  if(running)return;
  const c=state.config;
  for(const m of modes){
   if(!c.enabled.includes(m))continue;
   const now=clock(),due=slot(m,c,now,false),last=state.slots[m];
   if(due>last.at){
    state.slots[m]={at:due,tries:0};
    if(!c.catchup&&now-due>=minute){persist();continue}
   }else if(!last.retryAt||now<last.retryAt)continue;
   const job=state.slots[m];delete job.retryAt;job.tries++;
   await start(m,stamp(job.at).slice(0,10),job.tries>1?'重试':now-job.at>=minute?'补执行':'定时',job);
   return;
  }
 }
 return {view,configure,start,tick};
}
