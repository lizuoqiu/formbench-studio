import test from 'node:test';
import assert from 'node:assert/strict';
import {partIdentity} from '../part-records.js';
import {marketGaps,findMarketAlternatives} from './bom-market-repair.mjs';
import {createBuyerLookup} from './taobao-buyer-web.mjs';
import {readTaobaoPurchase} from './taobao-part-offer.mjs';
import {searchTaobao} from './taobao-catalog.mjs';

const signal=new AbortController().signal;
const board={model:'Acme Board RT4',kind:'purchase',spec:'type A',qty:1},power={name:'电源',purpose:'给控制板供电',model:'Acme Power P2',kind:'purchase',spec:'5 V',qty:2};
const receipt=(status,detailStatus)=>({procurement:{status,detailStatus,reason:'原配置未匹配'}});
const product='https://item.taobao.com/item.htm?id=623&skuId=918';

test('market repair isolates insufficient stock and exhausted searches, keeping gates and user-provided items out of reselection',()=>{
 const other={...power,kind:'provided',model:'Home power'};
 const selection={parts:[board,power,other]};
 const cache={[partIdentity(board)]:receipt('matched','ok'),[partIdentity(power)]:receipt('matched','ok'),[partIdentity(other)]:receipt('buyer-empty')};
 const report={stock:[{model:board.model,status:'in-stock'},{model:power.model,status:'unknown'}]};
 assert.deepEqual(marketGaps(selection,cache,report).map(p=>p.index),[1]);
 for(const status of ['login-required','temporarily-unavailable','verification-required']){
  cache[partIdentity(power)]=receipt('candidates',status);
  assert.deepEqual(marketGaps(selection,cache,report),[]);
 }
 cache[partIdentity(power)]=receipt('buyer-empty');
 assert.deepEqual(marketGaps(selection,cache,report).map(p=>p.index),[1]);
 cache[partIdentity(power)]={procurement:{status:'temporarily-unavailable',attempts:1}};
 assert.deepEqual(marketGaps(selection,cache,report),[]);
 cache[partIdentity(power)].procurement.attempts=4;
 assert.deepEqual(marketGaps(selection,cache,report).map(p=>p.index),[1]);
});

test('a replacement search resumes a transient query and retains only observed item links',async()=>{
 const previous={},queries=[],snapshots=[];let modelCalls=0,tries=0;
 const env={OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture',FORMBENCH_TAOBAO_BUYER_LOOKUP:()=>{}};
 const send=async()=>{modelCalls++;return Response.json({status:'completed',model:'fixture',output:[{type:'message',content:[
  {type:'output_text',text:JSON.stringify({queries:['第一种搜索','第二种搜索']})}]}]});};
 const lookup=async q=>{
  queries.push(q);
  if(q==='第二种搜索'&&tries++===0)return {status:'temporarily-unavailable',candidates:[]};
  return {status:'candidates',candidates:[{title:'电源 EN4',url:product},{title:'站外商品',url:'https://example.test/stock'}]};
 };
 const run=()=>findMarketAlternatives([power],env,send,signal,{previous,save:async()=>snapshots.push(structuredClone(previous)),lookup});
 const first=await run();const next=await run();
 assert.deepEqual(next,first);assert.deepEqual(next[0].candidates,[{title:'电源 EN4',url:product}]);
 assert.equal(modelCalls,1);assert.deepEqual(queries,['第一种搜索','第二种搜索','第二种搜索']);assert.ok(snapshots.length>=3);
});

test('an earlier marketplace link must pass a fresh detail read and independent SKU match',async()=>{
 const visited=[];let reviews=0;
 const buyer=createBuyerLookup({open:async()=>({close:async()=>{}}),read:async(_win,url)=>{
  visited.push(url);
  return {url,title:'Acme Power P2',status:'listed',variant:{skuId:'918',options:['5 V P2'],stock:'in-stock',quantity:3},attempts:1};
 }});
 const env={FORMBENCH_TAOBAO_BUYER_LOOKUP:buyer};
 const out=await readTaobaoPurchase({...power,selectedIdentity:{orderCode:'P2'},marketLinks:[product]},env,null,signal,searchTaobao,async({options})=>{
  reviews++;assert.equal(options[0].quantity,3);return {row:options[0].row,reason:'型号、配置和数量吻合'};
 });
 assert.deepEqual(visited,[product]);assert.equal(reviews,1);assert.equal(out.offer.url,product);assert.equal(out.offer.skuId,'918');
});
