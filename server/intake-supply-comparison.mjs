// Keep cheap catalog discovery separate from evidence that may enter a bill of materials.
import {marketConfigured,catalogMessages,searchTaobao} from './taobao-catalog.mjs';
import {format,structuredCall} from './design-review.mjs';
import {observeIntakeReplay,record} from './intake-research.mjs';
import {observedReferenceUrls,singleIntakeSourceUrl as urlKey} from './intake-variant-identity.mjs';

export const supplyPolicy='taobao-modules-wireless-v3';
export function supplySkill(guide){
 const section=(guide?.text||'').split(/(?=^## )/m).find(t=>t.startsWith('## 成熟模块与备选搭法\n'));
 return section?.trim()||'';
}
const str={type:'string'},list=items=>({type:'array',items}),clean=s=>typeof s==='string'?s.trim().slice(0,600):'';
const schema=record({approaches:{type:'array',maxItems:5,items:record({layout:{type:'string',enum:['one-module','board-accessory','other']},mechanism:str,productForm:{type:'string',enum:['development-module','stock-component','finished-terminal']},softwareWork:str,hardwareToCheck:str,optionIds:list(str),parts:list(record({manufacturer:str,modelId:str,orderCode:str,role:str,sourceUrl:str})),advantage:str,drawback:str,whyRankedHere:str})},unconfirmed:list(str)});
const keys=x=>[...new Set(x.filter(Boolean))];
export function catalogResult(value,urls,queries,plan,revision){
 const seen=new Set(urls.map(urlKey).filter(Boolean)),ids=new Set((plan.routeOptions||[]).map(o=>o.id));
 const unconfirmed=(value?.unconfirmed||[]).map(clean).filter(Boolean);const approaches=[],referenceProducts=[];
 for(const row of value?.approaches||[]){
  const parts=(row.parts||[]).map(p=>{
   const sources=observedReferenceUrls(p.sourceUrl,seen);
   return {manufacturer:clean(p.manufacturer),modelId:clean(p.modelId),orderCode:clean(p.orderCode),role:clean(p.role),
    sourceUrl:sources[0]||'',...(sources.length>1?{sourceUrls:sources}:{})};
  });
  if(!parts.length||parts.some(p=>!p.modelId||!p.role||!seen.has(p.sourceUrl))||row.layout==='one-module'&&parts.length!==1||row.layout==='board-accessory'&&new Set(parts.map(p=>p.manufacturer+'|'+p.modelId)).size<2){unconfirmed.push(clean(row.mechanism)+'：采购对象或原生检索来源不完整');continue;}
  const optionIds=keys((row.optionIds||[]).filter(x=>ids.has(x)));
  if(ids.size&&!optionIds.length){unconfirmed.push(clean(row.mechanism)+'：没有对应到可接受的使用方式');continue;}
  const proposal={layout:row.layout,mechanism:clean(row.mechanism),optionIds,parts,productForm:row.productForm,softwareWork:clean(row.softwareWork),hardwareToCheck:clean(row.hardwareToCheck),advantage:clean(row.advantage),drawback:clean(row.drawback),whyRankedHere:clean(row.whyRankedHere)};
  // An explicitly identified device already owned by the user is a valid build substrate.
  // Other complete retail endpoints stay visible as comparisons, not as module candidates.
  const owned=parts.some(p=>plan.needs?.some(n=>n.deviceUse==='existing-dedicated'&&n.existingModel?.trim().toLowerCase()===p.modelId.toLowerCase()));
  if(row.productForm==='finished-terminal'&&!owned){referenceProducts.push(proposal);continue;}
  approaches.push(proposal);
 }
 // Different SKUs with the same layout and accepted delivery route are alternative
 // products within a family, not proof of multiple physical approaches.
 const families=new Map();
 for(const a of approaches){const key=JSON.stringify([a.layout,[...a.optionIds].sort()]);
  if(!families.has(key))families.set(key,{layout:a.layout,optionIds:a.optionIds,approachIndexes:[]});
  families.get(key).approachIndexes.push(approaches.indexOf(a));}
 for(const o of plan.routeOptions||[])if(!approaches.some(a=>a.optionIds.includes(o.id)))unconfirmed.push(clean(o.mechanism)+'：本次初查没有得到可追溯候选，仍可继续查证');
 return {families:[...families.values()],policy:supplyPolicy,skillRevision:revision,level:'discovery-only',approaches,referenceProducts,unconfirmed:keys(unconfirmed),queries:keys(queries),sourceUrls:keys(approaches.flatMap(a=>a.parts.flatMap(p=>p.sourceUrls||[p.sourceUrl])))};
}
export function branchRank(catalog,options){const i=catalog?.approaches?.findIndex(a=>!options?.length||a.optionIds.some(id=>options.includes(id)));return i>=0?i:Infinity;}
export async function compareSupply({plan,requirements,guide,previous,onProgress},env,send,signal,lookup=searchTaobao){
 const rules=supplySkill(guide);
 if(!rules)throw Error('缺少成熟模块选型 skill');
 const revision=guide.skill?.revision;
 const scope=typeof env.FORMBENCH_TAOBAO_BUYER_LOOKUP==='function'?'buyer-web':'affiliate-catalog';
 const finish=(value,urls,queries,lookups,status)=>{
  const comparison={...catalogResult(value,urls,queries,plan,revision),channel:'taobao',scope,lookups,status};
  observeIntakeReplay(env,'supply-comparison',()=>comparison);
  return comparison;
 };
 if(!marketConfigured(env))return finish({unconfirmed:[catalogMessages['setup-required']]},[],[],[],'setup-required');
 const brief={needs:plan.needs.map(({id,role,requiredInterface})=>({id,role,requiredInterface})),options:plan.routeOptions,
  criteria:requirements.map(({id,text,acceptance})=>({id,text,acceptance}))};
 const key=JSON.stringify([scope,revision,brief]);
 const draft=previous?.key===key?previous:{key,hits:{}};
 if(!draft.queries){
  const terms=await structuredCall(send,env,signal,{instructions:rules+'\n为淘宝站内采购拟定简短搜索词。优先搜索能覆盖所需职责的成熟模块，也考虑主板配现成外设的搭法。用市场常用的中文名称或准确型号，每项只查一个部件或套件。',input:JSON.stringify(brief),
   text:format('hardware_intake_taobao_queries',record({queries:{type:'array',minItems:1,maxItems:6,items:str}})),max_output_tokens:1200},'准备淘宝搜索词');
  draft.queries=keys((terms.value?.queries||[]).map(s=>clean(s).slice(0,100))).slice(0,6);
  await onProgress?.(draft);
 }
 const queries=draft.queries;
 if(!queries.length)throw Error('没有生成可用的淘宝搜索词。');
 const lookups=[],listings=new Map();
 for(const query of queries){
  const stored=Object.hasOwn(draft.hits,query)&&draft.hits[query];
  const hit=stored||await lookup(query,env,signal,{details:false});
  if(!stored&&['candidates','buyer-empty','catalog-empty','outside-market'].includes(hit.status)){
   draft.hits={...draft.hits,[query]:hit};await onProgress?.(draft);
  }
  lookups.push({query,status:hit.status,scope:hit.scope,attempts:hit.attempts,searchUrl:hit.searchUrl,count:hit.candidates.length});
  for(const item of hit.candidates){
   const sourceUrl=item.url||item.offerUrl;
   if(sourceUrl)listings.set(sourceUrl,{title:item.title,sourceUrl});
  }
  if(['permission-required','configuration-error','setup-required','login-required','verification-required','browser-unavailable','browser-attention-required','browser-permission-required'].includes(hit.status))break;
 }
 const urls=[...listings.keys()];
 if(!urls.length){
  const status=lookups.map(l=>l.status).find(s=>!['buyer-empty','catalog-empty','outside-market'].includes(s))||lookups[0]?.status||'catalog-empty';
  return finish({unconfirmed:[catalogMessages[status]]},[],queries,lookups,status);
 }
 const unavailable=lookups.filter(hit=>!['candidates','buyer-empty','catalog-empty','outside-market'].includes(hit.status));
 const answer=await structuredCall(send,env,signal,{instructions:rules+'\n仅依据提供的淘宝商品标题和网址比较候选搭法。逐件引用其 sourceUrl。标题不足以确定版本时保留缺口。访问失败的检索保留为未知。原厂技术资料、供货与 SKU 会另行查证。在可用商品里比较不同的工作原理或组合，注明优缺点。用户已有的设备无需采购。',input:JSON.stringify({...brief,listings:[...listings.values()],unavailableSearches:unavailable}),
  max_output_tokens:5500,text:format('hardware_intake_supply_comparison',schema)},'比较淘宝候选搭法');
 const unconfirmed=[...(answer.value.unconfirmed||[]),...unavailable.map(hit=>hit.query+'：'+catalogMessages[hit.status])];
 return finish({...answer.value,unconfirmed},urls,queries,lookups,'candidates');
}
