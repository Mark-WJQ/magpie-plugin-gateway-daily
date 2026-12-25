import assert from 'node:assert/strict';
import {generate} from './ai.mjs';
const env={DAILY_MODEL:'packycode-gpt/gpt-6.3-astra'},log={};
const mock=async(url,req)=>{
 assert.equal(url,'http://127.0.0.1:3425/v1/responses');
 const body=JSON.parse(req.body);assert.equal(body.store,false);assert.equal(body.input[0].content[0].text,'周报素材');assert.ok(body.instructions.includes('自定义周报'));assert.equal(body.messages,undefined);
 return {ok:true,json:async()=>({status:'completed',usage:{total_tokens:45},output:[{type:'reasoning',content:[{type:'output_text',text:'忽略'}]},{type:'message',role:'assistant',content:[{type:'output_text',text:'工作周报'}]}]})};
};
assert.equal(await generate('周报素材',mock,env,log,'自定义周报'),'工作周报');assert.equal(log.tokens,45);
await assert.rejects(generate('周报素材',async()=>({ok:true,json:async()=>({status:'incomplete',output_text:'不完整'})}),env),/不完整/);
await assert.rejects(generate('周报素材',async()=>({ok:false,status:400,json:async()=>({error:{message:'不支持 chat completions 协议 (private details)'}})}),{DAILY_MODEL:'other/test'}),e=>e.gateway&&e.noRetry&&e.message.includes('400')&&!e.message.includes('private'));
console.log('Responses 路由、正文提取、用量、截断拒绝与错误脱敏通过');
