import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {routedDiscussion} from './design-provider.mjs';
import {design} from './design.mjs';
import {routeReview,terminalReview} from './test-fixtures/intake-route-review.mjs';

const interpret='hardware_clarification',planStage='hardware_intake_baseline_plan',componentStage='hardware_intake_component',
 build='hardware_intake_assembly',gapStage='hardware_intake_gap_repair',review='hardware_intake_route_review';
const inputPart={id:'lid-contact',component:'LC-48',kind:'signal',url:'https://manufacturer.example/LC-48',
 quote:'Opening the cover sends a lid-open event over the BLE notification characteristic.',function:'sensing',work:'读取展柜开盖状态。'};
const vibPart={id:'vibration-drive',component:'HV-77',kind:'command',url:'https://manufacturer.example/HV-77',
 quote:'Drive the enable input high to activate the haptic motor.',function:'actuation',work:'让握把产生可察觉的振动。'};
const lampPart={id:'visible-output',component:'SL-53',kind:'command',url:'https://manufacturer.example/SL-53',
 quote:'Driving IN high lights the indicator.',function:'actuation',work:'让台面指示灯亮起。'};
const parts=[inputPart,vibPart,lampPart];
const doc=p=>Buffer.from('<main><h1>'+p.component+'</h1><p>'+p.quote+'</p></main>');
const port=p=>({kind:'module',component:p.component,interfaceKind:p.kind,interfaceDescription:p.work,projectWork:p.work,sourceUrl:p.url,interfaceQuote:p.quote});
const need=(part,id)=>({id:part.id,role:part.work,requiredInterface:part.work,deviceUse:'dedicated-hardware',physicalFunction:part.function,
 existingModel:'',existingSourceIds:[],requirementIds:[id],necessity:'失去这个物理接口后无法满足所需现场交互。',simplerAlternative:'通用终端只能显示数据或下达命令。'});
const req=(id,text,acceptance)=>({id,kind:'goal',text,acceptance,sourceIds:['prompt']});
const opening=req('opened','记录开盖。','开盖时记录一条带时间的状态变化。');
const delivery=req('delivery','把开盖记录发到终端。','开盖后，用户自己的终端收到并显示这次开盖的时间。');
const buzz=req('buzz','盖子打开时握把要振动。','开盖后手放在握把上能感到一次振动。');
const lamp=req('lamp','打开盖子时台面指示灯亮起。','开盖后可看见台面指示灯亮起。');
const proofPart=(p,r)=>({component:p.component,origin:'new',requirementIds:[r.id],contribution:p.work});

function harness(records,{diagnose,sourceOverride,assemblyStatus='found'}={}){
 const prompt=records.map(r=>r.text).join(''),outcome={status:'stated',description:prompt};
 const trace=[],downloads=[],unexpected=[];
 const source={plan:'已有终端可以显示收到的信息。',physicalGapIds:records.filter(r=>r.id!=='delivery').map(r=>r.id),physicalSource:'missing',reason:'展柜的开盖状态需要专用输入。'};
 const plan={status:'research',baseline:'用一个有 BLE 通知接口的位置模组记录展柜状态。',withoutNewHardware:source,routeOptions:[],note:'',
  needs:[need(inputPart,opening.id)],assessment:records.map(r=>({requirementId:r.id,baselineContribution:r.text,needIds:r.id===opening.id?[inputPart.id]:[]}))};
 const route={id:'cabinet',name:'展柜开盖记录',capability:plan.baseline,useImpact:'和平时一样打开盖子。',implementation:port(inputPart),additionalInterfaces:[],
  sources:[{url:inputPart.url}],softwareDependencies:[],
  connectionPaths:records.some(r=>r.id===delivery.id)?[{id:'ble-events',requirementIds:['delivery'],from:'专用开盖模块的 BLE 服务',
   to:'用户现有的接收终端',medium:'hybrid',transport:'BLE notifications',targetStatus:'unknown',targetModel:'',
   permissions:['目标终端需要允许蓝牙通知。'],sourceUrls:[inputPart.url],acceptance:delivery.acceptance}]:[],capabilityHandoffs:[],
  comparison:{mechanism:'盖子转动时位置模块发出事件。',withoutNewHardware:source,baseline:plan.baseline,supportingItems:[],
   baselineComponents:[proofPart(inputPart,opening)],additions:[],requirementChecks:records.map(r=>r.id===opening.id
    ?{requirementId:r.id,status:'covered',gapKind:'none',reason:'位置模块发出可读取的开盖事件。'}
    :{requirementId:r.id,status:'gap',gapKind:r.id==='delivery'?'interface':'action',reason:r.acceptance})}};
 const env={OPENAI_MODEL:'offline-fixture',OPENAI_API_KEY:'offline-only',INTAKE_SOURCE_FETCH:async url=>{
  downloads.push(url);const p=parts.find(p=>p.url===url);if(!p){unexpected.push('unrecognized download '+url);throw Error('offline fixture has no such document');}
  return {url,bytes:doc(p),contentType:'text/html'};
 }};
 const send=async(_url,options)=>{
  const body=JSON.parse(options.body),stage=body.text.format.name;
  const input=typeof body.input==='string'?JSON.parse(body.input):undefined;
  trace.push({stage,body,input});
  let value,events=[];
  if(stage===interpret)value={outcome,requirements:records,routeReview:'research',questions:[],unappliedAnswers:[],supersededRequirements:[],reuseComparisons:[]};
  else if(stage===planStage)value=plan;
  else if(stage===componentStage){
   const requested=input.need,p=parts.find(p=>p.id===requested.id);
   if(!p){unexpected.push('unknown research need '+requested.id);throw Error('unknown need');}
   const evidence=port(p),source=sourceOverride?.(p)??{url:p.url,quote:p.quote};
   events=[{type:'web_search_call',status:'completed',action:{type:'search',queries:[p.work],sources:[{url:p.url}]}}];
   value={candidates:[{kind:'module',component:p.component,modelId:p.component,interfaceKind:p.kind,interfaceDescription:evidence.interfaceDescription,projectWork:evidence.projectWork,sources:[source]}],reason:'候选及接口有厂商资料。'};
  }else if(stage==='hardware_intake_quote_repair'){
   assert.ok(!body.tools?.length);
   value={references:[{documentId:'unobserved',quote:vibPart.quote}]};
  }else if(stage===build)value={status:assemblyStatus,note:'尚未确认整条路线。',routes:[route],questions:[],marketReferences:[]};
  else if(stage===gapStage)value={resolution:diagnose(input,trace.filter(c=>c.stage===gapStage).length)};
  else if(stage===review){
   const platformRoles=records.includes(delivery)?terminalReview([{direction:'to-terminal',requirementIds:[delivery.id],
    board:inputPart.component,terminal:'现有接收终端',payload:'BLE 开盖事件',requiredCapability:'接收开盖通知并标记时间。',
    confirmation:'documented',components:[inputPart.component]}],['在目标终端授权蓝牙，验证开盖后能收到通知。'],['ble-events']):undefined;
   value={checks:[routeReview(route.id,'逐件资料支持本路线所需的物理功能。',{platformRoles})]};
  }
  else {unexpected.push(stage);throw Error('unexpected stage '+stage);}
  return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[...events,{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 };
 const run=async(intake)=>{
  const request=new Request('https://test.example/api/design',{method:'POST',body:JSON.stringify({action:'discuss',provider:'openai-api',prompt,...(intake?{intake}:{})})});
  const res=await routedDiscussion(request,env,{run:(req,scope)=>design(req,scope,send)}),reply=await res.json();
  assert.deepEqual(unexpected,[]);return {status:res.status,reply};
 };
 return {run,trace,route,downloads};
}
const downstream=(responsibility='downstream-software')=>({decision:'downstream',evidenceId:'E1',responsibility,
 expectedOutput:'真实目标终端上的开盖记录。',prerequisite:'接收端启用蓝牙通知且获得授权。',verification:delivery.acceptance,
 reason:'位置模块已有可用的开盖通知，剩余工作是向用户终端送达。'});
const physical=(part,id)=>({decision:'research-one',need:need(part,id),reason:'该动作需要独立且可核实的物理输出。'});

test('late delivery gaps are handed to software or platform access without sourcing another device',async()=>{
 for(const [responsibility,kind] of [['downstream-software','software'],['platform-access','platform-access']]){
  const h=harness([opening,delivery],{diagnose:()=>downstream(responsibility)});
  const {status,reply}=await h.run();assert.equal(status,200);assert.equal(reply.decision,'ready',JSON.stringify(reply));
  assert.deepEqual(h.trace.map(c=>c.stage),[interpret,planStage,componentStage,build,gapStage,review]);
  const diagnostic=h.trace.find(c=>c.stage===gapStage);
  assert.deepEqual(diagnostic.body.tools??[],[]);assert.equal(diagnostic.input.evidence[0].sourceUrl,inputPart.url);
  assert.deepEqual([diagnostic.input.issue.code,diagnostic.input.issue.requirementId,diagnostic.input.issue.gapKind],['uncovered-physical-gap','delivery','interface']);
  assert.equal(diagnostic.input.requirement.acceptance,delivery.acceptance);
  const [saved]=reply.intake.routes;
  assert.deepEqual(saved.implementation,h.route.implementation);assert.deepEqual(saved.additionalInterfaces??[],[]);
  assert.deepEqual(saved.comparison.additions,[]);assert.deepEqual(h.downloads,[inputPart.url]);
  const check=saved.comparison.requirementChecks.find(c=>c.requirementId==='delivery');
  assert.equal(check.gapKind,kind);
  const transfer=saved.capabilityHandoffs.find(h=>h.requirementIds.includes('delivery'));
  assert.equal(transfer.responsibility,responsibility);assert.ok(transfer.acceptance.includes(delivery.acceptance));
  assert.ok(transfer.prerequisite.trim());assert.deepEqual(saved.connectionPaths,h.route.connectionPaths);
 }
});

test('a genuine missing physical output triggers one narrow lookup and preserves the original interface and receipt',async()=>{
 const h=harness([opening,buzz],{diagnose:()=>physical(vibPart,buzz.id)});
 const {status,reply}=await h.run();assert.equal(status,200);assert.equal(reply.decision,'ready',JSON.stringify(reply));
 const lookups=h.trace.filter(c=>c.stage===componentStage);assert.deepEqual(lookups.map(c=>c.input.need.id),[inputPart.id,vibPart.id]);
 assert.equal(h.trace.filter(c=>c.stage===build).length,1);assert.equal(h.trace.filter(c=>c.stage===review).length,1);
 const [saved]=reply.intake.routes;
 assert.deepEqual(saved.implementation,h.route.implementation);assert.deepEqual(saved.additionalInterfaces,[port(vibPart)]);
 assert.deepEqual(saved.comparison.baselineComponents,h.route.comparison.baselineComponents);
 assert.deepEqual(saved.comparison.additions.map(row=>[row.component,row.requirementIds]),[[vibPart.component,[buzz.id]]]);
 for(const [p,evidence] of [[inputPart,saved.implementationEvidence],[vibPart,saved.implementationEvidence.additionalInterfaces[0]]]){
  assert.equal(evidence.sourceUrl,p.url);assert.equal(evidence.interfaceQuote,p.quote);
  assert.equal(evidence.sourceSha256,createHash('sha256').update(doc(p)).digest('hex'));
 }
 assert.deepEqual(h.downloads,[inputPart.url,vibPart.url]);
});


test('fabricated evidence, a made-up target model and an unobserved late source cannot become signed hardware or software claims',async()=>{
 for(const resolution of [{...downstream(),evidenceId:'E404'},{...downstream(),sourceUrl:'https://unobserved.example/claim'},
  {...downstream('platform-access'),targetModel:'Terminal-99'}]){
  const h=harness([opening,delivery],{diagnose:()=>resolution}),r=await h.run();
  assert.equal(r.status,200);assert.equal(r.reply.decision,'unresolved');assert.deepEqual(r.reply.intake.routes,[]);
  assert.deepEqual(h.trace.filter(c=>c.stage===componentStage).map(c=>c.input.need.id),[inputPart.id]);
  assert.ok(h.trace.some(c=>c.stage===gapStage));assert.ok(!h.trace.some(c=>c.stage===review));
 }
 const falseRecommendation=physical(vibPart,buzz.id);
 falseRecommendation.need.existingModel='Terminal-99';
 const owned=harness([opening,buzz],{diagnose:()=>falseRecommendation}),blocked=await owned.run();
 assert.equal(blocked.status,200);assert.equal(blocked.reply.decision,'unresolved');
 assert.equal(owned.trace.filter(c=>c.stage===componentStage).length,1);
 const fakeUrl='https://unobserved.example/fake-actuator-data';
 const h=harness([opening,buzz],{diagnose:()=>physical(vibPart,buzz.id),sourceOverride:p=>p===vibPart?{url:fakeUrl,quote:p.quote}:null});
 const r=await h.run();assert.equal(r.status,200);assert.equal(r.reply.decision,'unresolved');assert.deepEqual(r.reply.intake.routes,[]);
 assert.deepEqual(h.trace.filter(c=>c.stage===componentStage).map(c=>c.input.need.id),[inputPart.id,vibPart.id]);
 assert.ok(!h.downloads.includes(fakeUrl));assert.ok(!r.reply.intake.researchSources.some(s=>s.url===fakeUrl));
});

test('two independent late hardware gaps share a single extra search, including a retry of the signed unresolved work',async()=>{
 const h=harness([opening,buzz,lamp],{diagnose:input=>input.issue.requirementId===buzz.id?physical(vibPart,buzz.id):physical(lampPart,lamp.id)});
 const first=await h.run();assert.equal(first.status,200);assert.equal(first.reply.decision,'unresolved');
 assert.deepEqual(first.reply.intake.routes,[]);assert.ok(first.reply.intake.rejectedRoutes.some(r=>r.reason.trim()));
 const late=()=>h.trace.filter(c=>c.stage===componentStage&&c.input.need.id!==inputPart.id).map(c=>c.input.need.id);
 assert.equal(late().length,1);assert.ok([vibPart.id,lampPart.id].includes(late()[0]));
 const retry=await h.run(first.reply.intake);
 assert.equal(retry.status,200);assert.equal(retry.reply.decision,'unresolved');
 assert.equal(late().length,1,'the signed recheck cannot replenish the one late-research slot');
});


test('an unresolved assembly can diagnose a located gap, but cannot approve an unchanged draft on its own',async()=>{
 const h=harness([opening,buzz],{assemblyStatus:'unresolved',diagnose:()=>physical(vibPart,buzz.id)});
 const repaired=await h.run();assert.equal(repaired.reply.decision,'ready',JSON.stringify(repaired.reply));
 assert.deepEqual(h.trace.filter(c=>c.stage===componentStage).map(c=>c.input.need.id),[inputPart.id,vibPart.id]);
 assert.equal(h.trace.filter(c=>c.stage===review).length,1);
 assert.deepEqual(repaired.reply.intake.routes[0].additionalInterfaces,[port(vibPart)]);
 const other=harness([opening],{assemblyStatus:'unresolved'}),stopped=await other.run();
 assert.equal(stopped.reply.decision,'unresolved');assert.deepEqual(stopped.reply.intake.routes,[]);
 assert.ok(!other.trace.some(c=>[gapStage,review].includes(c.stage)));
});
