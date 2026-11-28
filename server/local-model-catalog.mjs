import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {knownApiModel} from '../run-model-reference.js';
import {poolOwner,primaryOpenAIKey} from './openai-keys.mjs';
import {configuredLocalModel,configuredRunModels,modelOptions} from './run-model-catalog.mjs';

async function localCatalog(env){
 const root=env.CODEX_HOME||join(homedir(),'.codex');
 try{
   const cache=JSON.parse(await readFile(join(root,'models_cache.json'),'utf8'));
   if(Array.isArray(cache.models))return cache.models.filter(m=>m?.visibility==='list').map(m=>({
     id:m.slug,label:m.display_name,efforts:(m.supported_reasoning_levels||[]).map(r=>r.effort),
     defaultEffort:m.default_reasoning_level
   }));
 }catch{}
 return configuredLocalModel(env);
}
async function apiCatalog(env,send){
 const key=primaryOpenAIKey(env);
 if(!key||!env.OPENAI_MODEL)return;
 try{
   const response=await send('https://api.openai.com/v1/models',{
     method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+key}
   });
   if(!response.ok)return;
   const data=await response.json();
   if(Array.isArray(data?.data)){
     const options=data.data.map(m=>knownApiModel(m?.id)).filter(Boolean);
     return options.sort((a,b)=>Number(b.id===env.OPENAI_MODEL)-Number(a.id===env.OPENAI_MODEL)||a.id.localeCompare(b.id));
   }
 }catch{}
}
// One snapshot for capabilities, job creation, and startup recovery in this process.
// A failed listing falls back to the configured API model and is retried sooner.
export function runCatalogLoader(env,{send=fetch,now=Date.now}={}){
 const overrides=configuredRunModels(env),stored={...overrides};
 const scoped={...env,[poolOwner]:env[poolOwner]||env,FORMBENCH_RUN_MODELS:stored};
 let expires=0,pending;
 return async function current(){
   if(now()<expires)return scoped;
   if(!pending)pending=(async()=>{
     const [local,api]=await Promise.all([
       overrides['local-codex']??localCatalog(env),
       overrides['openai-api']??apiCatalog(env,send)
     ]);
     stored['local-codex']=local;
     if(Array.isArray(api))stored['openai-api']=api;
     else if(stored['openai-api']&&!stored['openai-api'].some(row=>row.id===env.OPENAI_MODEL)){
       stored['openai-api']=[...stored['openai-api'],...modelOptions('openai-api',env)];
     }
     expires=now()+(api||!primaryOpenAIKey(env)?15*60000:60000);
     return scoped;
   })().finally(()=>{pending=null});
   return pending;
 };
}
