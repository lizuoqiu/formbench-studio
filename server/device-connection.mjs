// Requirements and researched routes are signed at intake. Only the routes selected for this BOM become deliverables.
const string={type:'string'};
const listOf=items=>({type:'array',items});
const oneOf=(...values)=>({type:'string',enum:values});
const record=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
export const connectionPathSchema=record({id:string,requirementIds:listOf(string),from:string,to:string,
 medium:oneOf('hardware','software','hybrid'),transport:string,targetStatus:oneOf('specified','unknown','not-applicable'),
 targetModel:string,permissions:listOf(string),sourceUrls:listOf(string),acceptance:string});
export const capabilityHandoffSchema=record({requirementIds:listOf(string),hardwareInput:string,expectedOutput:string,
 responsibility:oneOf('physical-required','downstream-software','platform-access'),prerequisite:string,acceptance:string,sourceUrls:listOf(string)});

export const connectionPathInstructions='本轮交付硬件设计。对影响使用的接口，connectionPaths 描述起点、终点、方向和传输或物理配合；medium 区分物理、软件、混合。如果路线包含环境物理量到传感器、执行器到环境的作用，分别写出这些端点、器件内部接口及跨设备的数据连接，各段只写一种作用。分开记录供电和数据，只有供电不能据此认定可通信。未知目标型号可以按通用接口继续，targetStatus=unknown，权限列所需条件，验收写实际目标上的操作。单件机械用品或仅本地使用、没有相关跨部件边界时可留空。capabilityHandoffs 对影响任何正式需求的能力缺口区分职责：physical-required 写硬件必须提供的真实信号、量程、位置、带宽、供电或执行能力；downstream-software 写将来软件能用什么输入得到何种结果及验证方法，例如识别、显示、存储、驱动或通知；platform-access 写目标设备对数据读写、授权或接口的限制。一个目标可有多行。只有物理输入、输出与必要信息已足够时才能把处理留给软件，不用在此实现软件或采购自带相同高级功能的设备。对已证实不兼容或无法取得必要原始数据，须换方案。未知型号和权限如实保留条件，不能承诺已经兼容或送达。实际引用资料才列 sourceUrls；未来自写软件、尚待实机的条件可以没有公开软件来源。纯机械且无这些缺口时两个数组可都空。';
export const prototypeEnvironment=Object.freeze({source:'prototype-default',scope:'projects exchanging data between devices',
 network:'wireless home LAN',compute:'existing always-on home computer with wireless data access only',client:'phone for results and optional controls',
 deviceConnectivity:'wireless-only between independent devices in both directions; internal buses and power cables allowed',
 delivery:'software and target-device test pending'});
export const terminalProcessingInstructions='专用设备独立工作，跨设备的数据和控制命令一律无线传输。家中已有一直开着的电脑服务器，其收发端只能无线连接。USB、I²S、PDM、串口等可用在同一台专用设备内部；电源线只负责供电。把外设用线接入设备自己的主板，再由该板无线收发，需分别证实板端能读写此外设（USB 外设要有兼容的主机角色和设备类别）和所需无线载荷。优先比较已经集成这两项的成熟模块。指明每段起终点；主机与手机之间可以无线发结果，但该段不能代替设备至主机的无线链路。Wi-Fi 或其他无线方式均可，核对射程、方向、载荷和可用吞吐。设备负责采集或执行，电脑接收、处理并按需保存，手机可查看、配置或发送命令。把配网、终端授权、真实送达和持续传输留给独立实测。先看持续上传或短暂缓冲能否满足要求，只有确需断网留存时才增加设备端存储。已有电脑、网络及手机属于环境。脱网、就地运行或纯机械功能不强加联网；直接操控独立设备时同样核对无线命令通路。';
export const hardwareScopeInstructions=terminalProcessingInstructions+' 此项交付范围是硬件设计。对每项被用到的 capabilityHandoff，核对本版具体硬件能否以所需范围、位置、时序、速率、电源和物理接口取得必需原始信息或执行动作。传感器没有内置最终算法、未开发软件/驱动/界面、未安装或未实测本身均不是硬件缺陷。硬件确能供给原始输入时可判硬件设计得到支持，将后续处理的输入、输出和测试保留待办。本轮 requiresInteraction 只在硬件交互需用本系统的预览验证时填 true；独立待开发的 App 操控本身不要求当前硬件包含该页面。缺少必要信息、带宽不足或已证实不兼容的要重新设计；平台访问或权限未证实时说明条件，不能把待开发软件、模拟注入、商品页或文档当作真机授权/收发/精度。';

const nonempty=(v,max=1000)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
const idPattern=/^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,79}$/u;
function normURL(value){
 try{const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return '';u.hash='';return u.href;}
 catch{return '';}
}
function entries(route,key){
 const values=route[key]??[];
 if(!Array.isArray(values)||values.length>24)throw Error(route.id+' '+key+' 应为最多 24 项的数组。');
 return values;
}
function refs(item,label,{requirements,observedUrls}){
 const ids=item?.requirementIds,sources=item?.sourceUrls;
 if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||
   ids.some(id=>typeof id!=='string'||!idPattern.test(id)||(requirements&&!requirements.some(r=>r.id===id))))
  throw Error(label+' 须引用该路线涉及的真实需求编号。');
 if(!Array.isArray(sources)||sources.length>20)throw Error(label+' 的 sourceUrls 须列出实际资料。');
 const observed=new Set(Array.from(observedUrls||[],normURL).filter(Boolean));
 const urls=sources.map(normURL);
 if(urls.some(url=>!url||!observed.has(url)))throw Error(label+' 包含未经实际检索的资料链接。');
 return {requirementIds:[...ids],sourceUrls:[...new Set(urls)]};
}
export function validateConnectionPaths(route,context={}){
 const seen=new Set();
 return entries(route,'connectionPaths').map((path,index)=>{
  const label=route.id+' connectionPaths['+index+']';
  if(!path||typeof path.id!=='string'||!idPattern.test(path.id)||seen.has(path.id))throw Error(label+' 需要唯一的路径编号。');
  seen.add(path.id);
  if(![path.from,path.to,path.transport,path.acceptance].every(s=>nonempty(s))||
   !['hardware','software','hybrid'].includes(path.medium)||!['specified','unknown','not-applicable'].includes(path.targetStatus))
   throw Error(label+' 须说明两端、连接方式、目标状态与验收。');
  if(typeof path.targetModel!=='string'||path.targetModel.length>240||path.targetStatus==='specified'&&!nonempty(path.targetModel,240))
   throw Error(label+' 目标型号标明 specified 时须给出具体型号。');
  if(!Array.isArray(path.permissions)||path.permissions.length>16||path.permissions.some(s=>!nonempty(s,400)))
   throw Error(label+' 的权限前提须逐项列出，无需权限可留空。');
  return {id:path.id,...refs(path,label,context),from:path.from.trim(),to:path.to.trim(),transport:path.transport.trim(),
   medium:path.medium,targetStatus:path.targetStatus,targetModel:path.targetModel.trim(),permissions:[...new Set(path.permissions.map(s=>s.trim()))],
   acceptance:path.acceptance.trim()};
 });
}
const handoffStatuses={'physical-required':'hardware-design','downstream-software':'deferred-software','platform-access':'conditional-platform'};
export function validateCapabilityHandoffs(route,context={}){
 const responsibilities=Object.keys(handoffStatuses);
 const rows=entries(route,'capabilityHandoffs').map((item,index)=>{
  const label=route.id+' capabilityHandoffs['+index+']';
  if(!item||!responsibilities.includes(item.responsibility)||![item.hardwareInput,item.expectedOutput,item.acceptance].every(s=>nonempty(s))||
    typeof item.prerequisite!=='string'||item.prerequisite.length>1000||item.responsibility==='platform-access'&&!nonempty(item.prerequisite))
   throw Error(label+' 须区分物理要求、后续软件或平台访问，说明硬件输入、预期输出、验证条件；访问限制需写明前提。');
  return {...refs(item,label,context),responsibility:item.responsibility,hardwareInput:item.hardwareInput.trim(),
   expectedOutput:item.expectedOutput.trim(),prerequisite:item.prerequisite.trim(),acceptance:item.acceptance.trim()};
 });
 if(context.requirements&&route.softwareDependencies?.length&&!rows.some(h=>h.responsibility!=='physical-required'))
  throw Error(route.id+' 有软件或服务依赖，请用 capabilityHandoffs 留下后续处理的硬件输入、期望输出和验收条件。');
 return rows;
}
export function selectedConnectionDelivery(intake,requirementPlan){
 if(!intake||!Array.isArray(requirementPlan))return undefined;
 const paths=[],handoffs=[],routeAssessments=[];
 for(const route of intake.routes){
  const selected=new Set(requirementPlan.filter(row=>row.disposition==='implements'&&row.routeIds.includes(route.id)).map(row=>row.requirementId));
  if(selected.size&&route.routeReview){
   const {userOutcome,platformRoles}=route.routeReview;
   const requirementIds=userOutcome.requirementIds.filter(id=>selected.has(id));
   if(requirementIds.length){
    const transfers=platformRoles.transfers.flatMap(t=>{
     const linked=t.requirementIds.filter(id=>selected.has(id));
     return linked.length?[{...t,requirementIds:linked}]:[];
    });
    routeAssessments.push({routeId:route.id,...(route.routeReview.transportPolicy?{transportPolicy:route.routeReview.transportPolicy}:{}),
     requirementIds,userOutcome:{...userOutcome,requirementIds},platformRoles:{...platformRoles,transfers}});
   }
  }
  for(const [key,destination] of [['connectionPaths',paths],['capabilityHandoffs',handoffs]]){
   for(const item of route[key]||[]){
    const requirementIds=item.requirementIds.filter(id=>selected.has(id));
    if(requirementIds.length)destination.push({...item,routeId:route.id,requirementIds,
     ...(key==='connectionPaths'?{execution:'not-tested'}:{status:handoffStatuses[item.responsibility]})});
   }
  }
 }
 return paths.length||handoffs.length||routeAssessments.length?{scope:'hardware-design',prototypeEnvironment,paths,handoffs,...(routeAssessments.length?{routeAssessments}:{})}:undefined;
}
export function transferReferenceKey(routeId,t,ref){
 return JSON.stringify([routeId,t.id,t.direction,t.board,t.terminal,t.payload,t.requiredCapability,ref.component,ref.sourceUrl,ref.interfaceQuote]);
}
