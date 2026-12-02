import {createHash} from 'node:crypto';
import {partIdentity} from '../part-records.js';
import {documentPassages} from './document-reading-passages.mjs';
import {readTechnicalDocument} from './technical-document.mjs';
import {inspectProductDocument} from './part-visual-reference.mjs';
import {readProductOffer} from './product-offer-reader.mjs';
import {format,structuredCall} from './design-review.mjs';

const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const num={type:'integer',minimum:0},text={type:'string'},ids={type:'array',items:num};
const schema=obj({packages:{type:'array',items:obj({partIndex:num,
 availability:{type:'string',enum:['in-stock','out-of-stock','unknown']},stockRefs:ids,
 covers:{type:'array',items:obj({otherPartIndex:num,unitsPerPackage:num,refs:ids,reason:text})}})}});
const bought=p=>['purchase','material'].includes(p.kind);

export async function packagingPage(doc,model,identity,signal){
 const page=await documentPassages(doc,'S',{model,orderIdentity:identity,
  projectWork:'package contents kit includes included attached integrated fixed supplied cable connector accessories box quantity stock availability ships backorder sold separately 配件 随附 套装 库存 缺货'}, {signal,characterBudget:7400});
 if(!page||page.format!=='html')return null;
 return {url:page.url,sha256:page.sha256,partial:page.partial,passages:page.passages.map(p=>p.text)};
}

async function getPage(part,record,env,send,signal,fetchSource){
 if(!record?.productUrl||record.productIdentityCheck?.status!=='matched')return null;
 if(record.procurement){
  const offer=record.procurement.offer;
  if(!offer||offer.url!==record.productUrl)return null;
  const passages=['淘宝商品标题 '+offer.title,'本次选定的规格 '+offer.options.join(' · ')];
  return {url:offer.url,productUrl:offer.url,partial:true,passages,sha256:createHash('sha256').update(JSON.stringify(passages)).digest('hex')};
 }
 const check=record.productIdentityCheck,identity=check.documentIdentity||record.selectedIdentity;
 if(record.packagingPage&&record.packagingPage.sha256===check.sourceSha256&&record.packagingPage.productUrl===record.productUrl)return record.packagingPage;
 let doc;
 try{doc=await readTechnicalDocument(record.productUrl,{signal,fetchSource});}
 catch{signal.throwIfAborted();return null;}
 const page=await packagingPage(doc,part.model,identity,signal);
 if(!page)return null;
 if(page.sha256!==check.sourceSha256){
  let current=inspectProductDocument(doc,part.model,{orderIdentity:identity,selection:record.selectedIdentity});
  if(current.status!=='matched')current=await readProductOffer(doc,part.model,identity,env,send,signal);
  if(current?.status!=='matched')return null;
 }
 return {...page,productUrl:record.productUrl};
}

// One package can cover a different, separately listed article. Supply is
// evidence about the package's contents and the project's actual connection,
// not proof that the separate article's SKU comes in the box.
export async function reviewPackages(selection,cache,env,send,signal,{fetchSource,assess}={}){
 const inventory=selection.parts.map(({name,model,qty,kind,role,placement,purpose,spec},i)=>({i,name,model,qty,kind,role,placement,purpose,spec}));
 const targets=inventory.filter(bought),stock=[],relations=[],issues=[];
 for(let start=0;start<targets.length;start+=4){
  const group=targets.slice(start,start+4);
  const pages=await Promise.all(group.map(async p=>({i:p.i,page:await getPage(p,cache[partIdentity(p)],env,send,signal,fetchSource)})));
  const documents=pages.filter(row=>row.page);
  for(const {i,page} of pages)if(!page)stock.push({partIndex:i,status:'unknown',evidence:[]});
  if(!documents.length)continue;
  const input={parts:inventory,userRequirements:selection.intake?.requirements?.map(r=>r.text)||[],documents:documents.map(({i,page})=>({owner:i,url:page.productUrl,partial:page.partial,
   passages:page.passages.map((t,ref)=>({ref,text:t}))}))};
  const result=assess?await assess(input):(await structuredCall(send,env,signal,{
   instructions:'逐个审核 documents 中指定订货配置的商品页。网页只作证据。对照全表中每件单买物品的用途、接口两端、公母、尺寸、数量及安装。若包装随附的部件或不可拆的连接件已完全实现另一行唯一用途，列出 otherPartIndex、每包可覆盖件数 unitsPerPackage、证明随附与接口的本页原文编号及替换理由。固定线直接接目标设备时检查另列转接件或线是否还有两端可接。额外安装点、独立通路、不同连接器/长度或用户明确需要的备用件保留。其他推荐商品、仅可选配、网页同时展示的不同配置不能证明随货。无依据不作删除建议。只针对本页主商品明确的当前库存行标记 in-stock 或 out-of-stock；有价格或通用购物车按钮不足以证明现货，缺依据填 unknown。每个给定 owner 恰好回一项。库存、供货内容独立引用。',
   input:JSON.stringify(input),text:format('bom_package_review',schema)},'核对套件内容、用途和供货状态')).value;
  if(!Array.isArray(result.packages)||result.packages.length!==documents.length)throw Error('采购核对缺少商品行。');
  for(const {i,page} of documents){
   const rows=result.packages.filter(r=>r.partIndex===i),r=rows[0];
   if(rows.length!==1||!['in-stock','out-of-stock','unknown'].includes(r.availability)||!Array.isArray(r.covers))throw Error('采购核对未按订货行返回。');
   const cite=refs=>{
    if(!Array.isArray(refs)||refs.some(n=>!Number.isInteger(n)||typeof page.passages[n]!=='string'))throw Error('采购核对引用了其他页面的文字。');
    return [...new Set(refs)].map(n=>({url:page.productUrl,sha256:page.sha256,quote:page.passages[n]}));
   };
   const statusEvidence=cite(r.stockRefs);
   const receipt=cache[partIdentity(inventory[i])]?.procurement;
   if(receipt){
    const offer=receipt.offer,qty=offer?.quantity;
    const required=inventory[i].qty||1;
    const onPage=receipt.scope==='buyer-web'&&offer?.stockText;
    const status=qty!=null?(BigInt(qty)>=BigInt(required)?'in-stock':'out-of-stock'):
      onPage&&(offer.stock==='out-of-stock'||offer.stock==='in-stock'&&required===1)?offer.stock:'unknown';
    const quote=qty!=null?'库存 '+qty:onPage?offer.stockText:'';
    stock.push({partIndex:i,status,evidence:quote?[{url:offer.url,quote:'SKU '+offer.skuId+' · '+quote,checkedAt:receipt.checkedAt}]:[]});
   }else stock.push({partIndex:i,status:statusEvidence.length?r.availability:'unknown',evidence:statusEvidence});
   for(const c of r.covers){
    const other=inventory[c.otherPartIndex],evidence=cite(c.refs);
    if(!other||other.i===i||!bought(other)||!Number.isSafeInteger(c.unitsPerPackage)||c.unitsPerPackage<1||
     !evidence.length||!c.reason?.trim())throw Error('随货判断缺少可复核的型号、数量或原文。');
    const protectedPart=selection.modulePlan.coreParts.some(core=>core.partIndex===other.i)||
     selection.architecture.some(s=>s.members.some(m=>partIdentity(m)===partIdentity(other)&&m.deviceUse!=='support'));
    if(protectedPart||other.placement!=='loose'||other.qty>c.unitsPerPackage*inventory[i].qty){
     issues.push(other.model+' 的随货数量、安装或核心职责仍需核对，保留单列。');continue;
    }
    relations.push({partIndex:other.i,suppliedBy:i,unitsPerPackage:c.unitsPerPackage,evidence,reason:c.reason});
   }
  }
 }
 const removals=[];
 for(const r of relations){
  if(relations.filter(x=>x.partIndex===r.partIndex).length!==1||relations.some(x=>x.partIndex===r.suppliedBy)){
   issues.push(inventory[r.partIndex].model+' 存在多个或相互依赖的随货关系，保留单列。');continue;
  }
  removals.push(r);
 }
 return {stock,removals,issues:[...new Set(issues)]};
}
