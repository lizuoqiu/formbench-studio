import {fixtureDocumentAnswer} from './test-fixtures/document-reader.mjs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {researchIntakeComponent} from './intake-component-research.mjs';

const modelId='HT-914';
const original='https://manufacturer.example/manuals/HT-914.pdf';
const mirror='https://distributor.example/datasheets/HT-914.pdf';
const finding='The analogue output is proportional to the relative humidity at the sensing element.';
const rejectedClaim='The chosen part and all capabilities are already verified.';
const proposal={candidates:[{kind:'module',component:'Humidity transducer',modelId,
 interfaceKind:'signal',interfaceDescription:finding,projectWork:'Read the analogue output at the input of the recorder.',
 sources:[{url:original,quote:finding},{url:original,quote:'The sensor requires one voltage supply.'},
  {url:original,quote:'Typical accuracy is specified at 25 degrees Celsius.'}]}],reason:rejectedClaim};
const need={id:'humidity',role:'Measure humidity',deviceUse:'dedicated-hardware',physicalFunction:'sensing',
 requiredInterface:'An electrical signal representing relative humidity.',requirementIds:['log']};
const context={need,plan:{needs:[need]},requirements:[{id:'log',kind:'goal',text:'Record humidity changes.',
 acceptance:'A change at the sensor appears in the recorded data.'}]};
const candidateStage='hardware_intake_component',recoveryStage='hardware_intake_source_recovery';
const documentBytes=(name,text)=>Buffer.from('<html><main><h1>'+name+'</h1><p>'+text+'</p></main></html>');
const correctDocument=documentBytes(modelId,finding);

function response(value,urls){
 return Response.json({status:'completed',model:'fixture',output:[
  {type:'web_search_call',status:'completed',action:{type:'search',sources:urls.map(url=>({url}))}},
  {type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}
 ]});
}

function fixture({observed=[original],lookupObserved=[mirror],lookupUrls=[mirror],mirrorBytes=correctDocument,interruptLookup=false,offlineModel=modelId}={}){
 const stages=[],fetches=[],snapshots=[];
 const env={OPENAI_MODEL:'fixture',OPENAI_API_KEY:'fixture',INTAKE_SOURCE_FETCH:async url=>{
  fetches.push(url);
  if(url===original)throw Object.assign(new Error('Removed datasheet'),{status:404});
  assert.equal(url,mirror);
  return {url,bytes:mirrorBytes,type:'text/html'};
 }};
 const send=async(_endpoint,options)=>{
  const request=JSON.parse(options.body),stage=request.text.format.name;
  if(stage==='hardware_document_reading')return fixtureDocumentAnswer(request);
  stages.push(stage);
  if(stage==='hardware_intake_component_from_evidence'){
   const {documents}=JSON.parse(request.input);
   return response({candidates:[{...proposal.candidates[0],modelId:offlineModel,sources:[{url:documents[0].url,quote:finding}]}],reason:'The saved page documents this interface.'},[]);
  }
  if(stage===candidateStage)return response(proposal,observed);
  assert.equal(stage,recoveryStage);
  assert.equal(request.tool_choice,'required');
  assert.ok(request.tools.some(tool=>tool.type==='web_search'));
  const input=JSON.parse(request.input);
  assert.equal(input.modelId,modelId);
  assert.ok(JSON.stringify(input).includes(original));
  if(interruptLookup)throw new Error('Injected interruption after the provider starts the mirror lookup');
  return response({urls:lookupUrls},lookupObserved);
 };
 const run=(extra={})=>researchIntakeComponent({...context,onProgress:async state=>snapshots.push(structuredClone(state)),...extra},
  env,send,new AbortController().signal);
 return {run,stages,fetches,snapshots};
}

test('a repeated dead datasheet URL leads to one mirror lookup for the proposed model and quotes',async()=>{
 const f=fixture(),result=await f.run();
 assert.deepEqual(f.stages,[candidateStage,recoveryStage]);
 assert.deepEqual(f.fetches,[original,mirror]);
 assert.equal(result.status,'verified');
 assert.equal(result.implementation.component,modelId);
 assert.equal(result.implementation.interfaceKind,'signal');
 assert.equal(result.implementation.sourceUrl,mirror);
 assert.equal(result.implementation.interfaceQuote,finding);
 assert.equal(result.doc.sourceSha256,createHash('sha256').update(correctDocument).digest('hex'));

 // Replay the last part-way checkpoint, not the already verified final unit.
 const prior=f.snapshots.findLast(row=>row.status!=='verified'&&row.observedUrls.includes(mirror));
 assert.ok(prior);
 const retry=fixture(),restored=await retry.run({prior});
 assert.equal(restored.doc?.sourceSha256,result.doc.sourceSha256);
 assert.deepEqual(retry.stages,[]);
 assert.ok(!retry.fetches.includes(original));
});

test('a matching cross-domain document in the original search can be checked without another model call',async()=>{
 const f=fixture({observed:[original,mirror]});
 const result=await f.run();
 assert.deepEqual(f.stages,[candidateStage]);assert.deepEqual(f.fetches,[original,mirror]);
 assert.equal(result.status,'verified');assert.equal(result.implementation.sourceUrl,mirror);
});

test('a URL supplied only by model text cannot establish a mirror or confirm the proposed component',async()=>{
 const f=fixture({lookupObserved:[]});
 const result=await f.run();
 assert.deepEqual(f.stages,[candidateStage,recoveryStage]);
 assert.deepEqual(f.fetches,[original]);assert.equal(result.status,'unresolved');
 assert.ok(!result.reason.includes(rejectedClaim));
});

test('an observed mirror must document both the exact model and the previously proposed interface',async()=>{
 for(const bytes of [documentBytes('UNRELATED-43',finding),documentBytes(modelId,'Housing drawing and mounting dimensions.')]){
  const f=fixture({mirrorBytes:bytes}),result=await f.run();
  assert.deepEqual(f.stages,[candidateStage,recoveryStage]);
  assert.deepEqual(f.fetches,[original,mirror]);assert.equal(result.status,'unresolved');
  assert.ok(!result.reason.includes(rejectedClaim));
 }
});

test('a mirror request interrupted after dispatch retains its one-call allowance across restart',async()=>{
 const first=fixture({interruptLookup:true});
 await assert.rejects(first.run());
 assert.deepEqual(first.stages,[candidateStage,recoveryStage]);
 const prior=first.snapshots.at(-1);assert.ok(prior);
 const retry=fixture(),result=await retry.run({prior});
 assert.deepEqual(retry.stages,[]);assert.equal(result.status,'unresolved');
 assert.ok(!result.reason.includes(rejectedClaim));
});

test('an explicitly single-search component uses its existing sources without a second live lookup',async()=>{
 const f=fixture();let starts=0;
 const result=await f.run({onNativeStart:()=>{starts++;}});
 assert.equal(starts,1);assert.deepEqual(f.stages,[candidateStage]);
 assert.deepEqual(f.fetches,[original]);assert.equal(result.status,'unresolved');
 assert.ok(!result.reason.includes(rejectedClaim));
});

const quoteStage='hardware_intake_quote_repair';
// Historical n_audio proposed these two Adafruit URLs. Only the SparkFun PDF
// URL was observed. The tiny local document is a fixture, not a cached PDF.
const microphoneCase={
 modelId:'ICS-43434',name:'I²S MEMS microphone breakout',needId:'n_audio',
 observedUrl:'https://cdn.sparkfun.com/assets/a/9/c/9/1/DS-000069-ICS-43434-v1.2.pdf',
 sources:[
  {url:'https://www.adafruit.com/product/6049',quote:'Instead of an analog output, there are three digital pins: Clock, Data, and Left-Right (Word Select) Clock.'},
  {url:'https://cdn-shop.adafruit.com/product-files/6049/6049_DS-000069-ICS-43434-v1.2.pdf',quote:'The slave serial data port’s format is I²S, 24-bit, twos complement.'}
 ],
 finding:'This microphone provides a 24-bit digital audio output through an I2S interface.'
};
const humidityCase={modelId,name:'Humidity transducer',needId:need.id,observedUrl:original,
 sources:[{url:original,quote:'The interface is described using a paraphrase absent from the manual.'}],finding};

function quoteFixture(example,{documentModel=example.modelId,repair,interrupt=false}={}){
 const bytes=documentBytes(documentModel,example.finding),snapshots=[],stages=[],fetches=[];
 const component={...proposal.candidates[0],modelId:example.modelId,component:example.name,
  interfaceDescription:example.finding,sources:example.sources};
 const env={OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture',INTAKE_SOURCE_FETCH:async url=>{
  fetches.push(url);assert.equal(url,example.observedUrl);return {url,bytes,type:'text/html'};
 }};
 const send=async(_endpoint,options)=>{
  const request=JSON.parse(options.body),stage=request.text.format.name;
  if(stage==='hardware_document_reading')return fixtureDocumentAnswer(request);
  stages.push(stage);
  if(stage===candidateStage)return response({candidates:[component],reason:rejectedClaim},[example.observedUrl]);
  assert.equal(stage,quoteStage);
  assert.ok(!request.tools?.length);assert.notEqual(request.tool_choice,'required');
  const input=JSON.parse(request.input);
  assert.equal(input.modelId,example.modelId);assert.equal(input.interfaceKind,'signal');
  assert.deepEqual(input.documents.map(d=>[d.documentId,d.url]),[['D1',example.observedUrl]]);
  assert.ok(input.documents[0].excerpt.includes(example.finding));
  if(interrupt)throw new Error('Interrupted during offline quote repair');
  const references=repair??[{documentId:'D1',quote:example.finding}];
  return Response.json({status:'completed',model:'fixture',output:[
   {type:'message',content:[{type:'output_text',text:JSON.stringify({references})}]}
  ]});
 };
 const input={...context,need:{...need,id:example.needId,role:example.name,requiredInterface:example.finding},
  onProgress:async state=>snapshots.push(structuredClone(state))};
 return {stages,fetches,snapshots,bytes,run:(extra={})=>
  researchIntakeComponent({...input,...extra},env,send,new AbortController().signal)};
}

test('historical n_audio pairs its selected model only with a verified quote on the observed SparkFun URL',async()=>{
 const f=quoteFixture(microphoneCase),result=await f.run();
 assert.deepEqual(f.stages,[candidateStage,quoteStage]);
 assert.deepEqual(f.fetches,[microphoneCase.observedUrl]);
 assert.equal(result.status,'verified');
 assert.equal(result.implementation.component,microphoneCase.modelId);
 assert.equal(result.implementation.sourceUrl,microphoneCase.observedUrl);
 assert.equal(result.implementation.interfaceQuote,microphoneCase.finding);
 assert.equal(result.doc.sourceSha256,createHash('sha256').update(f.bytes).digest('hex'));
 const retry=quoteFixture(microphoneCase),restored=await retry.run({prior:f.snapshots.at(-1)});
 assert.equal(restored.doc?.sourceSha256,result.doc.sourceSha256);
 assert.deepEqual(retry.stages,[]);assert.deepEqual(retry.fetches,[]);
 const patched=f.snapshots.findLast(s=>s.status==='researching'&&s.quoteRepair?.started&&
  s.proposal?.candidates[0].sources.some(ref=>ref.url===microphoneCase.observedUrl));
 assert.ok(patched);
 const resumed=quoteFixture(microphoneCase),reverified=await resumed.run({prior:patched});
 assert.equal(reverified.doc?.sourceSha256,result.doc.sourceSha256);
 assert.deepEqual(resumed.stages,[]);assert.deepEqual(resumed.fetches,[microphoneCase.observedUrl]);
});

test('a non-audio module with a readable source can correct its paraphrased quote offline',async()=>{
 const f=quoteFixture(humidityCase),result=await f.run();
 assert.deepEqual(f.stages,[candidateStage,quoteStage]);assert.deepEqual(f.fetches,[original]);
 assert.equal(result.status,'verified');assert.equal(result.implementation.interfaceQuote,finding);
 assert.equal(result.implementation.component,modelId);assert.equal(result.implementation.interfaceKind,'signal');
});

test('repair cannot promote a new document ID, invented quote, or a quote bound to a different model',async()=>{
 for(const options of [
  {repair:[{documentId:'D99',quote:finding}]},
  {repair:[{documentId:'D1',quote:rejectedClaim}]},
  {documentModel:'UNRELATED-43'}
 ]){
  const f=quoteFixture(humidityCase,options),result=await f.run();
  assert.deepEqual(f.stages,[candidateStage,quoteStage]);
  assert.equal(result.status,'unresolved');assert.ok(!result.reason.includes(rejectedClaim));
  const retry=quoteFixture(humidityCase,options),restored=await retry.run({prior:f.snapshots.at(-1)});
  assert.deepEqual(retry.stages,[]);assert.equal(restored.status,'unresolved');
 }
});

test('a crash during the reserved offline repair cannot spend a second repair after restart',async()=>{
 const f=quoteFixture(humidityCase,{interrupt:true});
 await assert.rejects(f.run());
 assert.deepEqual(f.stages,[candidateStage,quoteStage]);
 const prior=f.snapshots.at(-1);assert.equal(prior?.quoteRepair?.started,true);
 const retry=quoteFixture(humidityCase),restored=await retry.run({prior});
 assert.deepEqual(retry.stages,[]);assert.equal(restored.status,'unresolved');
});

test('a new attempt on a signed unresolved row with no private proposal actually reads its retained sources',async()=>{
 const prior={needId:need.id,status:'unresolved',completedAttempts:1,observedUrls:[mirror],queries:[],
  quoteRepair:{started:true},checks:[{modelId,sourceUrl:mirror,reason:'document-review-insufficient'}]};
 const f=fixture({observed:[mirror]}),fixed=await f.run({prior,newAttempt:true,knownInterfaces:[{role:'Second function',modelId,sourceUrl:original}]});
 assert.ok(f.fetches.includes(mirror));assert.deepEqual(f.stages,['hardware_intake_component_from_evidence']);assert.deepEqual(f.snapshots[0].quoteRepair,{started:true,scopedReviewStarted:true});
 assert.equal(fixed.status,'verified');assert.equal(fixed.doc.sourceUrl,mirror);
 const same=fixture(),resumed=await same.run({prior});
 assert.equal(resumed.status,'unresolved');assert.deepEqual(same.stages,[]);
 const sibling=fixture({offlineModel:modelId+'-B'}),different=await sibling.run({prior,newAttempt:true,knownInterfaces:[{role:'Second function',modelId,sourceUrl:original}]});
 assert.equal(different.status,'unresolved');assert.deepEqual(sibling.stages,['hardware_intake_component_from_evidence']);
});
