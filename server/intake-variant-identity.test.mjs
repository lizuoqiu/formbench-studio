import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {researchIntakeComponent} from './intake-component-research.mjs';
import {verifyIntakeVariantInterface} from './intake-interface-source.mjs';
import {observedReferenceUrls} from './intake-variant-identity.mjs';

// Two fictitious manufacturers keep all retrieval, identity and interface tests offline.
const motion={
 model:'AX-42-L',base:'AX-42',maker:'Vela Motion',host:'vela.example',
 mapping:'AX-42-L is the factory-assembled version of AX-42 with identical external interfaces.',
 interface:'The position signal is available on the encoder output pins.'
};
const humidity={
 model:'HT-914-K',base:'HT-914',maker:'Nacre Instruments',host:'nacre.example',
 mapping:'HT-914-K is the orderable variant of HT-914 with identical electrical interfaces.',
 interface:'The analogue output is proportional to the measured relative humidity.'
};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function technicalPage(model,maker,passage){
 return Buffer.from('<html><main><h1>'+model+'</h1>'+
  (maker?'<p>Manufacturer: '+maker+'</p>':'')+'<p>'+passage+'</p></main></html>');
}
function fixture(spec=motion,options={}){
 const mappingUrl='https://'+spec.host+'/products/'+spec.model;
 const technicalUrl='https://'+(options.technicalHost??spec.host)+'/manuals/'+spec.base;
 const mappingQuote=options.mappingQuote??spec.mapping;
 const mappingBytes=technicalPage(options.mappingTitle??spec.model,options.mappingMaker??spec.maker,options.mappingBody??mappingQuote);
 const technicalBytes=technicalPage(options.technicalTitle??spec.base,options.technicalMaker??spec.maker,options.technicalBody??spec.interface);
 const documents=new Map([[mappingUrl,mappingBytes],[technicalUrl,technicalBytes]]);
 const part={model:spec.model,sourceUrl:technicalUrl,interfaceQuote:spec.interface,
  identityEvidence:{baseModel:spec.base,sourceUrl:mappingUrl,quote:mappingQuote}};
 const calls=[],assessments=[];
 const fetchSource=async url=>{
  calls.push(url);assert.ok(documents.has(url),'Unexpected source '+url);
  return {url,bytes:documents.get(url),type:'text/html'};
 };
 // Treat the decision like an external assessor's recorded reply. The semantic
 // negatives below specify individual labels rather than reimplementing a parser.
 const assessIdentity=async evidence=>{
  assessments.push(evidence);
  const material=JSON.stringify(evidence);
  for(const anchor of [mappingQuote,spec.interface,mappingUrl,technicalUrl]){
   assert.ok(material.includes(anchor),'Assessor did not receive source evidence: '+anchor);
  }
  const decision=options.assessment??'applies';
  return {decision,scope:decision==='applies'?spec.interface:'',manufacturer:decision==='applies'?spec.maker:''};
 };
 const observed=[...documents.keys()];
 return {part,mappingUrl,technicalUrl,mappingBytes,technicalBytes,calls,assessments,
  run:(input=part,receipts=observed)=>verifyIntakeVariantInterface(input,receipts,{fetchSource,assessIdentity,signal:new AbortController().signal})};
}

test('an exact orderable mapping and base interface on the same manufacturer site identify the selected model',async()=>{
 for(const spec of [motion,humidity]){
  const f=fixture(spec),result=await f.run();
  assert.equal(result.status,'verified',spec.model+' / '+result.reason);
  assert.equal(result.model,spec.model);
  assert.equal(result.sourceUrl,f.technicalUrl);assert.equal(result.sourceSha256,sha(f.technicalBytes));
  assert.equal(result.interfaceQuote,spec.interface);
  const link=result.identityEvidence;
  assert.equal(link.exactModel,spec.model);assert.equal(link.baseModel,spec.base);
  assert.equal(link.sourceUrl,f.mappingUrl);assert.equal(link.sourceSha256,sha(f.mappingBytes));
  assert.equal(link.interfaceQuote,spec.mapping);assert.ok(link.scope);
  assert.equal(f.assessments.length,1);
  assert.deepEqual(new Set(f.calls),new Set([f.mappingUrl,f.technicalUrl]));
 }
});

test('a separate document host can establish an interface with consistent explicit manufacturer evidence',async()=>{
 const f=fixture(humidity,{technicalHost:'component-library.example'}),result=await f.run();
 assert.equal(result.status,'verified',result.reason);assert.equal(result.model,humidity.model);
 assert.equal(result.sourceUrl,f.technicalUrl);assert.equal(f.assessments.length,1);
});

test('an exact same-model technical passage bypasses the orderable-variant assessor',async()=>{
 const f=fixture(motion),result=await f.run({model:motion.base,sourceUrl:f.technicalUrl,interfaceQuote:motion.interface});
 assert.equal(result.status,'verified');assert.equal(result.model,motion.base);assert.equal(f.assessments.length,0);
});

test('nearby model numbers, optional equipment and incompatible alternatives supply no identity mapping',async()=>{
 const claims=[
  [motion.mapping.replace('AX-42-L','AX-42-LX'),'conflict'],
  [motion.mapping.replace('version of AX-42 ','version of AX-420 '),'conflict'],
  ['Compare AX-42-L and AX-42 in the catalogue.','uncertain'],
  ['AX-42-L is compatible with AX-42.','uncertain'],
  ['AX-42-L can be optionally equipped with AX-42.','uncertain'],
  ['AX-42-L contains AX-42.','uncertain'],
  ['AX-42-L is not a variant of AX-42 with identical external interfaces.','conflict'],
  ['AX-42-L is the factory-assembled version of AX-42.','uncertain']
 ];
 for(const [mappingQuote,assessment] of claims){
  const f=fixture(motion,{mappingQuote,assessment}),result=await f.run();
  assert.equal(result.status,'unverified',mappingQuote);
 }
});

test('both quoted passages belong to the document and the exact identified part',async()=>{
 for(const options of [
  {mappingBody:'This order code has no documented base model.'},
  {technicalBody:'Only mounting dimensions are provided.'},
  {technicalTitle:'AX-420'},
  {mappingBody:motion.mapping.replace('version of','</p><p>version of')}
 ]){
  const result=await fixture(motion,options).run();
  assert.equal(result.status,'unverified',JSON.stringify(options));
 }
});

test('a different supplier cannot establish shared manufacturer identity through a matching product code alone',async()=>{
 for(const makers of [
  {mappingMaker:'Vela Motion',technicalMaker:'Aster Components',assessment:'conflict'},
  {mappingMaker:'',technicalMaker:'',assessment:'uncertain'}
 ]){
  const result=await fixture(motion,{...makers,technicalHost:'unrelated-supplier.example'}).run();
  assert.equal(result.status,'unverified',JSON.stringify(makers));
 }
});

test('the mapping and interface each require their own independently observed, single source URL',async()=>{
 const f=fixture();
 for(const receipts of [[f.technicalUrl],[f.mappingUrl],[]]){
  const result=await f.run(f.part,receipts);
  assert.equal(result.status,'unverified');assert.ok(f.calls.every(url=>receipts.includes(url)));
  f.calls.length=0;
 }
 const joined=f.mappingUrl+' '+f.technicalUrl;
 const receiptList=[f.mappingUrl,f.technicalUrl,joined];
 for(const input of [
  {...f.part,identityEvidence:{...f.part.identityEvidence,sourceUrl:joined}},
  {...f.part,sourceUrl:joined}
 ]){
  const result=await f.run(input,receiptList);
  assert.equal(result.status,'unverified');assert.ok(!f.calls.some(url=>url.includes('https://',8)));
  f.calls.length=0;
 }
});

// The order book and the manual are separate publisher pages. The order table
// supplies identity, and a German note is the only statement about applicability.
function bilingualOrderBook(decision='applies'){
 const orderUrl='https://vela.example/products/Order%20book';
 const manualUrl='https://vela.example/manuals/AX%2F42';
 const scopeQuote='Bei allen Varianten der Baureihe AX-42 sind die Leitungen des Gebers am Stecker P3 herausgeführt.';
 const quote='AX-42-L AX-42 Sealed lead';
 const html=body=>Buffer.from('<html><main><header>Vela Motion · Technical publications</header>'+body+'</main></html>');
 const documents=new Map([
  [orderUrl,html('<h1>Order book</h1><table><thead><tr><th>Ordering code</th><th>Base model</th><th>Finish</th></tr></thead>'+
   '<tbody><tr><td>AX-42-L</td><td>AX-42</td><td>Sealed lead</td></tr>'+
   '<tr><td>AX-420-L</td><td>AX-420</td><td>Shielded cable</td></tr></tbody></table>')],
  [manualUrl,html('<h1>AX-42</h1><p>'+scopeQuote+'</p><h2>Wiring</h2><p>'+motion.interface+'</p>')]
 ]);
 const part={model:motion.model,sourceUrl:manualUrl,interfaceKind:'signal',interfaceQuote:motion.interface,
  identityEvidence:{baseModel:motion.base,sourceUrl:orderUrl,quote,scopeSourceUrl:manualUrl,scopeQuote}};
 const assessments=[];
 const options={signal:new AbortController().signal,
  fetchSource:async url=>{assert.ok(documents.has(url));return {url,bytes:documents.get(url),type:'text/html'};},
  assessIdentity:async evidence=>{
   assessments.push(evidence);
   return {decision,scope:'encoder output on P3',manufacturer:'Vela Motion'};
  }};
 return {assessments,orderUrl,manualUrl,scopeQuote,quote,part,documents,fetchSource:options.fetchSource,
  run:(overrides={})=>verifyIntakeVariantInterface({...part,identityEvidence:{...part.identityEvidence,...overrides}},
   new Set(documents.keys()),options)};
}

test('an English ordering-table row and German scope statement can establish the interface without a template sentence',async()=>{
 const f=bilingualOrderBook(),result=await f.run();
 assert.equal(result.status,'verified',result.reason);assert.equal(result.model,motion.model);
 assert.equal(result.identityEvidence.sourceUrl,f.orderUrl);
 assert.equal(result.identityEvidence.interfaceQuote,f.quote);
 assert.equal(result.sourceUrl,f.manualUrl);assert.equal(result.interfaceQuote,motion.interface);
 assert.equal(f.assessments.length,1);
 const evidence=JSON.stringify(f.assessments[0]);
 for(const expected of [f.quote,f.scopeQuote,f.orderUrl,f.manualUrl])assert.ok(evidence.includes(expected),expected);
});

test('a neighboring order code and a reconstruction across neighboring rows cannot bind a variant',async()=>{
 for(const badQuote of [
  'AX-420-L AX-420 Shielded cable',
  'AX-42-L AX-420 Shielded cable',
  'AX-42-L AX-42 Sealed lead AX-420-L AX-420 Shielded cable'
 ]){
  const f=bilingualOrderBook(),result=await f.run({quote:badQuote});
  assert.equal(result.status,'unverified',badQuote);
 }
});

test('separate semantic assessment must confirm applicability even after the row and the scope quote are located',async()=>{
 for(const decision of ['uncertain','conflict']){
  const f=bilingualOrderBook(decision),result=await f.run();
  assert.equal(f.assessments.length,1,decision);
  assert.equal(result.status,'unverified',decision);
 }
 const f=bilingualOrderBook();
 assert.equal((await f.run({scopeQuote:'This assertion never appears in the manufacturer manual.'})).status,'unverified');
 assert.equal((await f.run({scopeSourceUrl:'https://unseen.example/spec'})).status,'unverified');
});

test('legacy encoded semicolon separators split only independently observed URLs, preserving data escapes',()=>{
 const catalog='https://vela.example/docs/Order%20book';
 const manual='https://vela.example/manuals/AX%2F42?page=Signal%20output';
 const joined=catalog+'%20;%20'+manual;
 assert.deepEqual(observedReferenceUrls(joined,new Set([catalog,manual])),[catalog,manual]);
 assert.deepEqual(observedReferenceUrls(joined,new Set([joined,catalog])),[]);
 assert.deepEqual(observedReferenceUrls(catalog,new Set([catalog])),[catalog]);
 assert.deepEqual(observedReferenceUrls(manual,new Set([manual])),[manual]);
});

test('the typed component workflow independently reviews scope and preserves the purchase code, option, purpose and both documents',async()=>{
 const book=bilingualOrderBook();
 const purpose='Read the encoder on P3 to measure the position of the guided carriage.';
 const need={id:'position',role:'Measure carriage position',deviceUse:'dedicated-hardware',physicalFunction:'sensing',
  requiredInterface:'Read the position signal from the external connector.',requirementIds:['observe']};
 const options=[
  {id:'encoder',needIds:[need.id],mechanism:'Read a mounted encoder',useImpact:'Measures carriage travel.'},
  {id:'camera',needIds:[need.id],mechanism:'Track the carriage optically',useImpact:'Requires a clear view.'}
 ];
 const input={need,plan:{routeOptions:options,needs:[need]},requirements:[
  {id:'observe',kind:'goal',text:'Track the position.',acceptance:'The indicated position follows the carriage.'}
 ]};
 const stages=[],optionIds=['encoder'];
 const env={OPENAI_MODEL:'fixture',OPENAI_API_KEY:'fixture',INTAKE_SOURCE_FETCH:book.fetchSource};
 const send=async(_endpoint,settings)=>{
  const request=JSON.parse(settings.body),stage=request.text.format.name,fields=JSON.parse(request.input);
  stages.push(stage);
  let value;
  const output=[];
  if(stage==='hardware_intake_component'){
   assert.equal(request.tool_choice,'required');assert.ok(request.tools.some(tool=>tool.type==='web_search'));
   const shape=request.text.format.schema.properties.candidates.items;
   assert.ok(shape.required.includes('identityEvidence'));
   assert.deepEqual(fields.applicableUses.map(o=>o.id),options.map(o=>o.id));
   output.push({type:'web_search_call',status:'completed',action:{type:'search',sources:[
    {url:book.orderUrl},{url:book.manualUrl}
   ]}});
   value={candidates:[{component:'Cabled encoder',modelId:motion.model,kind:'module',interfaceKind:'signal',
    interfaceDescription:motion.interface,projectWork:purpose,optionIds,sources:[{url:book.manualUrl,quote:motion.interface}],
    identityEvidence:book.part.identityEvidence}],reason:'A manufacturer order row links the cabled product to its series.'};
  }else{
   assert.equal(stage,'hardware_intake_variant_scope');assert.ok(!request.tools?.length);
   assert.equal(fields.exactModel,motion.model);assert.equal(fields.baseModel,motion.base);
   assert.equal(fields.mapping.text,book.quote);assert.equal(fields.scope.text,book.scopeQuote);
   assert.equal(fields.technical.text,motion.interface);assert.equal(fields.requiredInterface,need.requiredInterface);
   value={decision:'applies',scope:'The cabled order code exposes the documented encoder output on P3.',manufacturer:motion.maker};
  }
  output.push({type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]});
  return Response.json({status:'completed',model:'fixture',output});
 };
 const verified=await researchIntakeComponent(input,env,send,new AbortController().signal);
 assert.deepEqual(stages,['hardware_intake_component','hardware_intake_variant_scope']);
 assert.equal(verified.status,'verified');assert.equal(verified.modelId,motion.model);
 assert.equal(verified.implementation.component,motion.model);assert.equal(verified.implementation.projectWork,purpose);
 assert.deepEqual(verified.optionIds,optionIds);assert.deepEqual(verified.missingOptionIds,['camera']);
 assert.deepEqual(new Set(verified.observedUrls),new Set([book.orderUrl,book.manualUrl]));
 assert.equal(verified.doc.sourceUrl,book.manualUrl);
 assert.equal(verified.doc.sourceSha256,sha(book.documents.get(book.manualUrl)));
 const mapping=verified.doc.identityEvidence;
 assert.equal(mapping.sourceUrl,book.orderUrl);assert.equal(mapping.sourceSha256,sha(book.documents.get(book.orderUrl)));
 assert.equal(mapping.baseModel,motion.base);assert.equal(mapping.exactModel,motion.model);
 assert.equal(mapping.scopeEvidence.interfaceQuote,book.scopeQuote);
});
