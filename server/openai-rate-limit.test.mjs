import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';
import test from 'node:test';
import {partIdentity} from '../part-records.js';
import {design} from './design.mjs';
import {sourceMechanicalEvidence} from './design-evidence.mjs';
import {planRepair} from './design-repair.mjs';
import {evaluateDraft} from './design-review.mjs';
import {openAIKeyPool} from './openai-keys.mjs';
import {OpenAIRateLimitError,clearBillingFailure,isApiRateLimitFailure,requestOpenAI,withLocalCodex} from './openai-response.mjs';
import {reconstructParts} from './part-reconstruction.mjs';
import {sourceParts} from './part-sourcing.mjs';

const environment=()=>({OPENAI_MODEL:'fixture',OPENAI_API_KEY:'first-fixture',OPENAI_API_KEY_2:'second-fixture'});
const rate={code:'rate_limit_exceeded',message:'Too many requests'};
const limited=()=>Response.json({error:rate},{status:429});
const signal=()=>new AbortController().signal;
const options=()=>({method:'POST',body:JSON.stringify({input:'fixture'}),signal:signal()});
const completed=value=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
const stream=(...events)=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
const isRate=error=>error instanceof OpenAIRateLimitError&&error.actionRequired==='api-rate-limit';

test('HTTP and streamed throttling stop on the current key and leave it available for the next request',async()=>{
  for(const failure of [
    limited,
    ()=>new Response(null,{status:429}),
    ()=>Response.json({status:'failed',error:rate}),
    ()=>stream({type:'error',...rate}),
    ()=>stream({type:'response.output_text.delta',delta:'partial'},{type:'response.failed',response:{status:'failed',error:rate}})
  ]){
    const env=environment(),keys=[],events=[];
    const send=async(_url,opts)=>{
      keys.push(new Headers(opts.headers).get('Authorization'));
      return keys.length===1?failure():completed({ok:true});
    };
    await assert.rejects(()=>requestOpenAI(send,env,options(),event=>events.push(event)),isRate);
    assert.deepEqual(keys,['Bearer first-fixture']);
    assert.equal(openAIKeyPool(env).exhausted.size,0);
    assert.ok(!events.some(event=>event.type==='formbench.key_switch'));
    assert.equal((await requestOpenAI(send,env,options())).result.status,'completed');
    assert.deepEqual(keys,['Bearer first-fixture','Bearer first-fixture']);
  }
});

test('credentials, service outages, disconnects, cancellation and successful model text keep their own meanings',async()=>{
  assert.equal(isApiRateLimitFailure({error:rate}),true);
  for(const [status,code] of [[401,'invalid_api_key'],[503,'server_error'],[429,'model_not_found']]){
    const response=Response.json({error:{code}},{status});
    const result=await requestOpenAI(async()=>response,environment(),options());
    assert.equal(result.response.status,status);
  }
  const broken=async()=>{throw Object.assign(Error('connection reset'),{code:'ECONNRESET'});};
  await assert.rejects(()=>requestOpenAI(broken,environment(),options()),error=>!isRate(error)&&/ECONNRESET/.test(error.message));
  const controller=new AbortController();
  const abort=async()=>{controller.abort();throw controller.signal.reason;};
  await assert.rejects(()=>requestOpenAI(abort,environment(),{...options(),signal:controller.signal}),{name:'AbortError'});
  const result=await requestOpenAI(async()=>stream(
    {type:'response.output_text.delta',delta:'rate_limit_exceeded'},
    {type:'response.completed',response:{status:'completed',output_text:'Too many requests'}}
  ),environment(),options());
  assert.equal(result.result.status,'completed');
});

test('the initial selection and interview surface an API throttle while preserving the job state',async()=>{
  for(const [action,expectedStage] of [['generate','part_selection'],['discuss','hardware_clarification']]){
    const stages=[],state={sources:{},nextAttempt:1};
    const request=new Request('http://localhost/api/design',{method:'POST',body:JSON.stringify({prompt:'A small desk lamp',action})});
    const workflow=action==='generate'?{state,progress:async()=>{}}:null;
    const response=await design(request,environment(),async(_url,opts)=>{
      stages.push(JSON.parse(opts.body).text.format.name);
      return limited();
    },workflow);
    assert.equal(response.status,429);
    assert.equal((await response.json()).actionRequired,'api-rate-limit');
    assert.deepEqual(stages,[expectedStage]);
    assert.equal(state.billingRequired,undefined);
    assert.equal(state.selection,undefined);
    assert.equal(state.nextAttempt,1);
  }
});

test('mechanical evidence propagates throttling but still tolerates an unavailable search service',async()=>{
  const ctx={prompt:'A desk lamp',history:[]};
  await assert.rejects(()=>sourceMechanicalEvidence(ctx,environment(),async()=>limited(),signal()),isRate);
  const result=await sourceMechanicalEvidence(ctx,environment(),async()=>new Response(null,{status:503}),signal());
  assert.equal(result.status,'unavailable');
});

test('repair planning and draft review each propagate a typed throttle on their first model request',async()=>{
  const ctx={prompt:'Keep the desk stand stable',history:[],images:[]};
  const candidate={name:'Desk stand',deviceMotion:'stationary',parts:[],cadPlan:{version:1,bodies:[],joints:[],motions:[]}};
  const state={candidate,selection:{requirements:['stable support']},issues:['Check the base'],rounds:[]};
  const stages=[],env=environment();
  const send=async(_url,opts)=>{
    stages.push(JSON.parse(opts.body).text.format.name);
    return limited();
  };
  await assert.rejects(()=>planRepair(ctx,state,env,send,signal()),isRate);
  assert.deepEqual(stages,['hardware_repair_plan']);
  await assert.rejects(()=>evaluateDraft({
    ctx,candidate,geometry:{status:'not-applicable',checks:[],issues:[]},definitionIssues:[],previousIssues:state.issues,
    skill:{text:''},env,send,signal:signal()
  }),isRate);
  assert.deepEqual(stages,['hardware_repair_plan','hardware_design_review']);
});

const parts=Array.from({length:4},(_,i)=>({name:'board '+i,model:'Fixture module M'+i,kind:'purchase',placement:'mounted'}));

test('clearing legacy TPM messages invalidates just their per-round lookups and preserves CAD evidence',async()=>{
  const batch=parts.slice(0,3),keys=batch.map(partIdentity);
  const state={sources:{},sourcingPass:{attempt:4,ordinaryLookups:{}}},lookups=state.sourcingPass.ordinaryLookups;
  const seen=[];
  const lookup=()=>sourceParts(batch,state.sources,environment(),null,signal(),undefined,null,{
    ordinaryLookups:lookups,research:async part=>{
      seen.push(part.model);
      return {model:part.model,detail:'Evidence for '+part.model,cadAuthority:'none'};
    }
  });
  await lookup();
  const records=keys.map(key=>state.sources[key]),english='Rate limit reached for gpt-6-luna on tokens per min (TPM).';
  for(const record of records)record.attempts=2;
  records[0].error=english;
  records[1].researchError='OpenAI 流式任务失败：'+english;
  records[1].reconstructionError='OpenAI API 当前已达到请求或 token 速率限制。';
  records[1].lastResearchQuestion='Check mounting holes';
  records[1].builtinResearchAttempted=true;
  records[2].cadError='Supplier drawing unavailable';
  const savedGeometry={sizeMm:[8,4,2],source:'fixture CAD'};
  records[1].reconstruction=savedGeometry;
  const untouched=structuredClone(records[2]),untouchedLookup=lookups[keys[2]];
  clearBillingFailure(state);
  assert.deepEqual(Object.keys(lookups),[keys[2]]);
  assert.equal(lookups[keys[2]],untouchedLookup);
  assert.deepEqual(records[2],untouched);
  assert.equal(records[0].error,undefined);
  assert.equal(records[1].researchError,undefined);
  assert.equal(records[1].reconstructionError,undefined);
  assert.equal(records[1].lastResearchQuestion,undefined);
  assert.equal(records[1].builtinResearchAttempted,undefined);
  assert.equal(records[1].reconstruction,savedGeometry);
  assert.deepEqual(records.map(record=>record.attempts),[0,0,2]);
  seen.length=0;
  await lookup();
  assert.deepEqual(seen,batch.slice(0,2).map(p=>p.model));
  assert.equal(state.sources[keys[1]].reconstruction,savedGeometry);
  assert.deepEqual(state.sources[keys[2]],untouched);
});
function firstBatch(){
  const ready=Promise.withResolvers(),started=[];
  return {started,async enter(model){
    started.push(model);
    if(started.length===3)ready.resolve();
    await ready.promise;
    if(model!==parts[0].model)await nextTurn();
  }};
}

test('sourcing drains in-flight lookups and the next provider researches only unfinished parts',async()=>{
  const cache={},ordinaryLookups={},batch=firstBatch(),retried=[];
  const research=part=>({model:part.model,detail:'Retrieved '+part.model,cadAuthority:'none'});
  const fetchSource=()=>assert.fail('This fixture has no external product or CAD URL');
  await assert.rejects(()=>sourceParts(parts,cache,environment(),null,signal(),undefined,null,{
    ordinaryLookups,fetchSource,research:async part=>{
      await batch.enter(part.model);
      if(part.index===0)throw new OpenAIRateLimitError();
      return research(part);
    }
  }),isRate);
  assert.deepEqual(batch.started,parts.slice(0,3).map(p=>p.model));
  const saved=[1,2].map(i=>cache[partIdentity(parts[i])]);
  assert.deepEqual(saved.map(r=>r.detail),parts.slice(1,3).map(p=>'Retrieved '+p.model));
  assert.equal(cache[partIdentity(parts[3])],undefined);
  const local=withLocalCodex({}, {binary:process.execPath,effort:'high'});
  const records=await sourceParts(parts,cache,local,null,signal(),undefined,null,{
    ordinaryLookups,fetchSource,research:async part=>{
      retried.push(part.model);
      return research(part);
    }
  });
  assert.deepEqual(retried,[parts[0].model,parts[3].model]);
  assert.deepEqual(records.map(r=>r.model),parts.map(p=>p.model));
  assert.equal(records[0].attempts,1,'throttling did not use up a research attempt');
  assert.equal(records[0].error,undefined);
  assert.equal(records[0].researchError,undefined);
  assert.equal(records[1],saved[0]);
  assert.equal(records[2],saved[1]);
});

test('reconstruction keeps completed models and sends the prior CAD correction to the fresh provider',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'formbench-rate-geometry-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const binary=join(dir,'fixture-runner'),prompts=join(dir,'prompts.jsonl');
  const geometry={description:'Fixture board',assumptions:[],datums:[],features:[
    {shape:'box',op:'add',sizeMm:[4,8,2],centerMm:[0,0,0],rotationDeg:[0,0,0]}
  ]};
  await writeFile(binary,`#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);
if(args[0]==='--version'){
  console.log('1.0.0');
}else if(args[0]==='export'){
  const mesh=Buffer.alloc(134);
  mesh.writeUInt32LE(1,80);
  for(const offset of [108,124,128])mesh.writeFloatLE(1,offset);
  fs.writeFileSync(args[args.indexOf('--output')+1],mesh);
}else{
  const prompt=fs.readFileSync(0,'utf8').split('Stage input:\\nuser:\\n').at(-1);
  fs.appendFileSync(${JSON.stringify(prompts)},JSON.stringify(JSON.parse(prompt))+'\\n');
  fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify(${JSON.stringify(geometry)}));
  console.log(JSON.stringify({type:'thread.started',thread_id:'fixture'}));
  console.log(JSON.stringify({type:'turn.completed',usage:{}}));
}`,{mode:0o700});
  const env={...environment(),FORGECAD_ENTERPRISE_AUTOMATION:'true',FORGECAD_BIN:binary};
  const cache=Object.fromEntries(parts.map(part=>[partIdentity(part),{model:part.model,kind:'purchase'}]));
  const first=cache[partIdentity(parts[0])],priorIssue='The mounting hole needs a larger bore';
  first.reconstructionError=priorIssue;
  first.reconstructionDraft='previous geometric draft';
  const batch=firstBatch();
  await assert.rejects(()=>reconstructParts(parts,cache,env,async(_url,opts)=>{
    const {part}=JSON.parse(JSON.parse(opts.body).input);
    await batch.enter(part.model);
    return part.model===parts[0].model?limited():completed(geometry);
  },signal()),isRate);
  assert.deepEqual(new Set(batch.started),new Set(parts.slice(0,3).map(p=>p.model)));
  assert.equal(batch.started.length,3);
  const saved=[1,2].map(i=>cache[partIdentity(parts[i])].reconstruction);
  assert.ok(saved.every(model=>model?.features.length===1));
  assert.equal(cache[partIdentity(parts[3])].reconstruction,undefined);
  const local=withLocalCodex(env,{binary,effort:'high'});
  await reconstructParts(parts,cache,local,()=>assert.fail('The fresh local provider called the API'),signal());
  const requests=(await readFile(prompts,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(requests.map(r=>r.part.model),[parts[0].model,parts[3].model]);
  assert.equal(requests[0].previousFailure,priorIssue);
  assert.equal(requests[0].previousDraft,'previous geometric draft');
  assert.equal(first.reconstructionError,undefined);
  assert.equal(first.reconstructionDraft,undefined);
  assert.equal(first.reconstruction.provider,'local-codex');
  assert.equal(cache[partIdentity(parts[3])].reconstruction.provider,'local-codex');
  assert.equal(cache[partIdentity(parts[1])].reconstruction,saved[0]);
  assert.equal(cache[partIdentity(parts[2])].reconstruction,saved[1]);
});
