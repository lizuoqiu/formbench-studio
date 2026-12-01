import {accessSync,constants} from 'node:fs';
import {isAbsolute} from 'node:path';
import {hasLocalCodex,pinApiModel,pinLocalModel,withLocalCodex} from './openai-response.mjs';
import {hasOpenAIKey} from './openai-keys.mjs';
import {mainLocalModel} from './model-settings.mjs';
import {modelOptions} from './run-model-catalog.mjs';
import {assertModelSupported,requestedRun,selectedProvider,validateProviders} from './run-profile.mjs';
import {readDesignPayload} from './design-conversation.mjs';
import {discussionBudget} from './intake-research.mjs';
const bundled='/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
function binary(env){const path=env.FORMBENCH_LOCAL_CODEX_BIN||bundled;if(!isAbsolute(path))return null;try{accessSync(path,constants.X_OK);return path;}catch{return null;}}
const problem=(message,status)=>Object.assign(new Error(message),{status});
export function designProviders(env){const list=[];
 if(!hasLocalCodex(env)&&hasOpenAIKey(env)&&env.OPENAI_MODEL)list.push({id:'openai-api',models:modelOptions('openai-api',env),model:env.OPENAI_MODEL,effort:env.OPENAI_REASONING_EFFORT||'max'});
 if(hasLocalCodex(env)||env.FORMBENCH_ALLOW_LOCAL_CODEX==='1'&&binary(env)){
  const models=modelOptions('local-codex',env);
  list.push({id:'local-codex',model:mainLocalModel,effort:env.FORMBENCH_LOCAL_CODEX_EFFORT||'max',models,
    lunaMax:models.some(entry=>entry.id==='gpt-6-luna'&&entry.efforts.includes('max'))});
 }
 return list;
}
export function jobProvider(job,env){
 const fixed=selectedProvider(job.policy);
 if(fixed==='local-codex'||fixed==='openai-api')return fixed;
 return job.provider??((job.id&&env.FORMBENCH_LOCAL_CODEX_JOB_ID===job.id)||hasLocalCodex(env)?'local-codex':'openai-api');
}
export function checkChoice(choice,env,header){
 const input=typeof choice==='string'||choice===undefined?{provider:choice}:choice;
 const profile=requestedRun(input,header);
 validateProviders(profile,designProviders(env).map(entry=>entry.id),env);
 return profile;
}
export function providerEnv(provider,env,id,policy,pin={}){
 const profile=requestedRun({provider:policy,model:pin.model,effort:pin.effort});
 if(provider==='openai-api'){
  if(hasLocalCodex(env))throw problem('此运行器仅支持本机 Codex。',409);
  if(!profile.model)return env;
  validateProviders({...profile,policy:provider},designProviders(env).map(entry=>entry.id),env);
  return pinApiModel(env,profile.model,profile.effort);
 }
 if(provider!=='local-codex')throw problem('未知的运行方式。',400);
 let scoped=env;
 if(!hasLocalCodex(env)){
  const executable=binary(env);
  if(!executable||(env.FORMBENCH_ALLOW_LOCAL_CODEX!=='1'&&!(id&&id===env.FORMBENCH_LOCAL_CODEX_JOB_ID)))throw problem('当前设备不能运行已选的本机 Codex；任务不会切换到 API。',409);
  scoped=withLocalCodex(env,{binary:executable,effort:env.FORMBENCH_LOCAL_CODEX_EFFORT||'max'});
 }
 assertModelSupported(provider,env,profile);
 return profile.model?pinLocalModel(scoped,profile.model,profile.effort):scoped;
}

// Only new, automatic tasks opt in. Old jobs and explicit selections remain pinned.
export function initialProvider(policy,env){
 if(policy!=='auto')return selectedProvider(policy);
 return designProviders(env)[0]?.id||'openai-api';
}
export function quotaRoute(policy,current,result,env,previousApiFailure=false,pin={}){
 if(policy!=='auto')return null;
 const reason=result.actionRequired;
 if(current==='openai-api'&&(reason==='api-billing'||reason==='api-rate-limit')){
  const rateLimited=reason==='api-rate-limit';
  const prefix=rateLimited?'OpenAI API 已达到速率限制。':'API 额度已用完。';
  if(!designProviders(env).some(entry=>entry.id==='local-codex')){
   if(!rateLimited&&!pin.model)return null;
   return {stop:reason,status:rateLimited?429:402,message:prefix+'请启用兼容的本机 Codex 后继续。'};
  }
  try{assertModelSupported('local-codex',env,pin);}
  catch(error){return {stop:error.actionRequired,status:error.status,message:prefix+error.message};}
  return {next:'local-codex',reason:rateLimited?'api-rate-limit':'api-quota'};
 }
 if(current==='local-codex'){
  const localQuota=result.quotaExhausted===true;
  const localThrottle=result.rateLimited===true;
  if(previousApiFailure&&(localQuota||localThrottle)){
   const api=previousApiFailure==='api-rate-limit'?'OpenAI API 已达到速率限制':'API 额度已用完';
   const local=localQuota?'本机 Codex 的可用额度也已用完':'本机 Codex 的请求也受到限速';
   return {stop:'providers-exhausted',message:api+'，'+local+'。请待服务恢复后继续。'};
  }
  if(localQuota)return {stop:'codex-quota',message:'本机 Codex 的可用额度已用完，本次任务已停止。'};
 }
 return null;
}
export async function routedDiscussion(request,env,{run,sink}={}){
 const started=Date.now();
 const {input,text:body}=await readDesignPayload(request);
 const profile=checkChoice(input,env,request.headers.get('X-Formbench-Provider'));
 const {policy}=profile;
 let provider=initialProvider(policy,env),previousApiFailure;
 for(;;){
   const scoped=providerEnv(provider,env,undefined,policy,profile);
   // A handoff may qualify for the local research budget, but time already
   // spent on the API is part of that same request.
   const remaining=discussionBudget(scoped).total-(Date.now()-started);
   const signal=input.action==='discuss'?AbortSignal.any([request.signal,AbortSignal.timeout(Math.max(1,remaining))]):request.signal;
   const r=new Request(request.url,{method:request.method,headers:request.headers,signal,body});
   const out=await run(r,scoped);
   if(out.ok){sink?.('discussion.finish',{provider,statusCode:out.status});return out;}
   const data=await out.clone().json().catch(()=>({})),route=quotaRoute(policy,provider,data,env,previousApiFailure,profile);
   if(route?.next){sink?.('provider.switch',{from:provider,to:route.next,reason:route.reason});previousApiFailure=route.reason;provider=route.next;continue;}
   sink?.('discussion.stop',{provider,statusCode:out.status,reason:route?.stop||data.actionRequired||'service-error'});
   if(route?.stop)return Response.json({error:route.message,actionRequired:route.stop,retryable:false},{status:route.status||429,headers:{'Cache-Control':'no-store'}});
   return out;
 }
}
