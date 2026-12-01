// Compare independent physical inputs before any vendor or combined-module search.
import {format,structuredCall,ModelStageError} from './design-review.mjs';
import {record,discussionLimits,observeIntakeReplay} from './intake-research.mjs';
import {observationIdsForReview} from './intake-observation-scope.mjs';
export {observationIdsForReview};
import {pruneObservations} from './intake-observation-pruning.mjs';

const text={type:'string'},list=items=>({type:'array',items});
const observableResult=record({requirementId:text,sourceId:text,quote:text});
const distinction=record({requirementId:text,observableQuote:text,first:text,second:text,sameRemainingEvidence:text});
const reviewSchema=ids=>record({observableResults:list(observableResult),
 checks:{type:'array',minItems:ids.length,maxItems:ids.length,items:record({needId:{type:'string',enum:ids},decision:{type:'string',enum:['keep','remove','ask']},
  requirementIds:list(text),sourceId:text,quote:text,remainingNeedIds:list(text),remainingPlan:text,lostOutcome:text,distinguish:{anyOf:[{type:'null'},distinction]}})},
 question:{anyOf:[{type:'null'},record({question:text,impact:text,options:list(text)})]}});
const instructions='先单看用户的 sources，列出被要求区分的具体事件或结果 observableResults，引用 answer 的逐字短语。若给了 confirmedObservableResults，只能引用这些已确认的结果。question 只解释简短答案；助手举的选项不是用户的选择。抽象任务标题、宽泛状态、记录/回顾/比较频率、交付地点都可以是正式需求，但不是独立观测指标。随后的具体回答说明要在这些记录中看什么，不能再把早先的上位主题当作第二个现象。只有用户另行说明要客观区分什么，才列第二个结果。'
 +' 再使用 removalCases 中每项已经删掉对应输入的基线。availableInputs 是该反事实中仍存在的全部硬件，保留它们和终端软件，禁止重新使用 removedInterface 或其他替代输入。remainingNeedIds 原样抄一组 availableInputs 的 id，remainingPlan 只写这组真实输入能交付什么。互斥架构分开比较。'
 +' keep 需要 distinguish：选一条确切 observableResults 的 requirementId 和 observableQuote，为这个具体结果给两个用户会区分的现实情况 first/second，以及两者为什么在剩余输入上会完全相同 sameRemainingEvidence。例如用户要得知开盖次数，去掉门磁后“开盖一次”和“始终没开”可能给出相同的剩余读数。仅说情况好坏、有变化/没变化、可以记录/不能记录，不是有依据的区分。工程上所需的间接物理前提也应服务同一项具体结果；用户无需点名器件。'
 +' 若剩下的另一项输入已经能满足所有被点名的具体现象，或者该输入只带来用户未确认的额外指标，选 remove。用户的使用/送达方式可作约束，但不能单凭“每次记”“不佩戴”等要求增加独立观测。若对原目标有实质不同的用户可感知解释且缺失答案，选 ask 并用生活化问题请用户确认。不得追问是否想顺便加测未要求的指标。remove/ask 的 distinguish=null；没有技术选择以外的重要疑问时 question=null。每项一两句，不查网，不选品牌。';
const cleanText=(v,limit)=>typeof v==='string'&&v.trim()&&v.length<=limit;

function removalCases(plan,ids){
 const options=plan.routeOptions?.length?plan.routeOptions:[{id:null,needIds:plan.needs.map(n=>n.id)}];
 const project=n=>({id:n.id,role:n.role,physicalFunction:n.physicalFunction,interface:n.requiredInterface});
 return ids.map(needId=>({needId,removedInterface:project(plan.needs.find(n=>n.id===needId)),
  alternatives:options.filter(o=>o.needIds.includes(needId)).map(o=>({optionId:o.id,
   availableInputs:plan.needs.filter(n=>n.id!==needId&&o.needIds.includes(n.id)).map(project)}))}));
}
function readDecision(draft,ids,plan,requirements,sources,assessQuestion,cases,confirmed){
 const results=draft?.observableResults;
 if(!Array.isArray(results)||results.length>requirements.length*4||results.some(r=>{
  const req=requirements.find(x=>x.id===r?.requirementId),source=sources.find(x=>x.id===r?.sourceId);
  return !req?.sourceIds.includes(r.sourceId)||!cleanText(r.quote,600)||!source?.answer.includes(r.quote)||
    Array.isArray(confirmed)&&!confirmed.some(c=>c.requirementId===r.requirementId&&c.sourceId===r.sourceId&&c.quote===r.quote);
 }))throw Error('每个待区分的具体结果都须对应其正式需求和用户逐字原话；有 confirmedObservableResults 时沿用原条目。');

 const rows=draft?.checks;
 if(!Array.isArray(rows)||rows.length!==ids.length||new Set(rows.map(r=>r?.needId)).size!==ids.length)
  throw Error('每个指定观测应有且仅有一条结论。');
 for(const row of rows){
  if(!row||!ids.includes(row.needId)||!['keep','remove','ask'].includes(row.decision))throw Error('观测编号或保留结论不属于本次审查。');
  const need=plan.needs.find(n=>n.id===row.needId);
  if(!Array.isArray(row.requirementIds)||!row.requirementIds.length||row.requirementIds.some(id=>!requirements.some(r=>r.id===id))||
     !row.requirementIds.some(id=>need.requirementIds.includes(id)))throw Error('逐项依据需要关联正式要求和相应观测。');
  const source=sources.find(s=>s.id===row.sourceId);
  if(!source||!cleanText(row.quote,900)||!source.answer.includes(row.quote))throw Error('quote 必须逐字来自指定用户的回答，不能引用助手选项。');
  const alternatives=cases.find(c=>c.needId===row.needId).alternatives;
  if(!Array.isArray(row.remainingNeedIds)||new Set(row.remainingNeedIds).size!==row.remainingNeedIds.length||
     !alternatives.some(a=>a.availableInputs.length===row.remainingNeedIds.length&&a.availableInputs.every(n=>row.remainingNeedIds.includes(n.id))))
    throw Error('remainingNeedIds 须为某个 removalCases 备选中全部且仅有的 availableInputs；已移除的观测不能再参与对照。');
  const d=row.distinguish;
  if(row.decision==='keep'){
   const target=results.find(r=>r.requirementId===d?.requirementId&&r.quote===d.observableQuote&&r.sourceId===row.sourceId);
   if(!target||!row.requirementIds.includes(target.requirementId)||!cleanText(row.lostOutcome,900)||
      ![d.first,d.second,d.sameRemainingEvidence].every(s=>cleanText(s,800))||d.first.trim()===d.second.trim())
    throw Error('保留观测须以已确认的具体结果为依据，并区分两种不同情况；使用周期、宽泛主题或输出格式不能充当结果。');
  }else if(d!=null)throw Error('移除或待澄清的观测不应虚构保留依据。');
  if(!cleanText(row.remainingPlan,900)||typeof row.lostOutcome!=='string'||row.lostOutcome.length>900)
    throw Error('需要指出保留剩余输入及终端处理后可交付的结果。');
 }
 const asks=rows.some(r=>r.decision==='ask');
 if(!asks&&draft.question!=null)throw Error('没有影响用户结果的取舍时无需追问。');
 if(asks){
  if(!draft.question||!cleanText(draft.question.question,600)||!cleanText(draft.question.impact,700)||!Array.isArray(draft.question.options))
   throw Error('尚需选择的交付结果需要一个生活问题，可自由作答。');
  const assessment=assessQuestion(draft.question);
  if(assessment.retry)throw Error(assessment.retry);
  if(assessment.reply.decision!=='ask')throw Error('尚未澄清的交付范围不能进入硬件搜索。');
  return {evidenceVersion:2,observableResults:results,checks:rows,question:assessment.proposal.questions[0]};
 }
 return {evidenceVersion:2,observableResults:results,checks:rows,question:null};
}
function combinedResults(previous,current){
 const unique=new Map();
 for(const row of [...previous,...current])unique.set(JSON.stringify([row.requirementId,row.sourceId,row.quote]),row);
 return [...unique.values()];
}
function retainedRows(value,expected,params){
 const checked=[];
 if(!Array.isArray(value?.checks))return checked;
 for(const id of expected){
  const rows=value.checks.filter(r=>r?.needId===id);
  if(rows.length!==1)continue;
  const question=rows[0].decision==='ask'?value.question:null;
  try{
   const verdict=readDecision({...value,checks:rows,question},[id],...params);
   checked.push({row:verdict.checks[0],question:verdict.question});
  }catch{/* Retry this row alone if a later call can correct it. */}
 }
 return checked;
}
function privateResponse(value){
 const json=JSON.stringify(value??null);
 return json.length<=32000?value??null:{truncated:true,jsonPrefix:json.slice(0,32000)};
}
export async function reviewObservations({plan,requirements,sources,outcome,assessQuestion,previousAttempt,onAttempt},env,send,signal){
 const ids=observationIdsForReview(plan,outcome);
 if(!ids.length)return {plan};
 const cases=removalCases(plan,ids),confirmed=outcome?.observableResults;
 const params=[plan,requirements,sources,assessQuestion,cases,confirmed];
 const saved=previousAttempt?.observationIds?.join('|')===ids.join('|')?previousAttempt:null;
 const attempts=[...(saved?.attempts||[])],checks=[...(saved?.checks||[])];
 let known=saved?.observableResults||[],question=saved?.question||null,feedback=attempts.at(-1)?.reason;
 let review;
 while(attempts.length<2){
  const expected=ids.filter(id=>!checks.some(row=>row.needId===id));
  const input={sources,requirements,observationIds:expected,removalCases:cases.filter(c=>expected.includes(c.needId)),
   ...(Array.isArray(confirmed)?{confirmedObservableResults:confirmed}:{}),...(feedback?{feedback}:{}),
   ...(checks.length?{acceptedNeedIds:checks.map(c=>c.needId)}:{})};
  let value,reason;
  try{
   const result=await structuredCall(send,env,signal,{instructions:instructions+' 此次 checks 只返回 observationIds 的每个编号一次。availableInputs 中的其他接口只是对照条件，不是需要提交结论的编号。已接受的结论不要重复输出。',
     input:JSON.stringify(input),text:format('hardware_intake_observation_review',reviewSchema(expected))},
     '核对需要观测的实际内容',{timeoutMs:discussionLimits.interview,captureInvalidOutput:true,captureIncompleteText:true});
   value=result.value;
   const verified=readDecision(value,expected,...params);
   const all=[...checks,...verified.checks],results=combinedResults(known,verified.observableResults);
   review=readDecision({checks:ids.map(id=>all.find(r=>r.needId===id)),observableResults:results,question:verified.question||question},ids,...params);
   break;
  }catch(error){
   if(error.invalidOutput||Object.hasOwn(error,'partialOutput')){value=error.partialOutput||null;}
   else if(value===undefined)throw error; // transport errors retain their normal recovery path
   reason=error.message;
  }
  const receivedIds=Array.isArray(value?.checks)?value.checks.map(row=>row?.needId??null):null;
  const valid=retainedRows(value,expected,params);
  // If every required row looked valid on its own, the malformed whole response
  // still needs correction (for example, a spurious additional row or question).
  if(valid.length<expected.length&&valid.length){
   checks.push(...valid.map(r=>r.row));
   known=combinedResults(known,value.observableResults);
   question=question||valid.find(r=>r.question)?.question||null;
  }
  const pending=ids.filter(id=>!checks.some(r=>r.needId===id));
  feedback=reason+' 本次需要 '+expected.join('、')+'；实收 '+(receivedIds?JSON.stringify(receivedIds):'非数组')+'。只修正：'+pending.join('、')+'。';
  attempts.push({expectedIds:expected,receivedIds,validationReason:reason,reason:feedback,response:privateResponse(value)});
  if(onAttempt)await onAttempt({observationIds:ids,attempts,checks,observableResults:known,question});
  observeIntakeReplay(env,'observation-review-invalid',()=>({attempt:attempts.length,expectedIds:expected,receivedIds,reason:feedback,
   retainedIds:checks.map(r=>r.needId),response:privateResponse(value)}));
 }
 if(!review)throw new ModelStageError('尚未获得可按用户原话核对的观测范围。'+(attempts.at(-1)?.validationReason||'未收到完整可用的观测判断。'));
 const removed=review.checks.filter(r=>r.decision==='remove').map(r=>r.needId);
 const contributions=requirements.flatMap(requirement=>{
  const notes=review.checks.filter(row=>row.decision==='remove'&&row.requirementIds.includes(requirement.id)).map(row=>row.remainingPlan);
  return notes.length?[{requirementId:requirement.id,baselineContribution:[...new Set(notes)].join(' ').slice(0,1500)}]:[];
 });
 const result=removed.length&&!review.question?pruneObservations(plan,removed,requirements,sources,{assessment:contributions}):{plan};
 observeIntakeReplay(env,'observation-review',()=>({attempt:attempts.length+1,...review,removed,...(result.reason?{reason:result.reason}:{})}));
 return {...result,review};
}
