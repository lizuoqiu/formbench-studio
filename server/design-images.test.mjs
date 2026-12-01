import {terminalProcessingInstructions} from './device-connection.mjs';
import {singleInterfacePlan,singleInterfaceResult} from './test-fixtures/intake-single-interface.mjs';
import {routeReview} from './test-fixtures/intake-route-review.mjs';
import {reviewedFixture} from './test-fixtures/design-review.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {design} from './design.mjs';
import {modelInput,readDesignRequest} from './design-conversation.mjs';
import {capabilities} from './runtime.mjs';
const request=body=>new Request('https://formwork.test/api/design',{method:'POST',body:JSON.stringify(body)});
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlLsAAAAASUVORK5CYII=';
const env={OPENAI_MODEL:'test',OPENAI_API_KEY:'fixture'};
test('the signed interview and its generated design send photos only to the visual stages as user images',async()=>{
 const prompt='给这个旋钮做一个桌面支架，用照片参考外形。';
 const context={prompt,images:[{dataUrl:png}],conversation:[{role:'user',text:'接口留在侧面'}]};
 const requirements=[
  {id:'stand',kind:'goal',text:'在桌面支撑旋钮',sourceIds:['prompt'],acceptance:'支架有承托旋钮的实体。'},
  {id:'side',kind:'constraint',text:'接口留在侧面',sourceIds:['turn:0'],acceptance:'侧面留出接口空间。'}
 ];
 const source='https://fixture.example/side-opening-stand';
 const component='K-18 printable knob cradle',interfaceQuote='The cradle supports the knob and leaves an 8 mm slot for the side cable.';
 const route={id:'custom',name:'定制支架',capability:'按外形留出侧开口',useImpact:'从侧面接线',sources:[{url:source}],connectionPaths:[],capabilityHandoffs:[],
  comparison:{mechanism:'用带侧槽的承托面固定旋钮',
   withoutNewHardware:{plan:'将已有的旋钮直接放在桌面，继续使用已有软件。',physicalGapIds:['stand'],reason:'软件无法提供固定旋钮的承托面。'},
   baseline:'打印一个与旋钮匹配且留出侧槽的支架。',
   baselineComponents:[{component,origin:'new',requirementIds:['stand'],contribution:'用承托面支撑旋钮，并留出原有侧向接线空间。'}],
   requirementChecks:[{requirementId:'stand',status:'covered',gapKind:'none',reason:'支架的承托面支撑旋钮。'},
    {requirementId:'side',status:'covered',gapKind:'none',reason:'现有旋钮的侧向接口可以直接接线。'}],
   additions:[]},
  implementation:{kind:'custom-fabrication',component,interfaceKind:'mechanical',interfaceDescription:'Match the side-facing cable exit.',
   sourceUrl:source,interfaceQuote,projectWork:'Fabricate a stand which supports the existing knob and leaves the slot clear.'}};
 const sourceRequests=[];
 const withDocs={...env,INTAKE_SOURCE_FETCH:async url=>{
  sourceRequests.push(url);assert.equal(url,source);
  return {url,bytes:Buffer.from('<main><h1>'+component+'</h1><p>'+interfaceQuote+'</p></main>')};
 }};
 const part={name:'旋钮支架',model:'自制旋钮底座',kind:'custom',role:'panel',placement:'mounted',spec:'侧面留口',
  purpose:'支撑旋钮',qty:1,sizeMm:[20,20,20],dimensionSource:'estimated'};
 const body={name:part.name,partIndex:0,role:'printed',positionMm:[0,0,0],features:[
  {op:'add',shape:'box',sizeMm:part.sizeMm,centerMm:[0,0,0],rotationDeg:[0,0,0]},
  {op:'cut',shape:'box',sizeMm:[8,7,6],centerMm:[10,0,3],rotationDeg:[0,0,0]}
 ]};
 const candidate={name:'旋钮支架',summary:'旋钮立在桌面，接口朝侧面。',steps:['检查旋钮位置'],parts:[part],
  deviceMotion:'stationary',cadPlan:{version:1,bodies:[body],motions:[],joints:[]},interaction:null};
 const selection={name:candidate.name,summary:candidate.summary,parts:[part],requirements:requirements.map(r=>r.text),
  motionRequirements:{minRotaryAxes:0,minLinearAxes:0,minSerialRotaryDepth:0},
  architecture:[{subsystem:'旋钮承托',rationale:'为用户的旋钮定制底座',interfaces:'侧面开口',motion:null,
   members:[{model:part.model,kind:part.kind,role:part.role,placement:part.placement,deviceUse:'product-core'}]}],
  modulePlan:{projectFunction:'承托已有旋钮',coreParts:[{partIndex:0,use:'custom-fabrication',projectWork:'制作侧面开口的底座',sourceUrl:'',interfaceQuote:'',userQuote:''}]},
  requirementPlan:requirements.map(r=>({requirementId:r.id,disposition:'implements',routeIds:[route.id],partIndices:[0],implementation:r.acceptance}))};
 const calls=[];
 const completed=(value,search=false)=>Response.json({status:'completed',model:'test',output:[
  ...(search?[{type:'web_search_call',status:'completed',action:{type:'search',sources:[{type:'url',url:source}]}}]:[]),
  {type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}
 ]});
 const send=async(_url,opts)=>{
  const data=JSON.parse(opts.body),name=data.text?.format?.name;
  calls.push({name,data});
  switch(name){
   case 'hardware_clarification':return completed({outcome:{status:'stated',description:requirements[0].text},
    requirements,supersededRequirements:[],routeReview:'research',questions:[]});
   case 'hardware_intake_baseline_plan':return completed(singleInterfacePlan(route,requirements));
   case 'hardware_intake_component':return completed(singleInterfaceResult(route),true);
   case 'hardware_intake_assembly':return completed({status:'found',note:'',marketReferences:[],routes:[{...route,additionalInterfaces:[]}],questions:[]});
   case 'hardware_intake_route_review':return completed({checks:[routeReview(route.id,'The printed stand supports the knob and leaves its side cable accessible.',
    {platformRoles:{mode:'passive',status:'not-applicable',reason:'The part supports the knob mechanically.',transfers:[],pendingChecks:[]}})]});
   case 'part_selection':return completed(selection,true);
   case 'part_selection_review':return completed({verdict:'accept',partIndices:[0],reason:'支架为本项目自制。',requirementChecks:
    requirements.map(r=>({requirementId:r.id,verdict:'accept',reason:r.acceptance}))});
   case 'mechanical_shortlist':return completed({parts:[]});
   case 'hardware_design':return completed(candidate);
   case 'hardware_design_review':{
    const report=await reviewedFixture(data).json();
    const output=report.output[0].content[0],review=JSON.parse(output.text);
    return completed({...review,requirementAcceptance:requirements.map(r=>({requirementId:r.id,designStatus:'supported',
     evidenceIds:['cad:0'],note:r.acceptance,physicalCheck:'打印后试装。'}))});
   }
   default:throw Error('Unexpected photo fixture stage '+name);
  }
 };
 const discussed=await design(request({...context,action:'discuss'}),withDocs,send),brief=await discussed.json();
 assert.equal(discussed.status,200,JSON.stringify(brief));
 assert.equal(brief.decision,'ready');
 assert.deepEqual(sourceRequests,[source]);
 assert.equal(brief.intake.routes.length,1);
 const {implementationEvidence,routeReview:assessment,...acceptedRoute}=brief.intake.routes[0];
 assert.deepEqual(acceptedRoute,route);
 assert.deepEqual(assessment.userOutcome.requirementIds,requirements.map(r=>r.id));
 assert.equal(assessment.platformRoles.mode,'passive');
 assert.deepEqual(assessment.platformRoles.transfers,[]);
 assert.equal(implementationEvidence.status,'project-hardware');
 assert.equal(implementationEvidence.sourceUrl,source);
 assert.equal(implementationEvidence.interfaceQuote,interfaceQuote);
 assert.ok(implementationEvidence.quoteContext.includes(interfaceQuote));
 assert.match(implementationEvidence.sourceSha256,/^[a-f0-9]{64}$/);
 assert.deepEqual(brief.intake.requirements,requirements);
 const generated=await design(request({...context,action:'generate',intake:brief.intake}),withDocs,send),answer=await generated.json();
 assert.equal(generated.status,200,JSON.stringify(answer));
 assert.equal(answer.design.name,candidate.name);
 assert.deepEqual(calls.map(c=>c.name),['hardware_clarification','hardware_intake_baseline_plan','hardware_intake_component','hardware_intake_assembly','hardware_intake_route_review','part_selection','part_selection_review',
  'mechanical_shortlist','hardware_design','hardware_design_review']);
 // Verify the actual stage requests carry the same hardware/terminal boundary through acceptance.
 for(const stage of ['hardware_intake_baseline_plan','hardware_intake_component','hardware_intake_assembly',
   'hardware_intake_route_review','part_selection','part_selection_review','hardware_design_review']){
  assert.ok(calls.find(call=>call.name===stage)?.data.instructions.includes(terminalProcessingInstructions),stage);
 }
 const imageStages=new Set(['hardware_clarification','hardware_design','hardware_design_review']);
 for(const {name,data} of calls){
  assert.equal(data.store,false,name);
  const input=structuredClone(data.input);
  if(imageStages.has(name)){
   const [{role,content}]=input;
   assert.equal(role,'user',name);
   assert.equal(content[0].type,'input_text',name);
   if(name==='hardware_clarification'){
    assert.deepEqual(JSON.parse(content[0].text).conversation,context.conversation);
   }else{
    const canonical=input.flatMap(message=>typeof message.content==='string'?[message.content]:message.content.filter(c=>c.type==='input_text').map(c=>c.text))
     .map(text=>{try{return JSON.parse(text);}catch{return null;}}).find(record=>record?.intake);
    assert.deepEqual(canonical?.intake.requirements,requirements,name);
    assert.ok(!JSON.stringify(input).includes(prompt),name+' received raw conversation in place of the approved requirements');
   }
   assert.ok(!content[0].text.includes('base64'),name);
   assert.deepEqual(content.splice(1,1),[{type:'input_image',image_url:png,detail:'high'}],name);
  }
  assert.doesNotMatch(JSON.stringify({...data,input}),/"type":"input_image"|data:image\/|iVBORw0KGgo/,name);
 }
 assert.match(calls[0].data.instructions,/照片/);
 assert.match(calls.find(c=>c.name==='hardware_design').data.instructions,/标尺照片/);
 const research=calls.find(c=>c.name==='hardware_intake_component').data;
 assert.ok(research.tools.some(tool=>tool.type==='web_search'));
 assert.equal(research.tool_choice,'required');
 assert.ok(research.include.includes('web_search_call.action.sources'));
 for(const payload of [brief,answer])assert.doesNotMatch(JSON.stringify(payload),/base64|iVBORw0KGgo/);
 assert.equal(modelInput(await readDesignRequest(request({prompt}))),prompt);
 assert.equal((await capabilities(env).json()).designImages,true);
 const revised={prompt,baseDesign:answer.design,conversation:[...context.conversation,{role:'user',text:'外壳能更轻吗？'}],
  discussionStart:context.conversation.length,images:context.images,revisionIntake:answer.revisionIntake};
 assert.ok(revised.revisionIntake.receipt);assert.equal(answer.design.revisionIntake,undefined);
 const newer={id:'weight',kind:'preference',text:'希望外壳更轻',sourceIds:['turn:1'],acceptance:'比较新旧外壳用料。'};
 const revisionCalls=[];
 const update=async(url,options)=>{
  const body=JSON.parse(options.body),name=body.text.format.name;revisionCalls.push(name);
  if(name==='hardware_intake_baseline_plan'||name==='hardware_intake_assembly'){
   const research=JSON.parse(body.input);
   if(name==='hardware_intake_baseline_plan'){assert.equal(research.revisedDesign.name,answer.design.name);assert.deepEqual(research.requirements,[...requirements,newer]);}
   const comparison={mechanism:route.comparison.mechanism,
    withoutNewHardware:{plan:'继续使用当前支架和软件。',physicalGapIds:['weight'],reason:'保留当前支架并只修改软件，无法减少支架用料。'},
    baseline:'维持当前的承托面与侧槽，更换为减材的轻量支架。',
    baselineComponents:[{component,origin:'new',requirementIds:['weight'],contribution:'减去非承托位置的用料，并保留侧槽。'}],
    requirementChecks:[{requirementId:'stand',status:'covered',gapKind:'none',reason:'现有支架已承托旋钮。'},
     {requirementId:'side',status:'covered',gapKind:'none',reason:'已有侧槽可以走线。'},
     {requirementId:'weight',status:'covered',gapKind:'none',reason:'减材支架减少外壳用料。'}],additions:[]};
   if(name==='hardware_intake_baseline_plan')return completed(singleInterfacePlan({...route,comparison},[...requirements,newer]));
   return completed({status:'found',note:'',marketReferences:[],routes:[{...route,comparison,additionalInterfaces:[]}],questions:[]});
  }
  if(name!=='hardware_clarification')return send(url,options);
  const [message]=body.input;assert.equal(message.role,'user');
  const [details,photo]=message.content,payload=JSON.parse(details.text);
  assert.deepEqual(payload.previousRequirements,requirements);assert.deepEqual(payload.previousRoutes,[]);
  assert.deepEqual(payload.sources,[{id:'turn:1',answer:'外壳能更轻吗？'}]);
  assert.equal(payload.revisedDesign.name,answer.design.name);assert.equal(payload.conversation,undefined);
  assert.deepEqual(photo,{type:'input_image',image_url:png,detail:'high'});
  return completed({outcome:{status:'inherited',description:requirements[0].text},requirements:[newer],
   supersededRequirements:[],unappliedAnswers:[],routeReview:'reuse',questions:[]});
 };
 const revision=await design(request({...revised,action:'discuss'}),withDocs,update),updated=await revision.json();
 assert.equal(revision.status,200,JSON.stringify(updated));
 assert.equal(updated.decision,'ready');assert.deepEqual(updated.intake.requirements,[...requirements,newer]);
 assert.deepEqual(revisionCalls,['hardware_clarification','hardware_intake_baseline_plan','hardware_intake_component','hardware_intake_assembly','hardware_intake_route_review']);
 const {revisionIntake,...current}=revised;
 assert.deepEqual((await readDesignRequest(request({...current,action:'generate',intake:updated.intake}),withDocs)).intake,updated.intake);
 const bypass=await design(request({...revised,action:'generate'}),withDocs,()=>{throw Error('unexpected model call')});
 assert.equal(bypass.status,409);

});

test('invalid formats, remote URLs and excess photo payloads stop before model invocation',async()=>{
 const tooLarge='data:image/png;base64,'+Buffer.alloc(256*1024+1,0).toString('base64');
 for(const input of [[...Array(4)].map(()=>({dataUrl:png})),[{dataUrl:'https://photo.test/device.jpg'}],
  [{dataUrl:png.replace('image/png','image/jpeg')}],[{dataUrl:tooLarge}],{},[{dataUrl:'data:image/svg+xml;base64,PHN2Zz4='}]]){
  let calls=0;const out=await design(request({prompt:'参考照片',images:input}),env,async()=>{calls++;throw Error('unexpected');});
  assert.equal(out.status,400);assert.equal(calls,0);
 }
 const unsupported=await design(request({action:'discuss',prompt:'参考照片',images:[{dataUrl:png}]}),env,
  async()=>Response.json({error:{message:'image input is unsupported for this model'}},{status:400}));
 assert.equal(unsupported.status,502);assert.match((await unsupported.json()).error,/移除照片/);
});
