import {lunaMaxPolicy} from './model-settings.mjs';
import {modelOptions} from './run-model-catalog.mjs';

const problem=(message,status,actionRequired)=>Object.assign(new Error(message),{status,actionRequired});
const providerLabel=id=>id==='local-codex'?'本机 Codex':'OpenAI API';

export function requestedRun(input={},header){
 if(!input||typeof input!=='object'||Array.isArray(input))throw problem('设计请求需要一个 JSON 对象。',400);
 const {provider,model,effort}=input;
 if(header&&provider!==undefined&&header!==provider)throw problem('请求头和请求正文中的运行方式不一致。',400);
 const policy=provider===undefined?header||'auto':provider;
 if(!['auto','openai-api','local-codex',lunaMaxPolicy].includes(policy))throw problem('未知的运行方式。',400);
 const pinned=model!==undefined||effort!==undefined;
 if(pinned&&([model,effort].some(value=>typeof value!=='string'||!value.trim())))
  throw problem('请同时指定模型和推理档位。',400);
 if(pinned&&(model.length>161||effort.length>16))throw problem('模型或推理档位名称无效。',400);
 if(policy===lunaMaxPolicy){
  if(pinned&&(model!=='gpt-6-luna'||effort!=='max'))throw problem('旧版 Luna Max 运行方式只支持 gpt-6-luna / max。',400);
  return {policy,model:'gpt-6-luna',effort:'max'};
 }
 return pinned?{policy,model,effort}:{policy};
}
export const selectedProvider=policy=>policy===lunaMaxPolicy?'local-codex':policy;

export function assertModelSupported(provider,env,{model,effort}){
 if(model&&!modelOptions(provider,env).some(entry=>entry.id===model&&entry.efforts.includes(effort)))
  throw problem(providerLabel(provider)+' 当前不支持选定的模型或档位（'+model+' / '+effort+'）。',409,'model-unavailable');
}

export function validateProviders(profile,providers,env){
 const selected=selectedProvider(profile.policy);
 if(selected==='auto'&&!profile.model)return;
 const available=selected==='auto'?providers:providers.filter(provider=>provider===selected);
 if(!available.length){
  const message=selected==='local-codex'?'本机 Codex 未启用，请从已启动的本机工作台运行。':
    selected==='openai-api'?'当前工作台未配置 OpenAI API。':'当前工作台没有可用的模型服务。';
  throw problem(message,409,'provider-unavailable');
 }
 for(const provider of available)assertModelSupported(provider,env,profile);
}
