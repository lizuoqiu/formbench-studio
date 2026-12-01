import {fixtureDocumentAnswer} from './test-fixtures/document-reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {selectParts} from './part-sourcing.mjs';

// Both tool results and the retrieved manufacturer document are offline fixtures.
const vendor='https://vendor.example/sensor-D4';
const quote='Read relative humidity using the I2C measurement register.';
const ctx={prompt:'根据湿度提醒我开窗，怎么供电由你定。',history:[],intake:{version:1,
 requirements:[
  {id:'R1',kind:'goal',text:'根据湿度提醒开窗',sourceIds:['prompt'],acceptance:'湿度过高时发出提醒'},
  {id:'R2',kind:'delegated',text:'供电方式由设计者决定',sourceIds:['prompt'],acceptance:'记录决定'}],
 routes:[{id:'humidity',name:'湿度模组',capability:'测量空气湿度',useImpact:'可设定提醒阈值',sources:[{url:vendor}]}]}};
const part={name:'Humidity sensor',model:'Humidity module D4',kind:'purchase',role:'internal',placement:'mounted',qty:1,
 spec:'I2C controller and sensor',purpose:'Supply measured relative humidity for the notification.'};
const prototype={name:'Ventilation reminder',summary:'Read environmental humidity and issue a local reminder.',parts:[part],
 requirements:['Measure room humidity and trigger the reminder.'],motionRequirements:{minRotaryAxes:0,minLinearAxes:0,minSerialRotaryDepth:0},
 architecture:[{subsystem:'Humidity monitoring',rationale:'Use the sensor board.',interfaces:'Humidity over I2C',motion:null,
  members:[{model:part.model,kind:part.kind,role:part.role,placement:part.placement,deviceUse:'product-core'}]}],
 modulePlan:{projectFunction:'Humidity reminder',coreParts:[{partIndex:0,use:'documented-module',projectWork:'Set the ventilation threshold.',
  sourceUrl:vendor,interfaceQuote:quote,userQuote:''}]},
 requirementPlan:[{requirementId:'R1',disposition:'implements',routeIds:['humidity'],partIndices:[0],implementation:'Read humidity; trigger notification over threshold.'},
  {requirementId:'R2',disposition:'context-only',routeIds:[],partIndices:[],implementation:'No customer restriction on how this board is powered.'}]};
const grant={verdict:'accept',partIndices:[0],reason:'The module documents the humidity signal.',
 requirementChecks:[{requirementId:'R1',verdict:'accept',reason:'The sensor supplies the signal.'},
  {requirementId:'R2',verdict:'context-only',reason:'The source states a delegated choice.'}]};
const env={OPENAI_MODEL:'fixture',OPENAI_API_KEY:'fixture'};
const result=(value,urls=[])=>Response.json({status:'completed',model:'fixture',output:[
 {type:'web_search_call',action:{sources:urls.map(url=>({url}))}},{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
function run(context,respond,fetchSource=async url=>({url,bytes:Buffer.from('<main><h1>Humidity module D4</h1><p>'+quote+'</p></main>')})){
 return selectParts(context,env,(_url,opts)=>{const request=JSON.parse(opts.body);return request.text.format.name==='hardware_document_reading'?fixtureDocumentAnswer(request):respond(request);},new AbortController().signal,{fetchSource});
}

test('selected BOM preserves intake mappings and the independently checked requirement records',async()=>{
 const calls=[];
 const selected=await run(ctx,request=>{
  const {name,schema}=request.text.format,data=JSON.parse(request.input);
  calls.push(name);assert.deepEqual(data.intake,ctx.intake);
  assert.ok(!Object.hasOwn(data,'userEvidence'),'ordinary functionality requires no extra quotes');
  if(name==='part_selection'){
   const rows=schema.properties.requirementPlan;
   assert.deepEqual(rows.items.properties.requirementId.enum,['R1','R2']);
   assert.deepEqual(rows.items.properties.routeIds.items.enum,['humidity']);
   assert.ok(schema.required.includes('requirementPlan'));assert.equal(request.tool_choice,'required');
   return result(prototype,[vendor]);
  }
  assert.ok(schema.required.includes('requirementChecks'));
  assert.deepEqual(data.requirementPlan,prototype.requirementPlan);
  assert.equal(data.parts[0].qty,part.qty);assert.equal(data.parts[0].placement,part.placement);
  assert.equal(data.sources[0].sourceUrl,vendor);assert.equal(data.sources[0].interfaceQuote,quote);
  return result(grant);
 });
 assert.deepEqual(calls,['part_selection','part_selection_review']);
 assert.deepEqual(selected.intake,ctx.intake);assert.deepEqual(selected.requirementPlan,prototype.requirementPlan);
 assert.deepEqual(selected.moduleEvidence.review.requirementChecks,grant.requirementChecks);
});

test('omitted and duplicate requirements, unknown routes, out-of-range parts and false context-only claims go back to selection',async()=>{
 for(const [mutate,expected] of [
  [rows=>{rows.pop();},/缺少需求 R2/],
  [rows=>{rows[1]={...rows[0]};},/重复引用需求 R1/],
  [rows=>{rows[0].requirementId='X';},/未知需求编号 X/],
  [rows=>{rows[0].routeIds=['invented'];},/有效路线/],
  [rows=>{rows[0].routeIds=[];},/有效路线/],
  [rows=>{rows[0].partIndices=[3];},/BOM 行/],
  [rows=>{rows[0].partIndices=[];},/BOM 行/],
  [rows=>{rows[0]={...rows[0],disposition:'context-only',routeIds:[],partIndices:[]};},/不能只列作上下文/],
  [rows=>{rows[1].routeIds=['humidity'];},/引用均须为空/],
  [rows=>{rows[1].implementation='';},/缺少实现或作为上下文的理由/]
 ]){
  const bad=structuredClone(prototype);mutate(bad.requirementPlan);let proposals=0;
  const selected=await run(ctx,request=>{
   if(request.text.format.name==='part_selection_review')return result(grant);
   if(proposals++===0)return result(bad,[vendor]);
   const repair=JSON.parse(request.input.at(-1).content);assert.match(repair.issues.join(' '),expected);
   assert.deepEqual(repair.previousRequirementPlan,bad.requirementPlan);
   return result(prototype,[vendor]);
  });
  assert.equal(proposals,2);assert.deepEqual(selected.requirementPlan,prototype.requirementPlan);
 }
});

test('a rejected requirement triggers bounded reselection even if the reviewer marks the overall plan accepted',async()=>{
 let reviews=0;
 const selected=await run(ctx,request=>{
  if(request.text.format.name==='part_selection'){
   if(reviews){const feedback=JSON.parse(request.input.at(-1).content);assert.match(feedback.issues.join(),/R1 The plan lacks the threshold/);}
   return result(prototype,[vendor]);
  }
  const review=structuredClone(grant);
  if(reviews++===0)review.requirementChecks[0]={requirementId:'R1',verdict:'revise',reason:'The plan lacks the threshold.'};
  return result(review);
 });
 assert.equal(reviews,2);assert.equal(selected.moduleEvidence.review.verdict,'accept');
});

test('route bibliography never supplies a manufacturer receipt for current selection',async()=>{
 let proposals=0,reads=0;
 await assert.rejects(run(ctx,request=>{
  assert.equal(request.text.format.name,'part_selection');proposals++;
  return Response.json({status:'completed',model:'fixture',output:[
   {type:'web_search_call',status:'failed',action:{sources:[{url:vendor}]}},
   {type:'web_search_call',status:'completed',action:{sources:[{url:'https://vendor.example/unrelated'}]}},
   {type:'message',content:[{type:'output_text',text:JSON.stringify(prototype),annotations:[{url:vendor}]}]}]});
 },async()=>{reads++;throw Error('unexpected fetch');}),/url-not-observed/);
 assert.equal(proposals,2);assert.equal(reads,0);
});

test('independent review cannot accept a context-only fact as a verified implementation or omit required checks',async()=>{
 for(const change of [
  r=>{r.requirementChecks[1].verdict='accept';},r=>{r.requirementChecks.pop();},r=>{r.requirementChecks[0].requirementId='invented';}
 ]){
  const bad=structuredClone(grant);change(bad);
  await assert.rejects(run(ctx,r=>r.text.format.name==='part_selection'?result(prototype,[vendor]):result(bad)),/逐项需求结论无效/);
 }
});

test('legacy selection keeps the original provider requests and persisted result shape',async()=>{
 const plain={...ctx};delete plain.intake;
 const oldProposal={...prototype};delete oldProposal.requirementPlan;
 const oldReview={...grant};delete oldReview.requirementChecks;
 const selected=await run(plain,request=>{
  const {name,schema}=request.text.format;
  assert.ok(!Object.hasOwn(JSON.parse(request.input),'intake'));
  for(const field of ['requirementChecks','requirementPlan'])assert.ok(!Object.hasOwn(schema.properties,field));
  return name==='part_selection'?result(oldProposal,[vendor]):result(oldReview);
 });
 for(const key of ['intake','requirementPlan'])assert.ok(!Object.hasOwn(selected,key));
});

test('preferences retain BOM tradeoffs and a delegated choice affecting hardware can also be implemented',async()=>{
 const context=structuredClone(ctx);
 context.intake.requirements[0].kind='preference';
 const changed=structuredClone(prototype);changed.requirementPlan[1]={...changed.requirementPlan[0],requirementId:'R2',
  implementation:'Choose the existing board power input to avoid a second supply.'};
 const review=structuredClone(grant);review.requirementChecks[1]={requirementId:'R2',verdict:'accept',reason:'Uses the selected board power input.'};
 let calls=0;
 const selected=await run(context,request=>{
  if(request.text.format.name==='part_selection_review')return result(review);
  if(++calls===1){
   const bad=structuredClone(changed);
   bad.requirementPlan[0]={...prototype.requirementPlan[1],requirementId:'R1'};
   return result(bad,[vendor]);
  }
  assert.match(JSON.parse(request.input.at(-1).content).issues.join(' '),/R1 不能只列作上下文/);
  return result(changed,[vendor]);
 });
 assert.equal(calls,2);
 assert.deepEqual(selected.requirementPlan,changed.requirementPlan);
});

test('formal selection, incremental retry and review receive the owned model and omit unrelated conversation and old design prose',async()=>{
 const model='Acme Sense Q-27',owned='我已有 '+model;
 const context=structuredClone(ctx);
 context.prompt='根据湿度提醒开窗。PROMPT_PRIVATE_SENTINEL';
 context.history=[{role:'assistant',text:'ASSISTANT_OPTIONS_SENTINEL'},{role:'user',text:'UNRELATED_USER_SENTINEL'},
  {role:'assistant',text:'MODEL_QUESTION_SENTINEL'},{role:'user',text:owned+'。SAME_ANSWER_PRIVATE_SENTINEL'}];
 context.intake.requirements.push({id:'R3',kind:'constraint',text:'应使用现有的湿度板',acceptance:'使用用户点名的那块板。',sourceIds:['turn:3']});
 context.baseDesign={parts:[part],generation:{discussion:'OLD_DESIGN_DIALOGUE_SENTINEL'}};
 context.reselection={reason:'Check board communication.',requiredInterface:'Humidity register',userQuotes:['REPAIR_QUOTES_SENTINEL']};
 const proposal=structuredClone(prototype);
 Object.assign(proposal.parts[0],{model,kind:'provided'});
 Object.assign(proposal.architecture[0].members[0],{model,kind:'provided'});
 Object.assign(proposal.modulePlan.coreParts[0],{use:'user-provided',sourceUrl:'',interfaceQuote:'',userQuote:owned});
 proposal.requirementPlan.push({...proposal.requirementPlan[0],requirementId:'R3',implementation:'Use the existing board for humidity.'});
 const review=structuredClone(grant);
 review.requirementChecks.push({requirementId:'R3',verdict:'accept',reason:'The owner names the board.'});
 const stages=[];
 const selected=await run(context,request=>{
  const name=request.text.format.name;
  stages.push(name);
  const input=Array.isArray(request.input)?JSON.parse(request.input[0].content):JSON.parse(request.input);
  assert.ok(!Object.hasOwn(input,'conversation'));assert.ok(!Object.hasOwn(input,'requirement'));
  assert.doesNotMatch(JSON.stringify(request),/SENTINEL/);
  assert.ok(input.userEvidence.some(r=>r.id==='turn:3'&&r.quotes.includes(owned)));
  if(name==='part_selection'){
   if(stages.length===1){
    const invalid=structuredClone(proposal);invalid.requirementPlan.pop();return result(invalid);
   }
   return result(proposal);
  }
  return result(review);
 });
 assert.deepEqual(stages,['part_selection','part_selection','part_selection_review']);
 assert.equal(selected.parts[0].model,model);
});

test('a guessed user-owned quote from an unreferenced turn cannot pass local source verification',async()=>{
 const context=structuredClone(ctx);
 const privateQuote='我有一台 Acme V4';
 context.history=[{role:'user',text:privateQuote}];
 const proposal=structuredClone(prototype);
 Object.assign(proposal.parts[0],{model:'Acme V4',kind:'provided'});
 Object.assign(proposal.architecture[0].members[0],{model:'Acme V4',kind:'provided'});
 Object.assign(proposal.modulePlan.coreParts[0],{use:'user-provided',sourceUrl:'',interfaceQuote:'',userQuote:privateQuote});
 let calls=0;
 await assert.rejects(run(context,request=>{
  assert.equal(request.text.format.name,'part_selection');calls++;
  assert.ok(!JSON.stringify(request.input).includes(privateQuote));
  return result(proposal);
 }),/关联用户明确提供/);
 assert.equal(calls,2);
});
