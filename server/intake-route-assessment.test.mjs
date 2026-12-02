import test from 'node:test';
import assert from 'node:assert/strict';
import {readRouteAssessment} from './intake-route-assessment.mjs';
import {checkRouteImplementations} from './intake-research.mjs';
import {selectedConnectionDelivery} from './device-connection.mjs';

const requirements=[{id:'monitor',kind:'goal',text:'我希望看见风机振动曲线。',acceptance:'平板可画出振动随时间的变化。'},
 {id:'stop',kind:'goal',text:'能从平板下令停止。',acceptance:'点击停止后风机停转。'}];
const board='Sample and control D2',sourceUrl='https://manufacturer.example/d2/datasheet';
const interfaces=['Sampled acceleration values are available over Wi-Fi at 400 Hz.','The Wi-Fi enable command switches the fan output.'].map((interfaceQuote,i)=>({
 item:{component:board,sourceUrl,interfaceQuote,interfaceDescription:i?'输出风机启停命令':'输出按时间采样的加速度值'},
 doc:{status:'verified',sourceTitle:'D2 data sheet',sourceUrl,interfaceQuote}
}));
const transfers=['to-terminal','from-terminal'].map((direction,i)=>({direction,requirementIds:[requirements[i].id],board,terminal:'用户的平板',
 payload:i?'风机启停':'带时序的加速度',requiredCapability:i?'驱动启停输出':'传送连续采样',confirmation:'documented',
 components:[board],evidenceRefs:['interface-'+(i+1)],externalMedium:'wireless',wirelessEvidenceRefs:['interface-'+(i+1)]}));
function check(){
 return {routeId:'control',verdict:'project-hardware',sameMechanismAs:'',reason:'设备资料说明以上两种接口。',
  userOutcome:{status:'conditional',reason:'还需用平板实际显示曲线并令风机停止。',pendingChecks:['在目标平板上尝试。']},
  platformRoles:{mode:'bidirectional',status:'supported',reason:'主板导出采样并接收控制。',pendingChecks:[],transfers:structuredClone(transfers)},question:null};
}

test('a two-way component must cite the precise interface for each direction and preserve selection per requirement',()=>{
 const input=check();
 const review=readRouteAssessment(input,requirements,interfaces);
 assert.deepEqual(review.platformRoles.transfers.map(t=>t.evidence.map(r=>r.interfaceQuote)),interfaces.map(d=>[d.doc.interfaceQuote]));
 assert.equal(review.userOutcome.execution,'not-tested');
 const handoff=selectedConnectionDelivery({routes:[{id:'control',routeReview:review}]},[{requirementId:'stop',routeIds:['control'],disposition:'implements'}]);
 assert.deepEqual(handoff.routeAssessments[0].requirementIds,['stop']);
 assert.deepEqual(handoff.routeAssessments[0].platformRoles.transfers.map(t=>t.direction),['from-terminal']);
 input.platformRoles.transfers[0].board='待选无线主板';
 assert.equal(readRouteAssessment(input,requirements,interfaces).platformRoles.status,'unsupported');
 delete input.platformRoles.transfers[1].evidenceRefs;
 assert.throws(()=>readRouteAssessment(input,requirements,interfaces),/多条接口/);
 input.platformRoles.transfers[1].evidenceRefs=['interface-8'];
 assert.throws(()=>readRouteAssessment(input,requirements,interfaces),/不匹配/);
});

test('documented link with insufficient useful data rejects the platform role independently of a claimed project verdict',async()=>{
 const input=check();
 input.platformRoles.transfers[0]={...input.platformRoles.transfers[0],confirmation:'insufficient',payload:'输出只说振动或安静，缺时序数据。'};
 input.userOutcome={status:'aligned',reason:'用户想看风机状态。',pendingChecks:[]};
 const route={id:'control',implementation:interfaces[0].item,additionalInterfaces:[interfaces[1].item]};
 const cache=new Map(interfaces.map(({item,doc})=>[JSON.stringify([item.component,item.sourceUrl,item.interfaceQuote]),doc]));
 const send=async(url,options)=>{
  const body=JSON.parse(options.body),facts=JSON.parse(body.input);
  assert.equal(body.text.format.name,'hardware_intake_route_review');
  assert.deepEqual(facts.candidates[0].interfaces.map(d=>d.id),['interface-1','interface-2']);
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({checks:[input]})}]}]});
 };
 const checked=await checkRouteImplementations([route],new Set([sourceUrl]),{requirements,outcome:{}},{OPENAI_API_KEY:'test'},send,new AbortController().signal,cache);
 assert.equal(checked.accepted.length,0);
 assert.equal(checked.rejected[0].routeReview.userOutcome.status,'aligned');
 assert.equal(checked.rejected[0].routeReview.platformRoles.status,'unsupported');
});

test('a real usage tradeoff can remain as a question; neither it nor a passive no-terminal object counts as delivery',()=>{
 const input=check();
 input.userOutcome={status:'needs-choice',reason:'延迟同步是否可用未决定。',pendingChecks:['是否允许稍后看到。']};
 assert.throws(()=>readRouteAssessment(input,requirements,interfaces),/日常使用问题/);
 input.question={topic:'use',question:'离开后，晚一点回到设备旁再收到可以吗？',impact:'这会影响何时收到提醒。',options:[],routeIds:['control']};
 const review=readRouteAssessment(input,requirements,interfaces);
 assert.equal(review.userOutcome.status,'needs-choice');
 const passive=check();
 passive.platformRoles={mode:'passive',status:'not-applicable',reason:'夹具只要求物理配合。',pendingChecks:[],transfers:[]};
 assert.equal(readRouteAssessment(passive,requirements,interfaces).platformRoles.transfers.length,0);
});

test('a verified supplemental passage about the same model can substantiate its usable data separately',async()=>{
 const notes=[{modelId:board,sourceUrl:'https://manufacturer.example/d2/throughput',interfaceQuote:'The wireless interface streams the full 400 Hz sample series.'},
  {modelId:'Other device',sourceUrl:'https://manufacturer.example/other',interfaceQuote:'Other device measures at 1200 Hz.'}];
 const input=check();input.platformRoles.transfers[0].evidenceRefs=['interface-1','interface-3'];
 const route={id:'control',implementation:interfaces[0].item,additionalInterfaces:[interfaces[1].item]};
 const cache=new Map(interfaces.map(({item,doc})=>[JSON.stringify([item.component,item.sourceUrl,item.interfaceQuote]),doc]));
 const send=async(url,opts)=>{
  const {candidates}=JSON.parse(JSON.parse(opts.body).input);
  assert.equal(candidates[0].interfaces.length,3);assert.equal(candidates[0].interfaces[2].sourceUrl,notes[0].sourceUrl);
  assert.equal(candidates[0].interfaces[2].document.quote,notes[0].interfaceQuote);
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({checks:[input]})}]}]});
 };
 const result=await checkRouteImplementations([route],new Set([sourceUrl,notes[0].sourceUrl]),{requirements,outcome:{},additionalEvidence:notes},{OPENAI_API_KEY:'test'},send,new AbortController().signal,cache);
 const accepted=result.accepted[0];
 assert.deepEqual(accepted.routeReview.platformRoles.transfers[0].evidence.map(e=>e.sourceUrl),[sourceUrl,notes[0].sourceUrl]);
 assert.equal(accepted.implementationEvidence.supplementary[0].interfaceQuote,notes[0].interfaceQuote);
});

test('the device boundary distinguishes an onboard bus, wall power and both wireless hops',()=>{
 const paths=[{id:'sensor',from:'USB audio peripheral',to:'onboard USB host'},
  {id:'uplink',from:'device radio',to:'home computer'},{id:'power',from:'wall adapter',to:'device'},
  {id:'result',from:'home computer',to:'phone'}];
 function evaluate(kinds,modify=()=>{}){
  const c=check();c.platformRoles.pathMedia=paths.map((p,i)=>({pathId:p.id,kind:kinds[i]}));modify(c);
  return readRouteAssessment(c,requirements,interfaces,undefined,paths).platformRoles;
 }
 const valid=['internal-data-supported','device-terminal-wireless','power','other-external-wireless'];
 assert.equal(evaluate(valid).status,'supported');
 const physical={id:'contact-force',from:'Door pressing on a sensor',to:'Sensing surface'};
 paths.push(physical);
 assert.equal(evaluate([...valid,'physical-interaction']).status,'supported');
 assert.equal(evaluate([valid[0],'external-wired',...valid.slice(2),'physical-interaction']).status,'unsupported');
 paths.pop();
 for(const kinds of [['internal-data-unverified',...valid.slice(1)],[valid[0],'external-wired',...valid.slice(2)],
  [valid[0],'external-unknown',...valid.slice(2)]])
  assert.equal(evaluate(kinds).status,'unsupported');
 for(const changed of [t=>{t.externalMedium='mixed';},t=>{t.wirelessEvidenceRefs=[];},t=>{t.wirelessEvidenceRefs=['interface-20'];}])
  assert.equal(evaluate(valid,c=>changed(c.platformRoles.transfers[0])).status,'unsupported');
 assert.throws(()=>evaluate(valid,c=>c.platformRoles.pathMedia.shift()),/逐段/);
});

test('a wired final BOM or a radio attributed to a different BOM line cannot pass an otherwise positive module review',async()=>{
 const {reviewModulePlan}=await import('./part-selection.mjs');
 const r=readRouteAssessment(check(),requirements,interfaces);
 const intake={version:1,requirements,routes:[{id:'control',implementation:interfaces[0].item,routeReview:r}]};
 const proposal={summary:'One radio board.',parts:[{model:board,kind:'purchase',qty:1}],architecture:[],modulePlan:{coreParts:[{partIndex:0}]},
  requirementPlan:requirements.map(g=>({requirementId:g.id,routeIds:['control'],partIndices:[0],disposition:'implements',implementation:g.text}))};
 const rows=r.platformRoles.transfers.map(t=>({linkId:'control/'+t.id,medium:'wireless',reason:'Documented Wi-Fi telemetry/control.',sourceUrl,boardPartIndex:0}));
 for(const [change,verdict] of [[{},'accept'],[{medium:'wired'},'revise'],[{boardPartIndex:1},'revise'],[{sourceUrl:'https://elsewhere.example/wifi'},'revise']]){
  const send=async(_u,opts)=>{
   const body=JSON.parse(opts.body);assert.equal(JSON.parse(body.input).wirelessLinksToCheck.length,2);
   const value={verdict:'accept',reason:'Board reviewed.',partIndices:[0],wirelessChecks:rows.map((row,i)=>i?row:{...row,...change}),
    requirementChecks:requirements.map(g=>({requirementId:g.id,verdict:'accept',reason:'Fits.'}))};
   return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
  };
  const result=await reviewModulePlan({intake,prompt:'Monitor and control',history:[]},proposal,[{status:'verified',partIndex:0,sourceUrl}],
   {OPENAI_API_KEY:'fixture'},send,new AbortController().signal);
  assert.equal(result.verdict,verdict);
 }
});

test('a separately documented radio on the chosen module is accepted only after a fresh reading against the selected order',async()=>{
 const {reviewModulePlan}=await import('./part-selection.mjs');
 const assessment=readRouteAssessment(check(),requirements,interfaces);
 const intake={requirements,routes:[{id:'base',implementation:interfaces[0].item,routeReview:assessment}]};
 const sensing='https://maker.example/sensor',ordering='https://maker.example/order';
 const plan={summary:'Monitor and control.',architecture:[],parts:[{model:board,kind:'purchase',qty:1}],
  modulePlan:{coreParts:[{partIndex:0,sourceUrl:sensing,orderSourceUrl:ordering}]},
  requirementPlan:requirements.map(r=>({requirementId:r.id,disposition:'implements',routeIds:['base'],partIndices:[0],implementation:r.text}))};
 const checks=assessment.platformRoles.transfers.map(t=>({linkId:'base/'+t.id,medium:'wireless',reason:'Radio interface.',sourceUrl,boardPartIndex:0}));
 const verdict={verdict:'accept',partIndices:[0],reason:'Uses the documented interfaces.',wirelessChecks:checks,
  requirementChecks:requirements.map(r=>({requirementId:r.id,verdict:'accept',reason:r.text}))};
 const send=async()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(verdict)}]}]});
 for(const supported of [false,true]){
  const sources=[{partIndex:0,status:'verified',model:board,sourceUrl:sensing}];let reads=0;
  const read=async(claim,observed)=>{reads++;assert.equal(claim.model,board);assert.equal(claim.orderSourceUrl,ordering);
   assert.equal(claim.sourceUrl,sourceUrl);assert.ok(observed.has(sourceUrl));
   assert.ok(!checks.some((_,index)=>claim.requiredInterface.includes(assessment.platformRoles.transfers[index].payload)));
   return {status:supported?'verified':'unverified',sourceUrl,model:board,interfaceQuote:'Radio receipt.'};};
  const result=await reviewModulePlan({intake,prompt:'Monitor and control',history:[]},plan,sources,{OPENAI_API_KEY:'fixture'},send,
   new AbortController().signal,[sensing,ordering],read);
  assert.ok(reads>0);assert.equal(result.verdict,supported?'accept':'revise');
  assert.deepEqual(sources.map(s=>s.sourceUrl),supported?[sensing,sourceUrl]:[sensing]);
 }
});
