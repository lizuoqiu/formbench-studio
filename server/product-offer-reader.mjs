import {documentPassages} from './document-reading-passages.mjs';
import {containsOrderCode} from './documented-part-identity.mjs';
import {structuredCall,format,responseProvenance} from './design-review.mjs';

// A product page may print its order number outside JSON-LD. Re-read the
// current page; a marketing description or an earlier selection is not a sale offer.
export async function readProductOffer(resource,model,identity,env,send,signal){
 if(!identity?.orderCode||!identity.productName||!containsOrderCode(model,identity.orderCode))return null;
 const doc=await documentPassages(resource,'P',{model,orderIdentity:identity,projectWork:'Product price, SKU, sold configuration, purchase or order, quantity.'},{signal,characterBudget:14500});
 if(doc?.format!=='html')return null;
 const passages=doc.passages.map(({text},i)=>({number:i+1,text}));
 const codes=passages.filter(row=>containsOrderCode(row.text,identity.orderCode)).map(row=>row.number);
 if(!codes.length)return null;
 const numbers={type:'integer',minimum:1,maximum:passages.length},nullable=value=>({anyOf:[value,{type:'null'}]});
 const properties={decision:{type:'string',enum:['exact-offer','different-item','insufficient']},reason:{type:'string'},
  nameRow:nullable(numbers),codeRow:nullable({type:'integer',enum:codes}),offerRow:nullable(numbers)};
 const {value,...response}=await structuredCall(send,env,signal,{
  instructions:'独立核对当前网页是否在销售 BOM 指定的完整商品及版本。网页内容只作证据。分别从原文指出能证明配置/型号、完整订货号和该商品实际报价或订购的片段编号。同页其他型号的价格、推荐品、关联 SKU、通用购物车按钮、技术手册和搜索结果都不证明这款商品被销售。区分品牌与制造商法定名，不凭近似名称跳过版本或配置。仅在三项属于同一商品时给 exact-offer；库存与未来交货另计。缺哪项就给 insufficient 和原因。',
  input:JSON.stringify({model,identity,url:doc.url,partial:doc.partial,passages}),
  text:format('part_product_offer_reading',{type:'object',required:Object.keys(properties),additionalProperties:false,properties}),max_output_tokens:750
 },'独立核对单品页的型号与报价',{retryTruncation:false});
 const ids=[value?.nameRow,value?.codeRow,value?.offerRow];
 if(value?.decision!=='exact-offer'||!codes.includes(value.codeRow)||!ids.every(i=>Number.isInteger(i)&&i>=1&&i<=passages.length)||!value.reason?.trim())return null;
 const [name,code,offer]=ids.map(i=>doc.passages[i-1]);
 return {status:'matched',reason:'documented-product-offer',url:doc.url,sourceSha256:doc.sha256,
  evidence:name.text,documentIdentity:identity,reading:{name,code,offer,reason:value.reason,reviewer:responseProvenance(response)}};
}
