import {requiresWirelessReview} from './intake-route-assessment.mjs';
import {comparisonSchema,validateComparison,checkDeferredGaps,mechanismKey} from './intake-comparison.mjs';
import {modelInput} from './design-conversation.mjs';
import {addModelData,format,ModelStageError,structuredCall} from './design-review.mjs';
import {intakeGuide} from './modeling-guide.mjs';
import {track} from './run-events.mjs';
import {intakeSources,validateRequirements} from './intake-record.mjs';
import {maxQuestionOptions,questionSchema,record,useDecision,discussionLimits,observeIntakeReplay,checkRouteImplementations} from './intake-research.mjs';

import {studyIntake} from './intake-staged.mjs';
import {observationIdsForReview} from './intake-observation-review.mjs';
import {deviceScopeIssues} from './intake-device-scope.mjs';
import {loadIntakeClarification,saveIntakeClarification} from './intake-progress.mjs';

const string={type:'string'};
const sourceQuote={sourceId:string,quote:{type:'string',maxLength:600}};
const enumOf=(...values)=>({type:'string',enum:values});
const schema=record({
  outcome:record({status:enumOf('open','stated','inherited','delegated'),description:string,
    observationLimits:{type:'array',items:record(sourceQuote)},
    experienceTerms:{type:'array',items:record({requirementId:string,...sourceQuote})},
    observableResults:{type:'array',items:record({requirementId:string,...sourceQuote})}}),
  requirements:{type:'array',items:record({id:string,kind:enumOf('goal','constraint','preference','fact','delegated'),text:string,sourceIds:{type:'array',items:string},acceptance:string})},
  unappliedAnswers:{type:'array',items:record({sourceId:string,kind:enumOf('duplicate','irrelevant','unknown','superseded'),reason:string})},
  supersededRequirements:{type:'array',items:record({id:string,sourceIds:{type:'array',items:string}})},
  routeReview:enumOf('research','reuse'),
  reuseComparisons:{type:'array',items:record({routeId:string,comparison:comparisonSchema})},
  questions:{type:'array',items:questionSchema}
});
const questionKey=text=>text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');

const structureFeedback='返回完整的用途状态、原话依据和待决问题。';
const outcomeFeedback='请核对预期结果的原话依据。用途没有得到说明时提出用途问题。';
const questionFeedback='每个问题需要有效的题目、选项以及不同答案对设计的具体影响。';
const optionsFeedback='给这道题提供至少两个不同的答案；如有意义的选项不够，请保留自由输入。';

// Only fixed validation codes and a proposal index leave this function as diagnostics.
function retry(feedback,kind,questionIndex){
  return {retry:feedback,diagnostic:{kind,...(questionIndex===undefined?{}:{questionIndex})}};
}
function textIssue(value,limit){
  if(value==null)return 'missing';
  if(typeof value!=='string')return 'not-text';
  if(!value.trim())return 'missing';
  return value.length>limit?'too-long':null;
}

function checkObservationSources(outcome,sources,requirements){
  const answers=new Map(sources.map(({id,answer})=>[id,answer]));
  for(const field of ['observationLimits','observableResults','experienceTerms']){
    const rows=outcome?.[field];
    if(rows===undefined)continue; // Older records have no source annotations.
    if(!Array.isArray(rows)||rows.length>200)throw Error(`outcome.${field} 需要是按用户来源列出的数组。`);
    for(const [i,row] of rows.entries()){
      const where=`outcome.${field}[${i}]`;
      if(textIssue(row?.quote,600)||!answers.get(row.sourceId)?.includes(row.quote))
        throw Error(where+' 须用实际的用户 sourceId 和该用户答复中连续的原话（最多 600 字）。');
      if(field!=='observationLimits'&&!requirements.some(r=>r.id===row.requirementId&&r.sourceIds.includes(row.sourceId)))
        throw Error(where+' 的 requirementId 必须指向一条包含同一 sourceId 的有效需求。');
    }
  }
}

function observationSignature(outcome){
  const entries=['observationLimits','observableResults','experienceTerms'].flatMap(field=>(outcome?.[field]||[])
    .map(({sourceId,quote,requirementId})=>JSON.stringify([field,sourceId,quote,requirementId])));
  return JSON.stringify([...new Set(entries)].sort());
}

function readIntake(value,ctx,routes=[],allowOpenAnswerOnOverflow=false){
  const {outcome,questions}=value??{};
  if(!outcome)return retry(structureFeedback,'outcome-missing');
  if(!schema.properties.outcome.properties.status.enum.includes(outcome.status))
    return retry(structureFeedback,outcome.status==null?'outcome-status-missing':'outcome-status-invalid');
  if(!Array.isArray(questions))return retry(structureFeedback,questions==null?'questions-missing':'questions-not-array');
  if(outcome.status!=='open'){
    if(outcome.status==='inherited'&&!ctx.baseDesign)return retry('新设计没有可继承的旧版用途。','outcome-inheritance-unavailable');
    const descriptionIssue=textIssue(outcome.description,800);
    if(descriptionIssue)return retry(outcomeFeedback,'outcome-description-'+descriptionIssue);
  }
  const used=new Set();
  const history=ctx.history.slice(ctx.discussionStart);
  for(let i=0;i<history.length-1;i++){
    if(history[i].role!=='assistant'||history[i+1].role!=='user')continue;
    used.add(questionKey(history[i].text));
    used.add(questionKey(history[i].text.replace(/（[^（）]*）$/u,'')));
  }
  const fresh=[],skipped=new Set(),skippedOutcomes=new Set();
  for(const [i,q] of questions.entries()){
    if(!q)return retry(questionFeedback,'question-missing',i);
    if(!['outcome','use'].includes(q.topic))return retry(questionFeedback,q.topic==null?'question-topic-missing':'question-topic-invalid',i);
    if(outcome.status==='open'&&q.topic!=='outcome')continue;
    if(outcome.status!=='open'&&(q.topic!=='use'||!Array.isArray(q.routeIds)||!q.routeIds.length||
       !q.routeIds.every(id=>routes.some(route=>route.id===id))))
      return retry('使用情境问题需要关联实际检索得到的硬件路线及不同答案的影响。','question-route-unmatched',i);
    const questionIssue=textIssue(q.question,600);
    if(questionIssue)return retry(questionFeedback,'question-text-'+questionIssue,i);
    const impactIssue=textIssue(q.impact,700);
    if(impactIssue)return retry(questionFeedback,'question-impact-'+impactIssue,i);
    if(!Array.isArray(q.options))return retry(questionFeedback,q.options==null?'options-missing':'options-not-array',i);
    const tooManyOptions=q.options.length>maxQuestionOptions;
    if(tooManyOptions&&!allowOpenAnswerOnOverflow)
      return retry(`questions[${i}].options 有 ${q.options.length} 项。最多提供 ${maxQuestionOptions} 个选项，或用 [] 自由作答。保留原题和其他字段。页面会提供“自己填写”和“由 AI 决定”。`,'options-too-many',i);
    for(const option of q.options){
      const optionIssue=textIssue(option,160);
      if(optionIssue)return retry(questionFeedback,'option-text-'+optionIssue,i);
    }
    const key=questionKey(q.question);
    if(!key||used.has(key)){
      const why=key?'repeated':'empty-key';
      skipped.add(why);
      if(q.topic==='outcome')skippedOutcomes.add(why);
      continue;
    }
    const options=q.options.map(s=>s.trim());
    if(options.length===1)return retry(optionsFeedback,'options-single',i);
    if(new Set(options.map(questionKey)).size!==options.length)return retry(optionsFeedback,'options-duplicate',i);
    used.add(key);
    // The suggestions are optional. A second overflow can still be answered in
    // the workbench's free-text field without promoting any choice to a requirement.
    fresh.push({topic:q.topic,question:q.question.trim(),options:tooManyOptions?[]:options,impact:q.impact.trim(),routeIds:q.topic==='use'?[...new Set(q.routeIds)]:[]});
  }
  if(outcome.status==='open'){
    const primary=fresh.findIndex(q=>q.topic==='outcome');
    if(primary<0){
      const kind=skippedOutcomes.size===0?'outcome-question-missing':
        skippedOutcomes.size===1?'outcome-question-'+[...skippedOutcomes][0]:'outcome-questions-all-ineligible';
      return retry('用途仍然不清楚。请换一个尚未得到回答的用途问题，让用户说明希望得到的实际结果。',kind);
    }
    if(primary>0)fresh.unshift(...fresh.splice(primary,1));
  }
  if(!fresh.length&&questions.length){
    const kind=skipped.size>1?'questions-all-ineligible':skipped.has('repeated')?'questions-all-repeated':'questions-all-empty-keys';
    return retry('提议的问题已回答。阅读这些答案，给出其他真正影响选型或体验的问题；如已足够，给出有用户原话依据的用途并清空 questions。',kind);
  }
  const proposal={outcome,questions:fresh.slice(0,outcome.status==='open'?1:4)};
  const batch=proposal.questions.map(({topic,question,options})=>({topic,question,options}));
  // Keep the first question readable by clients cached before grouped intake.
  return {reason:outcome.status,proposal,reply:batch.length?{decision:'ask',question:batch[0].question,options:batch[0].options,questions:batch}:{decision:'ready',question:'',options:[]}};
}

const scopeSignature=requirements=>JSON.stringify(requirements.filter(r=>r.kind==='goal'||r.kind==='constraint')
  .map(r=>JSON.stringify([r.kind,r.text,r.acceptance,[...r.sourceIds].sort()])).sort());
// A signed earlier interpretation stays in force until a new user statement
// changes it. An omitted row or paraphrased old source cannot discard a fact.
function reconcileRequirements(rows,superseded,prior,sources){
  const previous=new Map((prior?.requirements||[]).map(row=>[row.id,row]));
  const fresh=new Set(sources.filter(s=>!prior||s.id!=='prompt'&&Number(s.id.slice(5))>=prior.coveredTurns).map(s=>s.id));
  const resolved=new Map(previous),changes={added:[],updated:[],removed:[],sourceIds:[]};
  for(const row of rows){
    if(prior&&!row.sourceIds.some(id=>fresh.has(id)))continue;
    const old=previous.get(row.id);
    if(old&&JSON.stringify(old)===JSON.stringify(row))continue;
    resolved.set(row.id,row);
    changes[old?'updated':'added'].push(row.id);
    changes.sourceIds.push(...row.sourceIds.filter(id=>fresh.has(id)));
  }
  if(!Array.isArray(superseded)||superseded.length>previous.size)throw Error('只列出有新回答明确推翻的旧需求。');
  for(const entry of superseded){
    if(!previous.has(entry?.id)||!Array.isArray(entry.sourceIds)||!entry.sourceIds.length||entry.sourceIds.some(id=>!fresh.has(id))||
       rows.some(row=>row.id===entry.id))throw Error('覆盖旧条目须提供新用户答复编号，且保留条目与撤销条目不能相同。');
    resolved.delete(entry.id);changes.removed.push(entry.id);changes.sourceIds.push(...entry.sourceIds);
  }
  changes.sourceIds=[...new Set(changes.sourceIds)];
  return {requirements:[...resolved.values()],changes};
}
// Source IDs in a requirement establish provenance in one direction. Check
// the other direction for actual interview answers, including a first import.
function interviewAnswers(ctx,prior){
  return ctx.history.flatMap((turn,i)=>{
    const previous=ctx.history[i-1];
    return i>=(prior?.coveredTurns||0)&&turn.role==='user'&&previous?.role==='assistant'&&
      ['outcome','use'].includes(previous.topic)?['turn:'+i]:[];
  });
}
function accountForAnswers(notes,expected,requirements,superseded,prior,ctx){
  if(!Array.isArray(notes)||notes.length>200)throw Error('unappliedAnswers 须列出有具体理由的答复编号。');
  const applied=new Set([...requirements.flatMap(row=>row.sourceIds),...superseded.flatMap(row=>row.sourceIds)]);
  const retained=new Map((prior?.unappliedAnswers||[]).filter(row=>!applied.has(row.sourceId)).map(row=>[row.sourceId,row]));
  const seen=new Set();
  for(const row of notes){
    if(retained.has(row?.sourceId)&&!expected.includes(row.sourceId))continue;
    if(!expected.includes(row?.sourceId)||applied.has(row.sourceId)||seen.has(row.sourceId)||
       !['duplicate','irrelevant','unknown','superseded'].includes(row.kind)||textIssue(row.reason,600))
      throw Error('无新增需求的答复须为实际提问的答复编号，给出一条具体理由；不能与已纳入的需求或其他说明重复。');
    if(row.kind==='superseded'&&!ctx.history.slice(Number(row.sourceId.slice(5))+1).some(t=>t.role==='user'))
      throw Error(row.sourceId+' 只有在后来用户的答复明确更正了它时才能标为 superseded。');
    seen.add(row.sourceId);
    retained.set(row.sourceId,{sourceId:row.sourceId,kind:row.kind,reason:row.reason.trim()});
  }
  const missing=expected.filter(id=>!applied.has(id)&&!seen.has(id));
  if(missing.length)throw Error('请核对尚未处理的正式答复 '+missing.join('、')+'。有意义的事实、目标、偏好、委托或更正须关联到对应需求；没有形成新要求的答复请在 unappliedAnswers 说明原因。');
  return [...retained.values()];
}
// Reuse signed source checks only while their physical plan still fits. A new
// preference can be assessed against the same components during clarification.
function reusableRoutes(draft,prior,requirements,changes,sources){
  if(draft.routeReview!=='reuse'||!prior?.routes?.length||!prior.componentResearch?.plan||
     deviceScopeIssues(prior.componentResearch.plan,prior.requirements,sources).length||
     scopeSignature(requirements)!==scopeSignature(prior.requirements)||
     prior.routes.some(r=>!r.comparison||r.implementationEvidence?.status!=='project-hardware'))return null;
  const {plan,observationReview}=prior.componentResearch;
  if(!Array.isArray(plan.needs))return null;
  if(observationIdsForReview(plan,draft.outcome||{}).length&&(observationReview?.evidenceVersion!==2||observationReview.question||observationReview.reason||
     observationSignature(draft.outcome)!==observationSignature(prior.outcome)))return null;
  if(!changes.added.length&&!changes.updated.length&&!changes.removed.length)return prior.routes;
  try{
    if(!Array.isArray(draft.reuseComparisons)||draft.reuseComparisons.length!==prior.routes.length)return null;
    return prior.routes.map(route=>{
      const updated=draft.reuseComparisons.find(entry=>entry.routeId===route.id);
      const c=validateComparison({...route,comparison:updated?.comparison},requirements),old=route.comparison;
      const handoffs=route.capabilityHandoffs||[];
      checkDeferredGaps(route.id,c,handoffs);
      if([...(route.connectionPaths||[]),...handoffs].some(row=>row.requirementIds.some(id=>!requirements.some(r=>r.id===id))))throw Error();
      // Changing physical design, including the origin of baseline components, requires new research.
      const composition=v=>JSON.stringify([v.baselineComponents.map(r=>[r.component,r.origin]).sort(),v.additions.map(r=>r.component).sort(),
       (v.supportingItems||[]).map(r=>[r.name,r.role,r.purpose,r.condition]).sort()]);
      if(mechanismKey(c.mechanism)!==mechanismKey(old.mechanism)||composition(c)!==composition(old))throw Error();
      return {...route,comparison:c};
    });
  }catch{return null;}
}
// The signed interface documents can be reused when a preference changes how a
// route would be used. Its outcome and terminal-role judgement still need review.
async function reviewSignedChanges(routes,prior,requirements,changes,outcome,ctx,env,send,signal){
  const changedIds=new Set([...changes.added,...changes.updated,...changes.removed]);
  const oldRequirements=new Map(prior.requirements.map(r=>[r.id,r]));
  const hasChangeOf=kind=>requirements.some(r=>changedIds.has(r.id)&&r.kind===kind)||
    [...changedIds].some(id=>oldRequirements.get(id)?.kind===kind);
  const changedUserOutcome=hasChangeOf('preference'),changedFacts=hasChangeOf('fact');
  const newAnswers=changes.sourceIds.map(id=>ctx.history[Number(id.slice(5))-1]).map(t=>
    t?.role==='assistant'?(prior.pendingQuestions||[]).find(q=>questionKey(q.question)===questionKey(t.text)):null);
  const affected=routes.filter(route=>{
    if(!route.routeReview||requiresWirelessReview(route)||route.routeReview.userOutcome.status==='needs-choice'||changedUserOutcome)return true;
    // A volunteered or withdrawn fact can affect any route. If a fact answered a
    // question about specific options, only those options need another judgement.
    return changedFacts&&(!newAnswers.length||newAnswers.some(q=>!q||q.routeIds.includes(route.id)));
  });
  if(!affected.length)return {routes,questions:[],rejected:[]};
  const docs=new Map(),observed=new Set();
  for(const route of affected){
    const evidence=route.implementationEvidence,items=[route.implementation,...route.additionalInterfaces||[]];
    const receipts=[evidence,...evidence.additionalInterfaces||[]];
    for(const [index,item] of items.entries()){
      const doc=receipts[index];
      if(!doc?.sourceUrl||!doc.interfaceQuote||item.interfaceQuote!==doc.interfaceQuote)return null;
      docs.set(JSON.stringify([item.component,item.sourceUrl,item.interfaceQuote]),{...doc,status:'verified'});
      observed.add(item.sourceUrl);
    }
  }
  const additionalEvidence=affected.flatMap(r=>(r.implementationEvidence.supplementary||[]).map(note=>({...note,routeId:r.id})));
  for(const note of additionalEvidence)observed.add(note.sourceUrl);
  const checked=await checkRouteImplementations(affected,observed,{requirements,outcome,additionalEvidence,attempt:1},env,send,signal,docs);
  const fresh=new Map(checked.accepted.map(r=>[r.id,r]));
  return {routes:routes.flatMap(r=>affected.includes(r)?(fresh.has(r.id)?[fresh.get(r.id)]:[]):[r]),questions:checked.questions,
    rejected:checked.rejected.map(({route,reason,stage,routeReview})=>({routeId:route.id,name:route.name,stage,reason,
      component:route.implementation.component,sourceUrls:route.sources.map(s=>s.url),...(routeReview?{routeReview}:{})}))};
}
function done(assessment,requirements,routes,env,changes,unappliedAnswers,marketReferences=[],rejectedRoutes=[],outcome=assessment.proposal.outcome){
  track(env,'discussion.decision',{decision:assessment.reply.decision,count:assessment.proposal.questions.length,reason:assessment.reason});
  return {...assessment.reply,intake:{version:1,requirements,routes,marketReferences,rejectedRoutes,pendingQuestions:assessment.proposal.questions,recordChanges:changes,unappliedAnswers,
    ...(outcome.observationLimits?.length||outcome.observableResults?.length||outcome.experienceTerms?.length?{outcome}:{})}};
}

export async function discussRequirements(ctx,env,send,signal){
  const guide=await intakeGuide(env),sources=intakeSources(ctx),prior=ctx.intake;
  const incremental=Boolean(prior?.requirements.some(row=>row.kind==='goal'||row.kind==='delegated'));
  const hasImages=ctx.images.length>0&&(!incremental||ctx.revisingIntake);
  const newAnswers=prior?sources.filter(s=>s.id!=='prompt'&&Number(s.id.slice(5))>=prior.coveredTurns):sources;
  const expected=interviewAnswers(ctx,prior);
  const notes={interviewAnswerIds:expected,sources:incremental?newAnswers:sources,...(prior?{previousRequirements:prior.requirements,previousRoutes:prior.routes,unappliedAnswers:prior.unappliedAnswers||[],
    pendingQuestions:prior.pendingQuestions,newUserSourceIds:newAnswers.map(s=>s.id),
    ...(prior.outcome?.observationLimits?.length?{previousObservationLimits:prior.outcome.observationLimits}:{}),
    ...(prior.outcome?.observableResults?.length?{previousObservableResults:prior.outcome.observableResults}:{}),
    ...(prior.outcome?.experienceTerms?.length?{previousExperienceTerms:prior.outcome.experienceTerms}:{})}:{})};
  // Once there is a grounded specification, use it and the new answers rather
  // than resubmitting the entire conversation and the same photographs.
  const revision=ctx.revisingIntake?{revisedDesign:{name:ctx.baseDesign.name,summary:ctx.baseDesign.summary,
    parts:ctx.baseDesign.parts.map(({name,model,purpose,qty,sizeMm})=>({name,model,purpose,qty,sizeMm}))}}:{};
  const input=incremental?modelInput({prompt:JSON.stringify({originalRequest:ctx.prompt,...revision,...notes}),history:[],images:hasImages?ctx.images:[]}):
    addModelData(modelInput(ctx),notes);
  const instructions=guide.text+'\n先根据有编号的用户原话整理目标、约束、偏好、事实、明确委托和相应的可观察验收方式，保持仍然成立的原有记录及 ID。不得把助手自己的提议、环境允许的选择或推测变成用户要求。每个 requirement 用 id、kind、text、sourceIds、acceptance，可综合多句的含义。已有签过的 previousRequirements 是基线，优先读 newUserSourceIds，新增或更新条目必须引用新的用户答复。撤回已经被新回答推翻的旧条目时，在 supersededRequirements 列旧 id 和新来源；没有撤回填 []。对 interviewAnswerIds 中每个真实访谈答复，逐条核对是否已通过 sourceIds 参与需求或撤回。答复没有产生新需求时，在 unappliedAnswers 以 sourceId、kind (duplicate/irrelevant/unknown/superseded) 和该答复具体的 reason 说明。不要把闲聊或不知道硬写成产品要求；有实质含义的回答要纳入。用户回答选择题时结合该条的 question 理解来源。用户只说了问题但实际期望的结果仍有分歧时，outcome.status=open，仅问一个 outcome 问题（routeIds 为空），等目标明确后才检索。目标已经由用户说明、沿用或明确委托时，先选择 routeReview。首次查找或目标/硬约束改变、原有路线不适用，填 research，questions 为空。已有可靠路线仍能覆盖当前情况，填 reuse，仅用这些路线与最新回答判断是否追问。若只新增了偏好或情境事实且原物理方案仍适用，在同一次答复用 reuseComparisons 逐条列 routeId 和按最新全部需求更新的完整 comparison；架构或实际部件发生变化应选 research。无需更新时数组留空。'+useDecision+
    ' outcome.observationLimits 只收录用户明确排除哪些观测结果或明确限定只想知道哪些结果。每条用 sourceId、quote 引用该用户自己的连续原话，保留否定或“只要”等表达限制的上下文。普通佩戴、摆放、供电、接收记录等使用偏好归入需求。没有明确限制时填 []。继承仍然成立的 previousObservationLimits；遇到后续用户明确更正，以最新原话为准。'+
    ' outcome.observableResults 逐项列出用户要分辨的具体事件、物理现象或实际发生的结果，填 requirementId、该需求关联的 sourceId 和用户描述结果的逐字短 quote。记录、周期、比较、送达、摆放、技术手段和宽泛主题各自都不足以成为独立观测结果。用户可以用日常语言说希望达到的实际效果，工程上所需的物理前提交给后续设计判断。只保留最新意图仍支持的 previousObservableResults；尚无具体观测结果时填 []。'+
    ' outcome.experienceTerms 单列影响日常使用或验收的关键原话（谁要行动、主动送达或手动取回、离线连续性、处理地点等），逐项关联该需求和真实回答。保留仍成立的 previousExperienceTerms；无此约定填 []。不要把平台条件冒充用户原话或把推送放宽成可查看。'+
    (hasImages?' 现场照片可辅助理解环境，不得臆测为用户明确指定的用途或偏好。':'');
  let correction,requirements,outcome,changes,unappliedAnswers;
  // readDesignRequest authenticates the exact prompt, images, base design and
  // transcript prefix. With no new turn, an unresolved interview only needs research.
  const saved=await loadIntakeClarification(ctx,env);
  if(saved){
    ({requirements,outcome,changes,unappliedAnswers}=saved);
    observeIntakeReplay(env,'normalized',()=>({attempt:0,source:'server-checkpoint',outcome,requirements,routeReview:'research'}));
  }
  if(!outcome&&prior?.decision==='unresolved'&&prior.researchStatus==='unresolved'&&
     prior.coveredTurns===ctx.history.length&&!ctx.revisingIntake){
    const goals=prior.requirements.filter(r=>r.kind==='goal');
    const basis=goals.length?goals:prior.requirements.filter(r=>r.kind==='delegated');
    if(basis.length){
      requirements=prior.requirements;
      outcome=prior.outcome||{status:goals.length?'stated':'delegated',description:basis.map(r=>r.text).join('；').slice(0,800)};
      changes={added:[],updated:[],removed:[],sourceIds:[]};
      unappliedAnswers=prior.unappliedAnswers||[];
      observeIntakeReplay(env,'normalized',()=>({attempt:0,source:'signed-unresolved',outcome,requirements,routeReview:'research'}));
    }
  }
  for(let attempt=0;!outcome&&attempt<2;attempt++){
    const result=await structuredCall(send,env,signal,{instructions,
      input:correction?addModelData(input,{feedback:correction}):input,text:format('hardware_clarification',schema)
    },'设计讨论',{hasImages,timeoutMs:discussionLimits.interview});
    const draft=result.value||{};
    let feedback;
    try{
      if(!Array.isArray(draft.requirements))throw Error('需要返回带原话来源的完整需求记录。');
      const normalized=validateRequirements(draft.requirements,ctx);
      const superseded=draft.supersededRequirements??[];
      ({requirements,changes}=reconcileRequirements(normalized,superseded,prior,sources));
      checkObservationSources(draft.outcome,sources,requirements);
      unappliedAnswers=accountForAnswers(draft.unappliedAnswers??[],expected,requirements,superseded,prior,ctx);
      if(draft.outcome?.status!=='open'&&!requirements.some(r=>r.kind==='goal'||draft.outcome?.status==='delegated'&&r.kind==='delegated'))
        throw Error('请给出有原话来源的目标，或明确委托的依据。');
      if(draft.outcome?.status==='delegated'&&!requirements.some(row=>row.kind==='delegated'&&row.sourceIds.some(id=>{
        if(id==='prompt')return true;
        const index=Number(id.slice(5));
        return ctx.history[index-1]?.topic!=='use';
      })))throw Error('一次生活选择的委托只适用于所答的问题，不能当成委托整个项目目标。');
      if(!['research','reuse'].includes(draft.routeReview))throw Error('请注明本轮是否需要查找可行路线。');
    }catch(e){feedback=retry(e.message,'requirements-invalid');}
    if(!feedback){
      const reusable=reusableRoutes(draft,prior,requirements,changes,sources);
      const reviewed=reusable?await reviewSignedChanges(reusable,prior,requirements,changes,draft.outcome,ctx,env,send,signal):null;
      const reused=reviewed?.routes||[],reuse=reused.length>0;
      const early=draft.outcome?.status==='open';
      const questions=early?draft.questions:reuse?[
        ...reviewed.questions,...(draft.questions||[]).filter(q=>!reviewed.rejected.some(r=>q.routeIds?.includes(r.routeId)))
      ]:[];
      const assessment=readIntake({outcome:draft.outcome,questions},ctx,reuse?reused:[],attempt===1);
      if(!assessment.retry){
        observeIntakeReplay(env,'normalized',()=>({attempt:attempt+1,outcome:draft.outcome,
          requirements,routeReview:reuse?'reuse':early?'ask':'research'}));
        if(early||reuse){
          const result=done(assessment,requirements,early?[]:reused,env,changes,unappliedAnswers,early?[]:prior.marketReferences,early?[]:[...(prior.rejectedRoutes||[]),...reviewed.rejected]);
          if(reuse)result.intake.componentResearch=prior.componentResearch;
          return result;
        }
        outcome=draft.outcome;break;
      }
      feedback=assessment;
    }
    track(env,'discussion.recheck',{attempt:attempt+1,reason:'structure',...feedback.diagnostic});
    correction=feedback.retry;
  }
  if(!outcome)throw new ModelStageError('暂时没能厘清有依据的目标，可以重试这次讨论。');
  if(!saved)await saveIntakeClarification(ctx,{requirements,outcome,changes,unappliedAnswers},env);
  const assess=(questions,routes,allowOpenAnswerOnOverflow)=>readIntake({outcome,questions},ctx,routes,allowOpenAnswerOnOverflow);
  const assessObservationQuestion=question=>readIntake({outcome:{...outcome,status:'open'},
    questions:[{...question,topic:'outcome',routeIds:[]}]},ctx,[],true);
  const study=await studyIntake({ctx,requirements,outcome,revision,guide,assess,assessObservationQuestion},env,send,signal);
  if(study.researchStatus==='unresolved'){
    const {message,...evidence}=study;
    return {decision:'unresolved',question:'',options:[],message,intake:{version:1,requirements,routes:[],marketReferences:[],
      pendingQuestions:[],recordChanges:changes,unappliedAnswers,...evidence}};
  }
  const result=done(study.assessment,requirements,study.routes,env,changes,unappliedAnswers,[],study.rejectedRoutes,outcome);
  result.intake.componentResearch=study.componentResearch;
  return result;
}
