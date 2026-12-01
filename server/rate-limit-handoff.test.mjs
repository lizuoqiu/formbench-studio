import {singleInterfacePlan,singleInterfaceResult} from './test-fixtures/intake-single-interface.mjs';
import {routeReview,terminalReview} from './test-fixtures/intake-route-review.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {routedDiscussion} from './design-provider.mjs';
import {design} from './design.mjs';
import {readDesignRequest} from './design-conversation.mjs';

const model='gpt-6-luna',effort='high';
const input={action:'discuss',prompt:'我想记录夜里离床的时间。',model,effort,conversation:[
 {role:'assistant',topic:'use',text:'你希望在哪里看记录？'},
 {role:'user',text:'在自己的手机上看。'}
]};
const routeUrl='https://module.example/occupancy';
const sources=[{id:'prompt',answer:input.prompt},{id:'turn:1',question:input.conversation[0].text,answer:input.conversation[1].text}];
const requirements=[
 {id:'events',kind:'goal',text:input.prompt,sourceIds:['prompt'],acceptance:'记录夜间离床发生的时间。'},
 {id:'phone',kind:'preference',text:input.conversation[1].text,sourceIds:['turn:1'],acceptance:'可在手机上读取已记录的时间。'}
];
const component='OL-3 occupancy logger',interfaceQuote='The output pin goes low when the load is removed. Its built-in Wi-Fi server exposes the timestamped events over HTTP.';
const route={id:'occupancy',name:'占用检测模块',capability:'输出占用状态',useImpact:'离床时记录状态切换时间。',sources:[{url:routeUrl}],
 comparison:{mechanism:'通过床面卸载时的开关变化检测离床',
  withoutNewHardware:{plan:'用已有手机记录时间、显示记录。',physicalGapIds:['events'],reason:'手机软件没有现场床面载荷观测。'},
  baseline:'使用一个载荷开关感知离床，将事件时间记录供手机查看。',
  baselineComponents:[{component,origin:'new',requirementIds:['events'],contribution:'输出载荷移除信号，供记录器标记离床时间。'}],
  requirementChecks:[{requirementId:'events',status:'covered',gapKind:'none',reason:'开关给出卸载信号，记录器可以记录该信号出现的时间。'},
   {requirementId:'phone',status:'covered',gapKind:'none',reason:'已有手机可以显示时间记录。'}],
  additions:[]},
 connectionPaths:[{id:'log-to-phone',requirementIds:['phone'],from:'本项目的时间记录器',to:'用户已有手机的浏览器',
  medium:'software',transport:'同一局域网内打开记录页面',targetStatus:'unknown',targetModel:'',permissions:['手机须能访问记录器的局域网地址。'],
  sourceUrls:[],acceptance:'在手机浏览器打开记录页，可以看到已保存的离床时间。'}],
 capabilityHandoffs:[{requirementIds:['events'],hardwareInput:'载荷开关的数字电平',expectedOutput:'开关卸载时的时间戳',
  responsibility:'physical-required',prerequisite:'将载荷开关装在床面受力位置并接入记录器。',acceptance:'实物卸载后记录器新增一条对应的时间。',sourceUrls:[routeUrl]},
  {requirementIds:['phone'],hardwareInput:'记录器已保存的离床时间',expectedOutput:'手机浏览器时间记录列表',
   responsibility:'downstream-software',prerequisite:'记录器提供局域网记录页，手机可以访问该地址。',acceptance:'真实手机上的列表包含这次离床时间。',sourceUrls:[]}],
 implementation:{kind:'module',component,interfaceKind:'signal',interfaceDescription:'Read the load switch on a digital input.',
  sourceUrl:routeUrl,interfaceQuote,projectWork:'Timestamp falling edges and send the log to the phone.'}};
const acceptedChecks=[routeReview(route.id,'载荷移除产生带时间的记录，可在已有手机上查看。',{
 platformRoles:terminalReview([{direction:'to-terminal',requirementIds:['phone'],board:component,terminal:'用户已有手机的浏览器',
  payload:'离床时间戳列表',requiredCapability:'记录器通过局域网 HTTP 提供时间戳。',confirmation:'documented',components:[component]}],
  ['在手机浏览器打开记录页并核对一次离床的时间。'],['log-to-phone'])})];
const rate={code:'rate_limit_exceeded',message:'Rate limit reached for gpt-6-luna on tokens per min (TPM). Please try again in 28h44m32s.'};

async function fixture(t,localFailure=''){
 const dir=await mkdtemp(join(tmpdir(),'formbench-tpm-handoff-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const binary=join(dir,'mock-codex'),log=join(dir,'cli-calls.jsonl');
 await writeFile(binary,`#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2),argument=name=>args[args.indexOf(name)+1];
const schema=JSON.parse(fs.readFileSync(argument('--output-schema'),'utf8'));
const stage=Object.hasOwn(schema.properties,'routeReview')?'clarification':Object.hasOwn(schema.properties,'assessment')?'baseline':Object.hasOwn(schema.properties,'candidates')?'component':Object.hasOwn(schema.properties,'routes')?'assembly':Object.hasOwn(schema.properties,'checks')?'route-review':'unexpected';
const prompt=fs.readFileSync(0,'utf8').split('Stage input:\\nuser:\\n').at(-1);
const messages=prompt.split('\\n\\nuser:\\n').map(text=>JSON.parse(text));
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({stage,messages,search:args.includes('web_search="live"'),model:argument('--model'),
 effort:args.find(a=>a.startsWith('model_reasoning_effort='))})+'\\n');
if(${JSON.stringify(localFailure)}){
 console.log(JSON.stringify({type:'turn.failed',error:{message:${JSON.stringify(localFailure)}}}));
 process.exit(1);
}
if(stage==='unexpected')throw Error('unexpected fixture stage');
const answer=stage==='clarification'?{outcome:{status:'stated',description:messages[0].prompt},
 requirements:${JSON.stringify(requirements)},supersededRequirements:[],routeReview:'research',questions:[]}:
 stage==='baseline'?${JSON.stringify(singleInterfacePlan(route,requirements))}:stage==='component'?${JSON.stringify(singleInterfaceResult(route))}:
 stage==='assembly'?{status:'found',note:'',marketReferences:[],routes:[${JSON.stringify({...route,additionalInterfaces:[]})}],questions:[]}:{checks:${JSON.stringify(acceptedChecks)}};
fs.writeFileSync(argument('--output-last-message'),JSON.stringify(answer));
console.log(JSON.stringify({type:'thread.started',thread_id:'mock-interview'}));
if(stage==='component')console.log(JSON.stringify({type:'item.completed',item:{id:'search',type:'web_search',action:{type:'open_page',url:${JSON.stringify(routeUrl)}}}}));
console.log(JSON.stringify({type:'turn.completed',usage:{}}));`,{mode:0o700});
 const catalog=[{id:model,label:'Luna',efforts:['high','max'],defaultEffort:'max'}];
 const documents=[];
 const env={INTAKE_SOURCE_FETCH:async url=>{
  documents.push(url);assert.equal(url,routeUrl);return {url,bytes:Buffer.from('<main><h1>'+component+'</h1><p>'+interfaceQuote+'</p></main>')};
 },OPENAI_API_KEY:'fixture',OPENAI_MODEL:model,FORMBENCH_ALLOW_LOCAL_CODEX:'1',FORMBENCH_LOCAL_CODEX_BIN:binary,
  FORMBENCH_RUN_MODELS:{'openai-api':catalog,'local-codex':catalog}};
 return {env,log,documents};
}
for(const policy of ['auto','openai-api']){
 test('an actual Responses SSE TPM event in design intake '+(policy==='auto'?'replays the interview through the Codex CLI':'returns the API error without starting Codex'),async t=>{
  const {env,log,documents}=await fixture(t),apiCalls=[],switches=[];
  const send=async(url,opts)=>{
   assert.equal(url,'https://api.openai.com/v1/responses');
   const body=JSON.parse(opts.body);
   apiCalls.push({model:body.model,effort:body.reasoning.effort,stage:body.text.format.name,messages:body.input.map(entry=>({role:entry.role,value:JSON.parse(entry.content)}))});
   const event={type:'response.failed',response:{status:'failed',error:rate}};
   return new Response('data: '+JSON.stringify(event)+'\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
  };
  const request=new Request('http://localhost/api/design',{method:'POST',body:JSON.stringify({...input,provider:policy})});
  const result=await routedDiscussion(request,env,{run:(req,scoped)=>design(req,scoped,send),
   sink:(event,detail)=>{if(event==='provider.switch')switches.push(detail);}});
  assert.equal(apiCalls.length,1);
  const initial=[{prompt:input.prompt,conversation:input.conversation,discussionStart:0},{sources,interviewAnswerIds:['turn:1']}];
  assert.deepEqual(apiCalls[0],{model,effort,stage:'hardware_clarification',messages:initial.map(value=>({role:'user',value}))});
  if(policy==='openai-api'){
   assert.equal(result.status,429);assert.equal((await result.json()).actionRequired,'api-rate-limit');
   assert.deepEqual(switches,[]);assert.deepEqual(documents,[]);await assert.rejects(readFile(log),{code:'ENOENT'});
   return;
  }
  const reply=await result.json();assert.equal(result.status,200,JSON.stringify(reply));
  assert.equal(reply.decision,'ready');assert.equal(reply.question,'');assert.deepEqual(reply.options,[]);
  assert.deepEqual(reply.intake.requirements,requirements);assert.deepEqual(documents,[routeUrl]);
  assert.equal(reply.intake.routes.length,1);
  const {implementationEvidence,routeReview:assessment,...acceptedRoute}=reply.intake.routes[0];
  assert.deepEqual(acceptedRoute,route);assert.equal(implementationEvidence.status,'project-hardware');
  assert.deepEqual(assessment.userOutcome.requirementIds,['events','phone']);
  assert.equal(assessment.platformRoles.status,'conditional');
  const [phoneTransfer]=assessment.platformRoles.transfers;
  assert.equal(phoneTransfer.direction,'to-terminal');
  assert.deepEqual(phoneTransfer.requirementIds,['phone']);
  assert.equal(phoneTransfer.evidence[0].sourceUrl,routeUrl);
  assert.equal(phoneTransfer.evidence[0].interfaceQuote,interfaceQuote);
  assert.equal(phoneTransfer.execution,'not-tested');
  assert.equal(implementationEvidence.sourceUrl,routeUrl);
  assert.equal(implementationEvidence.interfaceQuote,interfaceQuote);
  assert.ok(implementationEvidence.quoteContext.includes(interfaceQuote));
  assert.match(implementationEvidence.sourceSha256,/^[a-f0-9]{64}$/);
  const admitted=await readDesignRequest(new Request(request.url,{method:'POST',body:JSON.stringify({...input,action:'generate',intake:reply.intake})}),env);
  assert.deepEqual(admitted.intake,reply.intake);
  assert.deepEqual(switches,[{from:'openai-api',to:'local-codex',reason:'api-rate-limit'}]);
  const cli=(await readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const pinned={model,effort:'model_reasoning_effort="high"'};
  assert.deepEqual(cli.map(({stage,search})=>[stage,search]),[['clarification',false],['baseline',false],['component',true],['assembly',false],['route-review',false]]);
  assert.ok(cli.every(row=>row.model===model&&row.effort===pinned.effort));
  assert.deepEqual(cli[0].messages,initial);
  assert.deepEqual(cli[1].messages[0].requirements,requirements);
  assert.equal(cli[2].messages[0].need.id,'physical-interface');
  assert.ok(JSON.stringify(cli[3].messages).includes(interfaceQuote));
  const {messages:review,...reviewStage}=cli[4];
  assert.deepEqual(reviewStage,{...pinned,stage:'route-review',search:false});
  assert.ok(JSON.stringify(review).includes(interfaceQuote));
  assert.ok(JSON.stringify(review).includes(routeUrl));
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
