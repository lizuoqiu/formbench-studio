import test from 'node:test';
import assert from 'node:assert/strict';
import {pursueFactGoal} from './intake-fact-goal.mjs';
import {repairAssemblyGaps} from './intake-late-gaps.mjs';

const original='https://vendor.example/angle/A40',manual='https://vendor.example/docs/A40-spec',unknown='https://unseen.example/invented';
const target={needId:'encoder',modelId:'A40',routeId:'dial',requirementId:'R',sourceUrl:original,originHash:'e'.repeat(64),
 fact:'能否以至少 50 Hz 取得角度样本？',acceptance:'手册为本型号列明至少 50 Hz 的输出采样率。'};
const signal=new AbortController().signal;
const baseQuote='The encoder has a digital angle output.';
const verifiedQuote='The A40 streams angles at 100 Hz.';
const env={OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture',INTAKE_SOURCE_FETCH:async url=>{
 assert.ok([original,manual].includes(url),'unexpected fetch '+url);
 return {url,bytes:Buffer.from('<main><h1>A40</h1><p>'+(url===original?baseQuote:verifiedQuote)+'</p></main>')};
}};
const packet=(value,events=[])=>Response.json({status:'completed',output:[...events,{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
function fixture({plan,search,read,diagnose}={}){
 const calls=[];
 const send=async(_url,opts)=>{
  const body=JSON.parse(opts.body),stage=body.text.format.name,input=JSON.parse(body.input);
  calls.push({stage,input});const count=calls.filter(c=>c.stage===stage).length;
  if(stage==='hardware_intake_gap_repair')return packet({resolution:diagnose(input)});
  if(stage==='hardware_intake_fact_next')return packet(plan?.(input,count)??{method:'manufacturer-spec',reason:'产品页没有参数，查厂家规格书。'});
  if(stage==='hardware_intake_fact_sources'){
   const found=search?.(input,count)??{proposed:[unknown,manual],observed:[manual]};
   return packet({urls:found.proposed,reason:'同一型号的技术文档。'},[{type:'web_search_call',status:'completed',action:{type:'search',query:'A40 specifications',sources:found.observed.map(url=>({url}))}}]);
  }
  if(stage==='hardware_document_reading'){
   const docs=input.documents,id=docs.at(-1).passages.find(p=>p.text==='A40').choice,tech=docs[0].passages.at(-1);
   const def=body.text.format.schema.properties.interfaceRefs.items;
   assert.deepEqual(def,{type:'integer',minimum:1,maximum:docs.flatMap(d=>d.passages).length});
   assert.equal(input.claim.factGoal.fact,target.fact);
   return packet(read?.(input,id,tech)??{decision:tech.text===verifiedQuote?'supported':'insufficient',manufacturer:'Fixture',
    reason:tech.text===verifiedQuote?'规格书给出该型号的输出速率。':'产品页仅证明数字接口，缺少采样率。',
    identityRefs:[id],interfaceRefs:tech.text===verifiedQuote?[tech.choice]:[]});
  }
  throw Error('Unexpected stage '+stage);
 };
 return {send,calls};
}
test('one missing parameter can close through a different source with a fresh independent read, preserving the part',async()=>{
 const {send,calls}=fixture();let stored;
 const result=await pursueFactGoal({target,onCheckpoint:async s=>{stored=s;}},env,send,signal);
 assert.equal(result.status,'verified');
 assert.deepEqual(result.attempts.map(a=>a.method),['existing-document','manufacturer-spec']);
 assert.equal(result.evidence.doc.interfaceQuote,verifiedQuote);
 assert.equal(result.evidence.doc.reading.physicalInterface[0].sourceUrl,manual);
 assert.equal(result.evidence.doc.reading.identity[0].sourceUrl,original);
 assert.equal(result.modelId,'A40');assert.ok(!JSON.stringify(stored).includes(unknown));
 assert.deepEqual(await pursueFactGoal({target,prior:stored,onCheckpoint:()=>assert.fail()},env,()=>assert.fail(),signal),result);
 assert.equal(calls.filter(c=>c.stage==='hardware_intake_fact_sources').length,1);
});
test('an interrupted search resumes at the observed source without another search or rereading a completed attempt',async()=>{
 const a=fixture();let saved,crashed=false;
 try{await pursueFactGoal({target,onCheckpoint:s=>{
  saved=s;const last=s.attempts.at(-1);
  if(last?.method==='manufacturer-spec'&&last.observedUrls.includes(manual)&&!crashed){crashed=true;throw Error('process restarted');}
 }},env,a.send,signal);}catch(error){assert.match(error.message,/process restarted/);}
 assert.ok(crashed);
 const b=fixture(),resumed=await pursueFactGoal({target,prior:saved,onCheckpoint:()=>{}},env,b.send,signal);
 assert.equal(resumed.status,'verified');assert.deepEqual(b.calls.map(c=>c.stage),['hardware_document_reading']);
});
test('repeated pages cannot manufacture a result; both search methods can be exhausted or stopped for a physical test',async()=>{
 for(const last of ['needs-bench','unresolved']){
  const a=fixture({plan:(_i,count)=>({method:['manufacturer-spec','maintainer-reference',last][count-1],reason:'资料未给出。'}),
   search:()=>({proposed:[original,unknown],observed:[original]})});
  const r=await pursueFactGoal({target,onCheckpoint:()=>{}},env,a.send,signal);
  assert.equal(r.status,last);assert.equal(r.attempts.length,3);assert.equal(r.evidence,undefined);
  assert.equal(a.calls.filter(c=>c.stage==='hardware_document_reading').length,1);
 }
 const a=fixture({read:(_input,id,tech)=>({decision:'conflict',reason:'The documented version disagrees.',manufacturer:'Fixture',identityRefs:[id],interfaceRefs:[tech.choice]})});
 const r=await pursueFactGoal({target,onCheckpoint:()=>{}},env,a.send,signal);
 assert.equal(r.status,'contradicted');assert.equal(r.attempts.length,1);assert.ok(r.counterEvidence.physicalInterface.length);
});
test('assembly uses the supplementary receipt to close exactly the existing requirement and does not add a BOM row',async()=>{
 const req={id:'R',kind:'goal',text:target.fact,acceptance:target.acceptance};
 const item={component:'A40',kind:'module',interfaceKind:'signal',interfaceDescription:'Read the angle.',projectWork:'Read the angle.',
  sourceUrl:original,interfaceQuote:baseQuote};
 const need={id:'encoder',deviceUse:'dedicated-hardware',physicalFunction:'sensing',role:'Angle sensor',requiredInterface:target.fact,
  requirementIds:['R'],necessity:'Observe rotation.',simplerAlternative:'No previous sensor.',existingModel:'',existingSourceIds:[]};
 const candidate={id:'dial',name:'Angle dial',capability:'Read the rotation',useImpact:'Turn the dial',sources:[{url:original}],implementation:item,
  connectionPaths:[],capabilityHandoffs:[],comparison:{mechanism:'Read the digital encoder.',baseline:'One sensor on the shaft.',
   withoutNewHardware:{plan:'Use a screen.',physicalGapIds:['R'],reason:'No angle input.'},baselineComponents:[{component:'A40',origin:'new',contribution:'Read angle.',requirementIds:['R']}],
   requirementChecks:[{requirementId:'R',status:'gap',gapKind:'sensing',reason:'Missing sample rate.'}],supportingItems:[],additions:[]}};
 const unit={need,needId:need.id,status:'verified',modelId:'A40',implementation:item,observedUrls:[original],
  doc:{status:'verified',sourceUrl:original,interfaceQuote:baseQuote,sourceSha256:target.originHash}};
 const a=fixture({diagnose:i=>i.newlyVerifiedFact?
  {decision:'existing-interface',physicalFunction:'sensing',evidenceId:i.evidence.find(e=>e.fact).evidenceId,reason:'该型号的样本速率已有依据。'}:
  {decision:'verify-existing',evidenceId:'E1',fact:target.fact,acceptance:target.acceptance,reason:'本型号仍缺采样率。'}});
 let saved;
 const next=await repairAssemblyGaps({requirements:[req],plan:{needs:[need]},units:[unit],observedUrls:[original],candidate,
  onCheckpoint:s=>{saved=s;},onRevision:()=>{}},env,a.send,signal);
 assert.deepEqual(next.candidate.comparison.baselineComponents,candidate.comparison.baselineComponents);
 assert.equal(next.candidate.comparison.requirementChecks[0].status,'covered');
 assert.deepEqual(next.candidate.capabilityHandoffs[0].sourceUrls,[manual]);
 assert.equal(Object.values(saved.goals)[0].status,'verified');
});
