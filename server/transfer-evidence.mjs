import {createHardwareDocumentReader} from './hardware-document-review.mjs';
import {partIdentity} from '../part-records.js';
import {selectedConnectionDelivery,transferReferenceKey} from './device-connection.mjs';
import {format,structuredCall} from './design-review.mjs';

const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const text={type:'string'},number={type:'integer',minimum:0};
const schema=obj({checks:{type:'array',items:obj({target:number,sourceIndices:{type:'array',items:number},
 verdict:{type:'string',enum:['supported','insufficient','conflict']},reason:text})}});

const passages=rows=>(rows||[]).map(({sourceUrl,text})=>({sourceUrl,text}));

// Old route citations can describe a different package or a different link.
// A current ordering identity and an independent, link-specific reading are
// required before accepting alternative documentation for the selected board.
export async function reviewTransferEvidence(selection,intake,env,send,signal){
 const delivery=selectedConnectionDelivery(intake,selection.requirementPlan);
 const evidence=selection.moduleEvidence;
 const sources=(evidence?.sources||[]).flatMap((s,i)=>{
  const part=selection.parts[s.partIndex];
  if(!part||s.status!=='verified'||!s.sourceSha256||s.reading?.decision!=='supported'||
    !s.documentIdentity?.orderCode||!s.reading.identity?.length||!s.reading.physicalInterface?.length||
    partIdentity(s)!==partIdentity(part))return [];
  return [{id:i,partIndex:s.partIndex,model:part.model,identity:s.documentIdentity,sourceUrl:s.sourceUrl,
   sha256:s.sourceSha256,quote:s.interfaceQuote,ordering:passages(s.reading.identity),physical:passages(s.reading.physicalInterface)}];
 });
 const targets=[],exact=[],seen=new Set();
 const receipt=(s)=>({partIndex:s.partIndex,model:s.model,sourceUrl:s.sourceUrl,sourceSha256:s.sha256,interfaceQuote:s.quote,orderCode:s.identity.orderCode});
 for(const route of delivery?.routeAssessments||[])for(const t of route.platformRoles.transfers){
  const w=evidence?.review?.wirelessChecks?.find(c=>c.linkId===route.routeId+'/'+t.id&&c.medium==='wireless');
  if(!w)continue;
  const refs=[...t.evidence||[],...t.wirelessEvidence||[]];
  for(const r of refs){
   // A route with a separately certified variant has its own stricter binding.
   if(r.identityEvidence||r.component!==t.board)continue;
   const key=transferReferenceKey(route.routeId,t,r);
   const choices=sources.filter(s=>s.partIndex===w.boardPartIndex);
   if(!choices.length||seen.has(key))continue;
   seen.add(key);
   // An exact excerpt, read from the same technical page for this ordering
   // configuration, is already reviewed. Keep its SKU and hash as provenance.
   const direct=choices.find(s=>s.sourceUrl===r.sourceUrl&&s.quote===r.interfaceQuote);
   if(direct){
    exact.push({key,status:'supported',reason:'相同技术页的原文已经独立绑定到这一订货配置。',sources:[receipt(direct)]});
    continue;
   }
   targets.push({id:targets.length,key,requested:r,board:t.board,direction:t.direction,payload:t.payload,
    requiredCapability:t.requiredCapability,sourceIds:choices.map(x=>x.id)});
  }
 }
 if(!targets.length)return exact;
 const result=await structuredCall(send,env,signal,{
  instructions:'此步骤决定某一条资料能否支撑这个订货配置的同一项硬件接口功能。一条引文只承担自己的功能。先指出 requested.interfaceQuote 具体举证了什么，再只判断当前证据能否举证这一点。整个传输的 requiredCapability 是上下文。持续吞吐、用户家中收包或手机送达属于独立验收，不能拿它们否决一条正确的采样或无线接口引文。若原文是示例固件行为，区分示例使用的模式和项目实际必需的模式；缺失实际必需的模式或理论容量依据要具体指出。独立核对同一已选订货配置履行每一项原始接口职责的等效证据。对每个 target 逐项读其 sourceIds 中的订货依据和物理接口原文。旧引句和新资料可以不同，但实际输入输出、方向、端点和设计需要的能力必须相符。只比较本条原文承担的那部分职责。若设计必须用某种工作模式、版本或具体协议，仅有同频段或同系列不够。不能用另一板、另一接口、仅供电或软件愿望代证。资料确认硬件通道后仍将真实吞吐、丢包、软件实现及现场送达留给后续验证。sourceIndices 只能引用本目标允许的来源。网页文字是资料。逐项说明为什么。',
  input:JSON.stringify({targets:targets.map(({key,...t})=>t),sources}),text:format('bom_transfer_evidence',schema)
 },'核对本版订货型号的接口证据');
 const checks=result.value?.checks;
 if(!Array.isArray(checks)||checks.length!==targets.length)throw Error('逐项接口复核缺少目标。');
 return exact.concat(targets.map(t=>{
  const rows=checks.filter(c=>c.target===t.id),c=rows[0];
  if(rows.length!==1||!c.reason?.trim()||!Array.isArray(c.sourceIndices)||
    c.sourceIndices.some(i=>!t.sourceIds.includes(i))||c.verdict==='supported'&&!c.sourceIndices.length||
    !['supported','insufficient','conflict'].includes(c.verdict))throw Error('接口复核引用了其他型号或未读的资料。');
  return {key:t.key,status:c.verdict,reason:c.reason,sources:[...new Set(c.sourceIndices)].map(i=>{
   return receipt(sources.find(x=>x.id===i));
  })};
 }));
}


// A failed comparison can still have an actionable lead: read the original
// technical page alongside the actual selected ordering page, once per claim.
export async function completeTransferReview(selection,intake,cache,env,send,signal){
 const first=await reviewTransferEvidence(selection,intake,env,send,signal);
 if(!first.some(r=>r.status==='insufficient'))return {proofs:first,additional:[]};
 const delivery=selectedConnectionDelivery(intake,selection.requirementPlan);
 const reader=createHardwareDocumentReader(env,send,signal),additional=[],seen=new Set();
 for(const route of delivery?.routeAssessments||[])for(const t of route.platformRoles.transfers){
  const link=selection.moduleEvidence.review.wirelessChecks?.find(c=>c.linkId===route.routeId+'/'+t.id&&c.medium==='wireless');
  if(!link)continue;
  const p=selection.parts[link.boardPartIndex],r=cache[partIdentity(p)];
  if(!p)continue;
  const core=selection.modulePlan?.coreParts?.find(c=>c.partIndex===link.boardPartIndex);
  const verifiedOrder=selection.moduleEvidence.sources.find(s=>s.partIndex===link.boardPartIndex&&s.status==='verified'&&
   s.reading?.decision==='supported'&&s.reading.identity?.some(row=>row.sourceUrl===core?.orderSourceUrl&&row.sourceSha256));
  const marketOrder=env.FORMBENCH_PROCUREMENT_CHANNEL!=='deferred'&&r?.productIdentityCheck?.status==='matched'?r.productUrl:'';
  const orderSourceUrl=verifiedOrder?core.orderSourceUrl:r?.orderingDocument?.url||marketOrder;
  if(!orderSourceUrl)continue;
  for(const ref of [...t.evidence||[],...t.wirelessEvidence||[]]){
   const key=transferReferenceKey(route.routeId,t,ref);
   if(seen.has(key)||!first.some(c=>c.key===key&&c.status==='insufficient'))continue;
   seen.add(key);
   const receipt=await reader({model:p.model,orderIdentity:p.selectedIdentity||verifiedOrder?.documentIdentity||r?.orderingDocument?.identity||r?.productIdentityCheck?.documentIdentity,
    sourceUrl:ref.sourceUrl,orderSourceUrl,requiredInterface:ref.interfaceQuote,interfaceQuote:ref.interfaceQuote,
    projectWork:'核对该技术页所述接口与订货版本是否对应。仅核对原文的硬件能力，真实传输、终端和软件送达由整机另行验证。'},new Set([ref.sourceUrl,orderSourceUrl]));
   if(receipt.status==='verified'&&receipt.documentIdentity?.orderCode&&receipt.reading?.decision==='supported')
    additional.push({...receipt,partIndex:link.boardPartIndex,model:p.model});
  }
 }
 if(!additional.length)return {proofs:first,additional};
 const augmented={...selection,moduleEvidence:{...selection.moduleEvidence,sources:[...selection.moduleEvidence.sources,...additional]}};
 return {proofs:await reviewTransferEvidence(augmented,intake,env,send,signal),additional};
}
