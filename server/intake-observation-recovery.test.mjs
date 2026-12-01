import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewObservations} from './intake-observation-review.mjs';
import {ModelStageError} from './design-review.mjs';

const sources=[{id:'prompt',answer:'请分别记录水箱水位和水温的变化。'}];
const observed=[
 {requirementId:'level-log',sourceId:'prompt',quote:'水箱水位'},
 {requirementId:'heat-log',sourceId:'prompt',quote:'水温'}
];
const requirements=observed.map(r=>({id:r.requirementId,kind:'goal',sourceIds:[r.sourceId],text:'记录'+r.quote+'。'}));
const needs=observed.map((r,i)=>({id:i===0?'level-probe':'heat-probe',role:r.quote,requiredInterface:r.quote+'读数',
 physicalFunction:'sensing',deviceUse:'dedicated-hardware',requirementIds:[r.requirementId]}));
const plan={status:'research',needs,routeOptions:[]};
const context={plan,requirements,sources,outcome:{status:'stated',description:sources[0].answer,observableResults:observed}};
const env={OPENAI_API_KEY:'offline-fixture',OPENAI_MODEL:'offline-test'};
const signal=()=>new AbortController().signal;
const checks=observed.map((r,i)=>({needId:needs[i].id,decision:'keep',requirementIds:[r.requirementId],sourceId:r.sourceId,
 quote:r.quote,remainingNeedIds:[needs[1-i].id],remainingPlan:i===0?'水温通道仍能记录温度。':'水位通道仍能记录液面变化。',
 lostOutcome:i===0?'只知道水温不能确定有多少水。':'只知道水位不能确定水是否在升温。',
 distinguish:{requirementId:r.requirementId,observableQuote:r.quote,first:i===0?'水面高度 10 cm。':'水温 15 °C。',
  second:i===0?'水面高度 20 cm。':'水温 35 °C。',sameRemainingEvidence:i===0?'两次温度均为 20 °C。':'两次水面高度均为 10 cm。'}}));

function offlineReview(replies){
 const requests=[];
 const send=async(_url,options)=>{
  const body=JSON.parse(options.body);
  assert.equal(body.text.format.name,'hardware_intake_observation_review');assert.ok(!body.tools?.length);
  const input=JSON.parse(body.input),spec=body.text.format.schema.properties.checks;
  const index=requests.length;requests.push(input);
  assert.ok(index<replies.length,'unexpected additional call to the review model');
  const {expectedIds,rows}=replies[index];
  assert.deepEqual(input.observationIds,expectedIds);
  assert.deepEqual(input.removalCases.map(c=>c.needId),expectedIds);
  assert.deepEqual(spec.items.properties.needId.enum,expectedIds);
  assert.equal(spec.minItems,expectedIds.length);assert.equal(spec.maxItems,expectedIds.length);
  const message={observableResults:observed,checks:rows,question:null};
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(message)}]}]});
 };
 return {send,requests};
}

test('a missing observation row resumes after interruption by requesting only that row',async()=>{
 const first=offlineReview([{expectedIds:needs.map(n=>n.id),rows:[checks[0]]}]);
 let saved;
 await assert.rejects(reviewObservations({...context,onAttempt:receipt=>{
  if(!receipt.attempts?.length)return;
  saved=structuredClone(receipt);throw Error('fixture worker interrupted after saving progress');
 }},env,first.send,signal()),/fixture worker interrupted/);
 assert.equal(first.requests.length,1);
 assert.deepEqual(saved.checks,[checks[0]]);
 assert.deepEqual(saved.attempts[0].expectedIds,needs.map(n=>n.id));
 assert.deepEqual(saved.attempts[0].receivedIds,[needs[0].id]);
 assert.ok(saved.attempts[0].reason.trim());
 const retry=offlineReview([{expectedIds:[needs[1].id],rows:[checks[1]]}]);
 const completed=await reviewObservations({...context,previousAttempt:saved},env,retry.send,signal());
 assert.equal(retry.requests.length,1);assert.deepEqual(completed.review.checks,checks);
 assert.deepEqual(completed.review.observableResults,observed);
 assert.equal(completed.review.attempts,undefined);
});

test('two invalid replies preserve private diagnostics and retrying the same evidence does not spend another call',async()=>{
 const privateText='原始响应中的错误引文，仅供本机诊断';
 const invalid={...checks[1],quote:privateText};
 const model=offlineReview([{expectedIds:needs.map(n=>n.id),rows:[checks[0]]},{expectedIds:[needs[1].id],rows:[invalid]}]);
 let saved;
 const fail=error=>{
  assert.ok(error instanceof ModelStageError);assert.ok(error.message.trim());
  assert.ok(!error.message.includes(privateText));return true;
 };
 await assert.rejects(reviewObservations({...context,onAttempt:r=>{saved=structuredClone(r);}},env,model.send,signal()),fail);
 assert.equal(model.requests.length,2);assert.deepEqual(saved.checks,[checks[0]]);
 assert.deepEqual(saved.attempts.map(a=>a.expectedIds),[needs.map(n=>n.id),[needs[1].id]]);
 assert.deepEqual(saved.attempts.map(a=>a.receivedIds),[[needs[0].id],[needs[1].id]]);
 assert.ok(saved.attempts.every(a=>a.reason.trim()));
 assert.ok(JSON.stringify(saved.attempts[1].response).includes(privateText));
 const exhausted=offlineReview([]);
 await assert.rejects(reviewObservations({...context,previousAttempt:saved},env,exhausted.send,signal()),fail);
 assert.ok(!exhausted.requests.length);
});
