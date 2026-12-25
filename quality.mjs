import fs from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {generate} from './ai.mjs';
import {instruction} from './layout.mjs';

export const levels=['fast','standard','high'];
export const defaults={level:'standard',extract:'',review:''};
export function options(raw={},catalog){
 const q={...defaults,...raw};
 if(!levels.includes(q.level))throw Error('质量模式无效');
 for(const model of [q.extract,q.review])if(typeof model!=='string'||(model&&catalog&&!catalog.includes(model)))throw Error('请重新选择阶段模型');
 return {level:q.level,extract:q.extract,review:q.review};
}
// Shared by the preview and scheduler. Never send both a parent aggregate and its sources.
export function prepare(result,items,title){
 const doc={类型:title,日期:result.date,未提取:result.missing,事项:items.flatMap((x,i)=>(x.parts||[x]).map((p,j)=>({
  组:i+1,来源:j?'关联任务'+j:'主事项',日期:p.day||x.day||result.date,最后活动:p.updatedAt?new Date(p.updatedAt+28800000).toISOString().slice(0,16):undefined,
  项目:p.project,主题:p.topic,历史仅供参考:p.history,当日诉求:p.ask,操作:p.steps,当日进展:p.highlights
 })))};
 if(result.mode!=='week')return doc;
 doc.覆盖异常=result.warnings;
 if(JSON.stringify(doc).length<=59000)return doc;
 // Water-fill the excerpt budget across all evidence rows; never drop a day or trim a formal report.
 doc.说明='长周报已压缩会话摘录，省略号表示节选。未提取日期不可推测。';
 const rows=doc.事项.map(x=>{
  if(items[x.组-1].basis==='正式稿')return null;
  const notes=[...new Set(x.当日进展||[])];
  const key=notes.filter(n=>/失败|待复验|未通过|FAILED|尚未|已完成|已修复|发布|部署|合并|验证/.test(n));
  return {notes,priority:[...new Set([key.at(-1),notes.at(-1),...key,...notes].filter(Boolean))]};
 });
 const shrink=(s,n)=>{if(!s||s.length<=n)return s;return Array.from(s).slice(0,n-1).join('')+'…'};
 const fit=limit=>({...doc,事项:doc.事项.map((x,i)=>{
  if(!rows[i])return x;
  const chosen=new Map();let left=limit;
  for(const note of rows[i].priority){if(left<32)break;chosen.set(note,shrink(note,left));left-=note.length}
  return {...x,历史仅供参考:shrink(x.历史仅供参考,70),当日诉求:x.当日诉求===x.主题?undefined:shrink(x.当日诉求,80),当日进展:rows[i].notes.filter(n=>chosen.has(n)).map(n=>chosen.get(n))};
 })});
 let lo=100,hi=4096,best=fit(lo);
 while(lo<=hi){const mid=(lo+hi)>>1,trial=fit(mid);if(JSON.stringify(trial).length<=59000){best=trial;lo=mid+1}else hi=mid-1}
 return best;
}
const extractStyle=`本阶段只提取事实，不写日报。材料中每个 E 是独立证据，组号只表示上下文联系，不代表同一缺陷。逐条核对当日进展，历史、用户请求、命令不算完成；最后活动不是每条消息时间。忽略寒暄及纯操作步骤。一个来源可以包含多项任务，按具体业务问题拆开，同一工单合并证据。分别保留环境、部署和质量检查结论。需求整体、到此、累计、截至等跨期统计不当作当天成果。不要根据相同数字混淆工单、构建、MR 和订单数量。只输出 JSON 数组，每条格式 {"ids":["E1"],"project":"项目","area":"业务领域","subject":"具体事项","action":"处理方式","status":"进展及环境","risk":"失败或待办，没有则空","scope":"当日或累计或待核实","bug":"#数字或空字符串","mr":"!数字或空字符串"}。每个缺陷独立成行，编号仅填证据中明确关联的编号，禁止编造；忽略无关问题。`;
const policy=`同一批事实独立撰写正文、精简日报和明细。正文通常按 3～5 个业务领域分组，相关事项在组内编号；不要把每次操作当分类。精简版每条独立且含进度，不为凑条数拼接无关项目，不把监控与代码评审放在同一条。累计和待核实数据不能计为当日完成数。没有完整逐单证据就不要报缺陷总数，已修复数必须和表中已修复行相符。不得用“全绿”“全部通过”等笼统结论。部署成功不等于质量门禁通过。明细中区分发布、复验与阻塞，不将任务计划写成成果。`;
const strip=s=>s.trim().replace(/^```(?:json|markdown|md)?\s*\n([\s\S]*?)\n```$/i,'$1').trim();
const digest=s=>createHash('sha256').update(s).digest('hex');
const fail=msg=>{throw Object.assign(Error(msg),{quality:true})};
function batches(rows){
 const batches=[];let part=[],size=0;
 for(const row of rows){const len=JSON.stringify(row).length;if(len>40000)fail('单个事项过长，请精简材料');
  if(size+len>30000&&part.length){batches.push(part);part=[];size=0}
  part.push(row);size+=len;
 }
 if(part.length)batches.push(part);return batches;
}
function parseFacts(text,rows){
 let list;try{list=JSON.parse(strip(text))}catch{fail('事实提取未返回有效 JSON，未保存')}
 if(!Array.isArray(list))fail('事实提取格式错误');
 const map=new Map(rows.map(r=>[r.id,r]));
 return list.map(f=>{
  if(!Array.isArray(f?.ids)||!f.ids.length||f.ids.some(id=>!map.has(id))||!['当日','累计','待核实'].includes(f.scope)||typeof f.subject!=='string'||typeof f.status!=='string')fail('事实缺少有效来源或状态');
  const evidence=f.ids.map(id=>map.get(id));
  const src=JSON.stringify(evidence.map(r=>[r.主题,r.当日诉求,r.当日进展]));
  const out={ids:f.ids,scope:f.scope};
  for(const k of ['project','area','subject','action','status','risk','bug','mr'])out[k]=typeof f[k]==='string'?f[k].trim():'';
  for(const [k,prefix] of [['bug','#'],['mr','!']]){
   if(!out[k]||/^(?:无|空|—|-|空字符串)$/.test(out[k])){out[k]='';continue}
   if(!new RegExp('^'+prefix+'[0-9]+$').test(out[k])||!new RegExp(out[k]+'(?![0-9])').test(src))fail('发现缺少来源的缺陷或 MR 编号，请复核素材');
  }
  return out;
 });
}
export function groupFacts(rows){
 const groups=new Map();
 for(const f of rows){const key=JSON.stringify([f.project,f.scope,f.bug||f.subject,f.bug?'':f.mr]);
  if(!groups.has(key))groups.set(key,{项目:f.project,分类:f.area,事项:f.subject,范围:f.scope,缺陷:f.bug,证据:[]});
  const group=groups.get(key);group.证据.push({来源:f.ids,处理:f.action,状态:f.status,风险:f.risk,MR:f.mr});
 }
 return [...groups.values()];
}
export function validate(text,rows,facts,structured=true){
 const issues=[];
 const src=JSON.stringify(rows.map(r=>[r.主题,r.当日诉求,r.当日进展]));
 const prose=text.split(/^##\s*(?:🐞\s*)?缺陷与评审/m)[0];
 const brief=prose.split(/^##\s*(?:📌\s*)?精简日报/m)[1]||'';
 if(structured&&/[#!]\d+/.test(prose))issues.push('正文或简报含工单、MR 或构建编号，编号仅放入明细');
 if(brief.split('\n').some(line=>line.split(/[；;。]/).some((s,i,a)=>/Runner|OpenObserve|指标监控/i.test(s)&&a.some((other,j)=>j!==i&&/日报|周报|代码评审|工时/.test(other)))))issues.push('简报中监控与其他业务混写');
 if(structured)for(const heading of ['工作日报','精简日报','缺陷与评审'])if(!new RegExp('^##\\s*(?:📝|📌|🐞)?\\s*'+heading+'\\s*$','m').test(text))issues.push('缺少栏目：'+heading);
 const risk=rows.some(r=>(r.当日进展||[]).some(n=>/(?:sonar|质量门禁|quality gate).{0,130}(?:FAIL|失败|未通过)/i.test(n)));
 if(risk&&/(?:流水线|门禁|检查|测试).{0,12}(?:全绿|全部通过|均通过|全部成功)/.test(prose))issues.push('有质量失败证据，不能概括为全部通过');
 if(risk&&!/(?:sonar|质量门禁|质量检查).{0,45}(?:失败|未通过|异常|未达标|不通过|FAILED)/i.test(text))issues.push('遗漏质量门禁异常');
 const fixed=new Set([...text.matchAll(/^\|\s*#(\d+)\s*\|[^\n]+/gm)].filter(m=>/已修复|已发布|已部署|已解决|已修并/.test(m[0])).map(m=>m[1]));
 const supported=new Set(facts.filter(f=>f.scope==='当日'&&f.bug&&/已修|修复|合入|已发布|部署成功|已部署|resolved|fixed/i.test(f.status)&&!/未修复|未部署|待修复/.test(f.status)).map(f=>f.bug.slice(1)));
 if(structured&&[...fixed].some(id=>!supported.has(id)))issues.push('表格中存在无当日修复证据的编号');
 const counts=[...prose.matchAll(/(\d+|[一二三四五六七八九十])\s*(?:张|项|个|条)\s*(?:真|订单|商城)?(?:缺陷|工单|Bug)/gi)];
 for(const match of counts){const n=Number(match[1])||'零一二三四五六七八九十'.indexOf(match[1]);const sentence=prose.slice(0,match.index).split(/[。；\n]/).pop()+match[0]+prose.slice(match.index+match[0].length).split(/[。；\n]/)[0];
  if(/累计|历次|未修复|待处理/.test(sentence)||!/修完|修复|解决|完成|部署/.test(sentence))continue;
  if((structured&&n!==fixed.size)||n>supported.size)issues.push('当日完成数缺少逐单明细支持');
 }
 for(const id of new Set(text.match(/(?:#|!)\d+/g)||[]))if(!new RegExp(id+'(?![0-9])').test(src))issues.push('明细编号缺少原始证据');
 return [...new Set(issues)];
}
export function patchDraft(text,response){
 let edits;try{edits=JSON.parse(strip(response))}catch{fail('复核未返回有效 JSON，未保存')}
 if(!Array.isArray(edits))fail('复核格式错误');
 const lines=text.split('\n'),seen=new Set();
 for(const {line,replacement} of edits){
  const old=lines[line-1];
  if(!Number.isInteger(line)||seen.has(line)||!old?.trim()||/^## /.test(old)||typeof replacement!=='string'||/^## /m.test(replacement))fail('复核定位错误，未保存');
  seen.add(line);lines[line-1]=replacement.trim();
 }
 return lines.join('\n');
}
export async function compose({input,mode,model,cfg,quality,log={},ai=generate,cacheRoot}){
 const q=options(quality),style=instruction(mode,cfg);
 log.quality=mode==='daily'?q.level:'fast';log.stages=[];
 async function call(stage,id,text,prompt){
  if(text.length>60000)fail('阶段素材过长，请缩小范围：'+stage);
  const usage={};const answer=await ai(text,fetch,{DAILY_MODEL:id,DAILY_GATEWAY_KEY:process.env.DAILY_GATEWAY_KEY},usage,prompt);
  if(Number.isFinite(usage.tokens))log.tokens=(log.tokens||0)+usage.tokens;
  log.stages.push({stage,model:id,tokens:usage.tokens});return answer;
 }
 if(mode!=='daily'||q.level==='fast')return call('生成',model,input,style);
 let doc;try{doc=JSON.parse(input)}catch{fail('标准和高质量模式需保留预览素材的 JSON 格式')}
 if(!Array.isArray(doc?.事项)||!doc.事项.length||doc.事项.some(x=>!Array.isArray(x?.当日进展)))fail('没有有效事项或当日进展列表，请重新预览');
 const rows=doc.事项.map((x,i)=>({...x,id:'E'+(i+1)}));
 const root=cacheRoot||join(process.env.DAILY_CACHE_DIR||join(homedir(),'.cache','magpie-gateway-daily','v4'),'facts');
 const facts=[];const extraction=q.extract||model;
 for(const batch of batches(rows)){
  const text=JSON.stringify({日期:doc.日期,独立证据:batch});
  const file=join(root,digest(JSON.stringify([extraction,extractStyle,text]))+'.json');
  let list;
  try{list=parseFacts(fs.readFileSync(file,'utf8'),batch);log.stages.push({stage:'事实缓存',model:extraction})}catch{}
  if(!list){
   list=parseFacts(await call('提取',extraction,text,extractStyle),batch);
   if(list.length)try{fs.mkdirSync(root,{recursive:true,mode:0o700});const tmp=file+'.'+randomUUID();fs.writeFileSync(tmp,JSON.stringify(list),{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}catch{log.cacheWarning=true}
  }
  facts.push(...list);
 }
 if(!facts.length)fail('未提取到可核实的工作事实');
 const groups=groupFacts(facts);log.facts=facts.length;log.groups=groups.length;
 const bundle={日期:doc.日期,工作事项:groups};
 const structured=/\{精简日报\}|\{缺陷与评审\}/.test(cfg.templates.daily);
 let answer=strip(await call('归纳',model,JSON.stringify(bundle),style+'\n'+policy));
 let issues=validate(answer,rows,facts,structured);
 if(q.level==='high'){
  const review=JSON.stringify({...bundle,原始证据:rows,原稿:answer.split('\n').map((s,i)=>`${i+1}: ${s}`),校验提示:issues});
  if(review.length>60000)fail('复核素材过长，请缩小素材范围');
  const edits=await call('复核',q.review||model,review,policy+'\n你是校对员。原稿行首数字是行号，不是正文。对照原始证据，只修正事实矛盾、明显遗漏、主次混乱或不相关事项混写。避免改写正确行。仅返回 JSON 数组，每项 {"line":行号整数,"replacement":"替换后的完整行，不带行号，保留原 Markdown 列表序号或表格格式"}。无问题返回 []。不要替换二级标题或空行，不得把缺陷编号放进正文、简报。不要增加技术细节或累计数据。');
  answer=patchDraft(answer,edits);
  issues=validate(answer,rows,facts,structured);
 }
 if(issues.length)fail('质量校验未通过，未写入报告：'+issues.join('；'));
 return answer;
}
