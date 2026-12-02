import {staticModelOptions} from './run-model-reference.js';

export const backendNames={'openai-api':'OpenAI API','local-codex':'本机 Codex'};
export function runSelection(input={}){
 input??={};
 const provider=input.provider??input.policy??'auto';
 const procurement=input.procurementMode==='deferred'?{procurementMode:'deferred'}:{};
 if(provider==='local-codex-luna-max')return {provider:'local-codex',model:'gpt-6-luna',effort:'max',...procurement};
 const out={provider,...procurement};
 for(const key of ['model','effort'])if(typeof input[key]==='string'&&input[key])out[key]=input[key];
 return out;
}

// Pages may offer reference combinations for handoff. Only the receiving
// backend can advertise which combinations this account can actually use.
export function providerChoices(caps){
 if(caps.ai===false&&caps.localUrl)return Object.keys(backendNames).map(id=>({id,models:staticModelOptions(id)}));
 return caps.designProviders||[];
}
function commonModels(providers){
 const models=providers[0]?.models||[];
 return models.flatMap(first=>{
  const records=providers.map(p=>p.models.find(m=>m.id===first.id));
  if(records.some(m=>!m))return [];
  const efforts=first.efforts.filter(e=>records.every(m=>m.efforts.includes(e)));
  if(!efforts.length)return [];
  const defaultEffort=records.map(m=>m.defaultEffort).find(e=>efforts.includes(e))||efforts[0];
  return [{...first,efforts,defaultEffort}];
 });
}
export function selectionChoices(caps,selection){
 const all=providerChoices(caps);
 const providers=selection.provider==='auto'?all:all.filter(p=>p.id===selection.provider);
 const models=commonModels(providers);
 const sharedDefault=key=>providers.length&&providers[0][key]&&providers.every(p=>p[key]===providers[0][key])?providers[0][key]:undefined;
 const defaultModel=sharedDefault('model');
 const chosen=models.find(m=>m.id===(selection.model||defaultModel));
 const effortDefault=selection.model?chosen?.defaultEffort:sharedDefault('effort');
 return {providers,models,chosen,defaultModel,effortDefault};
}
export function resolveRunSelection(caps,input){
 const selection=runSelection(input);
 const {providers,chosen}=selectionChoices(caps,selection);
 const handoff=caps.ai===false&&caps.localUrl;
 if(!Object.hasOwn(backendNames,selection.provider)&&selection.provider!=='auto')
  return {error:'无法识别所选服务 '+selection.provider+'。请选择可用服务。'};
 if(!handoff&&selection.provider!=='auto'&&!providers.length)
  return {error:'当前工作台未提供 '+backendNames[selection.provider]+'。'};
 if(selection.model||selection.effort){
  if(!chosen)return {error:selection.model?'当前服务未提供模型 '+selection.model+' 的可选推理档位。':'请先选择模型，再指定推理档位。'};
  const effort=selection.effort||chosen.defaultEffort;
  if(!chosen.efforts.includes(effort))return {error:chosen.label+' 不支持当前推理档位 '+effort+'。请选择可用档位。'};
  return {request:{...selection,model:chosen.id,effort}};
 }
 return {request:selection};
}
