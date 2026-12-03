import test from 'node:test';
import assert from 'node:assert/strict';
import {partIdentity} from '../part-records.js';
import {applyRepairRequirements,planRepair} from './design-repair.mjs';

const ctx={prompt:'起床后能看到我的离床时间。',history:[
 {role:'assistant',topic:'use',text:'我打算把成品检测垫放在床垫下。'},
 {role:'user',text:'一定要能导出每次离床的时间。'},
 {role:'user',text:'安装位置由 AI 决定。',delegated:true}
]};
const core=model=>({model,kind:'purchase',placement:'mounted',role:'internal',deviceUse:'product-core'});
const architecture=model=>[{subsystem:'离床感测',rationale:'使用已有硬件',interfaces:'读取与记录压力变化',motion:null,members:[core(model)]}];
const appliance='Sleep Monitor A',pressure='Pressure module B';
const selection={name:'床垫下检测垫',requirements:['必须做成床垫下检测垫','可导出每次离床的时间'],architecture:architecture(appliance),
 modulePlan:{projectFunction:'记录离床时间',coreParts:[{partIndex:0,projectWork:'取得离床记录',use:'documented-module'}]},
 moduleEvidence:{sources:[{partIndex:0,model:appliance,interfaceQuote:'BLE summary over the app.'}],review:{verdict:'accept'}}};
const previousPlan={strategy:'repair',diagnosis:'检查接口',requirements:selection.requirements,requirementsReason:'初选时确定',
 changes:['重新核对接口'],research:[{partIndex:0,question:'能否读到时间戳？',reviseIndependentModel:false}],acceptance:['导出每次离床时间'],
 architectureRevision:null,reselectModules:null,requirementBasis:{userQuotes:[ctx.history[1].text],implementationAssumptions:['放置在床垫下']}};
const makeState=delivery=>({selection:structuredClone(selection),candidate:{parts:[core(appliance)]},
 sources:{[partIdentity(core(appliance))]:{model:appliance,detail:'厂商 App 展示摘要。',factoryChecks:[{kind:'wifi',status:'unverified',reason:'no-data-access'}]}},
 rounds:delivery?[{attempt:2,issues:[],review:{productDelivery:delivery}}]:[],issues:[]});
const delivery=status=>({status,partIndices:[0],evidence:'厂商 App 只能查看厂商计算的总分，无法向本项目提供离床的时间。'});
const env={OPENAI_MODEL:'fixture',OPENAI_API_KEY:'fixture'};
const plan=(state,reply)=>planRepair(ctx,state,env,async(_url,options)=>{
 const input=JSON.parse(options.body);
 assert.equal(input.text.format.name,'hardware_repair_plan');
 const value=reply(input);
 return Response.json({status:'completed',model:'fixture',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
},new AbortController().signal);

test('the planner receives measured installation, interference and exported STL defects from the same round',async()=>{
 const state=makeState(delivery('unverified-interface'));
 const round=state.rounds[0],bounds={min:[0,1,2],max:[1,2,3]},clash='盖板与卡扣干涉。';
 const clear={kind:'lid-housing',volumeMm3:0},hit={kind:'part-housing',volumeMm3:0.5,overlapBoundsWorldMm:bounds};
 const datum={name:'connector',positionWorldMm:[1,2,3],axisWorld:[0,1,0],basis:'estimated'};
 const solid={status:'repair',connectedBodies:2,componentFrame:'exported-stl',components:[{boundsMm:bounds,volumeMm3:4}]};
 round.candidate={cadPlan:{fitChecks:[{portAccess:[{bodyIndex:0}]}]}};
 round.geometry={
  deliverables:{issues:[],checks:[{status:'pass'}]},assemblyFit:{status:'repair',issues:['起点在壳体内'],rows:[{bodyIndices:[0],issues:['起点在壳体内']}]},
  reconstructedParts:[{bodyIndex:0,datums:[{...datum,positionMm:[0,0,0]}]}],
  closedAssembly:{status:'repair',issues:[clash],toleranceMm3:0.01,pairs:[clear,hit]},
  printAcceptance:{status:'repair',issues:[clash,'底壳有两个实体'],closedAssembly:{pairs:[clear,hit]},
   files:[{file:'base.stl',solid},{file:'lid.stl',slicing:{status:'repair',warnings:['empty layer']}}]}
 };
 await plan(state,request=>{
  const evidence=JSON.parse(request.input).previousMechanicalChecks;
  assert.equal(evidence.attempt,2);
  assert.deepEqual(evidence.deliverables,{checked:1,issues:[]});
  assert.deepEqual(evidence.closedAssembly.intersections,[hit]);
  assert.deepEqual(evidence.assemblyFit.installedDatums[0].datums,[datum]);
  assert.match(evidence.assemblyFit.offsetConvention,/centerMm \+ approachMm/);
  assert.deepEqual(evidence.printAcceptance.issues,['底壳有两个实体']);
  assert.deepEqual(evidence.printAcceptance.files[0].solid,solid);
  assert.deepEqual(evidence.printAcceptance.files[1].slicing.warnings,['empty layer']);
  return previousPlan;
 });
});

test('a reviewed target appliance goes back to actual module selection, preserving user goals and discarding failed-BOM research',async()=>{
 const state=makeState(delivery('complete-product'));
 const repair=await plan(state,request=>{
  const input=JSON.parse(request.input);
  assert.deepEqual(input.userStatements,[ctx.prompt,ctx.history[1].text]);
  assert.deepEqual(input.priorSelection.modulePlan,selection.modulePlan);
  assert.deepEqual(input.priorSelection.moduleEvidence,selection.moduleEvidence);
  assert.equal(input.moduleSources[0].factoryChecks[0].status,'unverified');
  assert.deepEqual(input.productDelivery,delivery('complete-product'));
  assert.ok(request.text.format.schema.properties.reselectModules);
  assert.match(request.instructions,/name: closed-loop-hardware/);
  return previousPlan;
 });
 assert.equal(repair.repairSkill.name,'closed-loop-hardware');
 assert.equal(repair.strategy,'replan');
 assert.equal(repair.reselectModules.reason,delivery('complete-product').evidence);
 assert.deepEqual(repair.reselectModules.userQuotes,[ctx.history[1].text]);
 assert.deepEqual(repair.reselectModules.implementationAssumptions,['放置在床垫下']);
 assert.deepEqual(repair.research,[]);
 const replacement={requirements:['导出离床时间'],architecture:architecture(pressure),modulePlan:{projectFunction:'读取压力时序'}};
 state.selection=replacement;
 applyRepairRequirements(state,repair);
 assert.deepEqual(state.selection,replacement);assert.equal(state.requirementRevisions,undefined);
});

test('a missing interface reference can be researched locally, but a core model change requires selection evidence',async()=>{
 const state=makeState({...delivery('unverified-interface'),evidence:'原厂有文档提到事件接口，字段仍待查。'});
 const local=await plan(state,()=>previousPlan);
 assert.equal(local.reselectModules,null);assert.equal(local.strategy,'repair');assert.equal(local.research.length,1);
 const changed=await plan(state,()=>({...previousPlan,architectureRevision:{reason:'换核心采样件',decisions:architecture(pressure)}}));
 assert.equal(changed.strategy,'replan');assert.deepEqual(changed.research,[]);assert.match(changed.reselectModules.requiredInterface,/压力/);
});

test('a quoted implementation suggested by the AI is corrected before reselection; the user can explicitly require a specific form',async()=>{
 const state=makeState();let calls=0;
 const reselection={reason:'当前设备只提供厂商 App',failedApproach:'使用整机 App 转发数据',requiredInterface:'具有可读压力时间序列的传感接口'};
 const repaired=await plan(state,request=>{
  if(++calls===1)return {...previousPlan,reselectModules:reselection,requirementBasis:{userQuotes:[ctx.history[0].text],implementationAssumptions:[]}};
  assert.match(JSON.parse(request.input.at(-1).content).correction,/逐字出自用户/);
  return {...previousPlan,reselectModules:reselection};
 });
 assert.equal(calls,2);
 assert.deepEqual(repaired.reselectModules,{...reselection,...previousPlan.requirementBasis});

 const explicit='硬件一定要放在床垫下。';
 const result=await planRepair({...ctx,history:[...ctx.history,{role:'user',text:explicit}]},state,env,async()=>Response.json({
  status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...previousPlan,reselectModules:reselection,
   requirementBasis:{userQuotes:[ctx.history[1].text,explicit],implementationAssumptions:['当前品牌型号']}})}]}]}),new AbortController().signal);
 assert.ok(result.reselectModules.userQuotes.includes(explicit));
});

test('canonical repair reads only the linked user evidence for the failed criterion and keeps the selected architecture separate',async()=>{
 const state=makeState(delivery('complete-product'));
 const wireCtx={...ctx,history:[...ctx.history,{role:'user',text:'IRRELEVANT_REPAIR_TURN'}],
  intake:{version:1,requirements:[{id:'export',sourceIds:['turn:1'],kind:'constraint',text:'允许导出每次离床的时间。',acceptance:'能够获取逐条可读时间戳。'}],routes:[]}};
 state.selection.requirementPlan=[{requirementId:'export',partIndices:[0],routeIds:[]}];
 state.rounds[0].review.requirementAcceptance=[{requirementId:'export',designStatus:'needs-repair'}];
 const repair=await planRepair(wireCtx,state,env,async(_url,options)=>{
  const {input}=JSON.parse(options.body),data=JSON.parse(input);
  assert.deepEqual(data.intake,wireCtx.intake);assert.deepEqual(data.requirementPlan,state.selection.requirementPlan);
  assert.deepEqual(data.requirementEvidence,[{id:'turn:1',text:ctx.history[1].text}]);
  assert.equal(data.conversation,undefined);assert.equal(data.userStatements,undefined);assert.equal(data.goal,undefined);
  assert.ok(!input.includes(ctx.history[0].text)&&!input.includes('IRRELEVANT_REPAIR_TURN')&&!input.includes(ctx.prompt));
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(previousPlan)}]}]});
 },new AbortController().signal);
 assert.deepEqual(repair.requirementBasis.userQuotes,[ctx.history[1].text]);
});
