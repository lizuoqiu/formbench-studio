import {requiresWirelessReview} from './intake-route-assessment.mjs';
// Source IDs address the user's contribution. Retain the immediately preceding
// question so a short reply such as “either” keeps its original meaning.
import {validateConnectionPaths,validateCapabilityHandoffs} from './device-connection.mjs';
import {validateComparison,checkDeferredGaps} from './intake-comparison.mjs';
import {primaryOpenAIKey} from './openai-keys.mjs';
const kinds=new Set(['goal','constraint','preference','fact','delegated']);
const encoder=new TextEncoder();
const clean=(value,limit)=>typeof value==='string'&&value.trim()&&value.length<=limit?value.trim():'';
const identifier=value=>typeof value==='string'&&/^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,79}$/u.test(value);

export function intakeSources(ctx){
 const result=[{id:'prompt',answer:ctx.prompt}];
 ctx.history.forEach((turn,index)=>{
  if(turn.role!=='user')return;
  const prior=ctx.history[index-1];
  result.push({id:'turn:'+index,answer:turn.text,...(prior?.role==='assistant'?{question:prior.text}:{}),
   ...(turn.delegated?{delegated:true}:{})});
 });
 return result;
}

export function validateRequirements(rows,ctx){
 if(!Array.isArray(rows)||rows.length>200)throw Error('requirements 应为可按条引用的需求数组。');
 const available=new Map(intakeSources(ctx).map(row=>[row.id,row])),used=new Set();
 return rows.map(row=>{
  if(!identifier(row?.id)||used.has(row.id)||!kinds.has(row.kind)||!clean(row.text,1500)||!clean(row.acceptance,1500))
   throw Error('需求须有唯一 id、已知 kind、明确 text 及可检查的 acceptance。');
  used.add(row.id);
  if(!Array.isArray(row.sourceIds)||!row.sourceIds.length||row.sourceIds.some(id=>!available.has(id)))
   throw Error(row.id+' 只能引用实际提供的 prompt 或用户 turn:N 编号。');
  if(row.kind!=='delegated'&&row.sourceIds.every(id=>available.get(id).delegated))
   throw Error(row.id+' 的来源只表明委托，不能写为用户已选择的要求。');
  return {id:row.id,kind:row.kind,text:row.text.trim(),sourceIds:[...new Set(row.sourceIds)],acceptance:row.acceptance.trim()};
 });
}
function sourceURL(value){
 try{
  if(typeof value!=='string'||value.length>4096)return '';
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password)return '';
  url.hash='';
  return url.href;
 }catch{return '';}
}
export function validateRoutes(rows,observedUrls,{requireImplementation=false,requirements}={}){
 if(!Array.isArray(rows)||rows.length>24)throw Error('routes 应为已调查路线的数组。');
 const observed=new Set(Array.from(observedUrls||[],sourceURL).filter(Boolean)),used=new Set();
 return rows.map(row=>{
  if(!identifier(row?.id)||used.has(row.id)||!clean(row.name,400)||!clean(row.capability,2000)||!clean(row.useImpact,2000))
   throw Error('路线需要唯一 id、name、真实可用的 capability 及 useImpact。');
  used.add(row.id);
  if(!Array.isArray(row.sources)||!row.sources.length||row.sources.length>20)throw Error(row.id+' 缺少实际检索来源。');
  const sources=row.sources.flatMap(source=>{
   const url=sourceURL(source?.url);
   if(!url)throw Error(row.id+' 的来源需要有效的 HTTPS 网址。');
   if(!observed.has(url)){
    if(requireImplementation)return [];
    throw Error(row.id+' 的网址未出现在本轮搜索返回的来源中。');
   }
   return [{url,...(clean(source.title,500)?{title:source.title.trim()}:{})}];
  });
  if(!sources.length)throw Error(row.id+' 缺少实际检索返回的可用来源。');
  const route={id:row.id,name:row.name.trim(),capability:row.capability.trim(),useImpact:row.useImpact.trim(),sources};
  if(!requireImplementation)return route;
  const checkedInterface=(item,field)=>{
   const label=row.id+' '+field+(clean(item?.component,200)?'（'+item.component.trim()+'）':'');
   if(item?.kind==='software'||item?.interfaceKind==='software-delivery')
    throw Error(label+' 只交付软件功能时请写入 softwareDependencies；硬件路线仍需有实际的物理输入、动作或制造接口。');
   if(!item||item.kind==='finished-product'||item.interfaceKind==='finished-result')
    throw Error(label+' 给出的是现成最终结果或缺少可用于自建设备的接口，请改查底层模块。');
   if(!['module','custom-fabrication'].includes(item.kind)||!['signal','command','programmable','mechanical','fabrication'].includes(item.interfaceKind)||
      !clean(item.component,200)||!clean(item.interfaceDescription,900)||!clean(item.projectWork,1200)||!clean(item.interfaceQuote,240)||item.interfaceQuote.trim().length<8)
    throw Error(label+' 需明确这一件器件的接口、可用输入或动作、其资料原文和项目用途。其它关键接口请分别填入 additionalInterfaces。');
   const url=sourceURL(item.sourceUrl);
   if(!url||!sources.some(s=>s.url===url))throw Error(label+' 的接口资料必须是该路线的实际检索来源。');
   return {kind:item.kind,component:item.component.trim(),interfaceKind:item.interfaceKind,
    interfaceDescription:item.interfaceDescription.trim(),projectWork:item.projectWork.trim(),interfaceQuote:item.interfaceQuote,sourceUrl:url};
  };
  const primary=checkedInterface(row.implementation,'implementation');
  if(row.additionalInterfaces!==undefined&&(!Array.isArray(row.additionalInterfaces)||row.additionalInterfaces.length>12))
   throw Error(row.id+' 的 additionalInterfaces 只需列出影响路线能否成立的其它关键物理接口。');
  const additional=(row.additionalInterfaces||[]).map((item,index)=>checkedInterface(item,'additionalInterfaces['+index+']'));
  const software=row.softwareDependencies??[];
  if(!Array.isArray(software)||software.length>12)throw Error(row.id+' 的 softwareDependencies 应为软件服务数组。');
  const softwareDependencies=software.map((item,index)=>{
   const label=row.id+' softwareDependencies['+index+']';
   const type=item?.type||'external-service',url=sourceURL(item?.sourceUrl);
   if(!clean(item?.name,200)||!clean(item.role,800)||!clean(item.acceptance,900))
    throw Error(label+' 需填写软件/服务名、实际用途以及如何在使用端确认结果。');
   if(!['external-service','project-software'].includes(type))throw Error(label+' 需注明外部依赖或项目自写软件。');
   if((type==='external-service'&&!url)||(item.sourceUrl&&(!url||!observed.has(url))))throw Error(label+' 的外部依赖资料网址必须来自实际联网检索；自写软件可以没有网址。');
   return {...(item.type?{type}:{}),name:item.name.trim(),role:item.role.trim(),sourceUrl:url,acceptance:item.acceptance.trim()};
  });
  const physicalRoute={...route,implementation:primary,...(additional.length?{additionalInterfaces:additional}:{}),
   ...(softwareDependencies.length?{softwareDependencies}:{})};
  const context={requirements,observedUrls:observed};
  const connectionPaths=validateConnectionPaths(row,context),capabilityHandoffs=validateCapabilityHandoffs(row,context);
  if(!requirements)return physicalRoute;
  const comparison=validateComparison({...physicalRoute,comparison:row.comparison},requirements);
  checkDeferredGaps(row.id,comparison,capabilityHandoffs);
  return {...physicalRoute,comparison,connectionPaths,capabilityHandoffs};

 });
}

// The client transports the record between stateless calls. Bind its contents
// to the precise transcript prefix, including the design being revised.
async function receiptKey(env){
 const secret=env?.FORMBENCH_INTAKE_SECRET||primaryOpenAIKey(env||{});
 if(!secret)throw Error('需求记录服务未配置签名密钥。');
 return crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
function signingInput(record,ctx){
 return encoder.encode(JSON.stringify(['formbench:intake:v1',ctx.prompt,ctx.discussionStart??0,ctx.baseDesign??null,ctx.images??[],
  ctx.history.slice(0,record.coveredTurns),record]));
}
export async function signIntake(intake,ctx,decision,env){
 const record={...intake,decision,coveredTurns:ctx.history.length};
 delete record.receipt;
 const signature=await crypto.subtle.sign('HMAC',await receiptKey(env),signingInput(record,ctx));
 return {...record,receipt:Array.from(new Uint8Array(signature),v=>v.toString(16).padStart(2,'0')).join('')};
}
export async function readIntakeRecord(wire,ctx,env){
 if(wire==null)return null;
 const invalid=()=>Object.assign(new Error('这份需求记录与当前讨论不一致，请重新检查需求。'),{status:409});
 if(wire.version!==1||!['ask','ready','unresolved'].includes(wire.decision)||!Number.isInteger(wire.coveredTurns)||
    wire.coveredTurns<0||wire.coveredTurns>ctx.history.length||typeof wire.receipt!=='string'||!/^[0-9a-f]{64}$/.test(wire.receipt))throw invalid();
 const {receipt,...record}=wire;
 const bytes=Uint8Array.from(receipt.match(/../g),digit=>parseInt(digit,16));
 if(!await crypto.subtle.verify('HMAC',await receiptKey(env),bytes,signingInput(record,ctx)))throw invalid();
 if(ctx.action==='generate'&&(record.decision!=='ready'||record.coveredTurns!==ctx.history.length))throw invalid();
 if(ctx.action==='generate'&&record.routes?.some(requiresWirelessReview))throw Object.assign(Error('这份方案需要按新的无线传输要求重新核对。请在讨论中重新查找方案。'),{status:409});
 return wire;
}

// Completed versions can carry confirmed requirements into one new interview.
// The drawing, named BOM rows and original transcript identify their source.
// Purchase fields may be edited in the workspace. The revision researches
// routes again using the current hardware and photos.
function revisionInput(record,ctx,design){
 const drawing=[design.name,design.summary,design.steps,design.parts.map(p=>p.name),design.cadPlan??null];
 return encoder.encode(JSON.stringify(['formbench:completed-intake:v1',ctx.prompt,ctx.history.slice(0,record.coveredTurns),drawing,record]));
}
export async function signRevisionIntake(approved,ctx,design,env){
 const terms=approved.experienceTerms??approved.outcome?.experienceTerms;
 const record={version:1,coveredTurns:ctx.history.length,requirements:approved.requirements,unappliedAnswers:approved.unappliedAnswers||[],
  ...(terms?.length?{outcome:{...approved.outcome,experienceTerms:terms}}:{})};
 const signature=await crypto.subtle.sign('HMAC',await receiptKey(env),revisionInput(record,ctx,design));
 return {...record,receipt:Array.from(new Uint8Array(signature),v=>v.toString(16).padStart(2,'0')).join('')};
}
export async function readRevisionIntake(wire,ctx,env){
 const invalid=()=>Object.assign(new Error('上一版的需求记录与当前项目或讨论不一致，请从原项目重新开始修改。'),{status:409});
 if(ctx.action!=='discuss'||!ctx.baseDesign||wire?.version!==1||wire.coveredTurns!==ctx.discussionStart||
    ctx.history.length!==ctx.discussionStart+1||ctx.history.at(-1)?.role!=='user'||
    typeof wire.receipt!=='string'||!/^[0-9a-f]{64}$/.test(wire.receipt))throw invalid();
 const {receipt,...record}=wire;
 const bytes=Uint8Array.from(receipt.match(/../g),digit=>parseInt(digit,16));
 if(!await crypto.subtle.verify('HMAC',await receiptKey(env),bytes,revisionInput(record,ctx,ctx.baseDesign)))throw invalid();
 return {...record,routes:[],pendingQuestions:[]};
}
