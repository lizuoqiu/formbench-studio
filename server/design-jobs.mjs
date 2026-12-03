import {mkdir,readdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {sameCadData} from './compiled-solid.mjs';
import {design} from './design.mjs';
import {requiresTwoPiecePrint} from './design-deliverables.mjs';
import {saveFabricationRelease,readFabricationRelease} from './fabrication-release.mjs';
import {reviewDraftBrowser} from './draft-browser.mjs';
import {answerBeforeStarting,designHistory,pendingDesignQuestion,readDesignPayload,readDesignRequest} from './design-conversation.mjs';
import {clearBillingFailure,isApiRateLimitFailure} from './openai-response.mjs';
import {resetOpenAIKeyPool} from './openai-keys.mjs';
import {bindJobForgeTools} from './forge-workflow-tools.mjs';

import {jobProvider,checkChoice,providerEnv,initialProvider,quotaRoute} from './design-provider.mjs';
import {requestedRun} from './run-profile.mjs';
import {debugSink} from './debug-log.mjs';
import {observeRun} from './run-events.mjs';
const active=new Map();
const queued=new Map();
const retrying=new Map();
const retryConflict=()=>response({error:'任务正在按已接受的参数运行。本次修改未应用，请在任务暂停后重新提交。'},409);
const root=env=>env.FORMBENCH_JOB_DIR||join(homedir(),'.formbench','design-jobs');
const file=(env,id,name='job.json')=>join(root(env),id,name);
const response=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const activeCheckpoint=job=>job.state.revisionScope==='fabrication'?job.state.fabricationRun:job.state;
const checkpoint=job=>JSON.stringify([activeCheckpoint(job)?.nextAttempt||0,!!job.state.selection,Object.keys(job.state.sources||{}).length,Object.values(job.state.sources||{}).filter(r=>r?.reconstruction).length,activeCheckpoint(job)?.rounds?.length||0]);
async function atomic(path,value){await writeFile(path+'.tmp',JSON.stringify(value));await rename(path+'.tmp',path);}
async function readPreviewCad(job,env){
  const data=await readFile(file(env,job.id,job.state.revisionScope==='fabrication'?'fabrication-draft-cad.json':'cad.json'));
  if(!sameCadData(JSON.parse(data).cadPlan,activeCheckpoint(job)?.candidate?.cadPlan))
    throw Object.assign(new Error('这一轮尚未生成可用的 CAD。旧版本已保留，不作为本轮预览。'),{status:409});
  return data;
}
async function pauseRequested(env,id,attempt){
  try{const control=JSON.parse(await readFile(file(env,id,'control.json'),'utf8'));return Number.isInteger(control.pauseAfterAttempt)&&attempt>=control.pauseAfterAttempt;}
  catch(error){if(error.code==='ENOENT')return false;throw error;}
}
async function savedCheckpoint(job,env){
  const round=activeCheckpoint(job)?.rounds?.at(-1);
  if(job.status!=='running'||!round)return false;
  if(job.state.revisionScope==='fabrication'&&(round.release||round.attempt>=job.state.fabricationRun.stopAfterAttempt)){
    job.status='paused';job.result={paused:true,actionRequired:round.release?'fabrication-ready':'fabrication-review',
      error:round.release?'装配与打印文件检查通过，整机功能仍待验证。':'本次加工续修已结束，未通过的测量和增量草稿已保存。'};
    job.progress={stage:'paused',attempt:round.attempt,message:job.result.error};
    await atomic(file(env,job.id),job);return true;
  }
  if(!round.issues?.length)return false;
  const diagnostic=round.issueDelta?.decision==='diagnose'&&job.state.diagnosisAcknowledgedAt!==round.attempt;
  if(!diagnostic&&!await pauseRequested(env,job.id,round.attempt))return false;
  job.status='paused';job.result=diagnostic?{paused:true,error:round.issueDelta.reason,actionRequired:'workflow-diagnosis'}:
    {paused:true,error:'第 '+round.attempt+' 轮检查已完成，按要求暂停后续修订。'};
  job.progress={stage:'paused',attempt:round.attempt,message:job.result.error};
  await atomic(file(env,job.id),job);return true;
}
function publicJob(job){
  const current=activeCheckpoint(job)||job.state;
  const repairCandidate=job.result?.repairCandidate||(current.candidate?{design:current.candidate,issues:current.issues||[job.result?.error||'任务中断，需继续检查。']}:undefined);
  const progress=job.status==='needs-revision'?{...job.progress,stage:'needs-revision',message:'本轮修订已结束，草稿与未解决的问题已保存。'}:
    job.status==='failed'?{...job.progress,stage:'failed',message:'任务中断，已保存的进度可以继续。'}:job.progress;
  const {model,effort}=requestedRun({provider:job.policy,model:job.model,effort:job.effort});
  return {id:job.id,provider:job.provider,policy:job.policy,...(model?{model,effort}:{}),status:job.status,progress,createdAt:job.createdAt,updatedAt:job.updatedAt,
    ...(job.state.revisionScope?{scope:job.state.revisionScope}:{}),
    rounds:(current.rounds||[]).map(r=>({attempt:r.attempt,issues:r.issues,...(r.issueDelta?{issueDelta:r.issueDelta}:{})})),
    ...(job.state.fabricationReleases?.length?{fabrication:job.state.fabricationReleases.at(-1)}:{}),
    ...(current.issueLedger?{issueLedger:current.issueLedger}:{}),
    ...(job.status==='complete'?{...job.result,prompt:job.input.prompt}:{}),...(job.status==='paused'?{error:job.result?.error||job.progress?.message,...(job.result?.actionRequired?{actionRequired:job.result.actionRequired}:{})}:{}),...(['needs-revision','failed','cancelled'].includes(job.status)?{error:job.result?.error||'任务已停止。',repairCandidate,...(job.result?.actionRequired?{actionRequired:job.result.actionRequired}:{})}:{}),
    ...(current.candidate?{parts:current.candidate.parts.map(({name,model,sourcing})=>({name,model,sourcing}))}:{})};
}
function previousApiFailure(job){
  const handoff=job.state.providerHistory?.findLast(entry=>entry.from==='openai-api'&&entry.to==='local-codex');
  return handoff?.reason||(job.state.apiQuotaExhausted?'api-quota':null);
}
function switchProvider(job,route,sink){
  const event={from:job.provider,to:route.next,reason:route.reason};
  sink?.('provider.switch',event);
  (job.state.providerHistory??=[]).push({...event,at:new Date().toISOString()});
  if(route.reason==='api-quota')job.state.apiQuotaExhausted=true;
  job.provider=route.next;
  clearBillingFailure(job.state);
  job.state.serviceRetries=0;
  job.progress={stage:'switching',message:'正在接续已保存的工作'};
}
function failedApiRateLimit(job){
  if(job.status!=='failed'||job.policy!=='auto'||job.provider!=='openai-api')return false;
  const result=job.result;
  if(result?.actionRequired==='api-rate-limit')return true;
  // If the fallback originally lost model support, try it again once explicitly requested.
  if(result?.actionRequired==='model-unavailable'){
    const last=job.state.serviceFailures?.at(-1);
    return last?.provider==='openai-api'&&last.actionRequired==='api-rate-limit';
  }
  // Older streaming errors were stored as 502 text without a machine reason.
  return !!result&&!result.actionRequired&&isApiRateLimitFailure(result.error);
}
function start(job,env,run=design){
  if(active.has(job.id))return;
  if(queued.has(job.id)){clearTimeout(queued.get(job.id));queued.delete(job.id);}
  job.provider=jobProvider(job,env);
  const sink=debugSink(env,job.id);
  const fabrication=job.state.revisionScope==='fabrication';
  const workState=fabrication?{...job.state.fabricationRun,selection:job.state.selection,sources:job.state.sources,
    bomHandoff:job.state.bomHandoff,deliveryBaseline:job.state.deliveryBaseline}:job.state;
  const cadFile=fabrication?'fabrication-draft-cad.json':'cad.json';
  sink?.('job.start',{provider:job.provider,stage:job.progress.stage,attempt:workState.nextAttempt||1,...(fabrication?{kind:'fabrication'}:{})});
  const before=checkpoint(job);
  const controller=new AbortController();
  const resumedAttempt=workState.draft?.attempt;
  let writing=Promise.resolve(),compiled=null,continueRun=false;
  const save=()=>{
    if(fabrication){
      const {selection,sources,bomHandoff,deliveryBaseline,compiled,...saved}=workState;
      job.state.fabricationRun=saved;
    }
    const {compiled:_compiled,...state}=job.state,current=workState.compiled;
    const snapshot={...job,state,updatedAt:new Date().toISOString()};
    writing=writing.then(async()=>{
      if(current&&current!==compiled){await atomic(file(env,job.id,cadFile),current);compiled=current;}
      await atomic(file(env,job.id),snapshot);
    });
    return writing;
  };
  const progress=async event=>{
    const {record,...visible}=event;
    job.progress=visible;
    await save();
    sink?.('job.checkpoint',{...visible,provider:job.provider,assets:Object.keys(job.state.sources||{}).length});
    if(fabrication&&(event.stage==='repairing'||event.stage==='fabrication-ready')){
      const round=workState.rounds?.at(-1);
      if(round)sink?.('fabrication.result',{attempt:round.attempt,open:round.issues.length,status:round.release?'verified':'repair',version:round.release?.version});
    }else if(!fabrication&&(event.stage==='repairing'||event.stage==='complete')){
      const d=job.state.rounds?.at(-1)?.issueDelta;
      if(d)sink?.('review.result',{attempt:event.attempt,decision:d.decision,open:d.openCount,closed:d.closed?.length,added:d.opened?.length,regressed:d.reopened?.length});
    }
  };
  const loadCompiled=async(attempt,plan)=>{
    if(attempt!==resumedAttempt)return null;
    try{
      const saved=JSON.parse(await readFile(file(env,job.id,cadFile),'utf8'));
      // Compare as persisted JSON so rotation components of -0 and 0 agree.
      if(!sameCadData(saved.cadPlan,plan)||saved.bodies?.length!==plan.bodies.length||typeof saved.engine!=='string')return null;
      compiled=saved;
      return saved;
    }catch{return null;}
  };
  active.set(job.id,{controller,job});
  const request=new Request('http://127.0.0.1/api/design',{method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify(job.input)});
  Promise.resolve().then(()=>{
    const scoped=observeRun(providerEnv(job.provider,env,job.id,job.policy,job),sink);
    const runEnv=job.provider==='local-codex'?scoped:bindJobForgeTools(scoped,job,save);
    return run(request,runEnv,fetch,{id:job.id,state:workState,scope:job.state.revisionScope,progress,loadCompiled,
      saveFabrication:async payload=>{
        const release=await saveFabricationRelease(join(root(env),job.id),payload,controller.signal);
        controller.signal.throwIfAborted();
        if(release){(job.state.fabricationReleases??=[]).push(release);await save();}
        return release;
      },
      checkBrowser:(candidate,compiled,signal)=>reviewDraftBrowser(candidate,compiled,env,signal),
      shouldPause:attempt=>pauseRequested(env,job.id,attempt)});
  }).then(async out=>{
    job.result=await out.json();
    if(!out.ok){job.state.serviceFailures??=[];job.state.serviceFailures.push({at:new Date().toISOString(),stage:job.progress?.stage,partIndex:job.progress?.partIndex,completed:job.progress?.completed,provider:job.provider,retryable:job.result.retryable,status:out.status,...(job.result.actionRequired?{actionRequired:job.result.actionRequired}:{}),error:job.result.error});}
    const route=!controller.signal.aborted&&!out.ok&&quotaRoute(job.policy,job.provider,job.result,env,previousApiFailure(job),job);
    if(route?.next){
      switchProvider(job,route,sink);
      job.result={continue:true};job.status='running';continueRun=true;return;
    }
    if(route?.stop){job.result={error:route.message,actionRequired:route.stop,retryable:false};job.status='failed';return;}
    const transient=!out.ok&&job.result.actionRequired!=='api-rate-limit'&&(job.result.retryable??[429,500,502,503,504].includes(out.status));
    if(before!==checkpoint(job))job.state.serviceRetries=0;
    continueRun=!controller.signal.aborted&&!job.result.paused&&(job.result.continue===true||(transient&&(job.state.serviceRetries||0)<3));
    if(job.result.continue){job.state.serviceRetries=0;}
    else if(continueRun){job.state.serviceRetries=(job.state.serviceRetries||0)+1;job.progress={stage:'recovering',message:'服务暂时中断，正在自动恢复已保存的设计进度。'};}
    job.status=controller.signal.aborted?'cancelled':job.result.paused?'paused':continueRun?'running':out.ok?'complete':job.result.repairCandidate?'needs-revision':'failed';
    if(job.status==='paused')job.progress={...job.progress,stage:'paused',message:job.result.error};
  }).catch(error=>{job.status=controller.signal.aborted?'cancelled':'failed';job.result={error:error.message,...(error.actionRequired?{actionRequired:error.actionRequired}:{})};})
    .finally(async()=>{try{await save();sink?.(continueRun&&job.status==='running'?'job.continuing':'job.end',{provider:job.provider,status:job.status,reason:job.result?.actionRequired,stage:job.progress.stage,retries:job.state.serviceRetries,attempt:job.state.nextAttempt});}finally{active.delete(job.id);if(continueRun&&job.status==='running'&&!controller.signal.aborted){
      const timer=setTimeout(async()=>{
        queued.delete(job.id);
        try{const saved=JSON.parse(await readFile(file(env,job.id),'utf8'));if(saved.status==='running'&&!await savedCheckpoint(saved,env))start(saved,env,run);}catch{/* A removed job must not restart. */}
      },Math.min(30000,1000*2**(job.state.serviceRetries||0)));queued.set(job.id,timer);timer.unref?.();
    }}});
}
export async function designJobs(request,env,{run=design}={}){
  const path=new URL(request.url).pathname;
  if(path==='/api/design-jobs'&&request.method==='POST'){
    let input,profile;
    try{
      ({input}=await readDesignPayload(request));
      profile=checkChoice(input,env,request.headers.get('X-Formbench-Provider'));
      const ctx=await readDesignRequest(new Request(request.url,{method:'POST',body:JSON.stringify({...input,action:'generate'})}),env);
      if(pendingDesignQuestion(ctx))return response({error:answerBeforeStarting},409);
      if(ctx.intake)input.intake=ctx.intake;
    }catch(e){return response({error:e.message},e.status||400);}
    if(input.forgeProject===undefined && env.FORMBENCH_FORGE_MCP_DEFAULT_PROJECT && !env.FORMBENCH_FORGE_MCP_JOB_ID) {
      input.forgeProject=env.FORMBENCH_FORGE_MCP_DEFAULT_PROJECT;
    }
    const id=randomUUID(),job={id,...profile,provider:initialProvider(profile.policy,env),input:{...input,action:'generate'},state:{},status:'running',createdAt:new Date().toISOString(),progress:{stage:'planning',message:'正在准备设计任务'}};
    await mkdir(join(root(env),id),{recursive:true,mode:0o700});await atomic(file(env,id),job);start(job,env,run);
    return response(publicJob(job),202);
  }
  const match=/^\/api\/design-jobs\/([a-f0-9-]{36})(?:\/(cancel|retry|preview|cad\.json|fabrication|fabrication\.zip))?$/.exec(path);
  if(!match)return response({error:'设计任务不存在。'},404);
  const [,id,action]=match;
  if(action!=='retry'||request.method!=='POST')return existingJob(request,env,run,id,action);
  let raw;
  try{const body=await request.text();raw=body?JSON.parse(body):{};}catch{return response({error:'续修请求需要有效的 JSON。'},400);}
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return response({error:'续修参数无效。'},400);
  const options={};
  if(raw.scope!==undefined){
    if(!['fabrication','product'].includes(raw.scope))return response({error:'未知的续修范围。'},400);
    options.scope=raw.scope;
  }
  if(raw.instruction!==undefined){
    if(typeof raw.instruction!=='string'||!raw.instruction.trim())return response({error:'请填写修改意见。'},400);
    options.instruction=raw.instruction.trim();
  }
  if(raw.pauseAfterAttempt!==undefined)options.pauseAfterAttempt=raw.pauseAfterAttempt;
  // Reserve the write before loading the checkpoint. An empty retry can also
  // observe the accepted request; different revision parameters must be handled explicitly.
  const pending=retrying.get(id);
  if(pending){
    if(Object.keys(options).length&&!isDeepStrictEqual(options,pending.options))return retryConflict();
    return (await pending.result).clone();
  }
  const result=existingJob(request,env,run,id,action,options).finally(()=>retrying.delete(id));
  retrying.set(id,{options,result});
  return (await result).clone();
}
async function existingJob(request,env,run,id,action,options){
  let job;
  try{job=active.get(id)?.job||JSON.parse(await readFile(file(env,id),'utf8'));}
  catch(error){return response({error:'设计任务无法读取。'},error.code==='ENOENT'?404:500);}
  if(request.method==='GET'&&(action==='fabrication'||action==='fabrication.zip'||(action==='cad.json'&&new URL(request.url).searchParams.has('fabrication')))){
    return readFabricationRelease(join(root(env),id),job,request,action);
  }
  if(action==='preview'&&request.method==='GET'){
    const current=activeCheckpoint(job);
    if(job.status!=='paused'||!current?.candidate?.cadPlan)return response({error:'当前没有可查看的暂停草稿。'},409);
    try{await readPreviewCad(job,env);}
    catch(error){return response({error:error.status?error.message:'本轮 CAD 文件无法读取。'},error.status||404);}
    return response({...publicJob(job),preview:{design:current.candidate,attempt:current.rounds?.at(-1)?.attempt,
      cadUrl:'/api/design-jobs/'+id+'/cad.json?preview=1'}});
  }
  if(action==='cad.json'&&request.method==='GET'){
    const preview=job.status==='paused'&&new URL(request.url).searchParams.get('preview')==='1';
    if(job.status!=='complete'&&!preview)return response({error:'CAD 尚未完成评审。'},409);
    try{return new Response(preview?await readPreviewCad(job,env):await readFile(file(env,id,'cad.json')),{headers:{'Content-Type':'application/json','Cache-Control':preview?'no-store':'private, max-age=86400'}});}
    catch(error){return response({error:error.status?error.message:'本轮 CAD 文件无法读取。'},error.status||404);}
  }
  if(action==='cancel'&&request.method==='POST'){
    if(queued.has(id)){clearTimeout(queued.get(id));queued.delete(id);}
    active.get(id)?.controller.abort();job.status='cancelled';job.result={error:'设计任务已取消，已有版本已保存。'};
    if(!active.has(id))await atomic(file(env,id),job);
    return response(publicJob(job));
  }
  if(action==='retry'&&request.method==='POST'){
    if(active.has(id)||queued.has(id)){
      const accepted=job.state.retries?.at(-1)?.options;
      if(Object.keys(options).length&&!isDeepStrictEqual(options,accepted))return retryConflict();
      return response(publicJob(job),202);
    }
    const {instruction,pauseAfterAttempt}=options,scope=options.scope??job.state.revisionScope;
    const baseAttempt=job.state.draft?.attempt||job.state.rounds?.at(-1)?.attempt;
    const raw=job.state.draft?.value||job.state.lastDraft,prior=job.state.fabricationRun;
    if(scope==='fabrication'&&(!baseAttempt||!raw?.cadPlan?.bodies?.length||!job.state.selection?.parts?.length||
        job.state.bomHandoff?.cadReadiness!=='ready'||!requiresTwoPiecePrint(job.state.deliveryBaseline)))
      return response({error:'加工续修需要已核对的 BOM、两件式外壳交付约定和已保存的 CAD 草稿。'},409);
    if(scope==='fabrication'&&instruction!==undefined)return response({error:'加工续修沿用已确认的设计范围，新增需求请使用完整设计流程。'},400);
    if(scope==='fabrication'&&job.status==='paused'&&prior?.baseAttempt===baseAttempt&&prior?.rounds?.at(-1)?.release)
      return response(publicJob(job));
    const nextAttempt=(scope==='fabrication'?(prior?.baseAttempt===baseAttempt?prior.nextAttempt:baseAttempt):job.state.nextAttempt)||1;
    if(pauseAfterAttempt!==undefined&&(!Number.isInteger(pauseAfterAttempt)||pauseAfterAttempt<nextAttempt))return response({error:'停止轮次不能早于下一轮。'},400);
    const handoff=failedApiRateLimit(job)?quotaRoute(job.policy,job.provider,{actionRequired:'api-rate-limit'},env,false,job):null;
    if(handoff?.stop)return response({error:handoff.message,actionRequired:handoff.stop,retryable:false},handoff.status||409);
    if(instruction!==undefined){
      if(job.input.intake)return response({error:'新增要求需要重新确认。请返回工作台，在需求访谈中提交修改。保留现有要求时可以直接重试。',actionRequired:'intake-required'},409);
      const input={...job.input,conversation:[...(job.input.conversation||[]),{role:'user',text:instruction}]};
      try{await readDesignRequest(new Request(request.url,{method:'POST',body:JSON.stringify(input)}),env);}catch(error){return response({error:error.message},error.status||400);}
      job.input=input;delete job.state.repair;delete job.state.draft;delete job.state.generationRecovery;
    }
    if(scope==='fabrication'){
      if(prior?.baseAttempt!==baseAttempt){
        job.state.fabricationRun={baseAttempt,nextAttempt:baseAttempt,draft:{...job.state.draft,value:raw,attempt:baseAttempt},
          lastDraft:raw,rounds:[],issues:[]};
      }
      // A restart resumes this checkpoint. A new explicit retry grants at most five further design revisions.
      job.state.fabricationRun.stopAfterAttempt=nextAttempt+(job.state.fabricationRun.rounds.length?4:5);
      job.state.revisionScope='fabrication';
    }else if(scope==='product')delete job.state.revisionScope;
    if(pauseAfterAttempt!==undefined)await atomic(file(env,id,'control.json'),{pauseAfterAttempt});
    else await rm(file(env,id,'control.json'),{force:true});
    if(jobProvider(job,env)!=='local-codex'&&(job.result?.actionRequired==='api-billing'||job.state.billingRequired))resetOpenAIKeyPool(env);
    if(job.state.rounds?.at(-1)?.issueDelta?.decision==='diagnose')job.state.diagnosisAcknowledgedAt=job.state.rounds.at(-1).attempt;
    job.state.retries??=[];job.state.retries.push({at:new Date().toISOString(),status:job.status,nextAttempt:job.state.nextAttempt||1,error:job.result?.error||'',...(Object.keys(options).length?{options}:{})});
    // Keep the monotonically increasing round and its failure history.
    // The loop decides when a design passes; a slice ending is not completion.
    if(handoff?.next)switchProvider(job,handoff,debugSink(env,job.id));
    else {clearBillingFailure(job.state);job.state.serviceRetries=0;}
    job.status='running';delete job.result;
    await atomic(file(env,id),job);start(job,env,run);return response(publicJob(job),202);
  }
  if(request.method!=='GET'||action)return response({error:'不支持此操作。'},405);
  if(job.status==='running'&&!active.has(id)&&!queued.has(id)&&!await savedCheckpoint(job,env))start(job,env,run);
  const visible=publicJob(job);
  if(job.status==='complete'&&job.result?.revisionIntake&&new URL(request.url).searchParams.get('revision')==='1'){
    visible.conversation=designHistory(job.input.conversation||[]);
  }
  if(job.status==='paused'){
    try{await readPreviewCad(job,env);visible.previewAvailable=true;}
    catch{visible.previewAvailable=false;}
  }
  return response(visible);
}

// A viewer is not a scheduler: restore only unfinished jobs on server startup.
export async function resumeRunningJobs(env,{run=design}={}){
 let dirs;try{dirs=await readdir(root(env),{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}
 const ids=[];for(const d of dirs){if(!d.isDirectory()||!/^[a-f0-9-]{36}$/.test(d.name)||active.has(d.name)||queued.has(d.name))continue;
  try{const job=JSON.parse(await readFile(file(env,d.name),'utf8'));if(job.id!==d.name||job.status!=='running'||await savedCheckpoint(job,env))continue;start(job,env,run);ids.push(job.id);}
  catch(e){console.warn('Formbench: could not restore job',d.name,e.code||e.name);}}return ids;
}
