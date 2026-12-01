import assert from 'node:assert/strict';
import test from 'node:test';
import {observationIdsForReview} from './intake-observation-scope.mjs';

const req={id:'result',kind:'goal',sourceIds:['answer']};
const sensor=id=>({id,deviceUse:'dedicated-hardware',physicalFunction:'sensing',requirementIds:[req.id],role:id,requiredInterface:id});
const input=sensor('sample'),other=sensor('position');
const communication={...sensor('link'),physicalFunction:'communication'};
const actuator={...sensor('light'),physicalFunction:'actuation'};
const companion={...sensor('phone'),deviceUse:'companion'};
const quote=value=>({sourceId:'answer',quote:value});
const outcome=(limits=[],results=[])=>({observationLimits:limits.map(quote),
 observableResults:results.map(value=>({...quote(value),requirementId:req.id}))});
const inspect=(needs,scope,alternatives=[])=>observationIdsForReview({status:'research',needs,
 routeOptions:alternatives.map((needIds,i)=>({id:'option-'+i,needIds}))},scope,[req]);

test('co-occurring independent sensing always gets reviewed, without adding actuation, transport or the companion',()=>{
 for(const scope of [{},outcome(),outcome([],['record when the lid opens'])]){
  assert.deepEqual(inspect([input,communication,other,actuator,companion],scope),['sample','position']);
 }
});

test('any explicit observation boundary sends even one unspecified or apparently aligned input to a scope check',()=>{
 for(const boundary of ['我只看有没有开盖','I want only the opening event.','No quiero medir el color.','من دون تسجيل درجات الحرارة']){
  const scoped=outcome([boundary],['opening event']);
  assert.deepEqual(inspect([input,communication,actuator],scoped),['sample']);
  assert.deepEqual(inspect([{...input,role:'opening event',requiredInterface:'Directly senses the opening event.'},communication],scoped),['sample']);
 }
});

test('a concrete desired result alone does not impose a scope restriction or force a lone input into a multi-input review',()=>{
 for(const scope of [{},outcome(),outcome([],['知道今晚有没有开盖']),outcome([],['whether the lid opens'])]){
  assert.deepEqual(inspect([input,communication,actuator],scope),[]);
 }
});

test('one sensor in each mutually exclusive design is not counted as multiple sensors in the product',()=>{
 const alternatives=[['sample','link'],['position','link']];
 assert.deepEqual(inspect([input,other,communication],outcome([],['盖子打开']),alternatives),[]);
 assert.deepEqual(inspect([input,other,communication],outcome(['观测范围已限定']),alternatives),['sample','position']);
});

test('routing depends on structured scope and topology, irrespective of the wording of sensors and source quotations',()=>{
 const needs=[input,other,communication],routes=[['sample','position','link'],['position','link']];
 const translated=needs.map(n=>({...n,role:'別の言い方',requiredInterface:'換個說法也相同',necessity:'Keine Schlüsselwörter.'}));
 for(const [a,b] of [[outcome(),outcome()],[outcome(['first boundary']),outcome(['另一种表述'])]]){
  assert.deepEqual(inspect(needs,a,routes),inspect(translated,b,routes));
 }
});
