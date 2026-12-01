import {format,structuredCall} from './design-review.mjs';
import {validateRoutes} from './intake-record.mjs';
import {hardwareScopeInstructions} from './device-connection.mjs';
import {intakeDeviceInstructions,physicalFunctions} from './intake-device-scope.mjs';
import {validNewGapNeed} from './intake-gap-component.mjs';

const text={type:'string'},strings={type:'array',items:text},values=(...v)=>({type:'string',enum:v});
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const phrased=(s,max=1200)=>typeof s==='string'&&s.trim().length>0&&s.length<=max;
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const unsupported=reason=>({decision:'unsupported',reason});
const functionForGap={sensing:'sensing',action:'actuation',structure:'mechanical'};
const interfaceForFunction={sensing:['signal','programmable','mechanical'],actuation:['command','programmable','mechanical','fabrication'],mechanical:['mechanical','fabrication','programmable']};
function gapSchema(evidence,supplement){
 const ref=values(...evidence.map(e=>e.evidenceId));
 const need=object({id:text,role:text,requiredInterface:text,requirementIds:strings,necessity:text,simplerAlternative:text,
  deviceUse:values('dedicated-hardware'),physicalFunction:values(...physicalFunctions),existingModel:values(''),existingSourceIds:strings});
 const choices=[object({decision:values('unsupported'),reason:text})];
 if(!supplement)choices.push(object({decision:values('research-one'),reason:text,need}));
 if(evidence.length&&!supplement)choices.push(object({decision:values('verify-existing'),reason:text,evidenceId:ref,fact:text,acceptance:text}));
 if(evidence.length)choices.push(object({decision:values('downstream'),reason:text,evidenceId:ref,
  responsibility:values('downstream-software','platform-access'),expectedOutput:text,prerequisite:text,verification:text}),
  object({decision:values('existing-interface'),reason:text,evidenceId:ref,physicalFunction:values(...physicalFunctions)}));
 return object({resolution:{anyOf:choices}});
}
function availableEvidence(input){
 const {candidate,units,observedUrls,plan}=input,urls=new Set(observedUrls),out=[];
 const items=[candidate.implementation,...candidate.additionalInterfaces||[]];
 for(const item of items)for(const unit of units){
  const need=plan.needs.find(n=>n.id===unit.needId);
  if(!need||unit.status!=='verified')continue;
  for(const v of [unit,...unit.alternatives||[]]){
   const d=v.doc,i=v.implementation;
   if(!i||d?.status!=='verified'||!/^[a-f0-9]{64}$/i.test(d.sourceSha256||'')||!urls.has(d.sourceUrl)||d.sourceUrl!==i.sourceUrl||
    d.interfaceQuote!==i.interfaceQuote||['component','kind','interfaceKind','sourceUrl','interfaceQuote'].some(k=>i[k]!==item[k]))continue;
   if(v.optionIds?.length&&!v.optionIds.includes(candidate.id))continue;
   if(need.deviceUse==='companion'&&['sensing','actuation','mechanical'].includes(need.physicalFunction))continue;
   if(interfaceForFunction[need.physicalFunction]&&!interfaceForFunction[need.physicalFunction].includes(i.interfaceKind))continue;
   if(out.some(r=>r.needId===need.id&&r.sourceUrl===d.sourceUrl&&r.interfaceQuote===d.interfaceQuote))continue;
   out.push({evidenceId:'E'+(out.length+1),needId:need.id,component:i.component,interfaceKind:i.interfaceKind,
    physicalFunction:need.physicalFunction,interfaceDescription:i.interfaceDescription,sourceUrl:d.sourceUrl,
    ...(d.identityEvidence?.sourceUrl&&urls.has(d.identityEvidence.sourceUrl)?{orderSourceUrl:d.identityEvidence.sourceUrl}:{}),
    sourceSha256:d.sourceSha256,interfaceQuote:d.interfaceQuote});
  }
 }
 const extra=input.supplement;
 if(extra){
  const base=out.find(e=>e.needId===extra.needId&&e.component===extra.modelId&&e.sourceSha256===extra.originHash);
  const doc=extra.evidence?.doc;
  if(base&&doc?.status==='verified'&&doc.reading?.decision==='supported'&&urls.has(doc.sourceUrl)&&doc.reading.physicalInterface?.length)
   out.push({...base,evidenceId:'E'+(out.length+1),fact:extra.fact,interfaceDescription:extra.fact,
    sourceUrl:doc.sourceUrl,sourceSha256:doc.sourceSha256,interfaceQuote:doc.interfaceQuote});
 }
 return out;
}

export async function assessIntakeGap(input,env,send,signal){
 const {candidate,issue,requirements,plan,observedUrls}=input;
 const match=/^comparison\.requirementChecks\[(\d+)\]$/.exec(issue?.path||'');
 if(issue?.code!=='uncovered-physical-gap'||!match)return unsupported('未定位到可单独处理的物理缺口。');
 const index=Number(match[1]),row=candidate.comparison?.requirementChecks?.[index],req=requirements.find(r=>r.id===issue.requirementId);
 if(!row||!req||row.requirementId!==req.id||row.status!=='gap'||row.gapKind!==issue.gapKind||
  !['sensing','action','structure','interface'].includes(row.gapKind))return unsupported('缺口与原候选或正式需求不一致。');
 try{validateRoutes([candidate],observedUrls,{requireImplementation:true,requirements});return unsupported('当前完整候选没有这项校验缺陷。');}
 catch(error){if(!error.repairIssues?.some(i=>i.code===issue.code&&i.path===issue.path&&i.requirementId===req.id&&i.gapKind===row.gapKind))
  return unsupported(error.message);}
 const evidence=availableEvidence(input),connections=(candidate.connectionPaths||[]).filter(p=>p.requirementIds.includes(req.id));
 const {value}=await structuredCall(send,env,signal,{
  instructions:[intakeDeviceInstructions,hardwareScopeInstructions,'仅处理一个特定需求的未覆盖物理缺口。证据表中仅有原候选真实使用且已登记的资料引用。独立对照用户原需求、验收条件和精确原文。硬件确能提供必需信息而剩下仅算法、处理或平台授权，选 downstream，列实际输出、前提及从原始输入到目标上的可执行验收。不得将不可观测的信号、机械运动或未证明的平台权限转写为软件任务。当前某项有据接口本来就覆盖所缺实体能力时选 existing-interface，用精确引用说明它如何满足。已有选定型号及接口、只缺该型号的具体参数时，选 verify-existing；点选证据表中的 evidenceId，fact 写一个可查的事实，acceptance 说明原厂资料具体需要表明什么，保留实机表现为待测。不得为同一件硬件新建 need。收到 newlyVerifiedFact 后，仅凭补入的那条证据判断该缺口是否得到解决。既有证据不能支持目标且需要新增一种物理功能时，只提出 research-one 一项无型号、无网址的专用查证事项，限定给该需求，不把尚待开发的软件变成硬件采购。证据不足或需要改变目标时选 unsupported。不要宣称物理性能/送达已经实测。'].join('\n'),
  input:JSON.stringify({issue,requirement:req,candidate,evidence,...(input.supplement?{newlyVerifiedFact:input.supplement.fact}:{})}),
  text:format('hardware_intake_gap_repair',gapSchema(evidence,!!input.supplement))
 },'判定单项物理缺口',{retryTruncation:false});
 if(!exact(value,['resolution']))return unsupported('缺口判定包含无关字段。');
 const r=value.resolution,decision=r?.decision;
 if(!phrased(r?.reason))return unsupported('缺口判定缺少有据理由。');
 if(decision==='unsupported')return unsupported(r.reason);
 const expectedFunction=functionForGap[row.gapKind];
 const makeFactGoal=(ev,fact,acceptance)=>{
  if(input.supplement||!ev||expectedFunction&&ev.physicalFunction!==expectedFunction||!phrased(fact,1200)||!phrased(acceptance,1200))
   return unsupported('同型号补证需要本候选所用的器件、一项具体事实和可检查的判据。');
  return {decision:'verify-existing',needId:ev.needId,modelId:ev.component,sourceUrl:ev.sourceUrl,originHash:ev.sourceSha256,
   fact:fact.trim(),acceptance:acceptance.trim(),...(ev.orderSourceUrl?{orderSourceUrl:ev.orderSourceUrl}:{}),reason:r.reason};
 };
 if(decision==='verify-existing'&&exact(r,['decision','reason','evidenceId','fact','acceptance']))
  return makeFactGoal(evidence.find(e=>e.evidenceId===r.evidenceId),r.fact,r.acceptance);
 if(decision==='research-one'){
  const n=r.need;
  // Older replies used the new-part action but explicitly addressed one existing need and receipt.
  const ev=evidence.find(e=>e.needId===n?.id&&n?.existingSourceIds?.length===1&&n.existingSourceIds[0]===e.evidenceId);
  if(ev&&exact(r,['decision','reason','need'])&&exact(n,['id','role','requiredInterface','requirementIds','necessity','simplerAlternative','deviceUse','physicalFunction','existingModel','existingSourceIds'])&&
     n.deviceUse==='dedicated-hardware'&&n.physicalFunction===ev.physicalFunction&&n.existingModel===''&&n.requirementIds?.length===1&&n.requirementIds[0]===req.id)
   return makeFactGoal(ev,n.requiredInterface,n.necessity);
  if(input.supplement)return unsupported(r.reason);
  if(!exact(r,['decision','reason','need'])||!validNewGapNeed(n,issue,plan))
   return unsupported('新增查证须是仅支持本原需求的一个具体物理单元。');
  return {decision,need:structuredClone(n),reason:r.reason};
 }
 const ev=evidence.find(item=>item.evidenceId===r.evidenceId);
 if(!ev||!phrased(req.acceptance))return unsupported('缺少原候选所用的已核实接口或用户验收条件。');
 if(input.supplement&&!ev.fact)return unsupported('本次判定未引用刚核实的参数，原缺口继续保留。');
 const downstream=decision==='downstream';
 const platform=downstream&&r.responsibility==='platform-access';
 const targetPaths=connections.filter(p=>(['software','hybrid'].includes(p.medium)||p.permissions?.length>0)&&phrased(p.to)&&phrased(p.acceptance));
 if(expectedFunction&&ev.physicalFunction!==expectedFunction)return unsupported('文档所对应的部件未提供本项缺口要求的物理感知、动作或结构作用。');
 if(downstream){
  if(!exact(r,['decision','reason','evidenceId','responsibility','expectedOutput','prerequisite','verification'])||
   !['signal','command','programmable'].includes(ev.interfaceKind)||!['downstream-software','platform-access'].includes(r.responsibility)||![r.expectedOutput,r.prerequisite,r.verification].every(s=>phrased(s,800))||
   platform&&!targetPaths.length)
   return unsupported('未能指出从原始硬件信息到下游处理或目标设备的可检查条件。');
 }else if(decision!=='existing-interface'||!exact(r,['decision','reason','evidenceId','physicalFunction'])||
    !physicalFunctions.includes(r.physicalFunction)||r.physicalFunction!==ev.physicalFunction)
  return unsupported('所引接口、作用或字段与原候选的实体证据不一致。');
 const next=structuredClone(candidate),source=[ev.sourceUrl];
 if(!next.sources.some(s=>s.url===ev.sourceUrl))next.sources.push({url:ev.sourceUrl,title:ev.component});
 const originalAcceptance=req.acceptance.trim();
 const verification=platform?targetPaths.map(p=>p.acceptance).join(' '):r.verification;
 const combined=downstream?originalAcceptance+' '+verification:originalAcceptance;
 const acceptance=combined.length<=1000?combined:('按原需求 '+req.id+' 的验收条件检验该接口。');
 const handoff={requirementIds:[req.id],responsibility:downstream?r.responsibility:'physical-required',
  hardwareInput:ev.component+' — '+ev.interfaceDescription,expectedOutput:platform?req.text:downstream?r.expectedOutput:req.text,
  prerequisite:platform?targetPaths.map(p=>[p.from+' → '+p.to,p.transport,...p.permissions,p.acceptance].join(' · ')).join('；'):downstream?r.prerequisite:'',acceptance,sourceUrls:source};
 next.comparison.requirementChecks[index]={...row,status:downstream?'gap':'covered',
  gapKind:downstream?(r.responsibility==='platform-access'?'platform-access':'software') :'none',reason:platform?'通过已记录的连接路径在目标端核验：'+targetPaths.map(p=>p.acceptance).join(' '):r.reason};
 const handoffs=next.capabilityHandoffs??=[];
 const existing=handoffs.findIndex(h=>h.requirementIds?.length===1&&h.requirementIds[0]===req.id&&h.responsibility===handoff.responsibility&&
  h.sourceUrls?.length===1&&h.sourceUrls[0]===ev.sourceUrl);
 if(existing===-1)handoffs.push(handoff);else handoffs[existing]=handoff;
 try{
  const [validated]=validateRoutes([next],observedUrls,{requireImplementation:true,requirements});
  return {decision,candidate:next,validated,reason:r.reason,evidenceId:ev.evidenceId};
 }catch(error){
  const other=error.repairIssues||[];
  if(other.length&&other.every(i=>i.path!==issue.path&&i.requirementId!==req.id))return {decision,draft:next,reason:error.message,remainingIssues:other};
  return unsupported(error.message);
 }
}
