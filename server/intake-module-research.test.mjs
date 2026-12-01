import {fixtureDocumentAnswer} from './test-fixtures/document-reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {researchIntegratedModule} from './intake-module-research.mjs';

const modelId='CP-27',manufacturer='Copper Labs',url='https://copperlabs.example/manual/CP-27';
const photo='https://copperlabs.example/images/CP-27';
const query='programmable temperature measurement with built-in status LED';
const roles=[
 {id:'temperature-input',requirement:'temperature',physicalFunction:'sensing',interfaceKind:'signal',
  role:'Measure temperature',requiredInterface:'Read the measured local temperature through a digital interface.',
  quote:'Read the signed temperature value from the TEMP register over I2C.',
  projectWork:'Read the temperature register and report a sample.'},
 {id:'status-output',requirement:'indication',physicalFunction:'actuation',interfaceKind:'command',
  role:'Drive the status light',requiredInterface:'Independently enable the onboard visible indicator from the host.',
  quote:'Set the LED_EN register bit to turn on the onboard status LED.',
  projectWork:'Write the enable bit after recording a sample.'}
];
const needs=roles.map(r=>({id:r.id,role:r.role,requiredInterface:r.requiredInterface,requirementIds:[r.requirement],
 physicalFunction:r.physicalFunction,deviceUse:'dedicated-hardware',existingModel:'',existingSourceIds:[],
 necessity:r.projectWork,simplerAlternative:'The host device lacks this physical function.'}));
const requirements=roles.map(r=>({id:r.requirement,kind:'goal',text:r.role,sourceIds:['prompt'],acceptance:r.projectWork}));
const input={needs,requirements,plan:{status:'research',baseline:'Indicate each measured sample locally.',needs,routeOptions:[]}};
const interfaces=roles.map(r=>({needId:r.id,interfaceKind:r.interfaceKind,interfaceDescription:r.quote,
 projectWork:r.projectWork,sourceUrl:url,interfaceQuote:r.quote}));
const proposal={modelId,manufacturer,interfaces,reason:'The two separately documented registers supply the required interfaces.'};
function manual({heading=modelId,publisher=manufacturer,seller,passages=roles.map(r=>r.quote)}={}){
 const offer=seller?'<script type="application/ld+json">'+JSON.stringify({'@context':'https://schema.org','@type':'Product',
  name:heading,manufacturer:{'@type':'Organization',name:manufacturer},offers:{'@type':'Offer',price:'31.00',priceCurrency:'USD',
   seller:{'@type':'Organization',name:seller}}})+'</script>':'';
 return Buffer.from('<html><head>'+offer+'<meta property="og:site_name" content="'+publisher+'"><title>'+heading+
  ' Hardware Manual | '+publisher+'</title></head><body><main><h1>'+heading+'</h1><p>Manufacturer: '+manufacturer+
  '</p><h2>Operation</h2>'+passages.map(p=>'<p>'+p+'</p>').join('')+'</main></body></html>');
}
const manualBytes=manual();
const search=urls=>({type:'web_search_call',status:'completed',action:{type:'search',queries:[query],sources:urls.map(url=>({url}))}});
function answer(proposed,events){
 return Response.json({status:'completed',model:'offline-fixture-model',output:[...events,
  {type:'message',content:[{type:'output_text',text:JSON.stringify(proposed)}]}]});
}
function harness({proposed=proposal,events=[search([url])],documents={[url]:manualBytes},judgeVariant}={}){
 const calls=[],fetches=[];
 const env={OPENAI_API_KEY:'offline-fixture',OPENAI_MODEL:'offline-fixture-model',INTAKE_SOURCE_FETCH:async location=>{
  fetches.push(location);assert.ok(Object.hasOwn(documents,location),'unexpected source '+location);
  return {url:location,contentType:location.endsWith('.pdf')?'application/pdf':'text/html',bytes:documents[location]};
 }};
 const send=async(_endpoint,options)=>{
  const body=JSON.parse(options.body);if(body.text.format.name==='hardware_document_reading')return fixtureDocumentAnswer(body);calls.push(body);
  const live=body.tools?.some(t=>t.type==='web_search');
  if(body.text.format.name==='hardware_intake_variant_scope'){
   assert.ok(judgeVariant,'direct model fixtures do not need a variant assessment');
   assert.ok(!live,'scope review has no search tool');
   return answer(judgeVariant(JSON.parse(body.input)),[]);
  }
  return answer(proposed,live?events:[]);
 };
 return {calls,fetches,run:(overrides={})=>researchIntegratedModule({...input,...overrides},env,send,new AbortController().signal)};
}
const nativeCount=h=>h.calls.filter(c=>c.tools?.some(t=>t.type==='web_search')).length;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function verifiedUnits(result,expected){
 assert.deepEqual(result.units.map(u=>u.needId).sort(),expected.map(r=>r.id).sort());
 for(const role of expected){
  const u=result.units.find(u=>u.needId===role.id);
  assert.equal(u.status,'verified');assert.equal(u.manufacturer,manufacturer);assert.equal(u.modelId,modelId);
  assert.equal(u.implementation.component,modelId);assert.equal(u.implementation.interfaceKind,role.interfaceKind);
  assert.equal(u.implementation.interfaceQuote,role.quote);assert.equal(u.doc.interfaceQuote,role.quote);
  assert.equal(u.doc.sourceUrl,url);assert.equal(u.doc.status,'verified');
 }
}

test('a repeated model name cannot certify an adjacent version, and exact evidence needs no mapping review',async()=>{
 for(const heading of [modelId,modelId+'-L']){
  const duplicate={baseModel:modelId,sourceUrl:url,quote:'The two names in this order row are the same.',scopeSourceUrl:'',scopeQuote:''};
  const proposed={...proposal,interfaces:interfaces.map(i=>({...i,identityEvidence:duplicate}))};
  const h=harness({proposed,documents:{[url]:manual({heading})}}),result=await h.run();
  assert.deepEqual(h.fetches,[url]);assert.equal(h.calls.length,1);
  if(heading===modelId){assert.equal(result.status,'matched');verifiedUnits(result,roles);assert.ok(result.units.every(u=>!u.doc.identityEvidence));}
  else {assert.equal(result.status,'unresolved');assert.equal(result.units.length,0);}
  assert.ok(result.proposal.interfaces.every(i=>i.identityEvidence===null));
 }
});

test('one native search and one manufacturer download verify two distinct interfaces of the same orderable model',async()=>{
 const h=harness(),result=await h.run();
 assert.equal(result.status,'matched');verifiedUnits(result,roles);
 assert.deepEqual(result.queries,[query]);assert.deepEqual(result.observedUrls,[url]);
 assert.equal(h.calls.length,1);assert.equal(nativeCount(h),1);const [request]=h.calls;
 assert.equal(request.text.format.name,'hardware_intake_integrated_module');assert.equal(request.text.format.strict,true);
 assert.equal(request.tool_choice,'required');assert.ok(request.include.includes('web_search_call.action.sources'));
 for(const need of needs)assert.ok(request.input.includes(need.id));
 assert.deepEqual(h.fetches,[url]);assert.ok(result.units.every(u=>u.doc.sourceSha256===sha(manualBytes)));
});

test('a real interface from another model or a reseller copying the manual cannot verify the proposed manufacturer module',async()=>{
 const retailer='https://reseller.example/shop/CP-27';
 for(const fixture of [
  {location:url,bytes:manual({heading:'QZ-93'})},
  {location:retailer,bytes:manual({publisher:'General Electronics Outlet',seller:'General Electronics Outlet'})}
 ]){
  const proposed={...proposal,interfaces:interfaces.map(row=>({...row,sourceUrl:fixture.location}))};
  const h=harness({proposed,events:[search([fixture.location])],documents:{[fixture.location]:fixture.bytes}});
  const result=await h.run();
  assert.equal(result.status,'unresolved',fixture.location);assert.deepEqual(result.units,[]);
  assert.equal(nativeCount(h),1);assert.ok(h.fetches.length<=1);
 }
});

test('a distributor incorrectly proposed as manufacturer cannot use its own site identity to override the named product manufacturer',async()=>{
 const seller='Silver Trading',shop='https://silvertrading.example/products/CP-27';
 const bytes=manual({publisher:seller,seller});
 const proposed={...proposal,manufacturer:seller,interfaces:interfaces.map(i=>({...i,sourceUrl:shop}))};
 const h=harness({proposed,events:[search([shop])],documents:{[shop]:bytes}}),result=await h.run();
 assert.equal(result.status,'unresolved');assert.deepEqual(result.units,[]);
 assert.equal(nativeCount(h),1);assert.deepEqual(h.fetches,[shop]);
});

test('missing interface quotations do not verify and a marketing quotation printed in the manual still requires semantic review',async()=>{
 const slogan='A versatile board that brings a world of smart possibilities to your next project.';
 const bytes=manual({passages:[slogan]});
 const absent=harness({documents:{[url]:bytes}}),noPorts=await absent.run();
 assert.equal(noPorts.status,'unresolved');assert.deepEqual(noPorts.units,[]);
 const marketing={...proposal,interfaces:[{...interfaces[0],interfaceQuote:slogan}]};
 const cited=harness({proposed:marketing,documents:{[url]:bytes}}),result=await cited.run();
 assert.equal(result.status,'partial');assert.equal(result.units.length,1);
 assert.equal(result.units[0].doc.interfaceQuote,slogan);
 assert.equal(result.units[0].doc.publisherEvidence.roleFit,'pending-independent-review');assert.equal(cited.calls.length,1);
});

test('a register quotation with the same interface kind and description under a second role is counted only once',async()=>{
 const repeated={...proposal,interfaces:[interfaces[0],{...interfaces[0],needId:roles[1].id}]};
 const h=harness({proposed:repeated}),result=await h.run();
 assert.notEqual(result.status,'matched');assert.ok(result.units.length<=1);
 assert.ok(!result.units.some(u=>u.needId===roles[1].id),'the sensing register cannot certify an LED enable command');
 assert.equal(nativeCount(h),1);
});

test('a single line documenting two different interfaces can provide independent receipts with semantic fit pending',async()=>{
 const combined=roles.map(r=>r.quote).join(' ');
 const proposed={...proposal,interfaces:interfaces.map(i=>({...i,interfaceQuote:combined}))};
 const h=harness({proposed,documents:{[url]:manual({passages:[combined]})}}),result=await h.run();
 assert.equal(result.status,'matched');assert.deepEqual(result.units.map(u=>u.needId).sort(),needs.map(n=>n.id).sort());
 assert.deepEqual(result.units.map(u=>u.implementation.interfaceDescription).sort(),roles.map(r=>r.quote).sort());
 for(const u of result.units){
  assert.equal(u.doc.interfaceQuote,combined);assert.equal(u.doc.publisherEvidence.roleFit,'pending-independent-review');
 }
 assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[url]);
});

function authoredPDF(){
 const lines=[modelId,'Hardware Manual','Published by '+manufacturer,'Manufacturer: '+manufacturer,...roles.map(r=>r.quote)];
 const stream='BT /F1 9 Tf 40 750 Td 17 TL '+lines.map(line=>'('+line+') Tj T*').join(' ')+' ET';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream',
  '<< /Author ('+manufacturer+') /Title ('+modelId+' Hardware Manual) >>'];
 let data='%PDF-1.4\n';const offsets=[0];
 for(const [i,object] of objects.entries()){offsets.push(data.length);data+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
 const xref=data.length;
 data+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(v=>String(v).padStart(10,'0')+' 00000 n \n').join('');
 return Buffer.from(data+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R /Info 6 0 R >>\nstartxref\n'+xref+'\n%%EOF');
}

test('an independently hosted copy of a manufacturer-authored technical PDF can supply model-specific receipts',{
 skip:spawnSync('pdftotext',['-v']).error?.code==='ENOENT'?'pdftotext unavailable':false
},async()=>{
 const mirror='https://libraryarchive.example/datasheets/CP-27.pdf',bytes=authoredPDF();
 const proposed={...proposal,interfaces:interfaces.map(i=>({...i,sourceUrl:mirror}))};
 const h=harness({proposed,events:[search([mirror])],documents:{[mirror]:bytes}}),result=await h.run();
 assert.equal(result.status,'matched',JSON.stringify(result.checks));assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[mirror]);
 for(const role of roles){
  const u=result.units.find(unit=>unit.needId===role.id);
  assert.equal(u.manufacturer,manufacturer);assert.equal(u.modelId,modelId);
  assert.equal(u.doc.sourceUrl,mirror);assert.equal(u.doc.interfaceQuote,role.quote);assert.equal(u.doc.sourceSha256,sha(bytes));
 }
});

test('one model with only its sensing register verified returns precisely that role and leaves the actuator unresolved',async()=>{
 const bytes=manual({passages:[roles[0].quote,'The board has a status light.']});
 const h=harness({documents:{[url]:bytes}}),result=await h.run();
 assert.equal(result.status,'partial');verifiedUnits(result,[roles[0]]);
 assert.equal(result.units[0].doc.sourceSha256,sha(bytes));assert.deepEqual(h.fetches,[url]);
});

test('resuming an integrated search after source observation or after proposal capture never repeats the native search',async()=>{
 const checkpoints=[],h=harness();
 const result=await h.run({onProgress:async state=>checkpoints.push(structuredClone(state))});
 assert.equal(result.status,'matched');
 const before=checkpoints.find(row=>row.observedUrls?.includes(url)&&!row.proposal);
 const after=checkpoints.find(row=>row.observedUrls?.includes(url)&&row.proposal&&row.status!=='matched');
 assert.ok(before,'persist native URLs before the final answer');assert.ok(after,'persist the proposal before verification');
 for(const prior of [before,after]){
  const resumed=harness(),restored=await resumed.run({prior,evidenceOnly:true});
  assert.equal(nativeCount(resumed),0);assert.equal(restored.status,'matched');verifiedUnits(restored,roles);
  assert.deepEqual(resumed.fetches,[url]);assert.ok(restored.units.every(u=>u.doc.sourceSha256===sha(manualBytes)));
  if(prior===after)assert.equal(resumed.calls.length,0);
  else{
   assert.equal(resumed.calls.length,1);
   assert.equal(resumed.calls[0].text.format.name,'hardware_intake_integrated_module_from_evidence');
   for(const role of roles)assert.ok(resumed.calls[0].input.includes(role.quote),'offline extraction must use the real retrieved excerpts');
  }
 }
});

test('a saved verified role survives its source going offline while the remaining role is checked against its separate manual',async()=>{
 const second='https://copperlabs.example/manual/CP-27-led';
 const firstBytes=manual({passages:[roles[0].quote]}),secondBytes=manual({passages:[roles[1].quote]});
 const proposed={...proposal,interfaces:[interfaces[0],{...interfaces[1],sourceUrl:second}]};
 const h=harness({proposed,events:[search([url,second])],documents:{[url]:firstBytes,[second]:secondBytes}});
 const interruption=new Error('fixture: process stopped immediately after the first verified interface');
 let checkpoint;
 await assert.rejects(h.run({onProgress:async state=>{
  if(state.status==='researching'&&state.units?.length===1){
   checkpoint=structuredClone(state);throw interruption;
  }
 }}),error=>error===interruption);
 assert.ok(checkpoint);assert.deepEqual(h.fetches,[url]);assert.equal(nativeCount(h),1);
 const original=checkpoint.units[0];
 assert.equal(original.needId,roles[0].id);assert.equal(original.doc.sourceSha256,sha(firstBytes));
 const resumed=harness({proposed,documents:{[second]:secondBytes}});
 const result=await resumed.run({prior:checkpoint,evidenceOnly:true});
 assert.deepEqual(resumed.fetches,[second]);assert.equal(resumed.calls.length,0);
 assert.equal(result.status,'matched');assert.equal(result.units.length,2);
 assert.deepEqual(result.units.find(u=>u.needId===original.needId),original);
 const next=result.units.find(u=>u.needId===roles[1].id);
 assert.equal(next.doc.sourceUrl,second);assert.equal(next.doc.interfaceQuote,roles[1].quote);
 assert.equal(next.doc.sourceSha256,sha(secondBytes));assert.notEqual(next.doc.sourceSha256,original.doc.sourceSha256);
});

test('unobserved or empty citation URLs cannot trigger a download or certify an interface',async()=>{
 for(const sourceUrl of [url,'']){
  const proposed={...proposal,interfaces:interfaces.map(row=>({...row,sourceUrl}))};
  const h=harness({proposed,events:[search([photo])],documents:{}});
  const result=await h.run();
  assert.equal(result.status,'unresolved');assert.deepEqual(result.units,[]);
  assert.deepEqual(h.fetches,[]);assert.equal(nativeCount(h),1);
 }
});

const needIds=needs.map(n=>n.id);
const options=[
 {id:'contact',mechanism:'Mount the board against the enclosure to read surface temperature.',useImpact:'The bracket must touch the enclosure.',needIds},
 {id:'air',mechanism:'Suspend the board in a vented bracket to read ambient temperature.',useImpact:'The vent must remain exposed to room airflow.',needIds}
];
const multiPlan={...input.plan,routeOptions:options};

test('one integrated-module search can document both roles for both explicitly named installation options',async()=>{
 const ids=options.map(o=>o.id),proposed={...proposal,interfaces:interfaces.map(i=>({...i,optionIds:ids}))};
 const h=harness({proposed}),result=await h.run({plan:multiPlan});
 assert.equal(result.status,'matched');verifiedUnits(result,roles);
 for(const u of result.units){assert.deepEqual(u.optionIds,ids);assert.deepEqual(u.missingOptionIds||[],[]);}
 assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[url]);
 const [call]=h.calls;
 for(const option of options){
  for(const field of [option.id,option.mechanism,option.useImpact])assert.ok(call.input.includes(field),'the search must know each proposed use');
 }
 const schema=call.text.format.schema.properties.interfaces.items;
 assert.ok(schema.required.includes('optionIds'));assert.deepEqual(schema.properties.optionIds.items.enum,ids);
 const revised=structuredClone(multiPlan);
 revised.routeOptions[1].useImpact='The receiver must now be submersed in a liquid tank.';
 const resumed=harness({proposed}),rechecked=await resumed.run({plan:revised,prior:result,evidenceOnly:true});
 assert.notEqual(rechecked.status,'matched','changed physical uses invalidate the stored coverage for this set of needs');
 assert.equal(nativeCount(resumed),0);
});

test('an interface applies only to the physical options it explicitly names; omitted option IDs cannot imply universal coverage',async()=>{
 const selected=options[0].id,unsupported=options[1].id;
 const proposed={...proposal,interfaces:interfaces.map(i=>({...i,optionIds:[selected]}))};
 const h=harness({proposed}),partial=await h.run({plan:multiPlan});
 verifiedUnits(partial,roles);
 for(const u of partial.units){assert.deepEqual(u.optionIds,[selected]);assert.deepEqual(u.missingOptionIds,[unsupported]);}
 assert.equal(h.calls.length,1);assert.deepEqual(h.fetches,[url]);
 const absent=harness(),withoutOptions=await absent.run({plan:multiPlan});
 assert.notEqual(withoutOptions.status,'matched');assert.equal(nativeCount(absent),1);
 assert.ok(withoutOptions.units.every(u=>!u.optionIds?.length),'no explicit option is evidenced for this interface');
});

const strategy={
 id:'registers-on-one-board',mechanism:'Read the I2C temperature register and command the local LED on the same board.',
 evidenceTarget:'Find both externally usable register operations for the exact board revision.'
};
const constraint={id:'no-cloud',kind:'constraint',text:'The unit must work with no internet connection.',
 sourceIds:['prompt'],acceptance:'Both interfaces remain available when the host is offline.'};
const strategyContext={strategy,requirements:[...requirements,constraint]};
function assertStrategyInput(request){
 const data=JSON.parse(request.input);
 assert.deepEqual(data.strategy,strategy);
 const hard=data.requirements.find(r=>r.id===constraint.id);
 assert.ok(hard,'an unallocated hard constraint must still inform the search');
 assert.equal(hard.text,constraint.text);assert.equal(hard.acceptance,constraint.acceptance);
}
function assertStrategyReceipts(result){
 assert.equal(result.status,'matched');verifiedUnits(result,roles);
 for(const {doc} of result.units){
  assert.deepEqual(doc.publisherEvidence.strategy,strategy);
  assert.equal(doc.publisherEvidence.roleFit,'pending-independent-review');
 }
}

test('explicit strategy and unallocated user constraint reach native and recovered evidence-only requests; receipts retain the strategy for review',async()=>{
 const h=harness(),progress=[];
 const first=await h.run({...strategyContext,onProgress:async p=>progress.push(structuredClone(p))});
 assert.equal(h.calls.length,1);assert.equal(nativeCount(h),1);assertStrategyInput(h.calls[0]);assertStrategyReceipts(first);
 const observed=progress.find(p=>p.observedUrls?.includes(url)&&!p.proposal);
 assert.ok(observed,'real native observations must survive a disconnection before the proposal');
 const recovery=harness(),result=await recovery.run({...strategyContext,prior:observed,evidenceOnly:true});
 assert.equal(nativeCount(recovery),0);assert.equal(recovery.calls.length,1);
 assert.equal(recovery.calls[0].text.format.name,'hardware_intake_integrated_module_from_evidence');
 assertStrategyInput(recovery.calls[0]);assertStrategyReceipts(result);
 const reloaded=harness(),same=await reloaded.run({...strategyContext,prior:result});
 assert.equal(reloaded.calls.length,0);assert.deepEqual(reloaded.fetches,[]);
 assertStrategyReceipts(same);assert.deepEqual(same.units,result.units);
});

test('changing any strategy field prevents same-role receipts from being silently applied to a different search objective',async()=>{
 const h=harness(),prior=await h.run(strategyContext);
 assertStrategyReceipts(prior);assert.equal(nativeCount(h),1);
 for(const change of [
  {id:'different-strategy'},
  {mechanism:'Use a thermistor voltage input and a separately switched lamp output.'},
  {evidenceTarget:'Find a user-programmable synchronous sample-and-flash timing register.'}
 ]){
  const alternate={...strategy,...change},resume=harness();
  const result=await resume.run({...strategyContext,strategy:alternate,prior,evidenceOnly:true});
  assert.equal(result.status,'unresolved',Object.keys(change)[0]);assert.deepEqual(result.units,[]);
  assert.equal(nativeCount(resume),0);
 }
});

test('a targeted strategy may investigate one role and publish it only for its requested common option',async()=>{
 const [role]=roles,[need]=needs;
 const focused={...strategy,needIds:[role.id],routeOptionIds:['contact']};
 const proposed={...proposal,interfaces:[{...interfaces[0],optionIds:['contact']}]};
 const h=harness({proposed}),result=await h.run({needs:[need],plan:multiPlan,strategy:focused});
 assert.equal(result.status,'matched',result.reason);verifiedUnits(result,[role]);
 assert.deepEqual(result.units[0].optionIds,['contact']);
 assert.equal(h.calls.length,1);assert.equal(nativeCount(h),1);assert.deepEqual(h.fetches,[url]);
 const data=JSON.parse(h.calls[0].input);
 assert.deepEqual(data.needs.map(n=>n.id),[need.id]);
 assert.deepEqual(data.applicableUses.map(o=>o.id),['contact']);
 const legacy=harness(),single=await legacy.run({needs:[need],plan:multiPlan});
 assert.equal(single.status,'unresolved');assert.deepEqual(single.units,[]);assert.equal(legacy.calls.length,0);
});

test('strategy focus narrows the research question while the complete coexisting board still needs evidence for each role',async()=>{
 const ambient=roles[0],fixture={...needs[0],id:'rail-mount',role:'Attach the enclosure to its rail.',physicalFunction:'mechanical'};
 const plan={...input.plan,needs:[...needs,fixture]};
 const focus={...strategy,needIds:[fixture.id,ambient.id]};
 for(const onlyFocused of [true,false]){
  const bytes=onlyFocused?manual({passages:[ambient.quote]}):manualBytes;
  const h=harness({documents:{[url]:bytes}});
  const result=await h.run({needs,plan,strategy:focus});
  assert.equal(h.calls.length,1);assert.equal(nativeCount(h),1);assert.deepEqual(h.fetches,[url]);
  const request=JSON.parse(h.calls[0].input);
  assert.deepEqual(request.focusNeedIds,[ambient.id]);
  assert.deepEqual(request.needs.map(n=>n.id),needs.map(n=>n.id));
  assert.deepEqual(result.needIds,needs.map(n=>n.id));
  assert.equal(result.status,onlyFocused?'partial':'matched');
  verifiedUnits(result,onlyFocused?[ambient]:roles);
 }
 const exclusive=[
  {...options[0],needIds:[needs[0].id]},
  {...options[1],needIds:[needs[1].id]}
 ];
 for(const invalid of [
  {plan,strategy:{...focus,needIds:[fixture.id]}},
  {plan:{...plan,routeOptions:exclusive},strategy:{...focus,routeOptionIds:exclusive.map(option=>option.id)}}
 ]){
  const h=harness(),result=await h.run({needs,...invalid});
  assert.equal(result.status,'unresolved');assert.deepEqual(result.units,[]);
  assert.equal(h.calls.length,0);assert.deepEqual(h.fetches,[]);
 }
});

async function previouslyVerifiedInput(){
 const original={...strategy,id:'contact-evidence',needIds:[needs[0].id],routeOptionIds:['contact']};
 const bytes=manual({passages:[roles[0].quote]});
 const first=harness({proposed:{...proposal,interfaces:[{...interfaces[0],optionIds:['contact']}]},documents:{[url]:bytes}});
 const result=await first.run({needs:[needs[0]],plan:multiPlan,strategy:original});
 assert.equal(result.status,'matched');
 const [unit]=result.units;
 assert.equal(unit.doc.sourceSha256,sha(bytes));assert.deepEqual(unit.optionIds,['contact']);
 return unit;
}

test('another strategy can reuse only a restated, unchanged part and interface while independently checking its remaining role',async()=>{
 const old=await previouslyVerifiedInput(),snapshot=structuredClone(old);
 const secondUrl='https://copperlabs.example/manual/led-interface';
 const nextStrategy={...strategy,id:'air-evidence',mechanism:'Read the board in the ventilated mount and drive its status light.',
  evidenceTarget:'Confirm how the status indicator is driven in this installation.',needIds:[needs[1].id],routeOptionIds:['air']};
 const sensor={...interfaces[0],optionIds:['air']},led={...interfaces[1],sourceUrl:secondUrl,optionIds:['air']};
 const changedNeed={
  role:{role:'Probe a separate enclosure remotely.'},
  requirement:{requiredInterface:'Measure through an optically isolated remote input.'},
  function:{physicalFunction:'control'},
  references:{requirementIds:[requirements[1].id]}
 };
 for(const change of ['none','other-model',...Object.keys(changedNeed),'quotation','interface-kind','omitted']){
  const exact=change==='other-model'?'CP-39':modelId;
  const selectedNeeds=changedNeed[change]?[{...needs[0],...changedNeed[change]},needs[1]]:needs;
  let stated=sensor;
  if(change==='quotation')stated={...sensor,interfaceQuote:'Read two isolated temperature outputs on port P9.'};
  if(change==='interface-kind')stated={...sensor,interfaceKind:'programmable'};
  const proposed={...proposal,modelId:exact,interfaces:change==='omitted'?[led]:[stated,led]};
  const newBytes=manual({heading:exact,passages:[roles[1].quote]});
  const h=harness({proposed,events:[search([secondUrl])],documents:{[secondUrl]:newBytes}});
  const result=await h.run({needs:selectedNeeds,plan:multiPlan,strategy:nextStrategy,sharedUnits:[old],sharedFocus:[old.strategy]});
  assert.equal(h.calls.length,1,change);assert.equal(nativeCount(h),1,change);assert.deepEqual(h.fetches,[secondUrl],change);
  assert.deepEqual(result.observedUrls,[secondUrl],change);
  const newUnit=result.units.find(u=>u.needId===needs[1].id);
  assert.equal(newUnit?.modelId,exact,change);assert.equal(newUnit.doc.sourceSha256,sha(newBytes));
  const reused=result.units.find(u=>u.needId===needs[0].id);
  if(change==='none'){
   assert.equal(result.status,'matched');assert.equal(reused.modelId,modelId);assert.equal(reused.manufacturer,old.manufacturer);
   assert.equal(reused.doc.sourceUrl,old.doc.sourceUrl);assert.equal(reused.doc.sourceSha256,old.doc.sourceSha256);
   assert.equal(reused.doc.interfaceQuote,old.doc.interfaceQuote);assert.deepEqual(reused.optionIds,['air']);
   assert.ok(reused.observedUrls.includes(url),'the selected unit retains its actual previously observed document');
  }else{
   assert.equal(result.status,'partial',change);assert.equal(reused,undefined,change);
  }
  assert.deepEqual(old,snapshot,'changing the applicability of this proposal must preserve the first actual receipt');
 }
});

const variant=modelId+'-L',mappingUrl='https://copperlabs.example/products/'+variant;
const additionalScopeUrl='https://copperlabs.example/notes/ordering-interfaces';
function variantFixture({separateScope=false,observeScope=true}={}){
 const mapping=separateScope?variant+' is the factory-assembled version of '+modelId+'.':
  variant+' is the factory-assembled version of '+modelId+' with identical external interfaces.';
 const scopeQuote=separateScope?'For all CP-27 and CP-27-L versions both the I2C register and the LED enable command remain accessible.':mapping;
 const mappingBytes=manual({heading:variant,passages:[mapping]});
 const scopeUrl=separateScope?additionalScopeUrl:mappingUrl;
 const scopeBytes=separateScope?manual({heading:variant,passages:[scopeQuote]}):mappingBytes;
 const identityEvidence={baseModel:modelId,sourceUrl:mappingUrl,quote:mapping,
  scopeQuote:separateScope?scopeQuote:'',scopeSourceUrl:separateScope?scopeUrl:''};
 const proposed={...proposal,modelId:variant,interfaces:interfaces.map(i=>({...i,identityEvidence}))};
 const observed=[url,mappingUrl,...(separateScope&&observeScope?[scopeUrl]:[])];
 const documents={[url]:manualBytes,[mappingUrl]:mappingBytes,...(separateScope&&observeScope?{[scopeUrl]:scopeBytes}:{})};
 const h=harness({proposed,events:[search(observed)],documents,
  judgeVariant:e=>({decision:'applies',scope:'Applies to '+e.technical.text,manufacturer})});
 return {h,mapping,mappingBytes,scopeQuote,scopeUrl,scopeBytes,observed};
}

for(const separateScope of [false,true]){
 const description=separateScope?'separately observed scope document':'scope on the original mapping page';
 test('orderable variant keeps independently reviewed mapping and interface evidence with '+description,async()=>{
 const {h,mapping,mappingBytes,scopeQuote,scopeUrl,scopeBytes,observed}=variantFixture({separateScope});
 const result=await h.run(strategyContext);
 assert.equal(result.status,'matched',JSON.stringify(result.checks));assert.equal(result.units.length,roles.length);
 const judgements=h.calls.filter(c=>c.text.format.name==='hardware_intake_variant_scope');
 assert.equal(nativeCount(h),1);assert.equal(judgements.length,roles.length);assert.equal(h.calls.length,1+roles.length);
 assert.equal(h.fetches.length,observed.length);assert.deepEqual(new Set(h.fetches),new Set(observed));
 for(const role of roles){
  const request=judgements.find(c=>JSON.parse(c.input).technical.text===role.quote);
  assert.ok(request);assert.ok(!request.tools?.length);
  const e=JSON.parse(request.input);
  assert.equal(e.exactModel,variant);assert.equal(e.baseModel,modelId);assert.equal(e.declaredMaker,manufacturer);
  assert.equal(e.requiredInterface,role.requiredInterface);assert.equal(e.interfaceDescription,role.quote);
  assert.equal(e.interfaceKind,role.interfaceKind);
  for(const [anchor,sourceUrl,quote,bytes] of [[e.mapping,mappingUrl,mapping,mappingBytes],[e.scope,scopeUrl,scopeQuote,scopeBytes],
   [e.technical,url,role.quote,manualBytes]]){
   assert.equal(anchor.sourceUrl,sourceUrl);assert.equal(anchor.text,quote);assert.equal(anchor.sourceSha256,sha(bytes));
  }
  const u=result.units.find(unit=>unit.needId===role.id);
  assert.equal(u.modelId,variant);assert.equal(u.implementation.component,variant);assert.equal(u.doc.model,variant);
  assert.equal(u.implementation.sourceUrl,url);assert.equal(u.implementation.interfaceQuote,role.quote);
  assert.equal(u.doc.sourceSha256,sha(manualBytes));assert.equal(u.doc.interfaceQuote,role.quote);
  const mappingReceipt=u.doc.identityEvidence;
  assert.equal(mappingReceipt.exactModel,variant);assert.equal(mappingReceipt.baseModel,modelId);
  assert.equal(mappingReceipt.sourceUrl,mappingUrl);assert.equal(mappingReceipt.interfaceQuote,mapping);
  assert.equal(mappingReceipt.sourceSha256,sha(mappingBytes));assert.notEqual(mappingReceipt.sourceSha256,u.doc.sourceSha256);
  assert.equal(mappingReceipt.scopeEvidence.sourceUrl,scopeUrl);
  assert.equal(mappingReceipt.scopeEvidence.sourceSha256,sha(scopeBytes));assert.equal(mappingReceipt.scopeEvidence.interfaceQuote,scopeQuote);
  assert.equal(u.sources.length,observed.length);assert.deepEqual(new Set(u.sources.map(s=>s.url)),new Set(observed));
  assert.deepEqual(u.doc.publisherEvidence.strategy,strategy);
 }
 });
}

test('a third scope page missing from native observations cannot be fetched or sent to a scope assessor',async()=>{
 const {h}=variantFixture({separateScope:true,observeScope:false});
 const result=await h.run(strategyContext);
 assert.equal(result.status,'unresolved');assert.deepEqual(result.units,[]);
 assert.equal(nativeCount(h),1);assert.equal(h.calls.length,1);
 assert.ok(!h.fetches.includes(additionalScopeUrl));
 assert.ok(result.checks.some(c=>c.reason==='identity-url-not-observed'));
});
