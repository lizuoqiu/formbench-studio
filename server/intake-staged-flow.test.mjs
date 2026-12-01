import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {routedDiscussion} from './design-provider.mjs';
import {design} from './design.mjs';
import {readDesignRequest} from './design-conversation.mjs';
import {routeReview} from './test-fixtures/intake-route-review.mjs';
import {runIntakeRequest} from './intake-progress.mjs';

const clarification='hardware_clarification',baseline='hardware_intake_baseline_plan',
 lookup='hardware_intake_component',assembly='hardware_intake_assembly',review='hardware_intake_route_review';
const observations='hardware_intake_observation_review',combined='hardware_intake_integrated_module';
const prompt='抽屉被打开时，让手边的桌面小装置振动。';
const requirements=[
 {id:'opened',kind:'goal',text:'识别抽屉开启。',sourceIds:['prompt'],acceptance:'打开时读到开关变化。'},
 {id:'pulse',kind:'goal',text:'桌面装置振动反馈。',sourceIds:['prompt'],acceptance:'抽屉开启时手边能感觉到振动。'}
];
const parts=[
 {id:'travel-contact',req:'opened',model:'DS-12',type:'signal',role:'抽屉开关检测',function:'读取机械触点状态。',
  quote:'The contact closes when the lever is depressed.',url:'https://manufacturer.example/manual/DS-12'},
 {id:'haptic-output',req:'pulse',model:'HT-32',type:'command',role:'桌面振动触觉',function:'给手边装置发出振动脉冲。',
  quote:'Pulse the enable input to activate vibration.',url:'https://manufacturer.example/manual/HT-32'}
];
const needs=parts.map(p=>({id:p.id,role:p.role,requiredInterface:p.function,requirementIds:[p.req],
 deviceUse:'dedicated-hardware',physicalFunction:p.type==='signal'?'sensing':'actuation',existingModel:'',existingSourceIds:[],
 necessity:p.role+'需要一个对应的物理接口。',simplerAlternative:'已有的手机只能显示通知。'}));
const plan={status:'research',baseline:'抽屉触点开关触发手边的振动器。',note:'',
 moduleSeparations:[{firstNeedId:needs[0].id,secondNeedId:needs[1].id,firstLocation:'抽屉',secondLocation:'手边',sourceIds:['prompt']}],
 withoutNewHardware:{physicalSource:'missing',plan:'现有手机可以显示记录。',physicalGapIds:['opened','pulse'],reason:'缺少检测抽屉移动的触点和桌面触觉输出。'},
 assessment:requirements.map((r,i)=>({requirementId:r.id,baselineContribution:parts[i].function,needIds:[needs[i].id]})),needs};
const proposal=p=>({kind:'module',component:p.model,interfaceKind:p.type,interfaceDescription:p.function,projectWork:p.function,sourceUrl:p.url,interfaceQuote:p.quote});
const route={id:'drawer-contact-feedback',name:'抽屉触觉反馈',capability:plan.baseline,useImpact:'照常拉开抽屉。',
 sources:parts.map(p=>({url:p.url})),implementation:proposal(parts[0]),additionalInterfaces:[proposal(parts[1])],
 softwareDependencies:[],connectionPaths:[],capabilityHandoffs:[],comparison:{mechanism:'用行程开关检测开抽屉，驱动振动器。',
  withoutNewHardware:plan.withoutNewHardware,baseline:plan.baseline,
  baselineComponents:parts.map(p=>({component:p.model,origin:'new',requirementIds:[p.req],contribution:p.function})),
  supportingItems:[],requirementChecks:requirements.map((r,i)=>({requirementId:r.id,status:'covered',gapKind:'none',reason:parts[i].function})),additions:[]}};
const doc=p=>Buffer.from('<main><h1>'+p.model+'</h1><p>'+p.quote+'</p></main>');
const req=body=>new Request('https://offline.example/api/design',{method:'POST',body:JSON.stringify(body)});
const refs=items=>items.map(url=>({url}));
const outcome=text=>({status:'stated',description:text});

async function runIntake({text=prompt,records=requirements,baselinePlan=plan,catalog=parts,blockedNeed,unreadableNeed,priorIntake,build=()=>route,
 questions=[],verdict='project-hardware',assessObservations,store,sessionId,conversation=[],calls=[],fetched=[]}={}){
 const problems=[];
 const env={OPENAI_MODEL:'offline-fixture-model',OPENAI_API_KEY:'offline',FORMBENCH_INTAKE_STORE:store,
  INTAKE_SOURCE_FETCH:async url=>{
   fetched.push(url);const p=catalog.find(row=>row.url===url);if(!p){problems.push('unexpected document '+url);throw Error('unexpected source');}
   if(p.id===unreadableNeed)throw Object.assign(Error('fixture document removed'),{status:404});
   return {url,bytes:doc(p),contentType:'text/html'};
  }};
 const send=async(_url,options)=>{
  const body=JSON.parse(options.body),stage=body.text.format.name,index=calls.filter(c=>c.stage===stage).length;
  calls.push({stage,body});
  let value,events=[];
  if(stage===clarification)value={outcome:outcome(text),requirements:records,supersededRequirements:[],unappliedAnswers:[],reuseComparisons:[],routeReview:'research',questions:[]};
  else if(stage===baseline)value=baselinePlan;
  else if(stage===observations&&assessObservations)value=assessObservations(JSON.parse(body.input));
  else if(stage===combined){
   const {needs}=JSON.parse(body.input);
   assert.ok(needs.length>1);assert.equal(body.tool_choice,'required');
   events=[{type:'web_search_call',status:'completed',action:{type:'search',queries:[needs.map(n=>n.role).join(' + ')],sources:refs(catalog.map(p=>p.url))}}];
   value={modelId:'',manufacturer:'',interfaces:[],reason:'目录中的各模块仅分别支持一个观测。'};
  }
  else if(stage===lookup){
   const input=typeof body.input==='string'?body.input:body.input[0].content;
   const data=JSON.parse(input);
   const p=catalog.find(row=>row.id===data.need?.id);
   if(!p){problems.push('missing per-need request: '+input);throw Error('missing need');}
   events=[{type:'web_search_call',status:'completed',action:{type:'search',queries:[p.role],sources:refs([p.url])}}];
   const {sourceUrl,interfaceQuote,...technical}=proposal(p);
   value=p.id===blockedNeed?{candidates:[],reason:'本轮没有查到驱动输入的技术原文。'}:
    {candidates:[{...technical,component:p.displayName||p.model,modelId:p.model,sources:[{url:p.url,quote:p.quote}]}],reason:'厂商说明了该接口。'};
  }else if(stage==='hardware_intake_source_recovery'&&unreadableNeed){
   value={urls:[]};events=[{type:'web_search_call',status:'completed',action:{type:'search',sources:[]}}];
  }else if(stage===assembly){
   const built=build(index,JSON.parse(body.input)),routes=Array.isArray(built)?built:[built];
   value={status:'found',note:'',routes,questions:routes.length>1?questions:[],marketReferences:[]};
  }else if(stage===review)value={checks:JSON.parse(body.input).candidates.map(({route:candidate})=>
   routeReview(candidate.id,verdict==='unsupported'?'资料中的触觉反馈无法作用在人手边。':candidate.capability,{verdict}))};
  else {problems.push('unexpected stage '+stage);throw Error('unexpected stage');}
  return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[...events,
   {type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 };
 const request=req({action:'discuss',provider:'openai-api',prompt:text,conversation,...(sessionId?{intakeSessionId:sessionId}:{}),...(priorIntake?{intake:priorIntake}:{})});
 const response=await runIntakeRequest(request,env,(http,scope)=>routedDiscussion(http,scope,{run:(input,scoped)=>design(input,scoped,send)}));
 const reply=await response.json();assert.deepEqual(problems,[]);
 return {status:response.status,reply,calls,fetched,env,stages:calls.map(c=>c.stage)};
}

test('public intake plans two physical roles, verifies each separately, and assembles from those receipts without searching again',async()=>{
 const r=await runIntake();
 assert.equal(r.status,200,JSON.stringify(r.reply));assert.equal(r.reply.decision,'ready');
 assert.deepEqual(r.stages,[clarification,baseline,lookup,lookup,assembly,review]);
 for(const {stage,body} of r.calls){
  if(stage===lookup){assert.equal(body.tool_choice,'required');assert.ok(body.tools.some(t=>t.type==='web_search'));}
  else assert.ok(!body.tools?.some(t=>t.type==='web_search'),stage);
 }
 assert.deepEqual(r.fetched,parts.map(p=>p.url),'the assembly and final review reuse the two checked documents');
 const assemblyInput=JSON.stringify(r.calls.find(c=>c.stage===assembly).body.input);
 const [accepted]=r.reply.intake.routes;
 const evidence=[accepted.implementationEvidence,...accepted.implementationEvidence.additionalInterfaces];
 for(const [i,p] of parts.entries()){
  assert.ok(assemblyInput.includes(p.model));assert.ok(assemblyInput.includes(p.quote));
  assert.equal(evidence[i].sourceUrl,p.url);assert.equal(evidence[i].interfaceQuote,p.quote);
  assert.equal(evidence[i].sourceSha256,createHash('sha256').update(doc(p)).digest('hex'));
 }
 const admitted=await readDesignRequest(req({action:'generate',prompt,intake:r.reply.intake}),r.env);
 assert.deepEqual(admitted.intake.routes,r.reply.intake.routes);
});

test('a no-new-hardware baseline reports the usable software path without issuing a component search',async()=>{
 const text='只想在已有开门记录里，按日期查看过去的事件。';
 const records=[{id:'records',kind:'goal',text,sourceIds:['prompt'],acceptance:'按日期能查看已有记录。'}];
 const noHardware={status:'no-new-hardware',baseline:'由手机读取已有记录文件并按天展示。',note:'已有记录含时间戳，无需添置传感器或其他硬件。',
  withoutNewHardware:{physicalSource:'not-needed',plan:'在已有手机打开记录并按日期排列。',physicalGapIds:[],reason:'原始记录已存在。'},
  assessment:[{requirementId:'records',baselineContribution:'按日期读取原始文件。',needIds:[]}],needs:[]};
 const r=await runIntake({text,records,baselinePlan:noHardware});
 assert.equal(r.status,200,JSON.stringify(r.reply));assert.equal(r.reply.decision,'unresolved');
 assert.equal(r.reply.intake.researchStatus,'unresolved');assert.deepEqual(r.reply.intake.routes,[]);
 assert.ok(r.reply.message.trim());assert.match(r.reply.message,/已有|无需|不需/);
 assert.deepEqual(r.stages,[clarification,baseline]);assert.deepEqual(r.fetched,[]);
});

test('an available dedicated contact and actuator still have their exact interfaces checked without proposing purchases',async()=>{
 const text='我手上已有 DS-12 抽屉开关和 HT-32 桌面振动模块，想在开抽屉时让手边振动。';
 const withoutNewHardware={physicalSource:'existing-dedicated',plan:'复用现有开关和振动模块。',physicalGapIds:[],reason:'用户明确已有这两件专用硬件，仍需要确认如何接入。'};
 const existingPlan={...plan,withoutNewHardware,needs:needs.map((n,i)=>({...n,deviceUse:'existing-dedicated',existingModel:parts[i].model,existingSourceIds:['prompt'],simplerAlternative:'复用用户已经持有的对应专用器件。'}))};
 const assembled={...route,comparison:{...route.comparison,withoutNewHardware,
  baselineComponents:route.comparison.baselineComponents.map(c=>({...c,origin:'available'}))}};
 const r=await runIntake({text,baselinePlan:existingPlan,build:()=>assembled});
 assert.equal(r.status,200,JSON.stringify(r.reply));assert.equal(r.reply.decision,'ready');
 assert.deepEqual(r.stages,[clarification,baseline,lookup,lookup,assembly,review]);
 const {comparison}=r.reply.intake.routes[0];
 assert.deepEqual(comparison.baselineComponents.map(p=>p.origin),['available','available']);assert.deepEqual(comparison.additions,[]);
});

test('an assembly cannot replace a verified model or substitute an unobserved interface URL',async()=>{
 const original=route.additionalInterfaces[0],newModel='UNSOURCED-77',unseen='https://manufacturer.example/never-searched';
 const [sensor,motor]=route.comparison.baselineComponents;
 const alternatives=[
  {...route,additionalInterfaces:[{...original,component:newModel}],
   comparison:{...route.comparison,baselineComponents:[sensor,{...motor,component:newModel}]}},
  {...route,additionalInterfaces:[original,{...original,component:newModel}],
   comparison:{...route.comparison,baselineComponents:[sensor,motor,{...motor,component:newModel}]}},
  {...route,additionalInterfaces:[{...original,sourceUrl:unseen}],sources:[...route.sources,{url:unseen}]}
 ];
 for(const invented of alternatives){
  const r=await runIntake({build:()=>invented});
  assert.equal(r.status,200);assert.equal(r.reply.decision,'unresolved');assert.deepEqual(r.reply.intake.routes,[]);
  assert.equal(r.stages.includes(review),false,'unverified changes must not reach semantic sign-off');
  assert.equal(r.stages.filter(s=>s===lookup).length,2);assert.ok(r.stages.includes(assembly));
  assert.ok(r.fetched.every(url=>parts.some(p=>p.url===url)));
 }
});

test('assembly can recover a blank URL or the exact verified display name without another search or model call',async()=>{
 const displayName='Desk haptic module',catalog=[parts[0],{...parts[1],displayName}];
 const original=route.additionalInterfaces[0],baselinePart=route.comparison.baselineComponents[1];
 const useImpact='在手边固定一个模块，照常开抽屉。';
 for(const change of [{sourceUrl:''},{component:displayName}]){
  const draft={...route,useImpact,additionalInterfaces:[{...original,...change}],
   comparison:{...route.comparison,baselineComponents:[route.comparison.baselineComponents[0],{...baselinePart,component:change.component||baselinePart.component}]}};
  const r=await runIntake({catalog,build:()=>draft});
  assert.equal(r.status,200);assert.equal(r.reply.decision,'ready',JSON.stringify(r.reply));
  assert.deepEqual(r.stages,[clarification,baseline,lookup,lookup,assembly,review]);
  assert.deepEqual(r.fetched,parts.map(p=>p.url));
  const [saved]=r.reply.intake.routes;
  assert.equal(saved.useImpact,useImpact);assert.deepEqual(saved.implementation,route.implementation);
  assert.deepEqual(saved.additionalInterfaces,[original]);
  assert.deepEqual(saved.comparison.baselineComponents,route.comparison.baselineComponents);
  assert.equal(saved.implementationEvidence.additionalInterfaces[0].sourceUrl,parts[1].url);
  assert.equal(saved.implementationEvidence.additionalInterfaces[0].interfaceQuote,parts[1].quote);
 }
});

test('one failed component search keeps the independently verified need, and a rejected assembly keeps both lookup receipts',async()=>{
 const failed=await runIntake({blockedNeed:needs[0].id});
 assert.equal(failed.status,200,JSON.stringify(failed.reply));assert.equal(failed.reply.decision,'unresolved');
 assert.deepEqual(failed.reply.intake.routes,[]);assert.ok(!failed.stages.includes(assembly));assert.ok(!failed.stages.includes(review));
 const incomplete=failed.reply.intake.componentResearch;
 assert.deepEqual(incomplete.plan.needs.map(n=>n.id),needs.map(n=>n.id));assert.equal(incomplete.units.length,2);
 const missing=incomplete.units.find(u=>u.needId===needs[0].id),verified=incomplete.units.find(u=>u.needId===needs[1].id);
 assert.notEqual(missing.status,'verified');assert.ok(missing.reason.trim());assert.ok(missing.observedUrls.includes(parts[0].url));
 assert.equal(verified.status,'verified');assert.ok(verified.observedUrls.includes(parts[1].url));
 assert.ok(failed.fetched.includes(parts[1].url));
 const rejected=await runIntake({verdict:'unsupported'});
 assert.equal(rejected.status,200,JSON.stringify(rejected.reply));assert.equal(rejected.reply.decision,'unresolved');
 assert.deepEqual(rejected.reply.intake.routes,[]);
 const units=rejected.reply.intake.componentResearch.units;
 assert.deepEqual(units.map(u=>[u.needId,u.status]),needs.map(n=>[n.id,'verified']));
 assert.ok(rejected.reply.intake.rejectedRoutes.some(r=>r.stage==='target-fit'&&r.reason.includes('手边')));
 assert.deepEqual(new Set(rejected.reply.intake.researchSources.map(s=>s.url)),new Set(parts.map(p=>p.url)));
});


test('mutually exclusive physical options keep their own verified inputs and an unsupported option does not suppress the alternative',async()=>{
 const text='把零件放回台面的料槽时自动记录，不需要按键。我可以改用独立托盘，也可以继续在原位置放件。';
 const records=[{id:'return',kind:'goal',text:'记录零件放回台面料槽的时刻。',sourceIds:['prompt'],acceptance:'把零件放回一次就新增一条记录。'}];
 const contact={...parts[0],req:'return',role:'触点检测放件',function:'检测托板放回物体时压下行程开关。'};
 const load={id:'load-sensing',req:'return',model:'LC-48',type:'signal',role:'重量变化检测放件',function:'读取称重托盘上新增的负载。',
  quote:'Read the load measurement from the digital output.',url:'https://manufacturer.example/manual/LC-48'};
 const catalog=[contact,load],localNeeds=catalog.map(p=>({id:p.id,role:p.role,requiredInterface:p.function,requirementIds:['return'],
  deviceUse:'dedicated-hardware',physicalFunction:'sensing',existingModel:'',existingSourceIds:[],
  necessity:'本路线要从实际放件事件获得信号。',simplerAlternative:'手机计时不能感知零件回到托盘。'}));
 const routeOptions=[
  {id:'contact-route',mechanism:'托板压下行程开关',useImpact:'在原料槽中放回即可。',needIds:[contact.id]},
  {id:'weight-route',mechanism:'称重台检测负载增加',useImpact:'需要将零件放回专用称重托盘。',needIds:[load.id]}
 ];
 const withoutNewHardware={physicalSource:'missing',plan:'现有设备可以显示记录，缺少料槽内的放件输入。',physicalGapIds:['return'],reason:'需要现场测量放回动作。'};
 const alternatives={status:'research',baseline:'用一个专用物理输入记录放件事件。',withoutNewHardware,note:'',needs:localNeeds,routeOptions,
  assessment:[{requirementId:'return',baselineContribution:'任选一种放件输入即可记录。',needIds:localNeeds.map(n=>n.id)}]};
 const offered=routeOptions.map((o,i)=>({...route,id:o.id,name:localNeeds[i].role,capability:catalog[i].function,useImpact:o.useImpact,
  sources:[{url:catalog[i].url}],implementation:proposal(catalog[i]),additionalInterfaces:[],
  comparison:{...route.comparison,mechanism:o.mechanism,baseline:o.mechanism,withoutNewHardware,
   baselineComponents:[{component:catalog[i].model,origin:'new',requirementIds:['return'],contribution:catalog[i].function}],
   requirementChecks:[{requirementId:'return',status:'covered',gapKind:'none',reason:catalog[i].function}]}}));
 const question={topic:'use',question:'你平时能把零件放回一个单独的托盘吗？',options:['继续原位放件','可以换用专用托盘'],
  impact:'独立称重托盘会改变日常放置位置。',routeIds:routeOptions.map(o=>o.id)};
 for(const blockedNeed of [undefined,contact.id]){
  const r=await runIntake({text,records,catalog,blockedNeed,baselinePlan:alternatives,questions:[question],build:(_index,input)=>
   offered.filter((_option,i)=>input.units.some(u=>u.needId===localNeeds[i].id))});
  assert.equal(r.status,200,JSON.stringify(r.reply));
  const expected=blockedNeed?[offered[1]]:offered;
  assert.equal(r.reply.decision,blockedNeed?'ready':'ask',JSON.stringify(r.reply));
  assert.deepEqual(r.reply.intake.routes.map(c=>c.id),expected.map(c=>c.id));
  for(const accepted of r.reply.intake.routes){
   const original=offered.find(o=>o.id===accepted.id);
   assert.equal(accepted.implementation.component,original.implementation.component);
   assert.deepEqual(accepted.additionalInterfaces??[],[]);assert.deepEqual(accepted.sources,original.sources);
   assert.equal(accepted.implementationEvidence.sourceUrl,original.implementation.sourceUrl);
  }
  for(const [stage,count] of [[lookup,2],[assembly,1],[review,1]])assert.equal(r.stages.filter(s=>s===stage).length,count,stage);
  if(!blockedNeed){assert.equal(r.reply.question,question.question);assert.deepEqual(r.reply.intake.pendingQuestions[0].routeIds,question.routeIds);}
  else {
   assert.deepEqual(r.reply.intake.componentResearch.units.map(u=>[u.needId,u.status]),[[contact.id,'unresolved'],[load.id,'verified']]);
   const rejected=r.reply.intake.rejectedRoutes.find(row=>row.routeId===routeOptions[0].id);
   assert.ok(rejected?.reason.trim(),'the eliminated alternative retains the missing-input reason');
   assert.ok(rejected.sourceUrls.includes(contact.url));
  }
 }
});


test('a signed retry preserves the spent document lookup without disclosing its private recovery checkpoint',async()=>{
 const unreadableNeed=parts[0].id, recoveryStage='hardware_intake_source_recovery';
 const first=await runIntake({unreadableNeed});
 assert.equal(first.reply.decision,'unresolved');assert.ok(first.reply.intake.receipt);
 assert.equal(first.stages.filter(stage=>stage===recoveryStage).length,1);
 const failing=first.reply.intake.componentResearch.units.find(row=>row.needId===unreadableNeed);
 assert.deepEqual(failing.sourceRecovery,{searchStarted:true});
 assert.equal(failing.proposal,undefined);
 const retry=await runIntake({unreadableNeed,priorIntake:first.reply.intake});
 assert.equal(retry.reply.decision,'unresolved');
 assert.equal(retry.stages.filter(stage=>stage===lookup).length,1);
 assert.ok(!retry.stages.includes(recoveryStage));
 assert.deepEqual(retry.reply.intake.componentResearch.units.find(row=>row.needId===unreadableNeed).sourceRecovery,{searchStarted:true});
});

// Keep the physical catalog identical across requests; the user's outcome determines the searches.
function crateCase(decision){
 const openings='每天记录箱盖打开了几次。',humidity='同时记录箱内的湿度。';
 const text=decision==='keep'?openings+humidity:decision==='remove'?openings+'其他环境信息不用记。':openings+'也想留意箱内的情况。';
 const records=[{id:'opens',kind:'goal',text:openings,sourceIds:['prompt'],acceptance:'每次开盖都计数。'}];
 if(decision!=='remove')records.push({id:'inside',kind:'goal',text:decision==='keep'?humidity:'也想留意箱内的情况。',
  sourceIds:['prompt'],acceptance:decision==='keep'?'能查看箱内湿度记录。':'用户能看到关心的箱内情况。'});
 const catalog=[{...parts[0],req:'opens',role:'箱盖开合',function:'触点记录每次开盖。'},
  {id:'air-moisture',req:decision==='remove'?'opens':'inside',role:'箱内湿度',model:'RH-4',type:'signal',
   function:'读取箱内相对湿度。',quote:'The RH register reports relative humidity in the crate.',url:'https://manufacturer.example/manual/RH-4'}];
 const requiredNeeds=catalog.map(p=>({...needs[0],id:p.id,role:p.role,requiredInterface:p.function,
  requirementIds:[p.req],necessity:p.function}));
 const withoutNewHardware={physicalSource:'missing',plan:'现有记录软件可以保存已知事件。',physicalGapIds:records.map(r=>r.id),
  reason:'需要从现场获取箱盖或箱内状态。'};
 const baselinePlan={status:'research',baseline:'根据箱盖触点和箱内湿度记录周转箱状态。',note:'',needs:requiredNeeds,
  withoutNewHardware,moduleSeparations:[],routeOptions:[],assessment:records.map(r=>({requirementId:r.id,
   baselineContribution:r.acceptance,needIds:requiredNeeds.filter(n=>n.requirementIds.includes(r.id)).map(n=>n.id)}))};
 const question={question:'你说的箱内情况，主要想留意它会不会受潮吗？',impact:'这决定是否需要测量箱内湿度。',options:['只记录开箱就行','我想留意受潮']};
 const assessObservations=input=>{
  assert.deepEqual(input.observationIds,requiredNeeds.map(n=>n.id));assert.deepEqual(input.requirements,records);
  assert.equal(input.sources.find(s=>s.id==='prompt').answer,text);
  const openCount='箱盖打开了几次',moisture='箱内的湿度';
  const observableResults=[{requirementId:'opens',sourceId:'prompt',quote:openCount}];
  if(decision==='keep')observableResults.push({requirementId:'inside',sourceId:'prompt',quote:moisture});
  return {observableResults,checks:[
   {needId:requiredNeeds[0].id,decision:'keep',requirementIds:['opens'],sourceId:'prompt',quote:openings,
    remainingNeedIds:[requiredNeeds[1].id],remainingPlan:'只靠湿度通道仍然可以记录箱内湿度。',lostOutcome:'没有开关边沿就无法计算开箱次数。',
    distinguish:{requirementId:'opens',observableQuote:openCount,first:'一分钟内箱盖没有打开。',second:'同一分钟内箱盖打开并关上一次。',
     sameRemainingEvidence:'两种情况的每条湿度读数都可同为 45%。'}},
   {needId:requiredNeeds[1].id,decision,requirementIds:[catalog[1].req],sourceId:'prompt',
    quote:decision==='keep'?humidity:decision==='remove'?'其他环境信息不用记。':'也想留意箱内的情况。',
    remainingNeedIds:[requiredNeeds[0].id],remainingPlan:'箱盖开关仍可记录所有开箱次数。',lostOutcome:decision==='keep'?'同样的开关状态无法区分箱内干湿。':'',
    distinguish:decision==='keep'?{requirementId:'inside',observableQuote:moisture,first:'整天关箱，箱内相对湿度 40%。',
     second:'整天关箱，箱内相对湿度 80%。',sameRemainingEvidence:'两次箱盖开关都全程保持闭合，一次边沿也没有。'}:null}
  ],question:decision==='ask'?question:null};
 };
 const build=(_i,{units,plan:reviewedPlan})=>{
  const eligible=catalog.filter(p=>units.some(u=>u.needId===p.id));
  return {...route,id:'crate',name:'周转箱记录器',capability:'记录用户要求的箱体状态。',useImpact:'和平时一样开箱。',
   implementation:proposal(eligible[0]),additionalInterfaces:eligible.slice(1).map(proposal),sources:refs(eligible.map(p=>p.url)),
   comparison:{mechanism:'触点检测开箱'+(eligible.length>1?'，湿度元件读箱内湿度。':'。'),baseline:reviewedPlan.baseline,
    withoutNewHardware:reviewedPlan.withoutNewHardware,supportingItems:[],additions:[],baselineComponents:eligible.map(p=>({
     component:p.model,origin:'new',requirementIds:[p.req],contribution:p.function})),
    requirementChecks:records.map(r=>({requirementId:r.id,status:'covered',gapKind:'none',reason:r.acceptance}))}};
 };
 return {text,records,catalog,baselinePlan,assessObservations,build,question};
}

for(const decision of ['remove','keep']){
 test('public preflight '+(decision==='remove'?'drops an unrequested observation before any parts search':'keeps two separately requested observations'),async()=>{
  const example=crateCase(decision);
  const result=await runIntake(example);
  assert.equal(result.status,200,JSON.stringify(result.reply));assert.equal(result.reply.decision,'ready',JSON.stringify(result.reply));
  const wanted=decision==='remove'?example.catalog.slice(0,1):example.catalog;
  assert.deepEqual(result.stages,[clarification,baseline,observations,...(decision==='keep'?[combined]:[]),...wanted.map(()=>lookup),assembly,review]);
  assert.deepEqual(result.calls.filter(c=>c.stage===lookup).map(c=>JSON.parse(c.body.input).need.id),wanted.map(p=>p.id));
  assert.deepEqual(result.fetched,wanted.map(p=>p.url));
  const research=result.reply.intake.componentResearch;
  assert.deepEqual(research.plan.needs.map(n=>n.id),wanted.map(p=>p.id));
  const assessment=research.observationReview;
  assert.deepEqual(assessment.observableResults.map(r=>r.quote),decision==='keep'?['箱盖打开了几次','箱内的湿度']:['箱盖打开了几次']);
  const [open,humidity]=assessment.checks;
  assert.deepEqual(open.remainingNeedIds,[example.catalog[1].id]);assert.equal(open.distinguish.observableQuote,'箱盖打开了几次');
  assert.equal(humidity.decision,decision);assert.deepEqual(humidity.remainingNeedIds,[example.catalog[0].id]);
  if(decision==='keep')assert.equal(humidity.distinguish.observableQuote,'箱内的湿度');
  else assert.equal(humidity.distinguish,null);
  assert.deepEqual(research.units.map(u=>u.modelId),wanted.map(p=>p.model));
 });
}

test('an unclear observation asks before catalog lookup and restores the same question after a final-response store interruption',async()=>{
 const example=crateCase('ask'),cache=new Map(),sessionId=crypto.randomUUID();
 let failFinalWrite=true;
 const store={read:async k=>cache.get(k)??null,update:async(k,fn)=>{
  const next=fn(cache.get(k)??{});
  if(next.result&&failFinalWrite){failFinalWrite=false;throw Error('simulated final response write interruption');}
  cache.set(k,structuredClone(next));
 }};
 const calls=[],fetched=[];
 await assert.rejects(runIntake({...example,store,sessionId,calls,fetched}),/simulated final response write interruption/);
 assert.deepEqual(calls.map(c=>c.stage),[clarification,baseline,observations]);assert.deepEqual(fetched,[]);
 assert.ok([...cache.values()].every(row=>!row.result));
 const first=await runIntake({...example,store,sessionId});
 assert.equal(first.reply.decision,'ask',JSON.stringify(first.reply));assert.equal(first.reply.question,example.question.question);
 assert.deepEqual(first.reply.options,example.question.options);assert.deepEqual(first.stages,[]);
 assert.deepEqual(first.fetched,[]);assert.deepEqual(first.reply.intake.routes,[]);assert.ok(first.reply.intake.receipt);
 const same=await runIntake({...example,store,sessionId});
 assert.deepEqual(same.stages,[]);assert.deepEqual(same.reply,first.reply);
});
