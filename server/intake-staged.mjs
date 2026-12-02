import {format,structuredCall} from './design-review.mjs';
import {record,questionSchema,discussionLimits,useDecision,checkRouteImplementations,observeIntakeReplay,candidateSnapshot} from './intake-research.mjs';
import {compareIntegratedModule,completeModuleOptions,moduleReviewUpdate,publicModuleSearch,remainingModuleOptions} from './intake-module-policy.mjs';
import {reviewObservations} from './intake-observation-review.mjs';
import {planIntakeBaseline} from './intake-baseline-plan.mjs';
import {researchIntakeComponent,assembleIntakeCandidate} from './intake-component-research.mjs';
import {candidateRepairScope,repairIntakeCandidate} from './intake-candidate-repair.mjs';
import {resolveRepairEvidence} from './intake-repair-evidence.mjs';
import {routeAssessmentVersion,wirelessPolicy} from './intake-route-assessment.mjs';
import {hasUncoveredGap,repairAssemblyGaps,publicGapResearch} from './intake-late-gaps.mjs';
import {loadIntakeProgress,saveIntakeProgress} from './intake-progress.mjs';
import {intakeSources,validateRoutes} from './intake-record.mjs';
import {baselineIssues} from './intake-baseline-validation.mjs';
import {bindRecordedInterfaces} from './intake-receipt-binding.mjs';
import {track} from './run-events.mjs';
import {compareSupply,supplyPolicy,supplySkill} from './intake-supply-comparison.mjs';
import {mechanismKey} from './intake-comparison.mjs';

const identity=i=>JSON.stringify([i?.component,i?.sourceUrl,i?.interfaceQuote]);
const sameNeed=(a,b)=>Boolean(a)&&a.id===b.id&&a.role===b.role&&a.requiredInterface===b.requiredInterface&&
  a.deviceUse===b.deviceUse&&a.physicalFunction===b.physicalFunction&&a.existingModel===b.existingModel&&
  JSON.stringify(a.existingSourceIds)===JSON.stringify(b.existingSourceIds);
function safeRejected(route,reason,stage,urls){
  return {routeId:route?.id||'',name:route?.name||'',component:route?.implementation?.component||'',stage,reason:String(reason).slice(0,1500),sourceUrls:urls.slice(0,12)};
}
function publicUnit(unit){
  const {needId,need,status,component,capability,reason,observedUrls,queries,checks,implementation,doc}=unit;
  const verified=u=>({component:u.component,modelId:u.modelId,optionIds:u.optionIds,implementation:u.implementation,
    sources:[...new Map([u.doc,u.doc.identityEvidence,u.doc.identityEvidence?.scopeEvidence].filter(d=>d?.sourceUrl)
      .map(d=>[d.sourceUrl,{url:d.sourceUrl,title:d.sourceTitle||d.heading}])).values()],
    ...(u.manufacturer?{manufacturer:u.manufacturer}:{}),
    doc:{status:'verified',sourceUrl:u.doc.sourceUrl,sourceTitle:u.doc.sourceTitle,sourceSha256:u.doc.sourceSha256,
      interfaceQuote:u.doc.interfaceQuote,quoteContext:u.doc.quoteContext,sourceDescription:u.doc.sourceDescription,
      ...(u.doc.publisherEvidence?{publisherEvidence:u.doc.publisherEvidence}:{}),
      ...(u.doc.identityEvidence?{identityEvidence:u.doc.identityEvidence}:{})}});
  const actual=new Set(observedUrls||[]);
  const cited=[unit,...(unit.alternatives||[])].flatMap(u=>[u.doc?.sourceUrl,u.doc?.identityEvidence?.sourceUrl,u.doc?.identityEvidence?.scopeEvidence?.sourceUrl]).filter(url=>actual.has(url));
  return {needId,need,status,component,capability,reason,completedAttempts:unit.completedAttempts||0,
    ...(unit.fromIntegratedModule?{fromIntegratedModule:true,...(unit.optionSearch?.done?{optionSearch:unit.optionSearch}:{})}:{}),
    ...(unit.sourceRecovery?.searchStarted?{sourceRecovery:{searchStarted:true}}:{}),
    ...(unit.quoteRepair?.started?{quoteRepair:{started:true}}:{}),
    observedUrls:[...new Set([...cited,...actual])].slice(0,80),queries:(queries||[]).slice(0,12),...(checks?.length?{checks:checks.slice(-8)}:{}),
    ...(doc?.status==='verified'&&implementation?{...verified(unit),sourceUrl:doc.sourceUrl,sourceSha256:doc.sourceSha256,
      interfaceQuote:doc.interfaceQuote}:{}),...(unit.alternatives?.length?{alternatives:unit.alternatives.map(verified)}:{})};
}
function variants(unit,optionId){
  return [unit,...unit.alternatives||[]].filter(v=>v.doc?.status==='verified'&&v.implementation&&
    (!optionId||!v.optionIds?.length||v.optionIds.includes(optionId)));
}
function requiredReceipts(route,units,option){
  const required=new Map(units.filter(u=>!option||option.needIds.includes(u.needId)).map(u=>
    [u.needId,variants(u,option?.id).map(v=>v.implementation)]));
  const used=new Set();
  for(const item of [route.implementation,...(route.additionalInterfaces||[])]){
    const key=identity(item);
    const matches=[...required].filter(([,items])=>items.some(i=>identity(i)===key&&i.kind===item.kind&&i.interfaceKind===item.interfaceKind));
    if(!matches.length)throw Error('路线所列 '+(item?.component||'接口')+' 没有与本备选逐件核实的型号、接口、引句和网址对应。');
    const exact=matches.filter(([,items])=>items.some(i=>i.interfaceDescription===item.interfaceDescription&&identity(i)===key&&i.interfaceKind===item.interfaceKind));
    const remaining=(exact.length?exact:matches).filter(([id])=>!used.has(id));
    if(!remaining.length)throw Error('同一必要接口有多个可选件，当前方案应只使用其中一个。');
    if(remaining.length>1)throw Error('多个角色引用同一句资料，当前接口需要明确对应的已核实作用。');
    used.add(remaining[0][0]);
  }
  for(const part of route.comparison.baselineComponents){
    if(part.origin==='available'&&!units.some(u=>u.need.deviceUse==='existing-dedicated'&&u.need.existingModel===part.component&&
      required.has(u.needId)))throw Error(part.component+' 是调查得到的代表型号，用户自己的设备来源未确认它已在手；可记为待选件，并保留已有实物的兼容条件。');
  }
  const missing=[...required.keys()].filter(id=>!used.has(id));
  if(missing.length)throw Error('路线遗漏本备选所需且已查证的接口：'+missing.join('、')+'。');
}

export async function studyIntake(input,env,send,signal,continuation){
  const {ctx,requirements,outcome,revision,guide,assess,assessObservationQuestion}=input;
  const deferred=env.FORMBENCH_PROCUREMENT_CHANNEL==='deferred';
  const selectionRules=supplySkill(guide)+(deferred?'\n本次仅比较成熟硬件的技术方案。使用原厂规格书和开发文档，不查采购平台、店铺、商品链接或库存。':'');
  let state=continuation||await loadIntakeProgress(ctx,requirements,env)||{};
  const save=async patch=>{
    state={...state,...patch,...(patch.units?{units:{...state.units,...patch.units}}:{})};
    await saveIntakeProgress(ctx,requirements,patch,env);
  };
  const previous=ctx.intake?.researchStatus==='unresolved'?ctx.intake:null;
  const priorResearch=previous&&JSON.stringify(previous.requirements)===JSON.stringify(requirements)?previous:null;
  const sources=intakeSources(ctx);
  let plan=state.plan;
  const oldResearch=priorResearch?.componentResearch;
  const policyChanged=oldResearch&&oldResearch.transportPolicy!==wirelessPolicy;
  const reconsider=policyChanged||(oldResearch&&Number(oldResearch.architectureRechecks||0)<1&&
    (oldResearch.plan?.status==='unresolved'||oldResearch.observationReview?.reason||priorResearch.rejectedRoutes?.some(r=>r.stage==='target-fit')));
  if(!plan&&oldResearch?.plan&&!reconsider)plan=oldResearch.plan;
  if(plan){
    const issues=baselineIssues(plan,requirements,sources);
    if(issues.length){
      // A server-owned older plan may precede the physical-carrier fields. Repair
      // its original draft, and only reuse component evidence with matching scope.
      await save({baselineDraft:{originalDraft:plan,draft:plan,issues,repairAttempts:0},plan:null,observationReview:null,observationAttempt:null,candidate:null,review:null,followupChecks:{}});
      plan=null;
    }else if(!state.plan){
      const sameAnswers=priorResearch?.coveredTurns===ctx.history.length&&
        JSON.stringify(priorResearch.outcome?.observationLimits||[])===JSON.stringify(outcome.observationLimits||[]);
      await save({plan,observationReview:sameAnswers?oldResearch?.observationReview??null:null});
    }
  }
  if(!plan){
    const priorDiagnosis=priorResearch?{previousPlan:oldResearch?.plan,reason:priorResearch.researchNote,
      ...(policyChanged?{changedPlatformCondition:'所有跨设备通信均已限定为无线，重新比较可用搭法。'}:{}),
      rejected:priorResearch.rejectedRoutes?.slice(0,10).map(({component,stage,reason})=>({component,stage,reason}))}:undefined;
    plan=await planIntakeBaseline({requirements,outcome,revision,selectionRules,priorDiagnosis,previousDraft:state.baselineDraft,sources,
      onDraft:baselineDraft=>save({baselineDraft})},env,send,signal);
    await save({plan,observationReview:null,observationAttempt:null,architectureRechecks:reconsider?1:0});
  }
  if(plan.status==='research'&&state.observationReview?.evidenceVersion!==2){
    const checked=await reviewObservations({plan,requirements,sources,outcome,assessQuestion:assessObservationQuestion,
      previousAttempt:state.observationAttempt,onAttempt:observationAttempt=>save({observationAttempt})},env,send,signal);
    if(!checked.review&&state.observationReview)await save({observationReview:null});
    if(checked.review){
      const changed=checked.plan&&checked.plan!==plan;
      plan=checked.plan||plan;
      const observationReview={...checked.review,...(checked.reason?{reason:checked.reason}:{})};
      // Commit the revised plan and the judgement on it together. Preserve valid
      // units; invalidate later decisions that may have used a discarded input.
      await save({plan,observationReview,...(changed?{candidate:null,review:null,supplyComparison:null,moduleSearch:null,followupChecks:{},assemblyGaps:null}:{})});
    }
  }
  const reports=()=>plan.needs.map(n=>state.units?.[n.id]).filter(Boolean).map(publicUnit);
  const factGoals=()=>state.factGoals||state.assemblyGaps?.goals||oldResearch?.factGoals||{};
  const evidenceUrls=()=>[...new Set([...plan.needs.flatMap(n=>state.units?.[n.id]?.observedUrls||[]),
    ...Object.values(factGoals()).flatMap(g=>g.attempts.flatMap(a=>a.reads.map(r=>r.sourceUrl))),
    ...Object.values(state.followupChecks||{}).filter(c=>c.status==='verified').flatMap(c=>c.evidence?.observedUrls||[])])];
  const moduleReport=()=>publicModuleSearch(state.moduleSearch)||oldResearch?.integratedModule;
  const summary=()=>({plan,transportPolicy:wirelessPolicy,units:reports(),...(state.supplyComparison?{supplyComparison:state.supplyComparison}:{}),...(state.observationReview?{observationReview:state.observationReview}:{}),...(moduleReport()?{integratedModule:moduleReport()}:{}),architectureRechecks:state.architectureRechecks??oldResearch?.architectureRechecks??0,
    ...(state.assemblyGaps?.research||oldResearch?.assemblyGapResearch?{assemblyGapResearch:publicGapResearch(state.assemblyGaps?.research)||oldResearch.assemblyGapResearch}:{}),
    ...(Object.keys(factGoals()).length?{factGoals:factGoals()}:{}),
    ...(state.followupChecks?{followupChecks:Object.values(state.followupChecks).map(({needId,modelId,status,reason,evidence})=>({
      needId,modelId,status,reason,...(evidence?{sourceUrl:evidence.doc.sourceUrl,interfaceQuote:evidence.doc.interfaceQuote}: {})}))}:{})});
  const fail=(message,rejections=[])=>{
    track(env,'discussion.decision',{decision:'unresolved',reason:'staged-research',count:0});
    return {message,researchStatus:'unresolved',researchNote:message,outcome,componentResearch:summary(),rejectedRoutes:rejections,
      researchSources:[...new Set([...(publicGapResearch(state.assemblyGaps?.research)?.sourceUrls||[]),...(moduleReport()?.attempts||[]).flatMap(a=>a.observedUrls),...evidenceUrls()])].slice(0,48).map(url=>({url})),interfaceChecks:reports().filter(r=>r.checks?.length).map(r=>({needId:r.needId,interfaces:r.checks}))};
  };
  const rejectedImplementation=async(message,rejections=[])=>{
    const update=moduleReviewUpdate(state,'rejected',message);
    if(update)await save(update.patch);
    if(update?.canAdvance)return studyIntake(input,env,send,signal,state);
    return fail(message,rejections);
  };
  if(state.observationReview?.reason)return fail(state.observationReview.reason);
  if(state.observationReview?.question){
    const assessment=assessObservationQuestion(state.observationReview.question);
    if(assessment.retry)return fail(assessment.retry);
    return {assessment,routes:[],rejectedRoutes:[],componentResearch:summary()};
  }
  if(plan.status!=='research')return fail(plan.note);
  const marketNeeded=!deferred&&(plan.supplyPolicy||env.FORMBENCH_PROCUREMENT_CHANNEL==='taobao')&&plan.needs.some(n=>n.deviceUse==='dedicated-hardware');
  if(marketNeeded){
    let market=state.supplyComparison;
    const differentSource=typeof env.FORMBENCH_TAOBAO_BUYER_LOOKUP==='function'&&market?.scope!=='buyer-web';
    if(market?.policy!==supplyPolicy||differentSource||!market.approaches?.length){
      const changed=market&&(market.policy!==supplyPolicy||differentSource);
      market=await compareSupply({plan,requirements,guide,previous:state.supplyDraft,onProgress:supplyDraft=>save({supplyDraft})},env,send,signal);
      await save({supplyComparison:market,...(market.approaches.length?{supplyDraft:null}:{}),...(changed?{moduleSearch:null,candidate:null,review:null,assemblyGaps:null,followupChecks:{}}:{})});
    }
    if(!market.approaches.length)return fail(market.unconfirmed[0]||'淘宝候选暂时不足以组成这个方案。');
  }
  const shortlist=deferred?undefined:state.supplyComparison?.approaches;
  await compareIntegratedModule({plan,requirements,sources,state,previous:oldResearch,sameNeed,save,selectionRules,shortlist},env,send,signal);
  const options=remainingModuleOptions(plan,state.moduleSearch);
  const scopePlan=options.length?{...plan,routeOptions:options}:plan;
  const units=[];
  for(const need of plan.needs){
    if(options.length&&!options.some(o=>o.needIds.includes(need.id)))continue;
    signal.throwIfAborted();
    if(need.deviceUse==='companion'){
      const support={needId:need.id,need,status:'support',reason:'已有通用终端只承担控制、处理或收发，无需挑选终端型号。',observedUrls:[],queries:[]};
      await save({units:{[need.id]:support}});units.push(support);continue;
    }
    const stored=state.units?.[need.id];
    const signed=priorResearch?.componentResearch?.units?.find(u=>sameNeed(u.need,need));
    let unit=stored&&sameNeed(stored.need,need)?stored:signed;
    if(!stored&&unit)await save({units:{[need.id]:unit}});
    const retryUnresolved=unit?.status==='unresolved'&&priorResearch&&Number(unit.completedAttempts||1)<2;
    if(unit?.status!=='verified'&&(unit?.status!=='unresolved'||retryUnresolved)){
      const previousAttempts=unit?.completedAttempts||0;
      const prior=unit||
        (priorResearch?.rejectedRoutes?.length?{priorRejections:priorResearch.rejectedRoutes.slice(-6)}:undefined);
      const onProgress=async partial=>{
        unit={...unit,...partial,need,needId:need.id,completedAttempts:previousAttempts};
        await save({units:{[need.id]:unit}});
      };
      const result=await researchIntakeComponent({need,requirements,plan:scopePlan,prior,newAttempt:Boolean(retryUnresolved),onProgress,selectionRules,shortlist,knownInterfaces:units.filter(u=>u.status==='verified').map(u=>({role:u.need.role,modelId:u.modelId,sourceUrl:u.doc?.sourceUrl})),...(need.deviceUse==='existing-dedicated'?{exactModelId:need.existingModel}:{})},env,send,signal);
      unit={...unit,...result,needId:need.id,need,completedAttempts:previousAttempts+1};
      await save({units:{[need.id]:unit}});
    }
    unit=await completeModuleOptions(unit,{plan:scopePlan,requirements,save,selectionRules,shortlist},env,send,signal);
    units.push(unit);
  }
  const missing=units.filter(u=>!['verified','support'].includes(u.status));
  const rejected=missing.map(u=>({...safeRejected(null,u.reason||'尚未核实该接口。','interface-source',u.observedUrls||[]),
    routeId:u.needId,name:u.need.role,component:u.component||u.need.role}));
  // An unchosen acceptable branch is recorded only if it was actually
  // investigated and its candidate lacked evidence or failed product review.
  for(const attempt of moduleReport()?.attempts||[]){
    const prior=state.moduleSearch?.strategies.find(s=>s?.id===attempt.strategyId);
    if(attempt.status==='matched'&&attempt.routeReview?.status!=='rejected')continue;
    for(const id of prior?.routeOptionIds||[]){
      if(options.some(o=>o.id===id))continue;
      rejected.push(safeRejected({id,name:prior.mechanism,implementation:{component:attempt.modelId}},
        attempt.routeReview?.reason||attempt.reason,'module-evidence',attempt.observedUrls));
    }
  }
  const viable=units.filter(u=>u.status==='verified');
  const stagedSupport=units.filter(u=>u.status==='support');
  const supported=(id,optionId)=>stagedSupport.some(u=>u.needId===id)||viable.some(u=>u.needId===id&&variants(u,optionId).length);
  const feasible=options.filter(o=>o.needIds.every(id=>supported(id,o.id))&&o.needIds.some(id=>viable.some(u=>u.needId===id)));
  for(const option of options.filter(o=>!feasible.includes(o))){
    const gaps=option.needIds.filter(id=>!supported(id,option.id));
    const details=units.filter(u=>gaps.includes(u.needId));
    rejected.push(safeRejected({id:option.id,name:option.mechanism},details.map(u=>u.need.role+'：'+
      (u.reason||'资料尚未支持此备选的实际使用方式。')).join('；'),'interface-source',[...new Set(details.flatMap(u=>u.observedUrls||[]))]));
  }
  if(options.length?!feasible.length:missing.length){
    const outstanding=missing.map(u=>u.need.role+'：'+(u.reason||'尚缺支持这个用途的技术资料。'));
    const explanation=outstanding.length?outstanding.join('；'):'已查到的接口暂时无法组合在同一个方案里。';
    return fail('已查实 '+viable.length+' / '+(units.length-stagedSupport.length)+' 项硬件接口。'+explanation.slice(0,1500),rejected);
  }
  let observedUrls=evidenceUrls();
  let candidate=state.candidate;
  if(!candidate){
    const result=await assembleIntakeCandidate({requirements,outcome,plan:options.length?{...plan,routeOptions:feasible}:plan,units:viable,shortlist,supportingNeeds:stagedSupport.map(u=>u.need),guide:guide.text,revision},env,send,signal);
    candidate=result.value;
    if(!candidate||typeof candidate!=='object')return fail('本次未取得可核对的路线草案。已核实的逐件资料可继续使用。');
    await save({candidate,assemblyRepairIndices:null});
    observeIntakeReplay(env,'assembly',()=>({status:candidate.status,routes:candidateSnapshot(candidate.routes)}));
  }
  const unresolvedAssembly=()=>rejectedImplementation(String(candidate.note||'已核实的硬件接口尚未形成一条完整的方案。').slice(0,1500));
  if(!['found','unresolved'].includes(candidate.status)||!Array.isArray(candidate.routes)||!candidate.routes.length||candidate.routes.length>24)
    return candidate.status==='unresolved'?unresolvedAssembly():fail('没有取得有效的路线结构。');
  let repairIndices;
  if(candidate.status==='unresolved'){
    // An unresolved draft cannot pass as submitted. A reproducible, located
    // gap can enter the same bounded repair and independent review as any draft.
    // Remember the original indexes so resuming after an actual repair doesn't
    // discard it just because the validator no longer reports that old gap.
    repairIndices=state.assemblyRepairIndices??candidate.routes.flatMap((r,index)=>{
      if(!r||typeof r!=='object')return [];
      const option=feasible.find(o=>o.id===r.id);
      if(options.length&&!option)return [];
      const applicable=viable.filter(u=>!option||option.needIds.includes(u.needId)).flatMap(u=>variants(u,option?.id));
      const scope=candidateRepairScope(bindRecordedInterfaces(r,applicable),requirements,observedUrls);
      return hasUncoveredGap(scope.issues)?[index]:[];
    });
    if(!repairIndices.length)return unresolvedAssembly();
    if(!state.assemblyRepairIndices)await save({assemblyRepairIndices:repairIndices});
  }
  const routes=[],rawById=new Map(),mechanisms=new Map();
  for(const [index,initial] of candidate.routes.entries()){
    if(repairIndices&&!repairIndices.includes(index))continue;
    if(!initial||typeof initial!=='object'){
      rejected.push(safeRejected(null,'没有取得完整候选记录。','candidate',[]));continue;
    }
    const option=feasible.find(o=>o.id===initial.id);
    const applicable=viable.filter(u=>!option||option.needIds.includes(u.needId)).flatMap(u=>variants(u,option?.id));
    const raw=bindRecordedInterfaces(initial,applicable);
    if(raw!==initial){
      candidate={...candidate,routes:candidate.routes.map((r,i)=>i===index?raw:r)};
      await save({candidate});
      observeIntakeReplay(env,'candidate-repair',()=>({routeId:raw.id,basis:'verified-interface-receipt'}));
    }
    let route;
    try{
      if(rawById.has(raw?.id))throw Error('候选路线编号重复。');
      [route]=validateRoutes([raw],observedUrls,{requireImplementation:true,requirements});
    }catch(error){
      const input={candidate:raw,issues:[{reason:error.message}],requirements,plan,units,observedUrls};
      let repaired=hasUncoveredGap(error.repairIssues)?{issues:error.repairIssues,reason:error.message}:
        await repairIntakeCandidate(input,env,send,signal);
      if(hasUncoveredGap(repaired.issues)){
        repaired=await repairAssemblyGaps({...input,candidate:repaired.retainedCandidate||raw,saved:state.assemblyGaps,
          priorResearch:oldResearch?.assemblyGapResearch,priorGoals:factGoals(),
          onCheckpoint:async assemblyGaps=>{await save({assemblyGaps,factGoals:assemblyGaps.goals});observedUrls=evidenceUrls();},
          onRevision:async revision=>{
            candidate={...candidate,routes:candidate.routes.map((r,i)=>i===index?revision.candidate:r)};
            if(!revision.unit){await save({candidate,review:null});return;}
            plan=revision.plan;units.push(revision.unit);viable.push(revision.unit);
            const updatedOption=plan.routeOptions?.find(o=>o.id===initial.id);
            if(updatedOption){
              const pos=feasible.findIndex(o=>o.id===initial.id);
              if(pos!==-1)feasible[pos]=updatedOption;
            }
            await save({candidate,plan,units:{[revision.unit.needId]:revision.unit},review:null,
              assemblyGaps:{...state.assemblyGaps,research:revision.research}});
            observedUrls=evidenceUrls();
          }},env,send,signal);
      }
      if(repaired?.needsEvidence?.length){
        const followup=await resolveRepairEvidence({...input,repair:repaired,previousChecks:state.followupChecks,
          onProgress:({needId,receipt})=>save({followupChecks:{...state.followupChecks,[needId]:receipt}})},env,send,signal);
        repaired=followup.repair;
      }
      if(!repaired?.candidate){
        const late=publicGapResearch(state.assemblyGaps?.research),reason=repaired?.reason||error.message;
        if(late?.routeId===raw.id&&late.status==='unresolved')
          rejected.push({...safeRejected(raw,reason,'assembly-gap',late.sourceUrls||[]),needId:late.needId,requirementId:late.requirementId});
        else rejected.push(safeRejected(raw,reason,repaired?.factStatus?'assembly-evidence':'candidate',observedUrls));
        continue;
      }
      route=repaired.validated;
      candidate={...candidate,routes:candidate.routes.map((r,i)=>i===index?repaired.candidate:r)};
      await save({candidate});
      observeIntakeReplay(env,'candidate-repair',()=>({routeId:route.id,patches:repaired.patches}));
    }
    try{
      if(rawById.has(route.id))throw Error('候选路线编号重复。');
      const option=feasible.find(o=>o.id===route.id);
      if(options.length&&!option)throw Error('候选必须对应已经具备必要接口的明确方案编号。');
      requiredReceipts(route,viable,option);
      const mechanism=mechanismKey(route.comparison.mechanism);
      if(mechanisms.has(mechanism)){
        rejected.push(safeRejected(route,'与 '+mechanisms.get(mechanism)+' 的物理原理及部署方式相同，可作为同一方案的替换型号。','architecture',route.sources.map(s=>s.url)));
        continue;
      }
      mechanisms.set(mechanism,route.id);
      rawById.set(route.id,raw);
      routes.push(route);
    }catch(error){rejected.push(safeRejected(route,error.message,'candidate',observedUrls));}
  }
  if(!routes.length){
    const reason=rejected.map(r=>r.reason).join('；').slice(0,1500);
    return rejected.some(r=>r.stage==='assembly-evidence')?rejectedImplementation(reason,rejected):fail(reason,rejected);
  }
  const docs=new Map(viable.flatMap(u=>variants(u).map(v=>[identity(v.implementation),v.doc])));
  const additionalEvidence=Object.values(state.followupChecks||{}).filter(c=>c.status==='verified').map(({needId,modelId,gaps,evidence})=>
    ({needId,modelId,gaps,sourceUrl:evidence.doc.sourceUrl,sourceTitle:evidence.doc.sourceTitle,sourceSha256:evidence.doc.sourceSha256,
     interfaceQuote:evidence.doc.interfaceQuote,quoteContext:evidence.doc.quoteContext,
     ...(evidence.doc.identityEvidence?{identityEvidence:evidence.doc.identityEvidence}:{})}));
  for(const goal of Object.values(factGoals()).filter(g=>g.status==='verified')){
    additionalEvidence.push({...goal.evidence.doc,modelId:goal.modelId,routeId:goal.routeId,needId:goal.needId,gaps:[{reason:goal.fact}]});
  }
  const currentReview=state.review?.assessmentVersion===routeAssessmentVersion;
  const checked=currentReview?state.review:await checkRouteImplementations(routes,new Set(evidenceUrls()),{requirements,outcome,additionalEvidence,attempt:1},env,send,signal,docs);
  if(!currentReview)await save({review:checked});
  rejected.push(...checked.rejected.map(r=>({...safeRejected(r.route,r.reason,r.stage,observedUrls),...(r.routeReview?{routeReview:r.routeReview}:{})})));
  observeIntakeReplay(env,'interface-check',()=>({attempt:1,rejectedRoutes:rejected,accepted:checked.accepted.map(r=>({routeId:r.id,component:r.implementation.component}))}));
  if(!checked.accepted.length)return rejectedImplementation('核实的器件仍不足以支持预期功能。'+rejected.map(r=>r.reason).join('；').slice(0,1300),rejected);
  const selectedClaims=new Set((state.moduleSearch?.progress?.units||[]).flatMap(u=>variants(u).map(v=>identity(v.implementation))));
  const fromSelected=checked.accepted.filter(r=>[r.implementation,...(r.additionalInterfaces||[])].some(i=>selectedClaims.has(identity(i))));
  const acceptedUpdate=fromSelected.length&&moduleReviewUpdate(state,'accepted',fromSelected.map(r=>r.implementationEvidence.reviewReason).join('；'));
  if(acceptedUpdate)await save(acceptedUpdate.patch);
  const required=checked.questions||[];
  const proposed=required.length?[...required,...(candidate.questions||[])]:candidate.questions;
  let assessment=assess(proposed,checked.accepted);
  if(assessment.retry){
    const correction=await structuredCall(send,env,signal,{instructions:useDecision+' 只修正待询问的日常使用问题。保留整条已核实的硬件路线。',
      input:JSON.stringify({outcome,requirements,routes:checked.accepted.map(({id,name,useImpact})=>({id,name,useImpact})),previousQuestions:proposed,reviewChoices:required,feedback:assessment.retry}),
      text:format('hardware_intake_questions',record({questions:{type:'array',items:questionSchema}}))},'核对待确认的使用取舍',{timeoutMs:discussionLimits.interview});
    assessment=assess(correction.value?.questions,checked.accepted,true);
    if(assessment.retry)return fail(assessment.retry,rejected);
    candidate={...candidate,questions:assessment.proposal.questions};
    await save({candidate});
  }
  if(required.length&&!assessment.proposal.questions.length)return fail('已有回答仍不足以解除核对时发现的使用取舍：'+required.map(q=>q.impact).join('；'),rejected);
  return {assessment,routes:checked.accepted,rejectedRoutes:rejected,componentResearch:summary()};
}
