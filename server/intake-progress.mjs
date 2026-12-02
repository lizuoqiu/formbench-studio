// One server-owned checkpoint per exact discussion turn. The browser carries the
// opaque project identifier and the usual signed transcript, never research state.
import {readDesignPayload} from './design-conversation.mjs';
import {routeAssessmentVersion} from './intake-route-assessment.mjs';
import {poolOwner} from './openai-keys.mjs';

const checkpoint=Symbol('server intake checkpoint');
const uuid=/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const active=new WeakMap();
// Cancel can arrive before /api/design has finished resolving the model catalog.
// A short-lived tombstone covers late copies of that exact browser request.
const cancellations=new WeakMap();
const encoder=new TextEncoder();
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

function canonical(value){
 return JSON.stringify(value,(_name,item)=>item&&typeof item==='object'&&!Array.isArray(item)
  ?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
}
async function digest(value){
 const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(canonical(value)));
 return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
export function intakeOwner(request,env){
 const account=request.headers.get('Cookie')?.match(/(?:^|;\s*)fb_session=([a-f\d]{64})(?=;|$)/i)?.[1]||'';
 return digest([new URL(request.url).origin,env.FORMBENCH_INTAKE_ACCESS,account]);
}
async function turnKey(request,input,env){
 if(typeof input.intakeSessionId!=='string'||!uuid.test(input.intakeSessionId))throw Object.assign(Error('讨论草稿编号无效。'),{status:400});
 const owner=await intakeOwner(request,env);
 if(input.intakeOwner!=null&&input.intakeOwner!==owner)
  throw Object.assign(Error('当前账号或连接已更改。请重新打开工作台。'),{status:409,actionRequired:'intake-owner-changed'});
 // A rotated signing secret cannot revive a reply signed by an old backend.
 return digest(['intake-turn-v3-wireless-fact-goals',env.FORMBENCH_INTAKE_SECRET||'',owner,
  request.headers.get('X-Formbench-Provider')||'',input]);
}

export async function loadIntakeClarification(_ctx,env){
 const bound=env?.[checkpoint];
 return bound?(await bound.store.read(bound.key))?.clarification??null:null;
}
export async function saveIntakeClarification(_ctx,value,env){
 const bound=env?.[checkpoint];
 if(bound)await bound.store.update(bound.key,doc=>{bound.signal.throwIfAborted();return {...doc,clarification:value};});
}
export async function loadIntakeProgress(_ctx,requirements,env){
 const bound=env?.[checkpoint];
 if(!bound)return null;
 const doc=await bound.store.read(bound.key);
 return doc?.requirementsHash===await digest(requirements)?doc.progress??null:null;
}
export async function saveIntakeProgress(_ctx,requirements,progress,env){
 const bound=env?.[checkpoint];
 if(!bound)return;
 const requirementsHash=await digest(requirements);
 await bound.store.update(bound.key,doc=>{
   bound.signal.throwIfAborted();
   const prev=doc.requirementsHash===requirementsHash?doc.progress:null;
   return {...doc,requirementsHash,progress:{...prev,...progress,units:{...prev?.units,...progress.units}}};
 });
}

function stoppedBeforeStart(store){
 if(!cancellations.has(store))cancellations.set(store,new Map());
 const recent=cancellations.get(store),now=Date.now();
 for(const [key,expires] of recent)if(expires<=now)recent.delete(key);
 return recent;
}
function requests(store){
 if(!active.has(store))active.set(store,new Map());
 return active.get(store);
}
function response(snapshot){return new Response(snapshot.text,{status:snapshot.status,headers:snapshot.headers});}
async function complete(request,env,store,key,controller,run){
 const found=await store.read(key);
 controller.signal.throwIfAborted();
 if(found?.result){
  const review=found.progress?.review;
  const recheck=review?.rejected?.length&&review.assessmentVersion!==routeAssessmentVersion&&
    JSON.parse(found.result.text).decision==='unresolved';
  if(!recheck)return found.result;
 }
 const scoped={...env,[poolOwner]:env[poolOwner]||env,[checkpoint]:{store,key,signal:controller.signal}};
 // A TCP disconnect detaches the caller; explicit cancellation still reaches
 // the provider. Its normal stage and total timeouts remain in force.
 const out=await run(new Request(request,{signal:controller.signal}),scoped);
 const snapshot={text:await out.text(),headers:Array.from(out.headers),status:out.status};
 if(out.ok){
  const answer=JSON.parse(snapshot.text);
  const market=answer.intake?.componentResearch?.supplyComparison;
  const pendingCatalog=answer.decision==='unresolved'&&market?.channel==='taobao'&&['setup-required','permission-required','configuration-error','temporarily-unavailable','details-withheld','login-required','verification-required','browser-permission-required','browser-attention-required','browser-unavailable'].includes(market.status);
  if(!pendingCatalog&&['ask','ready','unresolved'].includes(answer.decision)){
   await store.update(key,doc=>{controller.signal.throwIfAborted();return {...doc,result:snapshot};});
  }
 }
 return snapshot;
}
export async function runIntakeRequest(request,env,run){
 const store=env.FORMBENCH_INTAKE_STORE;
 if(!store)return run(request,env);
 const {input}=await readDesignPayload(request.clone());
 if(input?.action!=='discuss'||input.intakeSessionId==null)return run(request,env);
 const key=await turnKey(request,input,env), inflight=requests(store);
 if(stoppedBeforeStart(store).has(key))return json({error:'本轮需求讨论已取消。',actionRequired:'intake-cancelled',retryable:false},409);
 let task=inflight.get(key);
 if(!task){
  const controller=new AbortController();
  task={controller,promise:complete(request,env,store,key,controller,run).finally(()=>inflight.delete(key))};
  inflight.set(key,task);
 }
 return response(await task.promise);
}
export async function cancelIntakeRequest(request,env){
 const store=env.FORMBENCH_INTAKE_STORE;
 if(!store)return json({error:'此后端未启用可恢复的需求讨论。'},409);
 try{
  const {input}=await readDesignPayload(request);
  if(input?.action!=='discuss')return json({error:'需要当前讨论请求才能取消。'},400);
  const key=await turnKey(request,input,env),task=requests(store).get(key);
  if(task)task.controller.abort();
  else stoppedBeforeStart(store).set(key,Date.now()+60_000);
  return json({cancelled:!!task});
 }catch(error){return json({error:error.message,...(error.actionRequired?{actionRequired:error.actionRequired}:{})},error.status||500);}
}
