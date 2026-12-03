import {hardwareScopeInstructions} from './device-connection.mjs';
import {requirementUserEvidence} from './design-requirements.mjs';
import {runtimeCapabilityEvidence,capabilityInstructions} from './design-capabilities.mjs';
import {applyArchitectureRevision,architectureRevisionSchema,deviceUseInstructions,validateArchitectureRevision} from './design-architecture.mjs';
import {structuredCall,format,addModelData,designDeliverableScope,productDesignScope,responseProvenance} from './design-review.mjs';
import {officialStageGuide} from './official-skills.mjs';
import {validateInteraction,validateInteractionGeometry} from '../interaction-model.js';
import {reviewInteractionGeometry} from './interaction-geometry-review.mjs';
import {reconstructedGeometry} from './part-reconstruction.mjs';
import {MAX_CAD_BODIES,MAX_CAD_FEATURES} from '../cad-plan.js';
import {modelingGuide,closedLoopGuide} from './modeling-guide.mjs';
import {partIdentity} from '../part-records.js';
import {hasLocalCodex} from './openai-response.mjs';
import {cadFeatureTupleInput,candidateForModel,geometryForModel,invalidTerminalBindings,mechanicalRepairEvidence,reconstructedPartsInput} from './model-geometry-input.mjs';
const s={type:'string'},object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const strings={type:'array',items:s};
const reselectSchema={anyOf:[{type:'null'},object({reason:s,failedApproach:s,requiredInterface:s})]};
const schema=object({requirementBasis:object({userQuotes:strings,implementationAssumptions:strings}),reselectModules:reselectSchema,architectureRevision:architectureRevisionSchema,strategy:{type:'string',enum:['repair','replan']},diagnosis:s,requirements:{type:'array',items:s},requirementsReason:s,changes:{type:'array',items:s},research:{type:'array',items:object({partIndex:{type:'integer'},question:s,reviseIndependentModel:{type:'boolean'}})},acceptance:{type:'array',items:s}});

function coreModels(decisions){
  return new Set((decisions||[]).flatMap(d=>d.members||[]).filter(m=>m.deviceUse==='product-core').map(partIdentity));
}
function changedCore(previous,next){
  if(!next||!previous)return false;
  const before=coreModels(previous),after=coreModels(next);
  return before.size>0&&(before.size!==after.size||[...before].some(id=>!after.has(id)));
}

function repairContext(ctx,state,candidate){
  const userStatements=[ctx.prompt,...(ctx.history||[]).filter(t=>t.role==='user'&&!t.delegated).map(t=>t.text)].filter(Boolean);
  const selection=state.selection,delivery=state.rounds?.at(-1)?.review?.productDelivery;
  const core=coreModels(selection.architecture),problemModels=new Set((delivery?.partIndices||[])
    .map(i=>partIdentity(candidate?.parts?.[i])).filter(Boolean));
  const installed=new Set((candidate?.parts||[]).map(partIdentity));
  const moduleSources=Object.entries(state.sources||{}).filter(([key])=>core.has(key)||problemModels.has(key))
    .map(([,record])=>({model:record.model,sourceUrl:record.sourceUrl,detail:record.detail,
      sourceQuote:record.sourceQuote,requiredFactoryFunctions:record.requiredFactoryFunctions,
      factoryInterfaces:record.factoryInterfaces?.map(({id,kind,quote,sourceUrl})=>({id,kind,quote,sourceUrl})),
      factoryChecks:record.factoryChecks?.map(({id,kind,status,reason})=>({id,kind,status,reason}))}));
  const requirementAcceptance=state.rounds?.at(-1)?.review?.requirementAcceptance;
  const verificationIds=new Set((requirementAcceptance||[]).filter(row=>row.designStatus==='needs-repair').map(row=>row.requirementId));
  const provided=new Set((selection.modulePlan?.coreParts||[]).filter(part=>part.use==='user-provided').map(part=>part.partIndex));
  for(const row of selection.requirementPlan||[])if(row.partIndices.some(i=>provided.has(i)))verificationIds.add(row.requirementId);
  return {deliveryBaseline:state.deliveryBaseline,previousMechanicalChecks:mechanicalRepairEvidence(state.rounds?.at(-1)),
    ...(ctx.intake?{intake:ctx.intake,requirementPlan:selection.requirementPlan,requirementAcceptance,
    requirementEvidence:requirementUserEvidence(ctx,ctx.intake.requirements.filter(r=>verificationIds.has(r.id)))}:{userStatements}),priorSelection:{name:selection.name,summary:selection.summary,modulePlan:selection.modulePlan,
    moduleEvidence:selection.moduleEvidence,requirementBasis:selection.requirementBasis,
    coreModelsMissingFromDraft:candidate?.parts?[...core].filter(key=>!installed.has(key)):[]},moduleSources,productDelivery:delivery};
}

function decideHardwareRoute(plan,state,evidence){
  const basis=plan.requirementBasis||{userQuotes:[],implementationAssumptions:[]};
  const list=rows=>Array.isArray(rows)&&rows.length<=40&&rows.every(s=>typeof s==='string'&&s.trim()&&s.length<=4000);
  if(!list(basis.userQuotes)||!list(basis.implementationAssumptions)||
    basis.userQuotes.some(q=>!(evidence.userStatements||evidence.requirementEvidence.map(row=>row.text)).some(statement=>statement.includes(q.trim()))))
    throw Error('修复计划的 userQuotes 必须逐字出自用户目标或用户的明确回答；其余实现决定请列为 implementationAssumptions。');
  const delivery=evidence.productDelivery,changed=changedCore(state.selection.architecture,plan.architectureRevision?.decisions);
  let request=plan.reselectModules;
  if(request&&!['reason','failedApproach','requiredInterface'].every(k=>typeof request[k]==='string'&&request[k].trim()&&request[k].length<=4000))
    throw Error('重新选型须说明失败方案、具体原因及所需接口。');
  if(!request&&(delivery?.status==='complete-product'||changed)){
    const previous=[...coreModels(state.selection.architecture)].join('、')||state.selection.summary||'当前方案';
    request={reason:delivery?.status==='complete-product'?delivery.evidence:'本次架构修改替换了实现核心功能的部件。',
      failedApproach:previous,requiredInterface:plan.architectureRevision?.decisions?.map(d=>d.interfaces).join('；')||
        '依据用户目标重新查证项目能够用于采集、控制或实现实体交互的接口。'};
  }
  if(request){
    plan.reselectModules={...request,...basis};
    plan.strategy='replan';
    // Their indices refer to the failed BOM. The new selection has its own sourcing pass.
    plan.research=[];
  }
  return plan;
}

export function applyRepairRequirements(state,repair){
  // A replacement verified by the selection stage owns its architecture and
  // requirements. An older plan cannot reapply the failed BOM on resume.
  if(repair.reselectModules)return;
  applyArchitectureRevision(state,repair);
  if(repair.requirementBasis)state.selection={...state.selection,requirementBasis:repair.requirementBasis};
  // Earlier saved plans have no requirements field. Their original baseline
  // remains intact; new plans explicitly reconcile it with the conversation.
  const next=repair.requirements;
  if(!Array.isArray(next)||!next.length||next.length>40||!next.every(r=>typeof r==='string'&&r.trim()&&r.length<=4000))return;
  if(JSON.stringify(next)===JSON.stringify(state.selection.requirements))return;
  state.requirementRevisions??=[];
  state.requirementRevisions.push({attempt:repair.attempt,previous:state.selection.requirements,requirements:next,reason:repair.requirementsReason||repair.diagnosis});
  state.selection={...state.selection,requirements:next};
}
export async function planRepair(ctx,state,env,send,signal){
  const [guide,runtimeGuide,loop]=await Promise.all([officialStageGuide('repair',env),modelingGuide(env,{stage:'repair'}),closedLoopGuide(env)]);
  const candidate=state.candidate||state.lastDraft;
  const localCodex=hasLocalCodex(env);
  const evidence=repairContext(ctx,state,candidate);
  // Recheck persisted candidates with the current validator on resume, so a
  // recovered job also receives independent defects hidden by an older check.
  let currentValidationIssues=[];
  if(candidate?.interaction&&Array.isArray(candidate.parts)&&Array.isArray(candidate.cadPlan?.bodies)){
    try{validateInteraction(candidate.interaction,candidate);}catch(error){currentValidationIssues=error.issues||[error.message];}
  }
  let currentGeometry;
  if(candidate?.cadPlan?.joints?.length>1){
    let interaction=null;
    try{interaction=validateInteractionGeometry(candidate.interaction,{bom:candidate.parts,cadPlan:candidate.cadPlan});}catch{/* Joint geometry can still be checked independently. */}
    currentGeometry=await reviewInteractionGeometry({...candidate,interaction},{signal,local:env.PUBLIC_WORKER!=='1'});
    currentGeometry.reconstructedParts=reconstructedGeometry(state.lastDraft||candidate,state.sources||{});
  }
  const openFindings=(state.issueLedger||[]).filter(row=>row.status==='open');
  const repeated=openFindings.filter(row=>row.streak>=2).map(row=>row.id);
  const replanRequired=state.rounds?.at(-1)?.issueDelta?.decision==='replan'||repeated.length>0;
  const previousRounds=state.rounds?.slice(-3).map(r=>({attempt:r.attempt,issues:r.issues,
    ...(localCodex&&r.repair?.researched&&r.repair?.research?.length?{completedResearch:r.repair.research}:{})}));
  const terminalBindings=localCodex?invalidTerminalBindings(state.lastDraft||candidate):[];
  const reuseEvidence=localCodex?'\n重复的已查问题见 previousRounds.completedResearch，并结合 candidate 的来源与 currentGeometry，复用已保存的结果。只安排取得不同证据且为修复确有必要的查证。terminalBindings 是原始修订基线上的具体路径，标出实体归属错误、未接线与重复声明。修复计划须落实有关端子的电气路径、接点归属和必要的索引修正。\n'+cadFeatureTupleInput+'\n'+reconstructedPartsInput:'';
  const architectureInstruction='逐项检查用户明确要求与上轮 AI 的工程决定。运动是用户明确要求时按原动作、自由度和串联链要求验收；为某一实现方案选定的轴数、形态、位置和机制可以在硬件重新选型时更新。局部修改以既有 architecture 为基线，需要改动时给出 architectureRevision 的 reason 和 decisions。已有旧任务没有架构时不虚构原有约定。'+deviceUseInstructions;
  const capacity=(ctx.intake?hardwareScopeInstructions+'\n':'')+(ctx.intake?'intake.requirements 是正式需求；保持原 ID、语义与验收条件，保留选型到当前 BOM 的映射。只修订 engineeringRequirements 中由设计推导的工程项。逐字引用限于 requirementEvidence 中本项证据，无需逐字引用时把 userQuotes 留空。对 requirementAcceptance 未达标项找具体原因；纯实物待测不得冒充数字缺陷。\n':'')+runtimeGuide.text+'\n'+capabilityInstructions+'\n'+architectureInstruction+'\n当前装配支持 '+MAX_CAD_BODIES+' 个独立 body、累计 '+MAX_CAD_FEATURES+' 个特征。每件实际安装的采购件保留独立锚点与正确数量，不能合并同型号实例规避覆盖检查。查证项仅在现有独立模型的几何或安装基准确需修正时将 reviseIndependentModel 设为 true。只查电气逻辑、更新装配位置或确认已记录资料时保留原模型，填 false。修复步骤必须符合上述当前接口，不安排尚不存在的动态几何求解、快照接口或固件能力来代替缺陷修复。公开资料检索不能索取到货实测、供应商签认或装配方试验；自制件的设计图和参数由 AI 根据现有依据定义，实测保留为后续验证。先核对当前 requirements：它们是先前 AI 的推导，不全是用户的原话。返回完整更新后的 requirements，保留明确核心能力，以最新反馈纠正过时实现假设和超范围承诺，在 requirementsReason 说明变化或沿用的理由。不得为消除报错而降低用户要求或删除未解决的必需功能。';
  const request={instructions:guide.text+'\n'+designDeliverableScope+'\n'+productDesignScope+'\n'+capacity+'\n'+loop.text+'\n你负责实际消除缺陷。根据已经执行的检查选择最小有效修复；连续两轮同类问题仍未解决时，重构失败子系统或更换资料可查的成品模块，不能重复同一份缺孔、缺壳或错接线的草稿。用户不懂硬件，不向用户索取技术补充。不把验收条件降低，也不把无法实现的功能改名为演示功能。currentGeometry 是本次重新执行的逐轴与联动检测，连同 currentValidationIssues 一起处理，不能只看旧评审。研究请求须具体到缺失的孔距/轴线/接口/供电资料或可下载替代文件；最多三件最影响装配的部件。无 CAD 的部件用资料推导的参数模型，不能一直停在下载失败。改变核心硬件或形态时使用 reselectModules；单纯资料不足时先判断能否针对原型号查证。openFindings 按 route 处理：research 先获取具体资料，evidence 先核实当前检查或页面报告；已确认的 platform 项只能采用等效且可验证的现有方案，或留给平台开发。已证实平台缺能力时不要要求 CAD 重做相同操作。replanRequired 为 true 时必须选择 replan，明确替换失败子结构或其建模方法，保留其他正确部分。'+reuseEvidence,input:JSON.stringify({...evidence,runtimeCapabilities:runtimeCapabilityEvidence(candidate),...(ctx.intake?{engineeringRequirements:state.selection.requirements}:{goal:ctx.prompt,conversation:ctx.history,requirements:state.selection.requirements}),architecture:state.selection.architecture,motionRequirements:state.selection.motionRequirements,candidate:localCodex?candidateForModel(candidate):candidate,previousRounds,openFindings,issues:state.issues,currentValidationIssues,currentGeometry:localCodex?geometryForModel(currentGeometry):currentGeometry,repeatedFailures:repeated,replanRequired,...(terminalBindings.length?{terminalBindings}:{})}),text:format('hardware_repair_plan',schema)};
  let result,p;
  for(let attempt=0;attempt<2;attempt++){
    result=await structuredCall(send,env,signal,request,'制定修复方案');
    try{
      p=decideHardwareRoute(result.value,state,evidence);
      if(!p.reselectModules)validateArchitectureRevision(p.architectureRevision,true);
      if(!['repair','replan'].includes(p.strategy)||!Array.isArray(p.changes)||!p.changes.length||!Array.isArray(p.research))throw Error('修复计划缺少可执行修改。');
      if(replanRequired&&p.strategy!=='replan')throw Error('重复缺陷需要重新规划失败子系统。');
      break;
    }catch(error){
      if(attempt)throw error;
      request.input=addModelData(request.input,{previousPlan:result.value,correction:error.message});
    }
  }
  p.research=p.research.filter(r=>Number.isInteger(r.partIndex)&&candidate?.parts?.[r.partIndex]&&typeof r.question==='string').slice(0,3);
  return {...p,...responseProvenance(result),skills:guide.sources,runtimeSkill:runtimeGuide.skill.project,policy:runtimeGuide.skill.policy,repairSkill:loop.skill,...(currentGeometry?{verification:{currentGeometry,currentValidationIssues}}:{}),...(result.recovery?{recovery:result.recovery}:{})};
}
