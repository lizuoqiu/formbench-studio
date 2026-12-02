import {partIdentity} from '../part-records.js';
import {marketConfigured,searchTaobao,taobaoDetailUrl} from './taobao-catalog.mjs';
import {format,structuredCall} from './design-review.mjs';

// After a query exhausts the buyer's reloads, another search may establish
// reachability. Only actual listings can start a functional substitution.
const searched=new Set(['candidates','buyer-empty','catalog-empty','outside-market','matched']);
const gated=new Set(['temporarily-unavailable','login-required','verification-required','browser-permission-required','browser-attention-required','browser-unavailable','permission-required','setup-required']);
export function marketGaps(selection,cache,report){
 const shortages=new Map((report.stock||[]).map(row=>[row.model,row.status]));
 return selection.parts.flatMap((p,index)=>{
  const receipt=cache[partIdentity(p)]?.procurement;
  if(!['purchase','material'].includes(p.kind)||!receipt)return [];
  const exhausted=receipt.status==='temporarily-unavailable'&&receipt.attempts>=4;
  if(!searched.has(receipt.status)&&!exhausted||gated.has(receipt.detailStatus))return [];
  if(receipt.status==='matched'&&shortages.get(p.model)==='in-stock')return [];
  return [{index,model:p.model,name:p.name,spec:p.spec,purpose:p.purpose,qty:p.qty,reason:receipt.reason,stock:shortages.get(p.model)}];
 });
}
const querySchema={type:'object',additionalProperties:false,required:['queries'],properties:{queries:{type:'array',minItems:1,maxItems:2,items:{type:'string'}}}};
export async function findMarketAlternatives(gaps,env,send,signal,{previous={},save=async()=>{},lookup=searchTaobao}={}){
 if(!gaps.length||!marketConfigured(env))return [];
 const alternatives=[];
 for(const part of gaps){
  const key=JSON.stringify([part.model,part.spec,part.qty]);
  const state=previous[key]??={hits:{}};
  if(!state.queries){
   const result=await structuredCall(send,env,signal,{instructions:'一个已选物品未在淘宝匹配到足量的对应规格。根据它在项目中的实际用途，拟一到两个国内淘宝买家使用的短搜索词，分别查可互换的成熟型号或相同功能的现成件。保留必要接口、额定值和使用条件，原型号特有而用途不需要的卖点可去掉。不要猜商品网址。',input:JSON.stringify(part),text:format('bom_market_alternatives',querySchema),max_output_tokens:500},'寻找可替换的在售零件');
   state.queries=[...new Set((result.value.queries||[]).filter(q=>typeof q==='string'&&q.trim()).map(q=>q.trim().slice(0,100)))].slice(0,2);
   await save();
  }
  const candidates=new Map();
  for(const query of state.queries){
   const hit=state.hits[query]||await lookup(query,env,signal,{details:false});
   if(!gated.has(hit.status)){state.hits[query]=hit;await save();}
   for(const row of hit.candidates||[]){
    const url=taobaoDetailUrl(row.url);if(url&&row.title)candidates.set(url,{title:row.title,url});
   }
   if(candidates.size>=6||gated.has(hit.status)&&hit.status!=='temporarily-unavailable')break;
  }
  if(candidates.size)alternatives.push({...part,candidates:[...candidates.values()].slice(0,12)});
 }
 return alternatives;
}
