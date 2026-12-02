import test from 'node:test';
import assert from 'node:assert/strict';
import {partIdentity} from '../part-records.js';
import {bindSelectionMembers} from './design-architecture.mjs';
import {prepareBomHandoff,reintroducedPurchaseIssues} from './bom-handoff.mjs';
import {reviewPackages} from './bom-procurement.mjs';
import {sourceParts} from './part-sourcing.mjs';
import {bindRequirements,transferCoverage} from './design-requirements.mjs';
import {transferReferenceKey} from './device-connection.mjs';

const signal=new AbortController().signal;
test('deferring procurement keeps hardware evidence mandatory and ignores stale marketplace receipts',async()=>{
 const s=structuredClone(selection),records=structuredClone(cache);
 const env={FORMBENCH_PROCUREMENT_CHANNEL:'deferred'};
 s.moduleEvidence.sources=s.parts.flatMap((p,i)=>p.kind==='purchase'?[{model:p.model,partIndex:i,status:'verified',
  sourceUrl:'https://manufacturer.example/manual/'+i,sourceSha256:'a'.repeat(64),documentIdentity:{orderCode:'C'+i},
  reading:{decision:'supported',identity:[{text:p.model}],physicalInterface:[{text:'interface'}]}}]:[]);
 let calls=0;
 const forbidden=()=>{calls++;throw Error('Unexpected purchase request')};
 await sourceParts(s.parts,records,env,null,signal,undefined,undefined,{market:'taobao',billSelection:s,lookupMarket:forbidden,research:forbidden});
 const opts={assess:forbidden,checkpoint:{packages:{stock:[{partIndex:0,status:'in-stock'}]}}};
 const {report}=await prepareBomHandoff(s,records,env,null,signal,opts);
 assert.equal(report.cadReadiness,'ready');
 assert.equal(report.procurementReadiness,'deferred');
 assert.deepEqual(report.stock,[]);assert.equal(report.technicalParts.length,3);
 assert.equal(report.physicalVerification,'not-tested');assert.equal(calls,0);
 s.moduleEvidence.sources.pop();delete records[partIdentity(s.parts[2])].sourceUrl;
 const missing=await prepareBomHandoff(s,records,env,null,signal,opts);
 assert.equal(missing.report.cadReadiness,'needs-repair');
});
const parts=[
 {model:'Acme Meter A3',kind:'purchase',role:'internal',placement:'mounted',qty:1},
 {model:'Acme C-11 spare lead',kind:'purchase',role:'external',placement:'loose',qty:1},
 {model:'Acme supply PS4 with fixed lead',kind:'purchase',role:'external',placement:'loose',qty:1},
 {model:'Host computer',kind:'provided',role:'external',placement:'loose',qty:1}];
const architecture=[{subsystem:'meter',members:parts.map((p,i)=>({...p,deviceUse:i===0?'product-core':'support'}))}];
const intake={requirements:[{id:'R1',kind:'goal',text:'Record readings',acceptance:'A reading reaches the host',sourceIds:[]}],routes:[{id:'R'}]};
const selection={parts,architecture,intake,requirementPlan:[{requirementId:'R1',routeIds:['R'],partIndices:[0,1,2,3],disposition:'implements',implementation:'Send readings'}],
 modulePlan:{coreParts:[{partIndex:0}]},moduleEvidence:{sources:[],review:{verdict:'accept',partIndices:[0],requirementChecks:[{requirementId:'R1',verdict:'accept'}]}}};
const cache=Object.fromEntries(parts.filter(p=>p.kind==='purchase').map((p,i)=>{
 const url='https://supplier.example/product/'+i,sha='d'.repeat(64);
 return [partIdentity(p),{productUrl:url,productIdentityCheck:{status:'matched',sourceSha256:sha,documentIdentity:{manufacturer:'Acme',orderCode:['A3','C-11','PS4'][i]}},
 packagingPage:{productUrl:url,sha256:sha,passages:['In stock','Fixed lead supplies the meter input','This configuration is backordered']}}];
}));
const assess=({documents})=>({packages:documents.map(d=>({partIndex:d.owner,availability:d.owner===2?'out-of-stock':'in-stock',
 stockRefs:[d.owner===2?2:0],covers:d.owner===2?[{otherPartIndex:1,unitsPerPackage:1,refs:[1],reason:'The integral lead reaches the only input.'}]:[]}))});
test('sourced bill removes a redundant purchase, keeps identity, revisions and stock separate, and resumes reviews',async()=>{
 const old=structuredClone(selection);old.architecture[0].members[1].model='Acme C-11 cable';old.architecture[0].members[3].model='已有电脑';
 const checkpoint={},options={checkpoint,assess,assessMembers:async t=>({bindings:t.map(x=>({target:x.target,partIndex:3,reason:'Same host'}))})};
 const {selection:s,report}=await prepareBomHandoff(old,cache,{},null,signal,options);
 assert.deepEqual(s.parts.map(p=>p.model),[parts[0].model,parts[2].model,parts[3].model]);assert.deepEqual(s.requirementPlan[0].partIndices,[0,1,2]);
 assert.equal(s.architecture[0].members.length,3);assert.equal(s.architecture[0].members[2].model,parts[3].model);
 assert.equal(report.omitted[0].model,parts[1].model);assert.equal(report.omitted[0].suppliedBy,parts[2].model);
 assert.equal(report.omitted[0].evidence[0].url,cache[partIdentity(parts[2])].productUrl);
 assert.equal(report.cadReadiness,'ready');assert.equal(report.procurementReadiness,'needs-confirmation');assert.equal(report.cadVerification,'not-performed');
 assert.equal(reintroducedPurchaseIssues(old,report).length,1);assert.equal(old.parts.length,4);
 const resumed=await prepareBomHandoff(old,cache,{},null,signal,{checkpoint,assess:assert.fail,assessMembers:assert.fail});
 assert.deepEqual(resumed.selection,s);
});
test('legacy purchase labels with a shared maker and order code bind even while stock is unresolved',async()=>{
 const old=structuredClone(selection);old.architecture[0].members[1].model='Acme C-11 cable';
 const records=structuredClone(cache);records[partIdentity(parts[1])]={sourceUrl:'https://supplier.example/lead',procurement:{status:'buyer-empty'}};
 const review=orderCode=>async ([t])=>({bindings:[{target:t.target,partIndex:1,manufacturer:'Acme',orderCode,reason:'Both reference this supplier and order code.'}]});
 const run=orderCode=>prepareBomHandoff(old,records,{},null,signal,{assess,assessMembers:review(orderCode)});
 assert.equal((await run('C-11')).boundSelection.architecture[0].members[1].model,parts[1].model);
 assert.equal((await run('A3')).boundSelection.architecture[0].members[1].model,'Acme C-11 cable');
});
test('orderable replacement needs a usable connection; a verified fixed lead covers the redundant cable with its own source',async()=>{
 const s=structuredClone(selection),records=structuredClone(cache);
 const supply=s.parts[2];supply.accessorySubstitution={reason:'Correct voltage, output-end geometry was not visible'};
 const url='https://item.taobao.com/item.htm?id=12&skuId=25',manual='https://vendor.example/ps4';
 const record=records[partIdentity(supply)];record.productUrl=url;record.procurement={scope:'buyer-web',offer:{url,skuId:'25',title:'Acme Supply PS4',options:['PS4'],stock:'in-stock',stockText:'有货'}};
 const assess=input=>({packages:input.documents.map(d=>{
  const attached=d.passages.find(x=>x.text.includes('fixed plug reaches the meter'));
  return {partIndex:d.owner,availability:'in-stock',stockRefs:[],fitStatus:d.owner!==2?'regular-item':attached?'compatible':'needs-source',
   fitReason:'Verify the plug and attached lead',printedModel:'PS4',fitRefs:attached?[attached.ref]:[],
   covers:attached?[{otherPartIndex:1,unitsPerPackage:1,refs:[attached.ref],reason:'Direct fixed output covers the only supply path.'}]:[]};
 })});
 const pending=await reviewPackages(s,records,{},null,signal,{assess,findConnection:async()=>null});
 assert.ok(pending.issues.length);assert.equal(pending.connections[0].status,'unconfirmed');assert.equal(pending.removals.length,0);
 const verified=await reviewPackages(s,records,{},null,signal,{assess,findConnection:async()=>({offerUrl:url,skuId:'25',passages:[
  {text:'PS4 fixed plug reaches the meter',sourceUrl:manual,sourceSha256:'9'.repeat(64)}]})});
 assert.equal(verified.issues.length,0);assert.equal(verified.connections[0].status,'verified');
 assert.equal(verified.removals[0].evidence[0].url,manual);assert.equal(verified.stock.find(row=>row.partIndex===2).evidence[0].url,url);
});
test('partially covered quantities stay in the list and a quote from another page cannot authorize a removal',async()=>{
 const s=structuredClone(selection);s.parts[1].qty=2;
 const r=await reviewPackages(s,cache,{},null,signal,{assess});assert.equal(r.removals.length,0);assert.ok(r.issues.length);
 await assert.rejects(reviewPackages(selection,cache,{},null,signal,{assess:input=>{
  const x=assess(input);x.packages.at(-1).covers[0].refs=[20];return x;
 }}),/其他页面/);
});
test('selection row references resolve once including the hardware-use boundary',()=>{
 const raw=[{subsystem:'test',members:[{partIndex:2,deviceUse:'support'}]}];
 assert.equal(bindSelectionMembers(raw,parts).architecture[0].members[0].model,parts[2].model);
 raw[0].members[0].partIndex=40;assert.equal(bindSelectionMembers(raw,parts).issues.length,1);
});
test('alternative proof is invalidated by direction, changed SKU or document revision',()=>{
 const ref={component:'Meter family',sourceUrl:'https://example.org/family',interfaceQuote:'Radio on board'};
 const t={id:'uplink',board:ref.component,terminal:'Host',direction:'board-to-terminal',payload:'readings',requiredCapability:'wireless readings',requirementIds:['R1'],evidence:[ref],wirelessEvidence:[],confirmation:'conditional'};
 const spec=structuredClone(intake);spec.routes[0].routeReview={userOutcome:{requirementIds:['R1']},platformRoles:{transfers:[t]}};
 const actual={partIndex:0,model:parts[0].model,sourceUrl:'https://example.org/A3',sourceSha256:'hash1',interfaceQuote:'Selected model can transmit readings'};
 const e={sources:[{...actual,status:'verified',documentIdentity:{orderCode:'A3'},reading:{decision:'supported',identity:[{sourceUrl:actual.sourceUrl}]}}],
  transferProofs:[{key:transferReferenceKey('R',t,ref),status:'supported',sources:[{...actual,orderCode:'A3'}]}]};
 function covered(){const [b]=bindRequirements(spec,{...selection,selectedParts:parts,moduleEvidence:e},selection);const tr=b.routeAssessments[0].platformRoles.transfers[0];return transferCoverage(b,tr,tr.currentEvidenceIds);}
 assert.ok(covered());t.direction='terminal-to-board';assert.equal(covered(),false);t.direction='board-to-terminal';
 e.sources[0].documentIdentity.orderCode='A3B';assert.equal(covered(),false);e.sources[0].documentIdentity.orderCode='A3';e.sources[0].sourceSha256='hash2';assert.equal(covered(),false);
});

test('software output can be deferred when the same input already has a separately accepted hardware duty',async()=>{
 const s=structuredClone(selection);
 s.intake.requirements.push({...s.intake.requirements[0],id:'R2',text:'Display a category',acceptance:'Host classifies the reading'});
 s.intake.routes[0].capabilityHandoffs=[
  {responsibility:'physical-required',requirementIds:['R1'],hardwareInput:'field strength',expectedOutput:'raw reading'},
  {responsibility:'downstream-software',requirementIds:['R2'],hardwareInput:'raw reading',expectedOutput:'category',acceptance:'classify a known reading'}];
 s.requirementPlan.push({...s.requirementPlan[0],requirementId:'R2',partIndices:[0,3]});
 s.moduleEvidence.review.requirementChecks.push({requirementId:'R2',verdict:'accept'});
 s.moduleEvidence.sources.push({status:'verified',partIndex:0,model:parts[0].model,sourceUrl:'https://supplier.example/A3/adc',interfaceQuote:'Output is proportional to field strength'});
 const bind=()=>bindRequirements(s.intake,{...s,selectedParts:s.parts},s)[1];
 assert.equal(bind().softwareHandoff[0].output,'category');assert.equal(bind().hardwareBoundary,undefined);
 s.moduleEvidence.sources=[];assert.equal(bind().softwareHandoff,undefined);assert.ok(bind().hardwareBoundary);
});
