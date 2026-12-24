export const dailyTemplate=`# 📋 Agent 工作日报

{中文日期}

{统计}

## 📝 工作日报

{正文}

## 📌 精简日报

{精简日报}

## 🐞 缺陷与评审

{缺陷与评审}

## 📊 会话来源

{会话来源}`;
export const prompts={
 daily:`以信息部研发工作日报的口吻，面向负责人汇报，不写工具流水账。按当天实际事项分组，优先使用「项目开发及缺陷修复」「代码质量治理与技术评审」「基础设施及 DevOps 建设」「AI 研发工具与自动化建设」，替换为具体项目名，没有内容的分类省略。每组使用中文序号标题和有序列表。每项写清业务问题、处理方式、当前结果，明确环境与验证范围。合并主任务、子任务及跨 Agent 的取证、修复、发布与回填，不重复计功。最后列待跟进事项。精简版适合企微或 OA，按实际工作归纳为 1 至 6 条独立短句。缺陷按编号、事项、进度、MR 列表，评审按 MR、评审内容、目标分支、结论列表。`,
 week:'按项目归纳本周交付、验证结果、风险与下周计划，避免逐日罗列。',
 month:'按业务成果、技术治理、风险与下月重点归纳，不重复统计同一事项。'
};
export function instruction(mode,cfg){
 const format=mode==='daily'&&/\{精简日报\}|\{缺陷与评审\}/.test(cfg.templates.daily);
 return cfg.prompts[mode]+(format?`\n输出 Markdown，严格按以下三个二级标题分段，每个标题独占一行，勿输出总标题、日期、统计或会话来源：\n## 工作日报\n（各分类使用 ### 三级标题，含待跟进事项）\n## 精简日报\n（编号短句）\n## 缺陷与评审\n（分别以 ### 禅道缺陷处理 和 ### 代码评审记录 为标题，下方用 Markdown 表格；没有证据写“未识别到明确记录”，不创造编号、状态或数量）`: ' 只输出正文，不重复报告总标题。');
}
// This pure formatter is also embedded in the local plugin page.
export function renderReport(cfg,r,items,body,ai=false){
 const template=cfg.templates[r.mode],unique=a=>[...new Set(a.filter(Boolean))];
 // Conversation fragments can be truncated mid-token. They are text, not Markdown blocks.
 function excerpt(value,max=180){
  let s=String(value||'').replace(/\s+/g,' ').trim()
   .replace(/!?\[([^\]]{1,200})\]\([^)]*(?:\)|$)/g,'$1')
   .replace(/<\/[^>]*(?:>|$)/g,'').replace(/(?:\*\*|~~|`+)/g,'')
   .replace(/(?:^|\s)#{1,6}\s+(?:\d+[.、]\s*)?/g,' ')
   .replace(/\s+(?:步骤表|读回核对表|具体命令|执行明细|证据|命令与返回原文)\s*[:：]?\s*(?=\|)/g,' ')
   .replace(/\|[^|]*\|[\s\S]*/,'').trim();
  if(!s&&String(value).includes('|'))s=String(value).split('|').filter(v=>v.trim()&&!/^[- :]+$/.test(v)).slice(0,6).join(' · ').replace(/[*`~]/g,'');
  const chars=Array.from(s);
  if(chars.length>max){const short=chars.slice(0,max).join('');const stop=Math.max(...['。','！','？','；'].map(c=>short.lastIndexOf(c)));s=stop>=30?short.slice(0,stop+1):short+'…'}
  return s.trim().replace(/[\\`*_[\]<>|~]/g,'\\$&');
 }
 const pending=unique(items.flatMap(x=>x.pending||[]).map(p=>excerpt(p,100))).map(p=>'- '+p).join('\n')||'暂无明确待办';
 if(ai){
  body=body.replace(/\r\n?/g,'\n').trim();
  const wrap=body.match(/^(`{3,}|~{3,})[ \t]*(?:markdown|md)?[ \t]*\n([\s\S]*?)\n\1[ \t]*$/i);
  if(wrap&&!wrap[2].split('\n').some(l=>l.trim()===wrap[1]))body=wrap[2].trim();
 }
 const vars={日期:r.date,类型:r.title,正文:body,事项数:items.length,待办:pending};
 if(r.mode==='daily'){
  const [y,m,d]=r.date.split('-').map(Number);
  vars.中文日期=`${y} 年 ${m} 月 ${d} 日 · 星期${'日一二三四五六'[new Date(r.date+'T00:00:00Z').getUTCDay()]}`;
  const local=items.filter(x=>x.source!=='网关归档'),agents=unique(items.map(x=>x.agent)),cross=items.filter(x=>x.cross).length;
  const calls=r.usageFailed||!Number.isFinite(r.calls)?'不可用':r.calls.toLocaleString('en-US');
  vars.统计=`| 活跃会话 | 成功请求 | 跨天会话 | Agent 来源 |\n| --- | --- | --- | --- |\n| ${local.length} | ${calls} | ${cross} | ${agents.length} |`;
  const names={dsh:'DSH',claude:'Claude Code',omp:'omp',codex:'Codex'};
  const table=agents.map(a=>{
   const rows=items.filter(x=>x.agent===a),n=rows.filter(x=>x.source!=='网关归档').length;
   return `| ${String(names[a]||a).replace(/[|\r\n]/g,' ')} | ${n} | ${rows.filter(x=>x.cross).length} | ${local.length?(100*n/local.length).toFixed(2)+'%':'—'} | ${rows.length-n} |`;
  });
  const groups=new Map();
  const categories=['项目开发及缺陷修复','代码质量治理与技术评审','基础设施及 DevOps 建设','AI 研发工具与自动化建设','其他工作'];
  const brief=[],bugs=new Map(),reviews=new Map();
  for(const x of items){
   const notes=x.highlights||[],text=[x.topic,x.ask,...notes].filter(Boolean).join(' ');
   const idx=/评审|PMD|代码规范|代码质量/i.test(text)?1:/Higress|Helm|Kubernetes|K8s|Jenkins|运维|网关路由/i.test(text)?2:/magpie|agent|日报|周报|自动化|插件|skill/i.test(text)?3:/修复|缺陷|订单|开发|测试|bug/i.test(text)?0:4;
   const label=categories[idx];if(!groups.has(label))groups.set(label,[]);
   const title=[excerpt(x.project,50),x.topic!=='未命名事项'?excerpt(x.topic,72):''].filter(Boolean).join(' · ');
   const conclusion=notes.at(-1)||'尚无文字结论，待核实';
   const line=[title,excerpt(conclusion)].filter(Boolean).join('：');
   groups.get(label).push(line);brief.push([excerpt(x.project,35),excerpt(conclusion,100)].filter(Boolean).join('：'));
   for(const match of text.matchAll(/(?:Bug\s*#?|缺陷\s*#?|禅道\s*#?|(?:^|\s)#)(\d{1,8})(?!\d)/gi))bugs.set('#'+match[1],title);
   if(/评审|review/i.test(text))for(const match of text.matchAll(/!(\d{1,8})\b/g))reviews.set('!'+match[1],title);
  }
  const numbered=a=>unique(a).map((s,i)=>`${i+1}. ${s}`).join('\n');
  const catalog=map=>[...map].map(([id,title])=>`| ${id} | ${title.replace(/[|\r\n]/g,' ').slice(0,70)||'待核实'} | 待核实 | — |`).join('\n')||'| — | 未识别到明确记录 | — | — |';
  const source=['### Agent 会话分布','| Agent | 会话数 | 跨天 | 占比 | 仅网关分组 |\n| --- | --- | --- | --- | --- |\n'+table.join('\n'),'### 工作归类（关键词估算）',...categories.filter(k=>groups.has(k)).map(k=>`- ${k}：${groups.get(k).length} 项`),'### 数据口径说明',`北京时间。活跃会话和占比按所选本地会话计算；仅网关分组 ${items.length-local.length} 项另列。成功请求按全天已授权来源统计，不随勾选变化，不代表独立事项或工时。跨天历史仅作背景。`, `按 ID 关联 ${items.filter(x=>x.basis==='会话 ID').length} 项，唯一回复推断 ${items.filter(x=>x.basis==='唯一回复匹配').length} 项，DSH 来源推断 ${items.filter(x=>x.basis==='DSH 来源').length} 项。结果来自会话摘录，未独立复核工单和部署状态。`];
  vars.会话来源=source.join('\n\n');
  if(ai){
    const chunks={start:[]};let section='start',fence='';
    for(const line of body.split('\n')){
     const marker=line.match(/^ {0,3}(`{3,}|~{3,})/);
     if(marker){if(!fence)fence=marker[1];else if(line.trim().startsWith(fence)&&line.trim().split(fence[0]).join('')==='')fence=''}
     const head=!fence&&line.match(/^\s*#{1,3}\s*(?:📝|📌|🐞)?\s*(?:\*\*)?(工作日报|精简日报|缺陷与评审)(?:\*\*)?[:：]?\s*$/);
     if(head){section=head[1];chunks[section]??=[]}else chunks[section].push(line);
    }
    const parts=Object.fromEntries(Object.entries(chunks).map(([key,lines])=>[key,lines.join('\n').trim()]));
    vars.正文=parts.工作日报||parts.start||'模型未提供工作日报，请复核。';
   vars.精简日报=parts.精简日报||'模型未提供精简版，请复核。';
   vars.缺陷与评审=parts.缺陷与评审||'模型未提供明细，请复核。';
  }else{
   if(template.includes('{精简日报}')){
    const sections=categories.filter(k=>groups.has(k)).map((k,i)=>`### ${'一二三四五'[i]}、${k}\n\n${numbered(groups.get(k))}`);
    sections.push(`### ${'一二三四五六'[sections.length]}、待跟进事项\n\n${pending}`);
    vars.正文='本地摘录，分类与进度待复核。\n\n'+sections.join('\n\n');
   }
   vars.精简日报=numbered(brief.slice(0,6))+(brief.length>6?'\n\n仅列前 6 项，完整内容见工作日报。':'');
   vars.缺陷与评审=`### 禅道缺陷处理\n\n| 编号 | 事项 | 进度 | MR |\n| --- | --- | --- | --- |\n${catalog(bugs)}\n\n### 代码评审记录\n\n| MR | 评审内容 | 目标 | 结论 |\n| --- | --- | --- | --- |\n${catalog(reviews)}`;
  }
 }
 return template.replace(/\{([^{}\n]+)\}/g,(match,key)=>Object.hasOwn(vars,key)?String(vars[key]):match);
}
