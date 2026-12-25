import fs from 'node:fs';
import {homedir} from 'node:os';
import {join,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {zstdDecompressSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {journal} from './cache.mjs';
import {finish,period,permissions,fingerprint} from './archive.mjs';
import {formalDays,reportAccess} from './reports.mjs';
import {filterItems,filters} from './filters.mjs';
import {hash} from './archive.mjs';
import {weekly} from './weekly.mjs';

const day=86400000, home=homedir();
export const dateOf=t=>new Date(t+8*3600000).toISOString().slice(0,10);
const roots={dsh:'.dsh/sessions',claude:'.claude/projects',omp:'.omp/agent/sessions',codex:'.codex/sessions'};
function cli(...args){return execFileSync('magpie',args,{encoding:'utf8',timeout:60000,maxBuffer:128*1024*1024,stdio:['ignore','pipe','pipe']})}
export function* csv(text){
 let fields=[],quoted=false,value='',keys;
 for(let i=0;i<=text.length;i++){
  const c=text[i]??'\n';
  if(c==='"'){if(quoted&&text[i+1]==='"'){value+='"';i++}else quoted=!quoted;continue}
  if(!quoted&&(c===','||c==='\n')){
   fields.push(value.replace(/\r$/,'')); value='';if(c===',')continue;
   if(!keys){keys=fields;if(!['agent','session','time','status','caller_key_id'].every(k=>keys.includes(k)))throw Error('网关 CSV 字段不兼容')}
   else if(fields.length===keys.length)yield Object.fromEntries(keys.map((k,j)=>[k,fields[j]]));
   else if(fields.length>1)throw Error('网关 CSV 行不完整');
   fields=[];
  }else value+=c;
 }
 if(quoted)throw Error('网关 CSV 截断');
}
const clean=s=>String(s||'').replace(/```[\s\S]*?(?:```|$)/g,' ').replace(/https?:\/\/\S+|(?:sk-|glpat-|ghp_)[\w-]{8,}|(?:password|token|secret|api[_-]?key|密码|密钥|授权码|Bearer)["'\s:=：]+[^\s，；]+/gi,'[已隐藏]').replace(/\s+/g,' ').trim();
const text=c=>clean(Array.isArray(c)?c.filter(b=>['text','input_text','output_text'].includes(b?.type)).map(b=>b.text).join(' '):typeof c==='string'?c:'');
function* files(dir,agent,errors,depth=0){
 let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true})}catch{errors.count++;return}
 for(const e of entries){const p=join(dir,e.name);
  if(e.isDirectory()&&(depth<1||agent==='dsh'||agent==='codex'))yield* files(p,agent,errors,depth+1);
  if(e.isFile()&&(agent==='dsh'?e.name==='session.v4.jsonl.zstd':agent==='codex'?/^rollout-.*\.jsonl(\.zst)?$/.test(e.name):/^[^.].*\.jsonl$/.test(e.name)))yield p;
 }
}
function summarize(notes,history,updatedAt){
 const distinct=[...new Set(notes.filter(n=>n!==history))];
 const milestones=distinct.filter(n=>/已|完成|验证|修复|部署|失败|阻塞|待确认|结论|合并|发布|需要/.test(n));
 const highlights=[...new Set([...milestones.slice(0,3),...milestones.slice(-3),...distinct.slice(-1)])];
 const pending=highlights.flatMap(n=>n.split(/[。；]/)).filter(n=>/待确认|待验证|待处理|需进一步|尚未|阻塞|未解决/.test(n)).slice(-2);
 return {history,highlights,pending,updatedAt,status:distinct.at(-1)||'暂无新增文字结论'};
}
export function extract(agent,raw,start,ids,errors,cache,key){
 const row=cache?.resume(key,raw),prior=row?.item,same=row?.date===dateOf(start),seed=same?prior:null;
 let parentLink=prior?.parentLink;
 if(agent==='dsh'&&!parentLink){
  try{const header=JSON.parse(raw.slice(0,raw.indexOf('\n')));if(header.type==='session'&&typeof header.parentSession==='string')parentLink=hash('dsh:'+header.parentSession)}catch{}
 }
 let id=prior?.id||'',project=prior?.project||'',topic=prior?.opening||'',ask=seed?.ask||'',last=seed?.last||'',first=prior?.first??Infinity;
 let via=!!seed?.via,answered=!!seed,steps=new Set(seed?.steps),notes=[...(seed?.highlights||[])];
 let history=seed?.history??(prior?.last||prior?.history||''),updatedAt=seed?.updatedAt||0;
 const before=errors.count;
 const fps=new Set(seed?.fps||[]);
 let offset=row?.offset||0,cut=null,unordered=false;
 for(const line of raw.slice(offset).split('\n')){
  const pos=offset;offset=Math.min(raw.length,offset+line.length+1);
  if(!line.trim())continue;
  let o;try{o=JSON.parse(line)}catch{errors.count++;continue}
  const p=o.payload||{},d=o.data||{},m=d.message||o.message||{};
  const t=agent==='dsh'?o.time:o.timestamp?Date.parse(o.timestamp):m.timestamp;
  if(t>=start+day){cut??=pos;continue}
  if(cut!==null&&Number.isFinite(t))unordered=true;
  if(o.type==='session'||o.type==='session_meta')id=agent==='codex'?p.id:o.id;
  if(agent==='claude'&&!o.isSidechain)id ||= o.sessionId;
  project ||= basename(o.cwd||p.cwd||'');
  if(!Number.isFinite(t)||o.isSidechain)continue;
  first=Math.min(first,t);
  let role='',content,provider='';
  if(agent==='dsh'){
   if(o.type==='user/message'&&d.source?.kind==='user'){role='user';content=d.content}
   if(o.type==='assistant/message'){role='assistant';content=m.content;provider=m.source?.provider||''}
  }else if(agent==='claude'&&['user','assistant'].includes(o.type)&&!o.isMeta&&(!o.origin||o.origin.kind==='human'||o.type==='assistant')){role=o.type;content=m.content}
  else if(agent==='omp'&&o.type==='message'&&(m.role!=='user'||!m.attribution||m.attribution==='user')){role=m.role;content=m.content}
  else if(agent==='codex'&&o.type==='response_item'&&p.type==='message'){role=p.role;content=p.content}
  if(role==='user'){
   const q=text(content);if(q&&!/^(?:<|\{|\[|# AGENTS|====|Caveat:)/.test(q)){topic ||= q.slice(0,95);if(t>=start)ask=q.slice(0,100)}
  }
  if(role!=='assistant')continue;
  if(agent==='dsh'&&provider&&!/^magpie(?:-responses)?$/.test(provider))continue;
  const note=text(content),usable=note&&!/^[<{[]/.test(note);
  if(t<start){if(usable)history=note.slice(0,260);continue}
  updatedAt=Math.max(updatedAt,t);
  if(agent==='dsh'&&provider)via=true;
  answered=true;
  if(usable){last=note.slice(0,260);notes.push(last);if(note.length>=16)fps.add(fingerprint(note))}
  for(const b of Array.isArray(content)?content:[])if(['edit','write','apply_patch'].includes(b?.name?.toLowerCase()))steps.add('文件编辑');
 }
 if(!answered||!id)return;
 const exact=ids.has(id),basis=exact?'会话 ID':via?'DSH 来源':'待核对';
 if(!last&&!ask&&!topic)return;
 const item={id,agent,source:'本地补充',project:clean(project),basis,cross:first<start,topic:topic||ask||'未命名事项',ask,last,steps:[...steps],...summarize(notes,history,updatedAt)};
 item.fps=[...fps];
 if(parentLink)item.parentLink=parentLink;
 // Never checkpoint a prefix whose summary also includes out-of-order records beyond the cutoff.
 if(cache&&before===errors.count){
  const limit=unordered?0:cut??raw.length;
  const mode=same&&row.offset===limit&&seed.basis===basis?'reused':row?'continued':'rebuilt';
  cache.save(key,raw,limit,{...item,via,first,opening:topic},mode);
 }
 return item;
}
// Magpie 的 parts 不带逐条时间，仅完整且起止都在当天时使用。
export function nativeItem(v,agent,id,start){
 const s=v.session,parts=v.transcript?.parts;
 const begin=Date.parse(s?.start),end=Date.parse(s?.last);
 if(s?.id!==id||s.agent!==agent||!(begin>=start&&end>=begin&&end<start+day)||v.next!=null||!Array.isArray(parts)||parts.some(p=>p.cut))return;
 const messages=role=>parts.filter(p=>p.role===role&&p.kind==='text').map(p=>clean(p.text)).filter(t=>t&&!/^(?:<|\{|\[|# AGENTS|====|Caveat:)/.test(t));
 const asks=messages('user'),notes=messages('assistant').map(n=>n.slice(0,260)),last=notes.at(-1);
 if(!asks.length||!last)return;
 return {agent,fps:notes.filter(n=>n.length>=16).map(fingerprint),source:'Magpie Sessions',project:clean(basename(s.cwd||'')),basis:'会话 ID',cross:false,topic:asks[0].slice(0,95),ask:asks.at(-1).slice(0,100),last:last.slice(0,260),steps:[],...summarize(notes,'',end)};
}
export function collect(date,mode='day',review=false){
 const start=Date.parse(date+'T00:00:00+08:00');
 if(!Number.isFinite(start)||dateOf(start)!==date||start>Date.now())throw Error('请选择有效的今天或过去日期');
 const allowed=cli('sessions','read');if(!/^\s*(on|off)\s+/m.test(allowed))throw Error('无法确认会话读取授权');
 const permitted=permissions(allowed);
 const rules=filters();
 if(mode==='week'){
  const base=formalDays(period(date,mode,permitted));
  return weekly(base,dateOf(Date.now()),d=>collect(d,'daily',review),rules,review);
 }
 if(mode==='month')return filterItems(formalDays(period(date,mode,permitted)),rules,review);
 let data='',usageFailed=false;
 try{data=cli('usage','--csv','--days',String(Math.ceil((Date.now()-start)/day)+1))}catch{usageFailed=true}
 const map=new Map(),items=[],errors={count:0},cache=journal(date);let calls=0;
 for(const r of data?csv(data):[]){
  const t=Date.parse(r.time),a=r.agent;
  if(!(t>=start&&t<start+day)||!Object.hasOwn(roots,a)||r.caller_key_id||!/^2\d\d$/.test(r.status))continue;
  if(!allowed.split('\n').some(l=>/^\s*on\s+/.test(l)&&l.trim().endsWith(`(${a})`)))continue;
  calls++;if(!map.has(a))map.set(a,new Set());if(r.session&&r.session!==a)map.get(a).add(r.session);
 }
 for(const [agent,ids] of map){
  const matched=new Set();
  for(const id of ids){
   if(!/^(session-)?[a-f0-9-]{36}$/i.test(id))continue;
   try{
    const raw=cli('sessions','show',`${agent}:${id}`,'--json','--full','--max-chars','100000');
    const key=`native:${agent}:${id}`,row=cache.resume(key,raw);
    const hit=row?.date===date&&row.offset===raw.length;
    const item=hit?row.item:nativeItem(JSON.parse(raw),agent,id,start);
    if(item){cache.save(key,raw,raw.length,{...item,id},hit?'reused':'rebuilt');item.id=id;items.push(item);matched.add(id)}
   }catch{/* 当前版本部分来源不支持 show，由下方按时间提取 */}
  }
  for(const f of files(join(home,roots[agent]),agent,errors)){
   try{
    if(agent==='claude'&&matched.has(basename(f,'.jsonl')))continue;
    const stat=fs.statSync(f);if(stat.mtimeMs<start)continue;
    if(stat.size>128*1024*1024){errors.count++;continue}
    let bytes=fs.readFileSync(f);if(/\.zstd?$/.test(f))bytes=zstdDecompressSync(bytes,{maxOutputLength:256*1024*1024});
    const item=extract(agent,bytes.toString(),start,ids,errors,cache,agent+':'+f);
    if(item&&!matched.has(item.id)){matched.add(item.id);items.push(item)}
   }catch{errors.count++}
  }
 }
 return filterItems(finish({date,calls,usageFailed,errors:errors.count,cache:cache.stats,items},permitted),rules,review);
}
export function diagnostics(){
 const rows=[];let auth='';
 const add=(name,value)=>rows.push({name,value});
 try{auth=cli('sessions','read')}catch{}
 const agents=auth.split('\n').map(l=>/^\s*(on|off)\s+.*\(([^()]+)\)\s*$/.exec(l)).filter(Boolean);
 add('会话授权',agents.filter(m=>m[1]==='on').map(m=>m[2]).join('、')||'无已授权来源或 CLI 不可用');
 for(const [,on,a] of agents){
  if(on!=='on'){add(a,'未授权，已跳过');continue}
  if(!Object.hasOwn(roots,a)){add(a,'仅网关归档，未适配本地文件');continue}
  try{const errors={count:0};const f=files(join(home,roots[a]),a,errors).next().value;
   if(f)fs.accessSync(f,fs.constants.R_OK);
   add(a,f?'已找到可读会话样本':errors.count?'目录缺失或不可读':'未发现会话文件');
  }catch{add(a,'会话样本不可读')}
 }
 try{
  const root=process.env.DAILY_ARCHIVE_DIR||join(home,'.config/magpie/gateway-conversations');
  const dates=fs.readdirSync(root).filter(n=>/^\d{4}-\d\d-\d\d$/.test(n)).sort().reverse();
  const last=dates.find(d=>fs.readdirSync(join(root,d),{withFileTypes:true}).some(e=>e.isDirectory()&&fs.existsSync(join(root,d,e.name,'turns.jsonl'))));
  add('网关对话归档',last?'最近归档 '+last+'（不代表当前开关状态）':'未发现归档文件');
 }catch{add('网关对话归档','归档目录不存在或不可读')}
 try{add('报告目录',reportAccess())}catch{add('报告目录','目录不可写或路径无效')}
 return rows;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{const result=process.argv[2]==='--diagnostics'?diagnostics():collect(process.argv[2]||dateOf(Date.now()),process.argv[3],process.argv[4]==='--review');console.log(JSON.stringify(result))}
 catch(e){console.error(e.cmd?'读取 Magpie 失败，请检查命令和授权':e.message);process.exitCode=1}
}
