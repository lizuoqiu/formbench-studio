import {partIdentity} from '../part-records.js';
import {marketConfigured,searchTaobao,taobaoDetailUrl} from './taobao-catalog.mjs';
import {format,structuredCall} from './design-review.mjs';
import {findConnectionDocument} from './bom-procurement.mjs';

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
  const uses=(selection.architecture||[]).filter(s=>s.members.some(m=>partIdentity(m)===partIdentity(p)));
  const linked=new Set(uses.flatMap(s=>s.members.map(partIdentity)));
  const mates=selection.parts.filter(q=>q!==p&&linked.has(partIdentity(q))&&q.kind!=='provided').map(q=>({name:q.name,spec:q.spec}));
  return [{index,model:p.model,name:p.name,spec:p.spec,purpose:p.purpose,qty:p.qty,reason:uncertain?.reason||receipt.reason,
   interfaces:uses.map(s=>s.interfaces),mates,userRequirements:selection.intake?.requirements?.map(r=>r.text),
   ...(uncertain?{ineligibleSku:receipt.offer?.skuId}:{}),stock:shortages.get(p.model)}];
 });
}
const querySchema={type:'object',additionalProperties:false,required:['queries'],properties:{queries:{type:'array',minItems:1,maxItems:2,items:{type:'string'}}}};
export async function findMarketAlternatives(gaps,env,send,signal,{previous={},save=async()=>{},lookup=searchTaobao}={}){
 if(!gaps.length||!marketConfigured(env))return [];
 const alternatives=[];
 for(const part of gaps){
  const key=JSON.stringify([part.model,part.spec,part.qty,part.interfaces,part.mates,part.userRequirements,...(part.searchFeedback?[part.searchFeedback]:[])]);
  const state=previous[key]??={hits:{}};
  if(!state.queries){
   const result=await structuredCall(send,env,signal,{instructions:'一个已选物品未在淘宝匹配到足量的对应规格。根据签名的 userRequirements、接收端 mates 的实际兼容范围、接口两端和安装方式，拟两个不同的简短淘宝中文搜索词。优先查可以买来直接接上的成品或含必要附件的套餐。保留实际使用所需的电气与机械条件，原选产品的品牌、颜色、比使用条件更窄的额定参数仅在确有必要时保留。若有 searchFeedback，依据已看规格所缺的事实，改搜卖家会印在选项上的接合端、所带附件或工作条件。不要重复同义的宽泛搜索或猜商品网址。',input:JSON.stringify(part),text:format('bom_market_alternatives',querySchema),max_output_tokens:500},'寻找可替换的在售零件');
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
   for(const [stage,choice] of Object.entries(checks))if(/^equivalence[23]:/.test(stage)&&choice.row===null&&choice.reason)
    reasons.push(choice.reason.slice(0,350));
  }
  return reasons.length?[{...part,candidates:undefined,searchFeedback:[...new Set(reasons)].slice(-3)}]:[];
 });
}

const choiceSchema={type:'object',additionalProperties:false,required:['row','spec','reason','needsSourceRow','printedModel','missingFact'],properties:{
 row:{type:['integer','null']},spec:{type:'string'},reason:{type:'string'},needsSourceRow:{type:['integer','null']},printedModel:{type:'string'},missingFact:{type:'string'}}};

// Procurement may replace a loose auxiliary with a drop-in. An assembly,
// a core module or any change of interface still goes through full selection.
export async function substituteAccessories(selection,alternatives,env,send,signal,{previous={},save=async()=>{},lookup=searchTaobao,review,findConnection=findConnectionDocument}={}){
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
   const evaluate=data=>review?review(data):structuredCall(send,env,signal,{
    instructions:'previousEngineeringChoice 由 AI 选定。只有 userRequirements 的原话指定了旧品牌或料号才须保留，请指出是哪条要求。依据接收端的兼容条件、用户使用环境和可核实的实际商品判断。旧物的颜色、精确线长、品牌或高于接收端需要的规格仅在影响使用时才是约束。核对实际接头两端、工作范围、供电、安装及随货配套；固定线能直达设备时注明另列线缆可以省去。多型号混售须确认已选 SKU。已证实的给 row 和实际规格。若选项明确是哪款产品而商品页省略了一项决定配合的技术事实，将最值得补查的一项放 needsSourceRow，printedModel 原样摘录实际标题或选项中可识别的产品名/料号，missingFact 只列必要缺项，row 留空。补充资料如有，仅用于与对应 SKU 的技术事实交叉核对，不能证明在售。无这种线索时两个 row 都留空。',
    input:JSON.stringify(data),text:format('bom_accessory_equivalence',choiceSchema),max_output_tokens:1400},'核对外置配件能否直接替换').then(r=>r.value);
   const choiceKey='equivalence3:'+start;
   let choice=state[choiceKey]??await evaluate(input);
   const maybe=Number.isInteger(choice.needsSourceRow)&&details[choice.needsSourceRow];
   if(choice.row===null&&maybe&&choice.printedModel&&choice.missingFact&&!Object.hasOwn(state,'document'+start)){
    const proof=await findConnection(part,{procurement:{offer:maybe}},{printedModel:choice.printedModel,fitReason:choice.missingFact},env,send,signal);
    state['document'+start]=proof;await save();
   }
   const proof=state['document'+start];
   if(!Object.hasOwn(state,choiceKey)&&choice.row===null&&proof&&maybe?.url===proof.offerUrl){
    choice=await evaluate({...input,manufacturerEvidence:{row:choice.needsSourceRow,passages:proof.passages.map(({sourceUrl,text})=>({sourceUrl,text}))}});
   }
   state[choiceKey]=choice;await save();
   const hit=Number.isInteger(choice.row)&&details[choice.row];
   if(!hit||!choice.reason?.trim()||!choice.spec?.trim())continue;
   const {selectedIdentity,orderIdentity,marketLinks,...base}=part;
   replacements.set(partIdentity(part),{...base,model:hit.title.slice(0,175)+' · 淘宝 SKU '+hit.skuId,spec:choice.spec.slice(0,800),
    marketLinks:[hit.url],procurementChannel:'taobao',accessorySubstitution:{oldModel:part.model,url:hit.url,skuId:hit.skuId,
     evidence:[hit.title,...hit.options],reason:choice.reason,...(proof?.offerUrl===hit.url?{connectionDocument:proof}:{})}});
  }
 }
 if(!replacements.size)return null;
 const parts=selection.parts.map(p=>replacements.get(partIdentity(p))||p);
 const architecture=selection.architecture.map(s=>({...s,members:s.members.map(m=>{
  const replacement=replacements.get(partIdentity(m));return replacement?{...m,model:replacement.model}:m;
 })}));
 return {...selection,parts,architecture};
}
