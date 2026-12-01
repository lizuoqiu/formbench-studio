import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {design} from './design.mjs';
import {routedDiscussion} from './design-provider.mjs';
import {routeReview,terminalReview} from './test-fixtures/intake-route-review.mjs';
import {fixtureDocumentAnswer} from './test-fixtures/document-reader.mjs';
import {runIntakeRequest} from './intake-progress.mjs';
import {compareIntegratedModule,publicModuleSearch} from './intake-module-policy.mjs';

const stages={intent:'hardware_clarification',plan:'hardware_intake_baseline_plan',combined:'hardware_intake_integrated_module',
 single:'hardware_intake_component',assembly:'hardware_intake_assembly',review:'hardware_intake_route_review'};
const maker='Copper Labs',both='CL-50',catalogUrl=id=>'https://copperlabs.example/manual/'+id;
const rotate={id:'knob-turn',reqId:'rotate',role:'读取旋钮转动',fn:'sensing',category:'signal',single:'ENC-5',
 quote:'Register ROT_COUNT reports the signed encoder increments.',work:'读取增量，更新选中的项目。'};
const light={id:'knob-light',reqId:'glow',role:'点亮旋钮上的提示灯',fn:'actuation',category:'command',single:'LED-2',
 quote:'Write RGB_LEVEL to set the illumination of the knob.',work:'根据信号点亮旋钮提示灯。'};
const push={id:'switch-press',reqId:'rotate',role:'读取按键动作',fn:'sensing',category:'signal',single:'PB-6',
 quote:'The contact closes when the button is pressed.',work:'读取按键状态，选择下一项。'};
const listed=rows=>rows.map(r=>({id:r.id,role:r.role,requiredInterface:r.quote,requirementIds:[r.reqId],necessity:r.work,simplerAlternative:'使用者需要桌面的实体控件。',
 deviceUse:'dedicated-hardware',physicalFunction:r.fn,existingModel:'',existingSourceIds:[]}));
const web=(url,query='rotary control illuminated manufacturer interface')=>({type:'web_search_call',status:'completed',action:{type:'search',queries:[query],sources:[{url}]}});
const document=(id,quotes,publisher=maker)=>Buffer.from('<html><head><meta property="og:site_name" content="'+publisher+'"></head><body><main><h1>'+id+'</h1><p>Manufacturer: '+publisher+'</p>'+
 quotes.map(q=>'<p>'+q+'</p>').join('')+'</main></body></html>');
const packet=(value,events=[])=>Response.json({model:'offline-test',status:'completed',output:[...events,{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
const interfaces=(part,id)=>({needId:part.id,interfaceKind:part.category,interfaceDescription:part.work,projectWork:part.work,sourceUrl:catalogUrl(id),interfaceQuote:part.quote});
function makeRoute(option,units,requirements,withoutNewHardware,parts=partsByNeed){
 const applicable=units.filter(u=>option.needIds.includes(u.needId)).map(u=>{
  const variant=[u,...(u.alternatives||[])].find(v=>!v.optionIds?.length||v.optionIds.includes(option.id));
  assert.ok(variant,'Missing assembly input for '+u.needId+' in '+option.id);
  return {...variant,needId:u.needId};
 });
 const groups=new Map();
 for(const u of applicable){
  const model=u.implementation.component,reqId=parts[u.needId].reqId;
  if(!groups.has(model))groups.set(model,{component:model,origin:'new',requirementIds:[],contribution:u.implementation.projectWork});
  const ids=groups.get(model).requirementIds;if(!ids.includes(reqId))ids.push(reqId);
 }
 return {id:option.id,name:option.mechanism,capability:option.mechanism,useImpact:option.useImpact,
  sources:[...new Set(applicable.map(u=>u.implementation.sourceUrl))].map(url=>({url})),implementation:applicable[0].implementation,
  additionalInterfaces:applicable.slice(1).map(u=>u.implementation),softwareDependencies:[],connectionPaths:[],capabilityHandoffs:[],
  comparison:{mechanism:option.mechanism,withoutNewHardware,baseline:option.mechanism,baselineComponents:[...groups.values()],supportingItems:[],additions:[],
   requirementChecks:requirements.map(r=>({requirementId:r.id,status:'covered',gapKind:'none',reason:r.acceptance}))}};
}
const eventPort={id:'event-port',reqId:'export',role:'提供带时间戳的逐次转动记录',fn:'communication',category:'programmable',
 quote:'每条原始事件都可按发生的时间和方向导出。',work:'接收端能够取得每次转动的时间和增量。'};
const partsByNeed=Object.fromEntries([rotate,light,push,eventPort].map(p=>[p.id,p]));

async function run(mode,intake){
 const alternative=mode==='exclusive',placements=['placements','shared-role'].includes(mode),parts=alternative?[rotate,push]:[rotate,light];
 const prompt=alternative?'需要一个桌面实体控件选择下一项，可以旋转，也可以按一下，不需要同时做两种。':placements?(
  mode==='shared-role'?'可固定在桌上转动并让灯提示，也可以随身只用旋钮输入；我在这两种用法之间选择。':'可固定在桌上或拿在手里，两个方案都用旋钮选择项目，并让旋钮上的灯提示。'):
  '需要在同一个桌面位置旋转选项，选中后让旋钮上的灯亮起。';
 const ids=[...new Set(parts.map(p=>p.reqId))],requirements=ids.map(id=>({id,kind:mode==='shared-role'&&id===light.reqId?'preference':'goal',text:alternative?'操作实体控件以选择下一项。':parts.find(p=>p.reqId===id).role,
  sourceIds:['prompt'],acceptance:alternative?'操作后移动到下一项。':parts.find(p=>p.reqId===id).work}));
 const withoutNewHardware={physicalSource:'missing',plan:'电脑能显示当前选项。',physicalGapIds:ids,reason:'现有设备没有所需的桌面输入输出。'};
 const options=alternative?parts.map(p=>({id:p.id+'-option',mechanism:p.role,useImpact:p.work,needIds:[p.id]})):
  placements?[{id:'desk',mechanism:'固定于桌面的带灯旋钮',useImpact:'在桌面固定位置转动。',needIds:[rotate.id,light.id]},
   {id:'portable',mechanism:mode==='shared-role'?'手持迷你转轮输入':'手持的带灯旋钮',useImpact:'拿着控件移动。',needIds:mode==='shared-role'?[rotate.id]:[rotate.id,light.id]}]:
  [{id:'lit-control',mechanism:'读取旋钮并控制指示灯',useImpact:'转动并观察同一个控件。',needIds:parts.map(p=>p.id)}];
 const plan={status:'research',baseline:'只保留使用选择控件所需的物理接口。',withoutNewHardware,routeOptions:alternative||placements?options:[],note:'',
  assessment:requirements.map(r=>({requirementId:r.id,baselineContribution:r.text,needIds:parts.filter(p=>p.reqId===r.id).map(p=>p.id)})),needs:listed(parts)};
 const calls=[],readings=[],fetched=[],bad=[],docs=new Map(parts.map(p=>[catalogUrl(p.single),document(p.single,[p.quote])]));
 docs.set(catalogUrl(both),document(both,mode==='partial'?[rotate.quote]:[rotate.quote,light.quote]));
 const env={OPENAI_MODEL:'offline-test',OPENAI_API_KEY:'offline-only',INTAKE_SOURCE_FETCH:async url=>{
  fetched.push(url);if(!docs.has(url)){bad.push('unobserved page '+url);throw Error('unknown fixture source');}
  return {url,bytes:docs.get(url),contentType:'text/html'};
 }};
 const send=async(_url,opts)=>{
  const body=JSON.parse(opts.body),stage=body.text.format.name,input=typeof body.input==='string'?JSON.parse(body.input):null;
  if(stage==='hardware_document_reading'){readings.push(input);return fixtureDocumentAnswer(body);}
  calls.push({stage,input,body});
  if(stage===stages.intent)return packet({outcome:{status:'stated',description:prompt},requirements,routeReview:'research',reuseComparisons:[],unappliedAnswers:[],supersededRequirements:[],questions:[]});
  if(stage===stages.plan)return packet(plan);
  if(stage===stages.combined){
   const none=mode==='none'||mode==='no-match';
   return packet({modelId:none?'':both,manufacturer:none?'':maker,interfaces:none?[]:parts.map(p=>({...interfaces(p,both),...(input.applicableUses?.length>1?{optionIds:input.applicableUses.map(o=>o.id)}:{})})),reason:none?'已查手册没有一件模组同时实现这些功能。':'厂商说明分别列出了输入和输出。'},[web(catalogUrl(both))]);
  }
  if(stage===stages.single){
   const p=partsByNeed[input.need.id];
   if(!p){bad.push('unknown need '+input.need.id);throw Error('unknown need');}
   if(mode==='no-match')return packet({candidates:[],reason:'找不到可供该接口的厂商资料。'},[
    {type:'web_search_call',status:'completed',action:{type:'search',queries:[p.role],sources:[]}}]);
   return packet({candidates:[{kind:'module',component:p.single,modelId:p.single,interfaceKind:p.category,interfaceDescription:p.work,
    projectWork:p.work,...(body.text.format.schema.properties.candidates.items.properties.optionIds?{optionIds:['portable']}:{ }),
    sources:[{url:catalogUrl(p.single),quote:p.quote}]}],reason:p.work},[web(catalogUrl(p.single))]);
  }
  if(stage===stages.assembly)return packet({status:'found',note:'',marketReferences:[],questions:[],routes:options.map(option=>makeRoute(option,input.units,requirements,withoutNewHardware))});
  if(stage===stages.review)return packet({checks:input.candidates.map(({route})=>routeReview(route.id,route.capability))});
  bad.push(stage);throw Error('Unexpected stage '+stage);
 };
 const request=new Request('https://offline.example/api/design',{method:'POST',body:JSON.stringify({action:'discuss',provider:'openai-api',prompt,...(intake?{intake}:{})})});
 const response=await routedDiscussion(request,env,{run:(req,scoped)=>design(req,scoped,send)}),reply=await response.json();
 assert.deepEqual(bad,[]);assert.equal(response.status,200,JSON.stringify(reply));assert.equal(reply.decision,mode==='no-match'?'unresolved':'ready',JSON.stringify(reply));
 return {calls,readings,reply,fetched,docs};
}

for(const [mode,expectedSingles,models] of [['both',[],[both,both]],['partial',[light.id],[both,light.single]],
 ['none',[rotate.id,light.id],[rotate.single,light.single]]]){
 test('public intake investigates the integrated rotary module before individual lookups: '+mode,async()=>{
  const {calls,readings,reply,docs}=await run(mode);
  assert.deepEqual(readings.map(reading=>reading.claim.interfaceQuote),mode==='partial'?[light.quote]:[]);
  const expected=[stages.intent,stages.plan,stages.combined,...expectedSingles.map(()=>stages.single),stages.assembly,stages.review];
  assert.deepEqual(calls.map(c=>c.stage),expected);
  assert.deepEqual(calls.filter(c=>c.stage===stages.single).map(c=>c.input.need.id),expectedSingles);
  const combined=calls.find(c=>c.stage===stages.combined).body;
  assert.equal(combined.tool_choice,'required');assert.ok(combined.tools.some(t=>t.type==='web_search'));
  const [route]=reply.intake.routes,receipts=[route.implementationEvidence,...route.implementationEvidence.additionalInterfaces];
  const summary=reply.intake.componentResearch.integratedModule;
  assert.deepEqual(summary.coveredNeedIds,[rotate,light].filter(p=>!expectedSingles.includes(p.id)).map(p=>p.id));
  const published=[route.implementation,...route.additionalInterfaces];
  assert.deepEqual(published.map(p=>p.component),models);
  assert.deepEqual(route.comparison.baselineComponents.map(c=>c.component),[...new Set(models)]);
  if(mode==='both')assert.deepEqual(route.comparison.baselineComponents[0].requirementIds,[rotate.reqId,light.reqId]);
  for(const [i,p] of [rotate,light].entries()){
   const url=catalogUrl(models[i]);assert.equal(published[i].interfaceKind,p.category);
   assert.equal(receipts[i].interfaceQuote,p.quote);assert.equal(receipts[i].sourceUrl,url);
   assert.equal(receipts[i].sourceSha256,createHash('sha256').update(docs.get(url)).digest('hex'));
  }
 });
}
test('two mutually exclusive user interaction options do not need to be investigated as one multi-function module',async()=>{
 const {calls,reply}=await run('exclusive');assert.ok(!calls.some(c=>c.stage===stages.combined));
 assert.deepEqual(calls.filter(c=>c.stage===stages.single).map(c=>c.input.need.id),[rotate.id,push.id]);
 assert.deepEqual(reply.intake.routes.map(r=>[r.id,r.implementation.component]),[[rotate.id+'-option',rotate.single],[push.id+'-option',push.single]]);
});

test('a signed unresolved follow-up does not buy a second integrated search for the same two physical jobs',async()=>{
 const initial=await run('no-match');
 assert.equal(initial.calls.filter(c=>c.stage===stages.combined).length,1);
 const first=initial.reply.intake;
 assert.deepEqual(first.routes,[]);assert.equal(first.componentResearch.integratedModule.status,'unresolved');
 assert.deepEqual(first.componentResearch.integratedModule.coveredNeedIds,[]);
 const resumed=await run('no-match',first);
 assert.equal(resumed.calls.filter(c=>c.stage===stages.combined).length,0);
 assert.deepEqual(resumed.reply.intake.routes,[]);
 assert.deepEqual(resumed.reply.intake.componentResearch.integratedModule,first.componentResearch.integratedModule);
});


test('two placement options that need the same two physical interfaces share one integrated lookup',async()=>{
 const {calls,reply}=await run('placements');
 assert.deepEqual(calls.map(c=>c.stage),[stages.intent,stages.plan,stages.combined,stages.assembly,stages.review]);
 assert.deepEqual(reply.intake.routes.map(r=>r.id),['desk','portable']);
 for(const route of reply.intake.routes){
  assert.deepEqual([route.implementation,...route.additionalInterfaces].map(i=>[i.component,i.interfaceQuote]),[[both,rotate.quote],[both,light.quote]]);
  assert.deepEqual(route.comparison.baselineComponents.map(c=>c.component),[both]);
 }
});

test('a jointly verified desk module is not inherited by the portable alternative with only the shared rotary role',async()=>{
 const {calls,reply}=await run('shared-role');
 assert.deepEqual(calls.map(c=>c.stage),[stages.intent,stages.plan,stages.combined,stages.single,stages.assembly,stages.review]);
 assert.equal(calls.find(c=>c.stage===stages.single).input.need.id,rotate.id);
 const [desk,portable]=reply.intake.routes;
 assert.deepEqual([desk.id,portable.id],['desk','portable']);
 assert.deepEqual([desk.implementation,...desk.additionalInterfaces].map(i=>i.component),[both,both]);
 assert.equal(portable.implementation.component,rotate.single);assert.deepEqual(portable.additionalInterfaces??[],[]);
 assert.deepEqual(portable.sources.map(s=>s.url),[catalogUrl(rotate.single)]);
 const units=calls.find(c=>c.stage===stages.assembly).input.units,rotary=units.find(u=>u.needId===rotate.id);
 const variants=[rotary,...(rotary.alternatives||[])];
 assert.deepEqual(variants.find(v=>v.modelId===both).optionIds,['desk']);
 assert.deepEqual(variants.find(v=>v.modelId===rotate.single).optionIds,['portable']);
});

const telemetry=[
 {id:'notify',mechanism:'由板端主动发送每条记录',evidenceTarget:'带时间和位移的事件订阅接口',publisher:maker,model:both,
  url:catalogUrl(both),query:'rotary encoder timestamp notifications specification',quote:'Subscribe to the Bluetooth TURN_EVT to receive a timestamp and an encoder delta for each step.'},
 {id:'poll',mechanism:'终端轮询板端记忆的事件',evidenceTarget:'逐次带时间的原始记录可由终端读走',publisher:'Amber Instruments',model:'AM-62',
  url:'https://amberinstruments.example/manual/AM-62',query:'rotary controller timestamped FIFO event read protocol',
  quote:'Read the Bluetooth characteristic FIFO_POP to retrieve the timestamp and encoder delta of the oldest buffered event.'}
];
const physicalRoles=[rotate,eventPort],roleIds=physicalRoles.map(r=>r.id);
const strategies=telemetry.map(({id,mechanism,evidenceTarget})=>({id,mechanism,evidenceTarget,needIds:roleIds,routeOptionIds:[]}));
const prompt='记录桌面旋钮的每一次动作，在终端上看见每次的时间和转动量。可以实时推送，也可以稍后读取。';
const requirements=physicalRoles.map(p=>({id:p.reqId,kind:'goal',text:p.role,sourceIds:['prompt'],acceptance:p.work}));
const withoutNewHardware={plan:'已有终端可以整理得到的事件。',physicalGapIds:requirements.map(r=>r.id),physicalSource:'missing',reason:'桌面目前没有可读取原始转动记录的输入单元。'};
const rotaryPlan={status:'research',baseline:'优先使用能检测转动并给出逐次记录的一个旋钮模块。',withoutNewHardware,routeOptions:[],note:'',
 assessment:physicalRoles.map(p=>({requirementId:p.reqId,baselineContribution:p.work,needIds:[p.id]})),needs:listed(physicalRoles),
 implementationBasis:{implementationChoices:[{requirementId:eventPort.reqId,sourceId:'prompt',needIds:[eventPort.id],mode:'any-of',
  quote:'可以实时推送，也可以稍后读取。',options:['实时推送','稍后读取']}],researchStrategies:strategies}};

const noBuffer='A disconnected host cannot receive TURN_EVT and the device does not buffer missed notifications.';
const rejectedFit='终端临时断开期间必须保留每次转动。首款模块只向已连接的终端推送，断开后的这些原始事件无法补取。';

function telemetryFixture(verifiedStrategy,{store,sessionId,rejectPush=false,strategyAliases={},plan=rotaryPlan}={}){
 const text=rejectPush?prompt+'临时断开终端时也要保留转动，连回来后再看。':prompt;
 const records=rejectPush?requirements.map(r=>r.id===eventPort.reqId?{...r,text:r.text+'，重连后仍能取走断开期间的逐次记录。',acceptance:'重连后可核对断开期间每次转动的时间和增量。'}:r):requirements;
 const calls=[],downloads=[],unexpected=[];
 const docs=new Map(telemetry.map(s=>[s.url,document(s.model,[rotate.quote,
  s.id===verifiedStrategy||rejectPush?s.quote:'The display shows only the running total.',
  ...(rejectPush?[s.id==='notify'?noBuffer:'Buffered events are retained until read even if the host disconnects.']:[])],s.publisher)]));
 const env={OPENAI_MODEL:'offline-test',OPENAI_API_KEY:'offline-only',FORMBENCH_INTAKE_STORE:store,INTAKE_SOURCE_FETCH:async url=>{
  downloads.push(url);assert.ok(docs.has(url),'unlinked document '+url);return {url,bytes:docs.get(url),contentType:'text/html'};
 }};
 const send=async(_url,opts)=>{
  const body=JSON.parse(opts.body),stage=body.text.format.name,input=typeof body.input==='string'?JSON.parse(body.input):null;
  if(stage==='hardware_document_reading')return fixtureDocumentAnswer(body);
  calls.push({stage,body,input});
  if(stage===stages.intent)return packet({outcome:{status:'stated',description:text},requirements:records,routeReview:'research',reuseComparisons:[],unappliedAnswers:[],supersededRequirements:[],questions:[]});
  if(stage===stages.plan)return packet(plan);
  if(stage===stages.combined){
   const strategyId=input.strategy?.id;
   const s=telemetry.find(s=>s.id===(strategyAliases[strategyId]??strategyId));
   if(!s){unexpected.push(input.strategy);throw Error('expected the planned acquisition strategy');}
   const strategy=plan.implementationBasis.researchStrategies.find(row=>row.id===s.id);
   const option=plan.routeOptions.find(row=>strategy.routeOptionIds.includes(row.id));
   const outlet=option?.needIds.find(id=>id!==rotate.id)??eventPort.id;
   const available=option&&s.id!==verifiedStrategy?[rotate]:physicalRoles;
   return packet({manufacturer:s.publisher,modelId:s.model,interfaces:available.map(p=>({...interfaces(p,s.model),sourceUrl:s.url,
    needId:p===eventPort?outlet:p.id,interfaceQuote:p===eventPort?s.quote:p.quote})),reason:'逐项核对传感器以及供终端取走事件的接口。'},[web(s.url,s.query)]);
  }
  if(stage===stages.single)return packet({candidates:[],reason:'没有查到独立提供该接口的配套模块。'},[
   {type:'web_search_call',status:'completed',action:{type:'search',queries:['separate timestamp logger data interface'],sources:[]}}]);
  if(stage===stages.assembly){
   const writer=input.units.find(u=>u.needId!==rotate.id),s=telemetry.find(s=>writer?.modelId===s.model);
   assert.ok(s,'assembly needs verified event records');
   const hardwareOption=input.plan.routeOptions?.[0]??{id:'rotary-recorder',mechanism:s.mechanism,useImpact:'在终端查看每次转动的记录。',needIds:roleIds};
   const route=makeRoute(hardwareOption,input.units,records,withoutNewHardware,{...partsByNeed,[writer.needId]:eventPort});
   route.connectionPaths=[{id:'terminal-records',requirementIds:[eventPort.reqId],from:s.model,to:'用户已有的接收终端',medium:'hybrid',transport:s.mechanism,
    targetStatus:'unknown',targetModel:'',permissions:['允许应用读取设备事件。'],sourceUrls:[s.url],acceptance:records.find(r=>r.id===eventPort.reqId).acceptance}];
   return packet({status:'found',note:'',marketReferences:[],questions:[],routes:[route]});
  }
  if(stage===stages.review)return packet({checks:input.candidates.map(({route})=>{
   if(rejectPush&&route.implementation.component===telemetry[0].model)
    return routeReview(route.id,rejectedFit,{verdict:'unsupported',pathMedia:[{pathId:'terminal-records',kind:'external-unknown'}]});
   return routeReview(route.id,route.capability,{platformRoles:terminalReview([
   {direction:'to-terminal',requirementIds:[eventPort.reqId],board:route.implementation.component,terminal:'已有接收终端',payload:'每次转动的时间戳和增量',
    requiredCapability:'读走逐次原始事件。',confirmation:'documented',components:[route.implementation.component],evidenceRefs:['interface-2']}],['在实际终端上转动并核对记录。'],['terminal-records'])});})});
  unexpected.push(stage);throw Error('unexpected '+stage);
 };
 async function request(intake){
  const req=new Request('https://offline.example/api/design',{method:'POST',body:JSON.stringify({action:'discuss',provider:'openai-api',prompt:text,intakeSessionId:sessionId,...(intake?{intake}:{})})});
  const res=await runIntakeRequest(req,env,(http,scope)=>routedDiscussion(http,scope,{run:(req,scoped)=>design(req,scoped,send)})),reply=await res.json();
  assert.deepEqual(unexpected,[]);return {status:res.status,reply};
 }
 return {request,calls,downloads,docs,env,send};
}

for(const success of telemetry){
 test('public intake stops at the first interface strategy with downloadable raw records: '+success.id,async()=>{
  const f=telemetryFixture(success.id),{status,reply}=await f.request();
  assert.equal(status,200,JSON.stringify(reply));assert.equal(reply.decision,'ready',JSON.stringify(reply.message));
  const inspected=telemetry.slice(0,telemetry.indexOf(success)+1);
  assert.deepEqual(f.calls.map(c=>c.stage),[stages.intent,stages.plan,...inspected.map(()=>stages.combined),stages.assembly,stages.review]);
  assert.deepEqual(f.downloads,inspected.map(s=>s.url));
  const summary=reply.intake.componentResearch.integratedModule;
  assert.deepEqual(summary.plannedStrategies,strategies);assert.equal(summary.selectedStrategyId,success.id);
  assert.deepEqual(summary.attempts.map(a=>a.strategyId),inspected.map(s=>s.id));
  for(const [i,s] of inspected.entries()){
   const call=f.calls.filter(c=>c.stage===stages.combined)[i],attempt=summary.attempts[i],verified=s===success;
   assert.equal(call.input.strategy.id,s.id);assert.equal(call.input.strategy.evidenceTarget,s.evidenceTarget);
   assert.equal(call.body.tool_choice,'required');assert.ok(call.body.tools.some(t=>t.type==='web_search'));
   assert.deepEqual(attempt.queries,[s.query]);assert.deepEqual(attempt.observedUrls,[s.url]);assert.equal(attempt.modelId,s.model);
   const ids=verified?roleIds:[rotate.id],quotes=verified?[rotate.quote,s.quote]:[rotate.quote];
   assert.deepEqual(attempt.coveredNeedIds,ids);assert.equal(attempt.status,verified?'matched':'partial');
   assert.deepEqual(attempt.receipts.map(r=>[r.needId,r.interfaceQuote,r.sourceUrl,r.sourceSha256]),ids.map((id,j)=>
    [id,quotes[j],s.url,createHash('sha256').update(f.docs.get(s.url)).digest('hex')]));
  }
  const [route]=reply.intake.routes,ports=[route.implementation,...route.additionalInterfaces];
  assert.deepEqual(ports.map(p=>[p.component,p.sourceUrl,p.interfaceQuote]),[[success.model,success.url,rotate.quote],[success.model,success.url,success.quote]]);
  assert.deepEqual([route.implementationEvidence,...route.implementationEvidence.additionalInterfaces].map(r=>r.interfaceQuote),[rotate.quote,success.quote]);
  assert.deepEqual(route.connectionPaths[0].sourceUrls,[success.url]);assert.equal(route.connectionPaths[0].transport,success.mechanism);
 });
}

test('a signed incomplete raw-export study retains both actual module investigations and only retries the missing role',async()=>{
 const f=telemetryFixture('neither'),{status,reply}=await f.request();
 assert.equal(status,200,JSON.stringify(reply));assert.equal(reply.decision,'unresolved',JSON.stringify(reply.message));
 assert.deepEqual(f.calls.map(c=>c.stage),[stages.intent,stages.plan,stages.combined,stages.combined,stages.single]);
 assert.equal(f.calls.at(-1).input.need.id,eventPort.id);
 const before=reply.intake.componentResearch.integratedModule;
 assert.deepEqual(before.attempts.map(a=>[a.strategyId,a.coveredNeedIds,a.receipts[0].sourceUrl]),telemetry.map(s=>[s.id,[rotate.id],s.url]));
 const resumed=telemetryFixture('neither'),retry=await resumed.request(reply.intake);
 assert.equal(retry.status,200,JSON.stringify(retry.reply));assert.equal(retry.reply.decision,'unresolved');
 assert.deepEqual(retry.reply.intake.componentResearch.integratedModule,before);
 assert.deepEqual(resumed.calls.map(c=>[c.stage,c.input.need?.id]),[[stages.single,eventPort.id]]);
});

test('the public discussion continues the alternate search after independent review rejects an otherwise documented module',async()=>{
 const f=telemetryFixture('poll',{rejectPush:true}),{status,reply}=await f.request();
 assert.equal(status,200,JSON.stringify(reply));assert.equal(reply.decision,'ready',JSON.stringify(reply.message));
 assert.deepEqual(f.calls.map(c=>c.stage),[stages.intent,stages.plan,stages.combined,stages.assembly,stages.review,stages.combined,stages.assembly,stages.review]);
 const lookups=f.calls.filter(c=>c.stage===stages.combined);
 assert.deepEqual(lookups.map(c=>c.input.strategy.id),['notify','poll']);
 const [prior]=lookups[1].input.priorAttempts;
 assert.equal(prior.strategy.id,'notify');assert.equal(prior.modelId,telemetry[0].model);
 assert.equal(prior.routeReview?.status,'rejected','the next lookup needs the specific reason why the documented first module failed');
 assert.ok(prior.routeReview.reason.includes(rejectedFit));
 assert.deepEqual(f.downloads,telemetry.map(s=>s.url));
 const summary=reply.intake.componentResearch.integratedModule,[first,second]=summary.attempts;
 assert.equal(summary.selectedStrategyId,'poll');
 assert.deepEqual([first.coveredNeedIds,second.coveredNeedIds],[roleIds,roleIds]);
 assert.equal(first.routeReview.status,'rejected');assert.ok(first.routeReview.reason.includes(rejectedFit));
 assert.equal(second.routeReview.status,'accepted');
 assert.deepEqual(reply.intake.routes[0].comparison.baselineComponents.map(row=>row.component),[telemetry[1].model]);
});

test('resuming between two research strategies reuses the checked primary interfaces without repeating the first lookup',async()=>{
 const snapshots=new Map(),sessionId=crypto.randomUUID();
 let interrupt=true;
 const store={read:async key=>snapshots.get(key)??null,update:async(key,fn)=>{
  const next=fn(snapshots.get(key)??{});
  if(interrupt&&next?.progress?.moduleSearch?.attempts?.[1]?.nativeStarted){
   interrupt=false;throw Error('offline fixture interrupted before the alternate native lookup');
  }
  snapshots.set(key,structuredClone(next));
 }};
 const initial=telemetryFixture('poll',{store,sessionId}),first=await initial.request();
 assert.notEqual(first.status,200,'the simulated checkpoint write must interrupt the discussion');
 assert.deepEqual(initial.calls.map(c=>c.stage),[stages.intent,stages.plan,stages.combined]);
 const state=[...snapshots.values()][0].progress.moduleSearch;
 assert.equal(state.attempts[0].status,'partial');assert.equal(state.attempts[0].units[0].doc.interfaceQuote,rotate.quote);
 const resumed=telemetryFixture('poll',{store,sessionId}),{status,reply}=await resumed.request();
 assert.equal(status,200,JSON.stringify(reply));assert.equal(reply.decision,'ready',JSON.stringify(reply.message));
 assert.deepEqual(resumed.calls.map(c=>c.stage),[stages.combined,stages.assembly,stages.review]);assert.equal(resumed.calls[0].input.strategy.id,'poll');
 assert.deepEqual(resumed.downloads,[telemetry[1].url]);
 const [initialReceipt]=reply.intake.componentResearch.integratedModule.attempts[0].receipts;
 assert.equal(initialReceipt.sourceSha256,state.attempts[0].units[0].doc.sourceSha256);
});

test('the search scheduler skips a duplicate strategy ID in a saved plan, then purchases only the genuinely different lookup',async()=>{
 const alias='same-push-with-another-id';
 const savedPlan={...rotaryPlan,implementationBasis:{...rotaryPlan.implementationBasis,
  researchStrategies:[strategies[0],{...strategies[0],id:alias},strategies[1]]}};
 const f=telemetryFixture('poll',{strategyAliases:{[alias]:'notify'}});
 const state={plan:savedPlan};
 await compareIntegratedModule({plan:savedPlan,requirements,sources:[{id:'prompt',answer:prompt}],state,
  sameNeed:(a,b)=>a?.id===b.id,save:async patch=>Object.assign(state,patch)},f.env,f.send,new AbortController().signal);
 const lookups=f.calls.filter(call=>call.stage===stages.combined);
 assert.deepEqual(lookups.map(call=>call.input.strategy.id),['notify','poll']);
 assert.ok(lookups.every(call=>call.body.tool_choice==='required'&&call.body.tools.some(t=>t.type==='web_search')));
 assert.deepEqual(f.downloads,telemetry.map(s=>s.url));
 const report=publicModuleSearch(state.moduleSearch);
 assert.deepEqual(report.attempts.map(a=>[a.strategyId,a.status]),[['notify','partial'],['poll','matched']]);
 assert.equal(report.selectedStrategyId,'poll');
});

test('public intake joins each alternate export method with its shared sensor without requiring both exports',async()=>{
 const outletIds=['notify-events','read-fifo'];
 const ports=telemetry.map((s,i)=>({...eventPort,id:outletIds[i],role:s.mechanism,quote:s.evidenceTarget}));
 const options=telemetry.map((s,i)=>({id:s.id+'-route',mechanism:s.mechanism,useImpact:s.evidenceTarget,needIds:[rotate.id,outletIds[i]]}));
 const shared={id:'check-input',needIds:[rotate.id],routeOptionIds:[],mechanism:'旋钮的编码器读取实际转动',
  evidenceTarget:'确认可读出相邻转动的方向和增量。'};
 const strategies=[shared,...telemetry.map((s,i)=>({id:s.id,mechanism:s.mechanism,evidenceTarget:s.evidenceTarget,
  needIds:[outletIds[i]],routeOptionIds:[options[i].id]}))];
 const plan={...rotaryPlan,needs:listed([rotate,...ports]),routeOptions:options,
  assessment:rotaryPlan.assessment.map(row=>row.requirementId===eventPort.reqId?{...row,needIds:outletIds}:row),
  implementationBasis:{implementationChoices:[{...rotaryPlan.implementationBasis.implementationChoices[0],needIds:outletIds}],researchStrategies:strategies}};
 const f=telemetryFixture('poll',{plan}),{status,reply}=await f.request();
 assert.equal(status,200,JSON.stringify(reply));assert.equal(reply.decision,'ready',JSON.stringify(reply.message));
 assert.deepEqual(f.calls.map(c=>c.stage),[stages.intent,stages.plan,stages.combined,stages.combined,stages.assembly,stages.review]);
 const searches=f.calls.filter(c=>c.stage===stages.combined),summary=reply.intake.componentResearch.integratedModule;
 assert.deepEqual(f.downloads,telemetry.map(s=>s.url));
 assert.deepEqual(summary.plannedStrategies,strategies);assert.equal(summary.selectedStrategyId,'poll');
 for(const [i,c] of searches.entries()){
  const expected=options[i],s=telemetry[i],attempt=summary.attempts[i];
  assert.equal(c.body.tool_choice,'required');assert.ok(c.body.tools.some(t=>t.type==='web_search'));
  assert.equal(c.input.strategy.id,s.id);
  assert.deepEqual(c.input.strategy.needIds,[outletIds[i]]);assert.deepEqual(c.input.focusNeedIds,[outletIds[i]]);
  assert.deepEqual(c.input.needs.map(n=>n.id),expected.needIds);
  assert.deepEqual(c.input.sharedFocus.map(f=>[f.id,f.needIds,f.evidenceTarget]),[[shared.id,shared.needIds,shared.evidenceTarget]]);
  assert.deepEqual(c.input.applicableUses.map(o=>o.id),[expected.id]);
  assert.deepEqual(c.input.strategy.routeOptionIds,[expected.id]);
  assert.deepEqual(attempt.needIds,expected.needIds);
  assert.deepEqual(attempt.sharedFocusIds,[shared.id]);
  const covered=i===0?[rotate.id]:expected.needIds;
  assert.equal(attempt.status,i===0?'partial':'matched');
  assert.deepEqual(attempt.coveredNeedIds,covered);
  assert.deepEqual(attempt.queries,[s.query]);assert.deepEqual(attempt.observedUrls,[s.url]);
  const digest=createHash('sha256').update(f.docs.get(s.url)).digest('hex');
  assert.deepEqual(attempt.receipts.map(r=>[r.needId,r.interfaceQuote,r.sourceUrl,r.sourceSha256]),
   covered.map(id=>[id,id===rotate.id?rotate.quote:s.quote,s.url,digest]));
 }
 const built=f.calls.find(c=>c.stage===stages.assembly).input;
 assert.deepEqual(built.plan.routeOptions.map(o=>o.id),[options[1].id]);
 assert.deepEqual(built.units.map(u=>[u.needId,u.modelId,u.implementation.sourceUrl]),options[1].needIds.map(id=>[id,telemetry[1].model,telemetry[1].url]));
 assert.deepEqual(reply.intake.routes.map(r=>r.id),[options[1].id]);
 assert.deepEqual(reply.intake.routes[0].comparison.baselineComponents.map(c=>c.component),[telemetry[1].model]);
});
