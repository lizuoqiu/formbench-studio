import {format,structuredCall} from './design-review.mjs';
import {track} from './run-events.mjs';

const schema={type:'object',additionalProperties:false,required:['urls'],properties:{
 urls:{type:'array',maxItems:2,items:{type:'string'}}}};
const scope={ordering:'能区分具体订货版本的原厂或授权商商品/订货页面',technical:'证明该具体配置接口或参数的原厂或维护者技术资料',both:'同时明确具体订货配置和所需接口的原厂资料'};
function address(value){
 try{const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.port)return '';url.hash='';return url.href;}catch{return '';}
}

// Keep the order page and verified duties when a different manual is needed
// for one parameter. Opening a search result never verifies the claim.
export function recoverSelectionDocument(read,env,send,signal,{documentLeads={},onDocumentProgress}={}){
 return async function recover(claim,observed,alreadyReplaced=new Set()){
  const initial=await read(claim,observed);
  const orderUrl=address(claim.orderSourceUrl||claim.sourceUrl);
  let missing;
  if(initial.failedDocuments?.length===1)missing=initial.failedDocuments[0];
  else if(initial.reason==='document-review-insufficient'&&initial.reading?.missingEvidence){
   let role=initial.reading.missingEvidence;
   if(role==='both'&&orderUrl!==address(claim.sourceUrl))role='ordering';
   missing={role,url:role==='ordering'?orderUrl:claim.sourceUrl,reason:initial.reason,detail:initial.reading.reason};
  }
  else if(initial.reason==='document-review-insufficient'&&claim.requiredInterface&&
     initial.reading?.identity?.some(row=>address(row.sourceUrl)===orderUrl)){
   missing={role:'technical',url:claim.sourceUrl,reason:initial.reason,detail:initial.reading.reason};
  }else return initial;
  const parameterSearch=missing.reason==='document-review-insufficient';
  const keyParts=[claim.model,claim.orderIdentity,missing.role,missing.url];
  if(parameterSearch&&missing.role!=='ordering')keyParts.push(orderUrl,claim.requiredInterface);
  const key=JSON.stringify(keyParts);
  if(!Object.hasOwn(scope,missing.role)||alreadyReplaced.has(missing.role))return initial;
  let leads=documentLeads[key];
  if(!Array.isArray(leads)){
   const found=await structuredCall(send,env,signal,{
    instructions:'保持已选型号、订货号和版本，只补查本次缺口。搜索并打开同一型号、同一证据用途的新资料。来源不可读取时查原厂或其他授权商。已经读到资料却缺参数时，依据独立评审指出的缺项，查该订货配置的规格表、硬件手册或维护者接口文档。实际吞吐、现场可靠性等现场试验结果不能由手册代证。勿重复原网址，不使用搜索结果页或相似型号。没有可查证的替代资料就返回空数组。',
    input:JSON.stringify({model:claim.model,orderIdentity:claim.orderIdentity,missing:scope[missing.role],failedUrl:missing.url,
     failure:missing.detail,interfaceNeeded:missing.role==='ordering'?undefined:claim.requiredInterface||claim.interfaceDescription}),
    tools:[{type:'web_search'}],tool_choice:'required',include:['web_search_call.action.sources'],max_tool_calls:4,max_output_tokens:650,
    text:format('part_selection_document_replacement',schema)
   },'为已选型号另查一份资料',{nativeWebEvidence:true,retryTruncation:false});
   const witnessed=new Set((found.webSourceUrls||[]).map(address));
   leads=[...new Set((Array.isArray(found.value?.urls)?found.value.urls:[]).map(address))].filter(u=>u&&u!==address(missing.url)&&witnessed.has(u)).slice(0,2);
   documentLeads[key]=leads;
   await onDocumentProgress?.();
   track(env,'selection.document-replacement',{reason:missing.role,model:claim.model,count:leads.length});
  }
  let last;
  for(const url of leads){
   const next={...claim,sourceUrl:missing.role==='ordering'?claim.sourceUrl:url,
    orderSourceUrl:missing.role==='technical'?claim.orderSourceUrl||claim.sourceUrl:url,
    ...(parameterSearch&&missing.role==='technical'?{supplementalSourceUrl:missing.url,interfaceQuote:''}:{})};
   const seen=new Set([...observed,url]);
   last=await read(next,seen);
   if(missing.role==='ordering'&&last.reading?.missingEvidence==='technical')
    last=await recover(next,seen,new Set([...alreadyReplaced,missing.role]));
   if(last.status==='verified')return {...last,replacedDocument:{role:missing.role,from:missing.url,to:url,
    ...(parameterSearch?{reason:missing.reason,requiredInterface:claim.requiredInterface}:{})}};
  }
  const note=last?.detail||last?.reason;
  return {...initial,detail:initial.detail+'。'+(leads.length?'已核对替代资料，仍缺依据'+(note?'：'+note:''):'本次未查到该型号可核对的替代资料')+'。'};
 };
}
