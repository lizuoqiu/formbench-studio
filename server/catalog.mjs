import {searchTaobao} from './taobao-catalog.mjs';

export async function catalog(request,env,send=fetch){
 const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
 if(request.method!=='POST')return json({error:'需要 POST。'},405);
 const part=await request.json().catch(()=>null);
 if(typeof part?.name!=='string'||!part.name.trim()||part.name.length>200||typeof part.spec!=='string'||part.spec.length>800)return json({error:'无效的零件名称或规格。'},400);
 if(part.query!==undefined&&(typeof part.query!=='string'||!part.query.trim()||part.query.length>280))return json({error:'无效的淘宝搜索词。'},400);
 const query=part.query?.trim()||[part.name.trim(),part.spec.trim()].filter(Boolean).join(' ');
 const result=await searchTaobao(query,env,request.signal,{send});
 return json(result);
}
