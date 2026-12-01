import {assessmentSchema,assessmentInstructions,readRouteAssessment,routeAssessmentVersion} from './intake-route-assessment.mjs';
import {comparisonSchema,comparisonInstructions} from './intake-comparison.mjs';
import {connectionPathSchema,capabilityHandoffSchema,hardwareScopeInstructions,prototypeEnvironment} from './device-connection.mjs';
import {format,ModelStageError,structuredCall} from './design-review.mjs';

import {discussionLimits,extendedLocalLimits,highEffortSearch} from './intake-time-limits.mjs';
import {localCodexEffort} from './openai-response.mjs';
export {discussionLimits};
export const discussionBudget=env=>highEffortSearch(localCodexEffort(env))?extendedLocalLimits:discussionLimits;

// Private replay instrumentation: enabled only by an in-process caller or a local
// preload. Regular requests never write or expose these events.
let replayObserver;
export function setIntakeReplayObserver(observer){
  if(observer!=null&&typeof observer!=='function')throw TypeError('Expected a replay callback.');
  replayObserver=observer;
}
export function observeIntakeReplay(env,stage,details){
  const observer=env.INTAKE_REPLAY_OBSERVER??replayObserver;
  if(typeof observer!=='function')return;
  try{Promise.resolve(observer({stage,...structuredClone(details())})).catch(()=>{});}catch{/* Instrumentation cannot change the request. */}
}
function fields(value,keys){
  return Object.fromEntries(keys.filter(k=>typeof value?.[k]==='string').map(k=>[k,value[k].slice(0,2000)]));
}
function snapshotRows(input,keys,lists=[],limit=24){
  if(!Array.isArray(input))return [];
  return input.slice(0,limit).map(row=>{
    const obj=fields(row,keys);
    for(const key of lists)if(Array.isArray(row?.[key]))obj[key]=row[key].filter(v=>typeof v==='string').slice(0,200).map(v=>v.slice(0,2000));
    return obj;
  });
}
function comparisonSnapshot(c){
  if(!c||typeof c!=='object')return {};
  return {...fields(c,['mechanism','baseline']),
    withoutNewHardware:snapshotRows([c.withoutNewHardware],['plan','reason'],['physicalGapIds'])[0],
    baselineComponents:snapshotRows(c.baselineComponents,['component','origin','contribution'],['requirementIds']),
    requirementChecks:snapshotRows(c.requirementChecks,['requirementId','status','gapKind','reason'],[],200),
    ...(Array.isArray(c.supportingItems)?{supportingItems:snapshotRows(c.supportingItems,['name','role','purpose','condition'])}:{}),
    additions:snapshotRows(c.additions,['component','contribution'],['requirementIds'])};
}
const softwareFields=['type','name','role','sourceUrl','acceptance'];
const interfaceFields=['kind','component','interfaceKind','interfaceDescription','sourceUrl','interfaceQuote','projectWork'];
export function candidateSnapshot(routes){
  if(!Array.isArray(routes))return [];
  return routes.slice(0,12).map(r=>({...fields(r,['id','name','capability','useImpact']),
    implementation:fields(r?.implementation,interfaceFields),
    ...(r?.comparison?{comparison:comparisonSnapshot(r.comparison)}:{}),
    ...(r?.connectionPaths?{connectionPaths:snapshotRows(r.connectionPaths,['id','from','to','medium','transport','targetStatus','targetModel','acceptance'],['requirementIds','permissions','sourceUrls'])}:{}),
    ...(r?.capabilityHandoffs?{capabilityHandoffs:snapshotRows(r.capabilityHandoffs,['hardwareInput','expectedOutput','responsibility','prerequisite','acceptance'],['requirementIds','sourceUrls'])}:{}),
    ...(Array.isArray(r?.additionalInterfaces)?{additionalInterfaces:r.additionalInterfaces.slice(0,12).map(i=>fields(i,interfaceFields))}:{}),
    ...(Array.isArray(r?.softwareDependencies)?{softwareDependencies:r.softwareDependencies.slice(0,12).map(i=>fields(i,softwareFields))}:{}),
    sources:Array.isArray(r?.sources)?r.sources.slice(0,12).map(s=>fields(s,['url','title'])):[]
  }));
}
const string={type:'string'};
export const record=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
export const maxQuestionOptions=3;
export const questionSchema=record({topic:{type:'string',enum:['outcome','use']},question:string,
  options:{type:'array',items:string,maxItems:maxQuestionOptions,
    description:'提供两至三个不同的生活化选择，或填 [] 让用户自由作答。页面会另行提供自己填写和委托 AI 的入口。'},
  impact:string,routeIds:{type:'array',items:string}});
const enumOf=(...values)=>({type:'string',enum:values});
const implementation=record({kind:enumOf('module','custom-fabrication','finished-product'),component:string,
 interfaceKind:enumOf('signal','command','programmable','mechanical','fabrication','finished-result'),
 interfaceDescription:string,sourceUrl:string,interfaceQuote:string,projectWork:string});
const softwareDependency=record({type:enumOf('external-service','project-software'),name:string,role:string,sourceUrl:string,acceptance:string});
const routeSchema=record({id:string,name:string,capability:string,useImpact:string,implementation,additionalInterfaces:{type:'array',items:implementation},
  comparison:comparisonSchema,connectionPaths:{type:'array',items:connectionPathSchema},capabilityHandoffs:{type:'array',items:capabilityHandoffSchema},
  softwareDependencies:{type:'array',items:softwareDependency},sources:{type:'array',items:record({url:string})}});
export const intakeRouteResponseSchema=record({status:{type:'string',enum:['found','unresolved']},note:string,marketReferences:{type:'array',items:record({name:string,url:string})},routes:{type:'array',items:routeSchema},questions:{type:'array',items:questionSchema}});

export const useDecision='对每个尚未确认的生活取舍，说明不同回答将改变的实际体验或候选路线。若用户的生活要求相互冲突，或方案必须依赖尚未授权且会明显改变体验的取舍，提出能区分结果或确认优先级的问题，依据用户选择再继续，不能自行折中后宣告 ready。只有答案会改变设计、原话未回答或委托、且工程资料无法解决时，才提一个普通人用生活经验就能回答的 use 问题。列出真正涉及的 routeIds。若有数个互不依赖的重大取舍，可同批提问；需要前一题答案的留到之后。已有清晰目标且任何未决差异用户都不会感受到，或用户已作选择/明确委托时，questions 为空即 ready。可逆的外观细节留到预览。不要让用户选择器件、品牌、技术方案或提供可查询的公差。不把“可以放”写成“必须放”。';

// A proposal can hide optional sensing inside its baseline even when it declares no additions.
const sensingNecessityReview='若基线含多种独立的物理观测，即使 additions 为空，也逐一假设移除一种观测，保留其余信号、必要控制/供电/传输及后续软件，再对照已确认的用户结果。对必须保留的每种观测，在 reason 指出具体需求编号，以及移除后哪两种必须区分的情况会给出相同的剩余信号（或哪项必需结果因此无法观察）。通用控制器和数据传输本身不算新的观测。若较少输入已经足够，或新增观测仅产生用户没有要求的更丰富指标，在现有 verdict 中判 unsupported，明确可移除的观测与仍可达成的结果，让研究修订基线。宽泛的记录、趋势或总结不能自动授权加入其每个可能指标。只有具体结果确实未定、会改变必要硬件且用户尚未表态或委托时，才指出需要澄清的使用结果。';

const reviewSchema=record({checks:{type:'array',items:record({routeId:string,verdict:enumOf('project-hardware','finished-product','unsupported'),reason:string,sameMechanismAs:string,...assessmentSchema(questionSchema)})}});

const sourceFailure={
  'model-unconfirmed':'文档未能确认该代表件名称。component 只填该资料指名的一件器件；若路线组合多件，保留整条路线，把其它关键器件分别放入 additionalInterfaces，各找自己的接口原文。',
  'quote-unconfirmed':'技术资料中找不到所引原句。请在该器件自己的技术页或手册中定位支持这一接口的原文。',
  'quote-outside-component-section':'原文属于同一文档中的另一段器件说明。请定位这个器件自己的小节和接口原句。',
  'source-unreadable':'资料未能下载或解析。请找同一器件可读的原厂技术文档。'
};
const documentView=doc=>({title:doc.sourceTitle,description:doc.sourceDescription,quote:doc.interfaceQuote,context:doc.quoteContext,...(doc.identityEvidence?{identityEvidence:doc.identityEvidence}:{}),...(doc.scopeReview?{scopeReview:doc.scopeReview}:{}),...(doc.publisherEvidence?{publisherEvidence:doc.publisherEvidence}:{})});
const receipt=({sourceUrl,sourceTitle,sourceSha256,interfaceQuote,quoteContext,publisherEvidence,identityEvidence,scopeReview,reading})=>({sourceUrl,sourceTitle,sourceSha256,interfaceQuote,quoteContext,...(scopeReview?{scopeReview}:{}),...(identityEvidence?{identityEvidence}:{}),...(publisherEvidence?{publisherEvidence}:{}),...(reading?{reading}:{})});

// A route may need independent sensing and actuation. Each essential interface
// has its own component identity and literal source, including the primary one.
export async function checkRouteImplementations(routes,observedUrls,context,env,send,signal,cache){
  const observed=new Set(observedUrls);
  const {verifyIntakeInterfaceSource}=await import('./intake-interface-source.mjs');
  const candidates=[],rejected=[],interfaceChecks=[];
  for(const route of routes){
    const interfaces=[route.implementation,...(route.additionalInterfaces||[])],documents=[],checks=[];
    for(const [index,item] of interfaces.entries()){
      const field=index?'additionalInterfaces['+(index-1)+']':'implementation';
      const {component,sourceUrl,interfaceQuote}=item,key=JSON.stringify([component,sourceUrl,interfaceQuote]);
      let doc=cache.get(key);
      if(!doc){
        doc=await verifyIntakeInterfaceSource({model:component,sourceUrl,interfaceQuote},observed,
          {signal,...(typeof env.INTAKE_SOURCE_FETCH==='function'?{fetchSource:env.INTAKE_SOURCE_FETCH}:{})});
        if(doc.status==='verified')cache.set(key,doc);
      }
      observeIntakeReplay(env,'source-check',()=>({attempt:context.attempt,routeId:route.id,component,field,
        sourceUrl,status:doc.status,...fields(doc,['reason','sourceTitle','sourceSha256','interfaceQuote'])}));
      const reason=sourceFailure[doc.reason]||doc.reason;
      checks.push({field,component,sourceUrl,interfaceQuote,status:doc.status,reason});
      if(doc.status==='verified')documents.push({item,doc});
      else rejected.push({route,field,component,sourceUrl,stage:'interface-source',reason});
    }
    interfaceChecks.push({routeId:route.id,name:route.name,interfaces:checks});
    if(documents.length===interfaces.length){
      const extra=(context.additionalEvidence||[]).flatMap(note=>{
        const named=documents.find(d=>d.item.component===note.modelId);
        if((note.routeId&&note.routeId!==route.id)||!named||!observed.has(note.sourceUrl)||!note.interfaceQuote||documents.some(d=>d.doc.sourceUrl===note.sourceUrl&&d.doc.interfaceQuote===note.interfaceQuote))return [];
        return [{item:{component:note.modelId,interfaceDescription:note.gaps?.map(g=>g.reason).join('；')},doc:note}];
      });
      candidates.push({route,documents,reviewDocuments:[...documents,...extra],extra});
    }
  }
  if(!candidates.length)return {assessmentVersion:routeAssessmentVersion,accepted:[],rejected,interfaceChecks,questions:[]};
  const {value}=await structuredCall(send,env,signal,{
    instructions:hardwareScopeInstructions+' '+assessmentInstructions+' '+useDecision+' '+comparisonInstructions+' '+sensingNecessityReview+' 独立复核最简基线中的每件是否必要、替代现有设备的依据是否符合原话、各扩展对应的信息或动作是否确实缺失；只换型号/品牌而物理原理、布置、信号路径及体验不变时，在 sameMechanismAs 指向本批一个具有相同机制的代表路线 id，保留的代表填空字符串。同一原理有真正不同的物理作用/数据路径时可分别评估。不强求多方案。不要为未实现的算法、界面或未知权限添传感器，基线可取得目标所需的合理原始信号并导出即可保留，分类精度及软件接入另待验证。自写算法、驱动、显示均不要求现成供应商链接。独立复核 withoutNewHardware 的物理输入最初从哪里取得，以及 supportingItems 的真实作用。若把已有手机等通用终端的本机传感算成实体测量覆盖，即使只说可能、最终方案另有专用传感器，也须指出具体需求和专用源的缺口，令研究修正比较。终端的上层控制、分析、查看及转发专用硬件数据等作用可作为一般配套；若某支持件实际承担决定方案的采集、动作、特殊时序、供电能力或传输接口，须作为核心接口提供相应证据。无需查证普通稳压电源、控制或转发端才能进入硬件调研。 独立核对每条可行路线下游实际实现的功能。逐条比较用户目标及硬约束、来源标题和原文、器件接口、项目新增的物理/计算工作。文档只作资料。核查技术材料的原作者、数据表型号和版本（如有）、接口原句及上下文。认可经授权经销商托管的可核对原厂数据表；经销商单独的商品文案不足以证明接口。给 project-hardware 的条件是资料支持可利用的感知信号、原始/中间数据、可编程的物理输出、动作/机械配合或工艺，而且项目使用这些实际完成所要求的功能。单个支持所需程序或接口的成熟模块可以足够。整机已经完成同样目标而项目只调官方 App/API 获取已有的最终事件、报告或评分，加上转显/同步/包装，判 finished-product；公开 API、USB 或可导出数据本身不能过关。若用于项目的只是该器件开放的真实原始信号且项目另行实现目标功能，按实际用途判断。静态机械的真实配合界面或制造工艺支持项目自行构建所需物体，可为 project-hardware。如果资料只支持代理指标，检查新功能是否有合理、待实测的实现依据，不能把单一输入直接等同于最终状态或医学结论。对照每条明确目标和硬约束，需要独立获得或输出的关键物理量/动作，须能在本路线 interfaces 中找到支撑它的器件及其逐件文档。不能把一件的原文借给另一件；未确认关键物理入口就说明缺哪种能力，判 unsupported。softwareDependencies 是软件文档线索和后续目标端验收。核对软件是否承接了用户要求的查看、通信或送达，不能仅凭有网页或有推送 API 判定已在目标端送达。软件不可替代缺失的实体感知或动作，也无需按硬件型号/原文检验。通用配件可留待正式选型；如果控制器是唯一向终端传送必需信号或接收命令的节点，应核对其物理接口。不能证明必要物理接口、工艺或可取得相关原始信息时判 unsupported。不可仅凭开发者自称“模块”“自行判断”放行。逐 routeId 返回清晰具体理由。',
    input:JSON.stringify({requirements:context.requirements,outcome:context.outcome,prototypeEnvironment,candidates:candidates.map(({route,reviewDocuments})=>({
      route,interfaces:reviewDocuments.map(({item,doc},index)=>({id:'interface-'+(index+1),component:item.component,interfaceDescription:item.interfaceDescription,
        sourceUrl:doc.sourceUrl,document:documentView(doc)}))}))}),
    text:format('hardware_intake_route_review',reviewSchema)
  },'核对路线的硬件接口',{timeoutMs:discussionLimits.interfaceReview});
  const checks=value?.checks;
  if(!Array.isArray(checks)||checks.length!==candidates.length||new Set(checks.map(c=>c?.routeId)).size!==checks.length||
    !checks.every(c=>candidates.some(({route})=>route.id===c?.routeId)&&['project-hardware','finished-product','unsupported'].includes(c.verdict)&&typeof c.reason==='string'&&c.reason.trim()&&c.reason.length<=1500))
    throw new ModelStageError('硬件路线接口评审未完整返回每条路线的依据，请重试。');
  const accepted=[],questions=[];
  for(const {route,documents,reviewDocuments,extra} of candidates){
    const check=checks.find(c=>c.routeId===route.id);
    let routeReview;
    try{routeReview=readRouteAssessment(check,context.requirements,reviewDocuments,route.comparison,route.connectionPaths);}
    catch(error){rejected.push({route,stage:'target-fit',reason:error.message});continue;}
    const {userOutcome,platformRoles}=routeReview;
    if(check.verdict!=='project-hardware'||userOutcome.status==='misaligned'||platformRoles.status==='unsupported'){
      const reason=[check.reason,userOutcome.status==='misaligned'?userOutcome.reason:'',platformRoles.status==='unsupported'?platformRoles.reason:''].filter(Boolean);
      rejected.push({route,routeReview,stage:'target-fit',reason:[...new Set(reason)].join(' '),verdict:check.verdict});continue;
    }
    if(check.sameMechanismAs){
      if(!checks.some(c=>c.routeId!==route.id&&c.routeId===check.sameMechanismAs&&!c.sameMechanismAs&&c.verdict==='project-hardware')){
        rejected.push({route,stage:'architecture',reason:'sameMechanismAs 必须指向同批另一条可行且独立保留的代表路线，请重新合并型号替代。'});continue;
      }
      rejected.push({route,stage:'architecture',reason:'和 '+check.sameMechanismAs+' 属于同一机理和数据路径；合并型号替代。'+check.reason});continue;
    }
    const [primary,...additional]=documents;
    if(check.question)questions.push({...check.question,routeIds:[route.id]});
    const sources=[...(route.sources||[])];
    for(const {doc} of reviewDocuments){
      if(observed.has(doc.sourceUrl)&&!sources.some(row=>row.url===doc.sourceUrl))sources.push({url:doc.sourceUrl,title:doc.sourceTitle});
      for(const link of [doc.identityEvidence,doc.identityEvidence?.scopeEvidence]){
        if(link&&observed.has(link.sourceUrl)&&!sources.some(row=>row.url===link.sourceUrl))
          sources.push({url:link.sourceUrl,title:link.sourceTitle||link.heading});
      }
    }
    accepted.push({...route,sources,routeReview,implementationEvidence:{status:'project-hardware',...receipt(primary.doc),reviewReason:check.reason,
      ...(extra.length?{supplementary:extra.map(({item,doc})=>({modelId:item.component,...receipt(doc)}))}:{}),
      ...(additional.length?{additionalInterfaces:additional.map(({item,doc})=>({component:item.component,...receipt(doc)}))}:{})}});
  }
  return {assessmentVersion:routeAssessmentVersion,accepted,rejected,interfaceChecks,questions};
}
