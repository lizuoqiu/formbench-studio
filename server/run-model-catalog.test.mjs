import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCatalogLoader} from './local-model-catalog.mjs';
import {modelOptions} from './run-model-catalog.mjs';
import {capabilities} from './runtime.mjs';

test('local catalog selects visible models and the API discovers only listed compatible IDs',async t=>{
 const home=await mkdtemp(join(tmpdir(),'formbench-catalog-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const visible={slug:'gpt-6-luna',display_name:'GPT-6-Luna',visibility:'list',default_reasoning_level:'medium',supported_reasoning_levels:[{effort:'medium'},{effort:'max'}]};
 await writeFile(join(home,'models_cache.json'),JSON.stringify({models:[visible,{...visible,slug:'internal',visibility:'hide'}]}));
 let calls=0,clock=100;
 const env={CODEX_HOME:home,OPENAI_API_KEY:'fixture',OPENAI_MODEL:'gpt-6.2-sol'};
 const read=runCatalogLoader(env,{now:()=>clock,send:async(url,init)=>{
   calls++;assert.equal(url,'https://api.openai.com/v1/models');assert.equal(init.method,'GET');
   assert.equal(init.headers.Authorization,'Bearer fixture');assert.equal(init.redirect,'error');assert.ok(init.signal);
   if(calls===2)return Response.json({error:'temporary'},{status:503});
   return Response.json({data:[{id:'gpt-5.4-2026-03-05'},{id:'gpt-4o-audio-preview'},{id:'gpt-6-made-up'},{id:'gpt-5.4-pro'}]});
 }});
 const [a,b]=await Promise.all([read(),read()]);assert.equal(a,b);assert.equal(calls,1);
 assert.deepEqual(modelOptions('local-codex',a),[{id:'gpt-6-luna',label:'GPT-6-Luna',defaultEffort:'medium',efforts:['medium','max']}]);
 assert.deepEqual(modelOptions('openai-api',a).map(m=>[m.id,m.efforts.at(-1)]),[['gpt-5.4-2026-03-05','xhigh']]);
 const announced=await capabilities(a).json();assert.deepEqual(announced.designProviders[0].models,modelOptions('openai-api',a));
 assert.ok(!JSON.stringify(announced).includes('fixture'));
 await read();assert.equal(calls,1);clock+=16*60_000;
 const stale=await read();assert.equal(calls,2);assert.deepEqual(modelOptions('openai-api',stale).map(m=>m.id),['gpt-5.4-2026-03-05','gpt-6.2-sol']);
 clock+=61_000;await read();assert.equal(calls,3);
 assert.deepEqual(modelOptions('openai-api',a).map(m=>m.id),['gpt-5.4-2026-03-05']);
});

test('listing failure uses the configured API model and a missing local catalog only announces the runner default',async()=>{
 const env={CODEX_HOME:'/unused/formbench-catalog',OPENAI_API_KEY:'fixture',OPENAI_MODEL:'gpt-6-luna',OPENAI_REASONING_EFFORT:'medium'};
 const scoped=await runCatalogLoader(env,{send:async()=>{throw TypeError('offline')}})();
 const api=modelOptions('openai-api',scoped);
 assert.deepEqual(api.map(m=>[m.id,m.defaultEffort]),[['gpt-6-luna','medium']]);assert.ok(!api[0].efforts.includes('ultra'));
 assert.deepEqual(modelOptions('local-codex',scoped).map(m=>m.id),['gpt-6.2-sol']);
 assert.deepEqual(modelOptions('openai-api',{}),[]);
 assert.deepEqual(modelOptions('unrecognized',env),[]);
});

test('declared provider catalogs skip discovery, enforce each relay’s supported levels and respect empty lists',async()=>{
 const entry={id:'test-model',efforts:['low','max','ultra'],defaultEffort:'ultra'};
 const explicit={'openai-api':[entry],'local-codex':[]};
 const env={OPENAI_API_KEY:'fixture',OPENAI_MODEL:'configured-only',FORMBENCH_RUN_MODELS:JSON.stringify(explicit)};
 let calls=0;const scoped=await runCatalogLoader(env,{send:()=>{calls++;throw Error()}})();
 assert.equal(calls,0);assert.deepEqual(modelOptions('local-codex',scoped),[]);
 assert.deepEqual(modelOptions('openai-api',scoped),[{id:'test-model',label:'test-model',efforts:['low','max'],defaultEffort:'max'}]);
});
