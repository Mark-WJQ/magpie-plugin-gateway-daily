import fs from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';

const id=s=>createHash('sha256').update(s).digest('hex');
const data=()=>process.env.DAILY_DATA_DIR||join(homedir(),'.local/share/magpie-gateway-daily');
const requireValue=(ok,msg)=>{if(!ok)throw Error(msg)};
export function validateRemote(input){
 const url=String(input?.url||'').trim(),branch=String(input?.branch||'main').trim(),folder=String(input?.folder??'weekly').trim();
 const match=/^(?:(https|ssh):\/\/(git@)?([a-zA-Z0-9][a-zA-Z0-9.-]*)(?::([0-9]{1,5}))?\/|git@([a-zA-Z0-9][a-zA-Z0-9.-]*):)([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)\/?$/.exec(url);
 requireValue(match&&url.length<=500&&(!match[1]||(match[1]==='ssh')===!!match[2])&&(!match[4]||(+match[4]>0&&+match[4]<=65535)),'请填写 HTTPS 或 git@ 主机的 SSH 克隆地址，不要包含密码或令牌');
 const host=(match[3]||match[5]).toLowerCase();
 requireValue(!host.includes('..')&&match[6].split('/').every(p=>!p.startsWith('.')&&!p.endsWith('.')),'仓库地址无效');
 requireValue(!(host==='github.com'&&match[6].replace(/\.git$/i,'').toLowerCase()==='mark-wjq/magpie-plugin-gateway-daily'),'请使用独立周报仓库，不能推送到插件源码仓库');
 const safe=s=>s.length<=160&&s.split('/').every(p=>/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(p)&&!p.includes('..')&&!p.endsWith('.')&&!p.endsWith('.lock'));
 requireValue(safe(branch)&&!branch.startsWith('refs/')&&branch!=='HEAD','请输入分支短名，例如 main 或 reports/team');
 requireValue(!folder||safe(folder),'目录须为相对路径，不允许隐藏目录或上级路径');
 return {url,branch,folder,auto:input.auto===true};
}
const cfgPath=dir=>join(data(),'weekly-remote-'+id(dir)+'.json');
export function remoteConfig(dir){
 const f=cfgPath(dir),cfg=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):null;return cfg?validateRemote(cfg):null;
}
export function setRemote(dir,input){
 const file=cfgPath(dir),cfg=input?validateRemote(input):null;
 fs.mkdirSync(data(),{recursive:true,mode:0o700});
 const tmp=file+'.'+randomUUID();fs.writeFileSync(tmp,JSON.stringify(cfg),{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);return cfg;
}
function git(cwd,env,args,content=''){
 return new Promise((resolve,reject)=>{
  const child=execFile('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false','-c','user.name=Magpie Reports','-c','user.email=reports@localhost','-c','http.followRedirects=false','-c','push.followTags=false',...args],{cwd,env,timeout:45000,maxBuffer:1024*1024,encoding:'utf8'},(err,out,stderr)=>{
   if(!err)return resolve(out.trim());
   let msg='Git 操作失败，请检查仓库地址、网络和访问权限';
   if(err.killed)msg='Git 请求超时，请检查远端状态后重试';
   else if(/permission denied|authentication failed|could not read username|403|401/i.test(stderr))msg='认证失败，请检查宿主的 Git 凭据、SSH 密钥或仓库权限';
   else if(/non-fast-forward|rejected|fetch first/i.test(stderr))msg='远端分支已更新或受保护，未强制覆盖';
   else if(/host key verification failed/i.test(stderr))msg='SSH 主机尚未被信任，请先在本机核验主机指纹';
   reject(Error(msg));
  });
  child.stdin.on('error',()=>{});child.stdin.end(content);
 });
}
const inFlight=new Set();
// The optional runner is used by offline tests. No shell, checkout, user-supplied Git arguments or force push.
export async function transfer(dir,input,report,runner=git){
 const cfg=validateRemote(input),{url,branch,folder}=cfg;
 const ref='refs/heads/'+branch,repo=join(data(),'remote-'+id(JSON.stringify([dir,url,branch,folder])));
 requireValue(!inFlight.has(repo),'该仓库正在同步，请稍后重试');inFlight.add(repo);
 try{
  fs.mkdirSync(repo,{recursive:true,mode:0o700});requireValue(fs.lstatSync(repo).isDirectory(),'同步目录无效');
  const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('GIT_')||k==='SSH_ASKPASS')delete env[k];
  Object.assign(env,{GIT_ALLOW_PROTOCOL:'https:ssh',GIT_TERMINAL_PROMPT:'0',GIT_SSH_COMMAND:'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=12'});
  const run=(...args)=>runner(repo,env,args);
  if(!fs.existsSync(join(repo,'HEAD')))await run('init','--bare','-q','-b','main','.');
  const tip=(await run('ls-remote','--heads',url,ref)).split(/\s/)[0];
  requireValue(!tip||/^[0-9a-f]{40}$/.test(tip),'远端分支响应异常');
  if(!report)return {exists:!!tip,tip:tip.slice(0,10)};
  requireValue(/^\d{4}-\d\d-\d\d(?:-AI-[a-f0-9]{12})?\.md$/.test(report.name)&&typeof report.text==='string','只能上传单份周报');
  const path=folder?folder+'/'+report.name:report.name;
  const marker='refs/magpie/last/'+id(path);
  if(tip){
   await run('fetch','--quiet','--no-tags','--no-recurse-submodules','--depth=1',url,ref);
   requireValue(await run('rev-parse','FETCH_HEAD')===tip,'远端刚刚发生变化，请刷新后重试');
  }
  const blob=await runner(repo,env,['hash-object','-w','--stdin'],report.text);
  const old=tip?(await run('ls-tree',tip,'--',path)).split(/\s/)[2]:'';
  const last=await run('for-each-ref','--format=%(objectname)',marker);
  if(old===blob){await run('update-ref',marker,blob);return {changed:false,commit:tip.slice(0,10),path}}
  requireValue((old||'')===last,'远端同名周报已存在、被修改或删除。请先人工核对，未覆盖');
  await run('read-tree',tip||'--empty');
  await run('update-index','--add','--cacheinfo','100644',blob,path);
  const tree=await run('write-tree');
  const commit=await run('commit-tree',tree,...(tip?['-p',tip]:[]),'-m','周报 '+report.name);
  await run('push','--quiet',url,commit+':'+ref);
  await run('update-ref',marker,blob);
  return {changed:true,commit:commit.slice(0,10),path};
 }finally{inFlight.delete(repo)}
}
export async function autoPush(dir,report){
 if(!report?.name||report.name.includes('-AI-'))return report;
 try{const cfg=remoteConfig(dir);if(cfg?.auto)report.remote=await transfer(dir,cfg,report)}
 catch(e){report.remoteError=e.code?'远端同步目录不可用':e.message}
 return report;
}
