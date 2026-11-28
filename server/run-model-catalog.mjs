// This module is also imported by the Cloudflare Worker. The Node runtime supplies
// refreshed model metadata in its environment; validation never performs network I/O.
import {knownApiModel,staticModelOptions} from '../run-model-reference.js';
import {mainLocalModel} from './model-settings.mjs';

const levels=['low','medium','high','xhigh','max','ultra'];
function normalize(provider,items){
 const result=[],seen=new Set();
 for(const row of items){
   if(!row||typeof row.id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,160}$/.test(row.id)||seen.has(row.id))continue;
   const efforts=levels.filter(level=>Array.isArray(row.efforts)&&row.efforts.includes(level)&&(provider==='local-codex'||level!=='ultra'));
   if(!efforts.length)continue;
   seen.add(row.id);
   result.push({id:row.id,label:typeof row.label==='string'&&row.label.trim()?row.label.trim().slice(0,180):row.id,
     efforts,defaultEffort:efforts.includes(row.defaultEffort)?row.defaultEffort:efforts.at(-1)});
 }
 return result;
}
export function configuredRunModels(env){
 const value=env.FORMBENCH_RUN_MODELS;
 if(typeof value!=='string')return value??{};
 try{return JSON.parse(value)??{}}catch{return {}}
}
export function modelOptions(provider,env={}){
 if(!['local-codex','openai-api'].includes(provider))return [];
 const rows=configuredRunModels(env)[provider];
 if(Array.isArray(rows))return normalize(provider,rows);
 if(provider==='local-codex')return staticModelOptions(provider);
 const id=env.OPENAI_MODEL,defaultEffort=env.OPENAI_REASONING_EFFORT||'max';
 if(!id)return [];
 const known=knownApiModel(id);
 return normalize(provider,[known?{...known,defaultEffort}:{id,efforts:[defaultEffort],defaultEffort}]);
}
export function configuredLocalModel(env){
 const id=mainLocalModel,defaultEffort=env.FORMBENCH_LOCAL_CODEX_EFFORT||'max';
 return normalize('local-codex',[{id,efforts:[defaultEffort],defaultEffort}]);
}
