import fs from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const root=()=>process.env.DAILY_DATA_DIR||join(homedir(),'.local/share/magpie-gateway-daily');
export const defaults={titles:true,compaction:true,fragments:true,children:true,issues:true};
export function filters(value){
 const file=join(root(),'filters.json');
 if(value===undefined)return fs.existsSync(file)?{...defaults,...JSON.parse(fs.readFileSync(file,'utf8'))}:{...defaults};
 const config={};for(const key of Object.keys(defaults)){
  if(typeof value?.[key]!=='boolean')throw Error('过滤配置不完整');config[key]=value[key];
 }
 fs.mkdirSync(root(),{recursive:true,mode:0o700});const tmp=file+'.'+randomUUID();
 fs.writeFileSync(tmp,JSON.stringify(config),{flag:'wx',mode:0o600});fs.renameSync(tmp,file);return config;
}
export function internal(text,c){
 const s=String(text||'').trim();
 if(c.titles&&/^(?:Generate|Update) the session title\b/i.test(s))return '标题生成或更新';
 if(c.compaction&&/^(?:You are performing a )?CONTEXT CHECKPOINT COMPACTION\b/i.test(s))return '上下文压缩';
 return '';
}
const meaningful=/(已完成|已合并|已修复|已发布|部署成功|失败原因|根因|已验证|结论[:：]|待复验|已交付)/i;
function fragment(x){
 if(x.project||x.source!=='网关归档'||x.basis!=='待核对')return false;
 const text=[x.last,...(x.highlights||[])].join(' ');
 if(meaningful.test(text))return false;
 return /^(?:新任务[（(：:]|复用你|写\s*(?:RED|GREEN)\b|开始两单|先读单)/i.test(x.topic)||(!x.ask&&x.turns===1&&(x.last||'').length<=60);
}
const distinct=xs=>[...new Set(xs.filter(Boolean))];
function issue(x){
 if(!x.project)return '';
 const refs=distinct([x.topic,x.ask,...x.highlights].join(' ').match(/(?:\bBug\s*#?\s*|缺陷\s*#\s*|需求\s*#\s*|禅道\s*#\s*)\d{1,8}\b/gi)||[]);
 const ids=distinct(refs.map(ref=>(ref.startsWith('需求')?'story':'bug')+ref.match(/\d+$/)[0]));
 const all=distinct([x.topic,x.ask,...x.highlights].join(' ').match(/#\d+/g)||[]);
 if(ids.length!==1||all.length>1||refs.some(ref=>ref.startsWith('禅道'))||!refs.some(ref=>[x.topic,x.ask].some(s=>s?.includes(ref))))return '';
 return JSON.stringify([x.day,x.project,ids[0]]);
}
function merge(parent,child){
 const source=({day,project,topic,ask,history,steps,highlights,updatedAt})=>({day,project,topic,ask,history,steps,highlights,updatedAt});
 parent.parts??=[source(parent)];
 parent.parts.push(...(child.parts||[source(child)]));
 const [main,...others]=parent.parts;
 parent.parts=[main,...others.sort((a,b)=>(a.updatedAt||0)-(b.updatedAt||0))];
 const brief=child.highlights?.findLast(n=>meaningful.test(n))||child.last||child.topic;
 parent.related=distinct([...(parent.related||[]),brief,...(child.related||[])]);
 const topic=child.topic!=='未命名事项'&&child.topic!==parent.topic?child.topic:'';
 parent.highlights=distinct([...parent.highlights,...(topic?['关联事项：'+topic]:[]),...child.highlights]);
 for(const k of ['pending','steps'])parent[k]=distinct([...(parent[k]||[]),...(child[k]||[])]);
 if(child.ask&&child.ask!==parent.ask)parent.ask=distinct([parent.ask,child.ask]).join('；');
 if(child.last&&(!parent.last||child.updatedAt>parent.updatedAt))parent.last=child.last;
 parent.updatedAt=Math.max(parent.updatedAt||0,child.updatedAt||0);
 parent.merged=(parent.merged||0)+1+(child.merged||0);
 parent.mergedTopics=distinct([...(parent.mergedTopics||[]),child.topic==='未命名事项'?'':child.topic,...(child.mergedTopics||[])]);
}
export function filterItems(result,c=filters(),review=false){
 const counts={},excluded=[],kept=[],raw=result.items;
 const omit=(x,reason)=>{counts[reason]=(counts[reason]||0)+1;if(review)excluded.push({reason,agent:x.agent,topic:x.topic?.slice(0,100),project:x.project,day:x.day})};
 for(const item of raw){
  if(item.basis==='正式稿'){kept.push(item);continue}
  const reason=internal(item.topic,c)||internal(item.ask,c);
  if(reason&&(!item.ask||internal(item.ask,c))&&(!item.topic||internal(item.topic,c)||item.topic==='未命名事项')){omit(item,reason);continue}
  if(c.fragments&&fragment(item)){omit(item,'无目录过程片段');continue}
  const x={...item};
  if(internal(x.topic,c))x.topic=x.ask;
  if(internal(x.ask,c))x.ask='';
  kept.push(x);
 }
 const byId=new Map(kept.filter(x=>x.link&&x.basis!=='待核对').map(x=>[`${x.day||''}:${x.link}`,x]));
 const groups=new Map(),items=[];
 for(const x of kept){
  if(x.basis==='待核对'||x.basis==='正式稿'){items.push(x);continue}
  let parent=x;const seen=new Set([x]);
  while(c.children&&parent.parentLink){
   const p=byId.get(`${x.day||''}:${parent.parentLink}`);
   if(!p||seen.has(p))break;
   seen.add(p);parent=p;
  }
  if(parent!==x){merge(parent,x);omit(x,'已归入父会话');continue}
  items.push(x);
 }
 const final=[];
 for(const x of items){
  const key=c.issues&&x.basis!=='待核对'&&x.basis!=='正式稿'&&issue(x);
  if(key&&groups.has(key)){merge(groups.get(key),x);omit(x,'同项目同工单');continue}
  if(key)groups.set(key,x);final.push(x);
 }
 return {...result,items:final,filterStats:{before:raw.length,after:final.length,counts},...(review?{excluded}:{})};
}
