import test from 'node:test';
import assert from 'node:assert/strict';
import {intakeGuide} from './modeling-guide.mjs';
import {branchRank,catalogResult,compareSupply,supplyPolicy,supplySkill} from './intake-supply-comparison.mjs';
import {intakePlanSchema} from './intake-baseline-plan.mjs';
const urls=['https://maker.example/direct','https://maker.example/board','https://maker.example/sensor'];
const opts=[{id:'near',mechanism:'本地接收'},{id:'away',mechanism:'远程接收'}],plan={needs:[],routeOptions:opts};
const part=(id,i)=>({manufacturer:'Acme',modelId:id,orderCode:'',sourceUrl:urls[i],role:'source or transport'});
const row=(layout,optionIds,parts)=>({layout,optionIds,parts,mechanism:'a documented route',advantage:'no soldering',drawback:'requires a receiver',whyRankedHere:'simpler setup'});
const one=row('one-module',['near'],[part('D1',0)]),two=row('board-accessory',['away'],[part('B2',1),part('S3',2)]);
test('comparison ranks only actual Taobao leads, without running an open web search',async()=>{
 const guide=await intakeGuide();assert.ok(supplySkill(guide).includes('在场同步'));assert.ok(intakePlanSchema([{id:'x'}]).properties.supplyPolicy.enum.includes(supplyPolicy));
 const listingUrls=['1','2','3'].map(id=>'https://item.taobao.com/item.htm?id='+id);
 const asListing=a=>({...a,parts:a.parts.map(p=>({...p,sourceUrl:listingUrls[urls.indexOf(p.sourceUrl)]}))});
 let calls=0,lookups=0;const send=async(_,args)=>{calls++;const b=JSON.parse(args.body);assert.ok(b.instructions.includes(supplySkill(guide)));assert.equal(b.tools,undefined);
 const value=calls===1?{queries:['控制板模块']}:{approaches:[asListing(two),asListing(one),one],unconfirmed:[]};
 return Response.json({status:'completed',model:'offline-test',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});};
 const env={OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture',TAOBAO_APP_KEY:'app',TAOBAO_APP_SECRET:'secret',TAOBAO_ADZONE_ID:'11'};
 const r=await compareSupply({plan,requirements:[],guide},env,send,new AbortController().signal,async q=>{
  lookups++;return {status:'candidates',searchUrl:'https://s.taobao.com/search?q='+q,candidates:listingUrls.map((url,i)=>({url,title:'Plan '+i}))};
 });
 assert.equal(lookups,1);assert.equal(calls,2);assert.equal(r.skillRevision,guide.skill.revision);assert.equal(r.level,'discovery-only');assert.equal(r.families.length,2);assert.equal(r.approaches.length,2);assert.equal(branchRank(r,['away']),0);assert.equal(branchRank(r,['near']),1);
});
test('checkpointed buyer searches retain observed listings and re-read only an interrupted query',async()=>{
 const guide=await intakeGuide(),terms=['板卡','外设'],visited=[],prompts=[];
 const urls=terms.map((_,i)=>'https://item.taobao.com/item.htm?id='+String(i+20));
 let draft,online=false;
 const buyerLookup=async query=>{
  visited.push(query);
  if(query===terms[1]&&!online)return {status:'temporarily-unavailable',attempts:4,candidates:[]};
  return {status:'candidates',attempts:1,candidates:[{title:query,url:urls[terms.indexOf(query)]}]};
 };
 const env={FORMBENCH_TAOBAO_BUYER_LOOKUP:buyerLookup,OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture'};
 const send=async(_,args)=>{
  const body=JSON.parse(args.body),prompt=JSON.parse(body.input);prompts.push(prompt);
  const value=prompt.listings?{approaches:[],unconfirmed:[]}:{queries:terms};
  return Response.json({status:'completed',model:'fixture',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 };
 const onProgress=saved=>{draft=structuredClone(saved)};
 const before=await compareSupply({plan,requirements:[],guide,onProgress},env,send,new AbortController().signal);
 assert.deepEqual(visited,terms);assert.deepEqual(draft.queries,terms);assert.deepEqual(Object.keys(draft.hits),[terms[0]]);
 assert.match(before.unconfirmed.join(' '),/外设/);
 assert.equal(prompts.at(-1).unavailableSearches[0].attempts,4);
 online=true;
 await compareSupply({plan,requirements:[],guide,onProgress,previous:draft},env,send,new AbortController().signal);
 assert.deepEqual(visited,[...terms,terms[1]]);assert.equal(prompts.length,3);
 assert.deepEqual(prompts.at(-1).listings.map(row=>row.sourceUrl),urls);
 assert.deepEqual(prompts.at(-1).unavailableSearches,[]);
});
test('switching SKUs is not multiple architectures; incomplete pair and unknown URL cannot enter even shortlist; missing option is retained as unconfirmed',()=>{
 const r=catalogResult({approaches:[one,{...one,parts:[part('Other',0)]},two,{...two,parts:[part('B2',1),part('B2',1)]}],unconfirmed:[]},urls.slice(0,2),[],plan,'v');
 assert.equal(r.approaches.length,2);assert.equal(r.families.length,1);assert.deepEqual(r.families[0].approachIndexes,[0,1]);assert.match(r.unconfirmed.join('/'),/远程接收/);
});

test('a catalog lead retains combined observed references, but cannot smuggle an unobserved one alongside an observed page',()=>{
 const proposal=sourceUrl=>({...one,parts:[{...one.parts[0],sourceUrl}]});
 const r=catalogResult({approaches:[proposal(urls[0]+' ; '+urls[1]),proposal(urls[0]+' ; https://other.example/missing')]},urls,[],plan,'v');
 assert.equal(r.approaches.length,1);
 assert.equal(r.approaches[0].parts[0].sourceUrl,urls[0]);
 assert.deepEqual(r.sourceUrls,[urls[0],urls[1]]);
 assert.equal(r.level,'discovery-only');
});

test('software work does not discard a programmable module; a packaged consumer terminal is kept as a reference unless already confirmed as the target hardware',()=>{
 const dev={...one,productForm:'development-module',softwareWork:'Write transfer firmware',hardwareToCheck:'Measure data rate'};
 const terminal={...one,productForm:'finished-terminal',parts:[part('Consumer D3',0)]};
 const r=catalogResult({approaches:[terminal,dev,two],unconfirmed:[]},urls,[],plan,'v');
 assert.equal(r.approaches.length,2);assert.equal(r.referenceProducts[0].parts[0].modelId,'Consumer D3');assert.equal(r.approaches[0].softwareWork,dev.softwareWork);
 assert.equal(r.approaches[0].hardwareToCheck,dev.hardwareToCheck);assert.equal(r.level,'discovery-only');
 const reused=catalogResult({approaches:[terminal]},urls,[],{...plan,needs:[{deviceUse:'existing-dedicated',existingModel:'Consumer D3'}]},'v');
 assert.equal(reused.referenceProducts.length,0);assert.equal(reused.approaches[0].parts[0].modelId,'Consumer D3');
});
