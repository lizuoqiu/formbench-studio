import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyBuyerPage,readBuyerPage,readBuyerVariants} from './taobao-chrome.mjs';
import {createBuyerLookup} from './taobao-buyer-web.mjs';
import {searchTaobao,searchUrl} from './taobao-catalog.mjs';
import {readTaobaoPurchase,applyTaobaoPurchase} from './taobao-part-offer.mjs';
import {reviewPackages} from './bom-procurement.mjs';
import {attachPartSources} from './part-sourcing.mjs';
import {sourcedTaobaoOffer} from '../consumer-service.js';
import {partIdentity} from '../part-records.js';

test('choosing a visible product option accepts only the newly selected SKU and its own stock',async()=>{
 const base='https://item.taobao.com/item.htm?id=12';let selected='B4',stale=false;
 const snapshot=()=>({title:'Acme modules',pageUrl:base+'&skuId='+(selected==='B4'?'17':'92'),panel:true,
  groups:[{options:['B4','B9'],selected:[selected]}],stock:selected==='B4'?'无货':'有货',price:'￥22'});
 const page=classifyBuyerPage(snapshot(),base);
 const window={selectOption:async(url,group,label)=>{assert.equal(url,base);assert.equal(group,0);if(!stale)selected=label;return true;},
  sample:async()=>classifyBuyerPage(snapshot(),base)};
 const run=()=>readBuyerVariants(window,page,'B9',new AbortController().signal,async()=>{});
 assert.deepEqual((await run()).variants.map(v=>[v.skuId,v.stock,v.options]),[['92','in-stock',['B9']]]);
 selected='B4';stale=true;assert.deepEqual((await run()).variants,[]);
});

const search=searchUrl('Acme 参数板'), item='https://item.taobao.com/item.htm?id=12&skuId=34';
const listed={pageUrl:item,title:'参数板 D-8 - 淘宝网',panel:true,groups:[{selected:['带排针 D-8'],options:['带排针 D-8','仅排针']}],price:'￥ 23',stock:'有货'};
const results={pageUrl:search,results:true,links:[{title:'Acme D-8 主板',url:item}]};
const signal=new AbortController().signal;

test('a failed buyer lookup retains the verified manufacturer ordering document without assigning seller stock',()=>{
 const part={model:'Acme RT-7',qty:1},url='https://maker.example/order/RT-7';
 const id={manufacturer:'Acme',orderCode:'RT-7'},hash='a'.repeat(64);
 const record={model:part.model,productUrl:url,productIdentityCheck:{status:'matched',documentIdentity:id,sourceSha256:hash}};
 applyTaobaoPurchase(record,{status:'buyer-empty'},part);
 assert.deepEqual(record.orderingDocument,{url,identity:id,sourceSha256:hash});
 assert.equal(record.productUrl,'');assert.equal(record.productIdentityCheck.status,'unverified');
 assert.equal(record.procurement.offer,undefined);
});

test('network errors reload the same page with backoff; a login gate returns on the first observation',async()=>{
 let reads=0;const visits=[],delays=[];
 const window={visit:async(u,reload)=>visits.push([u,reload]),sample:async()=>++reads<3?{status:'temporarily-unavailable'}:classifyBuyerPage(results,search)};
 const out=await readBuyerPage(window,search,signal,{pause:async ms=>delays.push(ms)});
 assert.deepEqual(visits,[[search,false],[search,true],[search,true]]);assert.deepEqual(delays,[1500,3000]);assert.equal(out.attempts,3);
 assert.equal((await readBuyerPage({...window,sample:async()=>({status:'login-required'})},search,signal,{pause:()=>assert.fail()})).attempts,1);
 assert.equal((await readBuyerPage({...window,sample:async()=>({status:'browser-attention-required'})},search,signal,{pause:()=>assert.fail()})).attempts,1);
 const cancelled=new AbortController();cancelled.abort();
 await assert.rejects(readBuyerPage(window,search,cancelled.signal),{name:'AbortError'});
});

test('rendered variants must have matching item, selected SKU and one selected value in every group',()=>{
 assert.equal(classifyBuyerPage(listed,item).variant.priceText,'￥ 23');
 assert.equal(classifyBuyerPage({...listed,groups:[{options:['A','B'],selected:[]}]},item).status,'unconfirmed');
 assert.equal(classifyBuyerPage({...listed,pageUrl:item.replace('skuId=34','skuId=39')},item).status,'unconfirmed');
 assert.equal(classifyBuyerPage({...listed,pageUrl:item.replace('id=12','id=99')},item).status,'loading');
 assert.equal(classifyBuyerPage({...listed,pageUrl:'https://item.taobao.com/item.htm?id=12'},item).status,'unconfirmed');
 assert.equal(classifyBuyerPage({...results,links:[],message:'没有找到相关宝贝'},search).status,'buyer-empty');
 assert.equal(classifyBuyerPage({...results,links:[],message:'哎呀，网络信号走丢啦~'},search).status,'temporarily-unavailable');
 assert.equal(classifyBuyerPage({...results,message:'网络信号走丢'},search).status,'candidates');
 assert.equal(classifyBuyerPage({...listed,message:'加载失败'},item).status,'listed');
});

test('a logged-in buyer read flows from catalog to independently reviewed BOM, UI and evidence; 有货 covers one unit only',async()=>{
 const observed=[];let closed=0;
 const lookup=createBuyerLookup({open:async()=>({close:async()=>{closed++}}),read:async(_w,url)=>{
  observed.push(url);return {...(url===item?classifyBuyerPage(listed,item):classifyBuyerPage({...results,pageUrl:url},url)),attempts:1};
 }});
 const env={FORMBENCH_TAOBAO_BUYER_LOOKUP:lookup};
 assert.equal((await searchTaobao('Acme D-8',env,signal,{details:false})).scope,'buyer-web');
 const part={model:'Acme D-8',name:'测试模块',kind:'purchase',spec:'带排针',qty:1,selectedIdentity:{manufacturer:'Acme',orderCode:'D-8'}};
 const receipt=await readTaobaoPurchase(part,env,null,signal,undefined,async({options})=>({row:options[0].row,reason:'同一 SKU 的完整订货型号和排针均吻合'}));
 assert.equal(receipt.status,'matched');assert.equal(receipt.offer.url,item);assert.equal(receipt.offer.stockText,'有货');
 assert.equal(observed.length,3);assert.equal(closed,2);
 const record={model:part.model,kind:part.kind};applyTaobaoPurchase(record,receipt,part);
 const cache={[partIdentity(part)]:record};
 const projected=attachPartSources({parts:[part]},cache).parts[0];
 const chosen=sourcedTaobaoOffer(projected);assert.equal(chosen.url,item);assert.equal(chosen.requiresSelection,false);
 assert.match(chosen.selectionNote,/￥ 23.*有货/);
 assert.equal(sourcedTaobaoOffer({...projected,model:'Acme D-9'}),null);
 for(const [qty,status] of [[1,'in-stock'],[2,'unknown']]){
  const packaged=await reviewPackages({parts:[{...part,qty}]},cache,env,null,signal,{assess:async()=>({packages:[{partIndex:0,availability:'in-stock',stockRefs:[],covers:[]}]})});
  assert.equal(packaged.stock[0].status,status);assert.equal(packaged.stock[0].evidence[0].url,item);
 }
});
