import test from 'node:test';
import assert from 'node:assert/strict';
import {planIntakeBaseline} from './intake-baseline-plan.mjs';

const env={OPENAI_MODEL:'offline-baseline-model',OPENAI_REASONING_EFFORT:'high',OPENAI_API_KEY:'offline-only'};
const requirements=[{id:'measure',kind:'goal',text:'记录展板每次被翻开的时刻。',sourceIds:['prompt'],acceptance:'翻动展板后出现一条时间记录。'}];
const outcome={status:'stated',description:'观察展板翻动并记录时间。'};
const valid={status:'research',baseline:'在展板转轴处安装位置开关。',note:'',
 withoutNewHardware:{physicalSource:'missing',plan:'已有电脑可以查看时间记录。',physicalGapIds:['measure'],reason:'目前没有展板转动的物理信号。'},
 assessment:[{requirementId:'measure',baselineContribution:'读取一个位置开关。',needIds:['hinge']}],routeOptions:[],
 needs:[{id:'hinge',role:'检测转轴运动',requiredInterface:'输出随翻动而改变的信号。',requirementIds:['measure'],
  deviceUse:'dedicated-hardware',physicalFunction:'sensing',existingModel:'',existingSourceIds:[],
  necessity:'必须知道展板何时真的翻动。',simplerAlternative:'电脑不能在没有位置信号时观测展板。'}]};
const partial='{"status":"research","baseline":"在展板转轴处安装位置开关。","assessment":[{"requirementId":"measure"';
const again=partial+',"baselineContribution":"读取展板开关",';
const reasoningOnly='REASONING_ITEM_NOT_PART_OF_VISIBLE_DRAFT';
function streamed(text,complete=false,budget=32768){
 const status=complete?'completed':'incomplete';
 const message={type:'message',content:[{type:'output_text',text}]};
 const response={id:'offline-baseline',model:env.OPENAI_MODEL,status,usage:{output_tokens:complete?350:budget},output:[{type:'reasoning',summary:[{type:'summary_text',text:reasoningOnly}]},message],
  ...(!complete?{incomplete_details:{reason:'max_output_tokens'}}:{})};
 const events=[{type:'response.created',response:{id:response.id,status:'in_progress'}},
  {type:'response.output_text.delta',delta:text.slice(0,10)},
  {type:'response.output_text.delta',delta:text.slice(10)},
  {type:'response.'+status,response}];
 return new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
}
function fixture(replies,{records=requirements,scoped=env}={}){
 const calls=[],checkpoints=[];
 const send=async(url,options)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const request=JSON.parse(options.body);calls.push(request);
  const reply=replies.shift();assert.ok(reply,'Unexpected extra model call');
  return reply(options.signal);
 };
 const run=(previousDraft,signal=new AbortController().signal)=>planIntakeBaseline({requirements:records,outcome,revision:{},previousDraft,
  onDraft:async row=>{checkpoints.push(structuredClone(row));}},scoped,send,signal);
 return {calls,checkpoints,run};
}
function decodeInput(input){
 return (typeof input==='string'?[{content:input}]:input).flatMap(message=>{
  const texts=typeof message.content==='string'?[message.content]:message.content.filter(item=>item.type==='input_text').map(item=>item.text);
  return texts.map(text=>JSON.parse(text));
 });
}
function containsValue(value,expected){
 if(typeof value==='string')return value.includes(expected);
 return value!==null&&typeof value==='object'&&Object.values(value).some(v=>containsValue(v,expected));
}
function checkCalls(calls,limits){
 assert.deepEqual(calls.map(c=>c.max_output_tokens),limits);
 for(const c of calls){
  assert.equal(c.text.format.name,'hardware_intake_baseline_plan');assert.equal(c.stream,true);assert.equal(c.reasoning.effort,'high');
  assert.deepEqual(c.tools??[],[]);
  const inputs=decodeInput(c.input),base=inputs.find(i=>i?.requirements);
  assert.deepEqual(base?.requirements,requirements);assert.deepEqual(base.outcome,outcome);
 }
 for(const c of calls.slice(1))assert.ok(containsValue(decodeInput(c.input),partial),'recovery receives the previous incomplete text explicitly');
}
const success=()=>streamed(JSON.stringify(valid),true);
const truncated=()=>streamed(partial);

test('one incomplete SSE baseline is saved and completed once with its original requirements, reasoning effort and partial output',async()=>{
 const f=fixture([truncated,success]);
 assert.deepEqual(await f.run(),valid);checkCalls(f.calls,[32768,65536]);
 const reserved=f.checkpoints.find(c=>c.truncation?.status==='reserved')?.truncation;
 assert.equal(reserved?.partialOutput,partial);assert.equal(reserved.attempts,1);
 assert.equal(reserved.initialBudget,32768);assert.equal(reserved.retryBudget,65536);assert.equal(reserved.usage.output_tokens,32768);
 assert.equal(decodeInput(f.calls[1].input).find(i=>i.continuation)?.continuation.priorPartial,partial);
 assert.ok(!containsValue(f.checkpoints,reasoningOnly));assert.ok(!containsValue(decodeInput(f.calls[1].input),reasoningOnly));
 assert.deepEqual(f.checkpoints.at(-1).draft,valid);
});

test('a second incomplete SSE baseline remains incomplete across resume without another model request',async()=>{
 const f=fixture([truncated,()=>streamed(again,false,65536)]);
 await assert.rejects(f.run());
 checkCalls(f.calls,[32768,65536]);
 const checkpoint=f.checkpoints.at(-1);
 assert.equal(checkpoint.truncation.status,'exhausted');assert.equal(checkpoint.truncation.attempts,1);
 assert.equal(checkpoint.truncation.partialOutput,partial);assert.equal(checkpoint.truncation.lastPartialOutput,again);
 assert.equal(checkpoint.truncation.lastUsage.output_tokens,65536);
 assert.ok(!containsValue(checkpoint,reasoningOnly));
 assert.notDeepEqual(checkpoint.draft,valid);
 const next=fixture([]);
 await assert.rejects(next.run(structuredClone(checkpoint)));
 assert.equal(next.calls.length,0);
});

test('a rate limit or caller cancellation after the expanded request is reserved cannot buy another recovery',async()=>{
 for(const mode of ['rate-limit','cancel']){
  const controller=new AbortController();
  const interrupt=signal=>{
   const reservation=f.checkpoints.at(-1)?.truncation;
   assert.equal(reservation?.status,'reserved');assert.equal(reservation.partialOutput,partial);
   if(mode==='cancel'){controller.abort(new DOMException('fixture caller cancelled the discussion','AbortError'));signal.throwIfAborted();}
   return Response.json({error:{code:'rate_limit_exceeded',message:'Rate limit reached for the offline fixture.'}},{status:429});
  };
  const f=fixture([truncated,interrupt]);
  await assert.rejects(f.run(undefined,controller.signal),e=>mode==='cancel'?e.name==='AbortError':e.actionRequired==='api-rate-limit');
  checkCalls(f.calls,[32768,65536]);
  const saved=structuredClone(f.checkpoints.at(-1));
  assert.equal(saved.truncation.attempts,1);assert.equal(saved.truncation.partialOutput,partial);
  const next=fixture([]);
  await assert.rejects(next.run(saved));
  assert.equal(next.calls.length,0,'resuming cannot reissue a request already reserved and sent');
 }
});

test('a high-complexity max baseline starts at the absolute cap and never buys a larger or repeated response',async()=>{
 const records=Array.from({length:4},(_,i)=>({...requirements[0],id:'goal'+i,text:'展板位置 '+i+' 需要独立记录。'}));
 const scoped={...env,OPENAI_REASONING_EFFORT:'max'};
 const f=fixture([()=>streamed(partial,false,65536)],{records,scoped});
 await assert.rejects(f.run());
 assert.deepEqual(f.calls.map(c=>c.max_output_tokens),[65536]);assert.equal(f.calls[0].reasoning.effort,'max');
 const checkpoint=f.checkpoints.at(-1);
 assert.equal(checkpoint.truncation.status,'exhausted');assert.equal(checkpoint.truncation.initialBudget,65536);
 assert.equal(checkpoint.truncation.partialOutput,partial);
 const next=fixture([],{records,scoped});
 await assert.rejects(next.run(structuredClone(checkpoint)));
 assert.equal(next.calls.length,0);
});
