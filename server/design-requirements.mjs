import {selectedConnectionDelivery,transferReferenceKey} from './device-connection.mjs';
import {partIdentity} from '../part-records.js';
import {verifiedLinearTravel} from './design-defects.mjs';
import {quotePosition} from './part-selection-source.mjs';

const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const string={type:'string'};
export const acceptanceSchema={type:'array',items:object({requirementId:string,
 designStatus:{type:'string',enum:['supported','needs-repair','context-only']},
 evidenceIds:{type:'array',items:string},note:string,physicalCheck:string})};
const hardwareCheckSchema=object({status:{type:'string',enum:['sufficient','physical-gap','conditional-access','not-applicable']},reason:string,evidenceIds:{type:'array',items:string}});
export const hardwareAcceptanceSchema={type:'array',items:object({...acceptanceSchema.items.properties,hardwareCheck:hardwareCheckSchema})};
const transferCheckSchema=object({transferId:string,status:{type:'string',enum:['documented','conditional','insufficient']},
 reason:string,evidenceIds:{type:'array',items:string},pendingCheck:string});
export const terminalAcceptanceSchema={type:'array',items:object({...hardwareAcceptanceSchema.items.properties,
 transferChecks:{type:'array',items:transferCheckSchema}})};
export const terminalAcceptanceInstructions='对每项 requirementBindings.routeAssessments 中列出的 transferId 逐条填写 transferChecks；无传输填空数组。独立设备和终端之间的数据与命令只能无线传输。核对当前选用主板的无线原文，单列设备内部外设所需的主机角色。逐个核对本版 BOM 的板端、终端、收发方向、数据或指令、所需信号质量或动作能力。currentEvidenceIds 列出对应本版型号与已签引文的资料。逐条读原文，给出实际使用的本项 evidenceIds；每一项必要能力均有文证才填 documented。终端权限、软件或实测条件未定填 conditional 并列出 pendingCheck；物理载荷不符、接口证据缺失等填 insufficient。能连线、供电、蓝牙配对或同步，不能证明已传到具体终端或实现最终用户体验。';
export const hardwareAcceptanceInstructions='hardwareCheck 只独立判断正式要求对应的硬件基础。用 sufficient（所需原始信号、供电或动作可由当前设计支持）、physical-gap（缺必要物理信息或已证实接口不通）、conditional-access（目标平台、型号或授权待核实），并引用本项 availableEvidence 的真实 ID 说明原因。无 hardwareBoundary 的行填 not-applicable 与空数组。缺软件、App、算法、驱动和真机验证不可作为 physical-gap。未来的软件或授权不能弥补实际缺少的物理测量。';
export const acceptanceInstructions='正式 intake.requirements 是用户需求与验收依据；访谈原文仅供理解，不能以自行推导的形态替换需求。逐个 requirementId 给出 requirementAcceptance，对照其原始 acceptance、已研究路线以及 requirementBindings 的本版实际 BOM。已注明 context-only 的事实和委托按上下文记录，无须发明部件或实测。对其他项引用该行的 availableEvidence 中本轮真实 ID，并解释为什么证据覆盖此次数字设计；单一 BOM 名称不能证明可用的功能、机构、隐私或精度。商品匹配只验证货号；结构定义与编译仅验证当前 CAD 表达。events 中的 injectedEvents 是注入的信号，不能证明硬件检测成功。端子定位不等于通电或通信。不符合、证据不够或仍有可在数字设计中解决的缺口时填 needs-repair。softwareHandoff 单列了终端软件职责。已有明确输入、输出和验收方法时可记录已完成分工，用 physicalCheck 保留尚待软件运行的测试。只有设备到货才能确认的精度、体验、力学、电气、功耗、用户测试等，写成待执行的 physicalCheck；本流程无实物测量。纯上下文或无需后续实测可留空。';

const list=value=>Array.isArray(value)?value:[];
const clean=value=>typeof value==='string'&&value.trim().length>0;

// Only actual user statements referenced by this accepted brief can attest a quote.
export function requirementUserEvidence(ctx,requirements=ctx.intake?.requirements||[]){
 const ids=new Set(requirements.flatMap(r=>r.sourceIds||[]));
 const evidence=[];
 if(ids.has('prompt')&&ctx.prompt)evidence.push({id:'prompt',text:ctx.prompt});
 for(const [index,turn] of (ctx.history||[]).entries()){
  const id='turn:'+index;
  if(ids.has(id)&&turn.role==='user'&&!turn.delegated)evidence.push({id,text:turn.text});
 }
 return evidence;
}

function partEvidence(part,partIndex,candidate,geometry,behavior,wiring,moduleSelection,selectionIndex){
 const rows=[],add=(id,scope,detail)=>rows.push({id:id+':'+partIndex,scope,detail});
 add('bom','design-definition',{model:part.model,spec:part.spec,purpose:part.purpose,qty:part.qty,placement:part.placement});
 const bodies=list(candidate.cadPlan?.bodies).flatMap((body,index)=>body?.partIndex===partIndex?[index]:[]);
 if(bodies.length)add('cad','cad-definition',{bodyIndices:bodies,sizeMm:part.sizeMm,dimensionSource:part.dimensionSource});
 if(bodies.length&&geometry.compilation?.status==='compiled')
  add('mesh','compiled-cad',{bodyIndices:bodies,engine:geometry.compilation.engine});
 const fit=list(geometry.assemblyFit?.rows).filter(row=>row?.partIndex===partIndex&&!row.issues?.length);
 if(fit.length&&geometry.assemblyFit?.status==='nominal-pass')
  add('fit','nominal-assembly',{instances:fit.map(row=>row.instanceIndex),scope:geometry.assemblyFit.scope});
 const sources=list(moduleSelection?.moduleEvidence?.sources).filter(receipt=>receipt.status==='verified'&&receipt.partIndex===selectionIndex&&partIdentity(receipt)===partIdentity(part));
 if(!part.modelSourceInvalidated)sources.forEach((source,index)=>add(index?'interface-'+(index+1):'interface','documented-interface',{
  model:part.model,sourceUrl:source.sourceUrl,interfaceQuote:source.interfaceQuote,sourceSha256:source.sourceSha256,
  ...(source.reading?.decision==='supported'&&source.reading.identity?.length&&source.documentIdentity?.orderCode?
    {documentIdentity:source.documentIdentity,orderingSources:[...new Set(source.reading.identity.map(p=>p.sourceUrl).filter(Boolean))]}:{}),
  ...(source.identityEvidence?{identityEvidence:source.identityEvidence}:{})}));
 const product=list(part.hardwareReference?.items).find(item=>item.name===part.model);
 if(part.sourcing?.productIdentity==='matched'&&part.sourcing.model===part.model&&product?.url&&!part.modelSourceInvalidated)
  add('product','identified-product',{model:part.model,productUrl:product.url});
 const terminals=list(candidate.interaction?.terminals).filter(t=>t?.partIndex===partIndex&&['geometry','datasheet'].includes(t.basis));
 if(wiring?.status==='located'&&terminals.length)add('terminals','terminal-locations',{pins:terminals.map(t=>t.pin)});
 if(behavior?.status==='replayed'&&!behavior.issues?.length){
  const controlIds=new Set(list(candidate.interaction?.controls).filter(c=>c?.partIndex===partIndex).map(c=>c.id));
  const outputIds=new Set(list(candidate.interaction?.outputs).filter(o=>o?.partIndex===partIndex).map(o=>o.id));
  const transitions=list(behavior.observations).filter(t=>t.sourcePartIndex===partIndex||
    controlIds.has(t.action?.controlId)||Object.keys(t.outputChanges||{}).some(key=>outputIds.has(key)));
  if(transitions.length)add('events','simulated-interaction',{events:[...new Set(transitions.map(t=>t.event))],
   injectedEvents:[...new Set(transitions.filter(t=>t.eventKind).map(t=>t.event))]});
 }
 const travel=list(geometry.browserPreview?.travel?.observations).filter(observation=>{
  const motion=candidate.cadPlan?.motions?.[observation.index];
  return geometry.browserPreview.status==='observed'&&verifiedLinearTravel(observation)&&motion&&motion.name===observation.name&&
    (motion.guidePartIndex===partIndex||list(motion.movingBodyIndices).some(i=>bodies.includes(i)));
 });
 if(travel.length)add('travel','browser-preview',{motions:travel.map(o=>o.name)});
 return rows;
}

// Selection and assembly use independent BOM orderings. An ambiguous or changed model needs a new mapping.
export function bindRequirements(intake,moduleSelection,candidate,geometry={},behavior,wiring){
 if(!intake)return undefined;
 const delivery=selectedConnectionDelivery(intake,moduleSelection?.requirementPlan)||moduleSelection?.hardwareBoundary;
 const current=list(candidate?.parts),selected=list(moduleSelection?.selectedParts),plans=list(moduleSelection?.requirementPlan);
 return intake.requirements.map(requirement=>{
  const plan=plans.find(p=>p.requirementId===requirement.id);
  const parts=[],availableEvidence=[];
  for(const selectionIndex of plan?.partIndices||[]){
   const chosen=selected[selectionIndex];
   const matches=current.flatMap((p,i)=>p&&chosen&&partIdentity(chosen)&&partIdentity(p)===partIdentity(chosen)&&p.kind===chosen.kind?[i]:[]);
   const partIndex=matches.length===1?matches[0]:null;
   parts.push({selectionIndex,model:chosen?.model||'',partIndex});
   if(partIndex!==null)availableEvidence.push(...partEvidence(current[partIndex],partIndex,candidate,geometry,behavior,wiring,moduleSelection,selectionIndex));
  }
  const forRequirement=row=>row.requirementIds?.includes(requirement.id)&&plan?.routeIds?.includes(row.routeId);
  const paths=list(delivery?.paths).filter(forRequirement);
  const handoffs=list(delivery?.handoffs).filter(forRequirement);
  const routeAssessments=list(delivery?.routeAssessments).filter(forRequirement).map(({routeId,userOutcome,platformRoles})=>({
   routeId,userOutcome:userOutcome?.requirementIds?.includes(requirement.id)?userOutcome:null,
   platformRoles:{...platformRoles,transfers:list(platformRoles?.transfers).flatMap((transfer,index)=>
    transfer.requirementIds?.includes(requirement.id)?[{...transfer,transferId:routeId+'/'+index}]:[])}
  }));
  // A module may have one selection receipt but several independently checked interface passages.
  // Reuse a signed passage only when selection and this exact assembly still identify the same module.
  const currentInterfaces=availableEvidence.filter(e=>e.scope==='documented-interface');
  for(const route of routeAssessments)for(const transfer of route.platformRoles.transfers){
   const refs=[...list(transfer.evidence),...list(transfer.wirelessEvidence)];
   for(const [n,ref] of refs.entries()){
    const selected=currentInterfaces.find(e=>sameInterfaceModel(e,ref.component,ref.sourceUrl));
    if(!selected||!clean(ref.sourceUrl)||!clean(ref.interfaceQuote)||availableEvidence.some(e=>matchesInterface(e,ref)))continue;
    if(ref.identityEvidence&&!sameVariantProof(selected.detail?.identityEvidence,ref.identityEvidence,ref.component))continue;
    const id='route-interface:'+transfer.transferId+'/'+n;
    availableEvidence.push({id,scope:'documented-interface',detail:{model:selected.detail.model,sourceUrl:ref.sourceUrl,
     interfaceQuote:ref.interfaceQuote,origin:'signed-route',selectionEvidenceId:selected.id,...(selected.detail.documentIdentity?{documentIdentity:selected.detail.documentIdentity}:{}),
     ...(ref.identityEvidence?{identityEvidence:ref.identityEvidence}:{})}});
   }
   const alternatives=[];
   for(const [refIndex,ref] of refs.entries()){
    if(ref.identityEvidence)continue;
    const receipt=moduleSelection?.moduleEvidence?.transferProofs?.find(p=>p.key===transferReferenceKey(route.routeId,transfer,ref));
    if(receipt?.status!=='supported'||!receipt.sources.length)continue;
    const ids=receipt.sources.map(s=>currentInterfaces.find(e=>e.detail.model===s.model&&e.detail.sourceUrl===s.sourceUrl&&
     e.detail.sourceSha256===s.sourceSha256&&e.detail.interfaceQuote===s.interfaceQuote&&e.detail.documentIdentity?.orderCode===s.orderCode)?.id);
    if(ids.every(Boolean))alternatives.push({refIndex,evidenceIds:ids,reason:receipt.reason});
   }
   if(alternatives.length)transfer.reviewedAlternatives=alternatives;
   transfer.currentEvidenceIds=[...new Set([...availableEvidence.filter(e=>refs.some(ref=>matchesInterface(e,ref))).map(e=>e.id),...alternatives.flatMap(a=>a.evidenceIds)])];
  }
  const selectionCheck=moduleSelection?.moduleEvidence?.review?.requirementChecks?.find(item=>item.requirementId===requirement.id);
  // Defer downstream processing only when its physical input is assigned and
  // independently accepted elsewhere on the same route and selected hardware.
  const supportedInputs=plans.filter(p=>p.requirementId!==requirement.id&&p.disposition==='implements'&&
   p.partIndices.some(i=>plan?.partIndices.includes(i)&&moduleSelection.moduleEvidence?.sources?.some(s=>s.partIndex===i&&s.status==='verified'))&&
   moduleSelection.moduleEvidence?.review?.requirementChecks?.some(c=>c.requirementId===p.requirementId&&c.verdict==='accept'));
  const upstream=list(delivery?.handoffs).some(h=>h.responsibility==='physical-required'&&plan?.routeIds.includes(h.routeId)&&
   supportedInputs.some(p=>p.routeIds.includes(h.routeId)&&h.requirementIds.includes(p.requirementId)));
  const softwareOnly=upstream&&selectionCheck?.verdict==='accept'&&handoffs.some(h=>h.responsibility==='downstream-software')&&handoffs.every(h=>h.responsibility==='downstream-software')&&
   paths.every(p=>p.medium==='software')&&routeAssessments.every(r=>!r.platformRoles.transfers.length);
  const hardwareBoundary=!softwareOnly&&(paths.length||handoffs.length||routeAssessments.some(r=>r.platformRoles.transfers.length))?{paths:paths.map(({routeId,id})=>({routeId,id})),responsibilities:[...new Set(handoffs.map(h=>h.responsibility))],
   requiresTargetCheck:paths.some(p=>p.targetStatus==='unknown'||p.permissions.length>0)||handoffs.some(h=>h.responsibility==='platform-access')}:null;

  return {requirementId:requirement.id,...(hardwareBoundary?{hardwareBoundary}:{}),...(softwareOnly?{softwareHandoff:handoffs.map(h=>({input:h.hardwareInput,output:h.expectedOutput,check:h.acceptance}))}:{}),...(routeAssessments.length?{routeAssessments}:{}),...(selectionCheck?{selectionCheck:{verdict:selectionCheck.verdict,reason:selectionCheck.reason}}:{}),kind:requirement.kind,text:requirement.text,sourceIds:requirement.sourceIds,acceptance:requirement.acceptance,
   disposition:plan?.disposition,routeIds:plan?.routeIds||[],implementation:plan?.implementation||'',parts,availableEvidence};
 });
}

const normalizedQuote=text=>String(text??'').normalize('NFKC').replace(/\s+/g,' ').trim();
function sameInterfaceModel(e,component,sourceUrl){
 const key=partIdentity({model:component});
 const identity=e.detail?.documentIdentity;
 return Boolean(key)&&(partIdentity(e.detail)===key||partIdentity({model:e.detail?.identityEvidence?.exactModel})===key||
  Boolean(identity?.orderCode&&!identity.revision&&partIdentity({model:identity.productName})===key&&
    (e.detail.sourceUrl===sourceUrl||e.detail.orderingSources?.includes(sourceUrl))));
}
function sameVariantProof(current,expected,component){
 if(!current||!expected.sourceSha256||expected.exactModel!==component)return false;
 if(['exactModel','baseModel','sourceUrl','sourceSha256','interfaceQuote'].some(key=>current[key]!==expected[key]))return false;
 const a=current.scopeEvidence||current,b=expected.scopeEvidence||expected;
 return ['sourceUrl','sourceSha256','interfaceQuote'].every(key=>a[key]===b[key]);
}
function matchesInterface(e,ref){
 const quote=normalizedQuote(ref?.interfaceQuote),mapping=ref?.identityEvidence;
 if(mapping&&!sameVariantProof(e.detail?.identityEvidence,mapping,ref.component))return false;
 return e.scope==='documented-interface'&&sameInterfaceModel(e,ref.component,ref.sourceUrl)&&
  e.detail.sourceUrl===ref.sourceUrl&&Boolean(quote)&&quotePosition(normalizedQuote(e.detail.interfaceQuote),quote)!==-1;
}

export function transferCoverage(binding,transfer,evidenceIds){
 const evidence=binding.availableEvidence.filter(e=>evidenceIds.includes(e.id));
  const references=[...list(transfer.evidence),...list(transfer.wirelessEvidence)];
  const covered=references.length>0&&references.every((ref,index)=>evidence.some(e=>matchesInterface(e,ref))||
   transfer.reviewedAlternatives?.some(a=>a.refIndex===index&&a.evidenceIds.length&&a.evidenceIds.every(id=>evidence.some(e=>e.id===id))));
  const selectedBoard=binding.parts.find(p=>p.partIndex!==null&&partIdentity(p)===partIdentity({model:transfer.board}));
  const coversBoard=!selectedBoard||evidence.some(e=>e.scope==='documented-interface'&&partIdentity(e.detail)===partIdentity(selectedBoard));
 return covered&&coversBoard&&new Set(evidenceIds).size===evidence.length;
}

function assessTransfers(binding,reviews,gaps){
 const expected=list(binding.routeAssessments).flatMap(r=>r.platformRoles.transfers);
 const submitted=list(reviews);
 const known=new Set(expected.map(t=>t.transferId));
 if(submitted.some(r=>!known.has(r?.transferId)))
  gaps.push('需求 '+binding.requirementId+' 的终端传输复核多出了未列入本项的 transferId。');
 return expected.map(transfer=>{
  const matching=submitted.filter(r=>r?.transferId===transfer.transferId);
  const review=matching.length===1?matching[0]:null;
  const invalid=!review?['transferId']:[
   !['documented','conditional','insufficient'].includes(review.status)&&'status',
   !clean(review.reason)&&'reason',
   (!Array.isArray(review.evidenceIds)||review.evidenceIds.some(id=>!clean(id)))&&'evidenceIds',
   (typeof review.pendingCheck!=='string'||review.status==='conditional'&&!clean(review.pendingCheck))&&'pendingCheck'
  ].filter(Boolean);
  // Preserve other findings and fail this transfer closed. Retrying the whole
  // review as a service outage hides assembly defects behind one bad field.
  if(invalid.length)return {...transfer,deviceVerification:'not-tested',
   finalDesign:{status:'insufficient',evidence:[],pendingCheck:'',
    reason:'请复核终端传输 '+transfer.transferId+' 的字段 '+invalid.join(', ')+'。'}};
  const evidence=binding.availableEvidence.filter(e=>review.evidenceIds.includes(e.id));
  let status=review.status,reason=review.reason;
  if(!transferCoverage(binding,transfer,review.evidenceIds)){
   status='insufficient';reason='本版 BOM 的型号和所引资料未覆盖该传输的全部接口原文，无法确认所列数据或命令。';
  }else if(transfer.confirmation==='insufficient')status='insufficient';
  else if(transfer.confirmation==='conditional'&&status==='documented')status='conditional';
  return {...transfer,finalDesign:{status,reason,evidence,pendingCheck:review.pendingCheck.trim()},
   deviceVerification:'not-tested'};
 });
}

export function assessRequirements(bindings,assessments){
 if(!Array.isArray(assessments)||assessments.length!==bindings.length||
    new Set(assessments.map(a=>a?.requirementId)).size!==bindings.length)throw Error('逐项验收缺少需求编号、出现重复或多余编号。');
 return bindings.map(binding=>{
  const {availableEvidence,routeAssessments=[],...row}=binding;
  const assessment=assessments.find(a=>a?.requirementId===binding.requirementId);
  if(!assessment||!['supported','needs-repair','context-only'].includes(assessment.designStatus)||!clean(assessment.note)||
     typeof assessment.physicalCheck!=='string'||!Array.isArray(assessment.evidenceIds)||assessment.evidenceIds.some(id=>typeof id!=='string'))
   throw Error('需求 '+binding.requirementId+' 没有对应的完整验收记录。');
  const evidence=availableEvidence.filter(e=>assessment.evidenceIds.includes(e.id));
  const gap=[];
  const contextOnly=binding.disposition==='context-only'&&['fact','delegated'].includes(binding.kind);
  if(!clean(binding.implementation)||!contextOnly&&(!binding.parts.length||binding.parts.some(p=>p.partIndex===null)))
   gap.push('选型所指的部件没有唯一对应本版 BOM。');
  if(new Set(assessment.evidenceIds).size!==evidence.length)gap.push('引用的证据不属于这项需求或本轮没有执行。');
  if(assessment.designStatus==='context-only'&&!contextOnly)gap.push('这项需求有设计验收条件，须逐项核验。');
  if(contextOnly&&assessment.designStatus==='supported')gap.push('上下文不能标成已经实现的功能。');
  if(!contextOnly&&!binding.softwareHandoff&&assessment.designStatus==='supported'&&!evidence.some(item=>item.scope!=='design-definition'))
   gap.push('缺少支持验收条件的本版 CAD、查证、模拟或网页证据，单列 BOM 无法确认。');
  if(binding.softwareHandoff&&assessment.hardwareCheck?.status==='physical-gap')gap.push('复核发现分配给软件的输入仍有物理缺口。');
  let hardwareCheck;
  if(binding.hardwareBoundary){
   const check=assessment.hardwareCheck;
   if(!check||!['sufficient','conditional-access','physical-gap','not-applicable'].includes(check.status)||
     !clean(check.reason)||!Array.isArray(check.evidenceIds)||check.evidenceIds.some(id=>typeof id!=='string'))
    throw Error('需求 '+binding.requirementId+' 缺少硬件输入、实现与访问条件的独立复核。');
   const cited=availableEvidence.filter(e=>check.evidenceIds.includes(e.id));
   if(new Set(check.evidenceIds).size!==cited.length)gap.push('硬件复核引用了非本轮或不属于本项的证据。');
   if(check.status==='physical-gap'||check.status==='not-applicable')gap.push(check.status==='physical-gap'?'所需的物理信号、动作或接口仍有缺口。':'本项已声明硬件或交接边界，需要核对。');
   if(['sufficient','conditional-access'].includes(check.status)&&!cited.some(e=>!['design-definition','identified-product'].includes(e.scope)))
    gap.push('缺少本版接口、几何或运行等证据，型号与 BOM 不足以确认原始输入或物理功能。');
   const status=check.status==='sufficient'&&binding.hardwareBoundary.requiresTargetCheck?'conditional-access':check.status;
   hardwareCheck={status,reason:check.reason,evidence:cited.map(e=>e.id),deviceVerification:'not-tested'};
  }
  const transfers=assessTransfers(binding,assessment.transferChecks,gap);
  for(const t of transfers)if(t.finalDesign.status==='insufficient')gap.push(t.transferId+' '+t.finalDesign.reason);
  const outcomeReviews=routeAssessments.filter(r=>r.userOutcome).map(({routeId,userOutcome})=>({routeId,...userOutcome}));
  for(const outcome of outcomeReviews){
   if(['misaligned','needs-choice'].includes(outcome.status))gap.push(outcome.reason);
  }
  const roleReviews=routeAssessments.map(({routeId,platformRoles:{mode,status,reason,pendingChecks}})=>({routeId,mode,status,reason,pendingChecks}));
  const designStatus=gap.length?'needs-repair':binding.softwareHandoff&&assessment.designStatus==='supported'?'deferred-software':assessment.designStatus;
  const physicalCheck=assessment.physicalCheck.trim();
  const userOutcome={criterion:row.acceptance,designStatus,evidenceIds:evidence.map(e=>e.id),routeReviews:outcomeReviews,
   verification:contextOnly?'context-only':'not-tested',pendingChecks:[...new Set([physicalCheck,...outcomeReviews.flatMap(r=>list(r.pendingChecks))].filter(clean))]};
  const platformRoles={routeReviews:roleReviews,transfers,deviceVerification:'not-tested',
   pendingChecks:[...new Set([...roleReviews.flatMap(r=>list(r.pendingChecks)),...transfers.map(t=>t.finalDesign.pendingCheck)].filter(clean))]};
  return {...row,designStatus,userOutcome,platformRoles,...(hardwareCheck?{hardwareCheck}:{}),evidence,note:assessment.note,...(gap.length?{gaps:gap}:{}),
   physicalVerification:physicalCheck?{status:'pending',check:physicalCheck}:{status:'not-tested'}};
 });
}
