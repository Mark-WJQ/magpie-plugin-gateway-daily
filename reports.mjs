import fs from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve,relative,isAbsolute,dirname} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {dailyTemplate,prompts,previousDaily} from './layout.mjs';
import {pageOf,noteCreation,repository,archiveWeek} from './history.mjs';

const day=86400000;
const data=()=>process.env.DAILY_DATA_DIR||join(homedir(),'.local/share/magpie-gateway-daily');
const roots=()=>[homedir(),...(process.env.DAILY_REPORT_ROOTS||'').split(':').filter(isAbsolute)].map(p=>resolve(p));
const legacy='# 工作日报｜{日期}\n\n## 今日工作\n{正文}\n\n## 待跟进\n{待办}';
const defaults=()=>({directory:join(roots()[1]||join(homedir(),'Documents'),'Magpie工作报告'),auto:true,templates:{daily:dailyTemplate,week:'# 工作周报｜{日期}\n\n{正文}',month:'# 工作月报｜{日期}\n\n{正文}'}});
const check=(ok,msg)=>{if(!ok)throw new Error(msg)};
const digest=s=>createHash('sha256').update(s).digest('hex');
const modeOf=m=>{check(['daily','week','month'].includes(m),'未知报告类型');return m};
const iso=t=>new Date(t).toISOString().slice(0,10);
export function keyFor(mode,date){
 modeOf(mode);const time=Date.parse(date);
 check(/^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(time)&&iso(time)===date,'无效日期');
 if(mode==='month')return date.slice(0,7);
 if(mode==='week')return iso(time-((new Date(time).getUTCDay()+6)%7)*day);
 return date;
}
function folder(value,create=false){
 check(typeof value==='string'&&value.trim()&&!/[\x00-\x1f]/.test(value),'请输入保存目录');
 const dir=value.trim().replace(/^~\//,homedir()+'/');
 check(isAbsolute(dir)&&!dir.split('/').some(p=>p.startsWith('.')),'请填写绝对路径，不支持隐藏目录或相对路径');
 const full=resolve(dir),base=roots().find(r=>full.startsWith(r+'/'));
 check(base,'请使用主目录下的文件夹或配置 DAILY_REPORT_ROOTS');
 let cursor=base;
 for(const part of relative(base,full).split('/')){
  cursor=join(cursor,part);
  const info=fs.lstatSync(cursor,{throwIfNoEntry:false});
  if(info)check(info.isDirectory()&&!info.isSymbolicLink(),'目标不是普通目录，不能使用符号链接');
  else if(create)fs.mkdirSync(cursor,{mode:0o700});
 }
 return full;
}
function atomic(dir,name,content){
 const tmp=join(dir,'.'+randomUUID()+'.tmp');
 fs.writeFileSync(tmp,content,{flag:'wx',mode:0o600});
 fs.renameSync(tmp,join(dir,name));
}
export function settings(){
 const file=join(data(),'report-settings.json');
 const cfg=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):defaults();
 if(!cfg.prompts&&cfg.templates.daily===legacy)cfg.templates.daily=dailyTemplate;
 if(cfg.prompts?.daily===previousDaily)cfg.prompts.daily=prompts.daily;
 return {...cfg,gitWeekly:cfg.gitWeekly===true,gitDirectory:repository(data(),cfg.directory),prompts:{...prompts,...cfg.prompts},defaultPrompts:prompts,roots:roots(),defaults:defaults().templates,defaultDirectory:defaults().directory};
}
function configure(input){
 const templates={},custom={};
 for(const mode of ['daily','week','month']){
  const t=input.templates?.[mode];
  check(typeof t==='string'&&t.length<=12000&&t.includes('{正文}'),'每份模板须含 {正文}，且不超过 12000 字');
  templates[mode]=t;
  const p=input.prompts?.[mode]??settings().prompts[mode];
  check(typeof p==='string'&&p.trim().length&&p.length<=6000,'提示语不能为空或超过 6000 字');custom[mode]=p.trim();
 }
 const directory=folder(input.directory,true);
 fs.accessSync(directory,fs.constants.W_OK);
 fs.mkdirSync(data(),{recursive:true,mode:0o700});
 const gitWeekly=input.gitWeekly===undefined?settings().gitWeekly:input.gitWeekly===true;
 atomic(data(),'report-settings.json',JSON.stringify({directory,auto:input.auto===true,gitWeekly,templates,prompts:custom}));
 return settings();
}
const validName=(mode,name)=>typeof name==='string'&&(mode==='month'?/^\d{4}-\d\d(?:-AI-[a-f0-9]{12})?\.md$/:/^\d{4}-\d\d-\d\d(?:-AI-[a-f0-9]{12})?\.md$/).test(name);
function load(dir,name){
 const file=join(dir,name),info=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!info)return null;
 check(info.isFile()&&info.nlink===1&&info.size<2000000,'文件类型或大小不支持');
 const text=fs.readFileSync(file,'utf8');return {text,name,path:file,version:digest(text)};
}
export function reports(input){
 if(input.action==='settings')return settings();
 if(input.action==='configure')return configure(input);
 const cfg=settings();
 check(input.directory===cfg.directory,'保存目录已改变，请刷新页面后重试');
 if(input.action==='gitSettings')return configure({...cfg,gitWeekly:input.gitWeekly===true});
 if(input.action==='history'){
  const modes=input.mode==='all'?['daily','week','month']:[modeOf(input.mode)];
  return pageOf(input,data(),Object.fromEntries(modes.map(m=>[m,folder(join(cfg.directory,m))])),validName);
 }
 const mode=modeOf(input.mode);
 const dir=folder(join(cfg.directory,mode),input.action==='save');
 if(input.action==='archive'){
  check(mode==='week'&&validName(mode,input.name),'只能归档已保存的周报');
  const report=load(dir,input.name);check(report,'报告不存在');
  try{return archiveWeek(data(),cfg.directory,report)}catch{throw Error('Git 归档失败，请检查 Git 安装、仓库和写权限')}
 }
 if(input.action==='list')return {names:fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&validName(mode,e.name)).map(e=>e.name).sort().reverse():[]};
 if(input.action==='open'){
  check(validName(mode,input.name),'文件名无效');const report=load(dir,input.name);check(report,'报告不存在');return report;
 }
 check(input.action==='save'&&typeof input.text==='string'&&input.text.trim()&&input.text.length<=400000,'报告为空或超过 40 万字');
 const key=keyFor(mode,input.date);let name=key+'.md';
 const current=load(dir,name);
 if(input.ai||input.task){
  check(input.task||cfg.auto,'自动保存已关闭');
  if(current&&current.text!==input.text)name=key+'-AI-'+digest(input.text).slice(0,12)+'.md';
 }else if(current&&current.text!==input.text){
  check(input.version===current.version,'已有正式报告或内容已改变，请先打开最新版再编辑；当前草稿可先导出');
 }
 const old=load(dir,name);
 const previous=old?fs.lstatSync(join(dir,name)):null;
 if(!old)fs.writeFileSync(join(dir,name),input.text,{flag:'wx',mode:0o600});
 else if(old.text!==input.text){check(!input.ai&&!input.task,'副本版本冲突，请手动导出');atomic(dir,name,input.text)}
 const out=load(dir,name);
 if(!old||old.text!==input.text){
  try{noteCreation(data(),dir,name,previous)}catch{out.timeWarning=true}
 }
 if(mode==='week'&&cfg.gitWeekly){
  try{out.git=archiveWeek(data(),cfg.directory,out)}catch{out.gitError='本地文件已保存，Git 归档失败，可在历史报告重试'}
 }
 return out;
}
export function reportAccess(){
 const dir=folder(settings().directory);
 for(const mode of ['daily','week','month']){
  let p=folder(join(dir,mode));
  while(!fs.existsSync(p)&&dirname(p)!==p)p=dirname(p);
  fs.accessSync(p,fs.constants.W_OK|fs.constants.X_OK);
 }
 return fs.existsSync(dir)?'目录权限检查通过':'目录尚未创建，父目录有写权限';
}
export function formalDays(result){
 const dir=folder(join(settings().directory,'daily'));
 const days=[...result.days,...result.missing].sort();let count=0;
 for(const date of days){
  keyFor('daily',date);
  const file=load(dir,date+'.md');if(!file?.text.trim())continue;
  result.items=result.items.filter(x=>x.day!==date);
  result.items.push({day:date,topic:date+' 正式日报',agent:'本机',project:'',source:'已保存日报',basis:'正式稿',steps:[],highlights:[file.text],pending:[],ask:'',history:''});
  if(!result.days.includes(date))result.days.push(date);
  result.missing=result.missing.filter(d=>d!==date);count++;
 }
 result.items.sort((a,b)=>a.day.localeCompare(b.day));result.formal=count;return result;
}
