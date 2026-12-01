// Compare a shared physical part only for roles which really occur together.
import {researchIntakeComponent} from './intake-component-research.mjs';
import {branchRank} from './intake-supply-comparison.mjs';
import {integratedResearchScope,researchIntegratedModule} from './intake-module-research.mjs';
import {implementationResearchContext} from './intake-implementation-basis.mjs';

function documentedSeparations(plan,sources){
 const statements=new Map(sources.filter(s=>!s.delegated).map(s=>[s.id,s.answer]));
 const pairs=new Set();
 for(const row of Array.isArray(plan.moduleSeparations)?plan.moduleSeparations:[]){
  const {firstNeedId,secondNeedId,firstLocation,secondLocation,sourceIds}=row||{};
  if(!Array.isArray(sourceIds)||!sourceIds.length||sourceIds.some(id=>!statements.has(id)))continue;
  if(![firstLocation,secondLocation].every(t=>typeof t==='string'&&t.trim().length>=2&&sourceIds.some(id=>statements.get(id)?.includes(t))))continue;
  if(firstLocation.trim()===secondLocation.trim())continue;
  pairs.add(JSON.stringify([firstNeedId,secondNeedId].sort()));
 }
 return pairs;
}

function eligibleGroup(plan,sources,hasWork){
 const options=plan.routeOptions||[],separate=documentedSeparations(plan,sources);
 const pending=plan.needs.filter(need=>need.deviceUse==='dedicated-hardware'&&!need.existingModel&&!hasWork(need));
 const groups=options.length?options.map(o=>pending.filter(n=>o.needIds.includes(n.id))):[pending];
 let best=[];
 for(const needs of groups){
  for(let start=0;start<needs.length;start++){
   const together=[needs[start]];
   for(const other of needs.slice(start+1)){
    if(together.some(n=>separate.has(JSON.stringify([n.id,other.id].sort()))))continue;
    if(together.some(n=>n.physicalFunction===other.physicalFunction&&n.requiredInterface===other.requiredInterface))continue;
    together.push(other);
   }
   if(together.length>best.length)best=together;
  }
 }
 return best;
}

const finalStatuses=new Set(['matched','partial','unresolved']);
const allVariants=unit=>[unit,...(unit.alternatives||[])];
// The roles of a complete board come from the usable option. A strategy's
// needIds only identify the portion of that board which most needs evidence.
export function integratedStudyBranches(plan,sources,hasWork=()=>false){
 const options=plan.routeOptions||[];
 const grouped=new Map();
 for(const opt of options.length?options:[null]){
  const needs=eligibleGroup(opt?{...plan,routeOptions:[opt]}:plan,sources,hasWork);
  if(!needs.length)continue;
  const key=JSON.stringify(needs.map(n=>n.id));
  if(!grouped.has(key))grouped.set(key,{needs,options:[]});
  if(opt)grouped.get(key).options.push(opt);
 }
 const groups=[...grouped.values()];
 if(!groups.length)return [];
 const allIds=[...new Set(groups.flatMap(g=>g.needs.map(n=>n.id)))];
 const explicit=implementationResearchContext(plan,allIds).researchStrategies;
 const applies=(s,g)=>s.needIds.some(id=>g.needs.some(n=>n.id===id))&&
   (!s.routeOptionIds.length||g.options.some(o=>s.routeOptionIds.includes(o.id)));
 if(explicit.length){
  const shared=explicit.filter(s=>!s.routeOptionIds.length&&groups.length>1&&groups.every(g=>
   s.needIds.every(id=>g.needs.some(n=>n.id===id))&&g.needs.length>s.needIds.length&&
   g.options.every(o=>explicit.some(other=>other.routeOptionIds.includes(o.id)&&applies(other,g)))));
  const result=[];
  // Distinct mechanisms on the same complete board remain separate attempts.
  for(const strategy of explicit.filter(s=>!shared.includes(s))){
   for(const g of groups.filter(g=>applies(strategy,g))){
    const ids=g.options.filter(o=>!strategy.routeOptionIds.length||strategy.routeOptionIds.includes(o.id)).map(o=>o.id);
    const scoped=groups.length>1&&ids.length&&(!strategy.routeOptionIds.length||ids.length!==strategy.routeOptionIds.length)?
     {...strategy,routeOptionIds:ids}:strategy;
    result.push({strategy:scoped,needs:g.needs,optionIds:ids,sharedFocus:shared});
   }
  }
  return result.slice(0,3);
 }
 // Older baselines may distinguish implementations only through their usable
 // options. Keep unrelated single-purpose alternatives on the normal unit path.
 const eligible=groups.filter(g=>g.needs.length>1);
 if(eligible.length>1)return eligible.slice(0,3).map(g=>{
  const o=g.options[0];return {strategy:{id:'option-'+o.id,needIds:g.needs.map(n=>n.id),routeOptionIds:g.options.map(v=>v.id),mechanism:o.mechanism,evidenceTarget:o.useImpact},
   needs:g.needs,optionIds:g.options.map(v=>v.id),sharedFocus:[]};
 });
 const group=eligible[0]||groups[0],needs=group.needs,ids=needs.map(n=>n.id);
 const choices=(plan.implementationBasis?.implementationChoices||[]).filter(c=>c.mode==='any-of'&&c.needIds.some(id=>ids.includes(id)));
 if(choices.length){
  return [...new Set(choices.flatMap(c=>c.options))].slice(0,3).map((method,i)=>({strategy:{id:'accepted-'+(i+1),needIds:ids,routeOptionIds:[],
   mechanism:method,evidenceTarget:'核查实现此交付方式所需的完整接口：'+method},needs,optionIds:group.options.map(o=>o.id),sharedFocus:[]}));
 }
 if(needs.length<2)return [];
 return [{strategy:null,needs,optionIds:group.options.map(o=>o.id),sharedFocus:[]},...(group.options.length>1?group.options.slice(0,2).map(o=>({
  strategy:{id:'option-'+o.id,needIds:ids,routeOptionIds:[o.id],mechanism:o.mechanism,evidenceTarget:o.useImpact},needs,optionIds:[o.id],sharedFocus:[]
 })):[])];
}

function attemptReport(p){
 const units=p.units||[];
 return {status:p.status,...(p.strategy?{strategy:p.strategy}:{}),scope:p.scope,needIds:p.needIds,coveredNeedIds:units.map(u=>u.needId),
  ...(units.length?{modelId:units[0].modelId,manufacturer:units[0].manufacturer}:p.proposal?.modelId?{modelId:p.proposal.modelId}:{}),
  observedUrls:(p.observedUrls||[]).slice(0,40),queries:(p.queries||[]).slice(0,12),reason:p.reason||''};
}
export function publicModuleSearch(record){
 if(!record)return undefined;
 const progress=record.progress||record;
 if(!progress.status)return undefined;
 const base=attemptReport(progress);
 if(!record.strategies)return base;
 return {...base,plannedStrategies:record.plannedStrategies||record.strategies.filter(Boolean),selectedStrategyId:record.strategies[record.selected]?.id||'',
  attempts:record.attempts.flatMap((p,i)=>!p?[]:[{...attemptReport(p),...(record.sharedFocusIds?.[i]?.length?{sharedFocusIds:record.sharedFocusIds[i]}:{}),...(record.verdicts?.[i]?{routeReview:record.verdicts[i]}:{}),strategyId:record.strategies[i]?.id||'',mechanism:record.strategies[i]?.mechanism||'',
   receipts:(p.units||[]).flatMap(u=>allVariants(u).map(v=>({needId:u.needId,modelId:v.modelId,optionIds:v.optionIds,
    sourceUrl:v.doc.sourceUrl,sourceSha256:v.doc.sourceSha256,interfaceQuote:v.doc.interfaceQuote}))) }])};
}

function covers(p,needIds,option){
 return needIds.every(id=>p?.units?.some(u=>u.needId===id&&allVariants(u).some(v=>!option||v.optionIds?.includes(option))));
}
function selectedAttempt(attempts,verdicts,complete){
 let selected=-1,score=-1;
 attempts.forEach((p,i)=>{
  if(!p||verdicts[i]?.status==='rejected')return;
  const n=(complete[i]?100000:0)+(p.status==='matched'?10000:0)+(p.units||[]).length*100+(p.units||[]).flatMap(allVariants).length;
  if(n>score){score=n;selected=i;}
 });
 return selected;
}

export async function compareIntegratedModule({plan,requirements,sources,state,previous,sameNeed,save,selectionRules,shortlist},env,send,signal){
 if(state.candidate||state.review||state.moduleSearch?.complete)return;
 const hasWork=need=>[...(previous?.units||[]),state.units?.[need.id]].some(u=>sameNeed(u?.need,need));
 const stored=state.moduleSearch;
 const branches=integratedStudyBranches(plan,sources,n=>stored?.needIds?.includes(n.id)?false:hasWork(n));
 if(!branches.length)return;
 if(shortlist?.length)branches.sort((a,b)=>branchRank({approaches:shortlist},a.optionIds)-branchRank({approaches:shortlist},b.optionIds));
 const strategies=branches.map(b=>b.strategy);
 const original=plan.implementationBasis?.researchStrategies;
 const plannedStrategies=original?.length?original:strategies.filter(Boolean);
 const sharedFocusIds=branches.map(b=>b.sharedFocus.map(s=>s.id));
 const ids=new Set(branches.flatMap(b=>b.needs.map(n=>n.id)));
 const needs=plan.needs.filter(n=>ids.has(n.id));
 const basis=JSON.stringify([branches.map(b=>integratedResearchScope(b.needs,plan,b.strategy)),plan.implementationBasis||null]);
 const previousSummary=previous?.integratedModule;
 if(previousSummary?.scope===integratedResearchScope(needs,plan)&&strategies.length===1&&!strategies[0])return;
 const attempts=stored?.basis===basis?[...stored.attempts]:[];
 if(!attempts.length&&!strategies[0]&&stored?.progress?.scope===integratedResearchScope(needs,plan))attempts[0]=stored.progress;
 const verdicts=stored?.basis===basis?stored.verdicts||{}:{};
 const needIds=needs.map(n=>n.id),complete=[];
 const persist=async(i,progress)=>{
  attempts[i]=progress;
  await save({moduleSearch:{basis,needIds,strategies,plannedStrategies,sharedFocusIds,verdicts,attempts:[...attempts],selected:i,progress,complete:false}});
 };
 for(const [i,{strategy,needs:branchNeeds,sharedFocus,optionIds}] of branches.entries()){
  signal.throwIfAborted();
  if(verdicts[i]?.status==='rejected')continue;
  const targets=strategy?.routeOptionIds||[];
  // Don't pay to investigate a physical option for which one module already
  // supplied every needed interface. Other options remain separately scoped.
  if(!attempts[i]&&targets.length&&targets.every(id=>attempts.some((p,j)=>!verdicts[j]&&covers(p,branchNeeds.map(n=>n.id),id))))continue;
  const prior=attempts[i];
  const p=finalStatuses.has(prior?.status)?prior:await researchIntegratedModule({needs:branchNeeds,requirements,plan,strategy,sharedFocus,selectionRules,shortlist,
   sharedUnits:attempts.slice(0,i).flatMap(p=>(p?.units||[]).filter(u=>branchNeeds.some(n=>n.id===u.needId))),
   prior,priorAttempts:attempts.slice(0,i).flatMap((p,j)=>p?[{...attemptReport(p),routeReview:verdicts[j]}]:[]),onProgress:progress=>persist(i,progress)},env,send,signal);
  if(attempts[i]!==p)await persist(i,p);
  const layouts=(plan.routeOptions||[]).filter(o=>optionIds.includes(o.id));
  const fullyCovered=(needed,option)=>needed.every(id=>{
   const n=plan.needs.find(n=>n.id===id);
   if(n?.deviceUse==='companion')return true;
   const earlier=state.units?.[id]||previous?.units?.find(u=>n&&sameNeed(u.need,n));
   return covers(p,[id],option)||Boolean(earlier?.status==='verified'&&sameNeed(earlier.need,n)&&
     allVariants(earlier).some(v=>!option||!v.optionIds?.length||v.optionIds.includes(option)));
  });
  complete[i]=layouts.length?layouts.some(o=>fullyCovered(o.needIds,o.id)):fullyCovered(plan.needs.map(n=>n.id));
  if(p.status==='matched'&&complete[i])break;
 }
 const selected=selectedAttempt(attempts,verdicts,complete);
 if(selected<0){await save({moduleSearch:{...stored,complete:true}});return;}
 const progress=attempts[selected],units={};
 for(const unit of progress.units||[])units[unit.needId]={...unit,fromIntegratedModule:true,completedAttempts:1};
 // Whole model identities stay together. Where the model already selected for
 // an explicit placement differs, keep the earlier verified option as its own
 // alternative rather than assigning its interface to this model.
 for(const [j,p] of attempts.entries()){
  if(!p||p===progress||verdicts[j]?.status==='rejected')continue;
  for(const o of plan.routeOptions||[]){
   if(!o.needIds.every(id=>needIds.includes(id))||!covers(p,o.needIds,o.id)||covers(progress,o.needIds,o.id))continue;
   for(const id of o.needIds){
    const variant=allVariants(p.units.find(u=>u.needId===id)).find(v=>v.optionIds?.includes(o.id));
    const scoped={...variant,alternatives:undefined,optionIds:[o.id]};
    const unit=units[id];
    if(!unit)units[id]={...scoped,fromIntegratedModule:true,completedAttempts:1};
    else if(!allVariants(unit).some(v=>v.optionIds?.includes(o.id))){
     units[id]={...unit,alternatives:[...(unit.alternatives||[]),scoped],observedUrls:[...new Set([...unit.observedUrls,...variant.observedUrls])]};
    }
   }
  }
 }
 await save({moduleSearch:{basis,needIds,strategies,plannedStrategies,sharedFocusIds,verdicts,attempts,selected,progress,complete:true},units});
}

// A source-backed "either is fine" can select one documented implementation.
// A different user-facing option, or a requirement to support both, remains in play.
export function remainingModuleOptions(plan,record){
 const options=plan.routeOptions||[],selected=record?.strategies?.[record.selected];
 if(!selected?.routeOptionIds?.length||record.progress?.status!=='matched')return options;
 const choices=(plan.implementationBasis?.implementationChoices||[]).filter(c=>c.mode==='any-of');
 const chosen=options.filter(o=>selected.routeOptionIds.includes(o.id)&&covers(record.progress,o.needIds,o.id));
 if(!choices.length||!chosen.length)return options;
 const omitted=new Set();
 for(const other of options){
  if(chosen.includes(other))continue;
  const interchangeable=chosen.some(o=>choices.some(c=>{
   // Only the alternatives for this accepted use can replace each other.
   // Different unrelated mounting, sensing or interaction needs stay visible.
   const ids=new Set(c.needIds);
   if(!o.needIds.some(id=>ids.has(id))||!other.needIds.some(id=>ids.has(id)))return false;
   const difference=[...o.needIds.filter(id=>!other.needIds.includes(id)),...other.needIds.filter(id=>!o.needIds.includes(id))];
   if(!difference.every(id=>ids.has(id)))return false;
   return record.strategies.some(s=>s?.routeOptionIds?.includes(other.id)&&s.needIds.some(id=>ids.has(id)));
  }));
  if(interchangeable)omitted.add(other.id);
 }

 return options.filter(o=>!omitted.has(o.id)||chosen.includes(o));
}

export async function completeModuleOptions(unit,{plan,requirements,save,selectionRules,shortlist},env,send,signal){
 if(!unit?.fromIntegratedModule||unit.optionSearch?.done)return unit;
 const existing=[unit,...(unit.alternatives||[])];
 const options=(plan.routeOptions||[]).filter(o=>o.needIds.includes(unit.needId)&&!existing.some(v=>v.optionIds?.includes(o.id)));
 if(!options.length)return unit;
 const persist=async optionSearch=>save({units:{[unit.needId]:{...unit,optionSearch}}});
 const result=await researchIntakeComponent({need:unit.need,requirements,selectionRules,shortlist,plan:{...plan,routeOptions:options},scopedOptionLookup:true,
  prior:unit.optionSearch?.partial,onProgress:partial=>persist({partial})},env,send,signal);
 const alternatives=[...(unit.alternatives||[]),...(result.status==='verified'?[result,...(result.alternatives||[])]:[])];
 const combined={...unit,alternatives,missingOptionIds:options.map(o=>o.id).filter(id=>!alternatives.some(a=>a.optionIds?.includes(id))),
  observedUrls:[...new Set([...unit.observedUrls,...result.observedUrls])],queries:[...new Set([...unit.queries,...result.queries])],
  checks:[...(unit.checks||[]),...(result.checks||[])],optionSearch:{done:true,...(result.status==='unresolved'?{reason:result.reason}:{})}};
 await save({units:{[unit.needId]:combined}});
 return combined;
}

// An interface receipt is independent of the later judgement about whether
// the assembled product actually serves the user. Only that latter rejection
// can reopen a finished strategy, and only while this plan has an alternative.
export function moduleReviewUpdate(state,status,reason){
 const record=state.moduleSearch,index=record?.selected;
 if(!record?.strategies||!record.attempts?.[index]?.units?.length)return null;
 const verdicts={...record.verdicts,[index]:{status,reason:String(reason||'').slice(0,1500)}};
 const canAdvance=status==='rejected'&&record.strategies.some((s,i)=>i!==index&&!verdicts[i]&&
   (!record.attempts[i]||record.attempts[i].units?.length));
 const moduleSearch={...record,verdicts,complete:!canAdvance};
 if(!canAdvance)return {canAdvance,patch:{moduleSearch}};
 const units=Object.fromEntries((record.needIds||[]).filter(id=>state.units?.[id]?.fromIntegratedModule).map(id=>[id,null]));
 return {canAdvance,patch:{moduleSearch,units,candidate:null,review:null,followupChecks:{},assemblyGaps:null}};
}
