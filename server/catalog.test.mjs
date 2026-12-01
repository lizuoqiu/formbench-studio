import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {catalog} from './catalog.mjs';
import {searchTaobao,searchMethod,detailsMethod,taobaoDetailUrl} from './taobao-catalog.mjs';
import {applyTaobaoPurchase,readTaobaoPurchase} from './taobao-part-offer.mjs';
import {reviewPackages} from './bom-procurement.mjs';
import {partIdentity} from '../part-records.js';

const env={TAOBAO_APP_KEY:'application',TAOBAO_APP_SECRET:'private-fixture',TAOBAO_ADZONE_ID:'891'};
const request=()=>new Request('https://formbench.invalid/api/catalog',{method:'POST',body:JSON.stringify({name:'Adapter',spec:'C-10'})});
const controller=new AbortController().signal;
const success=(method,object)=>Response.json({[method.slice(7).replaceAll('.','_')+'_response']:object});
const list=(...items)=>({total_results:items.length,result_list:{map_data:items}});
const item=(id,url,user_type=0)=>({item_id:id,item_basic_info:{title:'Maker C-10 / C-12',user_type},publish_info:{click_url:url}});
const sku=(sku_id,quantity,label)=>({sku_id,quantity,property_list:{tbk_item_detail_sku_prop:[{property_text:'规格',value_text:label}]}});
const detail=(item_id,...skus)=>({item_id,sku_list:{tbk_item_detail_sku:skus}});
const run=send=>searchTaobao('板 C-10',env,controller,{send});
test('no application or promotion slot asks for setup, without charging a model or treating the part as unavailable',async()=>{
 for(const cfg of [{},{...env,TAOBAO_ADZONE_ID:''},{OPENAI_API_KEY:'unused',OPENAI_MODEL:'unused'}]){
  const result=await(await catalog(request(),cfg,()=>assert.fail('must not search'))).json();
  assert.equal(result.status,'setup-required');assert.deepEqual(result.candidates,[]);assert.equal(new URL(result.searchUrl).hostname,'s.taobao.com');
 }
});
test('TOP signs and posts only to the official gateway. Dynamic item IDs are round-tripped, variants belong only to their own item',async()=>{
 const calls=[];
 const response=await run(async(url,init)=>{
  assert.equal(url,'https://eco.taobao.com/router/rest');const p=init.body;
  assert.equal(p.get('session'),null);assert.equal(p.has('app_secret'),false);
  const msg=[...p.keys()].filter(k=>k!=='sign').sort().map(k=>k+p.get(k)).join('');
  assert.equal(p.get('sign'),createHmac('md5',env.TAOBAO_APP_SECRET).update(msg).digest('hex').toUpperCase());
  const m=p.get('method');calls.push(m);
  if(m===searchMethod){assert.equal(p.get('adzone_id'),'891');assert.equal(p.get('q'),'板 C-10');
   return success(m,list(item('opaque-1','//item.taobao.com/item.htm?id=123&spm=a'),item('opaque-2','//s.click.taobao.com/redirect'),item('foreign','https://detail.tmall.com/item.htm?id=4',1)));
  }
  assert.equal(p.get('item_id'),'opaque-1,opaque-2');
  return success(m,{results:{tbk_item_detail:[detail('unrequested',sku(999,'500','C-99')),detail('opaque-1',sku(21,'0','C-12'),sku(22,'6','C-10'))]}});
 });
 assert.deepEqual(calls,[searchMethod,detailsMethod]);assert.equal(response.status,'candidates');assert.equal(response.candidates.length,2);
 const [a,b]=response.candidates;assert.equal(a.url,'https://item.taobao.com/item.htm?id=123');
 assert.deepEqual(a.variants.map(v=>[v.skuId,v.stock]),[['21','out-of-stock'],['22','in-stock']]);
 assert.equal(b.url,'');assert.equal(b.offerUrl,'https://s.click.taobao.com/redirect');assert.deepEqual(b.variants,[]);
});
test('a successful empty catalog, hidden links, out-of-scope shops, permissions and outages have different outcomes',async()=>{
 for(const [body,status] of [[list(),'catalog-empty'],[list(item('','')),'details-withheld'],[list(item('tm','//detail.tmall.com/item.htm?id=3',1)),'outside-market']]){
  assert.equal((await run(async()=>success(searchMethod,body))).status,status);
 }
 const denied=()=>Response.json({error_response:{code:11,msg:'Insufficient isv permissions'}});
 assert.equal((await run(async()=>denied())).status,'permission-required');
 let calls=0;const recovered=await run(async()=>++calls===1?new Response('',{status:503}):success(searchMethod,list()));
 assert.equal(calls,2);assert.equal(recovered.status,'catalog-empty');
 let attempts=0;assert.equal((await run(async()=>{attempts++;return new Response('网络异常',{status:502});})).status,'temporarily-unavailable');assert.equal(attempts,3);
 const partial=await run(async(_,init)=>init.body.get('method')===detailsMethod?denied():success(searchMethod,list(item('opaque','https://item.taobao.com/item.htm?id=3'))));
 assert.equal(partial.status,'candidates');assert.equal(partial.candidates[0].variantStatus,'permission-required');assert.deepEqual(partial.candidates[0].variants,[]);
});
test('unknown estimates, search results and non-Taobao URLs cannot become a cart item',()=>{
 for(const url of ['https://s.taobao.com/search?q=123','https://other.example/item.htm?id=3','https://item.taobao.com/item.htm?id=3&id=4','https://item.taobao.com/item.htm?id=opaque','https://item.taobao.com/item.htm?id=3&skuId=4&skuId=5'])assert.equal(taobaoDetailUrl(url),'');
});
test('per-part sourcing clears historical seller proof; only a returned, independently chosen SKU can supply BOM quantity',async()=>{
 const part={name:'模块',kind:'purchase',model:'Maker C-10',spec:'C-10',qty:3,selectedIdentity:{manufacturer:'Maker',orderCode:'C-10',productName:'Controller',revision:''}};
 const record={productUrl:'https://old.example/part',productIdentityCheck:{status:'matched'},packagingPage:{passages:['old stock']}};
 const search=async()=>({scope:'affiliate-catalog',status:'candidates',searchUrl:'https://s.taobao.com/search?q=C-10',reason:'请核对规格',
  candidates:[{title:'Maker controller',url:'https://item.taobao.com/item.htm?id=5',variantStatus:'listed',
   variants:[{skuId:'102',options:['型号 C-12'],stock:'in-stock',quantity:'100'},{skuId:'104',options:['型号 C-10'],stock:'in-stock',quantity:'2'}]}]});
 applyTaobaoPurchase(record,await readTaobaoPurchase(part,{},null,controller,search,async()=>({row:0,reason:'bad selection'})),part);
 assert.equal(record.productUrl,'');assert.equal(record.productIdentityCheck.status,'unverified');assert.equal(record.packagingPage,undefined);
 const receipt=await readTaobaoPurchase(part,{},null,controller,search,async({options})=>{assert.equal(options.length,1);return {row:options[0].row,reason:'所选规格含准确订货号'};});
 applyTaobaoPurchase(record,receipt,part);assert.equal(record.productUrl,'https://item.taobao.com/item.htm?id=5&skuId=104');
 const r=await reviewPackages({parts:[part]}, {[partIdentity(part)]:record},{},null,controller,{assess:async()=>({packages:[{partIndex:0,availability:'in-stock',stockRefs:[0],covers:[]}]})});
 assert.equal(r.stock[0].status,'out-of-stock');assert.match(r.stock[0].evidence[0].quote,/库存 2/);
});
