import test from 'node:test';
import assert from 'node:assert/strict';
import {design} from './design.mjs';
import {verifyPartSelectionSource} from './part-selection-source.mjs';

const requirement='我想让柜门没关紧时显出一面红旗，关紧后收起。';
const rejectedPart={name:'旧柜门报警器',model:'Cabinet Alarm A1',kind:'purchase',role:'panel',placement:'mounted',qty:1,
 spec:'Reports the door state only in its mobile app.',purpose:'Indicate an open cabinet door.'};
const replacementPart={name:'弹性翻牌',model:'Hinged latch flag',kind:'custom',role:'panel',placement:'mounted',qty:1,
 spec:'A flexible stem and a red face actuated directly by the latch.',purpose:'Expose the red face when the latch disengages.'};
const modulePlan={projectFunction:'The latch deflects our spring flag as the door closes.',
 coreParts:[{partIndex:0,use:'custom-fabrication',projectWork:'Fit the flag to the latch so its red face clears the door lip.',
  sourceUrl:'',interfaceQuote:'',userQuote:''}]};
const motionRequirements={minRotaryAxes:0,minLinearAxes:0,minSerialRotaryDepth:0};
const reselection={reason:'The selected alarm displays the state only inside its app.',failedApproach:'Repackage the entire alarm.',
 requiredInterface:'A mechanically accessible latch that can drive the indicator.',userQuotes:[requirement],implementationAssumptions:['The previous candidate used a battery-powered alarm.']};

function architecture(part) {
 const {model,kind,role,placement}=part;
 return [{subsystem:'Door indicator',rationale:part.purpose,interfaces:part.spec,motion:null,
  members:[{model,kind,role,placement,deviceUse:'product-core'}]}];
}
function checkpoint() {
 const oldDraft={name:'Cabinet alarm',summary:'Original enclosure and alarm.',deviceMotion:'stationary',steps:['Install the alarm.'],
  parts:[{...rejectedPart,sizeMm:[24,15,8]}],cadPlan:{version:1,bodies:[{name:'old alarm shell',partIndex:0,role:'reference',
   positionMm:[4,8,12],features:[{op:'add',shape:'box',sizeMm:[24,15,8],centerMm:[0,0,0],rotationDeg:[0,0,0]}]}],motions:[],joints:[]}};
 const issues=['The old alarm has no mechanical output for a visible indicator.'];
 return {nextAttempt:3,lastDraft:oldDraft,candidate:structuredClone(oldDraft),sources:{},issues,
  rounds:[{attempt:2,issues,review:{productDelivery:{status:'complete-product'}}}],
  selection:{parts:[rejectedPart],architecture:architecture(rejectedPart),requirements:[requirement],motionRequirements},
  repair:{attempt:3,strategy:'replan',research:[],changes:[],reselectModules:reselection}};
}
const replacement={name:'Mechanical latch flag',summary:modulePlan.projectFunction,requirements:[requirement],
 parts:[replacementPart],architecture:architecture(replacementPart),motionRequirements,modulePlan};
const accepted={verdict:'accept',partIndices:[0],reason:'The latch drives the indicator built for this cabinet.'};
function completed(value,steps=[]) {
 return Response.json({status:'completed',model:'fixture',reasoning:{effort:'high'},usage:{input_tokens:170,output_tokens:90},output:[...steps,
  {type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
}
async function runUntilRevision(state) {
 const calls=[],events=[];
 const response=await design(new Request('http://localhost/api/design',{method:'POST',body:JSON.stringify({prompt:requirement})}),
  {OPENAI_MODEL:'fixture',OPENAI_API_KEY:'fixture'},async(_url,options)=>{
   const request=JSON.parse(options.body);
   const stage=request.text?.format?.name;
   calls.push({stage,request});
   if(stage==='part_selection')return completed(replacement,[{type:'web_search_call',action:{sources:[{url:'https://example.test/mechanical-latch-indicators'}]}}]);
   if(stage==='part_selection_review')return completed(accepted);
   // End at the actual assembly request so the interrupted job can be resumed from its persisted checkpoint.
   return Response.json({error:{code:'rate_limit_exceeded',message:'TPM rate limit reached for fixture'}},{status:429});
  },{id:'in-memory-cabinet-flag',state,progress:async event=>{events.push(event);}});
 return {calls,events,response};
}
function revisionData(calls) {
 const request=calls.find(({stage})=>stage==='hardware_design_revision')?.request;
 assert.ok(request,'the incremental revision must reach the assembly model');
 return request.input.filter(item=>typeof item.content==='string'&&item.content.startsWith('{'))
  .map(item=>JSON.parse(item.content)).find(item=>item.rejectedDraft);
}
function checkAssembly(run,state,base) {
 assert.ok(!run.events.some(event=>event.stage==='sourcing'&&event.partName===rejectedPart.name),'obsolete parts must never re-enter sourcing');
 const data=revisionData(run.calls);
 assert.deepEqual(data.rejectedDraft,base,'the patch applies to the actual previous CAD');
 assert.deepEqual(data.selectedParts.map(p=>p.model),[replacementPart.model],'procurement follows the accepted new plan');
 assert.deepEqual(data.architecture,architecture(replacementPart));
 assert.deepEqual(data.replacementParts,state.selection.parts);
 assert.deepEqual(data.moduleSelection.selectedParts,[{model:replacementPart.model,kind:replacementPart.kind}]);
 assert.deepEqual(data.moduleSelection.modulePlan,modulePlan);
 assert.deepEqual(data.moduleSelection.moduleEvidence,state.selection.moduleEvidence);
 assert.equal(data.moduleSelection.moduleEvidence.review.reason,accepted.reason);
}

test('reselection runs its independent review once and resumes incremental assembly with the same receipt and original CAD',async()=>{
 const state=checkpoint(),base=structuredClone(state.lastDraft);
 const first=await runUntilRevision(state);
 assert.deepEqual(first.calls.map(c=>c.stage),['part_selection','part_selection_review','hardware_design_revision']);
 assert.equal(first.response.status,429);
 assert.equal((await first.response.json()).actionRequired,'api-rate-limit');
 const selectionInput=JSON.parse(first.calls[0].request.input);
 assert.equal(selectionInput.reselection.requiredInterface,reselection.requiredInterface);
 assert.deepEqual(selectionInput.reselection.previousParts.map(p=>p.model),[rejectedPart.model]);
 assert.equal(selectionInput.requirement,requirement);
 assert.equal(state.repair.modulesReselected,true);
 assert.deepEqual(state.selection.moduleEvidence.review.partIndices,[0]);
 assert.equal(state.selection.moduleEvidence.review.verdict,'accept');
 checkAssembly(first,state,base);

 const resumed=JSON.parse(JSON.stringify(state));
 const second=await runUntilRevision(resumed);
 assert.deepEqual(second.calls.map(c=>c.stage),['hardware_design_revision'],'restart must reuse the paid selection and review');
 assert.equal(second.response.status,429);
 checkAssembly(second,resumed,base);
 assert.deepEqual(resumed.selection,JSON.parse(JSON.stringify(state.selection)));
});

test('a saved verified interface receipt stays attached to the replacement part when its old BOM index is reused',async()=>{
 const state=checkpoint(),base=structuredClone(state.lastDraft);
 const part={...replacementPart,name:'弹簧顶杆组件',model:'Fixture Plunger P2',kind:'purchase'};
 const sourceUrl='https://example.test/plunger-p2',quote='The return spring extends the plunger when the latch opens.';
 const proof=await verifyPartSelectionSource({...part,sourceUrl,interfaceQuote:quote},[sourceUrl],{
  fetchSource:async()=>({url:sourceUrl,bytes:Buffer.from('<main><h1>Fixture Plunger P2</h1><p>'+quote+'</p></main>')})
 });
 assert.equal(proof.status,'verified');
 const moduleEvidence={sources:[{partIndex:0,...proof}],review:accepted};
 state.selection={...replacement,parts:[part],architecture:architecture(part),moduleEvidence,modulePlan:{...modulePlan,
  coreParts:[{partIndex:0,use:'documented-module',sourceUrl,interfaceQuote:quote,userQuote:'',projectWork:'Mount the red flag on the spring-loaded rod.'}]}};
 Object.assign(state.repair,{modulesReselected:true,researched:true});
 const run=await runUntilRevision(state);
 assert.deepEqual(run.calls.map(c=>c.stage),['hardware_design_revision']);
 assert.equal(run.response.status,429);
 assert.ok(!run.events.some(event=>event.stage==='sourcing'));
 const data=revisionData(run.calls);
 assert.deepEqual(data.rejectedDraft,base);
 assert.deepEqual(data.selectedParts.map(p=>p.model),[part.model]);
 assert.deepEqual(data.moduleSelection.selectedParts,[{model:part.model,kind:'purchase'}]);
 assert.deepEqual(data.moduleSelection.moduleEvidence,moduleEvidence);
 assert.equal(data.moduleSelection.modulePlan.coreParts[0].interfaceQuote,quote);
});
