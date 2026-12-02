// Work out which physical interfaces actually need investigation before naming models or consulting vendors.
import {distinctResearchStrategies,implementationBasisSchema,implementationComparisonInstructions,strategyPlanningInstructions} from './intake-implementation-basis.mjs';
import {format,structuredCall,ModelStageError} from './design-review.mjs';
import {record,discussionBudget,observeIntakeReplay} from './intake-research.mjs';
import {hardwareScopeInstructions,prototypeEnvironment} from './device-connection.mjs';
import {baselineIssues,validateIntakePlan} from './intake-baseline-validation.mjs';
import {repairBaselineFields} from './intake-baseline-repair.mjs';
import {intakeDeviceInstructions,deviceUses,physicalFunctions,physicalSources} from './intake-device-scope.mjs';
import {supplyPolicy} from './intake-supply-comparison.mjs';
import {localCodexEffort} from './openai-response.mjs';
export {validateIntakePlan};

const text={type:'string'},strings={type:'array',items:text},rows=items=>({type:'array',items});
export function intakePlanSchema(requirements){
  const requirementId={type:'string',enum:requirements.map(r=>r.id),description:'已有规范需求的 requirementId。'};
  const needIds={...strings,description:'只引用本方案 needs[].id。'};
  return record({
    supplyPolicy:{type:'string',enum:[supplyPolicy]},status:{type:'string',enum:['research','no-new-hardware','unresolved']},baseline:text,
    withoutNewHardware:record({plan:text,physicalSource:{type:'string',enum:physicalSources},physicalGapIds:{...rows(requirementId),description:'只填零添件仍有物理缺口的正式需求 requirementId。'},reason:text}),
    assessment:rows(record({requirementId,baselineContribution:text,needIds})),
    implementationBasis:implementationBasisSchema(record,requirementId),
    moduleSeparations:rows(record({firstNeedId:text,secondNeedId:text,firstLocation:text,secondLocation:text,sourceIds:strings})),
    routeOptions:rows(record({id:text,mechanism:text,useImpact:text,needIds})),
    needs:rows(record({id:{...text,description:'本次新定义的短 needId，供 assessment / routeOptions 的 needIds 引用。'},role:text,
      requiredInterface:{...text,description:'只写这件实物须提供的信号、动作或通信，以及直接对端、方向与载荷。另一台设备再与第三台设备通信属于独立交接，保留在路线与用户结果验收里。'},
      requirementIds:rows(requirementId),necessity:text,simplerAlternative:text,deviceUse:{type:'string',enum:deviceUses},
      physicalFunction:{type:'string',enum:physicalFunctions},existingModel:text,existingSourceIds:strings})),note:text
  });
}

const maximumBaselineBudget=65536;
function firstBudget(requirements,env){
  const effort=localCodexEffort(env)||env.OPENAI_REASONING_EFFORT||'max';
  const length=requirements.reduce((n,r)=>n+(r.text?.length||0)+(r.acceptance?.length||0),0);
  return ['max','ultra'].includes(effort)&&(requirements.length>=4||length>=2400)?maximumBaselineBudget:32768;
}
function baselineLimit(truncation){
  const message=truncation.status==='reserved'?'该基线的唯一继续请求已发起，尚未收到可验证的完整结果。':
    '基线已达到 '+maximumBaselineBudget.toLocaleString('en-US')+' 的输出上限，仍未得到完整可校验的方案。';
  return new ModelStageError(message);
}

export async function planIntakeBaseline({requirements,outcome,revision,selectionRules,priorDiagnosis,previousDraft,onDraft,sources=[]},env,send,signal){
  const instructions=(selectionRules||'')+' '+implementationComparisonInstructions+' '+strategyPlanningInstructions+' '+intakeDeviceInstructions+' 登录已有终端不等于可用本地传感。用 physicalFunction 与 deviceUse 记录每项实际作用和承担它的实物。仅终端命令或已有数据整理在零添件比较用 not-needed；需要新的物理信号而无确定专用来源用 missing。existingModel 只填用户已拥有的具体型号，existingSourceIds 引用户原话，否则填空字符串和空数组。 '+hardwareScopeInstructions+' 只输出符合 schema 的最简基线，每个说明字段一两句，不写分析过程、不重复转述原话，不查网、不选品牌或料号。先按 sources 的用户回答及其问题背景对照 requirements。原话限定“只需要”时它决定本次观测范围；助手列过的选项不能算用户选择。明确排除的结果不能指定独立观测。若一个有时间戳的主要输入加软件已能提供用户要的逐次记录/比较，将这套有输入的方案作为比较基线，再考虑任何额外物理观测。先比对已有专用设备及自写软件，再用最简单的专用信号、动作或工艺实现目标。对每条正式需求只写一条 assessment。needs 只放移除后会丢失必要功能的独立接口，说明必要性以及为何更简单的替代不够；一件可以支持多条需求。宽泛目标不要求观测所有可能指标；普通供电、显示和待写软件无特殊实体要求时不单列。终端承担分析或上层控制时，把板端必要的数据出口或命令入口关联到相应需求，先查能否由已有或集成的模块提供；接口确有缺口才增查主板或桥接件。同一方案的不同接口默认先查现成一体模块。只有用户明确需要两个实体安装位置时列 moduleSeparations，列出两项 needId、两处位置的用户原词和出处 sourceIds，其他情况填 []。体验尚需选择或用户明确接受其中任意一种时，有不同使用条件的方案列互斥 routeOptions；同一体验的不同技术实现可用 researchStrategies，只换型号不列。有待证实且能查的专用接口用 research（包括用户已经拥有的可用实物）；已有设备及软件已足且无新增物理功能才用 no-new-hardware；功能要求无法形成可查物理假设用 unresolved。未取证的可行性是待查假设。physicalGapIds、assessment[].requirementId、needs[].requirementIds 取自 requirements[].id；assessment 和 routeOptions 的 needIds 取自 needs[].id。若有 priorDiagnosis，沿用仍有效部分，仅调整已指出的问题。';
  const input={requirements,outcome,sources,prototypeEnvironment,...revision,...(priorDiagnosis?{priorDiagnosis}: {})};
  let snapshot=previousDraft;
  const persist=async next=>{
    snapshot=next;
    if(onDraft)await onDraft(next);
    // Raw drafts stay in the project checkpoint or the explicit private replay sink.
    observeIntakeReplay(env,'baseline-draft',()=>({source:next.repairAttempts?'field-repair':'initial',...next}));
  };
  if(!snapshot||(!Object.hasOwn(snapshot,'draft')&&snapshot.truncation)){
    // The continuation is reserved durably before dispatch. An ambiguous
    // service interruption cannot spend the same allowance again on resume.
    if(snapshot?.truncation)throw baselineLimit(snapshot.truncation);
    const initialBudget=firstBudget(requirements,env);
    const call=(max_output_tokens,data)=>structuredCall(send,env,signal,{instructions,input:JSON.stringify(data),max_output_tokens,
      text:format('hardware_intake_baseline_plan',intakePlanSchema(requirements))},'比较最简硬件方案',
      {timeoutMs:discussionBudget(env).baseline,retryTruncation:false,captureIncompleteText:true});
    let result;
    try{result=await call(initialBudget,input);}
    catch(error){
      if(error.incompleteReason!=='max_output_tokens')throw error;
      const retry=initialBudget<maximumBaselineBudget;
      const truncation={status:retry?'reserved':'exhausted',attempts:retry?1:0,initialBudget,retryBudget:retry?maximumBaselineBudget:0,
        partialOutput:error.partialOutput||'',usage:error.usage};
      await persist({truncation});
      if(!retry)throw baselineLimit(truncation);
      try{
        result=await call(maximumBaselineBudget,{...input,continuation:{reason:'max_output_tokens',priorPartial:truncation.partialOutput,
          instruction:'上次达到额度，partial 仅是可能不完整的可见草稿。沿用仍有依据的内容与原始需求，用简短字段返回一份完整 JSON，不只续写尾部。'}});
      }catch(next){
        if(next.incompleteReason!=='max_output_tokens')throw next;
        const exhausted={...truncation,status:'exhausted',lastPartialOutput:next.partialOutput||'',lastUsage:next.usage};
        await persist({truncation:exhausted});throw baselineLimit(exhausted);
      }
    }
    const draft=result.value??null;
    await persist({...(snapshot?.truncation?{truncation:{...snapshot.truncation,status:'completed'}}:{}),
      originalDraft:draft,draft,issues:baselineIssues(draft,requirements,sources),repairAttempts:0});
  }
  // Recompute scope from the actual draft on every resume. Saved paths are
  // provenance, not authority to modify an otherwise valid field.
  let issues=baselineIssues(snapshot.draft,requirements,sources);
  while(issues.length&&snapshot.repairAttempts<2){
    try{
      const {plan,patches}=await repairBaselineFields({draft:snapshot.draft,requirements,sources,issues,
        previousRejection:snapshot.patchRejection},env,send,signal);
      issues=baselineIssues(plan,requirements,sources);
      await persist({...snapshot,draft:plan,issues,patches:[...(snapshot.patches||[]),...patches],
        repairAttempts:snapshot.repairAttempts+1,patchRejection:null});
    }catch(error){
      if(!error.baselinePatchInvalid)throw error; // retrying an interrupted model call continues the very same draft
      await persist({...snapshot,issues,repairAttempts:snapshot.repairAttempts+1,patchRejection:error.message});
    }
  }
  if(issues.length){
    const details=issues.slice(0,4).map(i=>(i.path||'/')+' '+i.reason+(i.allowedValues?.length?' 可用编号 '+i.allowedValues.join('、')+'。':''));
    throw new ModelStageError('最简硬件方案仍有待修字段。'+details.join('；')+(snapshot.patchRejection?' 最近的修订未采用：'+snapshot.patchRejection:''));
  }
  let plan=snapshot.draft;
  if(plan.implementationBasis){
    const basis=plan.implementationBasis;
    plan={...plan,implementationBasis:{...basis,researchStrategies:distinctResearchStrategies(basis.researchStrategies)}};
  }
  observeIntakeReplay(env,'baseline-plan',()=>({attempt:snapshot.repairAttempts+1,plan}));
  return plan;
}
