import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {routedDiscussion} from './design-provider.mjs';
import {design} from './design.mjs';

const model='gpt-6-luna',effort='high';
const input={action:'discuss',prompt:'我想记录夜里离床的时间。',model,effort,conversation:[
 {role:'assistant',topic:'use',text:'你希望在哪里看记录？'},
 {role:'user',text:'在自己的手机上看。'}
]};
const rate={code:'rate_limit_exceeded',message:'Rate limit reached for gpt-6-luna on tokens per min (TPM). Please try again in 28h44m32s.'};

async function fixture(t,localFailure=''){
 const dir=await mkdtemp(join(tmpdir(),'formbench-tpm-handoff-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const binary=join(dir,'mock-codex'),log=join(dir,'cli-calls.jsonl');
 await writeFile(binary,`#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2),argument=name=>args[args.indexOf(name)+1];
const schema=JSON.parse(fs.readFileSync(argument('--output-schema'),'utf8'));
const review=Object.hasOwn(schema.properties,'verdict');
const prompt=fs.readFileSync(0,'utf8').split('Stage input:\\nuser:\\n').at(-1);
const context=JSON.parse(prompt.split('\\n\\nuser:\\n')[0]);
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({review,context,model:argument('--model'),
 effort:args.find(a=>a.startsWith('model_reasoning_effort='))})+'\\n');
if(${JSON.stringify(localFailure)}){
 console.log(JSON.stringify({type:'turn.failed',error:{message:${JSON.stringify(localFailure)}}}));
 process.exit(1);
}
const answer=review?{verdict:'pass',feedback:''}:{outcome:{status:'stated',description:context.prompt,quote:context.prompt},questions:[]};
fs.writeFileSync(argument('--output-last-message'),JSON.stringify(answer));
console.log(JSON.stringify({type:'thread.started',thread_id:'mock-clarification'}));
console.log(JSON.stringify({type:'turn.completed',usage:{}}));`,{mode:0o700});
 const catalog=[{id:model,label:'Luna',efforts:['high','max'],defaultEffort:'max'}];
 const env={OPENAI_API_KEY:'fixture',OPENAI_MODEL:model,FORMBENCH_ALLOW_LOCAL_CODEX:'1',FORMBENCH_LOCAL_CODEX_BIN:binary,
  FORMBENCH_RUN_MODELS:{'openai-api':catalog,'local-codex':catalog}};
 return {env,log};
}
for(const policy of ['auto','openai-api']){
 test('an actual Responses SSE TPM event in design intake '+(policy==='auto'?'replays the interview through the Codex CLI':'returns the API error without starting Codex'),async t=>{
  const {env,log}=await fixture(t),apiCalls=[],switches=[];
  const send=async(url,opts)=>{
   assert.equal(url,'https://api.openai.com/v1/responses');
   const body=JSON.parse(opts.body);
   apiCalls.push({model:body.model,effort:body.reasoning.effort,context:JSON.parse(body.input)});
   const event={type:'response.failed',response:{status:'failed',error:rate}};
   return new Response('data: '+JSON.stringify(event)+'\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
  };
  const request=new Request('http://localhost/api/design',{method:'POST',body:JSON.stringify({...input,provider:policy})});
  const result=await routedDiscussion(request,env,{run:(req,scoped)=>design(req,scoped,send),
   sink:(event,detail)=>{if(event==='provider.switch')switches.push(detail);}});
  assert.equal(apiCalls.length,1);
  assert.deepEqual(apiCalls[0],{model,effort,context:{prompt:input.prompt,conversation:input.conversation,discussionStart:0}});
  if(policy==='openai-api'){
   assert.equal(result.status,429);assert.equal((await result.json()).actionRequired,'api-rate-limit');
   assert.deepEqual(switches,[]);await assert.rejects(readFile(log),{code:'ENOENT'});
   return;
  }
  const reply=await result.json();assert.equal(result.status,200,JSON.stringify(reply));
  assert.deepEqual(reply,{decision:'ready',question:'',options:[]});
  assert.deepEqual(switches,[{from:'openai-api',to:'local-codex',reason:'api-rate-limit'}]);
  const cli=(await readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(cli,[false,true].map(review=>({review,context:apiCalls[0].context,model,effort:'model_reasoning_effort="high"'})));
 });
}

test('two constrained providers report the CLI throttle or quota through the actual design response',async t=>{
 for(const [failure,limited,expected] of [
   ['rate_limit_exceeded: raw-fixture-diagnostic',true,'本机 Codex 的请求也受到限速'],
   ['usage_limit_reached: raw-fixture-diagnostic',false,'本机 Codex 的可用额度也已用完']
 ]){
   const {env,log}=await fixture(t,failure),stages=[];
   const send=async()=>Response.json({error:rate},{status:429});
   const request=new Request('http://localhost/api/design',{method:'POST',body:JSON.stringify({...input,provider:'auto'})});
   const out=await routedDiscussion(request,env,{run:async(req,scope)=>{
     const stage=await design(req,scope,send);
     stages.push(await stage.clone().json());
     return stage;
   }});
   assert.equal(out.status,429);
   const result=await out.json();
   assert.equal(result.actionRequired,'providers-exhausted');assert.ok(result.error.includes('OpenAI API 已达到速率限制'));
   assert.ok(result.error.includes(expected),result.error);
   assert.equal(stages.length,2);assert.equal(stages[0].actionRequired,'api-rate-limit');
   assert.equal(stages[1].rateLimited===true,limited);assert.equal(stages[1].quotaExhausted===true,!limited);
   assert.doesNotMatch(JSON.stringify([result,stages]),/raw-fixture-diagnostic/);
   assert.equal((await readFile(log,'utf8')).trim().split('\n').length,1);
 }
});
