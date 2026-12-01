import {fixtureDocumentAnswer} from './test-fixtures/document-reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {design} from './design.mjs';
import {routedDiscussion} from './design-provider.mjs';
import {readDesignRequest} from './design-conversation.mjs';
import {selectParts} from './part-sourcing.mjs';
import {engineeringIntake,requirementPlanIssues} from './part-selection.mjs';
import {bindRequirements,assessRequirements} from './design-requirements.mjs';
import {routeReview,terminalReview} from './test-fixtures/intake-route-review.mjs';

// Synthetic manuals only. Neither transport requires an actual device or network.
const manufacturer='Copper Labs',radioModel='CL-R1',loggerModel='CL-L4';
const urlOf=id=>'https://copperlabs.example/manual/'+id;
const temperature='Read the temperature in degrees Celsius once per minute.';
const file='Retains 48 hours of timestamped readings without a host; exports the complete CSV over Bluetooth GATT file transfer.';
const radio='The board has a Bluetooth 5.2 radio.';
const choiceQuote='用常开的家中网关接收，或者早上带手机来无线读取，这两种都可以。';
const prompt='给橱柜做一个小探头，每分钟记一次温度，早上在手机上看整晚的记录。手机夜里不放在柜子旁。'+choiceQuote;
const requirements=[{id:'history',kind:'goal',text:'早上用手机查看每分钟的温度历史。',sourceIds:['prompt'],acceptance:'手机夜里不在附近，早上仍能读到整晚逐分钟的温度记录。'}];
const nearCheck='手机整晚不在场，早上用目标手机连接蓝牙并读取完整的 8 小时（480 个有时间戳的温度值）。';
const roles=[
 {id:'sample',role:'测量逐分钟温度',requiredInterface:'读出每分钟的温度',physicalFunction:'sensing'},
 {id:'export',role:'留存并导出完整记录',requiredInterface:'手机不在场时记录可保留到早上并导出',physicalFunction:'communication'}
];
const needIds=roles.map(n=>n.id),requirementIds=['history'];
const options=[
 {id:'gateway',mechanism:'每分钟向常开网关发送读数，由网关存储',useImpact:'手机不在附近也有记录。',needIds},
 {id:'near',mechanism:'探头本机存储，早上通过蓝牙读取',useImpact:'早上把手机带到探头旁读取。',needIds}
];
const choice={requirementId:'history',needIds,mode:'any-of',options:['用常开的家中网关接收','早上带手机来无线读取'],sourceId:'prompt',quote:choiceQuote};
const plan={status:'research',baseline:'由同一个独立探头获取温度，采用一条有证据的留存与读取路径。',note:'',
 withoutNewHardware:{plan:'已有终端能查看记录。',physicalSource:'missing',reason:'橱柜内还没有提供温度的专用探头。',physicalGapIds:requirementIds},
 assessment:[{requirementId:'history',baselineContribution:'取得整晚的温度数据并读出。',needIds}],
 needs:roles.map(r=>({...r,deviceUse:'dedicated-hardware',requirementIds,necessity:r.requiredInterface,simplerAlternative:'只有此功能确实存在，才能读到整晚数据。',existingModel:'',existingSourceIds:[]})),
 routeOptions:options,moduleSeparations:[],implementationBasis:{implementationChoices:[choice],researchStrategies:options.map(o=>({
  id:o.id,needIds,routeOptionIds:[o.id],mechanism:o.mechanism,evidenceTarget:o.id==='gateway'?'网关持续接收带时间戳的温度值。':'本地记录容量及批量输出记录的物理接口。'
 }))}};
const page=(model,passages)=>Buffer.from('<html><head><meta property="og:site_name" content="'+manufacturer+'"></head><body><main><h1>'+model+'</h1><p>Manufacturer: '+manufacturer+'</p>'+passages.map(p=>'<p>'+p+'</p>').join('')+'</main></body></html>');
const manuals=new Map([[urlOf(radioModel),page(radioModel,[temperature,radio])],[urlOf(loggerModel),page(loggerModel,[temperature,file])]]);
const fetchSource=async url=>{assert.ok(manuals.has(url),'unexpected source '+url);return {url,bytes:manuals.get(url),contentType:'text/html'};};
const env={OPENAI_API_KEY:'offline-test',OPENAI_MODEL:'fixture',INTAKE_SOURCE_FETCH:fetchSource};
const request=(action,intake)=>new Request('https://bench.example/api/design',{method:'POST',body:JSON.stringify({action,prompt,provider:'openai-api',...(intake?{intake}:{})})});
const response=(value,search)=>Response.json({status:'completed',model:'fixture',output:[...(search?[{type:'web_search_call',status:'completed',
 action:{type:'search',queries:[search.query],sources:search.urls.map(url=>({url}))}}]:[]),{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
const interfaceRow=(r,optionId,model,quote)=>({needId:r.id,interfaceKind:'signal',interfaceDescription:r.requiredInterface,projectWork:r.role,
 sourceUrl:urlOf(model),interfaceQuote:quote,optionIds:[optionId]});
function route(units,option){
 const [sample,stored]=units.map(u=>u.implementation);
 const model=sample.component,near=option.id==='near';
 const acceptance=near?nearCheck:'手机整晚不在附近，验证网关能收到并存下 480 个带时间戳的温度值，早上用手机读取。';
 return {id:option.id,name:option.mechanism,capability:option.mechanism,useImpact:option.useImpact,sources:[{url:urlOf(model)}],
  implementation:sample,additionalInterfaces:[stored],softwareDependencies:[],
  connectionPaths:[{id:near?'read-file':'gateway-telemetry',requirementIds,from:model,to:'用户的手机',medium:'hybrid',transport:near?'Bluetooth GATT file transfer':'网关转发',targetStatus:'unknown',
   targetModel:'',permissions:[near?'手机需要读 蓝牙传输的权限。':'网关需要连接探头的权限。'],sourceUrls:[urlOf(model)],acceptance}],
  capabilityHandoffs:[{requirementIds,hardwareInput:near?'带时间戳的 CSV 温度记录':'探头发给网关的温度值',expectedOutput:'手机上的整晚温度记录',
   responsibility:'downstream-software',prerequisite:'',acceptance,sourceUrls:[]}],
  comparison:{mechanism:option.mechanism,withoutNewHardware:plan.withoutNewHardware,baseline:option.mechanism,
   baselineComponents:[{component:model,origin:'new',requirementIds,contribution:option.mechanism}],
   supportingItems:[],additions:[],requirementChecks:[{requirementId:'history',status:'covered',gapKind:'none',
    reason:near?'本机容量大于一夜，提供带时间戳数据文件。':'提出由无线网关接收温度并存储。'}]}};
}
const part={model:loggerModel,name:'温度记录模块',spec:'48小时缓存，蓝牙文件导出',kind:'purchase',qty:1,placement:'mounted',role:'internal',purpose:'测温并保存一夜记录'};
const proposal={name:'橱柜温度记录器',summary:'读取温度历史。',requirements:['保留整晚有时间戳的数据。'],parts:[part],
 motionRequirements:{minRotaryAxes:0,minLinearAxes:0,minSerialRotaryDepth:0},
 architecture:[{subsystem:'记录',rationale:'探头记录并导出。',interfaces:'蓝牙数据文件',motion:null,members:[{model:part.model,kind:part.kind,role:part.role,placement:part.placement,deviceUse:'product-core'}]}],
 modulePlan:{projectFunction:'在手机查看温度曲线。',coreParts:[{partIndex:0,use:'documented-module',projectWork:part.purpose,sourceUrl:urlOf(loggerModel),interfaceQuote:file,userQuote:''}]},
 requirementPlan:[{requirementId:'history',disposition:'implements',routeIds:['near'],partIndices:[0],implementation:'探头存储温度记录，早上在手机读取。'}]};

for(const missing of ['source','role-fit'])test('public intake falls back to a buffered local export after '+missing+' fails; one branch feeds BOM and hardware acceptance',async()=>{
 const searches=[],seenStages=[];
 async function send(_url,{body}){
  const req=JSON.parse(body),stage=req.text.format.name,input=typeof req.input==='string'&&!req.input.startsWith(prompt)?JSON.parse(req.input):null;
  if(stage==='hardware_document_reading')return fixtureDocumentAnswer(req);
  seenStages.push(stage);
  if(stage==='hardware_clarification')return response({outcome:{status:'stated',description:prompt},requirements,routeReview:'research',reuseComparisons:[],unappliedAnswers:[],supersededRequirements:[],questions:[]});
  if(stage==='hardware_intake_baseline_plan')return response(plan);
  if(stage==='hardware_intake_integrated_module'){
   const id=input.strategy.id;searches.push(id);assert.equal(req.tool_choice,'required');
   const gateway=id==='gateway',model=gateway?radioModel:loggerModel;
   const interfaces=[interfaceRow(roles[0],id,model,temperature)];
   if(!gateway||missing==='role-fit')interfaces.push(interfaceRow(roles[1],id,model,gateway?radio:file));
   return response({modelId:model,manufacturer,interfaces,reason:gateway?'手册只有测温及无线版本，没有网关收发数据的接口。':'存储容量和导出文件均有原文。'},
    {query:input.strategy.evidenceTarget,urls:[urlOf(model)]});
  }
  if(stage==='hardware_intake_component')return response({candidates:[],reason:'网关路线没有连续记录与交付的文档。'},{query:'documented gateway temperature export',urls:[]});
  if(stage==='hardware_intake_assembly'){
   assert.equal(input.plan.routeOptions.length,1);
   const [option]=input.plan.routeOptions,expected=option.id==='near'?loggerModel:radioModel;
   assert.deepEqual(input.units.map(u=>u.implementation.component),[expected,expected]);
   return response({status:'found',note:'',marketReferences:[],questions:[],routes:[route(input.units,option)]});
  }
  if(stage==='hardware_intake_route_review'){
   if(input.candidates[0].route.id==='gateway'){
    const reason='无线规格不证明有网关可读取的温度协议，手机夜里不在场时没有已证实的记录路径。';
    const transfer={direction:'to-terminal',board:radioModel,terminal:'手机经网关',payload:'温度历史',requiredCapability:'完整的夜间温度记录',
     requirementIds,confirmation:'insufficient',components:[radioModel],evidenceRefs:['interface-2']};
    return response({checks:[routeReview('gateway',reason,{userOutcome:{status:'misaligned',reason,pendingChecks:[]},
     platformRoles:{mode:'terminal-analysis',status:'unsupported',reason,transfers:[transfer],pendingChecks:[],pathMedia:[{pathId:'gateway-telemetry',kind:'external-unknown'}]}})]});
   }
   const transfers=[{direction:'to-terminal',board:loggerModel,terminal:'手机',payload:'带时间戳的整晚温度 CSV',requiredCapability:'存储至少 8 小时并批量导出',
    requirementIds,confirmation:'conditional',components:[loggerModel],evidenceRefs:['interface-2']}];
   return response({checks:[routeReview('near','已核得探头存储与导出接口。',{userOutcome:{status:'conditional',reason:'成件硬件可存储，手机上打开与查看要实测。',pendingChecks:[nearCheck]},platformRoles:terminalReview(transfers,[nearCheck],['read-file'])})]});
  }
  if(stage==='part_selection'){
   assert.deepEqual(input.intake.implementationChoices,[choice]);assert.deepEqual(input.intake.routes.map(r=>r.id),['near']);
   return response(proposal,{query:'CL-L4 storage reference',urls:[urlOf(loggerModel)]});
  }
  if(stage==='part_selection_review')return response({verdict:'accept',partIndices:[0],reason:'一台模块提供所选接口。',wirelessChecks:[{linkId:'near/transfer-1',medium:'wireless',boardPartIndex:0,sourceUrl:urlOf(loggerModel),reason:'本机缓存经蓝牙导出。'}],requirementChecks:[{requirementId:'history',verdict:'accept',reason:'本版物料可保存并导出带时间戳温度。'}]});
  throw Error(stage);
 }
 const res=await routedDiscussion(request('discuss'),env,{run:(req,scoped)=>design(req,scoped,send)});
 const body=await res.json();assert.equal(res.status,200,JSON.stringify({body,seenStages}));assert.equal(body.decision,'ready',JSON.stringify(body));
 assert.deepEqual(searches,['gateway','near']);
 assert.deepEqual(body.intake.componentResearch.integratedModule.attempts.map(a=>[a.strategyId,a.status]),[['gateway',missing==='source'?'partial':'matched'],['near','matched']]);
 assert.deepEqual(body.intake.routes.map(r=>r.id),['near']);
 assert.equal(seenStages.filter(stage=>stage==='hardware_intake_component').length,0);
 assert.equal(seenStages.filter(stage=>stage==='hardware_intake_route_review').length,missing==='role-fit'?2:1);
 assert.ok(body.intake.rejectedRoutes.some(r=>r.routeId==='gateway'));
 // Capture the signed specification handed to the very first public generation
 // call. Complete that same selection below using the explicit offline source fetch.
 const controller=new AbortController();
 const generationRequest=new Request(request('generate',body.intake),{signal:controller.signal});
 let handedOff;
 await design(generationRequest,env,async(_url,opts)=>{
  const call=JSON.parse(opts.body);
  assert.equal(call.text.format.name,'part_selection');
  handedOff=JSON.parse(call.input).intake;
  controller.abort();throw controller.signal.reason;
 });
 const ctx=await readDesignRequest(request('generate',body.intake),env);
 assert.deepEqual(handedOff,engineeringIntake(ctx.intake));assert.deepEqual(handedOff.implementationChoices,[choice]);
 ctx.intake=handedOff;
 const selected=await selectParts(ctx,env,send,new AbortController().signal,{fetchSource});
 assert.deepEqual(selected.parts.map(p=>[p.model,p.qty]),[[loggerModel,1]]);
 const [binding]=bindRequirements(ctx.intake,{...selected,selectedParts:selected.parts},{parts:selected.parts});
 assert.deepEqual(binding.routeIds,['near']);
 const transfer=binding.routeAssessments[0].platformRoles.transfers[0];
 assert.deepEqual(transfer.evidence.map(e=>e.interfaceQuote),[file]);
 const assessment={requirementId:'history',designStatus:'supported',note:'文件和容量有文档，体验待实测。',physicalCheck:nearCheck,evidenceIds:['interface:0'],
  hardwareCheck:{status:'conditional-access',reason:'目标手机的 蓝牙连接及访问权限待测。',evidenceIds:['interface:0']},
  transferChecks:[{transferId:transfer.transferId,status:'conditional',reason:'待目标手机读取。',evidenceIds:transfer.currentEvidenceIds,pendingCheck:nearCheck}]};
 const [record]=assessRequirements([binding],[assessment]);
 assert.equal(record.designStatus,'supported');assert.equal(record.hardwareCheck.status,'conditional-access');
 assert.equal(record.userOutcome.verification,'not-tested');assert.ok(record.userOutcome.pendingChecks.includes(nearCheck));
 assert.equal(record.platformRoles.transfers[0].finalDesign.status,'conditional');
});

test('exclusive deployments cannot be combined in a BOM; shared interfaces and newly verified replacements remain available',()=>{
 const iface=(model,quote)=>({kind:'module',component:model,sourceUrl:urlOf(model),interfaceQuote:quote});
 const shared=iface('Therm-1',temperature);
 const intake={version:1,requirements,componentResearch:{plan},routes:[
  {id:'near',implementation:iface(loggerModel,file),additionalInterfaces:[shared]},
  {id:'gateway',implementation:iface(radioModel,radio),additionalInterfaces:[shared]}]};
 const bill=(routeIds,model,quote)=>({...proposal,parts:[{...part,model}],requirementPlan:[{...proposal.requirementPlan[0],routeIds}],
  modulePlan:{...proposal.modulePlan,coreParts:[{...proposal.modulePlan.coreParts[0],sourceUrl:urlOf(model),interfaceQuote:quote}]}});
 assert.match(requirementPlanIssues(bill(['near','gateway'],loggerModel,file),intake).join(' '),/互斥/);
 assert.match(requirementPlanIssues(bill(['near'],radioModel,radio),intake).join(' '),/未选/);
 assert.deepEqual(requirementPlanIssues(bill(['near'],'Therm-1',temperature),intake),[]);
 assert.deepEqual(requirementPlanIssues(bill(['near'],'CL-R2',file),intake),[]);
 const sharedReadout={...intake,routes:intake.routes.map(r=>({...r,additionalInterfaces:[iface(r.id==='near'?'T-001':'T-002',temperature)]}))};
 assert.deepEqual(requirementPlanIssues(bill(['near'],'T-002',temperature),sharedReadout),[]);
 // A genuinely different output on a dual-capability board needs its own current selection source.
 assert.deepEqual(requirementPlanIssues(bill(['near'],radioModel,file),intake),[]);
 const independent={...intake,componentResearch:{plan:{routeOptions:[]}}};
 assert.deepEqual(requirementPlanIssues(bill(['near','gateway'],loggerModel,file),independent),[]);
});
