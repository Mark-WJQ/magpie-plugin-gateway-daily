import fs from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';

const hash=s=>createHash('sha256').update(s).digest('hex');
export function journal(date,root=process.env.DAILY_CACHE_DIR||join(homedir(),'.cache','magpie-gateway-daily','v4')){
 const stats={reused:0,continued:0,rebuilt:0,failures:0};
 function folder(key){return join(root,hash(key))}
 function resume(key,raw){
  const dir=folder(key);
  try{
   const names=fs.readdirSync(dir).filter(n=>/^\d{4}-\d\d-\d\d\.json$/.test(n)&&n<=date+'.json').sort().reverse();
   for(const name of names){
    try{
     const row=JSON.parse(fs.readFileSync(join(dir,name),'utf8'));
     if(row.date+'.json'!==name||!row.item?.id||!Number.isSafeInteger(row.offset)||row.offset<1||row.offset>raw.length)continue;
     if(row.offset<raw.length&&raw[row.offset-1]!=='\n')continue;
     if(hash(raw.slice(0,row.offset))===row.digest)return row;
    }catch{stats.failures++}
   }
  }catch(e){if(e.code!=='ENOENT')stats.failures++}
 }
 function save(key,raw,offset,item,mode){
  if(item.basis==='待核对')return;
  stats[mode]++;
  if(mode==='reused'||!offset)return;
  try{
   const dir=folder(key),file=join(dir,date+'.json');
   fs.mkdirSync(dir,{recursive:true,mode:0o700});
   const tmp=file+'.'+randomUUID();
   fs.writeFileSync(tmp,JSON.stringify({date,offset,digest:hash(raw.slice(0,offset)),item}),{mode:0o600,flag:'wx'});
   fs.renameSync(tmp,file);
  }catch{stats.failures++}
 }
 return {stats,date,resume,save};
}
