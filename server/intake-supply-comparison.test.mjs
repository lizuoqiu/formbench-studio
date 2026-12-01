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
test('before detailed selection the real versioned guide is sent to live-search; two-component alternative survives, and discovery does not verify either',async()=>{
 const guide=await intakeGuide();assert.ok(supplySkill(guide).includes('在场同步'));assert.ok(intakePlanSchema([{id:'x'}]).properties.supplyPolicy.enum.includes(supplyPolicy));
 let calls=0;const send=async(_,args)=>{calls++;const b=JSON.parse(args.body);assert.ok(b.instructions.includes(supplySkill(guide)));assert.equal(b.tool_choice,'required');
 return Response.json({status:'completed',model:'offline-test',output:[{type:'web_search_call',status:'completed',action:{type:'search',query:'assemblies',sources:urls.map(url=>({url}))}},{type:'message',content:[{type:'output_text',text:JSON.stringify({approaches:[two,one],unconfirmed:[]})}]}]});};
 const r=await compareSupply({plan,requirements:[],guide},{OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture'},send,new AbortController().signal);
 assert.equal(calls,1);assert.equal(r.skillRevision,guide.skill.revision);assert.equal(r.level,'discovery-only');assert.equal(r.families.length,2);assert.equal(branchRank(r,['away']),0);assert.equal(branchRank(r,['near']),1);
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
