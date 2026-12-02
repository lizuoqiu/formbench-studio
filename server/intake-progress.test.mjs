import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLocalIntakeStore} from './intake-progress-local.mjs';
import {routeAssessmentVersion} from './intake-route-assessment.mjs';
import {intakeOwner,cancelIntakeRequest,runIntakeRequest,loadIntakeClarification,saveIntakeClarification,loadIntakeProgress,saveIntakeProgress} from './intake-progress.mjs';

const prompt='做一个电子旋钮';
const body=(fields={})=>({prompt,action:'discuss',intakeSessionId:crypto.randomUUID(),...fields});
const req=(input,origin='http://127.0.0.1:4181',signal,cookie)=>new Request(origin+'/api/design',{method:'POST',body:JSON.stringify(input),signal,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})}});
const success=()=>Response.json({decision:'ask',question:'希望它控制什么？',intake:{receipt:'signed-by-stage'}});
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'intake-progress-test-')),dir=join(root,'checkpoints');
 t.after(()=>rm(root,{recursive:true,force:true}));
 const start=(subject='owner')=>({FORMBENCH_INTAKE_ACCESS:subject,FORMBENCH_INTAKE_STORE:createLocalIntakeStore(dir)});
 return {dir,start};
}
test('a newer route assessment reopens an old rejection, preserving verified units and then caching the new decision',async t=>{
 const {start}=await fixture(t),input=body(),requirements=[{id:'rotation'}];
 const receipts={sensor:{status:'verified',model:'A7'}};
 await runIntakeRequest(req(input),start(),async(_r,env)=>{
  await saveIntakeProgress({},requirements,{units:receipts,review:{assessmentVersion:routeAssessmentVersion-1,rejected:[{stage:'target-fit'}]}},env);
  return Response.json({decision:'unresolved'});
 });
 const resumed=await runIntakeRequest(req(input),start(),async(_r,env)=>{
  assert.deepEqual((await loadIntakeProgress({},requirements,env)).units,receipts);
  await saveIntakeProgress({},requirements,{review:{assessmentVersion:routeAssessmentVersion,rejected:[]}},env);
  return Response.json({decision:'ready'});
 });
 assert.equal((await resumed.json()).decision,'ready');
 assert.equal((await (await runIntakeRequest(req(input),start(),()=>assert.fail())).json()).decision,'ready');
});
test('fresh instance resumes only unfinished work, reuses final reply, and stores private files',async t=>{
 const {dir,start}=await fixture(t),input=body(),stages=[];
 const requirements=[{id:'rotation'}],ctx={prompt};
 let unavailable=true;
 const research=async(_req,env)=>{
  let normalized=await loadIntakeClarification(ctx,env);
  if(!normalized){stages.push('interpret');normalized={requirements};await saveIntakeClarification(ctx,normalized,env);}
  let state=await loadIntakeProgress(ctx,normalized.requirements,env);
  if(!state?.plan){stages.push('plan');await saveIntakeProgress(ctx,requirements,{plan:['encoder','dial']},env);}
  if(!state?.units?.encoder){stages.push('encoder');await saveIntakeProgress(ctx,requirements,{units:{encoder:{observed:['https://example.org/datasheet'],identity:'AX'}}},env);}
  if(unavailable){unavailable=false;return Response.json({error:'timeout',retryable:true},{status:504});}
  assert.equal(state.units.encoder.identity,'AX');
  assert.deepEqual(state.units.encoder.observed,['https://example.org/datasheet']);
  stages.push('dial');await saveIntakeProgress(ctx,requirements,{units:{dial:{name:'D1'}}},env);
  assert.equal(await loadIntakeProgress(ctx,[{id:'different'}],env),null);
  return success();
 };
 assert.equal((await runIntakeRequest(req(input),start(),research)).status,504);
 const saved=await readdir(dir);assert.equal(saved.length,1);
 assert.equal((await stat(dir)).mode&0o777,0o700);assert.equal((await stat(join(dir,saved[0]))).mode&0o777,0o600);
 assert.equal((JSON.parse(await readFile(join(dir,saved[0]),'utf8'))).result,undefined);
 const result=await runIntakeRequest(req(input),start(),research);
 assert.equal(result.status,200);
 assert.deepEqual(await (await runIntakeRequest(req(input),start(),()=>assert.fail('completed retry used provider'))).json(),await result.json());
 assert.deepEqual(stages,['interpret','plan','encoder','dial']);
});
test('an incidental disconnect and simultaneous reconnect share the live provider and disk receipts',async t=>{
 const {start}=await fixture(t),env=start(),input=body(),controller=new AbortController();
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 let calls=0;
 const run=async(request,scope)=>{
  calls++;entered.resolve();await release.promise;assert.equal(request.signal.aborted,false);
  await Promise.all(['a','b','c'].map(k=>saveIntakeProgress({},['r'],{units:{[k]:{complete:true}}},scope)));
  assert.deepEqual(Object.keys((await loadIntakeProgress({},['r'],scope)).units).sort(),['a','b','c']);
  return success();
 };
 const first=runIntakeRequest(req(input,undefined,controller.signal),env,run);
 await entered.promise;controller.abort();
 const second=runIntakeRequest(req(input),env,run);
 release.resolve();
 assert.deepEqual(await (await first).json(),await (await second).json());
 assert.equal(calls,1);
});
test('explicit cancellation aborts only this exact tenant/project/turn and preserves completed receipts',async t=>{
 const {start}=await fixture(t),env=start(),input=body(),entered=Promise.withResolvers();
 const run=async(request,scope)=>{
  await saveIntakeProgress({},['r'],{plan:{id:'plan'},units:{ok:{complete:true}}},scope);
  entered.resolve();
  await new Promise(resolve=>request.signal.addEventListener('abort',resolve,{once:true}));
  await assert.rejects(saveIntakeProgress({},['r'],{units:{late:{complete:true}}},scope),{name:'AbortError'});
  return Response.json({error:'cancelled'},{status:409});
 };
 const work=runIntakeRequest(req(input),env,run);await entered.promise;
 const cancel=async(input,owner=env)=> (await cancelIntakeRequest(req(input),owner)).json();
 assert.deepEqual(await cancel({...input,prompt:'different'}),{cancelled:false});
 assert.deepEqual(await cancel(input,{...env,FORMBENCH_INTAKE_ACCESS:'other'}),{cancelled:false});
 assert.deepEqual(await cancel(input),{cancelled:true});
 await work;
 await runIntakeRequest(req(input),start(),async(_r,scope)=>{
  const state=await loadIntakeProgress({},['r'],scope);assert.deepEqual(Object.keys(state.units),['ok']);return success();
 });
});
test('origin, access scope, session cookie, new project and changed turn are independently isolated',async t=>{
 const {start}=await fixture(t),env=start(),input=body(),evaluated=[];
 const run=async(r,scope)=>{assert.equal(await loadIntakeClarification({},scope),null);evaluated.push(r.url);await saveIntakeClarification({},{privacy:'private'},scope);return success();};
 for(const [args,scope] of [
  [[input],env],[[input,'http://127.0.0.1:4271'],env],[[input],{...env,FORMBENCH_INTAKE_ACCESS:'other-user'}],
  [[input,undefined,undefined,'fb_session='+'d'.repeat(64)],env],[[body()],env],[[{...input,conversation:[{role:'user',text:'小一点'}]}],env],
 ])await runIntakeRequest(req(...args),scope,run);
 assert.equal(evaluated.length,6);
 await assert.rejects(runIntakeRequest(req(body({intakeSessionId:'../other'})),env,run),{status:400});
});

test('a cancel reaching the server before its pending initial POST prevents the provider from starting',async t=>{
 const {start}=await fixture(t),env=start(),input=body();
 assert.deepEqual(await (await cancelIntakeRequest(req(input),env)).json(),{cancelled:false});
 const late=await runIntakeRequest(req(input),env,()=>assert.fail('cancelled turn started'));
 assert.equal(late.status,409);assert.equal((await late.json()).actionRequired,'intake-cancelled');
 assert.equal((await runIntakeRequest(req({...input,intakeTurnId:crypto.randomUUID()}),env,success)).status,200);
});

test('account change after a browser capability read cannot start or cancel research under the new account',async t=>{
 const {start}=await fixture(t),env=start(),input=body();
 input.intakeOwner=await intakeOwner(req(input),env);
 const loggedIn=()=>req(input,undefined,undefined,'fb_session='+'e'.repeat(64));
 await assert.rejects(runIntakeRequest(loggedIn(),env,()=>assert.fail('unexpected account invocation')),{status:409,actionRequired:'intake-owner-changed'});
 const cancel=await cancelIntakeRequest(loggedIn(),env);
 assert.equal(cancel.status,409);assert.equal((await cancel.json()).actionRequired,'intake-owner-changed');
 assert.equal((await runIntakeRequest(req(input),env,success)).status,200);
});
