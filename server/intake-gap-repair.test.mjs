import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {assessIntakeGap} from './intake-gap-repair.mjs';

const url='https://vendor.example/field/L20',req={id:'R',kind:'goal',text:'Read a time-stamped opening count.',acceptance:'Observe one new recorded opening at its time.'};
const impl={component:'L20',kind:'module',interfaceKind:'signal',sourceUrl:url,interfaceQuote:'The contact closes while the door is open.',
 interfaceDescription:'Read a dry contact transition.',projectWork:'Count transitions on a timer.'};
const need={id:'contact',deviceUse:'dedicated-hardware',physicalFunction:'sensing',role:'door contact',requiredInterface:'One binary output',
 requirementIds:['R'],necessity:'Detect the opening.',simplerAlternative:'Display alone cannot acquire it.',existingModel:'',existingSourceIds:[]};
const unit={needId:'contact',need,status:'verified',component:'L20 board',implementation:impl,doc:{status:'verified',sourceUrl:url,interfaceQuote:impl.interfaceQuote,
 sourceSha256:createHash('sha256').update('offline manual').digest('hex')}};
const route={id:'door',name:'Log one opening',capability:'Detect a contact change',useImpact:'Fit it beside the door.',sources:[{url}],implementation:impl,
 comparison:{mechanism:'Door contact edges',baseline:'Fit a contact to the door.',withoutNewHardware:{plan:'Use a display.',physicalGapIds:['R'],reason:'A display cannot sense the door.'},
 baselineComponents:[{component:'L20',origin:'new',contribution:'Detect the opening',requirementIds:['R']}],requirementChecks:[
 {requirementId:'R',status:'gap',gapKind:'sensing',reason:'Counter not yet implemented.'}],supportingItems:[],additions:[]},
 capabilityHandoffs:[],connectionPaths:[]};
const issue={code:'uncovered-physical-gap',path:'comparison.requirementChecks[0]',requirementId:'R',gapKind:'sensing'};
const context={candidate:route,issue,requirements:[req],plan:{needs:[need]},units:[unit],observedUrls:[url]};
function run(ctx,resolution,inspect=()=>{}){
 return assessIntakeGap(ctx,{OPENAI_MODEL:'fixture',OPENAI_API_KEY:'offline-only'},async(_url,opts)=>{
  const b=JSON.parse(opts.body);assert.equal(b.text.format.name,'hardware_intake_gap_repair');assert.equal(b.tools,undefined);
  inspect(JSON.parse(b.input));
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({resolution})}]}]});
 },new AbortController().signal);
}
const defer={decision:'downstream',evidenceId:'E1',reason:'The contact supplies an opening edge. The counter and clock must process it.',
 responsibility:'downstream-software',expectedOutput:'One opening event with its time.',prerequisite:'Implement and run the edge-counting software.',
 verification:'Open the door once and compare the recorded count and time.'};
test('software deferral retains observed source, actual acceptance and hardware while preserving unrelated records',async()=>{
 const c=structuredClone(context),prior=structuredClone(c);
 const r=await run(c,defer,input=>{assert.equal(input.evidence[0].interfaceQuote,impl.interfaceQuote);assert.equal(input.evidence[0].needId,need.id);});
 assert.equal(r.decision,'downstream');assert.equal(r.validated.comparison.requirementChecks[0].gapKind,'software');
 const h=r.candidate.capabilityHandoffs[0];assert.ok(h.acceptance.includes(req.acceptance));assert.ok(h.acceptance.includes(defer.verification));
 assert.deepEqual(h.sourceUrls,[url]);assert.deepEqual(r.candidate.implementation,impl);assert.deepEqual(r.candidate.connectionPaths,[]);
 assert.deepEqual(c,prior);
});
test('platform permission stays conditional on a concrete recorded path to the target',async()=>{
 const result={...defer,responsibility:'platform-access',prerequisite:'Assume access to Invented Phone 7.'};
 assert.equal((await run(context,result)).decision,'unsupported');
 const c=structuredClone(context);c.candidate.connectionPaths.push({id:'target',from:'Field logger',to:'Owner terminal',medium:'hybrid',transport:'USB via logger',
  targetStatus:'unknown',targetModel:'',permissions:['Terminal must grant USB access.'],sourceUrls:[url],requirementIds:['R'],acceptance:'Terminal reads an opening event.'});
 const r=await run(c,result);assert.equal(r.decision,'downstream');assert.equal(r.validated.comparison.requirementChecks[0].gapKind,'platform-access');
 assert.deepEqual(r.candidate.connectionPaths,c.candidate.connectionPaths);
 const h=r.candidate.capabilityHandoffs[0];assert.ok(h.prerequisite.includes('Terminal must grant USB access.'));assert.ok(!JSON.stringify(r.candidate).includes('Invented Phone 7'));
});
test('reference an existing interface only if the selected route and its immutable verified receipt agree',async()=>{
 const verdict={decision:'existing-interface',reason:'The documented contact provides the required input.',evidenceId:'E1',physicalFunction:'sensing'};
 const r=await run(context,verdict);assert.equal(r.decision,'existing-interface');assert.equal(r.validated.comparison.requirementChecks[0].status,'covered');
 assert.equal(r.candidate.capabilityHandoffs[0].responsibility,'physical-required');
 for(const v of [{...verdict,evidenceId:'E2'},{...verdict,physicalFunction:'actuation'},{...verdict,model:'other'},{...defer,sourceUrl:'alternate'}])
  assert.equal((await run(context,v)).decision,'unsupported');
 for(const edit of [{units:[{...unit,status:'unresolved'}]},{units:[{...unit,doc:{...unit.doc,interfaceQuote:'Another quote'}}]},
   {units:[{...unit,doc:{...unit.doc,sourceSha256:'fake'}}]}]){
  assert.equal((await run({...context,...edit},verdict,input=>assert.deepEqual(input.evidence,[]))).decision,'unsupported');
 }
});
test('request one scoped physical research unit, without editing a candidate, changing receipts or asserting a new verified model',async()=>{
 const newNeed={...need,id:'travel',requiredInterface:'Independently measure the door travel.',role:'Travel measurement'};
 const v={decision:'research-one',reason:'Binary transitions cannot measure the requested travel.',need:newNeed};
 const old=structuredClone(context);
 const r=await run(context,v);assert.equal(r.decision,'research-one');assert.deepEqual(r.need,newNeed);assert.equal(r.candidate,undefined);assert.deepEqual(context,old);
 for(const change of [{id:'contact'},{requirementIds:['other']},{existingModel:'Made up'},{role:'https://fake.example'},{deviceUse:'companion'},{physicalFunction:'control'}])
  assert.equal((await run(context,{...v,need:{...newNeed,...change}})).decision,'unsupported');
});
test('untrusted scope cannot open a different requirement, valid candidate, or unrelated assembly error',async()=>{
 const clean=structuredClone(context);clean.candidate.comparison.requirementChecks[0]={...clean.candidate.comparison.requirementChecks[0],status:'covered',gapKind:'none'};
 for(const c of [clean,{...context,issue:{...issue,requirementId:'other'}},{...context,issue:{...issue,path:'implementation'}}]){
  assert.equal((await run(c,defer,()=>assert.fail('No model may run for this scope'))).decision,'unsupported');
 }
});

test('a contact reading cannot supply a downstream vibration or mechanical fit; a documented actuator can leave its control software pending',async()=>{
 const c=structuredClone(context);
 c.requirements[0]={...req,text:'Vibrate when the door opens.',acceptance:'Feel the vibration at the handle after opening the door.'};
 for(const k of ['action','structure']){
  c.issue.gapKind=k;c.candidate.comparison.requirementChecks[0].gapKind=k;
  assert.equal((await run(c,defer)).decision,'unsupported');
 }
 c.issue.gapKind='action';c.candidate.comparison.requirementChecks[0].gapKind='action';
 c.plan.needs[0].physicalFunction='actuation';
 assert.equal((await run(c,defer,input=>assert.deepEqual(input.evidence,[]))).decision,'unsupported');
 const actuator={...impl,component:'Motor A',interfaceKind:'command',interfaceDescription:'Drive the vibration motor.',
  interfaceQuote:'A high enable signal starts the vibration motor.'};
 c.candidate.comparison.baselineComponents[0].component=actuator.component;c.candidate.implementation=actuator;c.units[0].implementation=actuator;
 c.units[0].doc.interfaceQuote=actuator.interfaceQuote;
 const good=await run(c,{...defer,reason:'The motor supports vibration; control is pending.',expectedOutput:'Vibrate upon opening.',
  prerequisite:'Implement the trigger loop.',verification:'Open the door and feel the handle.'});
 assert.equal(good.decision,'downstream');assert.ok(good.candidate.capabilityHandoffs[0].hardwareInput.includes('Motor A'));
});
test('repairing one gap leaves an unrelated uncovered matter intact and pending',async()=>{
 const c=structuredClone(context);
 c.requirements.push({...req,id:'S',text:'Count another doorway.',acceptance:'Observe a second counter.'});
 c.candidate.comparison.requirementChecks.push({requirementId:'S',status:'gap',gapKind:'sensing',reason:'No second contact.'});
 const original=structuredClone(c);
 const r=await run(c,defer);assert.equal(r.decision,'downstream');assert.equal(r.validated,undefined);
 assert.deepEqual(r.draft.comparison.requirementChecks[1],original.candidate.comparison.requirementChecks[1]);
 assert.equal(r.remainingIssues[0].requirementId,'S');assert.deepEqual(c,original);
});
