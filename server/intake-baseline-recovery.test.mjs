import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const clarify='hardware_clarification',baseline='hardware_intake_baseline_plan',
 repair='hardware_intake_baseline_repair',lookup='hardware_intake_component';
const prompt='我想记录展柜的盖子何时打开，闭馆后能按日期查看。';
const requirements=[
 {id:'opening',kind:'goal',text:'记录展柜开盖的时刻。',sourceIds:['prompt'],acceptance:'开盖后新增一条时间记录。'},
 {id:'history',kind:'preference',text:'闭馆后按日期查看。',sourceIds:['prompt'],acceptance:'可以调出当天的记录。'}
];
const need={id:'lid-contact',role:'检测展柜盖子的开合',requiredInterface:'提供可读取的开合触点。',
 deviceUse:'dedicated-hardware',physicalFunction:'sensing',existingModel:'',existingSourceIds:[],
 requirementIds:['opening'],necessity:'记录开始必须观察到盖子动作。',simplerAlternative:'已有手机可以查看历史，但无法独立判断盖子开合。'};
const correct={status:'research',baseline:'通过展柜触点生成开盖的时间记录。',
 withoutNewHardware:{physicalSource:'missing',plan:'已有手机可查看现成的数据。',physicalGapIds:['opening'],reason:'使用位置没有专用开盖观测。'},
 assessment:[{requirementId:'opening',baselineContribution:'读取盖子的行程开关。',needIds:[need.id]},
  {requirementId:'history',baselineContribution:'手机按日期显示记录。',needIds:[]}],
 needs:[need],routeOptions:[],note:''};

// This preload intercepts every outbound call in the actual local HTTP server.
// It writes the repair inputs to a file so they can be compared across processes.
const preload=`
 import {appendFileSync,readFileSync} from 'node:fs';
 const f=JSON.parse(readFileSync(process.env.TEST_CASE,'utf8'));
 globalThis.fetch=async(url,options)=>{
  if(url==='https://eco.taobao.com/router/rest'){
   const method=options.body.get('method');
   if(method!=='taobao.tbk.dg.material.optional.upgrade')throw Error('Unexpected market read');
   return Response.json({tbk_dg_material_optional_upgrade_response:{total_results:1,result_list:{map_data:[{
    item_id:'opaque-1',item_basic_info:{user_type:0,title:'Acme D1 行程开关'},publish_info:{click_url:'//item.taobao.com/item.htm?id=111'}
   }]}}});
  }
  if(url!=='https://api.openai.com/v1/responses')throw Error('Unexpected outbound request: '+url);
  const body=JSON.parse(options.body),stage=body.text.format.name;
  const input=stage===f.repair?JSON.parse(body.input):undefined;
  appendFileSync(process.env.TEST_CALLS,JSON.stringify({stage,input})+'\\n');
  let value,events=[];
  if(stage===f.clarify)value={outcome:{status:'stated',description:f.prompt},requirements:f.requirements,supersededRequirements:[],unappliedAnswers:[],
   reuseComparisons:[],routeReview:'research',questions:[]};
  else if(stage===f.baseline)value=f.draft;
  else if(stage===f.repair){
   if(process.env.TEST_INTERRUPT==='yes')return Response.json({error:{code:'rate_limit_exceeded',message:'Rate limit reached for offline fixture'}},{status:429});
   value={patches:[{path:f.path,valueJson:JSON.stringify(f.replacement)}]};
  }else if(stage==='hardware_intake_taobao_queries')value={queries:['展柜行程开关']};
  else if(stage==='hardware_intake_supply_comparison')value={approaches:[{layout:'one-module',mechanism:'行程触点',optionIds:[],productForm:'stock-component',
   softwareWork:'记录时间',hardwareToCheck:'触点输出',parts:[{manufacturer:'Acme',modelId:'D1',orderCode:'D1',role:'开盖',sourceUrl:'https://item.taobao.com/item.htm?id=111'}],
   advantage:'直接检测',drawback:'需要安装',whyRankedHere:'简单'}],unconfirmed:[]};
  else if(stage===f.lookup){
   value={candidates:[],reason:'该离线样例没有器件资料。'};
   events.push({type:'web_search_call',status:'completed',action:{type:'search',queries:['exhibit lid contact'],sources:[]}});
  }else throw Error('Unexpected model stage: '+stage);
  return Response.json({status:'completed',model:'offline-model',output:[...events,{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 };
`;

async function fixture(t,setup){
 const root=await mkdtemp(join(tmpdir(),'formbench-baseline-recovery-')),dir=join(root,'checkpoints');
 const shim=join(root,'offline.mjs'),callsFile=join(root,'calls.jsonl'),caseFile=join(root,'case.json');
 await writeFile(shim,preload);await writeFile(caseFile,JSON.stringify({clarify,baseline,repair,lookup,prompt,requirements,...setup}));
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
 const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 const origin='http://127.0.0.1:'+port;
 const input=JSON.stringify({action:'discuss',provider:'openai-api',intakeSessionId:crypto.randomUUID(),prompt});
 let child,exit;
 const stop=async()=>{if(child&&child.exitCode===null&&!child.signalCode){child.kill('SIGKILL');await exit;}};
 t.after(async()=>{await stop();await rm(root,{recursive:true,force:true});});
 const start=async (interrupt,market=false)=>{
  const env={FORMBENCH_TAOBAO_BUYER_BROWSER:'0',...(market?{TAOBAO_APP_KEY:'test-app',TAOBAO_APP_SECRET:'test-secret',TAOBAO_ADZONE_ID:'321'}:{}),PATH:process.env.PATH,PORT:String(port),TEST_CASE:caseFile,TEST_CALLS:callsFile,TEST_INTERRUPT:interrupt?'yes':'no',
   FORMBENCH_LOAD_ENV:'0',FORMBENCH_INTAKE_DIR:dir,FORMBENCH_JOB_DIR:join(root,'jobs'),FORMBENCH_INTAKE_SECRET:'offline-signing-secret',
   FORMBENCH_ALLOW_LOCAL_CODEX:'0',OPENAI_MODEL:'offline-model',OPENAI_API_KEY:'offline-key',
   FORMBENCH_RUN_MODELS:JSON.stringify({'openai-api':[{id:'offline-model',efforts:['low'],defaultEffort:'low'}],'local-codex':[]})};
  child=spawn(process.execPath,['--import',shim,fileURLToPath(new URL('./local.mjs',import.meta.url))],{env,stdio:['ignore','pipe','pipe']});
  exit=once(child,'exit');
  await Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error('Local fixture server failed to start');})]);
 };
 const post=()=>fetch(origin+'/api/design',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:input,signal:AbortSignal.timeout(8000)});
 const checkpoint=async()=>{
  const files=(await readdir(dir)).filter(name=>name.endsWith('.json'));assert.equal(files.length,1);
  return JSON.parse(await readFile(join(dir,files[0]),'utf8'));
 };
 const calls=async()=>(await readFile(callsFile,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 return {start,stop,post,checkpoint,calls};
}

for(const scenario of [
 {name:'a need ID used as a requirement ID',path:'/withoutNewHardware/physicalGapIds/0',replacement:'opening',corrupt:d=>{d.withoutNewHardware.physicalGapIds[0]=need.id;}},
 {name:'a missing simpler-alternative field',path:'/needs/0/simplerAlternative',replacement:need.simplerAlternative,corrupt:d=>{delete d.needs[0].simplerAlternative;}},
 {name:'an object in place of interface text',path:'/needs/0/requiredInterface',replacement:need.requiredInterface,corrupt:d=>{d.needs[0].requiredInterface={label:'触点'};}}
]){
 test('HTTP intake resumes only the scoped baseline patch after 429 and a restart: '+scenario.name,{timeout:20000},async t=>{
  const draft=structuredClone(correct);scenario.corrupt(draft);
  const f=await fixture(t,{draft,path:scenario.path,replacement:scenario.replacement});
  await f.start(true);
  const failed=await f.post(),error=await failed.json();
  assert.equal(failed.status,429,JSON.stringify(error));assert.equal(error.actionRequired,'api-rate-limit');
  assert.deepEqual((await f.calls()).map(c=>c.stage),[clarify,baseline,repair]);
  const {progress}=await f.checkpoint(),saved=progress.baselineDraft;
  assert.deepEqual(saved.draft,draft);assert.equal(saved.repairAttempts,0);
  const issue=saved.issues.find(i=>i.path===scenario.path);
  assert.ok(issue?.reason.trim(),JSON.stringify(saved.issues));
  if(scenario.path.includes('physicalGapIds'))assert.deepEqual(new Set(issue.allowedValues),new Set(requirements.map(r=>r.id)));
  await f.stop();await f.start(false);
  const resumed=await f.post(),answer=await resumed.json();
  assert.equal(resumed.status,200,JSON.stringify(answer));assert.deepEqual(answer.intake.componentResearch.plan,correct);
  assert.equal(answer.intake.componentResearch.supplyComparison.status,'setup-required');
  assert.equal((await f.checkpoint()).result,undefined);
  await f.stop();await f.start(false,true);
  const ready=await f.post();assert.equal(ready.status,200);assert.equal((await ready.json()).intake.componentResearch.supplyComparison.status,'candidates');
  const calls=await f.calls();assert.deepEqual(calls.map(c=>c.stage),[clarify,baseline,repair,repair,'hardware_intake_taobao_queries','hardware_intake_supply_comparison',lookup]);
  for(const {input} of calls.filter(c=>c.stage===repair)){
   assert.deepEqual(input.draft,draft);assert.deepEqual(input.issues,saved.issues);assert.deepEqual(input.requirements,requirements);
  }
  assert.deepEqual((await f.checkpoint()).progress.plan,correct);
 });
}
