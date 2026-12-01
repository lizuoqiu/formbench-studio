import {fixtureDocumentAnswer} from './test-fixtures/document-reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {researchIntakeComponent} from './intake-component-research.mjs';

const requirements=[
 {id:'open',kind:'goal',text:'Detect when the drawer opens.',acceptance:'Read one transition on opening.',sourceIds:['prompt']},
 {id:'alert',kind:'goal',text:'Indicate the open state physically.',acceptance:'Show a visible indication.',sourceIds:['prompt']}
];
const sensing={id:'drawer-switch',role:'Drawer opening detection',requiredInterface:'A contact output that changes with travel.',requirementIds:['open']};
const indicating={id:'indicator',role:'Visible output',requiredInterface:'A visible indicator switched by a discrete drive signal.',requirementIds:['alert']};
const quote='The normally open contact closes when the spring lever is depressed.';
const first='https://manufacturer.example/manual/lever-overview',actual='https://manufacturer.example/manual/LV-27';
const fabricated='https://manufacturer.example/manual/unobserved';
const modelId='LV-27',query='lever switch dry contact mechanical travel';
const candidate={kind:'module',component:'Lever limit switch',modelId,interfaceKind:'signal',interfaceDescription:quote,
 projectWork:'Mount the switch to the drawer and read its transitions.',sources:[{url:actual,quote}]};
const fixturePage=(heading,body)=>Buffer.from('<html><main><h1>'+heading+'</h1><p>'+body+'</p></main></html>');
const goodPage=fixturePage(modelId,quote);
const web=(urls,q=query)=>({type:'web_search_call',status:'completed',action:{type:'search',queries:[q],sources:urls.map(url=>({url}))}});
function response(value,searches,annotations=[]){
 return Response.json({status:'completed',model:'offline-fixture-model',output:[...searches,
   {type:'message',content:[{type:'output_text',text:JSON.stringify(value),annotations}]}]});
}
function harness(body,documents,inspect=()=>{}){
 const calls=[],fetches=[];
 const env={OPENAI_MODEL:'offline-fixture-model',OPENAI_API_KEY:'offline-only',INTAKE_SOURCE_FETCH:async url=>{
   fetches.push(url);assert.ok(Object.hasOwn(documents,url),'Unexpected document request: '+url);
   const bytes=documents[url];return {url,bytes,contentType:'text/html'};
 }};
 const send=async(_endpoint,options)=>{
   const request=JSON.parse(options.body);if(request.text.format.name==='hardware_document_reading')return fixtureDocumentAnswer(request);calls.push(request);
   assert.equal(request.text.format.name,'hardware_intake_component');
   assert.equal(request.text.format.strict,true);assert.equal(request.tool_choice,'required');
   assert.ok(request.tools.some(tool=>tool.type==='web_search'));
   assert.ok(request.include.includes('web_search_call.action.sources'));
   inspect(request);
   return body();
 };
 return {calls,fetches,run:(ctx)=>researchIntakeComponent(ctx,env,send,new AbortController().signal)};
}

const plan={id:'drawer-feedback',name:'Drawer status feedback',needs:[sensing,indicating]};

test('one component search checks a backup manufacturer document from the same search and preserves its exact model and hash',async()=>{
 const choice={...candidate,sources:[{url:first,quote},{url:actual,quote}]};
 const h=harness(()=>response({candidates:[choice],reason:'Supplier lever switch with a documented contact.'},[web([first,actual])]),
  {[first]:fixturePage(modelId,'Drawing shows the enclosure dimensions only.'),[actual]:goodPage});
 const selected=await h.run({need:sensing,requirements,plan});
 assert.equal(h.calls.length,1);
 assert.ok(h.fetches.includes(first));assert.ok(h.fetches.includes(actual));assert.ok(h.fetches.indexOf(first)<h.fetches.indexOf(actual));
 assert.equal(selected.needId,sensing.id);assert.equal(selected.status,'verified');
 assert.equal(selected.component,candidate.component);assert.equal(selected.modelId,modelId);
 assert.notEqual(selected.component,selected.modelId);
 assert.equal(selected.sourceUrl,actual);assert.equal(selected.interfaceQuote,quote);
 assert.equal(selected.doc.sourceSha256,createHash('sha256').update(goodPage).digest('hex'));
 assert.deepEqual(selected.queries,[query]);assert.deepEqual(new Set(selected.observedUrls),new Set([first,actual]));
 assert.ok(selected.checks.some(c=>c.sourceUrl===first&&c.status==='unverified'));
 assert.ok(selected.checks.some(c=>c.sourceUrl===actual&&c.status==='verified'));
});

test('text citations, failed web searches and URLs available only to a different need cannot verify a candidate',async()=>{
 const bad={...candidate,sources:[{url:fabricated,quote}]};
 const native=[web([actual]),{...web([fabricated]),status:'failed'}];
 const h=harness(()=>response({candidates:[bad],reason:'Proposed unobserved PDF.'},native,[{type:'url_citation',url:fabricated}]),{[actual]:Buffer.alloc(0)});
 const selected=await h.run({need:sensing,requirements,plan,prior:{needId:indicating.id,proposal:{candidates:[bad],reason:'different need'},
  observedUrls:[fabricated],queries:['other need lookup']}});
 assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[actual]);
 assert.notEqual(selected.status,'verified');assert.ok(!selected.observedUrls.includes(fabricated));
});

test('a real quotation headed by a different model does not certify the first candidate; a verified alternate model can win the same search',async()=>{
 const wrong={...candidate,modelId:'LV-27X',sources:[{url:first,quote}]};
 const h=harness(()=>response({candidates:[wrong,candidate],reason:'Compare two switch models.'},[web([first,actual])]),
  {[first]:fixturePage('UNRELATED-45',quote),[actual]:goodPage});
 const selected=await h.run({need:sensing,requirements,plan});
 assert.equal(h.calls.length,1);assert.ok(h.fetches.includes(first));assert.ok(h.fetches.includes(actual));
 assert.equal(selected.status,'verified');assert.equal(selected.modelId,modelId);assert.equal(selected.sourceUrl,actual);
 assert.ok(selected.checks.some(c=>c.sourceUrl===first&&c.status==='unverified'));
});

test('each need issues one independent native search without product labels from sibling needs',async()=>{
 const actuatorModel='PIX-02',actuatorURL='https://manufacturer.example/manual/PIX-02';
 const actuatorQuote='Apply the enable input to switch the remote status light on.';
 const actuator={...candidate,kind:'module',component:'Remote indicator',modelId:actuatorModel,interfaceKind:'command',
  interfaceDescription:actuatorQuote,projectWork:'Turn on the indicator for a recorded transition.',sources:[{url:actuatorURL,quote:actuatorQuote}]};
 const contexts=[[sensing,candidate,actual,goodPage,indicating,actuator],[indicating,actuator,actuatorURL,fixturePage(actuatorModel,actuatorQuote),sensing,candidate]];
 for(const [need,choice,source,bytes,sibling,otherChoice] of contexts){
  const unrelated={...sibling,role:sibling.role+' '+otherChoice.modelId};
  const h=harness(()=>response({candidates:[choice],reason:'Documented candidate for this need.'},[web([source],need.role)]),
    {[source]:bytes},request=>{
     const text=JSON.stringify(request.input);assert.ok(text.includes(need.requiredInterface));
     assert.ok(!text.includes(otherChoice.modelId),'a sibling product cannot seed this search');
     assert.ok(!text.includes(sibling.requiredInterface),'the call must address one component need');
    });
  const result=await h.run({need,requirements,plan:{...plan,needs:[need,unrelated]},prior:undefined});
  assert.equal(result.status,'verified');assert.equal(result.modelId,choice.modelId);assert.equal(h.calls.length,1);
 }
});

test('resuming a saved proposal for the same need reads the observed source bytes before verification without purchasing another search',async()=>{
 const value={candidates:[candidate],reason:'Check the manufacturer contact documentation.'};
 const checkpoints=[];
 const first=harness(()=>response(value,[web([actual])]),{[actual]:goodPage});
 const base={need:sensing,requirements,plan};
 assert.equal((await first.run({...base,onProgress:async partial=>{checkpoints.push(structuredClone(partial));}})).status,'verified');
 const saved=checkpoints.find(row=>row.needId===sensing.id&&row.proposal&&row.observedUrls?.includes(actual)&&row.status!=='verified');
 assert.ok(saved,'persist native observation and proposal before checking the document');
 const resumed=harness(()=>assert.fail('resume must not call the model again'),{[actual]:goodPage});
 const result=await resumed.run({...base,prior:saved});
 assert.equal(resumed.calls.length,0);assert.ok(resumed.fetches.includes(actual));
 assert.equal(result.status,'verified');assert.equal(result.doc.sourceSha256,createHash('sha256').update(goodPage).digest('hex'));
});

test('a saved self-mapping can verify the same exact part from its interface manual without a fresh model call',async()=>{
 const redundant={baseModel:modelId,sourceUrl:first,quote:'This is a package ordering row.'};
 const prior={needId:sensing.id,status:'researching',observedUrls:[actual,first],queries:[query],checks:[],
  proposal:{candidates:[{...candidate,identityEvidence:redundant}],reason:'Supplier part and manual.'}};
 const h=harness(()=>assert.fail('no new model call'),{[actual]:goodPage});
 const result=await h.run({need:sensing,requirements,plan,prior,evidenceOnly:true});
 assert.equal(result.status,'verified');assert.deepEqual(h.fetches,[actual]);assert.equal(h.calls.length,0);
 assert.equal(result.proposal.candidates[0].identityEvidence,null);assert.deepEqual(prior.proposal.candidates[0].identityEvidence,redundant);
 assert.equal(result.modelId,modelId);assert.equal(result.doc.identityEvidence,undefined);
 assert.equal(result.doc.sourceSha256,createHash('sha256').update(goodPage).digest('hex'));
});

test('a native source checkpoint preceding the proposal recovers from the manufacturer excerpt without issuing a new web search',async()=>{
 const prior={needId:sensing.id,status:'researching',observedUrls:[actual],queries:[query],checks:[]};
 let modelCalls=0,downloads=0;
 const env={OPENAI_MODEL:'offline-fixture-model',OPENAI_API_KEY:'offline-only',INTAKE_SOURCE_FETCH:async url=>{
  assert.equal(url,actual);downloads++;return {url,bytes:goodPage};
 }};
 const send=async(_endpoint,options)=>{
  modelCalls++;const request=JSON.parse(options.body);
  assert.equal(request.text.format.name,'hardware_intake_component_from_evidence');
  assert.ok(!request.tools?.some(t=>t.type==='web_search'));
  const {documents}=JSON.parse(request.input);assert.equal(documents.length,1);
  assert.equal(documents[0].url,actual);assert.ok(documents[0].excerpt.includes(quote));
  return response({candidates:[candidate],reason:'Recovered from the manufacturer excerpt.'},[]);
 };
 const result=await researchIntakeComponent({need:sensing,requirements,plan,prior,evidenceOnly:true},env,send,new AbortController().signal);
 assert.equal(result.status,'verified');assert.equal(result.modelId,modelId);
 assert.equal(result.doc.sourceSha256,createHash('sha256').update(goodPage).digest('hex'));
 assert.equal(modelCalls,1);assert.equal(downloads,1);
});

const inputNeed={id:'event-input',role:'Trigger a discrete user input',requiredInterface:'Report a user interaction event.',requirementIds:['press']};
const optionRequirements=[{id:'press',kind:'goal',text:'Trigger the indicator near the work surface.',acceptance:'The input produces a discrete event.',sourceIds:['prompt']}];
const choiceContext={need:inputNeed,requirements:optionRequirements,plan:{id:'indicate',routeOptions:[
 {id:'tap',mechanism:'Switch contact closes when tapped.',useImpact:'Requires contact with the surface.',needIds:[inputNeed.id]},
 {id:'reach',mechanism:'Proximity sensor reacts to an approaching hand.',useImpact:'Works before the hand touches the surface.',needIds:[inputNeed.id]}
]}};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

test('one component search keeps a separately verified implementation per physical option and skips a redundant SKU for a covered option',async()=>{
 const tap={...candidate,optionIds:['tap']},redundantUrl='https://manufacturer.example/manual/SW-19';
 const redundant={...tap,modelId:'SW-19',sources:[{url:redundantUrl,quote}]};
 const remote='https://manufacturer.example/manual/PR-81';
 const approachQuote='The proximity output changes from low to high when a hand enters the detection field.';
 const reach={...candidate,component:'Optical proximity module',modelId:'PR-81',interfaceDescription:approachQuote,optionIds:['reach'],
  projectWork:'Read its digital edge as the user input.',sources:[{url:remote,quote:approachQuote}]};
 const reachPage=fixturePage(reach.modelId,approachQuote);
 const h=harness(()=>response({candidates:[tap,redundant,reach],reason:'Separate contact and contactless options.'},[web([actual,redundantUrl,remote])]),
  {[actual]:goodPage,[redundantUrl]:fixturePage(redundant.modelId,quote),[remote]:reachPage},request=>{
   const prompt=JSON.stringify(request.input);
   for(const option of choiceContext.plan.routeOptions)assert.ok(prompt.includes(option.mechanism),'the search must know what each physical option means');
  });
 const selected=await h.run(choiceContext);
 assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[actual,remote]);
 assert.equal(selected.status,'verified');assert.deepEqual(selected.optionIds,['tap']);
 assert.equal(selected.modelId,tap.modelId);assert.equal(selected.implementation.sourceUrl,actual);assert.equal(selected.doc.sourceSha256,hash(goodPage));
 assert.equal(selected.alternatives.length,1);
 const [alt]=selected.alternatives;assert.deepEqual(alt.optionIds,['reach']);assert.equal(alt.modelId,reach.modelId);
 assert.equal(alt.implementation.sourceUrl,remote);assert.equal(alt.doc.sourceSha256,hash(reachPage));
 assert.notEqual(alt.doc.sourceSha256,selected.doc.sourceSha256);
});

test('one module whose documentation supports both contact and proximity occupies both option IDs with a single source and no extra alternative',async()=>{
 const address='https://manufacturer.example/manual/TC-15';
 const dualQuote='Read touch detection from channel T and proximity detection from channel P on this module.';
 const dual={...candidate,component:'Dual-mode touch and proximity module',modelId:'TC-15',sources:[{url:address,quote:dualQuote}],
  interfaceDescription:dualQuote,projectWork:'Use touch for the tap path or the proximity channel for contactless input.',optionIds:['tap','reach']};
 const unused={...candidate,optionIds:['tap']};
 const bytes=fixturePage(dual.modelId,dualQuote);
 const h=harness(()=>response({candidates:[dual,unused],reason:'One module supports either mode.'},[web([address,actual])]),
  {[address]:bytes,[actual]:goodPage});
 const selected=await h.run(choiceContext);
 assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[address]);
 assert.equal(selected.status,'verified');assert.deepEqual(new Set(selected.optionIds),new Set(['tap','reach']));
 assert.equal(selected.modelId,dual.modelId);assert.equal(selected.doc.sourceSha256,hash(bytes));
 assert.deepEqual(selected.alternatives??[],[]);
});
