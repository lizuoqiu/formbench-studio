import {researchIntakeComponent} from './intake-component-research.mjs';
import {physicalFunctions} from './intake-device-scope.mjs';

const needKeys=['id','role','requiredInterface','requirementIds','necessity','simplerAlternative','deviceUse','physicalFunction','existingModel','existingSourceIds'];
const functionForGap={sensing:'sensing',action:'actuation',structure:'mechanical'};
const physicalGaps=['sensing','action','structure','interface'];
const includesId=(ids,id)=>ids.includes(id)?ids:[...ids,id];
const nameKey=s=>s.normalize('NFKC').trim().toLowerCase();

export function validNewGapNeed(n,issue,plan){
 return Boolean(n&&Object.keys(n).length===needKeys.length&&needKeys.every(key=>Object.hasOwn(n,key))&&
  physicalGaps.includes(issue?.gapKind)&&typeof n.id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(n.id)&&
  Array.isArray(plan?.needs)&&plan.needs.length<13&&!plan.needs.some(old=>old.id===n.id)&&
  n.deviceUse==='dedicated-hardware'&&physicalFunctions.includes(n.physicalFunction)&&
  (!functionForGap[issue.gapKind]||n.physicalFunction===functionForGap[issue.gapKind])&&
  n.existingModel===''&&Array.isArray(n.existingSourceIds)&&n.existingSourceIds.length===0&&
  Array.isArray(n.requirementIds)&&n.requirementIds.length===1&&n.requirementIds[0]===issue.requirementId&&
  ['role','requiredInterface','necessity','simplerAlternative'].every(key=>typeof n[key]==='string'&&n[key].trim()&&n[key].length<=1200&&!/https?:\/\//i.test(n[key])));
}

// Only the reported physical gap may acquire another core component. All other
// evidence and option assignments remain attached to their original hardware.
export async function researchAssemblyGap(input,env,send,signal){
 const {candidate,issue,need,requirements,plan,prior,onProgress}=input;
 const index=/^comparison\.requirementChecks\[(\d+)\]$/.exec(issue?.path||'')?.[1];
 const c=candidate?.comparison,row=index===undefined?null:c?.requirementChecks?.[Number(index)];
 const req=requirements?.find(r=>r.id===issue?.requirementId);
 if(issue?.code!=='uncovered-physical-gap'||!req||!row||row.requirementId!==req.id||row.status!=='gap'||row.gapKind!==issue.gapKind||
  !validNewGapNeed(need,issue,plan)||!Array.isArray(c.additions)||c.additions.some(a=>a.requirementIds?.includes(req.id)))
  return {reason:'这项补查未对应一条尚未覆盖的正式物理需求和一个新的专用部件。'};
 const options=plan.routeOptions||[];
 if(plan.status!=='research'||!plan.assessment?.some(r=>r.requirementId===req.id&&Array.isArray(r.needIds))||
  !Array.isArray(plan.withoutNewHardware?.physicalGapIds)||!Array.isArray(c.withoutNewHardware?.physicalGapIds)||
  options.length&&!options.some(o=>o.id===candidate.id&&Array.isArray(o.needIds)))return {reason:'新增单元无法对应原来这条方案的需求与备选记录。'};
 const other=candidate.additionalInterfaces||[];
 if(!candidate.implementation||!Array.isArray(candidate.sources)||!Array.isArray(other)||other.length>=12)
  return {reason:'候选缺少原接口、来源或已经达到实体接口数上限。'};
 if(prior?.partial&&prior.partial.needId!==need.id)return {reason:'已保存的单件查证属于另一部件。'};
 const revisedPlan={...plan,needs:[...plan.needs,need],assessment:plan.assessment.map(r=>r.requirementId===req.id?{...r,needIds:includesId(r.needIds,need.id)}:r),
  withoutNewHardware:{...plan.withoutNewHardware,physicalGapIds:includesId(plan.withoutNewHardware.physicalGapIds,req.id)},
  ...(options.length?{routeOptions:options.map(o=>o.id===candidate.id?{...o,needIds:includesId(o.needIds,need.id)}:o)}:{})};
 let progress={nativeStarted:prior?.nativeStarted===true,partial:prior?.partial};
 async function checkpoint(fields){
  progress={...progress,...fields};
  if(onProgress)await onProgress(progress);
 }
 const result=await researchIntakeComponent({need,plan:revisedPlan,requirements,prior:progress.partial,evidenceOnly:progress.nativeStarted,
  onNativeStart:()=>checkpoint({nativeStarted:true}),onProgress:partial=>checkpoint({partial})},env,send,signal);
 const unit={...result,need,completedAttempts:progress.nativeStarted?1:0};
 const {implementation:part,doc}=unit;
 if(unit.status!=='verified'||!part||doc?.status!=='verified'||!doc.sourceSha256||doc.sourceUrl!==part.sourceUrl||
  doc.interfaceQuote!==part.interfaceQuote||!unit.observedUrls?.includes(doc.sourceUrl))
  return {unit,reason:unit.reason||'尚未取得新增实体接口的文档依据。'};
 if([candidate.implementation,...other].some(i=>nameKey(i.component)===nameKey(part.component)))
  return {unit,reason:'新增查证返回了候选已使用的同一型号，没有新增可独立分配的实体接口。'};
 const sourcePresent=candidate.sources.some(s=>s.url===part.sourceUrl);
 if(!sourcePresent&&candidate.sources.length>=20)return {unit,reason:'加入本件来源将超出路线资料数上限。'};
 const detail=need.requiredInterface+' '+part.projectWork;
 const contribution=detail.length<=1200?detail:need.requiredInterface;
 const next={...candidate,additionalInterfaces:[...other,part],sources:sourcePresent?candidate.sources:[...candidate.sources,{url:part.sourceUrl,title:doc.sourceTitle}],
  comparison:{...c,withoutNewHardware:{...c.withoutNewHardware,physicalGapIds:includesId(c.withoutNewHardware.physicalGapIds,req.id)},
   additions:[...c.additions,{component:part.component,requirementIds:[req.id],contribution}]}};
 if(['communication','control'].includes(need.physicalFunction)){
  // A documented port establishes one hardware boundary. A remote client's
  // permissions, protocol implementation and physical delivery still need testing.
  next.capabilityHandoffs=[...(candidate.capabilityHandoffs||[]),{requirementIds:[req.id],responsibility:'physical-required',
   hardwareInput:part.component,expectedOutput:part.interfaceDescription,
   prerequisite:need.physicalFunction==='communication'?'资料覆盖本件通信接口。目标端所需适配或权限，以及实际收发，需在目标设备上核验。':'需在实物上验证控制信号及目标侧的响应。',
   acceptance:req.acceptance.length<=1000?req.acceptance:'在真实目标设备上按 '+req.id+' 原文的完整验收条件确认本件接口。',sourceUrls:[part.sourceUrl]}];
 }
 return {candidate:next,unit,plan:revisedPlan};
}
