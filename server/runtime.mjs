import {catalogConfigured} from './taobao-catalog.mjs';
import {hasOpenAIKey} from './openai-keys.mjs';
import {modelOptions} from './run-model-catalog.mjs';
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
export function capabilities(env){
 const ai=!!(hasOpenAIKey(env)&&env.OPENAI_MODEL),official=!!(env.TAOBAO_APP_KEY&&env.TAOBAO_APP_SECRET);
 const providers=ai?[{id:'openai-api',model:env.OPENAI_MODEL,effort:env.OPENAI_REASONING_EFFORT||'max',models:modelOptions('openai-api',env)}]:[];
 return json({ai,...(ai?{aiProvider:'openai-api',aiModel:env.OPENAI_MODEL,designImages:true,designProviders:providers}:{}),
   catalog:catalogConfigured(env),cart:official?'official':'manual'});
}
export async function buyerAction(request,env,kind,action){if(request.method!=='POST')return json({error:'仅支持 POST。'},405);const body=await request.json().catch(()=>null);if(!body||typeof body!=='object')return json({error:'无效的请求。'},400);
 if(kind==='catalog'&&(typeof body.name!=='string'||!body.name.trim()||body.name.length>200||typeof body.spec!=='string'||body.spec.length>800))return json({error:'无效的零件名称或规格。'},400);
 try{const result=kind==='cart'?await action(body.items,env):await action(body,env,request.signal);return json(result,result.error&&!result.searchUrl?502:200);}catch{return json({error:'请核对商品链接、规格和数量。'},400);}}
