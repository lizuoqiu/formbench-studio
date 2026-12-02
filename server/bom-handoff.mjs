import {partIdentity} from '../part-records.js';
import {inspectArchitecture} from './design-architecture.mjs';
import {containsOrderCode,selectedOrderIdentity} from './documented-part-identity.mjs';
import {format,structuredCall} from './design-review.mjs';
import {selectedConnectionDelivery} from './device-connection.mjs';
import {bindRequirements,transferCoverage} from './design-requirements.mjs';
import {reviewPackages} from './bom-procurement.mjs';
import {completeTransferReview} from './transfer-evidence.mjs';
import {createHardwareDocumentReader} from './hardware-document-review.mjs';
import {taobaoDetailUrl} from './taobao-catalog.mjs';

const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const number={type:'integer',minimum:0};
const bindingSchema=obj({bindings:{type:'array',items:obj({target:number,partIndex:{anyOf:[number,{type:'null'}]},
 manufacturer:{type:'string'},orderCode:{type:'string'},reason:{type:'string'}})}});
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
    const id=(check?.status==='matched'&&check.documentIdentity)||record?.orderingDocument?.identity||selectedOrderIdentity(p.model,p.selectedIdentity);
    const maker=id?.manufacturer?.split(/\s+/)[0];
    return maker&&containsOrderCode(m.model,maker)&&containsOrderCode(m.model,id.orderCode)&&
      (!id.revision||containsOrderCode(m.model,id.revision));
   });
   if(candidates.length===1){m.model=candidates[0].p.model;continue;}
  }
  if((m.kind==='provided'||buy(m))&&matches.length){
   const key=JSON.stringify([m.model,m.kind,m.role,m.placement]);
   if(!byLabel.has(key)){
    byLabel.set(key,pending.length);
    pending.push({label:m.model,kind:m.kind,role:m.role,uses:[],choices:matches.map(({p,i})=>({partIndex:i,model:p.model,purpose:p.purpose})),members:[]});
   }
   const t=pending[byLabel.get(key)];t.uses.push(d.subsystem);t.members.push(m);
  }
 }
 if(!pending.length)return architecture;
 const input=pending.map(({members,...t},target)=>({target,...t}));
 const result=assess?await assess(input):(await structuredCall(send,env,signal,{instructions:
  '把旧项目中的装配引用对应回同一份清单。已有设备按原名、用途和使用位置辨认，manufacturer 和 orderCode 填空。采购件仅当两个名称都印有同一厂家和订货号、版本和用途相符且清单中唯一才可对应，逐字返回共有的厂家和订货号。此处只核对同一行的引用，实际商品和库存仍按淘宝单独核实。不同设备或证据不足时 partIndex 填 null。',input:JSON.stringify(input),text:format('bom_architecture_binding',bindingSchema)},'核对装配引用对应的清单行')).value;
 if(!Array.isArray(result.bindings)||result.bindings.length!==pending.length)throw Error('旧方案的设备对应关系不完整。');
 for(const [i,t] of pending.entries()){
  const rows=result.bindings.filter(b=>b.target===i),v=rows[0];
  if(rows.length!==1||!v.reason?.trim()||v.partIndex!==null&&!t.choices.some(p=>p.partIndex===v.partIndex))throw Error('旧方案引用了无关的部件。');
  if(v.partIndex===null)continue;
  if(buy(t)){
   const matches=label=>[v.manufacturer,v.orderCode].every(field=>field&&containsOrderCode(label,field));
   const choices=t.choices.filter(c=>matches(c.model));
   if(!matches(t.label)||choices.length!==1||choices[0].partIndex!==v.partIndex)continue;
  }
  for(const m of t.members)m.model=s.parts[v.partIndex].model;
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

// Commercial receipts cannot establish a part's function in a design-only review.
async function reviewTechnicalParts(selection,cache,env,send,signal,options){
 const reader=createHardwareDocumentReader(env,send,signal);
 const issues=[],checks=[];
 const usable=s=>s?.status==='verified'&&s.sourceSha256&&s.reading?.decision==='supported'&&
  s.reading.identity?.length&&s.reading.physicalInterface?.length&&!taobaoDetailUrl(s.sourceUrl);
 for(const [partIndex,part] of selection.parts.entries()){
  if(!Number.isSafeInteger(part.qty)||part.qty<1)issues.push(part.model+' 的设计用量应为正整数。');
  if(!buy(part))continue;
  const key=partIdentity(part),record=cache[key];
  const sources=selection.moduleEvidence.sources.filter(s=>s.partIndex===partIndex&&partIdentity(s)===key&&usable(s));
  if(!sources.length&&record?.identityStatus==='matched'&&record.sourceUrl&&!taobaoDetailUrl(record.sourceUrl)){
   const claim={model:part.model,orderIdentity:part.selectedIdentity,evidenceScope:'model-interface',
    sourceUrl:record.sourceUrl,interfaceQuote:record.sourceQuote,interfaceDescription:part.spec,
    componentDuty:part.purpose,projectWork:'核对该型号承担用途所需的物理接口、额定值及一体配件。库存和店铺套餐暂缓。'};
   const scope=JSON.stringify(claim);
   if(record.technicalReview?.scope!==scope||!usable(record.technicalReview.receipt)){
    const receipt=await reader(claim,new Set([record.sourceUrl]));
    record.technicalReview={scope,receipt};
    await options.onCheckpoint?.('technicalPart');
   }
   sources.push(record.technicalReview.receipt);
  }
  const ok=record?.identityStatus!=='mismatch'&&sources.length>0&&sources.every(usable);
  if(!ok)issues.push(part.model+' 缺少已核实的型号或接口资料。'+(sources[0]?.detail||''));
  checks.push({partIndex,model:part.model,status:ok?'verified':'unconfirmed',
   sources:sources.filter(usable).map(r=>({sourceUrl:r.sourceUrl,sourceSha256:r.sourceSha256,reason:r.reading.reason}))});
 }
 return {issues,checks};
}

export async function prepareBomHandoff(selection,cache,env,send,signal,options={}){
 const intake=selection.intake;
 if(!intake||!selection.moduleEvidence?.review)return {selection,report:null};
 const saved=options.checkpoint||{};
 const deferred=env.FORMBENCH_PROCUREMENT_CHANNEL==='deferred';
 async function step(name,run){
  if(saved[name]===undefined){saved[name]=await run();await options.onCheckpoint?.(name);}
  return saved[name];
 }
 if(!deferred&&selection.parts.filter(buy).some(p=>cache[partIdentity(p)]?.procurement)){
  const receipts=JSON.stringify(selection.parts.filter(buy).map(p=>{const r=cache[partIdentity(p)]?.procurement;return [p.model,p.qty,r?.checkedAt,r?.status,r?.offer?.url,r?.offer?.quantity];}));
  if(saved.taobaoReceipts!==receipts){
   delete saved.packages;
   if(saved.transfers?.proofs?.some(t=>t.status==='insufficient'))delete saved.transfers;
   saved.taobaoReceipts=receipts;
  }
 }
 if(saved.architecture&&inspectArchitecture(saved.architecture,selection.parts).issues.length)delete saved.architecture;
 if(saved.packages&&!saved.packages.connections&&selection.parts.some(p=>p.accessorySubstitution))delete saved.packages;
 const architecture=await step('architecture',()=>bindLegacyMembers(selection,cache,env,send,signal,options.assessMembers));
 const original={...selection,architecture};
 const packages=deferred?{issues:[],stock:[],removals:[]}:await step('packages',()=>reviewPackages(original,cache,env,send,signal,options));
 let s=reconcileSelection(original,packages);
 const transferScope=JSON.stringify([deferred,s.parts.map(p=>[partIdentity(p),p.qty,p.selectedIdentity?.orderCode]),
  s.moduleEvidence.sources.map(v=>[v.partIndex,v.sourceUrl,v.sourceSha256,v.documentIdentity?.orderCode]),
  s.moduleEvidence.review.wirelessChecks,s.requirementPlan]);
 if(saved.transferScope!==transferScope){delete saved.transfers;saved.transferScope=transferScope;}
 const transfers=await step('transfers',()=>completeTransferReview(s,intake,cache,env,send,signal));
 s={...s,moduleEvidence:{...s.moduleEvidence,sources:[...s.moduleEvidence.sources,...transfers.additional],transferProofs:transfers.proofs}};
 const technical=deferred?await reviewTechnicalParts(s,cache,env,send,signal,options):null;
 const issues=[...inspectArchitecture(s.architecture,s.parts).issues,...(technical?.issues||[])];
 if(s.moduleEvidence.review.verdict!=='accept')issues.push('整套模块的分工与接口尚未通过选型复核。');
 const orderingIssues=[...packages.issues];
 for(const p of deferred?[]:s.parts.filter(buy)){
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
 const report={stage:'sourced-bom',cadReadiness:issues.length?'needs-repair':'ready',procurementReadiness:deferred?'deferred':issues.length||orderingIssues.length||stock.some(r=>r.status!=='in-stock')?'needs-confirmation':'sources-in-stock',
  ...(technical?{technicalParts:technical.checks}:{}),
  cadVerification:'not-performed',terminalVerification:'not-tested',physicalVerification:'not-tested',requirements:checks,
  issues:unique(issues),orderingIssues,stock,omitted,accessoryConnections:packages.connections||[],checkedAt:new Date().toISOString()};
 return {selection:{...s,architectureIssues:inspectArchitecture(s.architecture,s.parts).issues},boundSelection:original,report};
}
