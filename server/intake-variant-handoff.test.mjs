import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyIntakeVariantInterface} from './intake-interface-source.mjs';
import {checkRouteImplementations} from './intake-research.mjs';
import {checkModulePlan} from './part-selection.mjs';
import {studyIntake} from './intake-staged.mjs';
import {bindRequirements} from './design-requirements.mjs';
import {routeReview,terminalReview} from './test-fixtures/intake-route-review.mjs';

const base='IO-34',model='IO-34-S',maker='Field Instruments';
const tech='https://field.example/manual/io-34',order='https://field.example/ordering/io-34-s';
const scopeUrl='https://field.example/specifications/io-34-s';
const scopeQuote='IO-34-S retains the serial position output of IO-34 on connector J1.';
const signalQuote='The position signal is transmitted over the wireless BLE characteristic.';
const mapQuote='IO-34-S is the factory-assembled version of IO-34 with identical electrical interfaces.';
function manufacture(title,quote){
 const metadata=title===model?'<script type="application/ld+json">'+JSON.stringify({
  '@context':'https://schema.org','@type':'Product',name:model,brand:{'@type':'Brand',name:maker},mpn:model,description:quote
 })+'</script>':'';
 return Buffer.from('<html>'+metadata+'<main><h1>'+title+'</h1><p>Manufacturer: '+maker+'</p><p>'+quote+'</p></main></html>');
}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const req={id:'position',kind:'goal',text:'记录位置。',sourceIds:['prompt'],acceptance:'终端可以接收位置样本。'};
const assignment={requirementId:req.id,disposition:'implements',routeIds:['wireless'],partIndices:[0],implementation:'Read the position samples.'};
const product={model,kind:'purchase',qty:1,role:'internal',placement:'mounted'};
const item={kind:'module',component:model,interfaceKind:'signal',sourceUrl:tech,interfaceQuote:signalQuote,
 interfaceDescription:'Serial position signal.',projectWork:'Record the samples.'};
const mapping={baseModel:base,sourceUrl:order,quote:mapQuote,scopeSourceUrl:scopeUrl,scopeQuote};
const options={signal:new AbortController().signal};
const scope=product=>({parts:[product],requirementPlan:[assignment],architecture:[{members:[{...product,deviceUse:'product-core'}]}],
 modulePlan:{projectFunction:'Record position.',coreParts:[{partIndex:0,use:'documented-module',sourceUrl:tech,interfaceQuote:signalQuote,projectWork:'Record samples.'}]}});
function pages(){
 const bytes=new Map([[tech,manufacture(base,signalQuote)],[order,manufacture(model,mapQuote)],[scopeUrl,manufacture(model,scopeQuote)]]);
 return {bytes,fetchSource:async url=>({url,bytes:bytes.get(url)})};
}
async function reviewed(resource){
 const observed=new Set(resource.bytes.keys());
 const proof=await verifyIntakeVariantInterface({model,interfaceKind:'signal',sourceUrl:tech,interfaceQuote:signalQuote,identityEvidence:mapping},
  observed,{...options,fetchSource:resource.fetchSource,assessIdentity:async evidence=>{
   assert.equal(evidence.mapping.text,mapQuote);assert.equal(evidence.technical.text,signalQuote);assert.equal(evidence.scope.text,scopeQuote);
   return {decision:'applies',scope:signalQuote,manufacturer:maker};
  }});
 assert.equal(proof.status,'verified',proof.reason);
 const route={id:'wireless',name:'无线位置检测',sources:[{url:tech}],implementation:item,
  comparison:{requirementChecks:[{requirementId:req.id,reason:'Position data is available.'}]}};
 const policy=terminalReview([{direction:'to-terminal',requirementIds:[req.id],board:model,terminal:'记录终端',payload:'位置样本',
  requiredCapability:'支持位置样本格式及速率。',confirmation:'conditional',components:[model],evidenceRefs:['interface-1']}],['实测记录端收到样本。']);
 const review=routeReview(route.id,'技术资料说明该接口。',{platformRoles:policy});
 const cache=new Map([[JSON.stringify([model,tech,signalQuote]),proof]]);
 let modelSeesMapping;
 const checked=await checkRouteImplementations([route],observed,{requirements:[req],outcome:{status:'stated',description:'记录位置样本。'},attempt:1},
  {OPENAI_MODEL:'fixture',OPENAI_API_KEY:'offline'},async(_url,opts)=>{
   const input=JSON.parse(JSON.parse(opts.body).input);
   modelSeesMapping=input.candidates[0].interfaces[0].document.identityEvidence;
   return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({checks:[review]})}]}]});
  },options.signal,cache);
 assert.deepEqual(modelSeesMapping,proof.identityEvidence);
 assert.equal(checked.accepted.length,1,JSON.stringify(checked.rejected));
 return {route:checked.accepted[0],proof};
}

test('route and BOM retain two distinct receipts for the specific signal, including the selected variant in final review',async()=>{
 const resource=pages(),{route,proof}=await reviewed(resource),identity=proof.identityEvidence;
 assert.deepEqual(route.sources.map(s=>s.url),[tech,order,scopeUrl]);
 assert.deepEqual(route.implementationEvidence.identityEvidence,identity);
 assert.deepEqual(route.routeReview.platformRoles.transfers[0].evidence[0].identityEvidence,identity);
 const intake={version:1,requirements:[req],routes:[route]},plan=scope(product);
 const result=await checkModulePlan(plan,{intake},new Set([tech]),{...options,fetchSource:resource.fetchSource});
 assert.deepEqual(result.issues,[]);
 const [source]=result.sources;
 assert.equal(source.model,model);assert.equal(source.sourceSha256,hash(resource.bytes.get(tech)));
 assert.deepEqual(source.identityEvidence,identity);assert.equal(source.identityEvidence.sourceSha256,hash(resource.bytes.get(order)));
 assert.equal(source.identityEvidence.scopeEvidence.sourceSha256,hash(resource.bytes.get(scopeUrl)));
 const bindings=bindRequirements(intake,{requirementPlan:plan.requirementPlan,selectedParts:[product],moduleEvidence:{sources:result.sources}},plan);
 assert.deepEqual(bindings[0].availableEvidence.find(e=>e.scope==='documented-interface').detail.identityEvidence,identity);
 assert.ok(!bindings[0].availableEvidence.some(e=>e.scope==='identified-product'),'interface receipts do not represent a matched product listing');
 const changed=structuredClone(source);
 changed.identityEvidence.scopeEvidence.sourceSha256='0'.repeat(64);
 const [newer]=bindRequirements(intake,{requirementPlan:plan.requirementPlan,selectedParts:[product],moduleEvidence:{sources:[changed]}},plan);
 assert.deepEqual(newer.routeAssessments[0].platformRoles.transfers[0].currentEvidenceIds,[],
  'an earlier scope cannot override a changed applicability document on the final BOM');

});

test('a fully qualified ordered BOM name only uses the signed exact code when the ordering page confirms its stated fields',async()=>{
 const resource=pages(),{route}=await reviewed(resource),intake={version:1,requirements:[req],routes:[route]};
 const actual={...product,model:maker+' '+model,orderIdentity:{manufacturer:maker,orderCode:model,productName:model,revision:''}};
 const plan=scope(actual),cfg={...options,fetchSource:resource.fetchSource};
 const accepted=await checkModulePlan(plan,{intake},[tech],cfg);
 assert.deepEqual(accepted.issues,[]);assert.equal(accepted.sources[0].model,actual.model);
 const [bound]=bindRequirements(intake,{requirementPlan:plan.requirementPlan,selectedParts:[actual],moduleEvidence:{sources:accepted.sources}},plan);
 const [transfer]=bound.routeAssessments[0].platformRoles.transfers;
 assert.deepEqual(transfer.currentEvidenceIds,['interface:0']);
 const unrelated=scope({...actual,orderIdentity:{...actual.orderIdentity,revision:'V9.4'}});
 assert.ok((await checkModulePlan(unrelated,{intake},[tech],cfg)).issues.length);
});

test('a substitute, unselected route, different technical claim or changed ordering terms cannot borrow the original variant receipt',async()=>{
 const resource=pages(),{route}=await reviewed(resource),ctx={intake:{requirements:[req],routes:[route]}};
 const cfg={...options,fetchSource:resource.fetchSource};
 for(const changed of ['substitute','other-route','new-quote','order-terms']){
  const proposal=scope({...product,...(changed==='substitute'?{model:'IO-34-M'}:{})});
  if(changed==='other-route')proposal.requirementPlan=[{...assignment,routeIds:['other']}];
  if(changed==='new-quote')proposal.modulePlan.coreParts[0].interfaceQuote='The interface supports a measurement at ten kilohertz.';
  if(changed==='order-terms')resource.bytes.set(order,manufacture(model,'IO-34-S is an optional enclosure purchased separately from IO-34.'));
  const result=await checkModulePlan(proposal,ctx,new Set([tech]),cfg);
  assert.ok(result.issues.length,changed);assert.deepEqual(result.sources,[],changed);
 }
});

test('one ordered module can prove two physical duties from separate manuals; an unverified duty stays open and verified ones are reused',async()=>{
 const second='https://field.example/radio',secondQuote='The fitted radio transmits data packets.';
 const radio={...item,sourceUrl:second,interfaceQuote:secondQuote,interfaceDescription:'A board program can send packets over the radio.'};
 const route={id:'wireless',implementation:item,additionalInterfaces:[radio],implementationEvidence:{
  status:'project-hardware',sourceUrl:tech,sourceSha256:'a'.repeat(64),interfaceQuote:signalQuote,
  additionalInterfaces:[{sourceUrl:second,sourceSha256:'b'.repeat(64),interfaceQuote:secondQuote}]}};
 const plan=scope({...product,model:maker+' '+model+' (with headers), code G2',orderIdentity:{manufacturer:maker,orderCode:'G2',productName:model+' (with headers)'}});
 plan.modulePlan.coreParts[0].orderSourceUrl=order;
 const ctx={intake:{routes:[route],requirements:[req]}},calls=[],verifiedSources=new Map();let radioOK=false;
 const readDocument=async (claim,observed)=>{
  assert.ok(observed.has(claim.sourceUrl));assert.equal(claim.orderSourceUrl,order);assert.equal(claim.orderIdentity.orderCode,'G2');
  calls.push([claim.sourceUrl,claim.requiredInterface]);
  return claim.sourceUrl===second&&!radioOK?{status:'unverified',reason:'document-review-insufficient',detail:'No documented transmitter.'}:
   {status:'verified',sourceUrl:claim.sourceUrl,model:claim.model};
 };
 const run=()=>checkModulePlan(plan,ctx,new Set([tech,order]),{...options,readDocument,verifiedSources});
 const first=await run();assert.equal(first.issues.length,1);assert.match(first.issues[0],/No documented transmitter/);
 assert.deepEqual(first.sources.map(s=>s.sourceUrl),[tech]);
 radioOK=true;const fixed=await run();assert.deepEqual(fixed.issues,[]);
 assert.deepEqual(fixed.sources.map(s=>[s.partIndex,s.sourceUrl]),[[0,tech],[0,second]]);
 assert.deepEqual(calls,[[tech,item.interfaceDescription],[second,radio.interfaceDescription],[second,radio.interfaceDescription]]);
});

test('the signed retry snapshot retains the ordering cross-reference even when unrelated search URLs would exceed the visible limit',async()=>{
 const resource=pages(),{proof}=await reviewed(resource);
 const need={id:'measure',role:'位置采集',requiredInterface:'位置采样输出。',requirementIds:[req.id],necessity:'缺少原始位置就不能记录。',
  simplerAlternative:'现有终端只负责显示。',deviceUse:'dedicated-hardware',physicalFunction:'sensing',existingModel:'',existingSourceIds:[]};
 const plan={status:'research',baseline:'通过独立模块获取位置信号。',needs:[need],routeOptions:[],moduleSeparations:[],note:'',
  withoutNewHardware:{plan:'终端显示已有记录。',physicalSource:'missing',physicalGapIds:[req.id],reason:'没有位置来源。'},
  assessment:[{requirementId:req.id,baselineContribution:'取得位置读数。',needIds:[need.id]}]};
 const unrelated=Array.from({length:90},(_,i)=>'https://field.example/note/'+i);
 const unit={need,needId:need.id,status:'verified',component:model,modelId:model,implementation:item,doc:proof,observedUrls:[...unrelated,tech,order,scopeUrl]};
 const context={ctx:{history:[],prompt:req.text},requirements:[req],outcome:{status:'stated',description:req.text},guide:{text:'fixture'}};
 const snapshot=await studyIntake(context,{OPENAI_MODEL:'fixture',OPENAI_API_KEY:'offline'},()=>assert.fail('no additional provider calls expected'),options.signal,
  {plan,units:{[need.id]:unit},observationReview:{evidenceVersion:2},candidate:{status:'unresolved',note:'装配方案待核对。'}});
 const [saved]=snapshot.componentResearch.units;
 assert.equal(saved.doc.sourceSha256,proof.sourceSha256);assert.deepEqual(saved.doc.identityEvidence,proof.identityEvidence);
 assert.deepEqual(saved.sources.map(row=>row.url),[tech,order,scopeUrl]);
 assert.deepEqual(saved.observedUrls.slice(0,3),[tech,order,scopeUrl]);assert.equal(saved.observedUrls.length,80);
});
