// The affiliate catalog and item details are distinct read-only TOP permissions.
import {createHmac} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

export const searchMethod='taobao.tbk.dg.material.optional.upgrade';
export const detailsMethod='taobao.tbk.item.details.upgrade.get';
export const searchUrl=query=>'https://s.taobao.com/search?q='+encodeURIComponent(query);
const clean=v=>typeof v==='string'?v.trim():'';
const numberId=v=>(typeof v==='string'||Number.isSafeInteger(v))&&/^\d{1,25}$/.test(String(v))?String(v):'';
const marketId=v=>(typeof v==='string'||Number.isSafeInteger(v))&&/^[A-Za-z0-9._-]{1,200}$/.test(String(v))?String(v):'';
export const catalogConfigured=env=>Boolean(clean(env?.TAOBAO_APP_KEY)&&clean(env?.TAOBAO_APP_SECRET)&&numberId(env?.TAOBAO_ADZONE_ID));
export const marketConfigured=env=>typeof env?.FORMBENCH_TAOBAO_BUYER_LOOKUP==='function'||catalogConfigured(env);
export const catalogMessages={
 'buyer-empty':'淘宝网页明确显示没有相关商品。可以换一个硬件关键词。',
 'login-required':'请在打开的 Chrome 窗口登录淘宝，然后重试。',
 'verification-required':'淘宝要求本人在 Chrome 中完成验证，完成后可以重试。',
 'browser-permission-required':'本机工作台还无法读取 Chrome 的商品页面，请检查 macOS 的辅助功能和自动化权限。',
 'browser-unavailable':'未能打开本机 Chrome 采购窗口，可以重试。',
 'browser-attention-required':'Chrome 有一个提示窗口正在等待处理。处理后可接着查淘宝。',
 'unavailable-item':'淘宝页面显示商品已下架或不存在。',
 'setup-required':'淘宝商品接口尚未配置。可以先在淘宝按型号搜索。',
 'permission-required':'当前应用没有取得这项淘宝接口权限。可以在淘宝查看商品。',
 'configuration-error':'淘宝未接受当前应用凭据或推广位。请核对服务端配置。',
 'temporarily-unavailable':'这次未能读到淘宝的结果，稍后可以重试。',
 'catalog-empty':'本次在淘宝联盟商品库中没有搜到，可以在淘宝站内复查。',
 'details-withheld':'淘宝联盟返回了商品，但没有提供可核对的商品详情或链接。',
 'outside-market':'本页没有淘宝店铺的可用候选，可以换个关键词在淘宝复查。',
 'candidates':'已找到淘宝商品，请核对型号和规格。'
};

function httpsLink(value){
 try{const text=clean(value),u=new URL(text.startsWith('//')?'https:'+text:text);
  if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port)return u;
 }catch{}return null;
}
export function taobaoDetailUrl(value){
 const u=httpsLink(value);if(u?.hostname!=='item.taobao.com'||u.pathname!=='/item.htm')return '';
 const id=u.searchParams.getAll('id'),sku=u.searchParams.getAll('skuId');
 if(id.length!==1||!numberId(id[0])||sku.length>1||sku.length&&!numberId(sku[0]))return '';
 return 'https://item.taobao.com/item.htm?id='+id[0]+(sku.length?'&skuId='+sku[0]:'');
}
function promoLink(value){
 const u=httpsLink(value);
 return u?.hostname==='s.click.taobao.com'&&u.pathname!=='/'?u.href:'';
}
export function signedTopParams(method,params,env,now=Date.now()){
 const fields={...params,method,app_key:env.TAOBAO_APP_KEY,format:'json',v:'2.0',sign_method:'hmac',
  timestamp:new Date(now+8*3600000).toISOString().slice(0,19).replace('T',' ')};
 const message=Object.keys(fields).sort().map(key=>key+fields[key]).join('');
 return new URLSearchParams({...fields,sign:createHmac('md5',env.TAOBAO_APP_SECRET).update(message).digest('hex').toUpperCase()});
}
function topFailure(response,error){
 const label=[error?.msg,error?.sub_code,error?.sub_msg].filter(Boolean).join(' ');
 if(response.status===429||response.status>=500||/remote.service-error|flow.limit|frequency|timeout|isp\.remote|超时|限流|频繁/i.test(label))return 'temporarily-unavailable';
 if(/permission|insufficient.isv|access.denied|scope|权限|未授权/i.test(label)||[11,12].includes(Number(error?.code)))return 'permission-required';
 if(/app.?key|signature|adzone|推广位|签名|timestamp/i.test(label))return 'configuration-error';
 return 'temporarily-unavailable';
}
async function topRead(method,params,env,signal,send){
 for(let attempt=0;attempt<3;attempt++){
  signal?.throwIfAborted();
  let failure;
  try{
   const timeout=AbortSignal.timeout(10000);
   const response=await send('https://eco.taobao.com/router/rest',{method:'POST',redirect:'error',
    body:signedTopParams(method,params,env),signal:signal?AbortSignal.any([signal,timeout]):timeout});
   const raw=await response.text();
   // TOP can serialize numeric SKU IDs as JSON numbers. Preserve their decimal spelling.
   const doc=JSON.parse(raw,(key,v,ctx)=>typeof v==='number'&&!Number.isSafeInteger(v)&&['sku_id','item_id'].includes(key)?ctx?.source||null:v);
   if(response.ok&&!doc.error_response){
    const data=doc[method.replace(/^taobao\./,'').replaceAll('.','_')+'_response'];
    if(!data||typeof data!=='object'||Array.isArray(data))return {status:'temporarily-unavailable'};
    return {status:'ok',data};
   }
   failure=topFailure(response,doc.error_response);
  }catch{signal?.throwIfAborted();failure='temporarily-unavailable';}
  if(failure!=='temporarily-unavailable'||attempt===2)return {status:failure};
  await delay(350*(2**attempt),undefined,{signal});
 }
}
function stockVariant(row){
 const skuId=numberId(row.sku_id);
 const options=(row.property_list?.tbk_item_detail_sku_prop||[]).filter(p=>clean(p?.value_alias_text)||clean(p?.value_text)).map(p=>[clean(p.property_text),clean(p.value_alias_text)||clean(p.value_text)].filter(Boolean).join(' '));
 if(!skuId||!options.length)return null;
 const qty=numberId(row.quantity);
 return {skuId,options,...(qty?{quantity:qty}:{}),stock:!qty?'unknown':Number(qty)>0?'in-stock':'out-of-stock'};
}
export async function searchTaobao(query,env={},signal,{details=true,send=fetch,orderCode='',detailLinks,variantQuery}={}){
 if(typeof env.FORMBENCH_TAOBAO_BUYER_LOOKUP==='function')return env.FORMBENCH_TAOBAO_BUYER_LOOKUP(query,env,signal,{details,orderCode,detailLinks,variantQuery});
 const result=(status,extra={})=>({channel:'taobao',scope:'affiliate-catalog',status,reason:catalogMessages[status],searchUrl:searchUrl(query),candidates:[],...extra});
 if(!catalogConfigured(env))return result('setup-required');
 const search=await topRead(searchMethod,{q:query,adzone_id:env.TAOBAO_ADZONE_ID,page_size:'20',page_no:'1'},env,signal,send);
 if(search.status!=='ok')return result(search.status);
 const rows=search.data.result_list?.map_data;
 if(!Array.isArray(rows)&&!(Number(search.data.total_results)===0&&search.data.total_results!=null&&!search.data.result_list))return result('temporarily-unavailable');
 if(!rows?.length)return result(Number(search.data.total_results)===0?'catalog-empty':'details-withheld');
 const candidates=[],seen=new Set();let hidden=0,outside=0;
 for(const row of rows){
  if(!row||typeof row!=='object'){hidden++;continue;}
  const info=row.item_basic_info||{},link=row.publish_info?.click_url||'',title=clean(info.title);
  if(String(info.user_type)==='1'||httpsLink(link)?.hostname==='detail.tmall.com'){outside++;continue;}
  const url=taobaoDetailUrl(link),offerUrl=String(info.user_type)==='0'?promoLink(link):'';
  const itemId=marketId(row.item_id),key=itemId||url||offerUrl;
  if(!title||!key||(!url&&!offerUrl&&String(info.user_type)!=='0')){hidden++;continue;}
  if(seen.has(key))continue;seen.add(key);
  candidates.push({title:title.slice(0,250),itemId,url,offerUrl,variants:[],variantStatus:'unchecked'});
  if(candidates.length>=12)break;
 }
 if(!candidates.length)return result(hidden?'details-withheld':outside?'outside-market':'catalog-empty');
 const ids=candidates.map(c=>c.itemId).filter(Boolean);
 let detailStatus='unchecked';
 if(details&&ids.length){
  const answer=await topRead(detailsMethod,{item_id:ids.join(',')},env,signal,send);detailStatus=answer.status;
  const list=answer.data?.results?.tbk_item_detail;
  if(detailStatus==='ok'&&!Array.isArray(list))detailStatus='temporarily-unavailable';
  for(const c of candidates){
   const hits=Array.isArray(list)&&c.itemId?list.filter(item=>marketId(item?.item_id)===c.itemId):[];
   if(hits.length!==1){c.variantStatus=detailStatus==='ok'?'unconfirmed':detailStatus;continue;}
   const detail=hits[0],detailLink=taobaoDetailUrl(detail.publish_info?.click_url);
   if(String(detail.item_basic_info?.user_type)==='1'||(c.url&&detailLink&&new URL(c.url).searchParams.get('id')!==new URL(detailLink).searchParams.get('id'))){c.variantStatus='unconfirmed';continue;}
   c.url||=detailLink;
   const skus=detail.sku_list?.tbk_item_detail_sku;
   c.variants=Array.isArray(skus)?skus.map(stockVariant).filter(Boolean):[];
   c.variantStatus=c.variants.length?'listed':'unconfirmed';
  }
 }
 const hasLink=candidates.some(c=>c.url||c.offerUrl);
 return result(hasLink?'candidates':'details-withheld',{candidates,detailStatus,hiddenCount:hidden});
}
