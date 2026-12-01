// User acceptance (what is required or permitted) and engineering search
// order are independent. A researched protocol never becomes a user constraint.
export const implementationComparisonInstructions='先确定用户实际需要的使用结果、物理输入/动作和终端数据边界。implementationChoices 仅记录影响本次选型的使用或实现条件。required 只用于用户原话明确必须满足的项；any-of 是用户明确接受任选一种，证实一条足够；open 表示用户要求某种结果而没有指定实现，options=[]。前两类 options 用用户原话中的短语，sourceId 和 quote 指向该正式需求的用户答复。不得把没有指定的有线/无线协议、供应商品牌或模型提出的做法写成硬条件。用户接受多种送达时间或方式，不等于产品必须同时支持每一种。工程上必需但用户没有指定的最低接口写进 need，不编造用户引文。'
 +' 用 baseline 写能交付已确认结果的最小配置和首要待证事实。先比较一个信号通道、一个合适位置或一条数据路径与上层软件能做到什么。对多通道、阵列或其他更复杂的配置，实际需要它时用 necessity/simplerAlternative 写去掉额外通道将丢失哪项明确功能、依据或待检验条件。额外功能可能是现成模块附带的能力；比较完成相同要求所需的整套费用、外接件和集成工作。集成件即使功能较多也可能更合适；没有报价或文证时保留未知。不要把可选功能、更多内置通道或标称无线速度当作必须采购的能力。';
export const strategyPlanningInstructions='researchStrategies 是工程查证的优先顺序，每项用 mechanism 说明不同的物理/数据路径，用 evidenceTarget 指出哪项接口、数据、容量或实物条件会证实或排除它。优先比较最简单足够的现成方案。选型前先用一次货架调查对可接受路径及现成搭法进行横向比较，优先详细查证最有利的路线；后续深入查证用于解释关键取舍或解决证据缺口，最多三条，不凑数量；只换型号或供应商不算换策略。不同物理路径确实会改变效果、资料或成本时，保留在有依据时可行的备选空间。协议未指定时先按载荷、使用范围、接收端条件等搜索，允许商用品资料指向不同的具体连接方法。把用户可接受的不同使用方式写入现有 routeOptions 时，它们是互斥备选，按实际共享或独有的 needIds 映射；不因用户已经接受多种方式就把所有方式捆绑起来、只研究一种未经指定的协议，或让用户选择技术名词。某条研究策略只适用于部分备选时列 routeOptionIds；不限制备选时填 []。一个直接查证项就够时 researchStrategies 可空。';

const text={type:'string'},texts={type:'array',items:text};
export function implementationBasisSchema(record,requirementId){
 return record({
  implementationChoices:{type:'array',maxItems:24,items:record({requirementId,needIds:texts,mode:{type:'string',enum:['open','any-of','required']},
   options:texts,sourceId:text,quote:text})},
  researchStrategies:{type:'array',maxItems:3,items:record({id:text,needIds:texts,routeOptionIds:texts,mechanism:text,evidenceTarget:text})}
 });
}

// IDs label rows. Search effort is determined by the method, evidence and declared scope.
export function distinctResearchStrategies(strategies){
 const seen=new Set();
 return strategies.filter(({mechanism,evidenceTarget,needIds,routeOptionIds})=>{
  const key=JSON.stringify([mechanism.trim(),evidenceTarget.trim(),[...needIds].sort(),[...routeOptionIds].sort()]);
  if(seen.has(key))return false;
  seen.add(key);return true;
 });
}

// Every research phase receives the same scoped technical alternatives, in
// order. Older plans still have a baseline and routeOptions.
export function implementationResearchContext(plan,needIds){
 const selected=new Set(needIds||[]),applies=row=>!selected.size||row.needIds.some(id=>selected.has(id));
 return {baseline:plan?.baseline||'',implementationChoices:(plan?.implementationBasis?.implementationChoices||[]).filter(applies),
  researchStrategies:distinctResearchStrategies((plan?.implementationBasis?.researchStrategies||[]).filter(applies))};
}

export function retainedImplementationBasis(basis,needs,options){
 if(!basis)return undefined;
 const remaining=new Set(needs.map(n=>n.id)),routes=new Set(options.map(o=>o.id));
 // A user condition remains part of acceptance even when it no longer
 // requires a dedicated interface. An empty need list keeps it out of
 // component-specific queries while preserving it for route comparison.
 const implementationChoices=basis.implementationChoices.map(choice=>({...choice,needIds:choice.needIds.filter(id=>remaining.has(id))}));
 // A strategy whose mechanism relies on a removed input cannot justify looking
 // it up again. Return to the remaining baseline when no strategy is applicable.
 const researchStrategies=basis.researchStrategies.flatMap(strategy=>{
  if(!strategy.needIds.every(id=>remaining.has(id)))return [];
  const routeOptionIds=strategy.routeOptionIds.filter(id=>routes.has(id));
  return strategy.routeOptionIds.length&&!routeOptionIds.length?[]:[{...strategy,routeOptionIds}];
 });
 return {implementationChoices,researchStrategies:distinctResearchStrategies(researchStrategies)};
}
