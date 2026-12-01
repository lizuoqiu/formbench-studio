import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveRepairEvidence} from './intake-repair-evidence.mjs';

const oldQuote='The contact switches when the lever moves.',newQuote='The output is compatible with 3.3 V digital inputs.';
const url='https://vendor.example/board',fresh='https://vendor.example/board-spec',model='LV-24';
const need={id:'door',role:'Opening switch',requiredInterface:'A contact that detects an opening.',requirementIds:['OPEN']};
const req=[{id:'OPEN',kind:'goal',text:'Count openings.',acceptance:'One event on opening.'}];
const part={component:model,interfaceKind:'signal',kind:'module',interfaceDescription:'Dry contact',interfaceQuote:oldQuote,sourceUrl:url,projectWork:'Count one switch edge.'};
const unit={needId:'door',need,status:'verified',modelId:model,component:'Switch',implementation:part,observedUrls:[url],queries:[],
 doc:{status:'verified',sourceUrl:url,sourceTitle:model,model,interfaceQuote:oldQuote,sourceSha256:'mock-immutable-original'}};
const candidate={id:'doors',name:'Count opening',sources:[{url}],capability:'Read a switch',useImpact:'Mount at opening.',implementation:part,
 comparison:{mechanism:'Switch on travel',baseline:'Fix the contact to the frame.',withoutNewHardware:{plan:'Use existing equipment.',reason:'Need a physical signal.',physicalGapIds:[]},
 baselineComponents:[{component:model,origin:'new',requirementIds:['OPEN'],contribution:'Detect travel.'}],requirementChecks:[{requirementId:'OPEN',status:'covered',gapKind:'none',reason:'One event on opening.'}],supportingItems:[],additions:[]}};
const gap={path:'comparison.withoutNewHardware',component:model,reason:'Confirm compatibility with the 3.3 V digital input.'};
const input={repair:{candidate:null,needsEvidence:[gap]},candidate,units:[unit],plan:{needs:[need]},requirements:req,observedUrls:[url]};
const signal=()=>new AbortController().signal;
function fake({accepted=true,oldOnly=false}={}){
 const calls=[],fetches=[];
 const env={OPENAI_MODEL:'offline',OPENAI_API_KEY:'unit-test',INTAKE_SOURCE_FETCH:async(address)=>{
  fetches.push(address);return {url:address,bytes:Buffer.from('<html><main><h1>'+model+'</h1><p>'+oldQuote+'</p><p>'+newQuote+'</p></main></html>')};
 }};
 const send=async(_endpoint,opts)=>{
  const request=JSON.parse(opts.body),stage=request.text.format.name,p=JSON.parse(request.input);calls.push(stage);
  let payload;const events=[];
  if(stage==='hardware_intake_candidate_repair'){
   assert.equal(request.tools,undefined);assert.equal(p.additionalEvidence.length,1);assert.equal(p.additionalEvidence[0].evidence.doc.interfaceQuote,newQuote);
   payload={patches:[{path:gap.path,action:'amend-no-hardware',valueJson:JSON.stringify({addGapIds:['OPEN'],plan:'Use the display only.',reason:'An opening signal is still missing.'})}]};
  }else{
   assert.equal(p.exactModelId,model);assert.ok(p.need.requiredInterface.includes(gap.reason));
   if(stage==='hardware_intake_component'){assert.equal(request.tool_choice,'required');events.push({type:'web_search_call',status:'completed',action:{type:'search',queries:['LV-24 electrical input'],sources:[{url:fresh}]}});}
   else assert.equal(request.tools,undefined);
   payload={reason:'Narrow technical evidence.',candidates:[{...part,component:'Switch',modelId:accepted?model:'NOT-REQUESTED-25',
    sources:[{url:stage==='hardware_intake_component'?fresh:url,quote:oldOnly?oldQuote:newQuote}]}]};
  }
  return Response.json({status:'completed',output:[...events,{type:'message',content:[{type:'output_text',text:JSON.stringify(payload)}]}]});
 };
 return {env,send,calls,fetches};
}
test('supplement one exact planned model from its earlier public document, preserve original unit, and repair the original field',async()=>{
 const h=fake(),history=[],original=structuredClone(input);
 const result=await resolveRepairEvidence({...input,onProgress:async x=>history.push(x)},h.env,h.send,signal());
 assert.deepEqual(h.calls,['hardware_intake_component_from_evidence','hardware_intake_candidate_repair']);
 assert.deepEqual(result.repair.candidate.comparison.withoutNewHardware.physicalGapIds,['OPEN']);
 assert.equal(result.checks.door.status,'verified');assert.ok(history.some(row=>row.receipt.partial?.observedUrls.includes(url)));
 assert.deepEqual(input,original);
});

test('replacement models, repeated evidence, invented labels, unobserved URLs and terminal checks never become verified supplements',async()=>{
 for(const config of [{accepted:false},{oldOnly:true}]){
  const h=fake(config);const result=await resolveRepairEvidence(input,h.env,h.send,signal());
  assert.equal(result.repair.candidate,null);assert.equal(result.checks.door.status,'unresolved');
  assert.ok(h.calls.filter(stage=>stage==='hardware_intake_component').length<=1);
  const stopped=fake();await resolveRepairEvidence({...input,previousChecks:result.checks},stopped.env,stopped.send,signal());
  assert.deepEqual(stopped.calls,[]);
 }
 for(const edit of [{repair:{needsEvidence:[{...gap,component:'Invented item'}]}},{repair:{needsEvidence:[{...gap,path:'implementation.sourceUrl'}]}},
  {units:[{...unit,observedUrls:[]}]},{units:[{...unit,status:'unresolved'}]}]){
  const h=fake();const r=await resolveRepairEvidence({...input,...edit},h.env,h.send,signal());assert.ok(!r.repair.candidate);assert.deepEqual(h.calls,[]);
 }
});
test('a started supplement resumes from exact partial native evidence without issuing another paid search',async()=>{
 const h=fake(),saved={needId:'door',modelId:model,gaps:[{path:gap.path,reason:gap.reason}],status:'started',nativeStarted:true,
  partial:{needId:'door',status:'researching',observedUrls:[url],queries:['LV-24 logic levels'],checks:[]}};
 const r=await resolveRepairEvidence({...input,previousChecks:{door:saved}},h.env,h.send,signal());
 assert.equal(r.checks.door.status,'verified');assert.ok(r.repair.candidate);assert.ok(!h.calls.includes('hardware_intake_component'));
});
