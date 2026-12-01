import test from 'node:test';
import assert from 'node:assert/strict';
import {planIntakeBaseline} from './intake-baseline-plan.mjs';
import {implementationResearchContext} from './intake-implementation-basis.mjs';
import {pruneObservations} from './intake-observation-pruning.mjs';

const sources=[{id:'prompt',answer:'记下箱子打开的时间。我能回到工作台后读取，也能在值班室收到，两种选一个就行。'}];
const requirements=[{id:'event',text:'记录开箱时间',sourceIds:['prompt']},{id:'readout',text:'提供其中一种查阅方式',sourceIds:['prompt']}];
const need=(id,physicalFunction,role,requirementIds)=>({id,physicalFunction,role,requirementIds,requiredInterface:role,
 deviceUse:'dedicated-hardware',necessity:'移除此接口会失去该职责。',simplerAlternative:'普通终端无此处实物的接口。',existingModel:'',existingSourceIds:[]});
const basis={implementationChoices:[{requirementId:'readout',needIds:['transport'],mode:'any-of',options:['回到工作台后读取','在值班室收到'],
 sourceId:'prompt',quote:'我能回到工作台后读取，也能在值班室收到，两种选一个就行。'}],
 researchStrategies:[{id:'local',needIds:['transport'],routeOptionIds:['bench'],mechanism:'取回时读取带时间的本地记录',evidenceTarget:'能读取带时间的事件记录'},
 {id:'remote',needIds:['transport'],routeOptionIds:['office'],mechanism:'有接收端时上传单次状态变化',evidenceTarget:'能输出状态和发生时间到远端接收设备'}]};
const plan={status:'research',baseline:'先用单路触点记录开箱，选一种能导出事件与时间的通道。',note:'',
 withoutNewHardware:{plan:'在终端整理记录',physicalSource:'missing',physicalGapIds:['event'],reason:'需要新箱体开合信号。'},
 assessment:[{requirementId:'event',baselineContribution:'单个触点就能感知开合',needIds:['contact']},
 {requirementId:'readout',baselineContribution:'一种可用通道即可查阅',needIds:['transport']}],
 needs:[need('contact','sensing','箱盖开合触点',['event']),need('transport','communication','导出带时间的事件',['readout'])],moduleSeparations:[],
 routeOptions:[{id:'bench',mechanism:'本地留存',useImpact:'回到工作台时查阅',needIds:['contact','transport']},
 {id:'office',mechanism:'在接收端留存',useImpact:'在值班室查阅',needIds:['contact','transport']}],implementationBasis:basis};

test('the live planning entry requests sourced implementation choices separately from compatible ranked evidence targets',async()=>{
 let calls=0;
 const draft=structuredClone(plan),first=draft.implementationBasis.researchStrategies[0];
 draft.implementationBasis.researchStrategies.splice(1,0,{...first,id:'local-renamed'});
 const send=async(_url,{body})=>{
  const request=JSON.parse(body);calls++;
  assert.equal(request.text.format.name,'hardware_intake_baseline_plan');assert.equal(request.tools,undefined);
  assert.deepEqual(JSON.parse(request.input).sources,sources);
  const schema=request.text.format.schema;
  assert.ok(schema.required.includes('implementationBasis'));
  assert.equal(schema.properties.implementationBasis.properties.researchStrategies.maxItems,3);
  assert.match(request.instructions,/一个信号通道/);assert.match(request.instructions,/整套费用/);
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(draft)}]}]});
 };
 const result=await planIntakeBaseline({requirements,sources,outcome:{summary:'记录开箱'}},{OPENAI_API_KEY:'offline',OPENAI_MODEL:'fixture'},send,new AbortController().signal);
 assert.equal(calls,1);
 assert.deepEqual(result.implementationBasis,basis);
 assert.deepEqual(implementationResearchContext(result,['transport']),{baseline:plan.baseline,...basis});
 assert.deepEqual(implementationResearchContext(result,['contact']),{baseline:plan.baseline,implementationChoices:[],researchStrategies:[]});
});

test('old plans collapse only identical evidence work within the same set of needs and deployment options',()=>{
 const fromArchive=strategies=>implementationResearchContext({implementationBasis:{researchStrategies:strategies}}).researchStrategies;
 const first={id:'first',mechanism:'edge-triggered record',evidenceTarget:'open and close edges',needIds:['sense','send'],routeOptionIds:['bench','office']};
 const alias={...first,id:'other-name',needIds:['send','sense'],routeOptionIds:['office','bench']};
 for(const changed of [{needIds:['sense']},{routeOptionIds:['office']},{mechanism:'continuous record'},{evidenceTarget:'clock resolution'}]){
  const other={...first,...changed,id:'other-work'};
  assert.deepEqual(fromArchive([first,alias,other]),[first,other]);
 }
});

test('removing an unnecessary input retires its search strategies while retaining sourced user conditions and other viable methods',()=>{
 const draft=structuredClone(plan);
 draft.needs.push(need('optional','sensing','额外门板形变测量',['event']));draft.assessment[0].needIds.push('optional');
 draft.routeOptions[0].needIds.push('optional');
 draft.implementationBasis.researchStrategies[0].needIds.push('optional');
 draft.implementationBasis.implementationChoices.push({requirementId:'event',needIds:['optional'],mode:'open',options:[],sourceId:'prompt',quote:'记下箱子打开的时间'});
 const result=pruneObservations(draft,['optional'],requirements,sources);
 assert.ok(result.plan,result.reason);
 const context=implementationResearchContext(result.plan);
 assert.deepEqual(context.researchStrategies.map(s=>s.id),['remote']);
 assert.deepEqual(context.implementationChoices.map(c=>c.needIds),[['transport'],[]]);
 assert.deepEqual(context.implementationChoices[0].options,basis.implementationChoices[0].options);
});
