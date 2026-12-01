import test from 'node:test';
import assert from 'node:assert/strict';
import {design} from './design.mjs';
import {planIntakeBaseline} from './intake-baseline-plan.mjs';
import {runIntakeRequest,saveIntakeProgress} from './intake-progress.mjs';
import {routeReview,terminalReview} from './test-fixtures/intake-route-review.mjs';

const interpret='hardware_clarification',baseline='hardware_intake_baseline_plan',
 patch='hardware_intake_baseline_repair',search='hardware_intake_component',
 assembly='hardware_intake_assembly',review='hardware_intake_route_review';
const text='记录展柜每次打开的时间，我用现有终端控制记录和查看结果。';
const goal={id:'record',kind:'goal',text:'记录展柜开启时间。',acceptance:'开盖一次得到一条时间记录。',sourceIds:['prompt']};
const outcome={status:'stated',description:goal.text};
const sensor={id:'entry-a',role:'位置 A',requiredInterface:'提供开盖位置的离散信号。',requirementIds:['record'],
 necessity:'必须在开盖时刻取得输入。',simplerAlternative:'仅记录时间不能确定开盖时刻。',
 deviceUse:'dedicated-hardware',physicalFunction:'sensing',existingModel:'',existingSourceIds:[]};
const fixturePlan=(needs,requirements=[goal],physicalGapIds=['record'])=>({status:'research',baseline:'从 A 取得开盖信号，由展柜控制器记录。',
 withoutNewHardware:{physicalSource:physicalGapIds.length?'missing':'existing-dedicated',plan:'可以转发已有记录。',physicalGapIds,reason:'所需输入由展柜位置决定。'},note:'',routeOptions:[],
 assessment:requirements.map(r=>({requirementId:r.id,baselineContribution:r.text,needIds:needs.filter(n=>n.requirementIds.includes(r.id)).map(n=>n.id)})),needs});
const terminal={id:'entry-b',role:'终点 B',requiredInterface:'专用采集器通过本地链路送来时间戳。',requirementIds:['record'],
 necessity:'记录显示在查看端。',simplerAlternative:'使用现有终端。',deviceUse:'companion',physicalFunction:'communication',existingModel:'',existingSourceIds:['prompt']};
const model='LC-17',url='https://manufacturer.example/LC-17',
 quote='When the lid opens the contact output goes high. Its BLE UART service reports the opening time and accepts START and STOP commands.';
const port={kind:'module',component:model,interfaceKind:'signal',interfaceDescription:'读取开盖触点。',projectWork:'采集开盖时刻。',sourceUrl:url,interfaceQuote:quote};

function docResponse(value,observed){
 const output=observed===undefined?[]:[{type:'web_search_call',status:'completed',action:{type:'search',queries:['lid contact'],sources:observed.map(url=>({url}))}}];
 output.push({type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]});
 return Response.json({status:'completed',model:'offline-test-model',output});
}
function harness({draft,prompt=text,requirements=[goal],conversation=[],patches=()=>[],choice,origin='available'}){
 const calls=[],unknown=[];
 const env={OPENAI_MODEL:'offline-test-model',OPENAI_API_KEY:'offline-only',INTAKE_SOURCE_FETCH:async u=>{
  assert.equal(u,url);return {url:u,bytes:Buffer.from('<main><h1>'+model+'</h1><p>'+quote+'</p></main>')};
 }};
 const send=async(_url,options)=>{
  const body=JSON.parse(options.body),stage=body.text.format.name;calls.push({stage,body});
  if(stage===interpret)return docResponse({outcome,requirements,routeReview:'research',supersededRequirements:[],unappliedAnswers:[],reuseComparisons:[],questions:[]});
  if(stage===baseline)return docResponse(draft);
  if(stage===patch)return docResponse({patches:patches(JSON.parse(body.input))});
  if(stage===search)return docResponse({candidates:choice?[{kind:'module',component:model,modelId:model,interfaceKind:'signal',
   interfaceDescription:port.interfaceDescription,projectWork:port.projectWork,sources:[{url,quote}]}]:[],reason:'本轮离线查证记录。'},[url]);
  if(stage===assembly){
   const route={id:'lid',name:'展柜开盖记录',capability:'记录开盖时刻。',useImpact:'和平时一样打开盖子。',sources:[{url}],
    implementation:port,additionalInterfaces:[],softwareDependencies:[],connectionPaths:[],capabilityHandoffs:[],
    comparison:{mechanism:'开盖触点发生电平变化。',withoutNewHardware:draft.withoutNewHardware,baseline:draft.baseline,
      requirementChecks:requirements.map(r=>({requirementId:r.id,status:r.kind==='fact'?'context':'covered',gapKind:'none',reason:r.text})),
      baselineComponents:[{component:model,origin,requirementIds:['record'],contribution:port.projectWork}],supportingItems:[],additions:[]}};
   return docResponse({status:'found',note:'',routes:[route],marketReferences:[],questions:[]});
  }
  if(stage==='hardware_intake_candidate_repair')return docResponse({patches:[]});
  if(stage===review){
   const link={board:model,terminal:'用户现有终端',requirementIds:[goal.id],components:[model],confirmation:'documented'};
   const platformRoles=terminalReview([
    {...link,direction:'to-terminal',payload:'开盖时间',requiredCapability:'通过 BLE 通知读出开盖事件。'},
    {...link,direction:'from-terminal',payload:'开始或停止记录指令',requiredCapability:'向 BLE 控制特征写入 START 或 STOP。'}
   ],['在实际终端连接 BLE 服务，开始记录后开盖并读取对应的时间。']);
   return docResponse({checks:[routeReview('lid','开盖事件经 BLE 传送，记录可从查看端启停。',{platformRoles})]});
  }
  unknown.push(stage);throw Error('Unexpected fixture stage: '+stage);
 };
 const run=async()=>{
  const request=new Request('https://offline.example/api/design',{method:'POST',body:JSON.stringify({action:'discuss',prompt,conversation})});
  const result=await design(request,env,send),reply=await result.json();
  assert.deepEqual(unknown,[]);return {status:result.status,reply,stages:calls.map(c=>c.stage)};
 };
 return {run,calls,send,env};
}
const field=(path,value)=>({path,valueJson:JSON.stringify(value)});

test('the proposal must repair a companion-local physical input before searching, independently of its role label',async()=>{
 const draft=fixturePlan([{...sensor,deviceUse:'companion'},terminal]);
 const stalled=await harness({draft}).run();
 assert.ok(!stalled.stages.includes(search));assert.ok(stalled.stages.includes(patch));assert.notEqual(stalled.reply.decision,'ready');
 for(const fn of ['communication','control']){
  const withRelay=fixturePlan([{...sensor,deviceUse:'companion'},{...terminal,physicalFunction:fn}]);
  const h=harness({draft:withRelay,patches:()=>[field('/needs/0/deviceUse','dedicated-hardware')]});
  const fixed=await h.run();assert.equal(fixed.status,200,JSON.stringify(fixed.reply));
  assert.deepEqual(fixed.stages.slice(0,3),[interpret,baseline,patch]);assert.ok(fixed.stages.includes(search));
  const searched=h.calls.filter(c=>c.stage===search).map(c=>JSON.parse(c.body.input).need.id);
  assert.deepEqual(searched,[sensor.id],'the communication or command endpoint does not trigger model sourcing');
  assert.deepEqual(fixed.reply.intake.componentResearch.plan.needs,[sensor,{...terminal,physicalFunction:fn}]);
 }
});

test('legacy unreviewed needs receive scoped device-role/function repairs before any part search',async()=>{
 const {deviceUse,physicalFunction,existingModel,existingSourceIds,...legacy}=sensor;
 const draft=fixturePlan([legacy]),saved={originalDraft:draft,draft,issues:[],repairAttempts:0};
 const sources=[{id:'prompt',answer:text}];
 const changes={deviceUse,physicalFunction,existingModel,existingSourceIds};
 for(const permitted of [false,true]){
  const seen=[];
  const h=harness({draft,patches:input=>{
   seen.push(input.issues.map(i=>i.path));
   return permitted?Object.entries(changes).map(([key,v])=>field('/needs/0/'+key,v)):[];
  }});
  const run=()=>planIntakeBaseline({requirements:[goal],outcome,revision:{sources},previousDraft:structuredClone(saved)},h.env,h.send,new AbortController().signal);
  if(permitted)assert.deepEqual(await run(),fixturePlan([sensor]));
  else await assert.rejects(run());
  assert.ok(seen.length>0&&seen.length<=2);assert.equal(h.calls.some(c=>c.stage!==patch),false);
  for(const key of Object.keys(changes))assert.ok(seen.flat().includes('/needs/0/'+key));
 }
});


test('only a user-attested existing dedicated model can turn its checked document into an available project part',async()=>{
 const answer='展柜上现有一个 LC-17 型行程开关。',conversation=[{role:'assistant',topic:'use',text:'展柜里有哪些可以保留的部件？'},{role:'user',text:answer}];
 const fact={id:'fitted',kind:'fact',text:'用户已经有专用行程开关。',sourceIds:['turn:1'],acceptance:'保留现有部件。'};
 const records=[goal,fact],owned={...sensor,deviceUse:'existing-dedicated',existingModel:model,existingSourceIds:['turn:1']};
 const draft=fixturePlan([owned],records,[]);
 const good=await harness({draft,conversation,requirements:records,choice:true}).run();
 assert.equal(good.status,200,JSON.stringify(good.reply));assert.equal(good.reply.decision,'ready',JSON.stringify(good.reply));
 assert.deepEqual(good.stages,[interpret,baseline,search,assembly,review]);
 const saved=good.reply.intake.routes[0];assert.equal(saved.comparison.baselineComponents[0].origin,'available');
 assert.equal(saved.implementationEvidence.sourceUrl,url);assert.equal(saved.implementation.component,model);

 const unknown=[{role:'assistant',topic:'use',text:'你的开关是 LC-17 吗？'},{role:'user',text:'有专用开关，但型号标签已经磨掉了。'}];
 for(const sourceId of ['turn:0','turn:1']){
  const forged=fixturePlan([{...owned,existingSourceIds:[sourceId]}],records,[]);
  const stopped=await harness({draft:forged,conversation:unknown,requirements:records,choice:true}).run();
  assert.ok(stopped.stages.includes(patch));assert.ok(!stopped.stages.includes(search));
  assert.notEqual(stopped.reply.decision,'ready');
 }
 const representative=fixturePlan([sensor],records);
 const unknownOwner=await harness({draft:representative,conversation:unknown,requirements:records,choice:true}).run();
 assert.equal(unknownOwner.status,200,JSON.stringify(unknownOwner.reply));
 assert.ok(unknownOwner.stages.includes(assembly),'the verified candidate reached assembly before its unsupported ownership claim was checked');
 assert.ok(unknownOwner.stages.includes(search),'a required physical interface can still be investigated');
 for(const route of unknownOwner.reply.intake?.routes??[]){
  assert.ok(!route.comparison.baselineComponents.some(row=>row.component===model&&row.origin==='available'));
 }
});


test('sorting observations already sent to a companion needs no new sensing, but using the companion to supply an observation cannot end research',async()=>{
 const prompt='终端 B 已经收到了展柜开盖的时间记录，我只要按日期排序。';
 const records=[{...goal,text:'给已保存的时间记录排序。',acceptance:'可按日期查看。'}];
 const base={status:'no-new-hardware',baseline:'在 B 上查看已经存在的记录。',note:'只需整理收到的数据。',
  withoutNewHardware:{physicalSource:'not-needed',plan:'按日期整理现有开盖记录。',physicalGapIds:[],reason:'原始数据已经存在。'},
  assessment:[{requirementId:goal.id,baselineContribution:'支持对现成事件排序。',needIds:[]}],routeOptions:[],needs:[]};
 const simple=await harness({draft:base,prompt,requirements:records}).run();
 assert.equal(simple.status,200);assert.deepEqual(simple.stages,[interpret,baseline]);assert.equal(simple.reply.decision,'unresolved');
 assert.equal(simple.reply.intake.componentResearch.plan.withoutNewHardware.physicalSource,'not-needed');
 const unsupported={...base,withoutNewHardware:{...base.withoutNewHardware,physicalSource:'companion',plan:'B 自行读取展柜开合，再从头生成历史记录。'}};
 const rejected=await harness({draft:unsupported}).run();
 assert.ok(rejected.stages.includes(patch));assert.ok(!rejected.stages.includes(search));
 assert.notEqual(rejected.status,200,'an unresolved role violation cannot be signed as a no-hardware outcome');
});


test('resuming an unsigned legacy plan repairs device ownership and does not inherit a previously unclassified hardware receipt',async()=>{
 const {deviceUse,physicalFunction,existingModel,existingSourceIds,...oldNeed}=sensor;
 const old=fixturePlan([oldNeed]);delete old.withoutNewHardware.physicalSource;
 const fields={deviceUse,physicalFunction,existingModel,existingSourceIds};
 const h=harness({draft:old,patches:()=>[field('/withoutNewHardware/physicalSource','missing'),
  ...Object.entries(fields).map(([key,v])=>field('/needs/0/'+key,v))]});
 const records=new Map(),store={read:async k=>records.get(k)??null,update:async(k,fn)=>records.set(k,structuredClone(fn(records.get(k)??{})))};
 const request=new Request('https://offline.example/api/design',{method:'POST',body:JSON.stringify({action:'discuss',prompt:text,intakeSessionId:crypto.randomUUID()})});
 const response=await runIntakeRequest(request,{...h.env,FORMBENCH_INTAKE_STORE:store},async(req,env)=>{
  await saveIntakeProgress(null,[goal],{plan:old,units:{[oldNeed.id]:{needId:oldNeed.id,need:oldNeed,status:'verified',component:'OLD-EXAMPLE',
   observedUrls:['https://old.example/unclassified'],sourceUrl:'https://old.example/unclassified'}}},env);
  return design(req,env,h.send);
 });
 const reply=await response.json();assert.equal(response.status,200,JSON.stringify(reply));
 assert.deepEqual(h.calls.map(c=>c.stage),[interpret,patch,search]);
 assert.deepEqual(reply.intake.componentResearch.plan,fixturePlan([sensor]));
 assert.equal(reply.intake.componentResearch.units[0].status,'unresolved');
 assert.ok(!reply.intake.researchSources.some(s=>s.url.includes('old.example')));
});
