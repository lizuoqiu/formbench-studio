import {format,structuredCall,responseProvenance} from './design-review.mjs';
import {hardwareDocumentGuide} from './modeling-guide.mjs';
import {documentPassages} from './document-reading-passages.mjs';
import {track} from './run-events.mjs';
import {readTechnicalDocument,technicalPageLimit} from './technical-document.mjs';
import {modelMention} from './model-spelling.mjs';

const string={type:'string'};
function readingSchema(documents,orderingIndex){
 const anchor=doc=>({anyOf:[{type:'integer',minimum:doc.passages[0].choice,maximum:doc.passages.at(-1).choice},{type:'null'}]});
 const refs={type:'array',items:{type:'integer',minimum:1,maximum:documents.at(-1).passages.at(-1).choice},maxItems:6};
 return {type:'object',additionalProperties:false,required:['decision','missingEvidence','reason','manufacturer','orderingAnchor','technicalAnchor','identityRefs','interfaceRefs'],
  properties:{decision:{type:'string',enum:['supported','conflict','insufficient']},reason:string,manufacturer:string,
   missingEvidence:{type:'string',enum:['none','ordering','technical','both'],description:'insufficient 时缺的是订货配置/随货关系、技术接口或两者。读到相关文字仍可能不足。其余结论填 none。'},
   orderingAnchor:anchor(documents[orderingIndex]),technicalAnchor:anchor(documents[0]),identityRefs:refs,interfaceRefs:refs}};
}
const clean=s=>typeof s==='string'?s.trim():'';
function address(s){try{const u=new URL(s);if(u.protocol!=='https:'||u.username||u.password||u.port)return '';u.hash='';return u.href;}catch{return '';}}
const no=(reason,detail)=>({status:'unverified',reason,...(detail?{detail}:{})});

export function createHardwareDocumentReader(env,send,signal,{fetchSource,assess}={}){
 const results=new Map(),resources=new Map();let guide;
 async function read(url){
  if(resources.has(url))return resources.get(url);
  const r=await readTechnicalDocument(url,{fetchSource,signal});
  const value={...r,url:r.url||url};if(resources.size>=8)resources.delete(resources.keys().next().value);
  if(r.bytes.length<=technicalPageLimit)resources.set(url,value);return value;
 }
 return async function review(part,observedUrls){
  signal.throwIfAborted();
  const observed=new Set(Array.from(observedUrls||[],address)),technical=address(part.sourceUrl),
   ordering=clean(part.orderSourceUrl)?address(part.orderSourceUrl):technical;
  const urls=[...new Set([technical,ordering,...(part.supplementalSourceUrl?[address(part.supplementalSourceUrl)]:[])])];
  if(!urls.every(a=>a&&observed.has(a)))return no('url-not-observed');
  const claim={model:clean(part.model),manufacturer:clean(part.manufacturer)||undefined,orderIdentity:part.orderIdentity||undefined,projectWork:clean(part.projectWork),
   requiredInterface:clean(part.requiredInterface),interfaceDescription:clean(part.interfaceDescription),interfaceQuote:clean(part.interfaceQuote),
   ...(part.evidenceScope==='model-interface'&&!part.orderIdentity?{evidenceScope:'model-interface'}:{}),
   ...(clean(part.componentDuty)?{componentDuty:clean(part.componentDuty)}:{}),
   ...(part.factGoal?{factGoal:part.factGoal}:{})};
  if(!claim.model||!(claim.projectWork||claim.interfaceDescription||claim.interfaceQuote))return no('claim-missing');
  const key=JSON.stringify([claim,urls]);if(results.has(key))return results.get(key);
  const fetched=await Promise.allSettled(urls.map(async(url,i)=>{const r=await read(url),doc=await documentPassages(r,'D'+(i+1),claim,{signal});
   return doc?{...doc,observedUrl:url}:null;}));
  signal.throwIfAborted();
  const failedDocuments=fetched.flatMap((row,i)=>{
   if(row.status==='fulfilled'&&row.value?.passages?.length)return [];
   const url=urls[i],role=url===technical?(url===ordering?'both':'technical'):url===ordering?'ordering':'supplemental';
   const reason=row.reason?.code==='FORMBENCH_SOURCE_SIZE'?'source-too-large':'source-unreadable';
   const http=String(row.reason?.message||'').match(/HTTP [0-9]{3}/i)?.[0];
   return [{url,role,reason,detail:http||(reason==='source-too-large'?'文件超出可读取大小':row.status==='fulfilled'?'资料没有可读取的正文':'取回或解析未完成')}];
  });
  if(failedDocuments.length){
   const labels={technical:'接口资料',ordering:'订货页',both:'订货与接口资料',supplemental:'补充资料'};
   const detail=failedDocuments.map(d=>labels[d.role]+' '+d.url+'（'+d.detail+'）').join('、');
   track(env,'selection.document-unavailable',{stage:'hardware_document_reading',reason:failedDocuments[0].reason,message:detail});
   return {...no(failedDocuments[0].reason,detail),failedDocuments};
  }
  const docs=fetched.map(r=>r.value);
  guide??=await hardwareDocumentGuide(env);
  const choices=[];
  const documents=docs.map(({sha256,passages,...doc})=>({...doc,passages:passages.map(p=>{
   const choice=choices.push({...p,sourceUrl:doc.observedUrl,sourceSha256:sha256});
   return {choice,text:p.text,...(p.page?{page:p.page}:{})};
  })}));
  const orderingIndex=urls.indexOf(ordering);
  const modelOnly=claim.evidenceScope==='model-interface'&&ordering===technical;
  const input={claim,technicalDocument:docs[0].document,orderingDocument:docs[orderingIndex].document,documents};
  const result=assess?{value:await assess(input,guide)}:await structuredCall(send,env,signal,{
   instructions:guide.text+(modelOnly?' 当前是方案初查。orderingDocument 即原厂技术手册，orderingAnchor 选手册中明确适用该型号的标题或型号行。核实所需物理接口，销售包装在采购时核对。':' orderingAnchor 取订货页中最直接的型号依据。')+' technicalAnchor 取技术页中最直接的接口依据。缺证可填 null。identityRefs 与 interfaceRefs 可从任一所给资料补充必要的表头、参数或第二种物理能力。两页各证实一部分时合并判断。'+
    (claim.componentDuty?' componentDuty 是本轮受审的实物职责。即使 requiredInterface 串写多跳，须核对本件亲自参与的每一跳、实际载荷与方向。由其他两台设备互传、终端软件或现场实测负责的部分，在 reason 中写清另由谁验收。只对本件出具结论；不能因为下游两台设备未被这份手册证明而否定本件，也不能用它们的能力替代本件缺少的接口。':''),
   input:JSON.stringify(input),text:format('hardware_document_reading',readingSchema(documents,orderingIndex)),max_output_tokens:1100
  },'独立阅读部件原厂资料',{timeoutMs:8*60*1000,retryTruncation:false});
  const v=result.value||{};
  const resolve=ids=>Array.isArray(ids)&&ids.length<=6&&ids.every(id=>Number.isInteger(id)&&id>=1&&id<=choices.length)?
   [...new Set(ids)].map(id=>choices[id-1]):null;
  function evidenceRows(refs,anchor,source){
   const rows=resolve(refs);if(!rows||anchor===undefined)return rows;
   if(anchor===null)return v.decision==='supported'?null:rows;
   const lead=Number.isInteger(anchor)&&choices[anchor-1];
   if(!lead||lead.sourceUrl!==source)return null;
   return [...new Set([lead,...rows])];
  }
  let id=evidenceRows(v.identityRefs,v.orderingAnchor,ordering);
  if(modelOnly&&v.decision==='supported'&&v.orderingAnchor===null){
   const cited=resolve(v.identityRefs);
   if(cited?.some(row=>row.sourceUrl===technical&&modelMention(row.text,claim.model)))id=cited;
  }
  const iface=evidenceRows(v.interfaceRefs,v.technicalAnchor,technical);
  const evidence={skill:guide.skill,decision:v.decision,reason:clean(v.reason).slice(0,1200),
   ...(v.decision==='insufficient'&&['ordering','technical','both'].includes(v.missingEvidence)?{missingEvidence:v.missingEvidence}:{}),
   ...(claim.evidenceScope?{scope:claim.evidenceScope}:{}),identity:id||[],physicalInterface:iface||[],documents:docs.map(({document,observedUrl:url,sha256,partial,totalPassages})=>({document,url,sha256,partial,totalPassages})),
   ...(!assess?{reviewer:responseProvenance(result)}:{})};
  let receipt;
  if(!id||!iface||!evidence.reason||!['conflict','insufficient','supported'].includes(v.decision)||
     v.decision==='conflict'&&!id.length&&!iface.length||
     v.decision==='supported'&&(!clean(v.manufacturer)||!id.some(p=>p.sourceUrl===ordering)||!iface.some(p=>p.sourceUrl===technical))){
   receipt=no('document-review-invalid','阅读结论未引用相应资料中的有效片段。');
  }else if(v.decision!=='supported')receipt={...no('document-review-'+v.decision,evidence.reason),reading:evidence};
  else {
   const statement=iface.find(p=>p.sourceUrl===technical);
   receipt={status:'verified',reason:'document-ai-reviewed',model:claim.model,sourceUrl:technical,sourceSha256:docs[0].sha256,
    sourceTitle:claim.model,sourceDescription:id.concat(iface).map(p=>p.text).join(' / ').slice(0,1300),
    documentIdentity:{manufacturer:v.manufacturer,productName:claim.orderIdentity?.productName||claim.model,orderCode:claim.orderIdentity?.orderCode||'',revision:claim.orderIdentity?.revision||''},
    interfaceQuote:statement.text,quoteContext:iface.map(p=>p.text).join(' / ').slice(0,1200),reading:evidence};
  }
  track(env,'selection.document-reading',{stage:'hardware_document_reading',model:claim.model,reason:receipt.reason,message:evidence.reason});
  if(receipt.reason!=='document-review-invalid')results.set(key,receipt);
  return receipt;
 };
}
