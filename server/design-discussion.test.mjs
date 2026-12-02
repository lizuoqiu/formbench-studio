import {fixtureDocumentAnswer} from './test-fixtures/document-reader.mjs';
import {terminalProcessingInstructions} from './device-connection.mjs';
import {reviewedFixture,revisionFixture} from './test-fixtures/design-review.mjs';
import {routeReview,terminalReview} from './test-fixtures/intake-route-review.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {debugSink} from './debug-log.mjs';
import {routedDiscussion} from './design-provider.mjs';
import {observeRun} from './run-events.mjs';
import {design} from './design.mjs';
import {readDesignRequest} from './design-conversation.mjs';
import {selectionUserContext} from './part-selection.mjs';
import {signIntake,validateRoutes} from './intake-record.mjs';
import {discussionBudget,setIntakeReplayObserver} from './intake-research.mjs';
import {withLocalCodex} from './openai-response.mjs';
import {designJobs} from './design-jobs.mjs';
import {intakeGuide} from './modeling-guide.mjs';
const documents=new Map([
 ['door',['Field Input M42','The terminal outputs a contact closure when the door opens and serves timestamped contact events over Wi-Fi.']],
 ['door-alt',['Field Input M43','Read the switched contact output to detect an open door.']],
 ['portable',['Field Haptic H12','The PWM input controls the amplitude of the vibration output. A Wi-Fi test command triggers one pulse.']],
 ['silent',['Field Display D10','Write a message to the display controller over the I2C interface.']],
 ['parcel',['Field Load L18','Read the load measurement from the I2C output register.']],
 ['dual',['Field I/O Duo D22','Read contact input IN1 to detect the open door.','Write PWM output A1 to pulse the haptic motor.']],
 ['retail',['Arrival Reminder Home','The companion app can synchronize the finished arrival report.']]
].map(([slug,doc])=>['https://vendor.example.com/'+slug,doc]));
const fetchIntakeDocument=async url=>{
 const page=documents.get(url);assert.ok(page,'unexpected fixture document '+url);
 return {url,bytes:Buffer.from('<html><main><h1>'+page[0]+'</h1>'+page.slice(1).map(line=>'<p>'+line+'</p>').join('')+'</main></html>')};
};
const env={OPENAI_MODEL:'test-model',OPENAI_API_KEY:'test',INTAKE_SOURCE_FETCH:fetchIntakeDocument};
const req=body=>new Request('https://unit.test/api/design',{method:'POST',body:JSON.stringify(body)});
const sendResult=(value,check=()=>{})=>async(_url,options)=>{
 const input=JSON.parse(options.body),review=reviewedFixture(input);
 if(review)return review;
 check(input);
 return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(revisionFixture(input,value))}]}]});
};
const goal={topic:'outcome',question:'希望它帮你记住什么事？',options:['按时开始一件事','留意刚发生的事'],impact:'定时提醒和事件提醒需要不同的触发条件。'};
const use={topic:'use',question:'提醒出现时，你一般在哪里？',options:['桌旁','在不同地方走动'],impact:'影响提醒是否需要随人移动。'};
const open={status:'open',description:''};
const stated=description=>({status:'stated',description});
const visible=({topic,question,options})=>({topic,question,options});
const readyReply={decision:'ready',question:'',options:[]};
const part={name:'接触面',qty:1,spec:'圆弧表面',model:'定制件',modelId:'',role:'panel',purpose:'用手轻触',sizeMm:[40,30,20],dimensionSource:'estimated',dimensionQuote:'',placement:'mounted'};
const body={name:'圆弧接触面',partIndex:0,role:'printed',positionMm:[0,0,0],features:[{op:'add',shape:'ellipsoid',sizeMm:[40,30,20],centerMm:[0,0,0],rotationDeg:[0,0,0]}]};
const base={name:'接触按钮',summary:'使用者触碰圆弧形面板。',steps:['检查触面安装位置。'],parts:[part],cadPlan:{version:1,bodies:[body],motions:[]}};
const response=(request,model)=>design(req(request),env,model);

// Older fixtures focus on sources and interviews. Author their default baseline from the
// requirements presented on this particular turn; explicit or disabled comparisons pass through untouched.
function fixtureComparison(route,requirements){
 const functions=requirements.filter(r=>r.kind==='goal');
 const physicalGapIds=(functions.length?functions:requirements.filter(r=>r.kind==='delegated')).map(r=>r.id);
 const interfaces=[route.implementation,...(route.additionalInterfaces||[])].filter(i=>i?.component);
 const parts=new Map(interfaces.map(i=>[i.component,i]));
 const requirementChecks=requirements.map(r=>({requirementId:r.id,
  status:['fact','delegated'].includes(r.kind)&&!physicalGapIds.includes(r.id)?'context':'covered',gapKind:'none',
  reason:physicalGapIds.includes(r.id)?'基线利用实体接口完成这项交互。':'该使用条件已计入基线。'}));
 return {mechanism:route.capability,withoutNewHardware:{plan:'使用已有设备与软件记录和提醒。',physicalGapIds,
  reason:'现有设备无法独立提供该交互所需的实体接口。'},baseline:'只接入本路线的实体接口，其余记录和提醒由已有软件完成。',
  requirementChecks,supportingItems:[],baselineComponents:[...parts.values()].map(i=>({component:i.component,origin:'new',requirementIds:physicalGapIds,contribution:i.projectWork})),additions:[]};
}

function fixtureReuseComparisons(input,draft){
 const messages=typeof input==='string'?[input]:input.map(message=>typeof message.content==='string'?message.content:message.content.find(item=>item.type==='input_text')?.text);
 const notes=messages.filter(text=>text?.startsWith('{')).map(text=>JSON.parse(text)).find(data=>Array.isArray(data.previousRoutes));
 if(!notes)return [];
 const requirements=new Map(notes.previousRequirements.map(r=>[r.id,r]));
 for(const row of draft.requirements)if(row.sourceIds.some(id=>notes.newUserSourceIds.includes(id)))requirements.set(row.id,row);
 for(const row of draft.supersededRequirements||[])requirements.delete(row.id);
 return notes.previousRoutes.map(route=>({routeId:route.id,comparison:fixtureComparison(route,[...requirements.values()])}));
}

const clarifyStage='hardware_clarification',planStage='hardware_intake_baseline_plan',combinedStage='hardware_intake_integrated_module',
 componentStage='hardware_intake_component',routeStage='hardware_intake_assembly',reviewStage='hardware_intake_route_review';
function modelReply(value,events=[],annotations=[]){
 return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[...events,
  {type:'message',content:[{type:'output_text',text:JSON.stringify(value),annotations}]}]});
}
function primaryNeeds(turn){
 const interfaces=turn.value.routes.flatMap(r=>[r.implementation,...(r.additionalInterfaces||[])]).filter(Boolean);
 return [...new Map(interfaces.map(i=>[JSON.stringify([i.component,i.sourceUrl,i.interfaceQuote]),i])).values()];
}
function baselineFixture(requirements,interfaces,routes=[]){
 const physical=requirements.filter(row=>row.kind==='goal'||row.kind==='delegated').map(row=>row.id);
 const comparisons=routes.map(r=>r.comparison||fixtureComparison(r,requirements));
 const needs=interfaces.map((item,i)=>{
  const linked=comparisons.flatMap(c=>[...c.baselineComponents,...c.additions]).filter(row=>row.component===item.component).flatMap(row=>row.requirementIds);
  const owned=comparisons.some(c=>c.baselineComponents.some(row=>row.component===item.component&&row.origin==='available'));
  const confirmed=owned?requirements.filter(row=>row.text.includes(item.component)).flatMap(row=>row.sourceIds):[];
  if(owned)assert.ok(confirmed.length,'an available fixture device must be identified in the recorded answer');
  return {id:'need-'+(i+1),role:item.interfaceDescription,requiredInterface:item.interfaceDescription,
   deviceUse:owned?'existing-dedicated':'dedicated-hardware',physicalFunction:item.interfaceKind==='command'?'actuation':'sensing',
   existingModel:owned?item.component:'',existingSourceIds:[...new Set(confirmed)],
   requirementIds:linked.length?[...new Set(linked)]:physical,necessity:item.projectWork,simplerAlternative:'An ordinary receiver does not supply this physical interface.'};
 });
 const baseline=comparisons[0]?.withoutNewHardware||{plan:'Keep the existing prompts and records.',physicalGapIds:physical,reason:'The required physical signal is missing.'};
 return {status:'research',routeOptions:[],baseline:'Collect only the physical inputs and outputs required for the requested interaction.',
  withoutNewHardware:{...baseline,physicalSource:needs.some(n=>n.existingModel)?'existing-dedicated':'missing'},
  assessment:requirements.map(row=>({requirementId:row.id,baselineContribution:row.acceptance,needIds:needs.filter(n=>n.requirementIds.includes(row.id)).map(n=>n.id)})),needs,note:''};
}
function componentFixture(item){
 const {kind,component,interfaceKind,interfaceDescription,projectWork,sourceUrl,interfaceQuote}=item;
 return {candidates:[{kind,component,modelId:component,interfaceKind,interfaceDescription,projectWork,sources:[{url:sourceUrl,quote:interfaceQuote}]}],
  reason:'Manufacturer interface evidence for the requested signal.'};
}
function discussionReview(route,requirements){
 const phone=route.comparison?.supportingItems?.find(i=>i.role==='existing-companion');
 const downstream=(route.capabilityHandoffs||[]).filter(h=>h.responsibility!=='physical-required');
 if(!phone&&!route.connectionPaths?.length&&!downstream.length)return routeReview(route.id,route.capability);
 const interfaceIds=[...(route.connectionPaths||[]),...downstream].flatMap(h=>h.requirementIds);
 const input=route.implementation;
 const ids=interfaceIds.length?[...new Set(interfaceIds)]:requirements.filter(r=>r.kind==='goal').map(r=>r.id);
 const transfers=[{direction:'to-terminal',requirementIds:ids,board:input.component,terminal:'用户已有手机',payload:'带时间的开门事件',
  requiredCapability:'通过局域网读取门磁上报的记录。',confirmation:'documented',components:[input.component]}];
 if(phone?.purpose.includes('测试指令')){
  const output=route.additionalInterfaces.find(i=>i.interfaceKind==='command');
  transfers.push({direction:'from-terminal',requirementIds:['pulse'],board:output.component,terminal:phone.name,payload:'测试振动指令',
   wirelessEvidenceRefs:['interface-'+([route.implementation,...route.additionalInterfaces].indexOf(output)+1)],requiredCapability:'接收局域网测试指令并驱动一次振动。',confirmation:'documented',components:[output.component]});
 }
 const pending=route.connectionPaths?.map(p=>p.acceptance)||[];
 return routeReview(route.id,route.capability,{platformRoles:terminalReview(transfers,
  pending.length?pending:['在目标手机上验证记录送达及相应操作。'],(route.connectionPaths||[]).map(p=>p.id))});
}
function scriptedInterview(...turns){
 const seen=[],reviews=[],calls=[];
 let index=0,requirements,parts=[];
 const send=async(_url,options)=>{
  const request=JSON.parse(options.body),stage=request.text.format.name;
  if(stage==='hardware_document_reading')return fixtureDocumentAnswer(request);
  calls.push(stage);
  const expected=turns[index];
  if(stage==='hardware_intake_quote_repair'){
   assert.ok(!request.tools?.length);
   return modelReply({references:[]});
  }
  if(stage===planStage){
   assert.equal(expected?.stage,routeStage);assert.ok(!request.tools?.length);
   const input=JSON.parse(request.input);requirements=input.requirements;parts=primaryNeeds(expected);
   const plan=baselineFixture(requirements,parts,expected.value.routes);
   if(expected.value.routes.length>1)plan.routeOptions=expected.value.routes.map(r=>({id:r.id,mechanism:r.capability,useImpact:r.useImpact,
    needIds:[r.implementation,...(r.additionalInterfaces||[])].map(item=>'need-'+(parts.findIndex(p=>p.component===item.component&&p.interfaceQuote===item.interfaceQuote)+1))}));
   return modelReply(plan);
  }
  if(stage===combinedStage){
   assert.equal(expected?.stage,routeStage);
   assert.equal(request.tool_choice,'required');
   const {needs}=JSON.parse(request.input);
   assert.ok(needs.length>1);
   const urls=expected.observed||[],events=[{type:'web_search_call',status:'completed',action:{
    type:'search',queries:[needs.map(n=>n.requiredInterface).join(' + ')],sources:urls.map(url=>({url}))}}];
   return modelReply({modelId:'',manufacturer:'',interfaces:[],reason:'本例资料分别记录开关或提示器，没有单一型号兼具所查的独立接口。'},events);
  }
  if(stage===componentStage||stage==='hardware_intake_component_from_evidence'){
   assert.equal(expected?.stage,routeStage);
   if(stage===componentStage){
    assert.equal(request.tool_choice,'required');
    assert.ok(request.tools.some(tool=>tool.type==='web_search'));
    assert.ok(request.include.includes('web_search_call.action.sources'));
   }
   else assert.ok(!request.tools?.length);
   const input=JSON.parse(request.input),id=input.need.id;
   const part=parts[Number(id.slice(5))-1];assert.ok(part,'unknown fixture interface '+id);
   const urls=(expected.observed||[]).filter(url=>url===part.sourceUrl||!parts.some(i=>i.sourceUrl===url));
   const events=stage!==componentStage||expected.observed===undefined?[]:[{type:'web_search_call',status:expected.searchStatus||'completed',action:{type:'search',sources:urls.map(url=>({type:'url',url}))}}];
   return modelReply(componentFixture(part),events,expected.annotations);
  }
  if(stage===reviewStage){
   assert.ok(!request.tools?.length);reviews.push(request);
   if(expected?.stage!==reviewStage){
    const {candidates,requirements}=JSON.parse(request.input);
    const checks=candidates.map(({route})=>discussionReview(route,requirements));
    return modelReply({checks});
   }
  }
  assert.equal(stage,expected?.stage,'unexpected stage or missing fixture');
  seen.push(stage);index++;expected.inspect?.(request);
  let value=expected.value;
  if(stage===clarifyStage&&value.routeReview==='reuse'&&!Object.hasOwn(value,'reuseComparisons'))
   value={...value,reuseComparisons:fixtureReuseComparisons(request.input,value)};
  if(stage===routeStage){
   assert.ok(!request.tools?.length);assert.equal(request.text.format.strict,true);
   value={...value,routes:value.routes.map(route=>({connectionPaths:[],capabilityHandoffs:[],...route,
    ...(!Object.hasOwn(route,'comparison')&&expected.authorComparison!==false?{comparison:fixtureComparison(route,requirements)}:{})}))};
  }
  return modelReply(value);
 };
 function resume(confirmed,routes){
  requirements=confirmed;parts=primaryNeeds({value:{routes}});
 }
 return {send,seen,reviews,calls,resume};
}
const askGoal={...goal,routeIds:[]};
const requirement=(id,kind,text,sourceIds,acceptance)=>({id,kind,text,sourceIds,acceptance});
const goalFor=(outcome,source='prompt')=>requirement('goal1','goal',outcome.description,[source],outcome.description);
const clarify=(outcome,fields={},inspect)=>({stage:clarifyStage,inspect,value:{outcome,
 requirements:outcome.status==='open'?[]:[goalFor(outcome)],supersededRequirements:[],unappliedAnswers:[],routeReview:'research',questions:[],...fields}});
const route=(id,name,capability,useImpact,url)=>{
 const [component,interfaceQuote]=documents.get(url);
 const interfaceKind=['https://vendor.example.com/portable','https://vendor.example.com/silent'].includes(url)?'command':'signal';
 return {id,name,capability,useImpact,sources:[{url}],implementation:{kind:'module',component,interfaceKind,
  interfaceDescription:interfaceQuote,sourceUrl:url,interfaceQuote,projectWork:'由本项目的控制器处理该接口数据，并按需求决定何时提示。'}};
};
const doorRoutes=[
 route('fixed','玄关提醒','在门边提示','人可以维持原有随身物品。','https://vendor.example.com/door'),
 route('portable','随身提醒','随使用者提示','使用者要随身带一件小物。','https://vendor.example.com/portable')
];
const linkedUse=(question=use,routeIds=['fixed','portable'])=>({...question,routeIds});
const search=(routes,questions=[],observed=routes.flatMap(row=>row.sources.map(s=>s.url)),inspect)=>({stage:routeStage,value:{status:'found',note:'',routes,questions,marketReferences:[]},observed,
 inspect});
async function blockedResearch(request,turn,settings=env){
 const first=clarify(stated(request.prompt));
 const script=scriptedInterview(first,turn);
 const res=await design(req({action:'discuss',...request}),settings,script.send),reply=await res.json();
 assert.ok(script.calls.includes(componentStage));
 assert.equal(script.calls.includes(routeStage),false,'a missing required interface must block assembly');
 assert.deepEqual(script.reviews,[]);assert.deepEqual(reply.intake?.routes||[],[]);
 return {status:res.status,reply,calls:script.calls};
}
async function interview(request,...turns){
 const model=scriptedInterview(...turns);
 const res=await response({action:'discuss',...request},model.send);
 assert.deepEqual(model.seen,turns.map(turn=>turn.stage));
 return {status:res.status,reply:await res.json(),reviews:model.reviews};
}
function assertAsk(reply,...questions){
 assert.equal(reply.decision,'ask');assert.equal(reply.question,questions[0].question);
 assert.deepEqual(reply.options,questions[0].options);
 assert.deepEqual(reply.questions,questions.map(visible));
 assert.deepEqual(reply.intake.pendingQuestions,questions.map(q=>({...q,routeIds:q.routeIds||[]})));
}
function assertReady(reply){
 for(const [key,value] of Object.entries(readyReply))assert.deepEqual(reply[key],value);
}
function assertIntake(reply,requirements,routes){
 assert.equal(reply.intake.version,1);
 assert.deepEqual(reply.intake.requirements,requirements);
 assert.deepEqual(reply.intake.routes.map(r=>[r.id,r.sources.map(s=>s.url)]),routes.map(r=>[r.id,r.sources.map(s=>s.url)]));
 for(const {id,implementation} of routes){
  const receipt=reply.intake.routes.find(r=>r.id===id).implementationEvidence;
  assert.equal(receipt.status,'project-hardware');assert.equal(receipt.sourceUrl,implementation.sourceUrl);
  assert.ok(receipt.sourceTitle.includes(implementation.component));assert.match(receipt.sourceSha256,/^[0-9a-f]{64}$/);
  assert.equal(receipt.interfaceQuote,implementation.interfaceQuote);assert.ok(receipt.quoteContext.includes(implementation.interfaceQuote));
  assert.ok(receipt.reviewReason.trim());
 }
}

test('an unresolved outcome exposes one everyday goal question before any research or route review',async()=>{
 const prompt='给我设计一个提醒装置。';
 const {text:guide}=await intakeGuide();
 const {status,reply}=await interview({prompt},clarify(open,{questions:[askGoal]},body=>{
  assert.equal(body.model,env.OPENAI_MODEL);assert.equal(body.store,false);
  assert.ok(body.instructions.includes(guide));assert.equal(body.text.format.strict,true);
  assert.equal(body.text.format.schema.properties.cadPlan,undefined);
  assert.ok(body.text.format.schema.required.includes('requirements'));
  assert.equal(body.text.format.schema.properties.outcome.properties.quote,undefined);
  assert.ok(!body.tools?.some(tool=>tool.type==='web_search'));
  assert.ok(JSON.stringify(body.input).includes(prompt));
 }));
 assert.equal(status,200);assertAsk(reply,goal);
});

test('too many suggested answers cannot hide an otherwise valid goal question or choose the goal',async()=>{
 const prompt='我希望在家里得到一点帮助。';
 const tooMany={...askGoal,options:['提醒','记录','提示别人','检查有没有变化']};
 const first=clarify(open,{questions:[tooMany]},body=>{
  assert.equal(body.text.format.schema.properties.questions.items.properties.options.maxItems,3);
 });
 for(const options of [goal.options,tooMany.options]){
  const repaired=clarify(open,{questions:[{...askGoal,options}]},body=>{
   assert.match(JSON.stringify(body.input),/questions\[0\]\.options/);
  });
  const {status,reply}=await interview({prompt},first,repaired);
  assert.equal(status,200);
  assertAsk(reply,{...askGoal,options:options===tooMany.options?[]:options});
  assert.deepEqual(reply.intake.requirements,[]);
  assert.deepEqual(reply.intake.routes,[]);
 }
});

test('a grounded outcome researches real routes once, hides the engineering fields of the question, and returns the brief',async()=>{
 const prompt='出门时提醒我带卡。',outcome=stated('出门时提醒我带卡');
 const q=linkedUse({topic:'use',question:'出门时你愿意随身多带一件小物吗？',options:['愿意','希望照常出门'],impact:'是否愿意随身携带决定提醒落在门边还是跟人走。'});
 const {status,reply}=await interview({prompt},clarify(outcome),search(doorRoutes,[q],undefined,request=>{
  assert.ok(JSON.stringify(request.input).includes(outcome.description));
 }));
 assert.equal(status,200);assertAsk(reply,q);assertIntake(reply,[goalFor(outcome)],doorRoutes);
});

test('the discussion and synchronous generation use separate total deadlines with stage-specific limits',async t=>{
 const timers=new WeakMap(),any=AbortSignal.any.bind(AbortSignal),now=Date.now();
 t.mock.method(Date,'now',()=>now);
 t.mock.method(AbortSignal,'timeout',ms=>{
  const signal=new AbortController().signal;timers.set(signal,[ms]);return signal;
 });
 t.mock.method(AbortSignal,'any',signals=>{
  const signal=any(signals);timers.set(signal,signals.flatMap(s=>timers.get(s)||[]));return signal;
 });
 const capture=(calls,send)=>(url,options)=>{
  calls.push({stage:JSON.parse(options.body).text.format.name,limits:timers.get(options.signal)});
  return send(url,options);
 };
 const minute=60_000,discussion=[],model=scriptedInterview(clarify(stated('开门时提醒带卡')),search([doorRoutes[0]]));
 const intake=await response({action:'discuss',prompt:'开门时提醒带卡。'},capture(discussion,model.send));
 assert.equal(intake.status,200);assertReady(await intake.json());
 assert.deepEqual(discussion,[{stage:clarifyStage,limits:[30*minute,8*minute]},
  {stage:planStage,limits:[30*minute,8*minute]},{stage:componentStage,limits:[30*minute,12*minute]},
  {stage:routeStage,limits:[30*minute,12*minute]},{stage:reviewStage,limits:[30*minute,8*minute]}]);
 const generation=[];
 const generated=await response({action:'generate',prompt:'制作桌面接触面。'},capture(generation,sendResult(base)));
 assert.equal(generated.status,200);assert.ok((await generated.json()).design);
 const designCall=generation.find(row=>row.stage==='hardware_design');
 assert.ok(designCall);assert.equal(designCall.limits[0],10*minute);
});

test('local discussion deadlines follow the selected relay effort through search and interface review',async t=>{
 const minute=60_000,now=Date.now(),allocated=[];
 t.mock.method(Date,'now',()=>now);
 t.mock.method(AbortSignal,'timeout',ms=>{allocated.push(ms);return new AbortController().signal;});
 const prompt='我想在前门打开时收到提醒。',outcome=stated(prompt),first=clarify(outcome).value;
 const route={...doorRoutes[0],comparison:fixtureComparison(doorRoutes[0],first.requirements),connectionPaths:[],capabilityHandoffs:[]};
 const solutions=search([route]).value;
 const review={checks:[routeReview(route.id,'触点信号让本项目能够读到开门事件。')]};
 const dir=await mkdtemp(join(tmpdir(),'formbench-research-effort-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const binary=join(dir,'mock-codex');
 await writeFile(binary,`#!${process.execPath}
const fs=require('node:fs'),args=process.argv,argument=name=>args[args.indexOf(name)+1];fs.readFileSync(0);
const schema=JSON.parse(fs.readFileSync(argument('--output-schema'),'utf8')).properties;
const searching=Object.hasOwn(schema,'candidates');
const reply=Object.hasOwn(schema,'routeReview')?${JSON.stringify(first)}:Object.hasOwn(schema,'assessment')?${JSON.stringify(baselineFixture(first.requirements,[route.implementation]))}:searching?${JSON.stringify(componentFixture(route.implementation))}:Object.hasOwn(schema,'routes')?${JSON.stringify(solutions)}:${JSON.stringify(review)};
fs.writeFileSync(argument('--output-last-message'),JSON.stringify(reply));
console.log(JSON.stringify({type:'thread.started',thread_id:'offline-timer-fixture'}));
if(searching)console.log(JSON.stringify({type:'item.completed',item:{type:'web_search',action:{type:'open_page',url:${JSON.stringify(route.implementation.sourceUrl)}}}}));
console.log(JSON.stringify({type:'turn.completed',usage:{}}));`,{mode:0o700});
 for(const [effort,total,baseline,searchLimit] of [['high',30,8,12],['max',80,20,25],['ultra',80,20,25]]){
  // Conflicting environment defaults deliberately exercise selection from the actual scoped relay.
  const defaults={...env,OPENAI_REASONING_EFFORT:'max',FORMBENCH_LOCAL_CODEX_EFFORT:effort==='high'?'max':'high'};
  const scoped=withLocalCodex(defaults,{binary,model:'fixture-model',effort});
  assert.deepEqual(discussionBudget(scoped),{total:total*minute,interview:8*minute,baseline:baseline*minute,search:searchLimit*minute,interfaceReview:8*minute});
  allocated.length=0;
  const res=await design(req({action:'discuss',prompt}),scoped,()=>assert.fail('unexpected API request'));
  const reply=await res.json();assert.equal(res.status,200,JSON.stringify(reply));assertReady(reply);
  // Short source-document I/O has its own deadline.
  assert.deepEqual(allocated.filter(ms=>ms>=minute),[total,8,baseline,searchLimit,searchLimit,8].map(value=>value*minute));
 }
});

test('automatic discussion handoff charges time already spent on the API against the local deadline',async t=>{
 const minute=60_000,clockStart=Date.now(),timers=[],model='gpt-6-luna';
 let now=clockStart;
 t.mock.method(Date,'now',()=>now);
 t.mock.method(AbortSignal,'timeout',ms=>{
  const controller=new AbortController();
  timers.push({deadline:now+ms,controller});return controller.signal;
 });
 const advance=minutes=>{
  now+=minutes*minute;
  for(const {deadline,controller} of timers)if(now>=deadline)controller.abort(new DOMException('test deadline','TimeoutError'));
 };
 const catalog=[{id:model,efforts:['high','max'],defaultEffort:'max'}];
 const config={...env,OPENAI_MODEL:model,FORMBENCH_LOCAL_CODEX_BIN:process.execPath,FORMBENCH_ALLOW_LOCAL_CODEX:'1',
  FORMBENCH_RUN_MODELS:{'openai-api':catalog,'local-codex':catalog}};
 for(const [effort,total] of [['max',80],['high',30]]){
  now=clockStart;timers.length=0;
  let attempts=0;
  const result=await routedDiscussion(req({action:'discuss',prompt:'测试本地路由',provider:'auto',model,effort}),config,{run:async(request,scoped)=>{
   const budget=discussionBudget(scoped);
   if(++attempts===1){
    assert.equal(budget.total,30*minute);assert.equal(timers[0].deadline,clockStart+30*minute);
    advance(7);
    return Response.json({actionRequired:'api-rate-limit'},{status:429});
   }
   assert.equal(budget.total,total*minute);
   if(total>30){advance(24);assert.equal(request.signal.aborted,false,'the original API deadline must not cancel the local stage');}
   advance(total-(now-clockStart)/minute-1);assert.equal(request.signal.aborted,false);
   advance(1);assert.equal(request.signal.aborted,true,'seven minutes spent on API should still count');
   return Response.json({expired:true},{status:504});
  }});
  assert.equal(attempts,2);assert.equal(result.status,504);
 }
});

test('a replay observer sees requirement, interface research and final review without altering results or exposing raw context',async t=>{
 const globalEvents=[],events=[];t.after(()=>setIntakeReplayObserver(undefined));
 setIntakeReplayObserver(event=>globalEvents.push(event));
 const openInterview=await interview({prompt:'提醒我。'},clarify(open,{questions:[askGoal]}));
 assert.equal(openInterview.status,200);assert.deepEqual(globalEvents.map(e=>e.stage),['normalized']);
 const outcome=stated('出门提醒带卡'),prompt='出门提醒带卡。PrivateTranscriptMarker',good=doorRoutes[0];
 const scoped={...env,OPENAI_API_KEY:'PrivateCredentialMarker',INTAKE_REPLAY_OBSERVER:event=>{
  events.push(structuredClone(event));
  if(event.stage==='normalized')event.requirements.length=0;
  if(event.stage==='baseline-plan')throw Error('observer offline');
  if(event.stage==='source-check')return Promise.reject(Error('asynchronous replay write failed'));
 }};
 const script=scriptedInterview(clarify(outcome),search([good]));
 const result=await design(req({action:'discuss',prompt}),scoped,script.send);
 const reply=await result.json();assert.equal(result.status,200,JSON.stringify(reply));assertReady(reply);assertIntake(reply,[goalFor(outcome)],[good]);
 assert.deepEqual(globalEvents.map(e=>e.stage),['normalized']);
 assert.deepEqual(events[0].requirements,[goalFor(outcome)]);assert.equal(events[0].routeReview,'research');
 assert.ok(events.some(e=>e.stage==='baseline-plan'));
 assert.ok(events.some(e=>e.stage==='interface-check'&&e.accepted.some(r=>r.routeId===good.id)));
 for(const marker of ['PrivateCredentialMarker','PrivateTranscriptMarker'])assert.ok(!JSON.stringify(events).includes(marker));
});

test('a direct or locally relayed discussion timeout offers a retry without claiming a saved result',async t=>{
 const prompt='提醒我出门带卡。',request=()=>req({action:'discuss',prompt});
 const direct=await design(request(),env,async()=>{throw new DOMException('test stage timed out','TimeoutError');});
 const dir=await mkdtemp(join(tmpdir(),'formbench-intake-timeout-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const binary=join(dir,'fake-codex');
 await writeFile(binary,'#!'+process.execPath+'\nprocess.stdin.resume();process.stdin.on("end",()=>{console.error("request timed out");process.exitCode=1});\n',{mode:0o700});
 const local=await design(request(),withLocalCodex(env,{binary,model:'fixture-model',effort:'max'}),()=>assert.fail('unexpected API call'));
 for(const res of [direct,local]){
  assert.equal(res.status,504);const body=await res.json();assert.equal(body.retryable,true);
  assert.match(body.error,/讨论/);assert.match(body.error,/超时/);assert.doesNotMatch(body.error,/已保存/);assert.equal(body.intake,undefined);
 }
});

function validateCandidate(row,requirements,observed,comparison=row.comparison){
 const sources=observed||row.sources.map(s=>s.url);
 const candidate={connectionPaths:[],capabilityHandoffs:[],...row,comparison};
 return validateRoutes([candidate],sources,{requireImplementation:true,requirements})[0];
}

function inputAndFeedback(primary,output){
 return {...doorRoutes[0],id:'haptic-door',name:'开门触觉提醒',capability:'在开门时触发振动提醒。',
  sources:[...new Set([primary.sourceUrl,output.sourceUrl])].map(url=>({url})),
  implementation:primary,additionalInterfaces:[output]};
}
const doorInput={...doorRoutes[0].implementation,interfaceDescription:'读取门开关触点信号。',projectWork:'在控制器检测门刚刚打开的时刻。'};
const hapticOutput={...doorRoutes[1].implementation,interfaceKind:'command',interfaceDescription:'驱动提醒的振动。',projectWork:'开门时向振动驱动器发脉冲。'};

test('fresh hardware routes distinguish an existing door contact, the simplest working baseline and a justified extra actuator',async()=>{
 const prompt='我已有 Field Input M42 门磁和能查看开门记录的手机，希望开门时手边另一台设备也能振动。',outcome=stated('在记录开门时间时给出手边的振动提示。');
 const requirements=[requirement('detect','goal','使用已有 Field Input M42 门磁记录开门事件。',['prompt'],'开门时记录时间。'),
  requirement('pulse','goal','在独立设备上振动。',['prompt'],'手边的装置在开门时振动一次。')];
 const plan=inputAndFeedback(doorInput,hapticOutput);
 const original={component:doorInput.component,origin:'available',requirementIds:['detect'],contribution:'提供已安装门磁的开合信号。'};
 const extra={component:hapticOutput.component,requirementIds:['pulse'],contribution:'把门磁触发转为手边独立装置的振动。'};
 const detect={requirementId:'detect',status:'covered',gapKind:'none',reason:'现有门磁和手机已可记录事件。'};
 const pulse={requirementId:'pulse',status:'gap',gapKind:'action',reason:'现有门磁和手机无法带动手边独立设备。'};
 const comparison={mechanism:'用门磁触点触发触觉执行器',withoutNewHardware:{plan:'保留已安装的门磁及手机记录。',physicalGapIds:['pulse'],reason:pulse.reason},
  baseline:'已有门磁上报开门记录，手机保留事件。',baselineComponents:[original],requirementChecks:[detect,pulse],additions:[extra]};
 const valid={...plan,comparison};
 const corrected=()=>search([valid]);
 const bad=[{...comparison,requirementChecks:[detect]},
  {...comparison,additions:[{...extra,component:'Unselected H90'}]},
  {...comparison,additions:[{...extra,requirementIds:['unknown']}]},
  {...comparison,additions:[{...extra,requirementIds:['detect']}]},
  {...comparison,requirementChecks:[detect,{...pulse,gapKind:'software',reason:'尚未编写提醒程序。'}]},
  {...comparison,requirementChecks:[detect,{...pulse,gapKind:'platform-access',reason:'手机尚未授权推送。'}]},
  {...comparison,withoutNewHardware:{...comparison.withoutNewHardware,physicalGapIds:[]}},
  {...comparison,additions:[]},
  {...comparison,baselineComponents:[original,{...extra,origin:'new'}]}];
 for(const comparison of [undefined,...bad])assert.throws(()=>validateCandidate(plan,requirements,undefined,comparison));
 const checked=await interview({prompt},clarify(outcome,{requirements}),corrected());
 assert.equal(checked.status,200);assertReady(checked.reply);assert.equal(checked.reviews.length,1);
 assert.deepEqual(JSON.parse(checked.reviews[0].input).candidates[0].route.comparison,comparison);
 const minimal={...comparison,baseline:'复用门磁与手机，仅新购一个振动器构成最简基线。',
  baselineComponents:[original,{...extra,origin:'new'}],requirementChecks:[detect,{...pulse,status:'covered',gapKind:'none',reason:'基线已经具备独立触觉输出。'}],additions:[]};
 const simple=await interview({prompt},clarify(outcome,{requirements}),search([{...plan,comparison:minimal}]));
 assert.equal(simple.status,200);assertReady(simple.reply);assert.deepEqual(simple.reply.intake.routes[0].comparison,minimal);
});

test('an overfilled baseline gets actionable per-item corrections and only its real door sensor and actuator need documentation',async()=>{
 const prompt='开门时让桌上的触觉装置振动，我已有手机，只用来接收和查看通知。装置用普通外置电源。';
 const outcome=stated(prompt),requirements=[goalFor(outcome)],hardware=inputAndFeedback(doorInput,hapticOutput);
 const power={name:'外置 USB 电源',role:'standard-power',purpose:'为门磁和执行器供电。',condition:'额定电压和电流满足模块要求。'};
 const phone={name:'用户已有手机',role:'existing-companion',purpose:'仅接收事件并显示通知。',condition:'用户允许消息送达。'};
 const comparison={...fixtureComparison(hardware,requirements),supportingItems:[power,phone]};
 const [sensor,motor]=comparison.baselineComponents,alias='Input M42';
 const malformed={...comparison,supportingItems:[],baselineComponents:[{...sensor,component:alias},motor,motor,
  {...sensor,component:power.name},{...sensor,component:phone.name}]};
 const good={...hardware,comparison},bad={...hardware,comparison:malformed};
 assert.throws(()=>validateCandidate(bad,requirements),error=>{
  for(const [index,name] of [[0,alias],[2,motor.component],[3,power.name],[4,phone.name]]){
   const section=error.message.split('baselineComponents['+index+']').at(1);
   assert.ok(section?.split('；')[0].includes(name),error.message);
  }
  assert.match(error.message,/重复/);assert.match(error.message,/遗漏[^；。]*Field Input M42/);return true;
 });
 const check=scriptedInterview(clarify(outcome),search([good],[],undefined,request=>{
  const schema=request.text.format.schema.properties.routes.items.properties.comparison;
  assert.ok(schema.required.includes('supportingItems'));
  assert.deepEqual(schema.properties.supportingItems.items.properties.role.enum.slice().sort(),
   ['standard-power','generic-control','generic-transport','existing-companion'].sort());
 }));
 const fetched=[],scoped={...env,INTAKE_SOURCE_FETCH:async url=>{fetched.push(url);return fetchIntakeDocument(url);}};
 const res=await design(req({action:'discuss',prompt}),scoped,check.send),reply=await res.json();
 assert.equal(res.status,200,JSON.stringify(reply));assertReady(reply);assert.equal(check.reviews.length,1);
 assert.deepEqual(check.calls,[clarifyStage,planStage,combinedStage,componentStage,componentStage,routeStage,reviewStage]);
 assert.deepEqual(fetched,[doorInput.sourceUrl,hapticOutput.sourceUrl]);
 const [candidate]=JSON.parse(check.reviews[0].input).candidates;
 assert.deepEqual(candidate.interfaces.map(i=>i.component),[sensor.component,motor.component]);
 assert.deepEqual(candidate.route.comparison.supportingItems,[power,phone]);
 const [accepted]=reply.intake.routes;
 assert.deepEqual(accepted.comparison,comparison);assertIntake(reply,requirements,[good]);
 const next=await readDesignRequest(req({action:'generate',prompt,intake:reply.intake}),scoped);
 assert.deepEqual(next.intake.routes[0].comparison.supportingItems,[power,phone]);
});

test('a receiving phone cannot cover the missing physical input even when the haptic output has a verified source',async()=>{
 const prompt='自动感知门打开时让桌面装置振动，手机上可以查看记录或发出测试指令。';
 const outcome=stated(prompt),requirements=[requirement('detect','goal','自动感知开门。',['prompt'],'门打开时输出触点信号。'),
  requirement('pulse','goal','触点信号触发振动。',['prompt'],'开门后桌面装置振动。')];
 const hardware=inputAndFeedback(doorInput,hapticOutput),sourceOnly={...hardware,implementation:hapticOutput,additionalInterfaces:[],sources:[{url:hapticOutput.sourceUrl}]};
 const phone={name:'已有手机',role:'existing-companion',purpose:'显示开门通知和发送测试指令。',condition:'手机可与装置连接。'};
 const partial={...fixtureComparison(sourceOnly,requirements),supportingItems:[phone]};
 partial.baselineComponents[0].requirementIds=['pulse'];
 const gap={...partial,requirementChecks:partial.requirementChecks.map(r=>r.requirementId==='detect'?{...r,status:'gap',gapKind:'sensing',reason:'没有门磁输入。'}:r)};
 const repaired={...hardware,comparison:{...fixtureComparison(hardware,requirements),supportingItems:[phone]}};
 assert.throws(()=>validateCandidate({...sourceOnly,comparison:gap},requirements),/detect/);
 const disguised={...sourceOnly,comparison:{...partial,supportingItems:[{...phone,purpose:'接收指令并自行侦测房门移动。'}]}};
 const reason='手机是通用接收和控制端，没有证实可采集门的开合；只有振动输出，缺少实际接触输入。';
 const reject={stage:reviewStage,value:{checks:[routeReview(disguised.id,reason,{verdict:'unsupported'})]},inspect:request=>{
  assert.match(request.instructions,/通用终端的本机传感.{0,100}修正比较/);
  assert.ok(request.instructions.includes(terminalProcessingInstructions));
  const [candidate]=JSON.parse(request.input).candidates;
  assert.deepEqual(candidate.interfaces.map(i=>i.component),[hapticOutput.component]);
  assert.equal(candidate.route.comparison.supportingItems[0].name,phone.name);
 }};
 const rejected=await interview({prompt},clarify(outcome,{requirements}),search([disguised]),reject);
 assert.equal(rejected.reply.decision,'unresolved');assert.ok(rejected.reply.intake.rejectedRoutes.some(r=>r.reason===reason));
 const corrected=await interview({prompt},clarify(outcome,{requirements}),search([repaired]));
 assert.equal(corrected.status,200);assertReady(corrected.reply);assertIntake(corrected.reply,requirements,[repaired]);
 assert.deepEqual(corrected.reply.intake.routes[0].comparison.supportingItems,[phone]);
});

test('deferring software and platform gaps requires a handoff for the actual requirement without adding hardware or a third-party dependency',async()=>{
 const contact=doorRoutes[0],signalId='contact',deferredId='phone-result';
 for(const [gapKind,responsibility,expectedOutput,prerequisite,acceptance] of [
  ['software','downstream-software','当天的开门时间线','项目稍后编写本地时间线。','本次开门的时间出现在当天图表上。'],
  ['platform-access','platform-access','手机锁屏通知','用户稍后在手机授权系统通知。','授权后，锁屏时能收到对应的开门消息。']
 ]){
  const prompt='我已有能记录开门事件的 Field Input M42 门磁，希望增加'+expectedOutput+'。',outcome=stated(prompt);
  const requirements=[requirement(signalId,'goal','复用已有 Field Input M42 门磁记录开门。',['prompt'],'开门产生一条时间戳。'),
   requirement(deferredId,'goal',expectedOutput,['prompt'],acceptance)];
  const comparison={mechanism:'门磁触点记录事件',withoutNewHardware:{plan:'复用已有门磁和手机。',physicalGapIds:[],reason:'门磁已能提供开门事件。'},
   baseline:'继续用手头的门磁记录开门。',baselineComponents:[{component:contact.implementation.component,origin:'available',requirementIds:[signalId],contribution:'提供开门时间戳。'}],
   requirementChecks:[{requirementId:signalId,status:'covered',gapKind:'none',reason:'现有门磁已提供事件。'},
    {requirementId:deferredId,status:'gap',gapKind,reason:prerequisite}],additions:[]};
  const handoff={requirementIds:[deferredId],hardwareInput:'门磁开门时间戳',expectedOutput,responsibility,prerequisite,acceptance,sourceUrls:[]};
  const valid={...contact,comparison,softwareDependencies:[],connectionPaths:[],capabilityHandoffs:[handoff]};
  for(const incomplete of [[],[{...handoff,requirementIds:[signalId]}]]){
   assert.throws(()=>validateCandidate({...valid,capabilityHandoffs:incomplete},requirements),error=>
    error.message.includes(deferredId)&&error.message.includes(responsibility));
   const result=await interview({prompt},clarify(outcome,{requirements}),search([valid]));
   assert.equal(result.status,200);assertReady(result.reply);assert.equal(result.reviews.length,1);
   const [saved]=result.reply.intake.routes;
   assert.deepEqual(saved.capabilityHandoffs,[handoff]);assert.deepEqual(saved.comparison,comparison);
   assert.deepEqual(saved.softwareDependencies??[],[]);
  }
 }
});

test('a different part number using the same physical mechanism cannot be presented as an independent alternative',async()=>{
 const prompt='在我出门时从门磁得到开门信号。',outcome=stated(prompt),requirements=[goalFor(outcome)];
 const other=route('substitute','可替换门磁','采集干接点开合状态','使用时仍照常开门。','https://vendor.example.com/door-alt');
 const mechanism='门磁干接点检测开合';
 const bind=(r,m)=>({...r,comparison:{...fixtureComparison(r,requirements),mechanism:m}});
 const first=bind(doorRoutes[0],mechanism),replacement=bind(other,mechanism);
 const same=await interview({prompt},clarify(outcome,{requirements}),search([first,replacement]));
 assert.equal(same.status,200);assertReady(same.reply);
 assert.deepEqual(same.reply.intake.routes.map(r=>r.id),[first.id]);
 assert.ok(same.reply.intake.rejectedRoutes.some(r=>r.routeId===replacement.id&&r.stage==='architecture'));
 const reworded=bind(other,'利用磁铁靠近或移开读取开关触点');
 const duplicateReview={stage:reviewStage,value:{checks:[
  routeReview(first.id,'原厂公开了触点信号。'),
  routeReview(other.id,'实质上均依赖相同的磁性干接点，只是型号不同。',{sameMechanismAs:first.id})]}};
 const semantic=await interview({prompt},clarify(outcome,{requirements}),search([first,reworded]),duplicateReview);
 assert.equal(semantic.status,200);assertReady(semantic.reply);assert.deepEqual(semantic.reply.intake.routes.map(r=>r.id),[first.id]);
 assert.ok(semantic.reply.intake.rejectedRoutes.some(r=>r.routeId===reworded.id&&r.stage==='architecture'));
});

test('a composite route presents each independently sourced signal and actuator to review, including distinct interfaces on one module',async()=>{
 const prompt='开门时用振动来提醒我。',outcome=stated(prompt),url='https://vendor.example.com/dual';
 const [component,inputQuote,outputQuote]=documents.get(url);
 const sameInput={...doorInput,component,sourceUrl:url,interfaceQuote:inputQuote};
 const sameOutput={...hapticOutput,component,sourceUrl:url,interfaceQuote:outputQuote};
 for(const [primary,additional] of [[doorInput,hapticOutput],[sameInput,sameOutput]]){
  const plan=inputAndFeedback(primary,additional);
  const r=await interview({prompt},clarify(outcome),search([plan]));
  assert.equal(r.status,200);assertReady(r.reply);assertIntake(r.reply,[goalFor(outcome)],[plan]);
  assert.equal(r.reviews.length,1);
  const [candidate]=JSON.parse(r.reviews[0].input).candidates;
  assert.deepEqual(candidate.interfaces.map(row=>[row.component,row.interfaceDescription,row.sourceUrl,row.document.quote]),
   [primary,additional].map(row=>[row.component,row.interfaceDescription,row.sourceUrl,row.interfaceQuote]));
  for(const row of candidate.interfaces){assert.ok(row.document.title.includes(row.component));assert.ok(row.document.context.includes(row.document.quote));}
  const saved=r.reply.intake.routes[0];assert.deepEqual(saved.additionalInterfaces,[additional]);
  const receipts=saved.implementationEvidence.additionalInterfaces;assert.equal(receipts.length,1);
  const doc=await fetchIntakeDocument(additional.sourceUrl),sha=createHash('sha256').update(doc.bytes).digest('hex');
  assert.equal(receipts[0].component,additional.component);assert.equal(receipts[0].sourceUrl,additional.sourceUrl);
  assert.equal(receipts[0].interfaceQuote,additional.interfaceQuote);assert.equal(receipts[0].sourceSha256,sha);
 }
});

test('a door alarm carries chart and notification acceptance to engineering while verifying only the physical input and actuator as hardware',async()=>{
 const prompt='开门时让设备振动，在手机上显示每天开门的时间线，并推送开门通知。',outcome=stated(prompt);
 const softwareDependencies=[{type:'project-software',name:'Event Timeline',role:'自写手机时间线显示',sourceUrl:'',
  acceptance:'实际开门后，手机时间线上出现与该次开门时间对应的标记。'},
 {type:'external-service',name:'Mobile Notify',role:'手机推送',sourceUrl:'https://ui.example.com/notifications',
  acceptance:'用户退出时间线后再次开门，手机收到一条与此次开门对应的通知。'}];
 const hardware=inputAndFeedback(doorInput,hapticOutput),dependency=softwareDependencies[1];
 const connectionPaths=[{id:'phone-alert',requirementIds:['goal1'],from:'门磁控制器',to:'现有手机',medium:'hybrid',transport:'局域网事件及推送服务',
  targetStatus:'unknown',targetModel:'',permissions:['用户允许本机网络访问和通知权限。'],sourceUrls:[dependency.sourceUrl],acceptance:dependency.acceptance}];
 const capabilityHandoffs=[{requirementIds:['goal1'],hardwareInput:'开门时间戳',expectedOutput:'手机时间线',responsibility:'downstream-software',
  prerequisite:'本项目编写按日期整理时间戳的界面。',acceptance:softwareDependencies[0].acceptance,sourceUrls:[]},
 {requirementIds:['goal1'],hardwareInput:'开门事件',expectedOutput:'目标手机推送通知',responsibility:'platform-access',
  prerequisite:'确认手机系统支持所选服务并授权通知。',acceptance:dependency.acceptance,sourceUrls:[dependency.sourceUrl]}];
 const plan={...hardware,softwareDependencies,connectionPaths,capabilityHandoffs};
 const observed=[...hardware.sources.map(s=>s.url),dependency.sourceUrl];
 const fetched=[],scoped={...env,INTAKE_SOURCE_FETCH:async url=>{fetched.push(url);return fetchIntakeDocument(url);}};
 const check=scriptedInterview(clarify(outcome),search([plan],[],observed,request=>{
  assert.ok(request.text.format.schema.properties.routes.items.required.includes('softwareDependencies'));
 }));
 const res=await design(req({action:'discuss',prompt}),scoped,check.send);
 assert.equal(res.status,200);const reply=await res.json();assertReady(reply);assertIntake(reply,[goalFor(outcome)],[plan]);
 assert.deepEqual(new Set(fetched),new Set([doorInput.sourceUrl,hapticOutput.sourceUrl]));
 const [candidate]=JSON.parse(check.reviews[0].input).candidates;
 assert.deepEqual(candidate.route.softwareDependencies,softwareDependencies);assert.deepEqual(candidate.route.capabilityHandoffs,capabilityHandoffs);
 assert.deepEqual(candidate.route.connectionPaths,connectionPaths);
 assert.deepEqual(candidate.interfaces.map(row=>row.sourceUrl),[doorInput.sourceUrl,hapticOutput.sourceUrl]);
 const generation=await readDesignRequest(req({action:'generate',prompt,intake:reply.intake}),scoped);
 assert.deepEqual(selectionUserContext(generation).intake.routes[0].softwareDependencies,softwareDependencies);
 assert.equal(generation.intake.routes[0].implementationEvidence.additionalInterfaces.length,1);

 const unobserved={...plan,softwareDependencies:[softwareDependencies[0],{...softwareDependencies[1],sourceUrl:'https://never-observed.example.com/push'}]};
 const noAcceptance={...plan,softwareDependencies:[{...softwareDependencies[0],acceptance:''}]};
 const undocumentedService={...plan,softwareDependencies:[{...dependency,sourceUrl:''}]};
 for(const invalid of [unobserved,noAcceptance,undocumentedService]){
  assert.throws(()=>validateCandidate(invalid,[goalFor(outcome)],observed,fixtureComparison(invalid,[goalFor(outcome)])));
 }
 const softwareOnly={...plan,additionalInterfaces:[]};delete softwareOnly.implementation;
 const softwareAsActuator={...hapticOutput,kind:'software',interfaceKind:'software-delivery',component:'Mobile Notify',sourceUrl:dependency.sourceUrl};
 for(const candidate of [softwareOnly,{...plan,additionalInterfaces:[softwareAsActuator]}])
  assert.throws(()=>validateCandidate(candidate,[goalFor(outcome)],observed,fixtureComparison(plan,[goalFor(outcome)])));
});

test('a missing actuator quote blocks assembly and preserves the independently verified contact',async()=>{
 const prompt='开门以后要振动提醒。',plan=inputAndFeedback(doorInput,hapticOutput);
 const badOutput={...hapticOutput,interfaceQuote:'Write to the undocumented turbo mode control register.'};
 const broken=inputAndFeedback(doorInput,badOutput);
 const blocked=await blockedResearch({prompt},search([broken]));
 assert.equal(blocked.reply.decision,'unresolved');
 const units=blocked.reply.intake.componentResearch.units;
 assert.equal(units.length,2);
 assert.equal(units[0].status,'verified');assert.equal(units[0].sourceUrl,doorInput.sourceUrl);
 assert.equal(units[1].status,'unresolved');assert.ok(units[1].observedUrls.includes(badOutput.sourceUrl));assert.ok(units[1].reason);
 const repaired=await interview({prompt},clarify(stated(prompt)),search([plan]));
 assertReady(repaired.reply);assert.equal(repaired.reviews.length,1);assert.deepEqual(repaired.reply.intake.routes[0].additionalInterfaces,[hapticOutput]);
});

test('signed work preserves a spent quote repair and an older unspent checkpoint can reuse the saved document',async()=>{
 const prompt='抽屉开时振动。',requirements=[goalFor(stated(prompt))],correct=inputAndFeedback(doorInput,hapticOutput);
 const badOutput={...hapticOutput,interfaceQuote:'Write to the undocumented turbo control register.'};
 const previous=await blockedResearch({prompt},search([inputAndFeedback(doorInput,badOutput)]));
 assert.equal(previous.reply.decision,'unresolved');
 const checkpoint=previous.reply.intake;
 assert.equal(checkpoint.componentResearch.units[1].quoteRepair.started,true);
 const spent=scriptedInterview(),unresolved=await design(req({action:'discuss',prompt,intake:checkpoint}),env,spent.send);
 assert.equal((await unresolved.json()).decision,'unresolved');assert.deepEqual(spent.calls,[]);
 const oldRecord=structuredClone(checkpoint);
 delete oldRecord.componentResearch.units[1].quoteRepair;
 const legacy=await signIntake(oldRecord,{prompt,history:[]},'unresolved',env);
 const script=scriptedInterview(search([correct]));script.resume(requirements,[correct]);
 const reads=[],scoped={...env,INTAKE_SOURCE_FETCH:async url=>{reads.push(url);return fetchIntakeDocument(url);}};
 const result=await design(req({action:'discuss',prompt,intake:legacy}),scoped,script.send),reply=await result.json();
 assert.equal(result.status,200,JSON.stringify(reply));assertReady(reply);assertIntake(reply,requirements,[correct]);
 assert.deepEqual(script.calls,['hardware_intake_component_from_evidence',routeStage,reviewStage]);
 assert.deepEqual(new Set(reads),new Set([hapticOutput.sourceUrl]));
 assert.deepEqual(reply.intake.recordChanges,{added:[],updated:[],removed:[],sourceIds:[]});
});

test('a combined label absent from a source cannot be turned into independently verified modules',async()=>{
 const prompt='开门时振动提醒。',outcome=stated(prompt),plan=inputAndFeedback(doorInput,hapticOutput);
 const label=doorInput.component+' + '+hapticOutput.component;
 const composite={...plan,implementation:{...doorInput,component:label},additionalInterfaces:[]};
 const result=await blockedResearch({prompt},search([composite]));
 assert.equal(result.reply.decision,'unresolved');
 assert.equal(result.reply.intake.componentResearch.units[0].status,'unresolved');
 const separated=await interview({prompt},clarify(outcome),search([plan]));
 assertReady(separated.reply);
 assert.deepEqual(JSON.parse(separated.reviews[0].input).candidates[0].interfaces.map(i=>i.component),[doorInput.component,hapticOutput.component]);
});

test('one documented interface module can support a ready decision after one independent route review',async()=>{
 const prompt='我开玄关门时亮灯，提醒我带卡。',outcome=stated('我开玄关门时亮灯，提醒我带卡');
 const requirements=[goalFor(outcome),requirement('fact1','fact','卡放在门边。',['turn:1'],'卡位于门边。')];
 const conversation=[{role:'assistant',text:'你平常把卡放在哪里？',topic:'use'},{role:'user',text:'卡放在门边。'}];
 const {status,reply,reviews}=await interview({prompt,conversation},clarify(outcome,{requirements}),search([doorRoutes[0]]));
 assert.equal(status,200);assertReady(reply);assertIntake(reply,requirements,[doorRoutes[0]]);assert.equal(reviews.length,1);
 // An older signed comparison can have no supportingItems field at all.
 const original=structuredClone(reply.intake);delete original.routes[0].comparison.supportingItems;
 const ctx=await readDesignRequest(req({action:'discuss',prompt,conversation}),env);
 const legacy=await signIntake(original,ctx,'ready',env);
 const resumed=await readDesignRequest(req({action:'generate',prompt,conversation,intake:legacy}),env);
 assert.deepEqual(resumed.intake,legacy);
});

test('a habit preference rechecks both routes using existing evidence, while delegating the choice keeps both',async()=>{
 const prompt='上班出门时提醒我带门禁卡。',outcome=stated('出门时提醒我带门禁卡');
 const conversation=[{role:'assistant',topic:'use',text:'你出门穿鞋的地方平时是什么样的？'},
 {role:'user',text:'我和室友共用玄关，鞋柜上还有一块空位。'}];
 const requirements=[goalFor(outcome),requirement('space','fact','鞋柜上有空位。',['turn:1'],'现场有一块可用空间。')];
 const q=linkedUse({topic:'use',question:'你愿意为了拿卡改变现在出门的习惯吗？',options:['愿意多带一件小物','照常出门'],impact:'能否增加随身物品会影响提醒方式。'});
 const {status,reply}=await interview({prompt,conversation},clarify(outcome,{requirements}),search(doorRoutes,[q]));
 assert.equal(status,200);assertAsk(reply,q);assertIntake(reply,requirements,doorRoutes);
 for(const answer of [{text:'我希望照常出门。',kind:'preference'},{text:'这个选择由 AI 决定。',kind:'delegated',delegated:true}]){
  const answered=[...conversation,{role:'assistant',topic:'use',text:q.question},{role:'user',text:answer.text,...(answer.delegated?{delegated:true}:{})}];
  const revised=[...requirements,requirement('habit',answer.kind,answer.text,['turn:3'],answer.text)];
  const followup=clarify(outcome,{requirements:revised,routeReview:'reuse'});
  const review={stage:reviewStage,value:{checks:[
   routeReview(doorRoutes[0].id,'门边提示允许照常出门。'),
   routeReview(doorRoutes[1].id,'随身佩带仍然能够发出提醒。',{userOutcome:{status:'misaligned',
    reason:'用户希望照常出门，随身路线却要额外携带一个设备。',pendingChecks:[]}})]}};
  const needsReview=answer.kind==='preference';
  const result=await interview({prompt,conversation:answered,intake:reply.intake},followup,...(needsReview?[review]:[]));
  assert.equal(result.status,200);assertReady(result.reply);assertIntake(result.reply,revised,needsReview?[doorRoutes[0]]:doorRoutes);
  assert.equal(result.reviews.length,needsReview?1:0);
  assert.ok(result.reply.intake.routes.every(route=>route.comparison.requirementChecks.some(check=>check.requirementId==='habit')));
  if(answer.kind==='preference'){
   const stale=clarify(outcome,{requirements:revised,routeReview:'reuse',reuseComparisons:[]});
   const refreshed=await interview({prompt,conversation:answered,intake:reply.intake},stale,search(doorRoutes));
   assert.equal(refreshed.status,200);assertReady(refreshed.reply);assert.equal(refreshed.reviews.length,1);
  }
 }
});

test('the independent review can ask about a single viable route and resolve it from the answer without new research',async()=>{
 const prompt='离开时提醒我带钥匙。',outcome=stated(prompt),route=doorRoutes[0];
 const question=linkedUse({topic:'use',question:'离开时，你每次都会经过放钥匙的那个门口吗？',
  options:['都会经过','有时会从别的门出去'],impact:'门口固定提示只会在经过该门时出现。'},[route.id]);
 const check=routeReview(route.id,'触点提供可读取的开门事件。',{userOutcome:{status:'needs-choice',
  reason:'还不清楚固定提示是否覆盖平时的出门路径。',pendingChecks:['确认平时是否经过此门。']}});
 const first=await interview({prompt},clarify(outcome),search([route],[]),
  {stage:reviewStage,value:{checks:[{...check,question}]}});
 assert.equal(first.status,200);assertAsk(first.reply,question);
 const [candidate]=first.reply.intake.routes;
 assert.equal(candidate.routeReview.userOutcome.status,'needs-choice');
 const answer='我每次离开时都会经过那扇门。';
 const conversation=[{role:'assistant',topic:'use',text:question.question},{role:'user',text:answer}];
 const requirements=[goalFor(outcome),requirement('door-path','fact',answer,['turn:1'],'固定提示覆盖其出门路径。')];
 const model=scriptedInterview(clarify(outcome,{requirements,routeReview:'reuse'}),
  {stage:reviewStage,value:{checks:[routeReview(route.id,'经过已确认的门口时可触发固定提醒。')]},
   inspect:body=>{assert.ok(!body.tools?.length);assert.deepEqual(JSON.parse(body.input).requirements,requirements);}});
 const res=await design(req({action:'discuss',prompt,conversation,intake:first.reply.intake}),
  {...env,INTAKE_SOURCE_FETCH:async()=>assert.fail('a signed interface must be reused rather than downloaded')},model.send);
 const next=await res.json();assert.equal(res.status,200,JSON.stringify(next));assertReady(next);
 assert.deepEqual(model.calls,[clarifyStage,reviewStage]);assert.deepEqual(next.intake.pendingQuestions,[]);
 const [selected]=next.intake.routes;
 assert.equal(selected.routeReview.userOutcome.status,'aligned');
 assert.equal(selected.implementationEvidence.sourceSha256,candidate.implementationEvidence.sourceSha256);
 assert.deepEqual(next.intake.requirements,requirements);
});

test('signed intake records preserve omitted facts and require a new user source for additions, updates and withdrawals',async()=>{
 const prompt='我需要出门带卡提醒。卡放在鞋柜上的托盘里，玄关有插座。';
 const outcome=stated('出门时提醒使用者带卡'),g=goalFor(outcome);
 const location=requirement('card-location','fact','卡放在鞋柜托盘。',['prompt'],'在鞋柜托盘取卡。');
 const outlet=requirement('power','fact','玄关有插座。',['prompt'],'玄关现场有插座。');
 const lightingQuestion=linkedUse({topic:'use',question:'你出门时玄关一般有多亮？',options:[],impact:'能否看清提示会影响提醒方式。'});
 const first=await interview({prompt},clarify(outcome,{requirements:[g,location,outlet]}),search(doorRoutes,[lightingQuestion]));
 assert.equal(first.status,200);assert.match(first.reply.intake.receipt,/^[0-9a-f]{64}$/);
 assert.deepEqual(first.reply.intake.recordChanges,{added:['goal1','card-location','power'],updated:[],removed:[],sourceIds:['prompt']});

 const conversation=[{role:'assistant',topic:'use',text:lightingQuestion.question},{role:'user',text:'我出门时玄关很暗。'}];
 const lighting=requirement('lighting','fact','出门时玄关较暗。',['turn:1'],'在低照度的玄关使用。');
 const wrongOutlet={...outlet,text:'玄关没有插座。'};
 const correctedQuestion=linkedUse({topic:'use',question:'平时有人会把卡挪到别处吗？',options:[],impact:'提醒是否能依赖固定放置地点。'});
 const second=await interview({prompt,conversation,intake:first.reply.intake},clarify(outcome,{routeReview:'reuse',
  requirements:[wrongOutlet,lighting],questions:[correctedQuestion]}));
 assert.equal(second.status,200);assertAsk(second.reply,correctedQuestion);
 assertIntake(second.reply,[g,location,outlet,lighting],doorRoutes);
 assert.deepEqual(second.reply.intake.recordChanges,{added:['lighting'],updated:[],removed:[],sourceIds:['turn:1']});

 const history=[...conversation,{role:'assistant',topic:'use',text:correctedQuestion.question},
  {role:'user',text:'我现在只把卡放进门边抽屉。另外，之前提的插座其实在隔壁，请删掉这条。'}];
 const updated={...location,text:'卡现放在门边抽屉。',acceptance:'从门边抽屉取卡。',sourceIds:['turn:3']};
 const latest={prompt,conversation:history,intake:second.reply.intake};
 const withdraw=source=>clarify(outcome,{routeReview:'reuse',requirements:[updated],supersededRequirements:[{id:'power',sourceIds:[source]}]});
 const stale=withdraw('prompt');
 assert.equal((await interview(latest,stale,stale)).status,502,'the old power statement cannot authorize its own withdrawal');
 const third=await interview(latest,withdraw('turn:3'));
 assert.equal(third.status,200);assertReady(third.reply);assertIntake(third.reply,[g,updated,lighting],doorRoutes);
 assert.deepEqual(third.reply.intake.recordChanges,{added:[],updated:['card-location'],removed:['power'],sourceIds:['turn:3']});
});

test('native search evidence is scoped to each researched need and only verified interfaces reach assembly',async()=>{
 const prompt='出门时提醒我带卡。',rows=[doorRoutes[0]];
 for(const bad of [search(rows,[],[]),{...search(rows),observed:undefined},search(rows,[],['https://unrelated.example/manual'])]){
  const result=await blockedResearch({prompt},bad);
  assert.notEqual(result.reply.decision,'ready');
 }
});

test('a question referring to an unknown route is corrected on its own without repeating hardware research',async()=>{
 const prompt='出门时提醒带卡。',outcome=stated(prompt),bad=linkedUse(use,['invented-route']),good=linkedUse();
 const questions='hardware_intake_questions';
 const corrected={stage:questions,value:{questions:[good]},inspect:body=>{
  assert.ok(!body.tools?.length);const input=JSON.parse(body.input);
  assert.deepEqual(input.previousQuestions,[bad]);assert.deepEqual(input.routes.map(row=>row.id),good.routeIds);
 }};
 const script=scriptedInterview(clarify(outcome),search(doorRoutes,[bad]),corrected);
 const result=await response({action:'discuss',prompt},script.send),reply=await result.json();
 assert.equal(result.status,200);assertAsk(reply,good);
 assert.deepEqual(script.calls,[clarifyStage,planStage,componentStage,componentStage,routeStage,reviewStage,questions]);
});

test('a second overflow in a route question keeps the verified hardware and asks for a free-text answer',async()=>{
 const prompt='出门时提醒带卡。',outcome=stated(prompt);
 const q=linkedUse({...use,options:['玄关','卧室','车库','花园']});
 const corrected={stage:'hardware_intake_questions',value:{questions:[q]},inspect:body=>{
  assert.match(JSON.parse(body.input).feedback,/questions\[0\]\.options/);
 }};
 const result=await interview({prompt},clarify(outcome),search(doorRoutes,[q]),corrected);
 assert.equal(result.status,200);assertAsk(result.reply,{...q,options:[]});
 assertIntake(result.reply,[goalFor(outcome)],doorRoutes);
});

test('an unverified optional mechanism does not block an independently verified route',async()=>{
 const prompt='出门时记得带卡。',outcome=stated(prompt),good=doorRoutes[0],other=doorRoutes[1];
 const result=await interview({prompt},clarify(outcome),search([good,other],[],[good.implementation.sourceUrl]));
 assert.equal(result.status,200);assertReady(result.reply);assertIntake(result.reply,[goalFor(outcome)],[good]);
 const {units}=result.reply.intake.componentResearch;
 assert.deepEqual(units.map(u=>u.status),['verified','unresolved']);
 assert.ok(result.reply.intake.rejectedRoutes.some(r=>r.reason&&r.stage==='interface-source'));
});

test('malformed candidate and unobserved route sources do not pass structural validation',()=>{
 const good=doorRoutes[0],other=doorRoutes[1],requirements=[goalFor(stated('出门时提醒带卡。'))];
 const observed=[good.implementation.sourceUrl],validate=row=>validateCandidate(row,requirements,observed,fixtureComparison(row,requirements));
 assert.equal(validate(good).id,good.id);
 for(const bad of [other,{...other,sources:{url:'https://unused.example.com/manual'}},{...good,sources:null},{...good,id:''}])
  assert.throws(()=>validate(bad),error=>!/(Cannot read|is not a function|TypeError)/.test(error.message));
 assert.throws(()=>validateRoutes([good,{...other,id:good.id}],[...observed,other.implementation.sourceUrl]),/唯一/);
});

test('finished-product interfaces, finished results and unverified interface quotes cannot be accepted',async()=>{
 const prompt='想在打开玄关门时提醒带卡。';
 const product=route('kit','提醒设备及手机应用','同步门边提醒结果','需安装配套应用。','https://vendor.example.com/retail');
 for(const implementation of [{...product.implementation,kind:'finished-product'},{...product.implementation,interfaceKind:'finished-result'},
  {...doorInput,interfaceQuote:'Trace the undocumented secondary output channel.'}]){
  const result=await blockedResearch({prompt},search([{...product,sources:[{url:implementation.sourceUrl}],implementation}]));
  assert.notEqual(result.reply.decision,'ready');
 }
});

test('a retail product mislabeled as a module can have genuine evidence and still fail independent review',async()=>{
 const prompt='我开门时提醒我带卡。',outcome=stated(prompt);
 const kit=route('kit','到家提醒套装','同步厂商报告','需在厂商应用里查看报告。','https://vendor.example.com/retail');
 const reason='同步的是设备已生成的报告，项目没有可用的底层信号。';
 const reject={stage:reviewStage,value:{checks:[routeReview('kit',reason,{verdict:'finished-product'})]},inspect:request=>{
  assert.ok(JSON.stringify(request.input).includes(kit.implementation.interfaceQuote));assert.ok(!request.tools?.length);
 }};
 const rejected=await interview({prompt},clarify(outcome),search([kit],[linkedUse(use,['kit'])]),reject);
 assert.equal(rejected.reply.decision,'unresolved');assert.deepEqual(rejected.reply.intake.routes,[]);
 assert.ok(rejected.reply.intake.rejectedRoutes.some(row=>row.routeId===kit.id&&row.stage==='target-fit'&&row.reason===reason));
 assert.ok(rejected.reply.intake.researchSources.some(row=>row.url===kit.implementation.sourceUrl));
});

test('retrying a signed unresolved turn covers all original requirements and preserves evidence ownership',async()=>{
 const prompt='我想知道门何时打开，也想用振动提醒自己带卡。',outcome=stated('检测门开并振动提醒带卡。');
 const requirements=[requirement('door','goal','检测门是否打开。',['prompt'],'能识别开门事件。'),
  requirement('reminder','goal','用振动提醒带卡。',['prompt'],'开门触发振动提醒。')];
 const corrected=inputAndFeedback(doorInput,hapticOutput);
 const ctx=await readDesignRequest(req({action:'discuss',prompt}),env);
 const legacy=await signIntake({version:1,requirements,routes:[],researchStatus:'unresolved',rejectedRoutes:[],
  researchSources:[{url:doorInput.sourceUrl}]},ctx,'unresolved',env);
 const old=await interview({prompt,intake:legacy},search([corrected],[],undefined,body=>{
  const data=JSON.parse(body.input);assert.deepEqual(data.requirements,requirements);
  assert.equal(data.outcome.status,'stated');
  for(const goal of requirements)assert.ok(data.outcome.description.includes(goal.text));
 }));
 assertReady(old.reply);assertIntake(old.reply,requirements,[corrected]);
 assert.deepEqual(old.reply.intake.recordChanges,{added:[],updated:[],removed:[],sourceIds:[]});
 const image={dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlLsAAAAASUVORK5CYII='};
 for(const changes of [{images:[image]},{baseDesign:base}]){
  const result=await interview({prompt,intake:legacy,...changes});assert.equal(result.status,409);assert.equal(result.reply.intake,undefined);
 }
});

test('retrying a legacy signed unresolved record with an explicitly delegated goal begins with native research',async()=>{
 const prompt='想要一个提醒器。',conversation=[{role:'assistant',topic:'outcome',text:'你希望它提醒什么？'},
  {role:'user',text:'用途由你决定。',delegated:true}];
 const delegated=requirement('choose','delegated','由设计方决定提醒器用途。',['turn:1'],'依据实际所选用途进行研究。');
 const ctx=await readDesignRequest(req({action:'discuss',prompt,conversation}),env);
 const legacy=await signIntake({version:1,requirements:[delegated],routes:[],researchStatus:'unresolved',
  rejectedRoutes:[],researchSources:[]},ctx,'unresolved',env);
 const resumed=await interview({prompt,conversation,intake:legacy},search([doorRoutes[0]],[],undefined,body=>{
  const info=JSON.parse(body.input);assert.deepEqual(info.requirements,[delegated]);
  assert.equal(info.outcome.status,'delegated');assert.ok(info.outcome.description.includes(delegated.text));
 }));
 assert.equal(resumed.status,200);assertReady(resumed.reply);assertIntake(resumed.reply,[delegated],[doorRoutes[0]]);
 assert.deepEqual(resumed.reply.intake.recordChanges,{added:[],updated:[],removed:[],sourceIds:[]});
});

test('completed search with no usable source leaves the physical question unresolved',async()=>{
 const prompt='门禁卡留在玄关时提醒我。',bad=search([doorRoutes[0]],[],[]);
 const result=await blockedResearch({prompt},bad);
 assert.equal(result.status,200);assert.equal(result.reply.decision,'unresolved');
 assert.ok(result.reply.message.trim());assert.deepEqual(result.reply.intake.routes,[]);
 assert.equal(result.reply.intake.componentResearch.units[0].status,'unresolved');
});

test('a changed goal or hard constraint requires fresh route evidence despite a signed previous record and a reuse proposal',async()=>{
 const prompt='出门提醒我带卡。',outcome=stated('出门提醒我带卡'),original=goalFor(outcome);
 const {status,reply}=await interview({prompt},clarify(outcome),search(doorRoutes));
 assert.equal(status,200);assertReady(reply);assertIntake(reply,[original],doorRoutes);
 const fresh=route('new','静音提示','在携带物上显示提示','无需听提示声。','https://vendor.example.com/silent');
 for(const [answer,kind] of [['我现在只想在包里漏放钥匙时收到提醒。','goal'],['提示必须完全静音。','constraint']]){
  const next=kind==='goal'?stated(answer):outcome;
  const records=kind==='goal'?[goalFor(next,'turn:0')]:[original,requirement('silent','constraint',answer,['turn:0'],answer)];
  const result=await interview({prompt,conversation:[{role:'user',text:answer}],intake:reply.intake},
   clarify(next,{requirements:records,routeReview:'reuse'}),search([fresh]));
  assert.equal(result.status,200);assertReady(result.reply);assertIntake(result.reply,records,[fresh]);
 }
});

test('citations in an assistant message and URLs from a failed native search cannot certify a research route',async()=>{
 const prompt='开门时提醒我带卡。',rows=[doorRoutes[0]],url=rows[0].sources[0].url;
 const annotation={type:'url_citation',url,title:'Door sensor',start_index:0,end_index:1};
 const invalid=[{...search(rows),observed:undefined,annotations:[annotation]},{...search(rows),searchStatus:'failed'}];
 for(const turn of invalid){
  const result=await blockedResearch({prompt},turn);
  assert.notEqual(result.reply.decision,'ready');assert.deepEqual(result.reply.intake?.routes||[],[]);
 }
});

test('search clarification, asking and ready preserve numbered user-source attribution and reject interviewer-only claims',async()=>{
 const prompt='想要一个提醒器',conversation=[{role:'assistant',text:'要定时浇水吗？',topic:'outcome'},{role:'user',text:'出门时提醒我带卡。'}];
 const source=stated('出门时提醒我带卡'),correct=goalFor(source,'turn:1');
 for(const draft of [clarify(stated('定时浇水'),{requirements:[goalFor(stated('定时浇水'),'turn:0')]}),clarify(source,{requirements:[]}),
  clarify(source,{requirements:[{...correct,sourceIds:[]}]}),
  clarify(source,{requirements:[{...correct,sourceIds:['turn:99']}]}),clarify(open,{questions:[{...linkedUse(),routeIds:[]}]})]){
  const result=await interview({prompt,conversation},draft,draft);
  assert.equal(result.status,502);assert.equal(result.reply.decision,undefined);
 }
 const fixed=await interview({prompt,conversation},clarify(open),clarify(source,{requirements:[correct]}),search(doorRoutes));
 assert.equal(fixed.status,200);assertReady(fixed.reply);
});

test('two answers can establish a single goal in a paraphrase that appears in neither answer',async()=>{
 const prompt='我总是错过快递。',conversation=[
  {role:'assistant',topic:'outcome',text:'你想知道什么事情发生了？'},{role:'user',text:'包裹被放进门外的盒子。'},
  {role:'assistant',topic:'use',text:'什么时候提醒最有用？'},{role:'user',text:'我回家后再告诉我。'}];
 const outcome=stated('在用户到家时提醒其领取门口箱中已投递的包裹。');
 assert.ok([prompt,...conversation.map(row=>row.text)].every(text=>!text.includes(outcome.description)));
 const req=requirement('delivery','goal',outcome.description,['turn:1','turn:3'],'回家后收到已投递包裹的提醒。');
 const routes=[route('sensor','收件箱提醒','记录包裹入箱并延时提示','在回家时提醒领取。','https://vendor.example.com/parcel')];
 const result=await interview({prompt,conversation},clarify(outcome,{requirements:[req]}),search(routes));
 assert.equal(result.status,200);assertReady(result.reply);assertIntake(result.reply,[req],routes);
});

test('each formal answer must be accounted for before route search; a missing answer can be repaired once',async()=>{
 const prompt='我常忘带东西。',conversation=[
  {role:'assistant',topic:'outcome',text:'你想得到什么提醒？'},{role:'user',text:'上班时提醒我带卡。'},
  {role:'assistant',topic:'use',text:'通常什么时候有空查看？'},{role:'user',text:'只在穿好鞋以后看。'}];
 const outcome=stated('上班前提醒带卡'),g=goalFor(outcome,'turn:1');
 const timing=requirement('timing','preference','穿好鞋后查看提醒。',['turn:3'],'提醒在穿鞋后可以查看。');
 const omission=clarify(outcome,{requirements:[g]});
 const rejected=await interview({prompt,conversation},omission,omission);
 assert.equal(rejected.status,502);assert.equal(rejected.reply.decision,undefined);
 const corrected=clarify(outcome,{requirements:[g,timing]},request=>{
  const data=JSON.parse(request.input.at(-1).content);
  assert.ok(data.feedback.includes('turn:3'),'the repair request identifies the omitted answer');
 });
 const result=await interview({prompt,conversation},omission,corrected,search(doorRoutes));
 assert.equal(result.status,200);assertReady(result.reply);assertIntake(result.reply,[g,timing],doorRoutes);
});

test('explicit dispositions account for non-requirement answers while untagged conversation needs no disposition',async()=>{
 const prompt='出门提醒我带卡。',outcome=stated(prompt);
 const answers=[['duplicate','就是带卡。','只是重述已保存的目标。'],['irrelevant','今天我去看电影。','没有改变提醒需求。'],
  ['unknown','这个我还不知道。','用户暂时无法判断。'],['superseded','我出门会先经过客厅。','后续回答更正了出门路线。']];
 const conversation=answers.flatMap(([,answer],i)=>[{role:'assistant',topic:'use',text:'你希望补充第 '+(i+1)+' 项使用情境吗？'},{role:'user',text:answer}]);
 conversation.push({role:'assistant',topic:'use',text:'你确认每次出门都会经过客厅吗？'},{role:'user',text:'刚才说错了，出门只经过玄关。'},
  {role:'assistant',text:'还有别的想聊的吗？'},{role:'user',text:'今天真冷。'});
 const routeFact=requirement('path','fact','出门只经过玄关。',['turn:9'],'按玄关使用场景处理。');
 const requirements=[goalFor(outcome),routeFact];
 const unappliedAnswers=answers.map(([kind,,reason],i)=>({sourceId:'turn:'+(2*i+1),kind,reason}));
 const result=await interview({prompt,conversation},clarify(outcome,{requirements,unappliedAnswers}),search(doorRoutes));
 assert.equal(result.status,200);assertReady(result.reply);assertIntake(result.reply,requirements,doorRoutes);
 assert.deepEqual(result.reply.intake.unappliedAnswers,unappliedAnswers);
 for(const invalid of [{...unappliedAnswers[2],kind:'other'},{...unappliedAnswers[2],reason:''},{...unappliedAnswers[2],sourceId:'turn:4'}]){
  const draft=clarify(outcome,{requirements,unappliedAnswers:unappliedAnswers.map((row,i)=>i===2?invalid:row)});
  const rejected=await interview({prompt,conversation},draft,draft);
  assert.equal(rejected.status,502);assert.equal(rejected.reply.decision,undefined);
 }
 const conflicting=clarify(outcome,{requirements,unappliedAnswers:[...unappliedAnswers,
  {sourceId:'turn:5',kind:'duplicate',reason:'同一回答又被分类为重复。'}]});
 const conflict=await interview({prompt,conversation},conflicting,conflicting);
 assert.equal(conflict.status,502);assert.equal(conflict.reply.decision,undefined);
 const noCorrection=clarify(outcome,{unappliedAnswers});
 const premature=await interview({prompt,conversation:conversation.slice(0,8)},noCorrection,noCorrection);
 assert.equal(premature.status,502);assert.equal(premature.reply.decision,undefined);
});

test('a signed legacy record keeps its transcript prefix and checks new answers including a withdrawal as their only use',async()=>{
 const prompt='门边有插座，出门时提醒我带卡。',outcome=stated('出门提醒带卡'),g=goalFor(outcome);
 const power=requirement('power','fact','玄关有插座。',['prompt'],'现场有可用插座。');
 const previous=[{role:'assistant',topic:'use',text:'鞋柜平常够亮吗？'},{role:'user',text:'还没留意过鞋柜那边的光线。'}];
 const ctx=await readDesignRequest(req({action:'discuss',prompt,conversation:previous}),env);
 const legacy=await signIntake({version:1,requirements:[g,power],routes:doorRoutes},ctx,'ask',env);
 const note={sourceId:'turn:1',kind:'unknown',reason:'用户尚未观察现场光线。'};
 const current=await interview({prompt,conversation:previous},clarify(outcome,{requirements:[g,power],unappliedAnswers:[note]}),search(doorRoutes));
 assert.equal(current.status,200);
 const conversation=[...previous,{role:'assistant',topic:'use',text:'你提到的插座是玄关里的吗？'},
  {role:'user',text:'我刚看了，那是隔壁屋的，请取消玄关有插座这条。'}];
 for(const intake of [legacy,current.reply.intake]){
  const request={prompt,conversation,intake},unchanged=clarify(outcome,{requirements:[g],routeReview:'reuse'});
  const rejected=await interview(request,unchanged,unchanged);
  assert.equal(rejected.status,502);assert.equal(rejected.reply.decision,undefined);
  const corrected=clarify(outcome,{requirements:[g],routeReview:'reuse',supersededRequirements:[{id:'power',sourceIds:['turn:3']}]});
  delete corrected.value.unappliedAnswers;
  const accepted=await interview(request,corrected,...(intake===legacy?[search(doorRoutes)]:[]));
  assert.equal(accepted.status,200);assertReady(accepted.reply);assertIntake(accepted.reply,[g],doorRoutes);
  assert.deepEqual(accepted.reply.intake.recordChanges,{added:[],updated:[],removed:['power'],sourceIds:['turn:3']});
  assert.deepEqual(accepted.reply.intake.unappliedAnswers,intake.unappliedAnswers||[]);
 }
});

test('delegation applies only to the answered question; an explicitly delegated goal can proceed to route research',async()=>{
 const prompt='想要一个提醒装置',text='这个选择由 AI 决定。',outcome={status:'delegated',description:'由设计方决定提醒用途'};
 const delegated=requirement('goal1','delegated',outcome.description,['turn:1'],'用途由设计方决定。');
 const proposed=clarify(outcome,{requirements:[delegated]});
 for(const topic of ['use','outcome']){
  const conversation=[{role:'assistant',topic,text:topic==='use'?use.question:goal.question},{role:'user',text,delegated:true}];
  const result=await interview({prompt,conversation},proposed,...(topic==='use'?[proposed]:[search([doorRoutes[0]])]));
  if(topic==='use'){assert.equal(result.status,502);assert.equal(result.reply.decision,undefined);}
  else {assert.equal(result.status,200);assertReady(result.reply);}
 }
});

test('a route-dependent follow-up survives answered and duplicate questions; an inherited design has bounded context',async()=>{
 const prompt='保持原有用途和触感。',conversation=[{role:'assistant',text:use.question+'（'+use.options.join(' / ')+'）',topic:'use'},
  {role:'user',text:'会在不同地方走动。'}];
 const outcome={status:'inherited',description:base.summary};
 const retained=requirement('goal1','goal','保持原有用途和触感。',['prompt'],'原有用途和触感得到保留。');
 const q=linkedUse({topic:'use',question:'走开时，提醒要跟着你还是留给桌旁的人？',options:[],impact:'这会影响提醒接收者。'});
 const result=await interview({prompt,baseDesign:base,conversation},clarify(outcome,{requirements:[retained,
  requirement('mobile','fact','使用期间会走动。',['turn:1'],'场景包含移动。')]},body=>{
  const context=JSON.stringify(body.input);assert.ok(context.includes(base.name));assert.ok(context.includes(conversation[1].text));assert.ok(!context.includes('cadPlan'));
 }),search(doorRoutes,[linkedUse(),q,q]));
 assert.equal(result.status,200);assertAsk(result.reply,q);
 const orphan=clarify(outcome,{requirements:[retained]});
 assert.equal((await interview({prompt},orphan,orphan)).status,502);
});

test('saved interview diagnostics use structural categories and stage outcomes without persisting private content',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'formbench-intake-log-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const settings={...env,FORMBENCH_DEBUG:'1',FORMBENCH_DEBUG_DIR:dir},date='2026-11-29';
 const prompt='PrivateUserPrompt',answer='PrivateUserAnswer',question='PrivateModelQuestion',options=['PrivateFirstChoice','PrivateSecondChoice'];
 const conversation=[{role:'assistant',text:'PrivatePreviousQuestion',topic:'use'},{role:'user',text:answer}];
 const recorded=requirement('context','fact',answer,['turn:1'],'PrivateAcceptance');
 const bad=clarify(open,{requirements:[recorded],questions:[{...askGoal,question,options:[options[0],options[0]]}]});
 const ok=clarify(open,{requirements:[recorded],questions:[{...askGoal,question,options}]});
 for(const [turns,status] of [[[bad,bad],502],[[bad,ok],200]]){
  const id=randomUUID(),model=scriptedInterview(...turns);
  const sink=debugSink(settings,id,{now:()=>new Date(date+'T10:00:00Z'),output:()=>{}});
  const res=await routedDiscussion(req({action:'discuss',prompt,conversation}),observeRun(settings,sink),
   {sink,run:(request,service)=>design(request,service,model.send)});
  assert.equal(res.status,status);assert.deepEqual(model.seen,turns.map(turn=>turn.stage));
  const raw=await readFile(join(dir,date+'.jsonl'),'utf8');
  for(const value of [prompt,answer,question,'PrivatePreviousQuestion','PrivateAcceptance',...options])assert.equal(raw.includes(value),false);
  const events=raw.trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.id===id);
  const rechecks=events.filter(row=>row.event==='discussion.recheck');
  assert.equal(rechecks.length,status===200?1:2);assert.ok(rechecks.every(row=>row.kind==='options-duplicate'));
  assert.equal(events.at(-1).event,status===200?'discussion.finish':'discussion.stop');
  assert.equal(events.at(-1).statusCode,status);
 }
});

test('an unanswered AI question never starts a paid design or a background job',async()=>{
 const input={action:'generate',prompt:'设计一个提醒装置',conversation:[{role:'assistant',text:'你希望在哪里收到提醒？'}]};
 let calls=0;
 const counted=()=>{calls++;throw Error('Generation must wait for the answer');};
 const direct=await response(input,counted);
 const queued=await designJobs(new Request('http://local.test/api/design-jobs',{method:'POST',body:JSON.stringify(input)}),env,{run:counted});
 for(const result of [direct,queued]){assert.equal(result.status,409);assert.match((await result.json()).error,/追问框/);}
 assert.equal(calls,0);
});

test('direct revision includes validated prior CAD and BOM, dimensions from user replies, and the latest motion intent',async()=>{
 const quote='接触面为 40×30×20 mm';
 const history=[{role:'assistant',text:'尺寸？'},{role:'user',text:'改为固定式，只调整接触面。'+quote}];
 const previous={...base,deviceMotion:'stationary',parts:[{...part,unrelatedSecret:'internal metadata'}],rawResponse:'discard'};
 const updated={...base,deviceMotion:'stationary',parts:[{...part,dimensionSource:'specified',dimensionQuote:quote}]};
 const r=await response({prompt:'设备主动伸出',baseDesign:previous,conversation:history},sendResult(updated,input=>{
  const ctx=JSON.parse(input.input[0].content),prior=JSON.parse(input.input.at(-1).content).rejectedDraft;assert.equal(ctx.prompt,'设备主动伸出');
  assert.deepEqual(prior.cadPlan,base.cadPlan);assert.deepEqual(prior.parts,[part]);assert.equal(prior.deviceMotion,'stationary');
  assert.deepEqual(ctx.conversation,history);assert.equal(prior.rawResponse,undefined);assert.equal(ctx.baseDesign,undefined,'the patch base is not repeated in conversation context');
  assert.match(input.instructions,/保留无关零件/);assert.equal(input.text.format.name,'hardware_design_revision');
 }));
 assert.equal(r.status,200);const result=(await r.json()).design;
 assert.equal(result.parts[0].dimensionSource,'specified');assert.equal(result.parts[0].dimensionQuote,quote);assert.equal(result.parts[0].placement,'mounted');
 assert.equal(result.deviceMotion,'stationary');assert.deepEqual(result.cadPlan,base.cadPlan);
 assert.equal(result.generation.assemblyRevision.mode,'incremental');assert.equal(result.generation.assemblyRevision.baseSource,'existing-design');
});

test('a suggested size in an assistant question does not become user-specified dimensional evidence',async()=>{
 const quote='接触面为 40×30×20 mm';
 const result=await response({prompt:'制作桌面按钮',conversation:[{role:'assistant',text:'是否'+quote+'？'},{role:'user',text:'你来决定'}]},
  sendResult({...base,parts:[{...part,dimensionSource:'specified',dimensionQuote:quote}]}));
 assert.equal(result.status,200);assert.equal((await result.json()).design.parts[0].dimensionSource,'estimated');
});

test('invalid history, malformed prior CAD and invalid decisions never publish a design',async()=>{
 const noCall=()=>{throw Error('invalid input reached API')};
 for(const fields of [{action:'guess'},{conversation:[{role:'system',text:'x'}]},{discussionStart:2},{baseDesign:{...base,cadPlan:{version:1,bodies:[{...body,partIndex:1}]}}}]){
  const r=await response({prompt:'修改',...fields},noCall);assert.equal(r.status,400);
 }
 for(const question of [{...goal,question:''},{...goal,options:['a','b','c','d'],impact:''},{...goal,options:['a','a']}]){
  const bad=clarify(open,{questions:[{...question,routeIds:[]}]});
  const r=await interview({prompt:'修改'},bad,bad);assert.equal(r.status,502);assert.equal(r.reply.design,undefined);
 }
 const legacy=await readDesignRequest(req({prompt:'让它更小',baseDesign:{...base,cadPlan:null}}));
 assert.equal(legacy.baseDesign.cadPlan,undefined);
});

test('an explicit retry retains system-event evidence in the inert rejected draft',async()=>{
 const systemEvents=[{id:'lost',label:'连接断开',kind:'connection',partIndex:0,sourcePins:['USB_DP','USB_DM'],condition:'USB detached',delayMs:null}];
 const rejected={...base,interaction:{version:1,systemEvents,states:[],transitions:[],unrelatedMetadata:'discard'}};
 const context=await readDesignRequest(req({prompt:'继续修复',repairCandidate:{design:rejected,issues:['补全连接恢复状态。']}}));
 assert.deepEqual(context.repairCandidate.design.interaction.systemEvents,systemEvents);
 assert.equal(context.repairCandidate.design.interaction.unrelatedMetadata,undefined);
 assert.equal(context.baseDesign,null);
});

test('a revised single powered stroke follows the latest unambiguous world direction',async()=>{
 const build=axis=>{
  const assembly=structuredClone(base);
  assembly.deviceMotion='powered-linear';
  assembly.parts.push({...part,name:'导向驱动模组',sizeMm:[90,90,4]});
  const ring=(op,diameter,height)=>({op,shape:'cylinder',sizeMm:[diameter,diameter,height],centerMm:[0,0,0],rotationDeg:[0,0,0]});
  // A through-bore leaves room for the pad throughout the tested 12 mm strokes.
  assembly.cadPlan.bodies.push({...body,partIndex:1,name:'固定导向环',features:[ring('add',90,4),ring('cut',80,6)]});
  assembly.cadPlan.motions=[{type:'prismatic',name:'触面伸缩',axis,travelMm:12,movingBodyIndices:[0],actuatorPartIndex:1,guidePartIndex:1,controllerPartIndex:1}];
  return assembly;
 };
 const old=build([1,0,0]);old.summary='触面水平向前伸出。';
 const edit=text=>({prompt:'设备原来沿桌面水平向前伸出',baseDesign:old,conversation:[{role:'user',text},{role:'assistant',text:'面层保留吗？'},{role:'user',text:'保留 TPU。'}]});
 const request=edit('把水平伸出改为垂直向上（世界坐标 +Z）伸出，再向下收回。');
 const received=await response(request,sendResult(old,input=>assert.match(input.instructions,/本轮用户指定所述部件垂直向上伸出/)));
 assert.equal(received.status,502);assert.match((await received.json()).error,/\+Z.*\[1, 0, 0\]/);
 for(const axis of [[0,0,-1],[.6,0,.8]]){
  assert.equal((await response(request,sendResult(build(axis)))).status,502);
 }
 assert.equal((await response(request,sendResult(build([0,0,1])))).status,200);
 assert.equal((await response({prompt:'改为垂直向上伸出。',baseDesign:old},sendResult(old))).status,502);
 assert.equal((await response({prompt:'手动让装置垂直向上伸出。'},sendResult({...base,deviceMotion:'stationary'}))).status,200);
 const vertical=edit('垂直伸缩，而不是水平平移');
 const actualRevision=edit('请在上一版桌面碰拳装置上修改：把拳头的行程改为竖直方向。桌面和底座保持水平，拳头从底座上方沿竖直方向缓慢向上伸出 16 mm，停在上方等待用户轻碰；用户轻碰后，拳头再缓慢垂直向下收回原位。请让可单独 3D 打印的柔性 TPU 握拳、USB-C 供电、轻触感知和低速等待交互保持可用。请随之重新布置底座内的竖直执行器、导向和限位机构，并调整外壳和顶部通道、让运动件互相对齐，拳头能沿真实安装轴上升，电路板和 USB-C 端口保持固定。不要保留上一版水平推杆、平移滑轨或水平磁拖滑鞋。CAD 和实际交互都应体现竖直行程；高度和底座外形可以为合理安装而调整。');
 for(const [revision,expectedAxis] of [[vertical,/沿竖直轴伸缩/],[actualRevision,/垂直向上伸出/]]){
  const bad=await response(revision,sendResult(old,input=>assert.match(input.instructions,expectedAxis)));
  assert.equal(bad.status,502);assert.match((await bad.json()).error,expectedAxis);
  const stationary=await response(revision,sendResult({...base,deviceMotion:'stationary'}));
  assert.equal(stationary.status,502);assert.match((await stationary.json()).error,/主动伸缩/);
  assert.equal((await response(revision,sendResult(build([0,0,1])))).status,200);
 }
 assert.equal((await response(vertical,sendResult(build([0,0,-1])))).status,200);
 assert.equal((await response(actualRevision,sendResult(build([0,0,-1])))).status,502);
 const horizontal=edit('改为水平向前伸出。');
 assert.equal((await response(horizontal,sendResult(build([0,1,0])))).status,200);
 assert.equal((await response(horizontal,sendResult(build([0,0,1])))).status,502);
 for(const text of ['想和 AI 碰拳。','拳面垂直朝上，按现在的方向伸出。','不要改为垂直向上伸出。','考虑垂直向上伸出或水平伸出。','请做多轴机构，先垂直向上伸出，再侧移。']){
  const r=await response(edit(text),sendResult(old,input=>assert.doesNotMatch(input.instructions,/本轮用户指定/)));
  assert.equal(r.status,200,text);
 }
 const multi=build([1,0,0]);
 multi.cadPlan.bodies.push({...body,partIndex:0,name:'第二滑台',positionMm:[0,100,0]});
 multi.cadPlan.motions.push({...multi.cadPlan.motions[0],name:'升降',axis:[0,0,1],movingBodyIndices:[2]});
 assert.equal((await response(request,sendResult(multi))).status,200);
});
