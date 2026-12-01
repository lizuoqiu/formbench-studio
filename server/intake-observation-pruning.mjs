import {retainedImplementationBasis} from './intake-implementation-basis.mjs';
import {validateIntakePlan} from './intake-baseline-validation.mjs';

const dedicated=need=>need.deviceUse==='dedicated-hardware'||need.deviceUse==='existing-dedicated';
const coreFunctions=new Set(['sensing','actuation','mechanical']);
const words=(value,fallback)=>typeof value==='string'&&value.trim()?value.trim():fallback;
const labels=needs=>needs.map(n=>n.role).join('、').slice(0,650);

// removedIds are the necessity review's decisions on named observations. Requirement IDs never change.
export function pruneObservations(plan,removedIds,requirements,sources=[],wording={}){
  try{
    validateIntakePlan(plan,requirements,sources);
    if(!Array.isArray(removedIds))return {reason:'删减记录缺少明确的观测编号。'};
    const removed=new Set(removedIds);
    if(!removed.size)return {plan};
    if(plan.status!=='research')return {reason:'当前基线没有待检索的观测接口。'};
    const original=new Map(plan.needs.map(need=>[need.id,need]));
    for(const id of removed){
      const need=original.get(id);
      if(!need||!dedicated(need)||need.physicalFunction!=='sensing')return {reason:'只能删去明确判为非必要的专用观测；请核对 '+id+'。'};
    }
    const affected=new Set([...removed].flatMap(id=>original.get(id).requirementIds));
    const removedNames=[...removed].flatMap(id=>[id,original.get(id).role]).map(s=>s.trim().toLowerCase()).filter(s=>s.length>=2);
    const mentionsRemoved=value=>{
      const text=String(value??'').toLowerCase();
      return removedNames.some(name=>/^\w+$/.test(name)?text.split(/[^\w]+/).includes(name):text.includes(name));
    };
    const needs=plan.needs.filter(need=>!removed.has(need.id));
    // A converter or a power module can itself be the deliverable. A companion or an
    // unneeded sensor's own transport alone cannot establish an independent project.
    const hasPurpose=set=>set.some(n=>dedicated(n)&&(coreFunctions.has(n.physicalFunction)||
      n.requirementIds.some(req=>!affected.has(req))));
    if(!hasPurpose(needs))return {reason:'删去观测后，没有留下已确认的独立实物职责，需要重新确定最简单的方案。'};

    const routeOptions=[];
    for(const option of plan.routeOptions||[]){
      const needIds=option.needIds.filter(id=>!removed.has(id));
      if(!needIds.length)continue;
      if(needIds.length===option.needIds.length&&!mentionsRemoved(option.mechanism)&&!mentionsRemoved(option.useImpact)){
        routeOptions.push(option);continue;
      }
      const retained=needIds.map(id=>original.get(id));
      if(!hasPurpose(retained))continue;
      const revised=wording.routeOptions?.find(r=>r.id===option.id);
      routeOptions.push({...option,needIds,mechanism:words(revised?.mechanism,labels(retained)),
        useImpact:words(revised?.useImpact,'采用该备选的独立硬件职责，按所关联的使用要求验收。')});
    }
    if(plan.routeOptions?.length){
      const allocated=new Set(routeOptions.flatMap(option=>option.needIds));
      if(needs.some(need=>!allocated.has(need.id)))
        return {reason:'删减使原备选剩下孤立的配套接口，需要复核其用途和归属。'};
      for(const [i,option] of routeOptions.entries()){
        const duplicate=routeOptions.slice(i+1).some(other=>other.mechanism===option.mechanism&&other.useImpact===option.useImpact&&
          other.needIds.length===option.needIds.length&&other.needIds.every(id=>option.needIds.includes(id)));
        if(duplicate)return {reason:'删减后的备选看起来完全相同，需要重新说明各自的机制和使用差异。'};
      }
    }

    const lookup=new Map(needs.map(n=>[n.id,n]));
    const alternatives=routeOptions.length>1;
    const baseline=words(wording.baseline,alternatives?'分别查证每个备选保留的物理职责，只采用所选路线所需的实物。':
      '查证满足已确认目标所保留的实物职责：'+labels(needs)+'。');
    const assessment=plan.assessment.map(row=>{
      if(!affected.has(row.requirementId)&&!mentionsRemoved(row.baselineContribution))return row;
      const needIds=row.needIds.filter(id=>!removed.has(id));
      const revised=wording.assessment?.find(r=>r.requirementId===row.requirementId);
      const contribution=!needIds.length?'本项保留原有验收条件，没有单独的物理观测需要检索。':alternatives?
        '按所选路线查证其对应的接口，再依原验收条件核对。':'由保留的实物职责提供设计依据：'+labels(needIds.map(id=>lookup.get(id)))+'。';
      return {...row,needIds,baselineContribution:words(revised?.baselineContribution,contribution)};
    });
    const remainingGap=new Set(needs.filter(n=>n.deviceUse==='dedicated-hardware').flatMap(n=>n.requirementIds));
    const start=plan.withoutNewHardware;
    const physicalGapIds=start.physicalGapIds.filter(id=>!affected.has(id)||remainingGap.has(id));
    const hasExisting=needs.some(n=>n.deviceUse==='existing-dedicated');
    let physicalSource=start.physicalSource;
    if((physicalSource==='existing-dedicated'&&!hasExisting)||(physicalSource==='missing'&&!physicalGapIds.length)){
      if(!physicalGapIds.length&&!hasExisting&&remainingGap.size)
        return {reason:'零添件方案的原物理来源已变化，仍有专用职责需要重新核对。'};
      physicalSource=physicalGapIds.length?'missing':hasExisting?'existing-dedicated':'not-needed';
    }
    const withoutNewHardware={...start,physicalSource,physicalGapIds,
      plan:words(wording.withoutNewHardware?.plan,'比较已有实物与后续软件能承担的作用，只计有依据的来源。'),
      reason:words(wording.withoutNewHardware?.reason,physicalGapIds.length?'零添件时，所列需求仍缺已落实的专用硬件能力。':
        '没有列出新增物理缺口，保留的接口仍需逐件查证。')};
    const note='数据接口和供电按保留的硬件职责选型。仅由已取消观测产生的额外数据、速率或供电要求一并取消。';
    const revision={...plan,baseline,assessment,needs,routeOptions,withoutNewHardware,note,
      ...(plan.implementationBasis?{implementationBasis:retainedImplementationBasis(plan.implementationBasis,needs,routeOptions)}:{}),
      moduleSeparations:(plan.moduleSeparations||[]).filter(pair=>!removed.has(pair.firstNeedId)&&!removed.has(pair.secondNeedId))};
    return {plan:validateIntakePlan(revision,requirements,sources)};
  }catch(error){
    return {reason:error.message};
  }
}
