import {candidateRepairScope,repairIntakeCandidate} from './intake-candidate-repair.mjs';
import {researchIntakeComponent} from './intake-component-research.mjs';

function exactMatch(need,unit,variant,component){
 return variant.doc?.status==='verified'&&variant.implementation&&
  [need.id,need.role,variant.implementation.component,variant.component,variant.modelId].includes(component)&&
  unit.status==='verified';
}

// A formatting error may expose a genuinely missing fact. Follow only the
// exact planned unit and its original model. Neither the candidate nor the
// caller can turn a new URL, an invented label or a sibling model into a lead.
export async function resolveRepairEvidence(input,env,send,signal){
 const {repair,requirements,plan,units,observedUrls,previousChecks={},onProgress}=input;
 const checks={...previousChecks};
 const unchanged=()=>({repair,checks});
 const pending=repair?.needsEvidence;
 if(repair?.candidate||!Array.isArray(pending)||!pending.length)return unchanged();
 const candidate=repair.retainedCandidate||input.candidate;
 const scope=candidateRepairScope(candidate,requirements,observedUrls);
 const groups=new Map();
 for(const gap of pending){
  const issue=scope.issues.find(i=>i.path===gap.path&&['unallocated-row','zero-hardware-gap'].includes(i.code));
  if(!issue||typeof gap.reason!=='string'||!gap.reason.trim()||!gap.component)return unchanged();
  const row=/^comparison\.(baselineComponents|additions)\[(\d+)\]$/.exec(gap.path);
  const component=row?candidate.comparison[row[1]][Number(row[2])]?.component:issue.component;
  if(component!==gap.component)return unchanged();
  const matches=[];
  for(const need of plan.needs){
   const unit=units.find(u=>u.needId===need.id);
   if(!unit)continue;
   for(const variant of [unit,...(unit.alternatives||[])])
    if(exactMatch(need,unit,variant,component))matches.push({need,unit,variant});
  }
  // A shared generic role may cover several models. Only the model already
  // asserted by the original route and its verified receipt is eligible.
  const items=[candidate.implementation,...(candidate.additionalInterfaces||[])];
  const exact=matches.filter(({variant})=>items.some(i=>i.component===variant.implementation.component&&
    i.sourceUrl===variant.doc.sourceUrl&&i.interfaceQuote===variant.doc.interfaceQuote));
  if(exact.length!==1)return unchanged();
  const hit=exact[0],id=hit.need.id;
  if(groups.has(id)&&groups.get(id).variant!==hit.variant)return unchanged();
  if(!groups.has(id))groups.set(id,{...hit,gaps:[]});
  groups.get(id).gaps.push({path:gap.path,reason:gap.reason.trim()});
 }
 const extra=[];
 for(const {need,unit,variant,gaps} of groups.values()){
  const id=need.id,modelId=variant.implementation.component;
  let check=checks[id];
  if(check){
   if(check.modelId!==modelId||JSON.stringify(check.gaps)!==JSON.stringify(gaps))return unchanged();
   if(check.status==='verified'&&check.evidence?.doc?.status==='verified'&&check.evidence?.implementation?.component===modelId){
    extra.push(check);continue;
   }
   if(check.status!=='started')return unchanged();
  }
  const save=async receipt=>{checks[id]=receipt;if(onProgress)await onProgress({needId:id,receipt});};
  if(!check){check={needId:id,modelId,gaps,status:'started'};await save(check);}
  const observed=new Set(unit.observedUrls||[]),own=variant.doc.sourceUrl;
  if(!observed.has(own)){await save({...check,status:'unresolved',reason:'原单元的来源记录未包含已登记的技术文档。'});continue;}
  const prior=check.partial||{needId:id,status:'researching',observedUrls:[...[...observed].filter(u=>u!==own),own],queries:unit.queries||[]};
  const researchNeed={...need,requiredInterface:need.requiredInterface+'。仅补证原型号 '+modelId+' 的具体事实：'+gaps.map(g=>g.reason).join('；')};
  const claim=await researchIntakeComponent({need:researchNeed,requirements,prior,exactModelId:modelId,evidenceOnly:check.nativeStarted===true,
   onNativeStart:async()=>{check={...check,nativeStarted:true};await save(check);},
   onProgress:async partial=>{check={...check,partial};await save(check);}},env,send,signal);
  const proved=claim.status==='verified'&&claim.doc?.status==='verified'&&claim.implementation?.component===modelId&&
    claim.doc.interfaceQuote!==variant.doc.interfaceQuote;
  if(!proved){await save({...check,status:'unresolved',reason:claim.status==='verified'?'补证只重复了先前已登记的原文。':claim.reason||'没有查到这个型号支持所缺事实的独立技术原文。'});continue;}
  const evidence={implementation:claim.implementation,doc:claim.doc,observedUrls:claim.observedUrls};
  check={...check,status:'verified',evidence};await save(check);extra.push(check);
 }
 if(extra.length!==groups.size)return unchanged();
 const next=await repairIntakeCandidate({candidate,requirements,plan,units,observedUrls,issues:pending,additionalEvidence:extra},env,send,signal);
 return {repair:next,checks};
}
