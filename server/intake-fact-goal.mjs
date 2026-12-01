// A fact goal is scoped to a previously verified part. Discovery can nominate
// documents; only the independent reader can supply a parameter and its receipt.
import {format,structuredCall} from './design-review.mjs';
import {createHardwareDocumentReader} from './hardware-document-review.mjs';
import {discussionBudget,observeIntakeReplay,record} from './intake-research.mjs';
import {singleIntakeSourceUrl} from './intake-variant-identity.mjs';

const text={type:'string'};
const methods={
 'manufacturer-spec':'同型号原厂规格书、选型表或硬件手册',
 'maintainer-reference':'与该型号对应的官方接口参考、驱动文档或维护者示例'
};
const decisions=['needs-bench','unresolved'];
const strings=xs=>[...new Set((xs||[]).filter(v=>typeof v==='string'&&v.length))];
const finalStates=['verified','contradicted',...decisions];

export async function pursueFactGoal({target,prior,onCheckpoint},env,send,signal){
 const identity=['routeId','requirementId','needId','modelId','sourceUrl','originHash','fact','acceptance'];
 const same=prior&&identity.every(k=>prior[k]===target[k]);
 let goal=same?structuredClone(prior):{...target,status:'working',attempts:[]};
 if(finalStates.includes(goal.status))return goal;
 const save=()=>onCheckpoint(structuredClone(goal));
 const read=createHardwareDocumentReader(env,send,signal,{fetchSource:env.INTAKE_SOURCE_FETCH});
 const finish=async(status,reason,extra={})=>{
  Object.assign(goal,{status,reason},extra);await save();
  observeIntakeReplay(env,'assembly-fact-result',()=>({routeId:goal.routeId,modelId:goal.modelId,fact:goal.fact,status,reason}));
  return goal;
 };
 if(!same)await save();
 const claim={model:goal.modelId,projectWork:goal.fact,requiredInterface:goal.fact,factGoal:{fact:goal.fact,acceptance:goal.acceptance},
  orderSourceUrl:goal.orderSourceUrl||goal.sourceUrl};
 for(;;){
  signal.throwIfAborted();
  let attempt=goal.attempts.find(a=>a.status==='working');
  if(!attempt){
   let method='existing-document',why='先核对已选型号的资料。';
   if(goal.attempts.length){
    const remaining=Object.keys(methods).filter(k=>!goal.attempts.some(a=>a.method===k));
    const options=[...remaining,...decisions];
    const result=await structuredCall(send,env,signal,{
     instructions:'你正在核实一件已选硬件的一项事实。读上次缺什么以及哪些原文已查。选择尚未尝试而且可能提供新证据的途径，并说明为何；所有资料途径都已尝试时决定剩下是需要实物测量 needs-bench 还是公开资料不足 unresolved。写明可做的测试或下一条方案取舍。不得据此宣称通过。',
     input:JSON.stringify({model:goal.modelId,...claim.factGoal,attempts:goal.attempts,availableMethods:Object.fromEntries(remaining.map(k=>[k,methods[k]]))}),
     text:format('hardware_intake_fact_next',record({method:{type:'string',enum:options},reason:text})),max_output_tokens:650
    },'根据补证结果选择下一种办法',{retryTruncation:false});
    const next=result.value;
    if(!options.includes(next?.method)||!next.reason?.trim())return finish('unresolved','补证没有返回可执行的新办法。');
    method=next.method;why=next.reason.trim();
    if(decisions.includes(method))return finish(method,why);
   }
   attempt={method,why,status:'working',observedUrls:[],queries:[],reads:[]};goal.attempts.push(attempt);await save();
  }
  if(attempt.method==='existing-document')attempt.sources=[goal.sourceUrl];
  else if(!attempt.sources){
   const observe=async event=>{
    attempt.observedUrls=strings([...attempt.observedUrls,...(event.urls||[]).map(singleIntakeSourceUrl)]).slice(0,48);
    attempt.queries=strings([...attempt.queries,...(event.queries||[])]).slice(0,12);
    await save();
   };
   // Resume an interrupted tool call from the sources already witnessed by the provider.
   if(attempt.observedUrls.length)attempt.sources=attempt.observedUrls;
   else{
    const found=await structuredCall(send,env,signal,{
     instructions:'只为给定型号和给定参数查一种指定类型的资料。用必要技术词搜索，打开原厂或维护者的同型号文档，只返回最多两个实际打开且最相关的 URL。先前查过的相同页面无需重试；同品牌相邻型号不能证明本件。没有合适的文档可返回空数组。',
     input:JSON.stringify({model:goal.modelId,...claim.factGoal,method:methods[attempt.method],why:attempt.why,
      alreadyRead:goal.attempts.flatMap(a=>a.reads)}),
     text:format('hardware_intake_fact_sources',record({urls:{type:'array',maxItems:2,items:text},reason:text})),
     tools:[{type:'web_search'}],tool_choice:'required',include:['web_search_call.action.sources'],max_tool_calls:3,max_output_tokens:650
    },'查选定型号的单项参数',{timeoutMs:discussionBudget(env).search,nativeWebEvidence:true,onNativeEvidence:observe,retryTruncation:false});
    await observe({urls:found.webSourceUrls,queries:found.webQueries});
    attempt.sources=strings((Array.isArray(found.value?.urls)?found.value.urls:[]).map(singleIntakeSourceUrl)).filter(url=>attempt.observedUrls.includes(url));
    attempt.searchReason=String(found.value?.reason||'').slice(0,850);
   }
   const tried=new Set(goal.attempts.flatMap(a=>a.reads.map(r=>r.sourceUrl)));
   attempt.sources=attempt.sources.filter(s=>!tried.has(s)).slice(0,2);await save();
  }
  for(const sourceUrl of attempt.sources){
   if(attempt.reads.some(r=>r.sourceUrl===sourceUrl))continue;
   const receipt=await read({...claim,sourceUrl},[sourceUrl,claim.orderSourceUrl]);
   const row={sourceUrl,status:receipt.status,reason:receipt.reading?.reason||receipt.detail||receipt.reason};
   attempt.reads.push(row);
   if(receipt.status==='verified'){
    attempt.status='verified';
    return finish('verified',receipt.reading.reason,{evidence:{doc:receipt}});
   }
   if(receipt.reason==='document-review-conflict'&&receipt.reading?.identity.some(p=>p.sourceUrl===claim.orderSourceUrl)&&
      receipt.reading.physicalInterface.some(p=>p.sourceUrl===sourceUrl)){
    attempt.status='contradicted';return finish('contradicted',row.reason,{counterEvidence:receipt.reading});
   }
   await save();
  }
  attempt.status='insufficient';await save();
 }
}
