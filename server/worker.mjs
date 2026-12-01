import {readDesignPayload} from './design-conversation.mjs';
import {requestedRun,validateProviders} from './run-profile.mjs';
import {pinApiModel} from './openai-response.mjs';
import {hasOpenAIKey} from './openai-keys.mjs';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {design} from './design.mjs';
import {catalog} from './catalog.mjs';
import {createHandoff} from './cart.mjs';
import {accounts,isAccountRoute} from './accounts.mjs';
import {capabilities,buyerAction} from './runtime.mjs';
const keySets=new Map();
function signingKeys(issuer){if(!keySets.has(issuer))keySets.set(issuer,createRemoteJWKSet(new URL('/cdn-cgi/access/certs',issuer)));return keySets.get(issuer);}
const error=(message,status)=>Response.json({error:message},{status,headers:{'Cache-Control':'no-store'}});
export function makeWorker({keys=signingKeys,generate=design,search=catalog,cart=createHandoff}={}){return {async fetch(request,env){
 const url=new URL(request.url);
 if(!url.pathname.startsWith('/api/'))return env.ASSETS.fetch(request);
 const account=isAccountRoute(url.pathname),caps=url.pathname==='/api/capabilities';
 const handler=account?accounts:caps?async(_r,e)=>{const info=capabilities(e);return Response.json({...await info.json(),intakeResume:'unavailable'},{headers:info.headers});}:url.pathname==='/api/design'?(request,e)=>generate(request,{...e,FORMBENCH_PROCUREMENT_CHANNEL:'taobao'}):url.pathname==='/api/catalog'?search:url.pathname==='/api/cart'?(r,e)=>buyerAction(r,e,'cart',cart):null;
 if(!handler)return error('此接口仅在本机可用，或不存在。',404);
 if(!account&&request.method!==(caps?'GET':'POST'))return error('不支持此方法。',405);
 const issuer=env.ACCESS_ISSUER,audience=env.ACCESS_AUD;
 if(!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer||'')||!audience)return error('尚未配置团队访问控制。',503);
 const token=request.headers.get('Cf-Access-Jwt-Assertion');
 if(!token)return error('请先通过团队登录。',403);
 try{const {payload}=await jwtVerify(token,keys(issuer),{issuer,audience,algorithms:['RS256'],requiredClaims:['exp','iss','aud']});if(payload.type!=='app')throw Error();}catch{return error('团队访问凭证无效。',403);}
 if(account||caps)return handler(request,env);
 if(request.headers.get('Origin')!==url.origin)return error('请从本站发起设计请求。',403);
 if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return error('需要 JSON 格式的设计说明。',415);
 let scoped=env;
 if(url.pathname==='/api/design'){
  try{
   const {input,text}=await readDesignPayload(request);
   const profile=requestedRun(input,request.headers.get('X-Formbench-Provider'));
   const available=hasOpenAIKey(env)&&env.OPENAI_MODEL?['openai-api']:[];
   validateProviders(profile,available,env);
   if(profile.model)scoped=pinApiModel(env,profile.model,profile.effort);
   request=new Request(request.url,{method:request.method,headers:request.headers,signal:request.signal,body:text});
  }catch(e){return error(e.message,e.status||400);}
 }
 return handler(request,{...scoped,PUBLIC_WORKER:'1',ACCESS_PROTECTED:'1'});
}};}
export default makeWorker();
