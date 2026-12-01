import {partIdentity} from '../part-records.js';
import {inspectArchitecture} from './design-architecture.mjs';
import {containsOrderCode} from './documented-part-identity.mjs';
import {format,structuredCall} from './design-review.mjs';
import {selectedConnectionDelivery} from './device-connection.mjs';
import {bindRequirements,transferCoverage} from './design-requirements.mjs';
import {reviewPackages} from './bom-procurement.mjs';
import {completeTransferReview} from './transfer-evidence.mjs';

const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const number={type:'integer',minimum:0};
const bindingSchema=obj({bindings:{type:'array',items:obj({target:number,partIndex:{anyOf:[number,{type:'null'}]},reason:{type:'string'}})}});
const sameBoundary=(a,b)=>a.kind===b.kind&&a.role===b.role&&a.placement===b.placement;
const buy=p=>p.kind==='purchase'||p.kind==='material';
const unique=a=>[...new Set(a)];

// Current selections resolve partIndex before reaching this step. Historical
// contracts can have a translated name for the equipment the user already owns.
async function bindLegacyMembers(s,cache,env,send,signal,assess){
 const architecture=s.architecture.map(d=>({...d,members:d.members.map(m=>({...m}))}));
 const pending=[],byLabel=new Map();
 for(const d of architecture)for(const m of d.members){
  const matches=s.parts.map((p,i)=>({p,i})).filter(({p})=>sameBoundary(p,m));
  if(matches.some(({p})=>partIdentity(m)===partIdentity(p)))continue;
  if(buy(m)){
   const candidates=matches.filter(({p})=>{
    const record=cache[partIdentity(p)],check=record?.productIdentityCheck;
    const id=check?.documentIdentity;
    const maker=id?.manufacturer?.split(/\s+/)[0];
    return check?.status==='matched'&&maker&&containsOrderCode(m.model,maker)&&containsOrderCode(m.model,id.orderCode)&&
      (!id.revision||containsOrderCode(m.model,id.revision));
   });
   if(candidates.length===1)m.model=candidates[0].p.model;
  }else if(m.kind==='provided'&&matches.length){
   const key=JSON.stringify([m.model,m.kind,m.role,m.placement]);
   if(!byLabel.has(key)){
    byLabel.set(key,pending.length);
    pending.push({label:m.model,role:m.role,uses:[],choices:matches.map(({p,i})=>({partIndex:i,model:p.model,purpose:p.purpose})),members:[]});
   }
   const t=pending[byLabel.get(key)];t.uses.push(d.subsystem);t.members.push(m);
  }
 }
 if(!pending.length)return architecture;
 const input=pending.map(({members,...t},target)=>({target,...t}));
 const result=assess?await assess(input):(await structuredCall(send,env,signal,{instructions:
  '恢复旧项目中用户已有设备的引用。逐项看原名、用途及备选行，只有指向同一台设备才给其 partIndex。不能把电脑、手机、网络设备或两台不同的同类设备混为一件。没有或不唯一填 null。',input:JSON.stringify(input),text:format('bom_architecture_binding',bindingSchema)},'核对已有设备对应的清单行')).value;
 if(!Array.isArray(result.bindings)||result.bindings.length!==pending.length)throw Error('旧方案的设备对应关系不完整。');
 for(const [i,t] of pending.entries()){
  const rows=result.bindings.filter(b=>b.target===i),v=rows[0];
  if(rows.length!==1||!v.reason?.trim()||v.partIndex!==null&&!t.choices.some(p=>p.partIndex===v.partIndex))throw Error('旧方案引用了无关的部件。');
  if(v.partIndex!==null)for(const m of t.members)m.model=s.parts[v.partIndex].model;
 }
 return architecture;
}

// Rebuild every selection-stage positional reference together. Authored CAD
// has its own ordering and is never passed through this projection.
export function reconcileSelection(s,packages){
 const removed=new Map(packages.removals.map(r=>[r.partIndex,r.suppliedBy]));
 if(!removed.size)return s;
 const parts=s.parts.filter((p,i)=>!removed.has(i));
 const index=new Map(s.parts.flatMap((p,i)=>removed.has(i)?[]:[[i,parts.indexOf(p)]]));
 const row=i=>index.get(removed.get(i)??i);
 const replaceList=a=>unique(a.map(row));
 const byModel=new Map(packages.removals.map(r=>[partIdentity(s.parts[r.partIndex]),s.parts[r.suppliedBy]]));
 const architecture=s.architecture.map(d=>{
  const members=[];
  for(const m of d.members){
   const p=byModel.get(partIdentity(m));
   const v=p?{...m,model:p.model,kind:p.kind,role:p.role,placement:p.placement}:m;
   if(!members.some(x=>partIdentity(x)===partIdentity(v)&&x.deviceUse===v.deviceUse))members.push(v);
  }
  return {...d,members};
 });
 const e=s.moduleEvidence,r=e.review;
 return {...s,parts,architecture,purchaseDecisions:{
  previousRowLabels:s.parts.map((p,i)=>({previousIndex:i,model:p.model,currentIndex:row(i)})),
  note:'原选型工程说明正文中引用的行号按 previousIndex 解释；当前清单与结构字段用 currentIndex。',
  covered:packages.removals.map(r=>({model:s.parts[r.partIndex].model,suppliedBy:s.parts[r.suppliedBy].model,reason:r.reason}))},modulePlan:{...s.modulePlan,coreParts:s.modulePlan.coreParts.map(c=>({...c,partIndex:row(c.partIndex)}))},
  requirementPlan:s.requirementPlan.map(c=>({...c,partIndices:replaceList(c.partIndices)})),
  moduleEvidence:{...e,sources:e.sources.filter(x=>!removed.has(x.partIndex)).map(x=>({...x,partIndex:row(x.partIndex)})),
   transferProofs:[],review:{...r,partIndices:replaceList(r.partIndices),
    ...(r.quantityChecks?{quantityChecks:r.quantityChecks.map(c=>({...c,partIndex:row(c.partIndex)}))}:{}),
    ...(r.wirelessChecks?{wirelessChecks:r.wirelessChecks.map(c=>({...c,boardPartIndex:row(c.boardPartIndex)}))}:{})}}};
}

export function reintroducedPurchaseIssues(candidate,report){
 return (report?.omitted||[]).flatMap(o=>candidate.parts.some(p=>buy(p)&&partIdentity(p)===partIdentity(o))?
  [o.model+' 的用途已由 '+o.suppliedBy+' 随货覆盖；本版又将它计入采购。']:[]);
}

export async function prepareBomHandoff(selection,cache,env,send,signal,options={}){
 const intake=selection.intake;
 if(!intake||!selection.moduleEvidence?.review)return {selection,report:null};
 const saved=options.checkpoint||{};
 async function step(name,run){
  if(saved[name]===undefined){saved[name]=await run();await options.onCheckpoint?.(name);}
  return saved[name];
 }
 if(selection.parts.filter(buy).some(p=>cache[partIdentity(p)]?.procurement)){
  const receipts=JSON.stringify(selection.parts.filter(buy).map(p=>{const r=cache[partIdentity(p)]?.procurement;return [p.model,p.qty,r?.checkedAt,r?.status,r?.offer?.url,r?.offer?.quantity];}));
  if(saved.taobaoReceipts!==receipts){delete saved.packages;delete saved.transfers;saved.taobaoReceipts=receipts;}
 }
 const architecture=await step('architecture',()=>bindLegacyMembers(selection,cache,env,send,signal,options.assessMembers));
 const original={...selection,architecture};
 const packages=await step('packages',()=>reviewPackages(original,cache,env,send,signal,options));
 let s=reconcileSelection(original,packages);
 const transfers=await step('transfers',()=>completeTransferReview(s,intake,cache,env,send,signal));
 s={...s,moduleEvidence:{...s.moduleEvidence,sources:[...s.moduleEvidence.sources,...transfers.additional],transferProofs:transfers.proofs}};
 const issues=[...(inspectArchitecture(s.architecture,s.parts)?.issues||[])];
 const orderingIssues=[...packages.issues];
 for(const p of s.parts.filter(buy)){
  const r=cache[partIdentity(p)];
  if(r?.procurement){
   if(r.procurement.status!=='matched')orderingIssues.push(p.model+'：'+r.procurement.reason);
   if(!r.sourceUrl&&!r.importedModel&&!r.reconstruction&&!s.moduleEvidence.sources.some(x=>x.partIndex===s.parts.indexOf(p)))issues.push(p.model+' 缺少可用于设计的型号资料。');
  }else if(!r?.productUrl||r.productIdentityCheck?.status!=='matched')issues.push(p.model+' 缺少对应订货配置的单品页。');
 }
 const bindings=bindRequirements(intake,{...s,selectedParts:s.parts},s);
 const delivery=selectedConnectionDelivery(intake,s.requirementPlan);
 const checks=bindings.map(b=>{
  const context=b.disposition==='context-only',gaps=[];
  if(!context&&b.selectionCheck?.verdict!=='accept')gaps.push('缺少本项选型审核。');
  if(!context&&(!b.parts.length||b.parts.some(p=>p.partIndex===null)))gaps.push('需求未对应到当前清单中的部件。');
  const transfers=(b.routeAssessments||[]).flatMap(r=>r.platformRoles.transfers).map(t=>{
   const covered=transferCoverage(b,t,t.currentEvidenceIds);
   if(!covered||t.confirmation==='insufficient')gaps.push('本版订货型号对应的接口资料不足：'+t.transferId);
   return {id:t.transferId,evidenceIds:t.currentEvidenceIds,status:covered&&t.confirmation!=='insufficient'?'documented-path':'insufficient',requiredCapability:t.requiredCapability};
  });
  const awaitsFit=!context&&b.parts.some(p=>s.parts[p.partIndex]?.kind==='custom');
  const pendingChecks=[];
  if(!context){
   if(awaitsFit)pendingChecks.push({stage:'cad',check:'核对本项涉及的定制件、安装位置和空间。'});
   for(const h of delivery?.handoffs||[])if(h.requirementIds.includes(b.requirementId)&&b.routeIds.includes(h.routeId)&&h.acceptance)
    pendingChecks.push({stage:h.responsibility==='downstream-software'?'software':'device-test',check:h.acceptance});
   for(const r of b.routeAssessments||[])for(const check of r.userOutcome?.pendingChecks||[])pendingChecks.push({stage:'end-to-end',check});
  }
  const status=gaps.length?'needs-repair':context?'context-only':b.softwareHandoff?'deferred-software':awaitsFit&&!transfers.length?'pending-cad':'selection-supported';
  issues.push(...gaps.map(g=>b.requirementId+' '+g));
  return {id:b.requirementId,requirement:b.text,criterion:b.acceptance,status,transfers,pendingChecks,...(b.softwareHandoff?{softwareHandoff:b.softwareHandoff}:{}),gaps};
 });
 const omitted=packages.removals.map(r=>({model:original.parts[r.partIndex].model,qty:original.parts[r.partIndex].qty,
  suppliedBy:original.parts[r.suppliedBy].model,reason:r.reason,evidence:r.evidence}));
 const stock=packages.stock.filter(r=>!packages.removals.some(o=>o.partIndex===r.partIndex)).map(r=>({model:original.parts[r.partIndex].model,status:r.status,evidence:r.evidence}));
 const report={stage:'sourced-bom',cadReadiness:issues.length?'needs-repair':'ready',procurementReadiness:issues.length||orderingIssues.length||stock.some(r=>r.status!=='in-stock')?'needs-confirmation':'sources-in-stock',
  cadVerification:'not-performed',terminalVerification:'not-tested',physicalVerification:'not-tested',requirements:checks,
  issues:unique(issues),orderingIssues,stock,omitted,checkedAt:new Date().toISOString()};
 return {selection:{...s,architectureIssues:inspectArchitecture(s.architecture,s.parts).issues},report};
}
