import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {researchAssemblyGap} from './intake-gap-component.mjs';
import {validateRoutes} from './intake-record.mjs';
import {selectedConnectionDelivery} from './device-connection.mjs';
import {fixtureDocumentAnswer} from './test-fixtures/document-reader.mjs';

const requirements=[
 {id:'signal',kind:'goal',text:'Light the indicator.',acceptance:'The indicator is visible.',sourceIds:['prompt']},
 {id:'opening',kind:'goal',text:'Detect a drawer opening.',acceptance:'A contact changes state when the drawer opens.',sourceIds:['prompt']}
];
const oldUrl='https://manufacturer.example/manual/LT-10',newUrl='https://manufacturer.example/manual/LV-27';
const oldQuote='Drive EN high to turn on the indicator.',newQuote='The normally open contact closes when the spring lever is depressed.';
const model='LV-27';
const oldCore={kind:'module',component:'LT-10',interfaceKind:'command',interfaceDescription:oldQuote,
 projectWork:'Drive the desk indicator.',sourceUrl:oldUrl,interfaceQuote:oldQuote};
const oldNeed={id:'desk-light',role:'Desk light',requiredInterface:'Visible output from a logic input.',
 requirementIds:['signal'],deviceUse:'dedicated-hardware',physicalFunction:'actuation',existingModel:'',existingSourceIds:[],
 necessity:'Feedback must be visible.',simplerAlternative:'A log gives no immediate indication.'};
const need={id:'travel-contact',role:'Measure the drawer opening',requiredInterface:'Contact closure from mechanical displacement.',
 requirementIds:['opening'],deviceUse:'dedicated-hardware',physicalFunction:'sensing',existingModel:'',existingSourceIds:[],
 necessity:'The indicator has no physical input.',simplerAlternative:'Manually switching the indicator does not detect the opening.'};
const start={physicalSource:'missing',plan:'Use the desk computer to log an event.',physicalGapIds:['signal','opening'],
 reason:'It has no indicator on the desk edge and no sensor on the drawer.'};
const baseline='Drive a visible desk indicator when commanded.';
const before={id:'drawer-feedback',name:'Drawer feedback',capability:'Indicates a detected drawer opening.',useImpact:'Open the drawer as usual.',
 sources:[{url:oldUrl}],implementation:oldCore,additionalInterfaces:[],softwareDependencies:[],connectionPaths:[],capabilityHandoffs:[],
 comparison:{mechanism:'A contact triggers a desk indicator.',withoutNewHardware:start,baseline,
  baselineComponents:[{component:oldCore.component,origin:'new',requirementIds:['signal'],contribution:oldCore.projectWork}],
  supportingItems:[],requirementChecks:[
   {requirementId:'signal',status:'covered',gapKind:'none',reason:'The claimed light has a documented command input.'},
   {requirementId:'opening',status:'gap',gapKind:'sensing',reason:'No existing component reads drawer travel.'}
  ],additions:[]}};
const plan={status:'research',baseline,note:'',withoutNewHardware:start,needs:[oldNeed],
 assessment:[{requirementId:'signal',baselineContribution:'The desk indicator shows a command.',needIds:[oldNeed.id]},
  {requirementId:'opening',baselineContribution:'No physical travel sensing in this baseline.',needIds:[]}],
 routeOptions:[]};
const issue={code:'uncovered-physical-gap',path:'comparison.requirementChecks[1]',requirementId:'opening',gapKind:'sensing'};
const context=()=>structuredClone({candidate:before,issue,need,requirements,plan,units:[],observedUrls:[oldUrl]});
const proposal={candidates:[{kind:'module',component:'Lever contact',modelId:model,interfaceKind:'signal',interfaceDescription:newQuote,
 projectWork:'Mount the lever on the drawer and use the contact transition to drive the indicator.',sources:[{url:newUrl,quote:newQuote}]}],
 reason:'The switch provides a discrete travel input.'};

function offline({part=proposal.candidates[0],documentText=part.sources[0].quote,lookup=need}={}){
 const url=part.sources[0].url;
 const bytes=Buffer.from('<main><h1>'+part.modelId+'</h1><p>'+documentText+'</p></main>');
 const choice={candidates:[part],reason:'The document describes the requested hardware interface.'};
 const calls=[],fetches=[];
 const env={OPENAI_MODEL:'offline-fixture',OPENAI_API_KEY:'offline-fixture',INTAKE_SOURCE_FETCH:async location=>{
  fetches.push(location);assert.equal(location,url);return {url:location,bytes,contentType:'text/html'};
 }};
 const send=async(_url,options)=>{
  const request=JSON.parse(options.body);calls.push(request);
  if(request.text.format.name==='hardware_document_reading')return fixtureDocumentAnswer(request);
  if(request.text.format.name==='hardware_intake_quote_repair'){
   assert.ok(!request.tools?.length);
   return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[{type:'message',content:[{type:'output_text',text:'{"references":[]}'}]}]});
  }
  assert.equal(request.text.format.name,'hardware_intake_component');
  assert.equal(request.tool_choice,'required');
  assert.equal(JSON.parse(request.input).need.id,lookup.id);
  return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[{type:'web_search_call',status:'completed',
   action:{type:'search',queries:[lookup.requiredInterface],sources:[{url}]}},
   {type:'message',content:[{type:'output_text',text:JSON.stringify(choice)}]}]});
 };
 return {calls,fetches,sha:createHash('sha256').update(bytes).digest('hex'),
  run:ctx=>researchAssemblyGap(ctx,env,send,new AbortController().signal)};
}

test('one physical gap adds one documented model and preserves the baseline and its primary interface',async()=>{
 const ctx=context(),h=offline();
 assert.throws(()=>validateRoutes([ctx.candidate],ctx.observedUrls,{requireImplementation:true,requirements}),
  error=>error.repairIssues?.some(i=>i.requirementId===issue.requirementId&&i.code===issue.code));
 const result=await h.run(ctx);
 assert.ok(result.candidate,result.reason);
 assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[newUrl]);
 assert.equal(result.unit.status,'verified');assert.equal(result.unit.needId,need.id);
 assert.equal(result.unit.doc.sourceSha256,h.sha);assert.equal(result.unit.interfaceQuote,newQuote);
 const route=result.candidate;
 assert.deepEqual(route.implementation,oldCore);
 assert.equal(route.comparison.baseline,baseline);assert.deepEqual(route.comparison.baselineComponents,before.comparison.baselineComponents);
 assert.deepEqual(route.comparison.requirementChecks,before.comparison.requirementChecks);
 assert.deepEqual(route.additionalInterfaces,[result.unit.implementation]);assert.equal(route.additionalInterfaces[0].component,model);
 assert.deepEqual(route.comparison.additions.map(a=>[a.component,a.requirementIds]),[[model,['opening']]]);
 assert.deepEqual(route.sources.map(s=>s.url),[oldUrl,newUrl]);
 assert.equal(result.plan.baseline,plan.baseline);assert.deepEqual(result.plan.needs.map(n=>n.id),[oldNeed.id,need.id]);
 assert.deepEqual(result.plan.needs[0],oldNeed);
 assert.doesNotThrow(()=>validateRoutes([route],[oldUrl,newUrl],{requireImplementation:true,requirements}));
 assert.deepEqual(ctx.candidate,before);assert.deepEqual(ctx.plan,plan);
});

test('a verified second document for a model already allocated to the baseline cannot add that model twice',async()=>{
 const ctx=context(),h=offline({part:{...proposal.candidates[0],modelId:oldCore.component}});
 const result=await h.run(ctx);
 assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[newUrl]);assert.ok(result.reason);
 assert.equal(result.unit.status,'verified');assert.equal(result.unit.modelId,oldCore.component);
 assert.equal(result.unit.doc.sourceSha256,h.sha);
 assert.ok(!result.candidate);assert.ok(!result.plan);
 assert.deepEqual(ctx.candidate,before);assert.deepEqual(ctx.plan,plan);
});

test('resuming the gap from its native-source and proposal checkpoint rechecks the bytes without another search',async()=>{
 const snapshots=[],first=offline();
 const saved=await first.run({...context(),onProgress:async progress=>snapshots.push(structuredClone(progress))});
 assert.ok(saved.candidate,saved.reason);assert.equal(first.calls.length,1);
 const checkpoint=snapshots.find(p=>p.nativeStarted&&p.partial?.proposal&&p.partial.status!=='verified'&&p.partial.observedUrls?.includes(newUrl));
 assert.ok(checkpoint,'the proposal and native URLs must be saved before the document check');
 const resumed=offline(),result=await resumed.run({...context(),prior:checkpoint});
 assert.ok(result.candidate,result.reason);assert.equal(resumed.calls.length,0);
 assert.deepEqual(resumed.fetches,[newUrl]);assert.equal(result.unit.doc.sourceSha256,resumed.sha);
 assert.deepEqual(result.candidate,saved.candidate);assert.deepEqual(result.plan,saved.plan);
});

test('software dependencies, unknown requirements and a mismatched physical role cannot start a hardware lookup',async()=>{
 for(const fault of ['software','unknown','role']){
  const ctx=context(),h=offline();
  if(fault==='software'){ctx.issue.gapKind='software';ctx.candidate.comparison.requirementChecks[1].gapKind='software';}
  if(fault==='unknown'){ctx.issue.requirementId='missing';ctx.need.requirementIds=['missing'];ctx.candidate.comparison.requirementChecks[1].requirementId='missing';}
  if(fault==='role')ctx.need.physicalFunction='actuation';
  const original=structuredClone(ctx);
  const result=await h.run(ctx);
  assert.ok(result.reason,fault);assert.ok(!result.candidate,fault);assert.ok(!result.plan,fault);
  assert.equal(h.calls.length,0,fault);assert.deepEqual(h.fetches,[],fault);
  assert.deepEqual(ctx,original);
 }
});

test('an observed product page missing its cited interface leaves the gap open',async()=>{
 const ctx=context(),h=offline({documentText:'Only the outer dimensions and packing sizes are listed.'});
 const result=await h.run(ctx);
 assert.deepEqual(h.calls.map(call=>call.text.format.name),['hardware_intake_component','hardware_document_reading','hardware_intake_quote_repair']);
 assert.deepEqual(h.fetches,[newUrl]);assert.ok(result.reason);
 assert.ok(!result.candidate);assert.ok(!result.plan);assert.notEqual(result.unit?.status,'verified');
 assert.deepEqual(ctx.candidate,before);assert.deepEqual(ctx.plan,plan);
});

test('adding a contact to the selected route edits only its own option and formal requirement assessment',async()=>{
 const ctx=context(),h=offline();
 const untouched={id:'optical',mechanism:'Monitor drawer travel with an optical beam.',useImpact:'Requires line of sight.',needIds:[oldNeed.id]};
 const selected={id:ctx.candidate.id,mechanism:'Read a contact mounted to the drawer.',useImpact:'Requires a physical mounting point.',needIds:[oldNeed.id]};
 ctx.plan.routeOptions=[untouched,selected];
 const original=structuredClone(ctx.plan);
 const result=await h.run(ctx);
 assert.ok(result.candidate,result.reason);
 assert.deepEqual(result.plan.routeOptions,[untouched,{...selected,needIds:[oldNeed.id,need.id]}]);
 assert.deepEqual(result.plan.assessment,[original.assessment[0],{...original.assessment[1],needIds:[need.id]}]);
 assert.deepEqual(result.plan.needs,[oldNeed,need]);assert.deepEqual(ctx.plan,original);
 assert.deepEqual(h.fetches,[newUrl]);assert.equal(h.calls.length,1);
});

test('a documented radio port supports the local interface while the original receiver path and permission remain untested',async()=>{
 const ctx=context(),id='deliver',acceptance='Receive one desk status update on the chosen receiver after granting access.';
 const requirement={id,kind:'goal',text:'Send the desk indicator state to my receiver.',acceptance,sourceIds:['prompt']};
 const lookup={...need,id:'radio-port',requirementIds:[id],physicalFunction:'communication',role:'Send a local status packet',
  requiredInterface:'Forward serial bytes onto a wireless service.',necessity:'The desk unit lacks a transmitter.',
  simplerAlternative:'The existing indicator only shows the state locally.'};
 const permission='Permission to subscribe to the service is unknown on this receiver.';
 const path={id:'receiver-path',requirementIds:[id],from:'Desk unit',to:'User receiver',medium:'hybrid',transport:'BLE notifications',
  targetStatus:'unknown',targetModel:'',permissions:[permission],sourceUrls:[],acceptance};
 const access={requirementIds:[id],hardwareInput:'Status bytes',expectedOutput:'Receiver can subscribe after authorization.',
  responsibility:'platform-access',prerequisite:permission,acceptance,sourceUrls:[]};
 const quote='Bytes on the UART input are published to the BLE notification characteristic.';
 const url='https://manufacturer.example/manual/RD-21';
 const part={kind:'module',component:'Serial radio bridge',modelId:'RD-21',interfaceKind:'signal',interfaceDescription:quote,
  projectWork:'Forward the local status byte to the wireless characteristic.',sources:[{url,quote}]};
 ctx.need=lookup;ctx.requirements=[requirements[0],requirement];ctx.issue={...issue,requirementId:id,gapKind:'interface'};
 ctx.plan.withoutNewHardware={...start,physicalGapIds:['signal',id]};
 ctx.plan.assessment[1]={requirementId:id,baselineContribution:'A local indicator has no radio output.',needIds:[]};
 ctx.candidate.comparison.withoutNewHardware=ctx.plan.withoutNewHardware;
 ctx.candidate.comparison.requirementChecks[1]={requirementId:id,status:'gap',gapKind:'interface',reason:'The desk unit has no transmitter.'};
 ctx.candidate.connectionPaths=[path];ctx.candidate.capabilityHandoffs=[access];
 const h=offline({part,lookup}),result=await h.run(ctx);
 assert.ok(result.candidate,result.reason);assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[url]);
 assert.equal(result.unit.doc.sourceSha256,h.sha);assert.equal(result.unit.doc.interfaceQuote,quote);
 const [route]=validateRoutes([result.candidate],[oldUrl,url],{requireImplementation:true,requirements:ctx.requirements});
 assert.deepEqual(route.connectionPaths,[path]);
 const delivery=selectedConnectionDelivery({routes:[route]},[{requirementId:id,routeIds:[route.id],disposition:'implements'}]);
 assert.deepEqual(delivery.paths,[{...path,routeId:route.id,execution:'not-tested'}]);
 assert.equal(delivery.handoffs.length,2);
 assert.deepEqual(delivery.handoffs.find(row=>row.responsibility==='platform-access'),{...access,routeId:route.id,status:'conditional-platform'});
 const local=delivery.handoffs.find(row=>row.responsibility==='physical-required');
 assert.equal(local.status,'hardware-design');assert.equal(local.hardwareInput,part.modelId);assert.equal(local.expectedOutput,quote);
 assert.deepEqual(local.sourceUrls,[url]);assert.deepEqual(local.requirementIds,[id]);assert.equal(local.acceptance,acceptance);
 assert.match(local.prerequisite,/目标|receiver|target/i);
 assert.match(local.prerequisite,/权限|授权|permission|authoriz/i);
 assert.match(local.prerequisite,/核验|实测|验证|test|verify/i);
});
