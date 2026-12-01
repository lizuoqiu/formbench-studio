// A completed assembly can reveal a physical question not present in its initial
// plan. Keep the original evidence and diagnose only the requirement the checker named.
import {candidateRepairScope} from './intake-candidate-repair.mjs';
import {assessIntakeGap} from './intake-gap-repair.mjs';
import {researchAssemblyGap} from './intake-gap-component.mjs';
import {pursueFactGoal} from './intake-fact-goal.mjs';
import {observeIntakeReplay} from './intake-research.mjs';

const gapCode='uncovered-physical-gap';
export const hasUncoveredGap=issues=>issues?.some(issue=>issue.code===gapCode);
const gapKey=(route,issue)=>JSON.stringify([route.id,issue.requirementId,issue.gapKind]);
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('');

// Four offline requirement decisions and one new physical lookup at most for a
// candidate set. A transport interruption can resume the same unit from its checkpoint.
export async function repairAssemblyGaps(input,env,send,signal){
  const {requirements,onCheckpoint,onRevision}=input;
  let {candidate,plan}=input;
  const units=[...input.units],urls=new Set(input.observedUrls);
  let log={decisions:[],research:input.priorResearch,...input.saved,goals:{...input.priorGoals,...input.saved?.goals}};
  const remember=async patch=>{log={...log,...patch};await onCheckpoint(log);};
  const visited=new Set();
  for(;;){
    signal.throwIfAborted();
    const scope=candidateRepairScope(candidate,requirements,urls);
    if(scope.validated)return {candidate,validated:scope.validated};
    const issue=scope.issues.find(item=>item.code===gapCode);
    if(!issue)return {reason:scope.reason,retainedCandidate:candidate,issues:scope.issues};
    const id=gapKey(candidate,issue);
    if(visited.has(id))return {reason:scope.reason,issues:scope.issues};
    visited.add(id);
    const revision=await digest(candidate);
    let decision=log.decisions?.find(d=>d.id===id&&d.revision===revision)?.assessment;
    const requirement=requirements.find(r=>r.id===issue.requirementId);
    if(!decision){
      const previous=Object.values(log.goals).find(g=>g.routeId===candidate.id&&g.requirementId===issue.requirementId&&
        g.basisRevision===revision&&g.requirementText===requirement?.acceptance);
      if(!previous&&(log.decisions?.length||0)>=4)return {reason:scope.reason+' 本组候选的局部诊断已用完。'};
      decision=previous||await assessIntakeGap({candidate,issue,requirements,plan,units,observedUrls:[...urls]},env,send,signal);
      await remember({decisions:[...log.decisions||[],{id,revision,assessment:decision}]});
      observeIntakeReplay(env,'assembly-gap-decision',()=>({routeId:candidate.id,requirementId:issue.requirementId,
        path:issue.path,decision:decision.decision,reason:decision.reason}));
    }
    let next;
    if(decision.decision==='verify-existing'){
      const {needId,modelId,sourceUrl,originHash,fact,acceptance,orderSourceUrl}=decision;
      const target={decision:'verify-existing',routeId:candidate.id,requirementId:issue.requirementId,needId,modelId,sourceUrl,originHash,
        fact,acceptance,...(orderSourceUrl?{orderSourceUrl}:{}),basisRevision:revision,requirementText:requirement.acceptance};
      const goalKey=await digest([id,needId,modelId,originHash,fact,acceptance]);
      const previous=log.goals[goalKey];
      const goal=await pursueFactGoal({target,prior:previous,
        onCheckpoint:g=>remember({goals:{...log.goals,[goalKey]:g}})},env,send,signal);
      if(goal.status!=='verified')return {reason:goal.modelId+'：'+goal.reason,factStatus:goal.status,issues:scope.issues};
      urls.add(goal.evidence.doc.sourceUrl);
      // A verified parameter alone cannot close the user's requirement.
      let assessment=log.decisions?.find(d=>d.id===id&&d.revision===revision)?.afterFact;
      if(!assessment){
        assessment=await assessIntakeGap({candidate,issue,requirements,plan,units,observedUrls:[...urls],supplement:goal},env,send,signal);
        await remember({decisions:log.decisions.map(d=>d.id===id&&d.revision===revision?{...d,afterFact:assessment}:d)});
      }
      next=assessment.candidate||assessment.draft;
      if(!next)return {reason:assessment.reason||scope.reason,factStatus:'route-unresolved',issues:scope.issues};
      await onRevision({candidate:next});
    }else if(decision.decision==='research-one'&&decision.need){
      const reserved=log.research,need=decision.need;
      if(reserved&&(reserved.id!==id||reserved.revision!==revision||reserved.needId!==need.id))
        return {reason:scope.reason+' 组装后追加的一项查证已安排给另一处缺口。'};
      if(reserved?.status==='unresolved')return {reason:reserved.reason||scope.reason};
      const reservation={id,revision,needId:need.id,routeId:candidate.id,requirementId:issue.requirementId,status:'started'};
      if(!reserved)await remember({research:reservation});
      const result=await researchAssemblyGap({candidate,issue,need,requirements,plan,units,observedUrls:[...urls],prior:reserved?.progress,
        onProgress:progress=>remember({research:{...reservation,progress}})},env,send,signal);
      if(!result.candidate||result.unit?.status!=='verified'){
        const reason=result.reason||scope.reason;
        await remember({research:{...log.research,status:'unresolved',reason,...(result.unit?{receipt:result.unit}:{})}});
        return {reason};
      }
      plan=result.plan;units.push(result.unit);
      for(const url of result.unit.observedUrls||[])urls.add(url);
      next=result.candidate;
      await onRevision({candidate:next,plan,unit:result.unit,research:{...log.research,status:'verified'}});
      log={...log,research:{...log.research,status:'verified'}};
    }else if(['existing-interface','downstream'].includes(decision.decision)&&(decision.candidate||decision.draft)){
      next=decision.candidate||decision.draft;
      await onRevision({candidate:next});
    }else return {reason:decision.reason||scope.reason,issues:scope.issues};
    candidate=next;
  }
}

export function publicGapResearch(research){
  if(!research)return;
  const {id,revision,needId,routeId,requirementId,status,reason,progress}=research;
  const receipt=research.receipt||progress?.partial;
  const sourceUrls=receipt?.observedUrls||research.sourceUrls;
  return {id,revision,needId,routeId,requirementId,status,reason,
    ...(sourceUrls?.length?{sourceUrls:sourceUrls.slice(0,32)}:{}),
    ...(receipt?.checks?.length?{checks:receipt.checks.slice(-8)}:{})};
}
