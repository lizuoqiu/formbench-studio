// Interpret an independent route review against the documents actually read for
// this route. The model can refer to a component, never create a source receipt.
const text={type:'string'},list=items=>({type:'array',items}),oneOf=values=>({type:'string',enum:values});
const record=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const outcomeStates=['aligned','conditional','needs-choice','misaligned'];
const roleStates=['supported','conditional','unsupported','not-applicable'];
const modes={'terminal-analysis':['to-terminal'],'terminal-control':['from-terminal'],bidirectional:['to-terminal','from-terminal'],local:[],passive:[]};
const confirmations=['documented','conditional','insufficient'];
const pathKinds=['physical-interaction','internal-data-supported','internal-data-unverified','device-terminal-wireless','other-external-wireless','external-wired','external-unknown','power','mechanical','local-software'];
export const routeAssessmentVersion=5;
export const wirelessPolicy='wireless-only-v1';
export function requiresWirelessReview(route){
 return route?.routeReview?.transportPolicy!==wirelessPolicy&&
  (!!route?.connectionPaths?.length||!!modes[route?.routeReview?.platformRoles?.mode]?.length);
}
export function assessmentSchema(questionSchema){
  return {
    userOutcome:record({status:oneOf(outcomeStates),reason:text,pendingChecks:list(text)}),
    platformRoles:record({status:oneOf(roleStates),mode:oneOf(Object.keys(modes)),reason:text,pendingChecks:list(text),
      pathMedia:list(record({pathId:text,kind:oneOf(pathKinds)})),transfers:list(record({
      direction:oneOf(['to-terminal','from-terminal']),requirementIds:list(text),board:text,terminal:text,payload:text,
      requiredCapability:text,confirmation:oneOf(confirmations),components:list(text),evidenceRefs:list(text),
      externalMedium:oneOf(['wireless','wired','mixed','unknown']),wirelessEvidenceRefs:list(text)}))}),
    question:{anyOf:[{type:'null'},questionSchema]}
  };
}
export const assessmentInstructions='先逐条比对 outcome.experienceTerms 的用户原话，保留谁要操作、何时送达及离线条件。联网时 terminal 默认是常开电脑，服务器到手机的通知属于单独的用户结果，不把通知权限或投递当成已经实测。分别评价候选按原回答可带来的用户结果 userOutcome 和项目硬件/终端分工 platformRoles。userOutcome 评价约定体验在所述条件下能否达到，勿把主板有无线、交换过一次命令、手机重连或打开应用可拉取当作用户已收到结果。软件、后台权限、通知和实机验收尚未完成时保留 pendingChecks。路线可作有条件的设计。若必须在不同实际体验间选择，而原话未答也未委托，userOutcome=needs-choice 并用 question 问一个生活问题，写明回答会怎样改变体验，允许自由回答。用户接受数种交付方式时，逐条判断候选实际采用的那一种。延迟同步需说明设备何时采样、数据暂存在哪里、重连时如何传送；连续传输需核对终端可达的条件。比较采样量、存储和可用吞吐时注明估算依据，尚待实测的速率和后台行为列入 pendingChecks。比如“结果晚些在你回到设备旁时收到可以吗，还是离开时也要收到？”这类问题只在条件确会改变原要求时使用；明确要求离开也要收到时，只有近距离同步的路线应判 misaligned。若无此必要 question=null。'
 +' 环境中的物理量或人的动作到传感器、执行器对物体或人的作用，用 physical-interaction。核对器件能感测或施加该物理量，实际空间效果列待测。传感器与控制板之间的数字总线单独核对。跨设备传输数字样本或控制命令才应用外部无线要求；任何两台设备之间的 USB、网络或不明数据连接均不可归为 physical-interaction。'
 +' 逐条读取候选的 connectionPaths，按实际端点给每个 pathId 填一个 pathMedia.kind。只有两端都在专用设备里面才算 internal-data；还须确认输入主机角色、外设类别和方向，缺证填 internal-data-unverified。设备与分析/控制终端的无线段填 device-terminal-wireless，终端转发手机的另一无线段填 other-external-wireless。跨设备有线或混合路径填 external-wired，未落实方式填 external-unknown。供电单列 power，本地软件和机械配合分别归类。transfers 的 externalMedium 按整条设备至终端通路，包括服务器端是否无线；无线板在末段转有线仍不合格。wirelessEvidenceRefs 只选直接说明该收发主板无线能力的接口原文编号。不能以传感器的 USB 文档、手机端推送或泛称家庭局域网作无线出口的依据。'
 +' 判断 platformRoles.mode：终端需要分析设备数据为 terminal-analysis；终端下发命令驱动实物为 terminal-control；两者都有为 bidirectional。单机本地功能用 local，无主动电子交互的物件用 passive。除非用户明确要求板端分析，否则如果只有板端推断好的标签可以送到终端、终端却需自行区分原始事件，platformRoles 判 unsupported。传输条件要具体到数据/命令及方向，列出所需格式、信息量/速率/精度或动作对应关系等决定能否实现的条件，board 填对终端收发信号的真实硬件型号：可以是主板、集成模块或带直接输出的传感器。没有落实主板的收发接口时写 insufficient 并说明缺哪一段。用真实需求编号、当前 interfaces 的确切 component 和该行 id（如 interface-1）填写 evidenceRefs，只选直接证明这条传输方向和载荷的原文。同板可有多个接口，输入、输出分别取证。若某型号只有一条资料可以按型号定位。命令被传到板子不足以证明执行器能动作；传的是摘要时不能假设有波形，峰值链路速率不能证明持续有效吞吐。不要为简单的本地、纯机械或离线工作捏造终端和无线链路，传输数组可为空。documented 只给资料直接支持的数据内容、接口、方向与能力；可行硬件有实据但实际性能、终端权限或环境尚待试验则 conditional 并写清 pendingChecks；缺关键信号、方向或出口写 insufficient。只用本路线已核实部件及它们的实际技术资料作依据。经授权经销商托管的原厂数据表可按原厂、型号、版本与原句交叉核验；供应商商品标题不能独自证实接口。可行但尚需确认生活取舍的候选可以保留 project-hardware。';
const word=(value,max=1200)=>typeof value==='string'&&value.trim().length>0&&value.length<=max;
function strings(value,maxItems=12){
  if(!Array.isArray(value)||value.length>maxItems||value.some(v=>!word(v)))throw Error('待验项或引用记录不完整。');
  return [...new Set(value.map(v=>v.trim()))];
}
export function readRouteAssessment(check,requirements,documents,comparison,paths=[]){
  const user=check.userOutcome,roles=check.platformRoles;
  const relevantContext=new Set((comparison?.requirementChecks||[]).filter(r=>r.status!=='context').map(r=>r.requirementId));
  const ids=requirements.filter(r=>['goal','constraint','preference'].includes(r.kind)||relevantContext.has(r.id)).map(r=>r.id);
  if(!outcomeStates.includes(user?.status)||!word(user.reason)||!roleStates.includes(roles?.status)||
     !Object.hasOwn(modes,roles.mode)||!word(roles.reason)||!Array.isArray(roles.transfers)||roles.transfers.length>16)
    throw Error('需要分别核对用户期待的结果与设备分工。');
  for(const r of [user,roles])if(['conditional','needs-choice'].includes(r.status)&&!strings(r.pendingChecks).length)
    throw Error('尚有条件的结论须明确保留待确认事项。');
  const question=check.question??null;
  if(user.status==='needs-choice'&&(!word(question?.question,600)||!word(question.impact,700)||question.topic!=='use'||
      !Array.isArray(question.routeIds)||!question.routeIds.includes(check.routeId)))
    throw Error('需要用户选择的方案须给出与本方案相关的日常使用问题。');
  if(user.status!=='needs-choice'&&question!==null)throw Error('不涉及使用选择的判断不能增加追问。');
  const expected=modes[roles.mode];
  const audit=roles.pathMedia??[];
  if(!Array.isArray(audit)||audit.length!==paths.length||paths.some(p=>audit.filter(a=>a?.pathId===p.id&&pathKinds.includes(a.kind)).length!==1))
    throw Error('须逐段核对候选记录中的内部接口、供电和跨设备传输。');
  const pathIssues=audit.flatMap(a=>{
    const p=paths.find(p=>p.id===a.pathId);
    if(a.kind==='external-wired'||a.kind==='external-unknown')return [p.from+' → '+p.to+' 的数据通路必须落实无线连接。'];
    if(a.kind==='internal-data-unverified')return [p.from+' → '+p.to+' 的板端读写接口尚未证实。'];
    return [];
  });
  const deviceLink=audit.some(a=>a.kind==='device-terminal-wireless');
  if(expected.length&&paths.length&&!deviceLink)pathIssues.push('须落实独立设备到终端的无线段。');
  if(!expected.length&&deviceLink)pathIssues.push('需核对这条跨设备无线通路的数据或命令。');
  const transfers=roles.transfers.map((t,i)=>{
    if(!t||!expected.includes(t.direction)||!confirmations.includes(t.confirmation)||
       ![t.board,t.terminal,t.payload,t.requiredCapability].every(v=>word(v)))throw Error('数据或控制命令的方向、内容和所需能力不完整。');
    const requirementIds=strings(t.requirementIds,64),components=strings(t.components,16);
    if(!requirementIds.length||requirementIds.some(id=>!ids.includes(id)))throw Error('数据或命令必须对应本项目的实际功能要求。');
    if(components.some(c=>!documents.some(d=>d.item.component===c)))throw Error('终端链路引用了未查证的部件。');
    const refs=strings(t.evidenceRefs??[],24);
    const candidates=documents.map((d,index)=>({...d,ref:'interface-'+(index+1)})).filter(d=>components.includes(d.item.component));
    if(refs.some(ref=>!candidates.some(d=>d.ref===ref)))throw Error('所引用的接口资料与本方向所选器件不匹配。');
    if(!refs.length&&components.some(c=>candidates.filter(d=>d.item.component===c).length>1))
      throw Error('同一型号具有多条接口资料，须逐项选择支撑本方向及载荷的原文。');
    const selected=refs.length?candidates.filter(d=>refs.includes(d.ref)):candidates;
    if(components.some(c=>!selected.some(d=>d.item.component===c)))throw Error('所列器件均须引用用于此传输方向的资料。');
    const evidence=selected.map(({item,doc})=>({component:item.component,sourceUrl:doc.sourceUrl,interfaceQuote:doc.interfaceQuote,
      ...(doc.scopeReview?{scopeReview:doc.scopeReview}:{}),...(doc.identityEvidence?{identityEvidence:doc.identityEvidence}:{})}));
    const radioRefs=strings(t.wirelessEvidenceRefs??[],24);
    const radio=documents.filter((d,index)=>radioRefs.includes('interface-'+(index+1))&&d.item.component===t.board.trim());
    const wirelessSupported=t.externalMedium==='wireless'&&radio.length>0&&radio.length===radioRefs.length;
    const boardSupported=evidence.some(e=>e.component===t.board.trim());
    const confirmation=boardSupported&&wirelessSupported?t.confirmation:'insufficient';
    return {id:'transfer-'+(i+1),direction:t.direction,requirementIds,board:t.board.trim(),terminal:t.terminal.trim(),payload:t.payload.trim(),
      requiredCapability:t.requiredCapability.trim(),confirmation,evidence,externalMedium:t.externalMedium??'unknown',
      wirelessEvidence:radio.map(({item,doc})=>({component:item.component,sourceUrl:doc.sourceUrl,interfaceQuote:doc.interfaceQuote,
       ...(doc.identityEvidence?{identityEvidence:doc.identityEvidence}:{})})),execution:'not-tested'};
  });
  if(expected.some(d=>!transfers.some(t=>t.direction===d))||expected.length&&roles.status==='not-applicable')
    throw Error('项目依赖终端分析或控制，需逐一核对实际使用的传输方向。');
  if(!expected.length&&roles.status!=='not-applicable'&&roles.status!=='unsupported')throw Error('纯机械或本地方案没有需要证实的远端传输。');
  const roleStatus=pathIssues.length||transfers.some(t=>t.confirmation==='insufficient')?'unsupported':
    roles.status==='supported'&&transfers.some(t=>t.confirmation==='conditional')?'conditional':roles.status;
  const pendingChecks=strings(roles.pendingChecks);
  if(roleStatus==='conditional'&&!pendingChecks.length)throw Error('条件性链路需说明在目标端仍要验证什么。');
  const missing=transfers.filter(t=>t.confirmation==='insufficient');
  const roleReason=missing.length&&roles.status!=='unsupported'?'当前接口资料尚未证实'+missing.map(t=>t.board+' 与 '+t.terminal+' 之间可实现「'+t.requiredCapability+'」').join('、')+'。':roles.reason.trim();
  return {transportPolicy:wirelessPolicy,userOutcome:{status:user.status,reason:user.reason.trim(),requirementIds:ids,pendingChecks:strings(user.pendingChecks),execution:'not-tested'},
    platformRoles:{status:roleStatus,mode:roles.mode,reason:[...pathIssues,roleReason].join(' '),pathMedia:audit,transfers,pendingChecks,execution:'not-tested'}};
}
