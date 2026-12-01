import test from 'node:test';
import assert from 'node:assert/strict';
import {applyBaselineFields,repairBaselineFields} from './intake-baseline-repair.mjs';
import {validateIntakePlan} from './intake-baseline-plan.mjs';

const requirements=[{id:'R1',kind:'goal',text:'Notify on opening.'},{id:'R2',kind:'preference',text:'Read later.'}];
const draft={status:'research',baseline:'Fit one sensor.',note:'',withoutNewHardware:{plan:'Use the existing display.',reason:'No physical input.',physicalSource:'missing',physicalGapIds:['R1']},
 needs:[{id:'sense',role:'Detect closure',requiredInterface:'Read a binary signal',requirementIds:['R1'],necessity:'Provides opening signal.',simplerAlternative:'Display has no switch.',
  deviceUse:'dedicated-hardware',physicalFunction:'sensing',existingModel:'',existingSourceIds:[]}],
 routeOptions:[],assessment:[{requirementId:'R1',baselineContribution:'Physical switch provides events',needIds:['sense']},{requirementId:'R2',baselineContribution:'Use a display',needIds:[]}]};
const patch=(path,value)=>({path,valueJson:JSON.stringify(value)});
const apply=(c,issues,patches)=>applyBaselineFields({draft:c,requirements,issues},patches);
const env={OPENAI_MODEL:'test-model',OPENAI_API_KEY:'offline'};
const assertInvalid=fn=>assert.throws(fn,e=>e.baselinePatchInvalid===true);
test('replace only an exact invalid reference; both retained plan and unaffected requirement row survive',async()=>{
 const c=structuredClone(draft);c.needs[0].requirementIds[0]='R9';const original=structuredClone(c);
 const issues=[{path:'/needs/0/requirementIds/0',reason:'Unknown source ID',allowedValues:['R1','R2']}];
 const send=async(_url,{body})=>{
  const request=JSON.parse(body);assert.equal(request.text.format.name,'hardware_intake_baseline_repair');assert.equal(request.tools,undefined);
  assert.deepEqual(request.text.format.schema.properties.patches.items.properties.path.enum,[issues[0].path]);
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({patches:[patch(issues[0].path,'R1')]})}]}]});};
 const result=await repairBaselineFields({draft:c,issues,requirements},env,send,new AbortController().signal);
 assert.deepEqual(c,original);assert.deepEqual(result.plan,draft);assert.deepEqual(validateIntakePlan(result.plan,requirements),draft);
 for(const p of [patch('/status','no-new-hardware'),patch('/needs/0/requirementIds/0','R4'),patch('/needs/0/requirementIds',['R1']),patch('/assessment/1/needIds',[])])
  assertInvalid(()=>apply(c,issues,[p]));
});
test('several authorized removals and token replacements use the original indices',()=>{
 const c=structuredClone(draft);c.needs[0].requirementIds=['bad','drop','replace'];
 const issues=[0,1,2].map(i=>({path:'/needs/0/requirementIds/'+i,allowRemove:i<2}));
 const changes=[patch(issues[0].path,null),patch(issues[2].path,'R1'),patch(issues[1].path,null)];
 assert.deepEqual(apply(c,issues,changes).plan,draft);
 assertInvalid(()=>apply(c,issues,[patch(issues[2].path,null)]));
 assertInvalid(()=>apply(c,issues,[patch(issues[0].path,null),patch(issues[0].path,'R1')]));
});
test('append only the missing authorized requirement row and reject arbitrary objects or replacing the assessment',()=>{
 const c=structuredClone(draft),missing=c.assessment.pop(),issue={path:'/assessment/-',requirementId:'R2'};
 assert.deepEqual(apply(c,[issue],[patch(issue.path,missing)]).plan,draft);
 assertInvalid(()=>apply(c,[issue],[patch(issue.path,{...missing,requirementId:'R1'})]));
 assertInvalid(()=>apply(c,[issue],[patch(issue.path,{...missing,sourceUrl:'https://invented.example'})]));
 assertInvalid(()=>apply(c,[issue],[patch('/assessment',[missing])]));
 assertInvalid(()=>apply(draft,[issue],[patch(issue.path,missing)]));
});
test('missing field is restored independently; whole rows, extra keys and unauthorized enum values cannot enter',()=>{
 const c=structuredClone(draft);delete c.withoutNewHardware.plan;
 assert.deepEqual(apply(c,[{path:'/withoutNewHardware/plan'}],[patch('/withoutNewHardware/plan',draft.withoutNewHardware.plan)]).plan,draft);
 for(const [path,val] of [['/needs/0',draft.needs[0]],['/withoutNewHardware',{...c.withoutNewHardware}],['/needs/0/model','Invented'],
  ['/status','almost-ready'],['/needs/0/requirementIds',['R1','unknown']],['/__proto__/bad','x']]){
  assertInvalid(()=>apply(c,[{path}],[patch(path,val)]));
 }
});
test('baseline model transport errors keep their provider or user-cancellation semantics',async()=>{
 const c=structuredClone(draft);delete c.note;
 const controller=new AbortController(),error=new Error('user cancelled');controller.abort(error);
 await assert.rejects(repairBaselineFields({draft:c,requirements,issues:[{path:'/note'}]},env,()=>assert.fail('no request'),controller.signal),actual=>actual===error&&!actual.baselinePatchInvalid);
});

test('wrong-type sections and non-object rows may be rebuilt only at the damaged structure',()=>{
 for(const [where,wrong,right] of [['/withoutNewHardware',null,draft.withoutNewHardware],['/needs','not a list',draft.needs],
  ['/assessment',{},draft.assessment],['/routeOptions','broken',[]],['/needs/0',false,draft.needs[0]],['/assessment/1',null,draft.assessment[1]]]){
  const c=structuredClone(draft),names=where.slice(1).split('/'),k=names.pop(),parent=names.reduce((o,field)=>o[field],c);
  parent[k]=wrong;const result=apply(c,[{path:where}],[patch(where,right)]);
  assert.deepEqual(result.plan,draft);
 }
 const c=structuredClone(draft);c.needs='broken';
 assertInvalid(()=>apply(c,[{path:'/needs'}],[patch('/needs',[{...draft.needs[0],model:'unexpected'}])]));
 assertInvalid(()=>apply(draft,[{path:'/needs'}],[patch('/needs',[])]));
 assertInvalid(()=>apply(draft,[{path:'/assessment'}],[patch('/assessment',[])]));
});

test('invalid model JSON is a rejected patch; a 429 is a provider error',async()=>{
 const c=structuredClone(draft);delete c.note;const input={draft:c,requirements,issues:[{path:'/note'}]};
 const malformed=async()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'not JSON'}]}]});
 await assert.rejects(repairBaselineFields(input,env,malformed,new AbortController().signal),e=>e.baselinePatchInvalid===true);
 const limited=async()=>Response.json({error:{code:'rate_limit_exceeded'}},{status:429});
 await assert.rejects(repairBaselineFields(input,env,limited,new AbortController().signal),e=>!e.baselinePatchInvalid);
});

test('only the flagged hardware unit may revise ownership, function and its signed interview sources',()=>{
 const c=structuredClone(draft),requirementsWithSources=[{...requirements[0],text:'Read the LV-12 switch I have installed.',sourceIds:['prompt','turn:2']},{...requirements[1],sourceIds:['turn:4']}];
 c.needs[0]={...c.needs[0],deviceUse:'companion',physicalFunction:'sensing',existingModel:'invented label',existingSourceIds:['made-up']};
 c.needs.push({...c.needs[0],id:'unchanged',role:'Drive a light.',deviceUse:'dedicated-hardware',physicalFunction:'actuation',existingModel:'',existingSourceIds:[]});
 const prior=structuredClone(c);
 const issues=[
  {path:'/needs/0/deviceUse',allowedValues:['dedicated-hardware','existing-dedicated']},
  {path:'/needs/0/physicalFunction'}, {path:'/needs/0/existingSourceIds/0',allowedValues:['turn:2']},
  {path:'/needs/0/role'},{path:'/needs/0/requiredInterface'},{path:'/needs/0/necessity'},{path:'/needs/0/simplerAlternative'},
  {path:'/needs/0/existingModel',allowedValues:['LV-12','']}
 ];
 const run=patches=>applyBaselineFields({draft:c,requirements:requirementsWithSources,issues},patches).plan;
 const fixed=run([patch(issues[0].path,'existing-dedicated'),patch(issues[1].path,'sensing'),patch(issues[2].path,'turn:2'),
  patch(issues[3].path,'Read the existing dedicated contact'),patch(issues[7].path,'LV-12')]);
 assert.deepEqual(c,prior);assert.deepEqual(fixed.needs[1],prior.needs[1]);assert.deepEqual(fixed.assessment,prior.assessment);
 assert.equal(fixed.needs[0].existingModel,'LV-12');assert.deepEqual(fixed.needs[0].existingSourceIds,['turn:2']);assert.equal(fixed.needs[0].requiredInterface,prior.needs[0].requiredInterface);
 for(const [field,value] of [[issues[0].path,'prefer-hardware'],[issues[0].path,'companion'],[issues[1].path,'video'],
  [issues[2].path,'R1'],[issues[2].path,'turn:404'],[issues[2].path,'turn:4'],['/needs/1/deviceUse','existing-dedicated'],[issues[7].path,'Invented model'],[issues[7].path,{}],
  ['/needs/0/requirementIds',[]],['/needs/0',prior.needs[0]],['/needs',prior.needs]])assertInvalid(()=>run([patch(field,value)]));
});

test('an entire evidence-ID field can be cleared or filled only when separately diagnosed',()=>{
 const c=structuredClone(draft),requirementsWithSources=[{...requirements[0],sourceIds:['prompt']}];
 const path='/needs/0/existingSourceIds',input={draft:c,requirements:requirementsWithSources,issues:[{path,allowedValues:['prompt']}]};
 assert.deepEqual(applyBaselineFields(input,[patch(path,[])]).plan.needs[0].existingSourceIds,[]);
 assert.deepEqual(applyBaselineFields(input,[patch(path,['prompt'])]).plan.needs[0].existingSourceIds,['prompt']);
 for(const value of [['R1'],['http://unknown'],['prompt','prompt']])assertInvalid(()=>applyBaselineFields(input,[patch(path,value)]));
});

test('a zero-addition physical-source correction is isolated to the diagnosed enum',()=>{
 const prior=structuredClone(draft);prior.withoutNewHardware.physicalSource='companion';
 const path='/withoutNewHardware/physicalSource',issues=[{path,allowedValues:['missing','existing-dedicated']}];
 assert.deepEqual(apply(prior,issues,[patch(path,'missing')]).plan,draft);
 for(const [p,value] of [[path,'made-up'],[path,'companion'],['/status','no-new-hardware'],['/withoutNewHardware/physicalGapIds',[]],['/withoutNewHardware',draft.withoutNewHardware]])assertInvalid(()=>apply(prior,issues,[patch(p,value)]));
 for(const value of ['not-needed','missing','existing-dedicated','companion']){
  assert.equal(apply(prior,[{path}],[patch(path,value)]).plan.withoutNewHardware.physicalSource,value);
 }
 const broken=structuredClone(draft);broken.withoutNewHardware=null;
 assertInvalid(()=>apply(broken,[{path:'/withoutNewHardware'}],[patch('/withoutNewHardware',{...draft.withoutNewHardware,physicalSource:'invalid'})]));
});

test('append one independently required physical interface only at the explicit needs append pointer',()=>{
 const path='/needs/-',issues=[{path}],c=structuredClone(draft),item={...c.needs[0],id:'independent',role:'Obtain a necessary second input.'};
 const input={draft:c,requirements,issues};const append=v=>applyBaselineFields(input,[patch(path,v)]).plan;
 assert.deepEqual(append(item).needs,[...c.needs,item]);assert.deepEqual(c,draft);
 for(const v of [{...item,id:c.needs[0].id},{...item,deviceUse:'companion'},{...item,physicalFunction:'power'},
  {...item,physicalFunction:'communication'},{...item,requirementIds:[]},{...item,requirementIds:['invented']},{...item,role:''},
  {...item,existingModel:'unsubstantiated'},{...item,unexpected:'key'},{...item,deviceUse:'existing-dedicated'}])assertInvalid(()=>append(v));
 for(const replace of [patch('/needs',[item]),patch('/needs/1',item),patch('/needs/0/role','replace earlier unit')])assertInvalid(()=>applyBaselineFields(input,[replace]));
 assertInvalid(()=>applyBaselineFields(input,[patch(path,item),patch(path,{...item,id:'unapproved-second'})]));
 const full=structuredClone(c);full.needs=Array.from({length:13},(_,i)=>({...item,id:'need'+i}));assertInvalid(()=>apply(full,issues,[patch(path,item)]));
 const noHardware={...c,status:'no-new-hardware',needs:[],withoutNewHardware:{...c.withoutNewHardware,physicalSource:'companion'}};
 const withNew=apply(noHardware,issues,[patch(path,item)]);
 assert.equal(withNew.plan.needs.length,1);assert.equal(withNew.plan.status,'no-new-hardware');
 const partlyKnown={...item,deviceUse:'existing-dedicated',existingModel:'LV-12',existingSourceIds:['turn:2']};
 const known=applyBaselineFields({...input,requirements:[{...requirements[0],sourceIds:['turn:2']},requirements[1]]},[patch(path,partlyKnown)]);
 assert.deepEqual(known.plan.needs[1],partlyKnown);
});
