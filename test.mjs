import {extract,csv,nativeItem} from './daily.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {journal} from './cache.mjs';
import {generate} from './ai.mjs';
const start=Date.parse('2026-12-24T00:00:00+08:00');
const rows=[{type:'session',id:'a',cwd:'/tmp/demo'},{type:'user/message',time:start-2000,data:{source:{kind:'user'},content:[{type:'text',text:'修复订单'}]}}];
function reply(dt,provider,text){rows.push({type:'assistant/message',time:start+dt,data:{message:{source:{provider},content:[{type:'text',text}]}}})}
const run=()=>extract('dsh',rows.map(x=>JSON.stringify(x)).join('\n'),start,new Set(),{count:0});
reply(-1,'magpie','昨天');reply(500,'other','外部');assert.equal(run(),undefined);
reply(0,'magpie-responses','修复中 token=abcdefgh');reply(86400000,'magpie','明天');
assert.equal(run().last,'修复中 [已隐藏]');assert.equal(run().cross,true);assert.equal(run().topic,'修复订单');assert.equal(run().basis,'DSH 来源');
const c=JSON.stringify({type:'assistant',sessionId:'abc',timestamp:new Date(start),message:{content:[{type:'text',text:'已验证'}]}});
assert.equal(extract('claude',c,start,new Set(['abc']),{}).basis,'会话 ID');
assert.equal(extract('claude',c,start,new Set(['xyz']),{}).basis,'待核对');
assert.equal([...csv('agent,session,time,status,caller_key_id,error\r\ndsh,a,t,200,,"a,\n""b"""\r\n')][0].error,'a,\n"b"');
const v={session:{agent:'claude',id:'abc',start:new Date(start).toISOString(),last:new Date(start+1).toISOString()},transcript:{parts:[{role:'user',kind:'text',text:'订单'},{role:'assistant',kind:'thinking',text:'忽略'},{role:'assistant',kind:'text',text:'已验证'}]}};
const native=()=>nativeItem(v,'claude','abc',start);
assert.equal(native().last,'已验证');v.next=2;assert.equal(native(),undefined);delete v.next;
v.transcript.parts[0].cut=1;assert.equal(native(),undefined);delete v.transcript.parts[0].cut;
v.session.start=new Date(start-1).toISOString();assert.equal(native(),undefined);
console.log('本地解析、原生读取、跨天及截断回退断言通过');

const root=fs.mkdtempSync(join(tmpdir(),'daily-test-'));
const a=journal('2026-12-23',root),b=journal('2026-12-24',root);
function slice(cache){
 const raw=rows.map(r=>JSON.stringify(r)).join('\n')+'\n';
 return extract('dsh',raw,Date.parse(cache.date+'T00:00:00+08:00'),new Set(),{count:0},cache,'session');
}
rows.pop();
assert.equal(slice(a).last,'昨天');
const today=slice(b);
assert.equal(today.history,'昨天');assert.equal(b.stats.continued,1);
assert.deepEqual(slice(b),today);assert.equal(b.stats.reused,1);
reply(1000,'magpie','已部署到测试环境，待确认');
const more=slice(b);assert.equal(more.pending.length,1);assert.equal(more.highlights.includes('昨天'),false);
assert.equal(more.updatedAt,start+1000);assert.equal(b.stats.continued,2);
rows[2].data.message.content[0].text='历史修订';
assert.equal(slice(b).history,'历史修订');assert.equal(b.stats.rebuilt,1);
assert.equal(slice(a).last,'历史修订');
assert.equal(fs.statSync(join(root,fs.readdirSync(root)[0],'2026-12-23.json')).mode&0o777,0o600);
const mock=async(url,req)=>{
 assert.equal(url,'http://127.0.0.1:3425/v1/chat/completions');
 const data=JSON.parse(req.body);assert.equal(data.messages[1].content,'仅本次勾选的素材');
 return {ok:true,json:async()=>({choices:[{message:{content:'样例结果'}}]})};
};
await assert.rejects(generate('示例',mock,{}));
assert.equal(await generate('仅本次勾选的素材',mock,{DAILY_MODEL:'mock/test'}),'样例结果');
await assert.rejects(generate('示例',async()=>({ok:false}),{DAILY_MODEL:'mock/test'}));
console.log('跨日衔接、追加、缓存权限、历史修订、逆序补报和模拟模型验证通过');
import {finish,period,permissions,fingerprint,combine} from './archive.mjs';
process.env.DAILY_ARCHIVE_DIR=join(root,'gateway');process.env.DAILY_DATA_DIR=join(root,'data');
const allowed=permissions('Agents found later: read\n on   DeepSeek Harness (dsh)\n off   Other (other)');
const mockRow=(date,session,agent='demo')=>JSON.stringify({time:date+'T00:00:00+08:00',status:200,agent,session,cut:true,input:[{role:'system',kind:'context',text:'不可保存',cut:true},{role:'user',kind:'text',text:'订单核对'}],output:[{role:'assistant',kind:'thinking',text:'不可保存'},{role:'assistant',kind:'text',text:'核对结果 '+date}]})+'\n';
function fixture(date){
 const path=join(process.env.DAILY_ARCHIVE_DIR,date,'opaque');fs.mkdirSync(path,{recursive:true});
 const f=join(path,'turns.jsonl');fs.writeFileSync(f,mockRow(date,'stable-id')+mockRow(date,'stable-id')+mockRow(date,'hidden-id','other'));return f;
}
const report=date=>finish({date,items:[],errors:0,calls:0},allowed);
const day1='2026-12-23',day2='2026-12-24';fixture(day1);const firstDay=report(day1);
assert.equal(firstDay.gateway.count,1);assert.equal(firstDay.gateway.cut,0);assert.equal(firstDay.items.length,1);
assert.equal(report(day1).gateway.parsed,0);
const second=fixture(day2);assert.equal(report(day2).items[0].history,'核对结果 '+day1);
fs.appendFileSync(second,mockRow(day2,'dsh','dsh'));assert.equal(report(day2).gateway.parsed,1);
assert.equal(period(day2,'week',allowed).items.length,2);assert.equal(period(day2,'month',allowed).items.length,2);
assert.equal(period(day2,'month',()=>false).items.length,0);
process.env.DAILY_ARCHIVE_DIR=join(root,'expired');assert.equal(report(day2).saved,true);
const fp=fingerprint('唯一回复可以匹配到一个具体的会话');
const local={id:'first',agent:'dsh',fps:[fp],highlights:[]};
assert.equal(combine([{a:'dsh',fp,note:'完成'}],[local])[0].basis,'唯一回复匹配');
for(const name of fs.readdirSync(process.env.DAILY_DATA_DIR))assert.ok(!fs.readFileSync(join(process.env.DAILY_DATA_DIR,name),'utf8').includes('不可保存'));
console.log('归档增量、去重、授权、系统消息排除、跨日关联、周期汇总与过期回读验证通过');
