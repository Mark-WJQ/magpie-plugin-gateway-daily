import fs from 'node:fs';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const types={daily:'日报',week:'周报',month:'月报'};
const key=s=>createHash('sha256').update(s).digest('hex').slice(0,24);
const metadata=(data,dir,name)=>join(data,'report-times',key(join(dir,name))+'.json');
export const repository=(data,dir)=>join(data,'weekly-git',key(dir));
function timestamp(data,dir,name,stat){
 try{const value=JSON.parse(fs.readFileSync(metadata(data,dir,name),'utf8'));if(Number.isFinite(value.generated))return value}catch{}
 return {generated:stat.birthtimeMs>0?stat.birthtimeMs:stat.mtimeMs,estimate:true};
}
export function noteCreation(data,dir,name,previous){
 const file=metadata(data,dir,name),tmp=file+'.'+randomUUID();
 const value=previous?timestamp(data,dir,name,previous):{generated:Date.now(),estimate:false};
 fs.mkdirSync(join(data,'report-times'),{recursive:true,mode:0o700});
 fs.writeFileSync(tmp,JSON.stringify(value),{flag:'wx',mode:0o600});fs.renameSync(tmp,file);
}
function period(mode,name){
 const start=name.slice(0,mode==='month'?7:10);
 if(mode!=='week')return start;
 const time=Date.parse(start);return Number.isFinite(time)?start+' 至 '+new Date(time+6*86400000).toISOString().slice(0,10):start;
}
function subject(text,mode){
 const names=[];
 for(const line of text.replace(/^\uFEFF/,'').split('\n')){
  const m=/^#{1,3}\s+(.+)/.exec(line);if(!m)continue;
  const s=m[1].replace(/[*`]/g,'').replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u,'').replace(/^[一二三四五六七八九十0-9]+[、.．]\s*/,'').trim();
  if(!s||/^(?:Agent\s*)?(?:工作)?(?:日|周|月)报(?:$|[｜| ·：:（(])|^(?:精简日报|缺陷与评审|会话来源|待跟进|今日工作|本周工作|本月工作|数据口径|报告预览)/i.test(s))continue;
  if(!names.includes(s))names.push(s.slice(0,64));if(m[0].startsWith('# ')||names.length===2)break;
 }
 return names.join(' · ')||'工作'+types[mode];
}
export function pageOf(input,data,dirs,validName){
 const size=[5,10,20,50].includes(input.size)?input.size:10;
 const query=String(input.query||'').trim().toLowerCase();let skipped=0;const rows=[];
 for(const [mode,dir] of Object.entries(dirs)){
  if(!fs.existsSync(dir))continue;
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   const name=e.name;if(!e.isFile()||!validName(mode,name))continue;
   try{
    const path=join(dir,name),stat=fs.lstatSync(path);if(!stat.isFile()||stat.nlink!==1||stat.size>=2000000){skipped++;continue}
    const fd=fs.openSync(path,'r'),buf=Buffer.alloc(8192);let text;
    try{text=buf.toString('utf8',0,fs.readSync(fd,buf,0,buf.length,0))}finally{fs.closeSync(fd)}
    const title=subject(text,mode),window=period(mode,name);
    if(query&&![title,window,name,types[mode]].join(' ').toLowerCase().includes(query))continue;
    rows.push({mode,name,period:window,subject:title,copy:name.includes('-AI-'),modified:stat.mtimeMs,...timestamp(data,dir,name,stat)});
   }catch{skipped++}
  }
 }
 rows.sort((a,b)=>b.generated-a.generated||b.name.localeCompare(a.name)||a.mode.localeCompare(b.mode));
 const pages=Math.max(1,Math.ceil(rows.length/size)),page=Math.min(pages,Math.max(1,Number.isSafeInteger(input.page)?input.page:1));
 return {page,size,pages,total:rows.length,skipped,rows:rows.slice((page-1)*size,page*size)};
}

// A dedicated mirror: never stage the source repository, sibling reports, settings or cached conversations.
export function archiveWeek(data,dir,report){
 const repo=repository(data,dir),name=report.name;
 if(!/^\d{4}-\d\d-\d\d(?:-AI-[a-f0-9]{12})?\.md$/.test(name))throw Error('非周报文件');
 for(const path of [join(data,'weekly-git'),repo]){
  fs.mkdirSync(path,{recursive:true,mode:0o700});if(!fs.lstatSync(path).isDirectory())throw Error('归档目录无效');
 }
 const env={...process.env,GIT_TERMINAL_PROMPT:'0'};
 for(const k of Object.keys(env))if(k.startsWith('GIT_')&&k!=='GIT_TERMINAL_PROMPT')delete env[k];
 const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false','-c','user.name=Magpie Reports','-c','user.email=reports@localhost',...args],{cwd:repo,env,timeout:10000,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const dot=join(repo,'.git');
 if(!fs.existsSync(dot)){
  if(fs.readdirSync(repo).length)throw Error('归档目录非空');
  git('init','-q','-b','main');
 }
 if(!fs.lstatSync(dot).isDirectory()||fs.realpathSync(git('rev-parse','--show-toplevel'))!==fs.realpathSync(repo))throw Error('归档仓库不匹配');
 const path=join(repo,name),tmp=join(repo,randomUUID()+'.tmp');
 fs.writeFileSync(tmp,report.text,{flag:'wx',mode:0o600});fs.renameSync(tmp,path);
 git('add','--',name);
 const changed=!!git('diff','--cached','--name-only','--',name);
 if(changed)git('commit','--only','-q','-m','周报 '+name,'--',name);
 return {changed,commit:git('log','-1','--format=%h','--',name),repo};
}
