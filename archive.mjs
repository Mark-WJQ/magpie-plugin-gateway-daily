import fs from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';

export const hash=value=>createHash('sha256').update(value).digest('hex');
const day=86400000;
const fmt=t=>new Date(t).toISOString().slice(0,10);
const store=()=>process.env.DAILY_DATA_DIR||join(homedir(),'.local','share','magpie-gateway-daily');
const archive=()=>process.env.DAILY_ARCHIVE_DIR||join(homedir(),'.config','magpie','gateway-conversations');
function check(date){
 if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||fmt(Date.parse(date))!==date)throw Error('日期无效');
}
function read(path){try{return JSON.parse(fs.readFileSync(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}}
function save(name,obj){
 const root=store();fs.mkdirSync(root,{recursive:true,mode:0o700});
 const temp=join(root,randomUUID()+'.tmp');
 fs.writeFileSync(temp,JSON.stringify(obj),{mode:0o600,flag:'wx'});
 fs.renameSync(temp,join(root,name));
}
export function permissions(str){
 const rules=new Map();
 for(const line of str.split('\n')){
  const match=/^\s*(on|off)\s+.*\(([^()]+)\)\s*$/.exec(line);
  if(match)rules.set(match[2],match[1]==='on');
 }
 return agent=>rules.get(agent)??/^Agents found later: read\s*$/m.test(str);
}
const tidy=t=>String(t||'').replace(/```[\s\S]*?(?:```|$)/g,' ').replace(/https?:\/\/\S+|(?:sk-|glpat-|ghp_)[\w-]{8,}|(?:password|token|secret|api[_-]?key|密码|密钥|授权码|Bearer)["'\s:=：]+[^\s，；]+/gi,'[已隐藏]').replace(/\s+/g,' ').trim();
export const fingerprint=t=>hash(tidy(t).slice(0,100));
function parts(list,role){return (Array.isArray(list)?list:[]).filter(m=>m?.role===role&&m.kind==='text'&&typeof m.text==='string')}
function record(r,start,allowed){
 const time=Date.parse(r.time),a=r.agent;
 if(typeof a!=='string'||!a||!allowed(a)||!(time>=start&&time<start+day)||!(r.status>=200&&r.status<300)||/^auto_mode_check/.test(r.kind||''))return;
 const input=parts(r.input,'user'),output=parts(r.output,'assistant');
 const q=input.map(m=>tidy(m.text)).filter(s=>s&&!/^(?:<|\{|\[|# AGENTS|====|Caveat:)/.test(s)).at(-1)||'';
 const ans=tidy(output.map(m=>m.text).join(' '));
 const sid=typeof r.session==='string'&&r.session!==a&&r.session.length>=8?hash(a+':'+r.session):'';
 return {a,time,sid,ask:q.slice(0,100),note:ans.slice(0,260),fp:ans.length>=16?fingerprint(ans):'',cut:[...input,...output].some(m=>m.cut),anyCut:!!r.cut};
}
// Checkpoint only complete lines. No system, tool, thinking, or raw request bodies are saved.
export function scan(date,allowed){
 check(date);const start=Date.parse(date+'T00:00:00+08:00');
 const name=date+'.index.json',old=read(join(store(),name))||{},next={};
 const dir=join(archive(),date);let errors=0,parsed=0,reused=0,changed=false;
 const events=new Map();
 if(fs.existsSync(dir))for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
  if(!entry.isDirectory())continue;
  const path=join(dir,entry.name,'turns.jsonl'),key=hash(entry.name);
  try{
   if(!fs.lstatSync(path).isFile())continue;
   const buf=fs.readFileSync(path),prev=old[key];
   const valid=prev&&prev.offset<=buf.length&&hash(buf.subarray(0,prev.offset))===prev.digest&&prev.rows.every(x=>allowed(x.a));
   const offset=valid?prev.offset:0,rows=valid?prev.rows:[];
   reused+=rows.length;
   let end=offset;
   for(let pos=offset;pos<buf.length;){
    const newline=buf.indexOf(10,pos),stop=newline<0?buf.length:newline;
    const line=buf.toString('utf8',pos,stop);parsed++;
    try{
     if(line.trim()){
      const r=JSON.parse(line),event=record(r,start,allowed);
      if(event)rows.push({...event,key:hash(line)});
     }
    }catch{errors++;if(newline<0)break}
    end=stop+(newline>=0?1:0);pos=end;
   }
   if(rows.length){next[key]={offset:end,digest:hash(buf.subarray(0,end)),rows};for(const e of rows)events.set(e.key,e)}
   if(!valid||end!==offset)changed=true;
  }catch{errors++}
 }
 if(changed&&!errors&&Object.keys(next).length)save(name,next);
 return {events:[...events.values()].sort((a,b)=>a.time-b.time),errors,parsed,reused};
}
function unique(map,key,item){if(key)map.set(key,map.has(key)&&map.get(key)!==item?null:item)}
export function combine(events,locals){
 const ids=new Map(),texts=new Map(),used=new Set(),groups=new Map(),current=new Map();
 for(const x of locals){
  unique(ids,hash(x.agent+':'+x.id),x);
  for(const fp of x.fps||[])unique(texts,x.agent+':'+fp,x);
 }
 for(const e of events){
  const exact=ids.get(e.sid),match=exact||texts.get(e.a+':'+e.fp);
  if(match){
   used.add(match);match.source='网关 + 本地';match.basis=exact?'会话 ID':'唯一回复匹配';
   match.turns=(match.turns||0)+1;
   if(e.cut)match.cut=true;
   if(e.note&&!e.cut&&!match.highlights.includes(e.note)&&match.highlights.length<10)match.highlights.push(e.note);
   continue;
  }
  if(!e.note&&!e.sid)continue;
  if(!e.note&&!e.ask)continue;
  const key=e.sid||hash(e.a+':'+(e.ask||e.key));
  let x=groups.get(key);
  if(!x){
   x={agent:e.a,project:'',topic:e.ask||e.note.slice(0,72),ask:e.ask,source:'网关归档',basis:e.sid?'网关分组':'待核对',cross:false,history:'',highlights:[],steps:[],pending:[],turns:0,link:e.sid};
   groups.set(key,x);
  }
  x.turns++;x.updatedAt=e.time;x.cut||=e.cut;
  if(e.ask)x.ask=e.ask;
  if(e.note&&!x.highlights.includes(e.note)){x.highlights.push(e.note);if(x.highlights.length>7)x.highlights.splice(1,1)}
  if(e.note)x.last=e.note;
 }
 const items=[...used,...groups.values(),...locals.filter(x=>!used.has(x))];
 for(const x of items){
  if(x.id)x.link=hash(x.agent+':'+x.id);
  delete x.id;delete x.fps;
 }
 return items.filter(x=>{
  if(x.basis!=='待核对')return true;
  const key=JSON.stringify([x.agent,x.topic,x.last]);if(current.has(key))return false;current.set(key,true);return true;
 });
}
export function finish(result,allowed){
 const {date}=result,file=date+'.summary.json',prior=read(join(store(),file));
 const {events,errors,parsed,reused}=scan(date,allowed);
 if(prior&&!events.length&&(!result.items.length||prior.gateway.count&&date!==new Date(Date.now()+28800000).toISOString().slice(0,10))){
  return {...prior,items:prior.items.filter(x=>allowed(x.agent)),saved:true,usageFailed:result.usageFailed||prior.usageFailed,errors:errors+result.errors};
 }
 result.gateway={count:events.length,cut:events.filter(e=>e.cut).length,anyCut:events.filter(e=>e.anyCut).length,parsed,reused};
 result.errors+=errors;result.items=combine(events,result.items);
 const missing=new Set(result.items.filter(x=>x.link&&!x.history&&x.source==='网关归档').map(x=>x.link));
 if(missing.size&&fs.existsSync(store()))for(const name of fs.readdirSync(store()).filter(n=>/^\d{4}-\d\d-\d\d\.summary\.json$/.test(n)&&n<file).sort().reverse()){
  if(!missing.size)break;
  for(const old of read(join(store(),name)).items)if(missing.has(old.link)&&old.last&&allowed(old.agent)){
   const item=result.items.find(x=>x.link===old.link);item.history=old.last;item.cross=true;missing.delete(old.link);
  }
 }
 const confirmed=result.items.filter(x=>x.basis!=='待核对');
 if(!result.errors&&confirmed.length&&(!prior||(!result.usageFailed&&prior.gateway.count<=events.length)))save(file,{...result,items:confirmed});
 return result;
}
export function period(date,mode,allowed){
 check(date);const t=Date.parse(date),d=new Date(t);
 const begin=mode==='week'?t-((d.getUTCDay()+6)%7)*day:Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);
 const end=mode==='week'?begin+7*day:Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1);
 const result={date:fmt(begin)+' 至 '+fmt(end-day),mode,days:[],missing:[],items:[],calls:0,errors:0,gateway:{count:0,cut:0}};
 if(mode==='week')result.snapshots={};
 for(let n=begin;n<end&&n<=Date.now()+28800000;n+=day){
  const key=fmt(n);let row;
  try{row=read(join(store(),key+'.summary.json'))}catch(e){if(mode!=='week')throw e}
  if(!row){result.missing.push(key);continue}
  if(mode==='week')result.snapshots[key]={calls:row.calls,gateway:row.gateway,errors:row.errors,usageFailed:row.usageFailed,sessions:row.items.filter(x=>allowed(x.agent)&&x.source!=='网关归档'&&x.basis!=='待核对').length};
  result.days.push(key);result.calls+=row.calls;result.gateway.count+=row.gateway.count;result.gateway.cut+=row.gateway.cut;
  for(const x of row.items)if(allowed(x.agent))result.items.push({...x,day:key});
 }
 return result;
}
