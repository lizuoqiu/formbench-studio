import assert from 'node:assert/strict';
import test from 'node:test';
import {baselineIssues,validateIntakePlan} from './intake-baseline-validation.mjs';
import {applyBaselineFields,repairBaselineFields} from './intake-baseline-repair.mjs';

const sources=[{id:'prompt',answer:'USB-C 是必须的。实时或稍后都行，实时可以。'},
 {id:'turn:1',answer:'稍后也可以。布置方式你来决定。',question:'想用蓝牙网关吗？'},
 {id:'turn:2',answer:'另一件事是桌面按钮。'}];
const requirements=[{id:'r',kind:'constraint',sourceIds:['prompt','turn:1']},{id:'act',kind:'goal',sourceIds:['turn:2']}];
const need=(id,req)=>({id,role:id,requiredInterface:id,requirementIds:[req],necessity:id,simplerAlternative:id,
 deviceUse:'dedicated-hardware',physicalFunction:'actuation',existingModel:'',existingSourceIds:[]});
const choice=(mode,options,quote)=>({requirementId:'r',needIds:['common'],mode,options,sourceId:'prompt',quote});
const strategy=(id,needIds,routeOptionIds)=>({id,needIds,routeOptionIds,mechanism:'接口比较',evidenceTarget:'核对真实接口'});
const basis={implementationChoices:[choice('required',['USB-C'],'USB-C 是必须的'),choice('any-of',['实时','稍后'],'实时或稍后都行'),
 {...choice('open',[],'布置方式你来决定'),sourceId:'turn:1'}],researchStrategies:[
 strategy('first',['local','common'],['local-route']),strategy('second',['remote'],['remote-route']),strategy('third',['common'],[])]};
function plan(){
 const needs=[need('local','r'),need('remote','r'),need('common','r'),need('act','act')];
 return {status:'research',baseline:'调查专用接口。',note:'',withoutNewHardware:{plan:'已有终端可发命令。',reason:'还缺实物。',physicalGapIds:['r','act'],physicalSource:'missing'},
  needs,assessment:requirements.map(r=>({requirementId:r.id,baselineContribution:'按场景确认。',needIds:needs.filter(n=>n.requirementIds.includes(r.id)).map(n=>n.id)})),
  routeOptions:['local','remote'].map(id=>({id:id+'-route',needIds:[id,'common','act'],mechanism:id,useImpact:id})),implementationBasis:structuredClone(basis)};
}
const diagnose=(p,ss=sources)=>baselineIssues(p,requirements,ss);
const change=(p,ss,proposals)=>applyBaselineFields({draft:p,requirements,sources:ss,issues:diagnose(p,ss)},
 Object.entries(proposals).map(([path,value])=>({path,valueJson:JSON.stringify(value)}))).plan;
const cp='/implementationBasis/implementationChoices/0',sp='/implementationBasis/researchStrategies';

test('preserves ordered strategies and source-backed choice modes, including legacy briefs without an implementation basis',()=>{
 const p=plan();
 assert.deepEqual(validateIntakePlan(p,requirements,sources),p);
 const split=sources.map(s=>s.id==='prompt'?{...s,answer:'USB-C 是必须的。实时也可以。两项都行。'}:s);
 p.implementationBasis.implementationChoices[1].quote='两项都行';
 assert.deepEqual(validateIntakePlan(p,requirements,split),p);
 assert.deepEqual(p.implementationBasis.researchStrategies.map(s=>s.id),['first','second','third']);
 delete p.implementationBasis;assert.deepEqual(validateIntakePlan(p,requirements),p);
});

test('an incorrect linked need is narrowed to this requirement; software-only choices and empty strategy lists remain valid',async()=>{
 const p=plan();p.implementationBasis.implementationChoices[0].needIds=['act'];
 const issue=diagnose(p).find(i=>i.path===cp+'/needIds/0');
 assert.deepEqual(issue.allowedValues,['local','remote','common']);assert.equal(issue.allowRemove,false);
 assert.deepEqual(change(p,sources,{[cp+'/needIds/0']:'common'}).implementationBasis,basis);
 p.implementationBasis.implementationChoices[0].needIds=[];p.implementationBasis.researchStrategies=[];
 assert.deepEqual(validateIntakePlan(p,requirements,sources),p);
 p.implementationBasis.implementationChoices=Array.from({length:25},()=>choice('required',['USB-C'],'USB-C 是必须的'));
 const issues=diagnose(p);assert.ok(issues.some(i=>i.basisNeedsReplan));
 await assert.rejects(repairBaselineFields({draft:p,requirements,sources,issues},{},()=>assert.fail('no model call')),/重新划分/);
});

test('uncited, cross-requirement, question-only and missing original answers do not establish a chosen implementation',async()=>{
 for(const [field,value,suffix] of [['sourceId','turn:2','sourceId'],['quote','蓝牙网关','quote'],['options',['桌面按钮'],'options/0']]){
  const p=plan();p.implementationBasis.implementationChoices[0][field]=value;
  assert.ok(diagnose(p).some(i=>i.path===cp+'/'+suffix));
 }
 const p=plan(),issues=diagnose(p,[]);
 assert.ok(issues.some(i=>i.sourceEvidenceUnavailable));
 await assert.rejects(repairBaselineFields({draft:p,requirements,sources:[],issues},{},()=>assert.fail('no access to originals')),/缺少原始用户答复/);
});

test('field repair cannot turn a required choice into an open choice or promote a fabricated user option',()=>{
 const p=plan();p.implementationBasis.implementationChoices[0].options=['蓝牙网关'];
 assert.deepEqual(diagnose(p).map(i=>i.path),[cp+'/options/0']);
 assert.throws(()=>change(p,sources,{[cp+'/mode']:'open',[cp+'/options']:[]}),/未经校验授权/);
 assert.throws(()=>change(p,sources,{[cp+'/options/0']:'另一件事'}),/仍不成立/);
 const fixed=change(p,sources,{[cp+'/options/0']:'USB-C'});
 assert.deepEqual(fixed.implementationBasis,basis);
 const tooFew=plan();tooFew.implementationBasis.implementationChoices[1].options=['实时'];
 const row='/implementationBasis/implementationChoices/1/options';
 assert.ok(diagnose(tooFew).some(i=>i.path===row));
 assert.throws(()=>change(tooFew,sources,{[row]:['实时','实时']}),/仍不成立/);
 assert.deepEqual(change(tooFew,sources,{[row]:['实时','稍后']}).implementationBasis,basis);
});

test('no strategy spans mutually exclusive alternatives or claims unsupported options, even with no explicit option IDs',()=>{
 const p=plan();p.implementationBasis.researchStrategies[0].needIds=['local','remote'];
 p.implementationBasis.researchStrategies[0].routeOptionIds=[];
 assert.ok(diagnose(p).some(i=>i.path===sp+'/0/needIds'));
 const q=plan();q.implementationBasis.researchStrategies[1].routeOptionIds=['local-route'];
 assert.deepEqual(diagnose(q).find(i=>i.path===sp+'/1/routeOptionIds/0').allowedValues,['remote-route']);
 assert.deepEqual(change(q,sources,{[sp+'/1/routeOptionIds/0']:'remote-route'}).implementationBasis,basis);
 const excess=plan();excess.implementationBasis.researchStrategies.push(strategy('late',['common'],[]));
 assert.deepEqual(change(excess,sources,{[sp+'/3']:null}).implementationBasis,basis);
 const typo=plan();typo.implementationBasis.implementationChoices[0].requirementId='missing';
 assert.deepEqual(change(typo,sources,{[cp+'/requirementId']:'r'}).implementationBasis,basis);
});

test('repair receives real user answers and its enum contains only the damaged implementation fields',async()=>{
 const p=plan();delete p.implementationBasis.researchStrategies[1].evidenceTarget;
 const target=sp+'/1/evidenceTarget',input={draft:p,requirements,sources,issues:diagnose(p)};
 const mock=async(u,opts)=>{
  const req=JSON.parse(opts.body);assert.deepEqual(JSON.parse(req.input).sources,sources);
  assert.deepEqual(req.text.format.schema.properties.patches.items.properties.path.enum,[target]);
  const reply={patches:[{path:target,valueJson:JSON.stringify('核对真实接口')}]};
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(reply)}]}]});
 };
 const result=await repairBaselineFields(input,{OPENAI_API_KEY:'fixture'},mock,new AbortController().signal);
 assert.deepEqual(result.plan.implementationBasis,basis);
});
