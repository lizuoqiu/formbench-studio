import {modelInput} from './design-conversation.mjs';
import {addModelData,format,ModelStageError,structuredCall} from './design-review.mjs';
import {intakeGuide} from './modeling-guide.mjs';
import {track} from './run-events.mjs';

const string={type:'string'};
const enumOf=(...values)=>({type:'string',enum:values});
const record=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const schema=record({
  outcome:record({status:enumOf('open','stated','inherited','delegated'),description:string,quote:string}),
  questions:{type:'array',items:record({topic:enumOf('outcome','use'),question:string,
    options:{type:'array',items:string},impact:string})}
});
const reviewReasons={
  'already-answered':'已回答或已明确委托',
  'technical-choice':'要求用户作技术、产品形态或方案选型',
  'restates-goal':'只是复述已经说清的目标',
  'unfounded-assumption':'把未确认的环境、偏好或形态当作事实',
  'unhelpful-options':'选项有引导性、重叠或缺少合理的生活选择',
  'premature-ready':'仍有必要的生活取舍却决定结束访谈',
  'missing-use-context':'拟展示的问题遗漏了影响选择的生活事实',
  'insufficient-impact':'不同回答对交付物或体验没有明确影响',
  'dependent-questions':'在这一组提前追问取决于未答问题的事项',
  'unclear-wording':'题干含糊、不易理解或同时问了多件事'
};
const reviewSchema=record({verdict:enumOf('pass','rewrite'),feedback:string,reasonCode:enumOf('none',...Object.keys(reviewReasons)),
  questionIndex:{type:'integer',enum:[-1,0,1,2,3]}});
const reviewReasonGuide=Object.entries(reviewReasons).map(([code,meaning])=>code+'（'+meaning+'）').join('、');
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

function readIntake(value,ctx){
  const {outcome,questions}=value??{};
  if(!outcome)return retry(structureFeedback,'outcome-missing');
  if(!schema.properties.outcome.properties.status.enum.includes(outcome.status))
    return retry(structureFeedback,outcome.status==null?'outcome-status-missing':'outcome-status-invalid');
  if(typeof outcome.quote!=='string')return retry(structureFeedback,outcome.quote==null?'outcome-quote-missing':'outcome-quote-not-text');
  if(outcome.quote.length>1000)return retry(structureFeedback,'outcome-quote-too-long');
  if(!Array.isArray(questions))return retry(structureFeedback,questions==null?'questions-missing':'questions-not-array');
  if(outcome.status!=='open'){
    const quotes=[ctx.prompt,...ctx.history.filter((turn,i)=>turn.role==='user'&&
      (!turn.delegated||(outcome.status==='delegated'&&ctx.history[i-1]?.topic==='outcome'))).map(t=>t.text)];
    if(outcome.status==='inherited'){
      if(!ctx.baseDesign)return retry('新设计没有可继承的旧版用途。','outcome-inheritance-unavailable');
      quotes.push(ctx.baseDesign.name,ctx.baseDesign.summary);
    }
    const source=outcome.quote.trim();
    const descriptionIssue=textIssue(outcome.description,800);
    if(descriptionIssue)return retry(outcomeFeedback,'outcome-description-'+descriptionIssue);
    if(!source)return retry(outcomeFeedback,'outcome-quote-missing');
    if(!quotes.some(text=>text?.includes(source)))return retry(outcomeFeedback,'outcome-quote-unmatched');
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
    const questionIssue=textIssue(q.question,600);
    if(questionIssue)return retry(questionFeedback,'question-text-'+questionIssue,i);
    const impactIssue=textIssue(q.impact,700);
    if(impactIssue)return retry(questionFeedback,'question-impact-'+impactIssue,i);
    if(!Array.isArray(q.options))return retry(questionFeedback,q.options==null?'options-missing':'options-not-array',i);
    if(q.options.length>3)return retry(questionFeedback,'options-too-many',i);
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
    fresh.push({topic:q.topic,question:q.question.trim(),options,impact:q.impact.trim()});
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
  const proposal={outcome,questions:fresh.slice(0,4)};
  const batch=proposal.questions.map(({topic,question,options})=>({topic,question,options}));
  // Keep the first question readable by clients cached before grouped intake.
  return {reason:outcome.status,proposal,reply:batch.length?{decision:'ask',question:batch[0].question,options:batch[0].options,questions:batch}:{decision:'ready',question:'',options:[]}};
}

function reviewResultError(result){
  if(!result||typeof result!=='object'||Array.isArray(result))return 'reviewer-result-invalid';
  const {verdict,feedback}=result;
  if(verdict!=='pass'&&verdict!=='rewrite')return 'reviewer-verdict-invalid';
  if(verdict==='rewrite'){
    const issue=textIssue(feedback,1000);
    if(issue)return 'reviewer-feedback-'+issue;
  }else if(typeof feedback!=='string')return feedback==null?'reviewer-feedback-missing':'reviewer-feedback-not-text';
  return null;
}

function reviewDiagnostics(result,questionCount,env,attempt){
  const {verdict,reasonCode,questionIndex}=result;
  const diagnostic={kind:'reviewer-rewrite-unspecified'};
  // Older review responses predate both diagnostics. Metadata never decides pass or rewrite.
  if(!Object.hasOwn(result,'reasonCode')&&!Object.hasOwn(result,'questionIndex'))return diagnostic;
  const invalid=kind=>track(env,'discussion.diagnostic-invalid',{attempt,reason:'question-review',kind});
  const knownReason=typeof reasonCode==='string'&&Object.hasOwn(reviewReasons,reasonCode);
  if(verdict==='pass'?reasonCode!=='none':!knownReason)invalid('reviewer-reason-invalid');
  else diagnostic.kind=reasonCode;
  if(!Number.isInteger(questionIndex)||questionIndex< -1||questionIndex>=questionCount||(verdict==='pass'&&questionIndex!==-1)){
    invalid('reviewer-question-index-invalid');
  }else if(questionIndex>=0){
    diagnostic.questionIndex=questionIndex;
  }
  return diagnostic;
}

export async function discussRequirements(ctx,env,send,signal){
  const guide=await intakeGuide(env),input=modelInput(ctx),hasImages=ctx.images.length>0;
  const instructions=guide.text+(hasImages?'\n现场或标尺照片可帮助了解摆放、遮挡和使用习惯。只问照片无法说明但会改变使用效果的生活情况。':'');
  let revision;
  for(let attempt=0;attempt<2;attempt++){
    const result=await structuredCall(send,env,signal,{
      instructions:instructions+'\n本次负责拟题。若附有上一稿和复核意见，修订对应内容，保留已经成立的用途与问题。',
      input:revision?addModelData(input,revision):input,text:format('hardware_clarification',schema)
    },'设计讨论',{hasImages});
    const assessment=readIntake(result.value,ctx);
    if(assessment.retry){
      revision={feedback:assessment.retry};
      track(env,'discussion.recheck',{attempt:attempt+1,reason:'structure',...assessment.diagnostic});
      continue;
    }
    const review=await structuredCall(send,env,signal,{
      instructions:instructions+'\n本次只做展示前复核。独立对照原始需求、已答内容和 proposal，复核每个可见题干、全部选项及结束访谈的决定。符合用户访谈规则时 verdict=pass、feedback 为空；需修改时 verdict=rewrite，在 feedback 指明具体题目或漏掉的生活事实以及修改理由。通过时 reasonCode 填 none、questionIndex 填 -1。退回时从下列规则选与 feedback 首要理由相符的一项作为 reasonCode：'+reviewReasonGuide+'。根据 proposal.questions 当次展示的次序填写零基 questionIndex；若关系到整组、遗漏的问题或结束访谈的决定，填 -1。',
      input:addModelData(input,{proposal:assessment.proposal}),text:format('hardware_clarification_review',reviewSchema)
    },'追问复核',{hasImages});
    const invalid=reviewResultError(review.value);
    if(invalid){
      track(env,'discussion.recheck',{attempt:attempt+1,reason:'question-review',kind:invalid});
      throw new ModelStageError('这组问题未能完成复核，可以重试这次讨论。');
    }
    const {verdict,feedback}=review.value;
    const diagnostic=reviewDiagnostics(review.value,assessment.proposal.questions.length,env,attempt+1);
    if(verdict==='pass'){
      track(env,'discussion.decision',{decision:assessment.reply.decision,count:assessment.proposal.questions.length,reason:assessment.reason,reviewed:true});
      return assessment.reply;
    }
    revision={previousProposal:assessment.proposal,feedback};
    track(env,'discussion.recheck',{attempt:attempt+1,reason:'question-review',...diagnostic});
  }
  throw new ModelStageError('暂时没能厘清需求，可以重试这次讨论。');
}
