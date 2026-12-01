import test from 'node:test';
import assert from 'node:assert/strict';
import {observationIdsForReview,reviewObservations} from './intake-observation-review.mjs';

const need=(id,physicalFunction)=>({id,physicalFunction,deviceUse:'dedicated-hardware',requirementIds:['base']});
const plan={status:'research',needs:[need('scale','sensing'),need('color','sensing'),need('send','communication')]};
const sources=[{id:'prompt',answer:'我只关心每次加了多少原料。',question:'是要看原料的颜色吗？'}];
const requirements=[{id:'base',kind:'goal',text:'记录每次加料量。',sourceIds:['prompt']}];
const outcome={observationLimits:[{sourceId:'prompt',quote:'只关心每次加了多少原料'}]};
const row=needId=>({needId,decision:'keep',requirementIds:['base'],sourceId:'prompt',quote:sources[0].answer,remainingNeedIds:[],remainingPlan:'可以保留终端以前的记录。',lostOutcome:'其他输入无法区分添加了多少原料。',
 distinguish:{requirementId:'base',observableQuote:'加了多少原料',first:'加入一克',second:'加入五克',sameRemainingEvidence:'终端均没有新增读数。'}});

test('single sensing checks an explicit boundary; exclusive alternatives alone, power, and control do not trigger extra review',async()=>{
 const simple={...plan,needs:[need('scale','sensing'),need('command','control'),need('power','power')]};
 const conditional={...plan,routeOptions:[{needIds:['scale','send']},{needIds:['color','send']}]};
 assert.deepEqual(observationIdsForReview(simple),[]);
 assert.deepEqual(observationIdsForReview(simple,outcome),['scale']);
 assert.deepEqual(observationIdsForReview(conditional),[]);
 assert.deepEqual(observationIdsForReview(conditional,outcome),['scale','color']);
 assert.deepEqual(observationIdsForReview(plan),['scale','color']);
 const result=await reviewObservations({plan:simple,requirements,sources,outcome:{}},{},()=>assert.fail('single clear input needs no model call'),new AbortController().signal);
 assert.equal(result.plan,simple);
});

test('independent review repairs an assistant-only citation; model input contains exact user source and preceding question',async()=>{
 const simple={...plan,needs:[need('scale','sensing')]};
 let calls=0;
 const send=async(url,options)=>{
  const body=JSON.parse(options.body);assert.equal(body.text.format.name,'hardware_intake_observation_review');
  assert.deepEqual(JSON.parse(body.input).sources,sources);
  const input=JSON.parse(body.input);
  assert.deepEqual(input.removalCases[0].alternatives[0].availableInputs,[]);
  assert.ok(!Object.hasOwn(input,'plan'));
  const check=row('scale');if(++calls===1)check.quote='原料的颜色';
  else assert.match(JSON.parse(body.input).feedback,/用户的回答/);
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({observableResults:[{requirementId:'base',sourceId:'prompt',quote:'加了多少原料'}],checks:[check],question:null})}]}]});
 };
 const result=await reviewObservations({plan:simple,requirements,sources,outcome},{OPENAI_API_KEY:'fixture'},send,new AbortController().signal);
 assert.equal(calls,2);
 assert.equal(result.review.checks[0].quote,sources[0].answer);
 assert.equal(result.plan,simple);
});

test('counterfactual cannot keep the removed input or promote record frequency to a confirmed physical result',async()=>{
 const sample={...plan,needs:[need('scale','sensing'),need('send','communication')]};
 const quote='每小时看一次',full=[{id:'prompt',answer:'我关心加了多少原料，每小时看一次。'}];
 const canonical=[{requirementId:'base',sourceId:'prompt',quote:'加了多少原料'}];
 for(const fault of ['reinserted','organization','same']){
  let calls=0;
  const send=async(url,opts)=>{
   const input=JSON.parse(JSON.parse(opts.body).input);
   assert.deepEqual(input.removalCases[0].alternatives[0].availableInputs.map(n=>n.id),['send']);
   assert.deepEqual(input.confirmedObservableResults,canonical);
   const check={...row('scale'),quote:'加了多少原料',remainingNeedIds:fault==='reinserted'?['scale','send']:['send']};
   const targets=structuredClone(canonical);
   if(fault==='organization'){targets[0].quote=quote;check.distinguish.observableQuote=quote;}
   if(fault==='same')check.distinguish.second=check.distinguish.first;
   calls++;
   return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({observableResults:targets,checks:[check],question:null})}]}]});
  };
  await assert.rejects(reviewObservations({plan:sample,requirements,sources:full,outcome:{...outcome,observableResults:canonical}},
   {OPENAI_API_KEY:'fixture'},send,new AbortController().signal),/尚未获得/);
  assert.equal(calls,2);
 }
});
