import {filterItems} from './filters.mjs';

// Select one source per Shanghai calendar day, never combining a formal report with its raw material.
export function weekly(base,today,readDay,rules,review=false){
 const dates=[...new Set([...base.days,...base.missing])].sort().filter(d=>d<=today);
 const out={...base,items:[],days:[],missing:[],coverage:[],warnings:[],calls:0,errors:0,gateway:{count:0,cut:0}};
 const stats={before:0,after:0,counts:{}};
 if(review)out.excluded=[];
 for(const date of dates){
  const saved=base.items.filter(x=>x.day===date),formal=saved.some(x=>x.basis==='正式稿');
  const snapshot=base.snapshots?.[date];
  let selected=filterItems({items:saved},rules,review),meta=snapshot;
  const eligible=group=>group.items.filter(x=>x.basis!=='待核对');
  let action=formal?'优先正式稿':'复用摘要',reason='';
  if(!formal&&(date===today||!eligible(selected).length||snapshot?.usageFailed||snapshot?.errors)){
   action=date===today?'刷新当天':'自动补采';
   try{
    const fresh=readDay(date);
    if(fresh.errors||fresh.usageFailed||fresh.cache?.failures)reason=[fresh.errors?'文件或归档读取异常':'',fresh.usageFailed?'用量读取失败':'',fresh.cache?.failures?'缓存异常':''].filter(Boolean).join('、');
    if(fresh.saved)reason=reason||'未取得新记录，回退历史摘要';
    if(eligible(fresh).length&&(!reason||!eligible(selected).length)){
     selected=fresh;meta=fresh;
    }else if(eligible(selected).length){reason=reason||'刷新未取得可用素材';action='沿用摘要'}
    else{selected=fresh;meta=fresh;reason=reason||(fresh.items.length?'仅待核对记录':fresh.calls||fresh.gateway?.count?'未匹配到可用会话（可能已过滤或历史文件不可用）':'未找到已授权的网关记录（无活动或历史已过期）')}
   }catch(e){reason=e.code==='EACCES'||e.code==='EROFS'?'数据目录不可写':'采集失败，请检查授权、归档或本地存储';if(eligible(selected).length)action='沿用摘要'}
  }
  const rows=eligible(selected),count=rows.length;
  const source=[...new Set(rows.map(x=>x.source||'本地摘要'))].join('、')||'无';
  const sessions=formal?snapshot?.sessions??null:rows.reduce((n,x)=>n+(x.source==='网关归档'?0:1)+(x.merged||0),0);
  if(count)out.days.push(date);else out.missing.push(date);
  if(reason&&count)out.warnings.push(date);
  out.coverage.push({date,action,source,sessions,count,reason,formal});
  out.items.push(...selected.items.map(x=>({...x,day:date})));
  out.calls+=meta?.calls||0;out.gateway.count+=meta?.gateway?.count||0;out.gateway.cut+=meta?.gateway?.cut||0;
  const f=selected.filterStats;stats.before+=f?.before??selected.items.length;stats.after+=selected.items.length;
  for(const [k,n] of Object.entries(f?.counts||{}))stats.counts[k]=(stats.counts[k]||0)+n;
  if(review)out.excluded.push(...(selected.excluded||[]).map(x=>({...x,day:date})));
 }
 delete out.snapshots;out.filterStats=stats;out.expected=dates.length;
 return out;
}
