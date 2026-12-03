import test from 'node:test';
import assert from 'node:assert/strict';
import {bindRequirements,assessRequirements} from './design-requirements.mjs';
import {design} from './design.mjs';
import {evaluateDraft} from './design-review.mjs';
import {attachPartSources} from './part-sourcing.mjs';
import {partIdentity} from '../part-records.js';
import {signIntake} from './intake-record.mjs';

const requirement={id:'finger',kind:'goal',text:'让手指能轻触圆面。',sourceIds:['prompt'],acceptance:'接触面必须是圆弧，实物应贴合指腹。'};
const fact={id:'room',kind:'fact',text:'在桌旁使用。',sourceIds:['prompt'],acceptance:'保留使用情境。'};
const intake={version:1,requirements:[requirement,fact],routes:[{id:'round',name:'弧面支托',capability:'接触面成形',useImpact:'可轻触',
 sources:[{url:'https://example.test/rounded-support'}]}]};
const part={name:'圆弧接触面',model:'自制指托',kind:'custom',role:'panel',placement:'mounted',spec:'椭球凸面',qty:1,purpose:'承托指腹',sizeMm:[40,30,20],dimensionSource:'estimated'};
const body={name:part.name,partIndex:0,role:'printed',positionMm:[0,0,0],features:[{op:'add',shape:'ellipsoid',sizeMm:part.sizeMm,centerMm:[0,0,0],rotationDeg:[0,0,0]}]};
const candidate={name:'桌面指托',summary:'桌上的圆弧凸面供指尖轻触。',parts:[part],steps:['检查指腹贴合。'],deviceMotion:'stationary',cadPlan:{version:1,bodies:[body],joints:[],motions:[]},interaction:null};
const requirementPlan=[
 {requirementId:'finger',disposition:'implements',routeIds:['round'],partIndices:[0],implementation:'把指尖放在定制件圆弧面，打印后试贴。'},
 {requirementId:'room',disposition:'context-only',routeIds:[],partIndices:[],implementation:'已知在桌旁，未提出单独功能或安装要求。'}
];
const selection={name:'指托',summary:candidate.summary,parts:[part],requirements:[requirement.text],motionRequirements:{minRotaryAxes:0,minLinearAxes:0,minSerialRotaryDepth:0},
 architecture:[{subsystem:'接触',rationale:'按用户要求给出弧面',interfaces:'表面与指尖接触',motion:null,members:[{model:part.model,kind:part.kind,role:part.role,placement:'mounted',deviceUse:'product-core'}]}],
 modulePlan:{projectFunction:'给指腹制作一个圆弧接触面。',coreParts:[{partIndex:0,use:'custom-fabrication',projectWork:'根据指腹位置制作单个弧面',sourceUrl:'',interfaceQuote:'',userQuote:''}]},requirementPlan};
const check={requirementId:'finger',designStatus:'supported',evidenceIds:['cad:0'],note:'该接触面的特征是椭球，尺寸记录是估算。',physicalCheck:'打印后实测指腹贴合与舒适度。'};
const background={requirementId:'room',designStatus:'context-only',evidenceIds:[],note:'用户提供使用地点，无独立硬件应验收。',physicalCheck:''};
const moduleSelection={selectedParts:selection.parts,requirementPlan,modulePlan:selection.modulePlan};
const draftBindings=(candidate)=>bindRequirements(intake,moduleSelection,candidate);

test('acceptance rebinds selection by model and kind and cites only evidence from the current candidate',()=>{
 const changed={...candidate,parts:[{...part,model:'另一个物件'},part],cadPlan:{...candidate.cadPlan,bodies:[{...body,partIndex:1}]}};
 const bindings=draftBindings(changed);
 assert.equal(bindings[0].parts[0].selectionIndex,0);
 assert.equal(bindings[0].parts[0].partIndex,1);
 const [row,context]=assessRequirements(bindings,[{...check,evidenceIds:['cad:1']},background]);
 assert.equal(row.designStatus,'supported');assert.deepEqual(row.sourceIds,requirement.sourceIds);assert.deepEqual(row.routeIds,['round']);
 assert.deepEqual(row.evidence[0].detail.bodyIndices,[0]);assert.deepEqual(row.physicalVerification,{status:'pending',check:check.physicalCheck});
 assert.equal(context.designStatus,'context-only');assert.deepEqual(context.parts,[]);
 for(const ids of [[],['cad:0'],['bom:1'],['events:1']]){
  assert.equal(assessRequirements(bindings,[{...check,evidenceIds:ids},background])[0].designStatus,'needs-repair');
 }
 assert.throws(()=>assessRequirements(bindings,[check,check]),/编号/);
 assert.equal(assessRequirements(bindings,[check,{...background,designStatus:'supported'}])[1].designStatus,'needs-repair');
 assert.equal(assessRequirements(draftBindings({...candidate,parts:[part,part]}),[check,background])[0].designStatus,'needs-repair');
 assert.equal(assessRequirements(draftBindings({...candidate,parts:[{...part,model:'不同型号'}]}),[check,background])[0].parts[0].partIndex,null);
});

test('purchase, simulated events and measured browser travel only appear with the corresponding executed checks',()=>{
 const purchased={...part,model:'Pad Module A2',kind:'purchase'};
 const device={...candidate,parts:[purchased],interaction:{terminals:[{partIndex:0,basis:'geometry',pin:'OUT'}],controls:[],outputs:[]},
  cadPlan:{...candidate.cadPlan,motions:[{name:'伸出',guidePartIndex:0,movingBodyIndices:[0]}]}};
 const productUrl='https://supplier.example/pad-a2';
 const cache={kind:'purchase',productUrl,productIdentityCheck:{status:'matched'},productStatus:'verified',identityStatus:'matched'};
 const selection={...moduleSelection,selectedParts:[purchased],moduleEvidence:{sources:[{status:'verified',partIndex:0,model:purchased.model,
  sourceUrl:'https://supplier.example/pad-a2/pins',interfaceQuote:'OUT is pressure output.'}]}};
 const motion={index:0,name:'伸出',status:'passed'};
 function bindings(status,samples){
  const sourced=attachPartSources(device,{[partIdentity(purchased)]:{...cache,productIdentityCheck:{status}}});
  return bindRequirements(intake,selection,sourced,{browserPreview:{status:'observed',travel:{observations:[{...motion,samples}]}}},
   {status:'replayed',issues:[],observations:[{event:'touch',eventKind:'sensor',sourcePartIndex:0,scope:'injected event'}]},
   {status:'located'})[0].availableEvidence;
 }
 const passed=bindings('matched',['intermediate','extended','retracted'].map(phase=>({phase,sliderPassed:true,pose:{status:'passed'}})));
 assert.equal(passed.find(e=>e.id==='product:0').detail.productUrl,productUrl);
 assert.deepEqual(passed.find(e=>e.id==='events:0').detail.injectedEvents,['touch']);
 assert.ok(['interface:0','terminals:0','travel:0'].every(id=>passed.some(e=>e.id===id)));
 const insufficient=bindings('candidate',[]);
 assert.ok(!insufficient.some(e=>['product:0','travel:0','mesh:0'].includes(e.id)));
});

const env={OPENAI_MODEL:'trace-fixture',OPENAI_API_KEY:'offline-fixture'};
const prompt='我要在桌旁用手指轻触一个圆弧托面。';
function completed(value,steps=[]){return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[...steps,
 {type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});}
for(const tracked of [false,true])test('a signed brief reaches the final design receipt through '+(tracked?'the resumable CAD job':'direct generation'),async()=>{
 const workflow=tracked?{id:'fixture-intake',state:{},progress:async()=>{},shouldPause:async()=>true}:null;
 const quote='圆弧接触面 40 × 30 × 20 mm';
 const accepted={...intake,requirements:[{...requirement,text:requirement.text+'接触面的外廓为 40 × 30 × 20 mm。',sourceIds:['prompt','turn:3']},fact]};
 if(tracked)accepted.routes=[{...accepted.routes[0],connectionPaths:[],capabilityHandoffs:[
  {responsibility:'physical-required',requirementIds:['finger'],hardwareInput:'指尖与接触面的实体接触',expectedOutput:'曲面承托接触点',
   prerequisite:'打印后手指能触及该面',acceptance:'按几何检查弧面，再以实物验证支承贴合。',sourceUrls:[]}]}];
 const hidden=['UNSELECTED_OPTION_SENTINEL','UNRELATED_USER_TURN_SENTINEL','UNSELECTED_SIZE_OPTION'];
 const history=[{role:'assistant',text:hidden[0]},{role:'user',text:hidden[1]},
  {role:'assistant',text:hidden[2]},{role:'user',text:quote+'。'}];
 const wire=await signIntake(accepted,{prompt,history,images:[]},'ready',env);
 const calls=[], leaked=[];
 const result=await design(new Request('https://example.test/api/design',{method:'POST',body:JSON.stringify({prompt,conversation:history,intake:wire})}),env,async(_url,opt)=>{
  const request=JSON.parse(opt.body),stage=request.text.format.name;calls.push(stage);
  for(const text of hidden)if(JSON.stringify(request.input).includes(text))leaked.push({stage,text});
  assert.ok(!JSON.stringify(request).includes(wire.receipt),'the signed transport receipt stays out of model inputs');
  if(stage==='part_selection'){
   assert.deepEqual(JSON.parse(request.input).intake,accepted);
   return completed(selection,[{type:'web_search_call',status:'completed',action:{sources:[{url:'https://example.test/table-supports'}]}}]);
  }
  if(stage==='part_selection_review')return completed({verdict:'accept',partIndices:[0],reason:'需自制接触件。',requirementChecks:[
   {requirementId:'finger',verdict:'accept',reason:'弧形件直接承托。'},{requirementId:'room',verdict:'context-only',reason:'地点仅影响使用背景。'}]});
  if(stage==='mechanical_shortlist'){
   assert.deepEqual(JSON.parse(request.input).intake,accepted);
   return completed({parts:[{manufacturer:'Fixture',mpn:'SHOULD-NOT-REPLACE',domain:'fixture.example',verifyInterface:true}],motionRequirements:selection.motionRequirements});
  }
  if(stage==='hardware_design'){
   const data=JSON.parse(request.input.at(-1).content);
   assert.deepEqual(data.intake,accepted);assert.deepEqual(data.moduleSelection.requirementPlan,requirementPlan);
   const measured=request.input.map(msg=>JSON.parse(msg.content)).find(obj=>obj.dimensionEvidence);
   assert.deepEqual(measured.dimensionEvidence,[{id:'turn:3',text:quote}]);
   return completed({...candidate,parts:[{...part,dimensionSource:'specified',dimensionQuote:quote}]});
  }
  assert.equal(stage,'hardware_design_review');
  const data=JSON.parse(Array.isArray(request.input)?request.input[0].content:request.input);
  assert.deepEqual(data.intake,accepted);assert.equal(data.requirementBindings[0].parts[0].model,part.model);
  assert.ok(data.requirementBindings[0].availableEvidence.some(e=>e.id==='cad:0'));
  assert.ok(request.text.format.schema.required.includes('requirementAcceptance'));
  return completed({productDelivery:{status:'independent-hardware',partIndices:[0],evidence:'为本项目制作了弧面，而非转售整机。'},requiresInteraction:false,
   checks:['intent','form','mechanism','control'].map(area=>({area,status:['intent','form'].includes(area)?'pass':'not-applicable',note:'已核对数字指托。',partIndices:[0],bodyIndices:[0],...(tracked?{reportedIssueIndices:[]}:{})})),
   ...(tracked?{findings:[]}:{}),requirementAcceptance:[tracked?{...check,evidenceIds:['mesh:0'],hardwareCheck:{status:'sufficient',reason:'编译网格显示支托弧面。',evidenceIds:['mesh:0']}}:check,tracked?{...background,hardwareCheck:{status:'not-applicable',reason:'使用地点。',evidenceIds:[]}}:background],physicalChecks:[check.physicalCheck]});
 },workflow);
 const reply=await result.json();assert.deepEqual(leaked,[]);assert.equal(result.status,200,JSON.stringify(workflow?.state.issues||reply));
 assert.deepEqual(calls,['part_selection','part_selection_review',...(tracked?[]:['mechanical_shortlist']),'hardware_design','hardware_design_review']);
 const {generation}=reply.design;assert.equal(reply.design.parts[0].dimensionSource,'specified');
 assert.deepEqual(generation.intake,accepted);
 if(tracked){
  const saved=workflow.state.rounds[0].review.requirementAcceptance;
  assert.deepEqual(saved,generation.designReview.requirementAcceptance);
  assert.equal(saved[0].evidence[0].scope,'compiled-cad');
  assert.equal(saved[0].hardwareCheck.status,'sufficient');assert.equal(saved[0].hardwareCheck.deviceVerification,'not-tested');
  assert.equal(generation.connectionDelivery.handoffs[0].status,'hardware-design');
  assert.equal(generation.designReview.geometry.compilation.status,'compiled');
 }
 assert.deepEqual(generation.designReview.requirementAcceptance.map(r=>[r.requirementId,r.designStatus,r.physicalVerification.status]),
  [['finger','supported','pending'],['room','context-only','not-tested']]);
});

test('a recorded requirement stays open across revisions until this exact criterion has real current evidence',async()=>{
 const ctx={prompt,history:[],images:[],intake,moduleSelection:{...moduleSelection,moduleEvidence:{sources:[],review:{verdict:'accept'}}}};
 const inputs={ctx,candidate,geometry:{status:'not-applicable',checks:[],issues:[],compilation:{status:'compiled',engine:'fixture'}},
  behavior:{status:'not-applicable',issues:[]},catalogGeometry:[],normalizations:[],definitionIssues:[],previousIssues:[],skill:{text:''},env,signal:new AbortController().signal};
 const run=(attempt,previous,evidenceIds)=>evaluateDraft({...inputs,tracking:{previous,attempt,physicalValid:true,interactiveValid:true},
  send:async()=>completed({productDelivery:{status:'independent-hardware',partIndices:[0],evidence:'定制件圆面负责支承。'},
   requiresInteraction:false,checks:['intent','form','mechanism','control'].map(area=>({area,status:'pass',note:'已核对当前设计。',bodyIndices:[0],partIndices:[0],reportedIssueIndices:[]})),
   findings:[],physicalChecks:[check.physicalCheck],requirementAcceptance:[{...check,evidenceIds},background]})});
 const first=await run(1,[],['unknown:0']);
 assert.equal(first.issues.length,1);
 const [defect]=first.ledger;
 assert.equal(defect.check,'intake.acceptance');assert.equal(defect.subject,requirement.id);assert.equal(defect.status,'open');
 const same=await run(2,first.ledger,['bom:0']);
 assert.deepEqual(same.issueDelta.persisted,[defect.id]);assert.equal(same.ledger[0].streak,2);
 const repaired=await run(3,same.ledger,['mesh:0','cad:0']);
 assert.deepEqual(repaired.issues,[]);assert.deepEqual(repaired.issueDelta.closed,[defect.id]);
 assert.equal(repaired.review.requirementAcceptance[0].physicalVerification.status,'pending');
});

test('deferred inference, restricted target access and an actual missing measurement have separate outcomes',()=>{
 const pressure={...part,kind:'purchase',model:'Pressure Pad Q',name:'连续压力输出模块'};
 const source={status:'verified',partIndex:0,model:pressure.model,sourceUrl:'https://vendor.example/q/analog',interfaceQuote:'Provides a continuous analog signal proportional to pressure.'};
 const requirement={id:'strength',kind:'goal',sourceIds:['prompt'],text:'以后由程序识别按压力度，显示在目标终端。',acceptance:'可导出压力变化，后续用标定载荷测试分类。'};
 const handoff={responsibility:'downstream-software',requirementIds:['strength'],hardwareInput:'可访问的连续压力原始值',expectedOutput:'力度等级',
  prerequisite:'软件离线标定',acceptance:'已知载荷时对照分类标签',sourceUrls:[]};
 const arm={id:'pressure',name:'压力原始值',capability:'读压力',sources:[{url:source.sourceUrl}],connectionPaths:[],capabilityHandoffs:[handoff]};
 const selected={selectedParts:[pressure],moduleEvidence:{sources:[source]},requirementPlan:[{requirementId:'strength',disposition:'implements',
   routeIds:['pressure'],partIndices:[0],implementation:'读取压力，后续软件分类。'}]};
 const bindings=route=>bindRequirements({version:1,requirements:[requirement],routes:[route]},selected,{...candidate,parts:[pressure]});
 const reviewed={requirementId:'strength',designStatus:'supported',note:'就硬件设计可输出连续原始信号。',evidenceIds:['interface:0'],
  physicalCheck:'标定和软件准确率待实机测。',hardwareCheck:{status:'sufficient',reason:'对应资料明确连续输出。',evidenceIds:['interface:0']}};
 const [ok]=assessRequirements(bindings(arm),[reviewed]);
 assert.equal(ok.designStatus,'supported');assert.equal(ok.hardwareCheck.status,'sufficient');
 assert.equal(ok.hardwareCheck.deviceVerification,'not-tested');
 const restricted={...arm,capabilityHandoffs:[handoff,{...handoff,responsibility:'platform-access',prerequisite:'目标系统授权'}]};
 const [conditional]=assessRequirements(bindings(restricted),[reviewed]);
 assert.equal(conditional.designStatus,'supported');assert.equal(conditional.hardwareCheck.status,'conditional-access');
 const switchOnly={...pressure,model:'Binary Pad S',name:'二态触点开关'};
 const alternative={...selected,selectedParts:[switchOnly],moduleEvidence:{sources:[{...source,model:switchOnly.model,
  sourceUrl:'https://vendor.example/s/contact',interfaceQuote:'Output indicates only whether the contact is open or closed.'}]}};
 const insufficient=bindRequirements({version:1,requirements:[requirement],routes:[arm]},alternative,{...candidate,parts:[switchOnly]});
 const [gap]=assessRequirements(insufficient,[{...reviewed,hardwareCheck:{status:'physical-gap',reason:'比较方案的开关输出只有两态，无法恢复力度。',evidenceIds:['interface:0']}}]);
 assert.equal(gap.designStatus,'needs-repair');
 for(const ids of [['bom:0'],['unknown-source']])assert.equal(assessRequirements(bindings(arm),[{...reviewed,hardwareCheck:{...reviewed.hardwareCheck,evidenceIds:ids}}])[0].designStatus,'needs-repair');
});

test('a final requirement receipt separates the intended experience from each direction of documented terminal traffic',()=>{
 const board={...part,kind:'purchase',model:'Dimmer V2'};
 const doc={status:'verified',partIndex:0,model:board.model,sourceUrl:'https://vendor.example/dimmer',
  interfaceQuote:'USB serial accepts SET_BRIGHTNESS(percent).'};
 const req={id:'adjust',kind:'goal',sourceIds:['prompt'],text:'远端调光并查看实测亮度。',acceptance:'调光后远端显示测得的数值。'};
 const requires=[req.id],routeId='dimmer';
 const evidence=[{component:board.model,sourceUrl:doc.sourceUrl,interfaceQuote:doc.interfaceQuote}];
 const input={direction:'from-terminal',board:board.model,terminal:'用户的电脑',payload:'百分比命令',requiredCapability:'0–100% 设定',
  requirementIds:requires,confirmation:'documented',evidence};
 const samples={...evidence[0],interfaceQuote:'GET_LUX returns the measured luminance.'};
 const rate={...evidence[0],interfaceQuote:'The luminance sample rate is 50 Hz.'};
 const output={...input,direction:'to-terminal',payload:'照度读数',requiredCapability:'以 50 Hz 输出实测照度',confirmation:'conditional',evidence:[samples,rate]};
 const route={routeId,requirementIds:requires,userOutcome:{status:'conditional',reason:'远端时依赖网络接通。',
  requirementIds:requires,pendingChecks:['在远端终端实际调光并读取结果。']},platformRoles:{mode:'bidirectional',status:'conditional',
  reason:'终端软件尚未运行。',transfers:[input,output,{...input,requirementIds:['another']}],pendingChecks:['核实目标设备的权限。']}};
 const selected={selectedParts:[board],moduleEvidence:{sources:[doc]},hardwareBoundary:{routeAssessments:[route]},
   requirementPlan:[{requirementId:req.id,disposition:'implements',routeIds:[routeId],partIndices:[0],implementation:'通过串口收发，交给上层中转。'}]};
 const bindings=bindRequirements({version:1,routes:[],requirements:[req]},selected,{...candidate,parts:[board]});
 const orderBoard={...board,model:board.model+' / SKU DX-032'};
 const orderDoc={...doc,model:orderBoard.model,documentIdentity:{productName:board.model,orderCode:'DX-032',revision:''},
  reading:{decision:'supported',identity:[{sourceUrl:doc.sourceUrl}]}};
 const measured={...orderDoc,sourceUrl:'https://vendor.example/dimmer-telemetry',interfaceQuote:'The module sends radio telemetry.'};
 const withOrder={...selected,selectedParts:[orderBoard],moduleEvidence:{sources:[orderDoc,measured]}};
 const [ordered]=bindRequirements({version:1,routes:[],requirements:[req]},withOrder,{...candidate,parts:[orderBoard]});
 assert.ok(ordered.availableEvidence.some(e=>e.id==='interface-2:0'&&e.detail.sourceUrl===measured.sourceUrl));
 assert.ok(ordered.routeAssessments[0].platformRoles.transfers[0].currentEvidenceIds.includes('interface:0'));
 const unchecked={...orderDoc,sourceUrl:'https://vendor.example/unrelated',reading:{decision:'supported',identity:[{sourceUrl:'https://vendor.example/other-order'}]}};
 const [unknown]=bindRequirements({version:1,routes:[],requirements:[req]},{...withOrder,moduleEvidence:{sources:[unchecked]}},{...candidate,parts:[orderBoard]});
 assert.deepEqual(unknown.routeAssessments[0].platformRoles.transfers[0].currentEvidenceIds,[]);
 const outputEvidence=['route-interface:dimmer/1/0','route-interface:dimmer/1/1'];
 const checkTransfer=(index)=>({transferId:routeId+'/'+index,status:'documented',reason:'当前文档列明命令和实测读数。',
  evidenceIds:index?outputEvidence:['interface:0'],pendingCheck:'在目标终端收发。'});
 const review={requirementId:req.id,designStatus:'supported',note:'资料支持板端收发。',physicalCheck:'实测范围和读数。',
  evidenceIds:['interface:0'],hardwareCheck:{status:'sufficient',reason:'板卡确有调光和读取接口。',evidenceIds:['interface:0']},
  transferChecks:[checkTransfer(1),checkTransfer(0)]};
 const [record]=assessRequirements(bindings,[review]);
 assert.equal(record.userOutcome.criterion,req.acceptance);assert.equal(record.userOutcome.verification,'not-tested');
 assert.deepEqual(record.userOutcome.pendingChecks,['实测范围和读数。','在远端终端实际调光并读取结果。']);
 assert.equal(record.userOutcome.routeReviews[0].status,'conditional');
 const transfers=record.platformRoles.transfers;
 assert.deepEqual(transfers.map(t=>[t.direction,t.finalDesign.status,t.deviceVerification]),[
  ['from-terminal','documented','not-tested'],['to-terminal','conditional','not-tested']]);
 assert.equal(transfers[0].finalDesign.evidence[0].detail.sourceUrl,doc.sourceUrl);
 assert.equal(transfers[1].finalDesign.evidence[0].detail.origin,'signed-route');
 assert.equal(transfers[1].requiredCapability,output.requiredCapability);
 for(const rows of [[checkTransfer(0)],[checkTransfer(0),checkTransfer(1),checkTransfer(1)]]){
  const [incomplete]=assessRequirements(bindings,[{...review,transferChecks:rows}]);
  assert.equal(incomplete.designStatus,'needs-repair');
  assert.deepEqual(incomplete.platformRoles.transfers[0].finalDesign,transfers[0].finalDesign);
  assert.equal(incomplete.platformRoles.transfers[1].finalDesign.status,'insufficient');
 }
 for(const invalid of [{status:'conditional',pendingCheck:''},{transferId:'unknown'}]){
  const [failed]=assessRequirements(bindings,[{...review,transferChecks:[checkTransfer(0),{...checkTransfer(1),...invalid}]}]);
  assert.equal(failed.designStatus,'needs-repair');
  assert.equal(failed.platformRoles.transfers[1].finalDesign.status,'insufficient');
  assert.match(failed.platformRoles.transfers[1].finalDesign.reason,/pendingCheck|transferId/);
 }
 for(const incomplete of [['cad:0'],['interface:0'],[outputEvidence[0]]]){
  const [failed]=assessRequirements(bindings,[{...review,transferChecks:[checkTransfer(0),{...checkTransfer(1),evidenceIds:incomplete}]}]);
  assert.equal(failed.designStatus,'needs-repair');assert.equal(failed.platformRoles.transfers[1].finalDesign.status,'insufficient');
 }
 const other={...board,model:'Dimmer V3'};
 const rebound=bindRequirements({version:1,routes:[],requirements:[req]},
  {...selected,selectedParts:[other],moduleEvidence:{sources:[{...doc,model:other.model}]}},{...candidate,parts:[other]});
 assert.equal(rebound[0].availableEvidence.some(e=>e.detail.origin==='signed-route'),false);
 const [substitution]=assessRequirements(rebound,[review]);
 assert.deepEqual(substitution.platformRoles.transfers.map(t=>t.finalDesign.status),['insufficient','insufficient']);
});

test('mechanical and legacy receipts do not invent terminal transfers or observed user outcomes',()=>{
 const [mechanical,context]=assessRequirements(draftBindings(candidate),[check,background]);
 assert.deepEqual(mechanical.platformRoles.transfers,[]);assert.equal(mechanical.userOutcome.verification,'not-tested');
 assert.equal(context.userOutcome.verification,'context-only');
});
