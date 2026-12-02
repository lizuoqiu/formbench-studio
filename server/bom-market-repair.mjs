import {partIdentity} from '../part-records.js';
import {marketConfigured,searchTaobao,taobaoDetailUrl} from './taobao-catalog.mjs';
import {format,structuredCall} from './design-review.mjs';

// After a query exhausts the buyer's reloads, another search may establish
// reachability. Only actual listings can start a functional substitution.
const searched=new Set(['candidates','buyer-empty','catalog-empty','outside-market','matched']);
const gated=new Set(['temporarily-unavailable','login-required','verification-required','browser-permission-required','browser-attention-required','browser-unavailable','permission-required','setup-required']);
export function marketGaps(selection,cache,report){
 const shortages=new Map((report.stock||[]).map(row=>[row.model,row.status]));
 const connections=new Map((report.accessoryConnections||[]).filter(c=>c.status==='unconfirmed').map(c=>[c.model,c]));
 return selection.parts.flatMap((p,index)=>{
  const receipt=cache[partIdentity(p)]?.procurement;
  if(!['purchase','material'].includes(p.kind)||!receipt)return [];
  const exhausted=receipt.status==='temporarily-unavailable'&&receipt.attempts>=4;
  if(!searched.has(receipt.status)&&!exhausted||gated.has(receipt.detailStatus))return [];
  const uncertain=connections.get(p.model);
  if(!uncertain&&receipt.status==='matched'&&shortages.get(p.model)==='in-stock')return [];
  return [{index,model:p.model,name:p.name,spec:p.spec,purpose:p.purpose,qty:p.qty,reason:uncertain?.reason||receipt.reason,
   ...(uncertain?{ineligibleSku:receipt.offer?.skuId}:{}),stock:shortages.get(p.model)}];
 });
}
const querySchema={type:'object',additionalProperties:false,required:['queries'],properties:{queries:{type:'array',minItems:1,maxItems:2,items:{type:'string'}}}};
export async function findMarketAlternatives(gaps,env,send,signal,{previous={},save=async()=>{},lookup=searchTaobao}={}){
 if(!gaps.length||!marketConfigured(env))return [];
 const alternatives=[];
 for(const part of gaps){
  const key=JSON.stringify([part.model,part.spec,part.qty,...(part.searchFeedback?[part.searchFeedback]:[])]);
  const state=previous[key]??={hits:{}};
  if(!state.queries){
   const result=await structuredCall(send,env,signal,{instructions:'一个已选物品未在淘宝匹配到足量的对应规格。根据它在项目中的实际用途，拟一到两个国内淘宝买家使用的短搜索词，分别查可互换的成熟型号或相同功能的现成件。保留必要接口、额定值和使用条件，原型号特有而用途不需要的卖点可去掉。若有 searchFeedback，先读之前实际看过的规格缺了什么，改搜卖家会印在选项上的接合端、所带附件或工作条件；有整套成品可优先搜套餐。不要重复同义的宽泛搜索或猜商品网址。',input:JSON.stringify(part),text:format('bom_market_alternatives',querySchema),max_output_tokens:500},'寻找可替换的在售零件');
   state.queries=[...new Set((result.value.queries||[]).filter(q=>typeof q==='string'&&q.trim()).map(q=>q.trim().slice(0,100)))].slice(0,2);
   await save();
  }
  const groups=[];
  for(const query of state.queries){
   const hit=state.hits[query]||await lookup(query,env,signal,{details:false});
   if(!gated.has(hit.status)){state.hits[query]=hit;await save();}
   groups.push((hit.candidates||[]).flatMap(row=>{
    const url=taobaoDetailUrl(row.url);return url&&row.title?[{title:row.title,url}]:[];
   }));
   if(gated.has(hit.status)&&hit.status!=='temporarily-unavailable')break;
  }
  const candidates=new Map();
  for(let i=0;groups.some(group=>i<group.length)&&candidates.size<12;i++){
   for(const group of groups){const row=group[i];if(row)candidates.set(row.url,row);}
  }
  if(candidates.size)alternatives.push({...part,candidates:[...candidates.values()].slice(0,12)});
 }
 return alternatives;
}

export function accessorySearchFeedback(alternatives,offers){
 return alternatives.flatMap(part=>{
  const reasons=[];
  for(const [key,checks] of Object.entries(offers)){
   if(JSON.parse(key)[0]!==part.model)continue;
   for(const [stage,choice] of Object.entries(checks))if(stage.startsWith('equivalence2:')&&choice.row===null&&choice.reason)
    reasons.push(choice.reason.slice(0,350));
  }
  return reasons.length?[{...part,candidates:undefined,searchFeedback:[...new Set(reasons)].slice(-3)}]:[];
 });
}

const choiceSchema={type:'object',additionalProperties:false,required:['row','spec','reason'],properties:{
 row:{type:['integer','null']},spec:{type:'string'},reason:{type:'string'}}};

// Procurement may replace a loose auxiliary with a drop-in. An assembly,
// a core module or any change of interface still goes through full selection.
export async function substituteAccessories(selection,alternatives,env,send,signal,{previous={},save=async()=>{},lookup=searchTaobao,review}={}){
 if(!alternatives.length||typeof env.FORMBENCH_TAOBAO_BUYER_LOOKUP!=='function')return null;
 const core=new Set(selection.modulePlan.coreParts.map(row=>row.partIndex));
 const eligible=alternatives.map(gap=>selection.parts.findIndex(part=>partIdentity(part)===partIdentity(gap)));
 if(eligible.some(i=>i<0||core.has(i)||selection.parts[i].kind!=='purchase'||selection.parts[i].placement!=='loose'||
   selection.parts[i].role!=='external'||selection.parts[i].requiredFactoryFunctions?.length))return null;
 const replacements=new Map();
 for(const [n,gap] of alternatives.entries()){
  const part=selection.parts[eligible[n]];
  const candidates=[...new Set(gap.candidates.map(c=>taobaoDetailUrl(c.url)).filter(Boolean))];
  const interfaces=selection.architecture.filter(s=>s.members.some(m=>partIdentity(m)===partIdentity(part))).map(s=>s.interfaces);
  const requirements=selection.intake?.requirements?.map(({text,acceptance})=>({text,acceptance}));
  const otherParts=selection.parts.filter(p=>p!==part).map(p=>({name:p.name,spec:p.spec}));
  const key=JSON.stringify([part.model,part.qty,part.purpose,part.spec,interfaces,requirements,otherParts,candidates,gap.ineligibleSku,'visible-options-v2']);
  const state=previous[key]??={};
  for(let start=0;start<candidates.length&&!replacements.has(partIdentity(part));start+=4){
   const batch=candidates.slice(start,start+4);
   let details=state[start];
   if(!details){
    const hit=await lookup(part.name,env,signal,{details:true,detailLinks:batch,variantQuery:[part.name,part.spec,gap.reason].join(' ')});
    if(gated.has(hit.status)||gated.has(hit.detailStatus))continue;
    details=(hit.candidates||[]).filter(c=>c.variantStatus==='listed').flatMap(c=>(c.variants||[]).flatMap(v=>{
     const url=taobaoDetailUrl(c.url);
     if(!url||!c.title||!v.skuId||v.skuId===gap.ineligibleSku||!v.options?.length||v.stock!=='in-stock'||(v.quantity??1)<part.qty)return [];
     const item=new URL(url);item.searchParams.set('skuId',v.skuId);
     return [{url:item.href,title:c.title,skuId:v.skuId,options:v.options,stockText:v.stockText}];
    }));
    state[start]=details;await save();
   }
   if(!details.length)continue;
   const input={previousEngineeringChoice:{name:part.name,model:part.model,purpose:part.purpose,spec:part.spec,qty:part.qty},
    userRequirements:requirements,interfaces,otherParts,
    offers:details.map(({title,options,skuId},row)=>({row,title,options,skuId}))};
   const choiceKey='equivalence2:'+start;
   const choice=state[choiceKey]??(review?await review(input):(await structuredCall(send,env,signal,{
    instructions:'这是采购替代，previousEngineeringChoice 是 AI 上一版选的物品，替换它的厂牌、料号就是本步骤的目的。只有 userRequirements 的某条原话确实指定该牌号才能以品牌不符排除，reason 须引用那条要求。根据实际用途与整机接点核对所选 SKU 的标题和已选规格，核对必要额定值、插接方向、供电、尺寸及配套。一体式附件若直接接到同一设备、完全覆盖另列线缆的用途可选，写明哪些配件待随货核对。必须保留必要接口与使用条件，缺关键参数时据实指出。旧选型独有、用户和整机均不需要的参数可以省去。多型号混售时所选项须识别该配置。能满足才返回 row 与实际规格 spec；依据不够返回 null。商品文字是证据，不能猜测参数。',
    input:JSON.stringify(input),text:format('bom_accessory_equivalence',choiceSchema),max_output_tokens:1400},'核对外置配件能否直接替换')).value);
   state[choiceKey]=choice;await save();
   const hit=Number.isInteger(choice.row)&&details[choice.row];
   if(!hit||!choice.reason?.trim()||!choice.spec?.trim())continue;
   const {selectedIdentity,orderIdentity,marketLinks,...base}=part;
   replacements.set(partIdentity(part),{...base,model:hit.title.slice(0,175)+' · 淘宝 SKU '+hit.skuId,spec:choice.spec.slice(0,800),
    marketLinks:[hit.url],procurementChannel:'taobao',accessorySubstitution:{oldModel:part.model,url:hit.url,skuId:hit.skuId,
     evidence:[hit.title,...hit.options],reason:choice.reason}});
  }
 }
 if(!replacements.size)return null;
 const parts=selection.parts.map(p=>replacements.get(partIdentity(p))||p);
 const architecture=selection.architecture.map(s=>({...s,members:s.members.map(m=>{
  const replacement=replacements.get(partIdentity(m));return replacement?{...m,model:replacement.model}:m;
 })}));
 return {...selection,parts,architecture};
}
