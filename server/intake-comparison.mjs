// A proposal compares three states: available equipment, the simplest physical
// design, and hardware beyond that baseline. Software work can remain pending.
const text={type:'string'};
const list=items=>({type:'array',items});
const choice=(...values)=>({type:'string',enum:values});
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const physicalGaps=['sensing','action','structure','interface'];
const gapKinds=['none',...physicalGaps,'software','platform-access'];
const requirementIds=list(text);
const part={component:text,requirementIds,contribution:text};
const supportRoles=['standard-power','generic-control','generic-transport','existing-companion'];
export const comparisonSchema=object({mechanism:text,withoutNewHardware:object({plan:text,physicalGapIds:requirementIds,reason:text}),baseline:text,
 baselineComponents:list(object({...part,origin:choice('available','new')})),
 supportingItems:list(object({name:text,role:choice(...supportRoles),purpose:text,condition:text})),
 requirementChecks:list(object({requirementId:text,status:choice('covered','gap','context'),gapKind:choice(...gapKinds),reason:text})),
 additions:list(object(part))});
export const comparisonInstructions='每条路线先写 withoutNewHardware：只用情境中有依据的现有设备和将来自写的软件能做到什么、为什么还缺物理能力，并用 physicalGapIds 列其真实需求编号。不要假设用户已有未说明的专用器件。然后明确 baseline：满足项目的最简单物理方案，允许新买成熟模块；baselineComponents 逐件列路线确实依赖的核心实物，component 原样沿用 implementation / additionalInterfaces 的名称，注明原有 available 或拟添置 new、必要的物理贡献和需求编号。supportingItems 另记一般外部配套，包括标准供电、通用控制或网络转发、用户已有的设置/控制/接收展示终端及其前提；没有可留空。普通配套无需在访谈阶段找品牌和器件原文。若特定电源工况、控制时序、网络接口或物理输入本身决定用户目标是否成立，须在核心接口取证。通用终端可设置、发命令、校时、分析、查看或转发专用硬件的观测，零添件比较也遵守此分工；不能假设它的自带传感器补上采集，被监测的物理量若没有用户已知可用的专用实物来源，列入 physicalGapIds。用相同的物理原理、输入输出与数据走向命名 mechanism，不含品牌或 SKU，只有型号不同的候选算同一路线，不需要凑替代路线。每个正式需求在 requirementChecks 恰有一项，对这个基线评估 covered/gap/context，给具体可观察的 reason。gapKind 说明缺的感知、动作、结构、传输、待开发软件或平台权限；covered/context 填 none。能提供合理原始信号/动作和数据途径时，识别效果、算法、驱动或未实现的软件仍可留作后续验收，不据此增加器件；未获取的必要物理信息要如实记 gap。需要超过最简基线时，additions 逐件指出原方案缺少的实际物理能力、具体需求编号和新增贡献。把所有新增器件一股脑归入 baseline 也需能逐件说明移除后损失的必要能力。基线已足够，additions 留空。涉及手感、隐私和使用偏好时，可用可观察的场景说明，不必编造数值。';
const clean=(value,max=1200)=>typeof value==='string'&&value.trim()&&value.length<=max;
const componentKey=s=>s.normalize('NFKC').trim().toLowerCase();
export const mechanismKey=s=>componentKey(s).replace(/[\p{P}\p{S}\s]/gu,'');

function checkCoreNames(c,components,fail){
 const names=[...components.values()],seen=new Map(),issues=[],repair=[];
 for(const field of ['baselineComponents','additions']){
  const rows=c[field];
  if(!Array.isArray(rows))fail(field+' 应是核心器件数组。');

  if(rows.length>24)fail(field+' 有 '+rows.length+' 行，超过路线分配上限 24 行。');
  for(const [index,row] of rows.entries()){
   const where=field+'['+index+']',shown=clean(row?.component,200)?row.component:'',key=shown&&componentKey(shown);
   if(!components.has(key)){issues.push(where+' 未匹配：'+(shown||'缺少器件名'));repair.push({code:'unallocated-row',path:'comparison.'+where});continue;}
   if(seen.has(key)){issues.push(where+' 重复列出 '+components.get(key)+'（已在 '+seen.get(key)+'）');repair.push({code:'duplicate-core',path:'comparison.'+where});}
   else seen.set(key,where);
  }
 }
 const missing=names.filter(name=>!seen.has(componentKey(name)));
 if(missing.length){issues.push('遗漏已声明的核心器件：'+missing.join('、'));for(const component of missing)repair.push({code:'missing-allocation',component,path:'comparison.baselineComponents'});}
 if(!c.baselineComponents.length&&!issues.length)fail('baselineComponents 为空，最简方案需要至少一个已声明的核心物理接口。');
 if(issues.length){
  const count=c.baselineComponents.length+c.additions.length;
  const size=count>components.size?'核心分配共 '+count+' 行，但接口只声明了 '+components.size+' 个不同器件。':'';
  fail(size+issues.join('；')+'。允许的完整核心名称：'+names.join('、')+'。逐字使用原名；标准供电、通用配套或已有收发端请另列 supportingItems。',repair);
 }
}
export function validateComparison(route,requirements){
 const c=route.comparison,label=route.id+' comparison';
 const fail=(message,repairIssues)=>{const error=Error(label+' '+message);if(repairIssues)error.repairIssues=repairIssues;throw error;};
 const byId=new Map(requirements.map(r=>[r.id,r]));
 function ids(value,field,allowEmpty=false){
  if(!Array.isArray(value)||(!allowEmpty&&!value.length)||new Set(value).size!==value.length||value.some(id=>!byId.has(id)))
   fail(field+' 必须准确引用正式需求编号。');
  return [...value];
 }
 if(!c||!clean(c.mechanism,220)||!mechanismKey(c.mechanism)||!clean(c.baseline,1600))fail('需给出物理机制和数据路径、最简成立的硬件方案；同原理的型号替代属于同一机制。');
 const start=c.withoutNewHardware;
 if(!clean(start?.plan)||!clean(start.reason))fail('先说明已有设备和软件在零新增硬件时的能力及物理限制。');
 const physicalGapIds=ids(start.physicalGapIds,'withoutNewHardware.physicalGapIds',true);
 if(!Array.isArray(c.requirementChecks)||c.requirementChecks.length!==requirements.length)fail('最简基线必须逐项比较全部正式需求：'+[...byId.keys()].join('、')+'。');
 const checks=new Map();
 for(const [index,row] of c.requirementChecks.entries()){
  const req=byId.get(row?.requirementId);
  if(!req||checks.has(req.id)||!clean(row.reason)||!['gap','covered','context'].includes(row.status)||!gapKinds.includes(row.gapKind)||
     (row.status==='gap')!==(row.gapKind!=='none')||(row.status==='context'&&!['fact','delegated'].includes(req.kind)))
   fail((row?.requirementId||'requirementChecks')+' 需唯一记录基线覆盖状况、实际缺口及依据；目标、偏好或硬约束不能标为纯背景。',
    req&&!checks.has(req.id)?[{code:'requirement-check',path:'comparison.requirementChecks['+index+']',requirementId:req.id}]:undefined);
  checks.set(req.id,{requirementId:req.id,status:row.status,gapKind:row.gapKind,reason:row.reason.trim()});
 }
 for(const id of physicalGapIds)if(checks.get(id)?.status==='context')
  fail(id+' 是纯背景，不能作为零添件方案的物理缺口。');
 const components=new Map([route.implementation,...(route.additionalInterfaces||[])].map(i=>[componentKey(i.component),i.component]));
 checkCoreNames(c,components,fail);
 const support=c.supportingItems===undefined?[]:c.supportingItems;
 if(!Array.isArray(support)||support.length>24)fail('supportingItems 应是最多 24 项的配套清单。');
 const supportingItems=support.map((item,index)=>{
  if(!clean(item?.name,200)||!supportRoles.includes(item.role)||!clean(item.purpose)||
    typeof item.condition!=='string'||item.condition.length>1200)
   fail('supportingItems['+index+'] 需注明配套名称、一般作用、角色与使用前提。');
  if(components.has(componentKey(item.name)))fail(item.name+' 已有核心接口，请保留在核心分配中。');
  return {name:item.name.trim(),role:item.role,purpose:item.purpose.trim(),condition:item.condition.trim()};
 });
 const coveredGaps=new Set();
 function parts(rows,baseline){
  const field=baseline?'baselineComponents':'additions';
  return rows.map(row=>{
   const name=components.get(componentKey(row.component));
   if(!clean(row.contribution))fail(field+' 中的 '+name+' 缺少承担的物理作用。');
   const refs=ids(row.requirementIds,name);
   if(baseline&&!['new','available'].includes(row.origin))fail(name+' 需区分已知可用和拟新增的实物。');
   if((!baseline||row.origin==='new')&&!refs.some(id=>physicalGapIds.includes(id)))
    fail(name+' 没有对应零添件方案的物理缺口，请沿用更简单的设备或说明必要的物理能力。',
      [{code:'zero-hardware-gap',path:'comparison.withoutNewHardware',component:name,requirementIds:refs.filter(id=>checks.get(id)?.status!=='context')}]);
   if(!baseline){
    const actual=refs.filter(id=>physicalGaps.includes(checks.get(id).gapKind));
    if(!actual.length)fail(name+' 增加硬件至少须解决最简基线的一项物理缺口；'+refs.map(id=>id+'='+checks.get(id).gapKind).join('、')+'。尚待开发的软件或未核实的平台权限不能作为加件依据。');
    actual.forEach(id=>coveredGaps.add(id));
   }
   return {component:name,requirementIds:refs,contribution:row.contribution.trim(),...(baseline?{origin:row.origin}:{})};
  });
 }
 const baselineComponents=parts(c.baselineComponents,true),additions=parts(c.additions,false);
 const uncovered=[...checks.values()].flatMap((row,index)=>physicalGaps.includes(row.gapKind)&&!coveredGaps.has(row.requirementId)
  ?[{code:'uncovered-physical-gap',path:'comparison.requirementChecks['+index+']',requirementId:row.requirementId,gapKind:row.gapKind}]:[]);
 if(uncovered.length)fail(uncovered.map(i=>i.requirementId+' 尚缺 '+i.gapKind).join('、')+'，完整路线没有指出能补足这一物理缺口的器件。',uncovered);
 return {mechanism:c.mechanism.trim(),withoutNewHardware:{plan:start.plan.trim(),reason:start.reason.trim(),physicalGapIds},
  baseline:c.baseline.trim(),baselineComponents,...(supportingItems.length?{supportingItems}:{}),requirementChecks:[...checks.values()],additions};
}

export function checkDeferredGaps(routeId,comparison,handoffs){
 for(const check of comparison.requirementChecks){
  const responsibility={software:'downstream-software','platform-access':'platform-access'}[check.gapKind];
  if(responsibility&&!handoffs.some(h=>h.responsibility===responsibility&&h.requirementIds.includes(check.requirementId)))
   throw Error(routeId+' '+check.requirementId+' 的 '+check.gapKind+' 待办需要对应的 '+responsibility+' 交接，写明硬件已给的输入、后续输出和验收前提。此阶段无需实现软件或取得真机授权。');
 }
}
