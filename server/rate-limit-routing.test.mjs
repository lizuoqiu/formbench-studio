import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {designJobs} from './design-jobs.mjs';
import {routedDiscussion} from './design-provider.mjs';
import {hasLocalCodex} from './openai-response.mjs';

const jobsPath='/api/design-jobs';
const prompt='设计一个床边气压传感器。';
const legacyTPM='OpenAI 流式任务失败：Rate limit reached for gpt-6-luna in organization org-fixture on tokens per min (TPM): Limit 100000, Used 93917, Requested 10075. Please try again in 28h44m32.64s.';
const newTPM={actionRequired:'api-rate-limit',error:'OpenAI 请求已达到 TPM 限制。',retryable:false};
const nextProvider=env=>hasLocalCodex(env)?'local-codex':'openai-api';
const post=(path,body)=>new Request('http://localhost'+path,{method:'POST',body:JSON.stringify(body)});
const paused=()=>Response.json({paused:true,error:'Fixture checkpoint'});
const history=job=>(job.state.providerHistory??[]).map(({from,to,reason})=>({from,to,reason}));
const switched=reason=>[{from:'openai-api',to:'local-codex',reason}];

async function fixture(t){
  const directory=await mkdtemp(join(tmpdir(),'bench-rate-routing-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const models=[{id:'gpt-6-luna',label:'Fixture Luna',efforts:['low','max'],defaultEffort:'low'}];
  return {
    FORMBENCH_JOB_DIR:directory,OPENAI_API_KEY:'test-only',OPENAI_MODEL:'gpt-6-luna',
    FORMBENCH_ALLOW_LOCAL_CODEX:'1',FORMBENCH_LOCAL_CODEX_BIN:process.execPath,
    FORMBENCH_RUN_MODELS:{'openai-api':structuredClone(models),'local-codex':structuredClone(models)}
  };
}

async function savedFailure(env,{policy='auto',error=legacyTPM,status=502,olderError}={}){
  const id=randomUUID(),directory=join(env.FORMBENCH_JOB_DIR,id);
  const cadPlan={bodies:[{name:'Sensor enclosure'}]},cad={cadPlan,bodies:[{mesh:'verified fixture'}],engine:'fixture'};
  const slot={sku:'3965',productUrl:'https://www.adafruit.com/product/3965',reconstruction:{modelId:'fixture-model'}};
  const failure=message=>({at:'2026-11-28T07:00:00Z',stage:'sourcing',provider:'openai-api',status,error:message});
  const state={
    selection:{architecture:'module first'},nextAttempt:4,rounds:[{attempt:3,issues:['Check fixture connector']}],
    sources:{pressure:slot},draft:{attempt:4,cadPlan},
    serviceRetries:3,serviceFailures:[...(olderError?[failure(olderError)]:[]),failure(error)]
  };
  const job={id,createdAt:'2026-11-28T06:00:00Z',policy,provider:'openai-api',status:'failed',
    input:{prompt,action:'generate',provider:policy},progress:{stage:'sourcing'},result:{error},state};
  await mkdir(directory);
  await writeFile(join(directory,'cad.json'),JSON.stringify(cad));
  await writeFile(join(directory,'job.json'),JSON.stringify(job));
  return {job,cad};
}

async function settled(env,id){
  const path=join(env.FORMBENCH_JOB_DIR,id,'job.json'),deadline=Date.now()+8000;
  do{
    const job=JSON.parse(await readFile(path,'utf8'));
    if(job.status!=='running')return job;
    await delay(20);
  }while(Date.now()<deadline);
  assert.fail('Timed out waiting for fixture job '+id);
}

test('two retries of a saved legacy TPM failure start one local run with its original evidence',async t=>{
  const env=await fixture(t),{job,cad}=await savedFailure(env);
  const calls=[];
  const hold=Promise.withResolvers();
  const run=async(_request,e,_send,{id,state,loadCompiled})=>{
    calls.push({id,provider:nextProvider(e),attempt:state.nextAttempt,sku:state.sources.pressure.sku,
      cad:await loadCompiled(4,state.draft.cadPlan)});
    await hold.promise;
    return paused();
  };
  const retry=()=>designJobs(post(jobsPath+'/'+job.id+'/retry',{}),env,{run});
  let responses;
  try{responses=await Promise.all([retry(),retry()]);}
  finally{hold.resolve();}
  for(const response of responses){
    assert.equal(response.status,202);
    assert.equal((await response.json()).id,job.id);
  }
  const saved=await settled(env,job.id);
  assert.equal(saved.status,'paused');
  assert.deepEqual(calls,[{id:job.id,provider:'local-codex',attempt:4,sku:'3965',cad}]);
  assert.deepEqual(history(saved),switched('api-rate-limit'));
  assert.equal(saved.state.retries.length,1);
  for(const key of ['selection','rounds','sources','draft','serviceFailures'])assert.deepEqual(saved.state[key],job.state[key],key);
  assert.deepEqual(await readdir(env.FORMBENCH_JOB_DIR),[job.id]);
  assert.equal(await readFile(join(env.FORMBENCH_JOB_DIR,job.id,'cad.json'),'utf8'),JSON.stringify(cad));
});

test('retry accepts one set of changes and explicitly rejects conflicting instructions or stop rounds',async t=>{
  const env=await fixture(t);
  const first={instruction:'把外壳做薄。',pauseAfterAttempt:4};
  for(const [field,conflict] of [
    ['instruction',{...first,instruction:'把外壳加厚。'}],
    ['pauseAfterAttempt',{...first,pauseAfterAttempt:5}]
  ]){
    await t.test(field,async()=>{
      const {job}=await savedFailure(env),hold=Promise.withResolvers(),runs=[];
      const run=async request=>{runs.push(await request.json());await hold.promise;return paused();};
      const retry=options=>designJobs(post(jobsPath+'/'+job.id+'/retry',options),env,{run});
      async function assertConflict(response){
        assert.equal(response.status,409);
        assert.match((await response.json()).error,/续修|修订|运行|处理中|执行/);
      }
      let saved;
      try{
        const [accepted,duplicate,conflicting]=await Promise.all([
          retry(first),retry({pauseAfterAttempt:4,instruction:first.instruction}),retry(conflict)
        ]);
        for(const response of [accepted,duplicate]){
          assert.equal(response.status,202);
          assert.equal((await response.json()).id,job.id);
        }
        await assertConflict(conflicting);
        // The reservation has answered, but the worker is still processing the accepted options.
        await assertConflict(await retry(conflict));
        const progress=await retry({});
        assert.equal(progress.status,202);
        const visible=await progress.json();
        assert.equal(visible.id,job.id);
        assert.equal(visible.status,'running');
      }finally{
        hold.resolve();
        saved=await settled(env,job.id);
      }
      assert.equal(saved.status,'paused');
      assert.equal(runs.length,1);
      assert.deepEqual(runs[0].conversation,[{role:'user',text:first.instruction}]);
      assert.deepEqual(saved.input.conversation,runs[0].conversation);
      assert.equal(saved.state.retries.length,1);
      const control=JSON.parse(await readFile(join(env.FORMBENCH_JOB_DIR,job.id,'control.json'),'utf8'));
      assert.equal(control.pauseAfterAttempt,first.pauseAfterAttempt);
    });
  }
});

test('retry keeps API-only jobs and unrelated legacy service failures on the API',async t=>{
  const env=await fixture(t);
  for(const row of [
    {policy:'openai-api',error:legacyTPM},
    {error:'OpenAI 连接中断（ECONNRESET）。',olderError:legacyTPM},
    {error:'Incorrect API key provided',status:401}
  ]){
    const {job}=await savedFailure(env,row),providers=[];
    const retry=await designJobs(post(jobsPath+'/'+job.id+'/retry',{}),env,{
      run:async(_request,e)=>{providers.push(nextProvider(e));return paused();}
    });
    assert.equal(retry.status,202);
    const saved=await settled(env,job.id);
    assert.equal(saved.status,'paused');
    assert.deepEqual(providers,['openai-api'],row.error);
    assert.deepEqual(history(saved),[]);
  }
});

test('a new TPM event hands clarification to local with the same prompt and selected settings',async t=>{
  const env=await fixture(t),seen=[],events=[];
  const input={prompt,action:'discuss',provider:'auto',model:'gpt-6-luna',effort:'max'};
  const response=await routedDiscussion(post('/api/design',input),env,{
    sink:(name,event)=>{if(name==='provider.switch')events.push(event);},
    run:async(request,e)=>{
      seen.push({provider:nextProvider(e),input:await request.json()});
      return hasLocalCodex(e)?Response.json({decision:'ready'}):Response.json(newTPM,{status:429});
    }
  });
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{decision:'ready'});
  assert.deepEqual(seen,['openai-api','local-codex'].map(provider=>({provider,input})));
  assert.deepEqual(events,switched('api-rate-limit'));
});

test('new job failover preserves separate TPM and billing reasons, and stops when local quota is exhausted',async t=>{
  const env=await fixture(t);
  for(const row of [
    {error:newTPM,status:429,reason:'api-rate-limit',localExhausted:true},
    {error:{error:'no credits',actionRequired:'api-billing',retryable:false},status:402,reason:'api-quota',localExhausted:false}
  ]){
    const calls=[];
    const response=await designJobs(post(jobsPath,{prompt,provider:'auto'}),env,{run:async(_request,e,_send,job)=>{
      calls.push({id:job.id,provider:nextProvider(e)});
      if(!hasLocalCodex(e))return Response.json(row.error,{status:row.status});
      return row.localExhausted?Response.json({error:'Fixture local limit',quotaExhausted:true,retryable:false},{status:429}):paused();
    }});
    assert.equal(response.status,202);
    const {id}=await response.json(),saved=await settled(env,id);
    assert.deepEqual(calls,['openai-api','local-codex'].map(provider=>({id,provider})));
    assert.deepEqual(history(saved),switched(row.reason));
    assert.equal(saved.status,row.localExhausted?'failed':'paused');
    if(row.localExhausted)assert.equal(saved.result.actionRequired,'providers-exhausted');
  }
});

test('automatic TPM failover stops before starting an incompatible local model or effort',async t=>{
  const env=await fixture(t),providers=[];
  const input={prompt,provider:'auto',model:'gpt-6-luna',effort:'max'};
  const response=await designJobs(post(jobsPath,input),env,{run:async(_request,e)=>{
    providers.push(nextProvider(e));
    env.FORMBENCH_RUN_MODELS['local-codex'][0].efforts=['low'];
    return Response.json(newTPM,{status:429});
  }});
  assert.equal(response.status,202);
  const {id}=await response.json(),saved=await settled(env,id);
  assert.equal(saved.status,'failed');
  assert.equal(saved.result.actionRequired,'model-unavailable');
  assert.deepEqual([saved.model,saved.effort],[input.model,input.effort]);
  assert.deepEqual(providers,['openai-api']);
  assert.deepEqual(history(saved),[]);
});
