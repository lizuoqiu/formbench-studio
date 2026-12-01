import assert from 'node:assert/strict';
import test from 'node:test';
import {applyCandidateRepairPatch,candidateRepairScope,repairIntakeCandidate} from './intake-candidate-repair.mjs';

const requirements=[{kind:'goal',id:'OPEN',text:'Record the door opening.'},{kind:'preference',id:'VIEW',text:'Read later on my existing terminal.'}];
const url='https://vendor.example/d1',observedUrls=[url],model='Field contact D1';
const implementation={kind:'module',component:model,interfaceKind:'signal',interfaceDescription:'Dry contact on open.',interfaceQuote:'The output closes when the door opens.',projectWork:'Record the contact state.',sourceUrl:url};
const core={component:model,origin:'new',requirementIds:['OPEN'],contribution:'Reports a door opening.'};
const support={component:'Existing terminal',origin:'available',requirementIds:['VIEW'],contribution:'Displays saved events.'};
const check=id=>({requirementId:id,status:'covered',gapKind:'none',reason:'The design covers its use.'});
function candidate(){return {id:'door',name:'Door counter',capability:'Detect door',useImpact:'Leave beside door',sources:[{url}],implementation:{...implementation},additionalInterfaces:[],
 comparison:{mechanism:'contact closure',withoutNewHardware:{plan:'An existing terminal is available.',physicalGapIds:['OPEN'],reason:'A terminal has no door contact.'},
 baseline:'Install one door switch.',baselineComponents:[structuredClone(core)],supportingItems:[],requirementChecks:requirements.map(r=>check(r.id)),additions:[]},
 connectionPaths:[],capabilityHandoffs:[],softwareDependencies:[]};}
const patch=(path,action,value)=>({path,action,valueJson:JSON.stringify(value)});
const run=(c,patches)=>applyCandidateRepairPatch({candidate:c,requirements,observedUrls},patches);
const env={OPENAI_MODEL:'test-model',OPENAI_API_KEY:'test-fixture'};
const signal=()=>new AbortController().signal;
function transport(steps,calls=[]){return async(_url,options)=>{
 const body=JSON.parse(options.body);calls.push(body);
 assert.ok(steps.length,'Unrequested extra call');assert.equal(body.text.format.name,'hardware_intake_candidate_repair');
 assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);
 return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(steps.shift())}]}]});
};}

test('amend one preference judgement then move a misplaced endpoint, preserving all other fields and the original',async()=>{
 const c=candidate();c.comparison.requirementChecks[1].status='context';c.comparison.baselineComponents.push(support);
 const original=structuredClone(c),updates=[
  patch('comparison.requirementChecks[1]','set-check',{status:'covered',gapKind:'none',reason:'The existing endpoint can display events later.'}),
  patch('comparison.baselineComponents[1]','move-to-support',{role:'existing-companion',condition:'Use the existing endpoint.'})
 ];
 const calls=[],units=[{sha256:'immutable receipt'}],plan={original:true};
 const result=await repairIntakeCandidate({candidate:c,requirements,observedUrls,issues:[{path:'implementation',reason:'untrusted suggested edit'}],units,plan},
  env,transport(updates.map(p=>({patches:[p]})),calls),signal());
 assert.equal(calls.length,2);assert.deepEqual(result.patches,updates);assert.deepEqual(c,original);
 assert.deepEqual(result.candidate.implementation,original.implementation);assert.deepEqual(result.candidate.sources,original.sources);
 assert.deepEqual(result.candidate.comparison.requirementChecks[0],original.comparison.requirementChecks[0]);
 assert.deepEqual(result.candidate.comparison.baselineComponents,[core]);
 assert.deepEqual(result.candidate.comparison.supportingItems,[{name:support.component,purpose:support.contribution,role:'existing-companion',condition:'Use the existing endpoint.'}]);
 assert.deepEqual(result.validated.comparison.requirementChecks[1],{requirementId:'VIEW',status:'covered',gapKind:'none',reason:'The existing endpoint can display events later.'});
 assert.deepEqual(JSON.parse(calls[0].input).existingEvidence,units);assert.deepEqual(JSON.parse(calls[0].input).priorPlan,plan);
});

test('allowlisted patch rejects edits to identity, sources, unrelated diagnoses, invented core names and route replacement',async()=>{
 const c=candidate();c.comparison.baselineComponents.push(support);
 for(const change of [
  patch('implementation.component','bind-core','Invented'),patch('sources','allocate-core',[]),
  patch('implementation.interfaceQuote','bind-core','Another quote'),
  patch('comparison.requirementChecks[0]','set-check',{status:'covered',gapKind:'none',reason:'Adjusted'}),
  patch('comparison.baselineComponents[1]','bind-core','Invented'),
  patch('comparison.baselineComponents[1]','move-to-support',{role:'existing-companion',condition:'ok',model:'invented'}),
  patch('comparison','remove-duplicate',null)
 ])assert.throws(()=>run(c,[change]));
 const r=await repairIntakeCandidate({candidate:c,requirements,observedUrls},env,transport([{candidate:{...c,id:'replacement'},patches:[]}]),signal());
 assert.equal(r.candidate,null);assert.match(r.reason,/补丁/);
});

test('rebind an alias only to a declared missing core and remove only a proven duplicate',()=>{
 const c=candidate();c.comparison.baselineComponents[0].component='Short alias';
 const result=run(c,[patch('comparison.baselineComponents[0]','bind-core',model)]);
 assert.deepEqual(result.validated.comparison.baselineComponents,[core]);
 const duplicate=candidate();duplicate.comparison.baselineComponents.push({...core});
 assert.deepEqual(run(duplicate,[patch('comparison.baselineComponents[1]','remove-duplicate',null)]).candidate,candidate());
});

test('a genuinely missing physical input requests new evidence for that unit instead of replacing its model or source',async()=>{
 const c=candidate();c.comparison.baselineComponents.push({component:'Unproven detector',requirementIds:['OPEN'],contribution:'Detect a second kind of transition.',origin:'new'});
 const p=patch('comparison.baselineComponents[1]','needs-evidence',{reason:'No documented sensing interface for the new transition.'});
 const r=await repairIntakeCandidate({candidate:c,requirements,observedUrls},env,transport([{patches:[p]}]),signal());
 assert.equal(r.candidate,null);assert.deepEqual(r.needsEvidence,[{path:p.path,component:'Unproven detector',reason:JSON.parse(p.valueJson).reason}]);
 const plain=candidate();
 assert.deepEqual((await repairIntakeCandidate({candidate:plain,requirements,observedUrls},env,transport([]),signal())).candidate,plain);
 const noSource=candidate();noSource.implementation.sourceUrl='https://unobserved.example/new';
 const missing=await repairIntakeCandidate({candidate:noSource,requirements,observedUrls},env,transport([]),signal());
 assert.equal(missing.candidate,null);assert.equal(missing.needsEvidence[0].component,model);
});

test('new allocations require exact previously declared identities and the complete validation runs after edits',()=>{
 const c=candidate();c.comparison.baselineComponents=[];
 assert.equal(candidateRepairScope(c,requirements,observedUrls).issues[0].component,model);
 assert.deepEqual(run(c,[patch('comparison.baselineComponents','allocate-core',core)]).validated.comparison.baselineComponents,[core]);
 assert.throws(()=>run(c,[patch('comparison.baselineComponents','allocate-core',{...core,component:'Elsewhere'})]));
 const invalid=run(c,[patch('comparison.baselineComponents','allocate-core',{...core,requirementIds:['invented']})]);
 assert.equal(invalid.candidate,null);assert.match(invalid.reason,/需求编号/);
});

test('repair a zero-addition baseline only for the flagged core and its existing requirement, retaining earlier gaps',()=>{
 const c=candidate();c.comparison.withoutNewHardware.physicalGapIds=['VIEW'];
 const v={addGapIds:['OPEN'],plan:'The existing terminal can display records but cannot sense the door.',reason:'A contact is required to record the trigger.'};
 const make=value=>patch('comparison.withoutNewHardware','amend-no-hardware',value);
 const result=run(c,[make(v)]);
 assert.deepEqual(result.candidate.comparison.withoutNewHardware.physicalGapIds,['VIEW','OPEN']);
 assert.deepEqual(result.candidate.implementation,c.implementation);assert.deepEqual(result.candidate.sources,c.sources);
 assert.throws(()=>run(c,[make({...v,addGapIds:['UNKNOWN']})]));
 assert.throws(()=>run(c,[make({...v,addGapIds:['VIEW']})]));
});
