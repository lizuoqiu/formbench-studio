import assert from 'node:assert/strict';
import test from 'node:test';
import {pruneObservations} from './intake-observation-pruning.mjs';
import {validateIntakePlan} from './intake-baseline-validation.mjs';

const requirements=['event','use','color'].map(id=>({id,text:id,sourceIds:['prompt']}));
const need=(id,physicalFunction,requirementIds,deviceUse='dedicated-hardware')=>({id,physicalFunction,requirementIds,deviceUse,
 role:id,requiredInterface:id,necessity:id,simplerAlternative:id,existingSourceIds:[],existingModel:''});
const contact=need('contact','sensing',['event']),optical=need('optical','sensing',['event']);
const extra=need('spectrum','sensing',['event','color']),indicator=need('indicator','actuation',['use']);
const uplink=need('link','communication',['event']),companion=need('display','communication',['use'],'companion');
const option=(id,...needIds)=>({id,mechanism:id,useImpact:id,needIds});
function fixture(needs,routeOptions=[]){
 return {status:'research',baseline:'Requires spectrum readings.',note:'Measure spectrum.',
  withoutNewHardware:{physicalSource:'missing',physicalGapIds:[...new Set(needs.filter(n=>n.deviceUse!=='companion').flatMap(n=>n.requirementIds))],
   plan:'Missing spectrum',reason:'Requires spectrum'},needs,routeOptions,
  assessment:requirements.map(r=>({requirementId:r.id,needIds:needs.filter(n=>n.requirementIds.includes(r.id)).map(n=>n.id),
   baselineContribution:'Old assessment for '+r.id})),moduleSeparations:[]};
}

test('pruning updates both references and prose and preserves independent alternatives, companions and actuators',()=>{
 const initial=fixture([contact,optical,extra,indicator,uplink,companion],[
  option('contact-route','spectrum','contact','link','indicator','display'),option('optical-route','optical','link','indicator','display'),
  option('spectrum-only','spectrum')]);
 initial.moduleSeparations=[{firstNeedId:'spectrum',secondNeedId:'indicator'},{firstNeedId:'contact',secondNeedId:'indicator'}];
 const snapshot=structuredClone(initial);
 const {plan}=pruneObservations(initial,['spectrum'],requirements,[]);
 assert.deepEqual(initial,snapshot);
 assert.deepEqual(validateIntakePlan(plan,requirements),plan);
 assert.deepEqual(plan.needs.map(n=>n.id),['contact','optical','indicator','link','display']);
 assert.deepEqual(plan.assessment.map(r=>r.needIds),[['contact','optical','link'],['indicator','display'],[]]);
 assert.deepEqual(plan.withoutNewHardware.physicalGapIds,['event','use']);
 assert.deepEqual(plan.moduleSeparations,[initial.moduleSeparations[1]]);
 assert.deepEqual(plan.routeOptions.map(o=>o.needIds),[['contact','link','indicator','display'],['optical','link','indicator','display']]);
 assert.equal(plan.routeOptions[1],initial.routeOptions[1]);
 assert.equal(plan.assessment[1],initial.assessment[1]);
 assert.doesNotMatch(JSON.stringify(plan),/spectrum/i);
});

test('only unnecessary dedicated sensing is removable, not another role on the same product',()=>{
 const sameModule=fixture([{...extra,role:'M4 optical input'},{...indicator,role:'M4 visible signal'},uplink,companion]);
 for(const id of ['link','display','indicator','unknown'])assert.ok(pruneObservations(sameModule,[id],requirements).reason,id);
 const unchanged=pruneObservations(sameModule,[],requirements);assert.equal(unchanged.plan,sameModule);
 const wording={baseline:'单个模块控制指示。',assessment:[{requirementId:'event',baselineContribution:'按原条件验收。'}],
  withoutNewHardware:{plan:'现有终端可以下发命令。',reason:'仍缺实际指示。'}};
 const {plan}=pruneObservations(sameModule,['spectrum'],requirements,[],wording);
 assert.equal(plan.baseline,wording.baseline);assert.equal(plan.withoutNewHardware.plan,wording.withoutNewHardware.plan);
 assert.equal(plan.assessment[0].baselineContribution,wording.assessment[0].baselineContribution);
 assert.equal(plan.needs[0].role,'M4 visible signal');
});

test('removing the sole observation never silently promotes a terminal or its uplink to a finished design',()=>{
 for(const needs of [[extra],[extra,companion],[extra,companion,uplink]]){
  const result=pruneObservations(fixture(needs),['spectrum'],requirements);
  assert.ok(result.reason);assert.equal(result.plan,undefined);
 }
 const bridge={...uplink,requirementIds:['use']};
 const {plan}=pruneObservations(fixture([extra,bridge]),['spectrum'],requirements);
 assert.equal(plan.status,'research');assert.deepEqual(plan.needs,[bridge]);
});

test('alternative-only leftovers require replanning rather than joining them to an unrelated mechanism',()=>{
 const initial=fixture([extra,contact,uplink],[option('color','spectrum','link'),option('contact','contact')]);
 const result=pruneObservations(initial,['spectrum'],requirements);
 assert.ok(result.reason);assert.equal(result.plan,undefined);
});

test('a reviewed remaining software plan is kept for an original requirement without inventing a sensor mapping',()=>{
 const specific={...extra,requirementIds:['color']},active={...contact,requirementIds:['event']};
 const initial=fixture([specific,active,uplink,companion]);
 initial.assessment[1].baselineContribution='Show spectrum on the display.';
 const wording={assessment:[{requirementId:'color',baselineContribution:'在终端按时段整理保留的接触事件，处理效果留待实测。'}]};
 const {plan}=pruneObservations(initial,[specific.id],requirements,[],wording);
 assert.deepEqual(plan.assessment[2],{requirementId:'color',baselineContribution:wording.assessment[0].baselineContribution,needIds:[]});
 assert.doesNotMatch(plan.assessment[1].baselineContribution,/spectrum/);assert.deepEqual(plan.needs.find(n=>n.id===active.id),active);
 assert.match(plan.note,/按保留的硬件职责/);
});
