import test from 'node:test';import assert from 'node:assert/strict';
import {generateKeyPair,SignJWT} from 'jose';import {makeWorker} from './worker.mjs';
test('only valid app tokens for this Access policy can dispatch same-origin requests',async()=>{
 const {privateKey,publicKey}=await generateKeyPair('RS256');const env={ACCESS_ISSUER:'https://test.cloudflareaccess.com',ACCESS_AUD:'research'};
 const sign=(aud,type='app',exp='1h')=>new SignJWT({type}).setProtectedHeader({alg:'RS256'}).setIssuer(env.ACCESS_ISSUER).setAudience(aud).setExpirationTime(exp).sign(privateKey);
 let calls=0;const worker=makeWorker({keys:()=>publicKey,generate:()=>{calls++;return new Response('test');}});
 const run=(token,origin='https://example.org',path='/api/design',config=env)=>worker.fetch(new Request('https://example.org'+path,{method:'POST',body:JSON.stringify({prompt:'Fixture device'}),headers:{Origin:origin,'Content-Type':'application/json',...(token?{'Cf-Access-Jwt-Assertion':token}:{})}}),config).then(x=>x.status);
 assert.equal(await run(null),403);assert.equal(await run('forged'),403);assert.equal(await run(await sign('other')),403);assert.equal(await run(await sign('research','org')),403);assert.equal(await run(await sign('research','app',1)),403);
 const valid=await sign('research');assert.equal(await run(valid,'https://elsewhere.org'),403);assert.equal(await run(valid,undefined,'/api/cart'),400);assert.equal(await run(valid,undefined,undefined,{}),503);assert.equal(calls,0);assert.equal(await run(valid),200);assert.equal(calls,1);
 for(const provider of ['local-codex','local-codex-luna-max']){
  const request=new Request('https://example.org/api/design',{method:'POST',body:JSON.stringify({prompt:'Fixture device'}),headers:{Origin:'https://example.org','Content-Type':'application/json','Cf-Access-Jwt-Assertion':valid,'X-Formbench-Provider':provider}});
  const rejected=await worker.fetch(request,env);
  assert.equal(rejected.status,409);assert.match((await rejected.json()).error,/本机/);
 }
 assert.equal(calls,1);
 const read=(path,token)=>worker.fetch(new Request('https://example.org'+path,{headers:token?{'Cf-Access-Jwt-Assertion':token}:{}}),env);
 assert.equal((await read('/api/capabilities')).status,403);assert.deepEqual(await (await read('/api/capabilities',valid)).json(),{ai:false,catalog:false,cart:'manual',intakeResume:'unavailable'});
 assert.equal((await read('/api/auth/status')).status,403);assert.deepEqual((await (await read('/api/auth/status',valid)).json()).authenticated,false);
});

test('Worker validates the JSON project settings and passes the selected API pair to every Responses call',async()=>{
 const {privateKey,publicKey}=await generateKeyPair('RS256');
 const env={ACCESS_ISSUER:'https://test.cloudflareaccess.com',ACCESS_AUD:'research',OPENAI_API_KEY:'fixture',OPENAI_MODEL:'default-api',
   FORMBENCH_RUN_MODELS:{'openai-api':[{id:'fixture-api',efforts:['low','high'],defaultEffort:'low'}]}};
 const token=await new SignJWT({type:'app'}).setProtectedHeader({alg:'RS256'}).setIssuer(env.ACCESS_ISSUER)
   .setAudience(env.ACCESS_AUD).setExpirationTime('1h').sign(privateKey);
 const calls=[];
 const {requestOpenAI,routineLookupEnv}=await import('./openai-response.mjs');
 const {openAIKeyPool}=await import('./openai-keys.mjs');
 const worker=makeWorker({keys:()=>publicKey,generate:async(r,e)=>{
   assert.equal((await r.json()).prompt,'Fixture device');
   assert.equal(openAIKeyPool(e),openAIKeyPool(env));
   const send=async(_url,opts)=>{calls.push(JSON.parse(opts.body));return Response.json({output:[]});};
   for(const [scope,body] of [[e,{model:'default-api',reasoning:{effort:'low',summary:'auto'}}],[routineLookupEnv(e),{model:'default-lookup'}]])
     await requestOpenAI(send,scope,{method:'POST',body:JSON.stringify(body)});
   return Response.json({ok:true});
 }});
 const dispatch=(selection,header)=>worker.fetch(new Request('https://example.org/api/design',{method:'POST',
   headers:{Origin:'https://example.org','Content-Type':'application/json','Cf-Access-Jwt-Assertion':token,...(header?{'X-Formbench-Provider':header}:{})},
   body:JSON.stringify({prompt:'Fixture device',...selection})}),env);
 const pair={model:'fixture-api',effort:'high'};
 for(const provider of ['openai-api','auto'])assert.equal((await dispatch({provider,...pair})).status,200);
 assert.equal(calls.length,4);
 assert.ok(calls.every(b=>b.model===pair.model&&b.reasoning.effort===pair.effort));
 assert.equal(calls[0].reasoning.summary,'auto');
 for(const [selection,status] of [
   [{provider:'local-codex',...pair},409],[{provider:'invalid',...pair},400],
   [{provider:'openai-api',...pair,effort:'ultra'},409],[{provider:'auto',model:pair.model},400],
   [{provider:'openai-api',effort:pair.effort},400],
 ]) assert.equal((await dispatch(selection)).status,status);
 assert.equal((await dispatch({provider:'local-codex',...pair},'openai-api')).status,400);
 assert.equal(calls.length,4);
});
