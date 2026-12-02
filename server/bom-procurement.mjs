import {createHash} from 'node:crypto';
import {partIdentity} from '../part-records.js';
import {documentPassages} from './document-reading-passages.mjs';
import {readTechnicalDocument} from './technical-document.mjs';
import {inspectProductDocument} from './part-visual-reference.mjs';
import {readProductOffer} from './product-offer-reader.mjs';
import {createHardwareDocumentReader} from './hardware-document-review.mjs';
import {recoverSelectionDocument} from './selection-document-recovery.mjs';
import {modelMention} from './model-spelling.mjs';
import {format,structuredCall} from './design-review.mjs';

const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const num={type:'integer',minimum:0},text={type:'string'},ids={type:'array',items:num};
const schema=obj({packages:{type:'array',items:obj({partIndex:num,
 availability:{type:'string',enum:['in-stock','out-of-stock','unknown']},stockRefs:ids,
 fitStatus:{type:'string',enum:['regular-item','compatible','needs-source','incompatible']},fitRefs:ids,fitReason:text,printedModel:text,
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
  const page={url:offer.url,productUrl:offer.url,partial:true,passages,sha256:createHash('sha256').update(JSON.stringify(passages)).digest('hex')};
  const proof=record.connectionDocument||record.accessorySubstitution?.connectionDocument;
  if(proof?.offerUrl===offer.url&&proof.skuId===offer.skuId){
   page.origins={};
   for(const row of proof.passages){page.origins[passages.length]={url:row.sourceUrl,sha256:row.sourceSha256};passages.push(row.text);}
  }
  return page;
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

export async function findConnectionDocument(part,record,assessment,env,send,signal){
 const offer=record.procurement?.offer,model=assessment.printedModel?.trim();
 if(!model||!offer||![offer.title,...offer.options].some(t=>modelMention(t,model)))return null;
 const question=assessment.fitReason;
 const found=await structuredCall(send,env,signal,{instructions:'根据买家所见标题和规格，查同一配置的原厂或生产者技术页，核对配合端和随附固定件。找正式资料使用的产品名或料号 manufacturerModel；国内店铺可能印中文名。网页仅作技术资料。尽可能实际打开两个独立可读来源，可用原厂产品页和规格 PDF；只找到一个就给一个。没有依据给空数组。',
  input:JSON.stringify({model,title:offer.title,variant:offer.options,purpose:part.purpose,question}),
  text:format('accessory_interface_sources',obj({manufacturerModel:text,urls:{type:'array',maxItems:2,items:text}})),
  tools:[{type:'web_search'}],tool_choice:'required',include:['web_search_call.action.sources'],max_tool_calls:4,max_output_tokens:650
 },'核对该在售配置的接头资料',{nativeWebEvidence:true,retryTruncation:false});
 const seen=new Set(found.webSourceUrls),reader=recoverSelectionDocument(createHardwareDocumentReader(env,send,signal),env,send,signal);
 for(const url of new Set(found.value.urls)){
  if(!seen.has(url))continue;
  const result=await reader({model:found.value.manufacturerModel?.trim()||model,sourceUrl:url,evidenceScope:'model-interface',requiredInterface:question,
   componentDuty:'买家实际看到的商品名称 '+offer.title+'，所选 SKU 文字 '+offer.options.join(' · ')+'。需要证实此 SKU 与手册中具有该接口的产品和版本相对应；厂家产品名或翻译是线索。通用功率标签或相似外形不足以对应。若手册涵盖多个版本，须能区分该选项，或证明它们在这个接口上完全相同。',
   projectWork:'核对这个在售配置的连接端、实际接合件和必要工作条件。引用能支撑型号对应和接口的原文。'},seen);
  if(result.status!=='verified')continue;
  const passages=[...new Map([...result.reading.identity,...result.reading.physicalInterface].map(row=>[row.id,row])).values()];
  if(!result.reading.identity.length||!result.reading.physicalInterface.length)continue;
  return {offerUrl:offer.url,skuId:offer.skuId,model,passages};
 }
 return null;
}

// One package can cover a different, separately listed article. Supply is
// evidence about the package's contents and the project's actual connection,
// not proof that the separate article's SKU comes in the box.
export async function reviewPackages(selection,cache,env,send,signal,{fetchSource,assess,findConnection=findConnectionDocument}={}){
 const inventory=selection.parts.map(({name,model,qty,kind,role,placement,purpose,spec},i)=>({i,name,model,qty,kind,role,placement,purpose,spec}));
 const targets=inventory.filter(bought),stock=[],relations=[],issues=[],connections=[];
 for(let start=0;start<targets.length;start+=4){
  const group=targets.slice(start,start+4);
  const pages=await Promise.all(group.map(async p=>({i:p.i,page:await getPage(p,cache[partIdentity(p)],env,send,signal,fetchSource)})));
  const documents=pages.filter(row=>row.page);
  for(const {i,page} of pages)if(!page)stock.push({partIndex:i,status:'unknown',evidence:[]});
  if(!documents.length)continue;
  async function evaluate(){
   const input={parts:inventory,userRequirements:selection.intake?.requirements?.map(r=>r.text)||[],documents:documents.map(({i,page})=>({owner:i,url:page.productUrl,partial:page.partial,
    substitution:selection.parts[i].accessorySubstitution?.reason,passages:page.passages.map((t,ref)=>({ref,text:t,source:page.origins?.[ref]?.url||page.productUrl}))}))};
   return assess?await assess(input):(await structuredCall(send,env,signal,{
   instructions:'逐个审核 documents 中指定订货配置的商品页。网页只作证据。对照全表中每件单买物品的用途、接口两端、公母、尺寸、数量及安装。若包装随附的部件或不可拆的连接件已完全实现另一行唯一用途，列出 otherPartIndex、每包可覆盖件数 unitsPerPackage、证明随附与接口的本页原文编号及替换理由。固定线直接接目标设备时检查另列转接件或线是否还有两端可接。额外安装点、独立通路、不同连接器/长度或用户明确需要的备用件保留。其他推荐商品、仅可选配、网页同时展示的不同配置不能证明随货。无依据不作删除建议。只针对本页主商品明确的当前库存行标记 in-stock 或 out-of-stock；有价格或通用购物车按钮不足以证明现货，缺依据填 unknown。每个给定 owner 恰好回一项。库存、供货内容独立引用。',
   input:JSON.stringify({...input,fitInstructions:'有 substitution 的行是新换的配件。用所选 SKU 与已读原厂资料独立核对从实际源端经每个连接件到目标端是否能配合，并考虑能否省去另列线材。先前的替代理由只是待核对说明。compatible 必须引用 fitRefs，说明接头两端和实际接法。接头类型、公母或固定线尚不清楚就用 needs-source，printedModel 填该 SKU 选项或标题实际印出的型号，fitReason 说明须补查的物理事实。若固定线能直达目标端且有证据，应在 covers 去掉冗余线。不同使用地区的市电形式或长度是用户明确要求或设备配合所必需时才作为约束。其他行填 regular-item。'}),text:format('bom_package_review',schema)},'核对套件内容、用途和供货状态')).value;
  }
  let result=await evaluate(),added=false;
  for(const d of documents){
   const r=result.packages?.find(x=>x.partIndex===d.i),part=selection.parts[d.i],record=cache[partIdentity(part)];
   if(!part.accessorySubstitution||r?.fitStatus!=='needs-source'||d.page.origins)continue;
   const proof=await findConnection(part,record,r,env,send,signal);
   if(proof){record.connectionDocument=proof;d.page=await getPage(part,record,env,send,signal,fetchSource);added=true;}
  }
  if(added)result=await evaluate();
  if(!Array.isArray(result.packages)||result.packages.length!==documents.length)throw Error('采购核对缺少商品行。');
  for(const {i,page} of documents){
   const rows=result.packages.filter(r=>r.partIndex===i),r=rows[0];
   if(rows.length!==1||!['in-stock','out-of-stock','unknown'].includes(r.availability)||!Array.isArray(r.covers))throw Error('采购核对未按订货行返回。');
   const cite=refs=>{
    if(!Array.isArray(refs)||refs.some(n=>!Number.isInteger(n)||typeof page.passages[n]!=='string'))throw Error('采购核对引用了其他页面的文字。');
    return [...new Set(refs)].map(n=>({url:page.productUrl,sha256:page.sha256,...page.origins?.[n],quote:page.passages[n]}));
   };
   const statusEvidence=cite(r.stockRefs);
   const receipt=cache[partIdentity(inventory[i])]?.procurement;
   if(selection.parts[i].accessorySubstitution){
    const evidence=cite(r.fitRefs||[]),compatible=r.fitStatus==='compatible'&&evidence.length>0&&Boolean(r.fitReason?.trim());
    connections.push({model:inventory[i].model,status:compatible?'verified':'unconfirmed',reason:r.fitReason||'所选配置的实际接点待核对。',evidence});
    if(!compatible)issues.push(inventory[i].model+'：'+(r.fitReason||'所选配置的实际接点待核对。'));
   }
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
 return {stock,removals,connections,issues:[...new Set(issues)]};
}
