// Requirements come from the signed interview; needs are local to this proposed architecture.
import {deviceScopeIssues} from './intake-device-scope.mjs';
const idPattern=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const statuses=['research','no-new-hardware','unresolved'];
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const sample=value=>typeof value==='string'?value.slice(0,240):value===undefined?'(missing)':value===null?'(null)':Array.isArray(value)?'(array)':typeof value;

export function baselineIssues(plan,requirements,sources=[]){
  const issues=[];
  const report=(path,reason,value,extra={})=>issues.push({path,reason,value:sample(value),...extra});
  const reqIds=requirements.map(r=>r.id),validReqs=new Set(reqIds);
  function object(value,path){
    if(isObject(value))return true;
    report(path,'需要有独立字段的对象。',value);return false;
  }
  function text(value,path,{empty=false,max=1500}={}){
    if(typeof value!=='string'||(!empty&&!value.trim())||value.length>max)
      report(path,'需要'+(empty?'':'非空')+'文本，最多 '+max+' 字符。',value);
  }
  function array(value,path,limit){
    if(Array.isArray(value)&&value.length<=limit)return true;
    report(path,'需要数组，最多 '+limit+' 项。',value);return false;
  }
  function refs(list,path,allowed,domain,emptyAllowed=true){
    const allowedValues=[...allowed];
    if(!Array.isArray(list)||(!list.length&&!emptyAllowed)){
      report(path,'需要'+(emptyAllowed?'':'非空')+domain+'数组。',list,{allowedValues});return false;
    }
    const seen=new Set();let ok=true;
    for(const [i,id] of list.entries()){
      if(!allowed.has(id)||seen.has(id)){
        report(path+'/'+i,(!allowed.has(id)?'不属于':'重复使用')+domain+'。',id,{allowedValues,allowRemove:emptyAllowed||list.length>1});
        ok=false;
      }
      seen.add(id);
    }
    return ok;
  }
  function id(value,path,seen){
    if(typeof value==='string'&&idPattern.test(value)&&!seen.has(value)){seen.add(value);return true;}
    report(path,'需要未重复的短编号，由字母、数字、点、下划线或连接号构成。',value);return false;
  }
  if(!object(plan,''))return issues;
  if(!statuses.includes(plan.status))report('/status','需要明确基线的研究状态。',plan.status,{allowedValues:statuses});
  text(plan.baseline,'/baseline');text(plan.note,'/note',{empty:plan.status==='research',max:2000});
  if(object(plan.withoutNewHardware,'/withoutNewHardware')){
    const start=plan.withoutNewHardware;
    text(start.plan,'/withoutNewHardware/plan');text(start.reason,'/withoutNewHardware/reason');
    refs(start.physicalGapIds,'/withoutNewHardware/physicalGapIds',validReqs,'正式需求 requirementId（不是部件查证 needId）');
    if(plan.status==='no-new-hardware'&&Array.isArray(start.physicalGapIds)&&start.physicalGapIds.length)
      report('/status','已声明零添件仍缺物理能力，请核对研究状态和缺口含义。',plan.status,{allowedValues:['research','unresolved']});
  }
  const needs=new Map(),knownNeedIds=new Set();
  let relationshipsKnown=Array.isArray(plan.needs);
  if(array(plan.needs,'/needs',13)){
    for(const [i,row] of plan.needs.entries()){
      const path='/needs/'+i;if(!object(row,path)){relationshipsKnown=false;continue;}
      if(id(row.id,path+'/id',knownNeedIds))needs.set(row.id,row);else relationshipsKnown=false;
      for(const key of ['role','requiredInterface','necessity','simplerAlternative'])text(row[key],path+'/'+key);
      if(!refs(row.requirementIds,path+'/requirementIds',validReqs,'正式需求 requirementId',false))relationshipsKnown=false;
    }
    if(plan.status==='research'&&!plan.needs.length)report('/needs','research 至少需要一项真实可独立查证的物理接口。',plan.needs);
    else if(['no-new-hardware','unresolved'].includes(plan.status)&&plan.needs.length)
      report('/status','已有待查物理接口，请检查是否需要进入研究。',plan.status,{allowedValues:['research']});
  }
  const usedReqs=new Set();
  if(array(plan.assessment,'/assessment',200)){
    const badRows=[];
    for(const [i,row] of plan.assessment.entries()){
      const path='/assessment/'+i;if(!object(row,path)){badRows.push(i);continue;}
      const req=row.requirementId,valid=validReqs.has(req)&&!usedReqs.has(req);
      if(!valid)badRows.push(i);else usedReqs.add(req);
      text(row.baselineContribution,path+'/baselineContribution');
      if(!refs(row.needIds,path+'/needIds',knownNeedIds,'本方案 needs[].id')||!valid||!relationshipsKnown)continue;
      // Both sides refer to the same declared function; unrelated facts stay unlinked.
      const linked=[...needs].filter(([,n])=>Array.isArray(n.requirementIds)&&n.requirementIds.includes(req)).map(([needId])=>needId);
      if(row.needIds.some(needId=>!linked.includes(needId))||linked.some(needId=>!row.needIds.includes(needId)))
        report(path+'/needIds','需对应 needs 中明示支持 '+req+' 的接口；请核对该需求与查证项的双向引用。',row.needIds,{allowedValues:linked});
    }
    const missing=reqIds.filter(req=>!usedReqs.has(req));
    for(const i of badRows){
      if(isObject(plan.assessment[i]))
        report('/assessment/'+i+'/requirementId','这一行应对应一个尚未记录的正式需求。',plan.assessment[i].requirementId,{allowedValues:missing});
    }
    if(!badRows.length)for(const requirementId of missing)
      report('/assessment/-','缺少这条已确认需求的单行基线判断。',undefined,{requirementId,allowedValues:[requirementId]});
  }
  const opts=plan.routeOptions??[];
  if(array(opts,'/routeOptions',12)&&opts.length){
    const optionIds=new Set(),allocated=new Set();let optionRefsValid=true;
    for(const [i,option] of opts.entries()){
      const path='/routeOptions/'+i;if(!object(option,path)){optionRefsValid=false;continue;}
      id(option.id,path+'/id',optionIds);text(option.mechanism,path+'/mechanism');text(option.useImpact,path+'/useImpact');
      if(refs(option.needIds,path+'/needIds',knownNeedIds,'本方案 needs[].id',false))
        option.needIds.forEach(needId=>allocated.add(needId));
      else optionRefsValid=false;
    }
    for(const needId of knownNeedIds)if(optionRefsValid&&relationshipsKnown&&!allocated.has(needId)){
      // The choice of alternative is an engineering decision. Each allowed
      // edit targets that option's references only, never its physical design.
      opts.forEach((r,i)=>{if(Array.isArray(r?.needIds))report('/routeOptions/'+i+'/needIds',
        '待查事项 '+needId+' 未被任何备选采用，只补到实际依赖它的路线。',r.needIds,{allowedValues:[...knownNeedIds]});});
    }
  }
  // Older signed plans have no implementation basis. A present record must be checkable.
  if(Object.hasOwn(plan,'implementationBasis')&&object(plan.implementationBasis,'/implementationBasis')){
    const basis=plan.implementationBasis,base='/implementationBasis',choices=basis.implementationChoices;
    if(Array.isArray(choices)&&choices.length>24)
      report(base+'/implementationChoices','实现条件超过 24 项。需要重新划分查证范围，不能自动丢弃已记录的用户条件。',choices,{basisNeedsReplan:true});
    else if(array(choices,base+'/implementationChoices',24)){
      for(const [i,row] of choices.entries()){
        const path=base+'/implementationChoices/'+i;if(!object(row,path))continue;
        const req=requirements.find(r=>r.id===row.requirementId);
        if(!req)report(path+'/requirementId','实现条件需要引用已有正式需求。',row.requirementId,{allowedValues:reqIds});
        const linked=Array.isArray(plan.assessment)?plan.assessment.find(r=>r?.requirementId===row.requirementId)?.needIds:undefined;
        const allowed=Array.isArray(linked)?new Set(linked.filter(id=>knownNeedIds.has(id))):knownNeedIds;
        // A software-only choice may deliberately have no physical targets. When the planner
        // explicitly supplied a target, repair its last bad ID rather than discarding that link.
        const retarget=Array.isArray(row.needIds)&&row.needIds.length>0&&allowed.size>0;
        refs(row.needIds,path+'/needIds',allowed,'该正式要求的 assessment.needIds',!retarget);
        const modes=['required','any-of','open'],validMode=modes.includes(row.mode);
        if(!validMode){
          const allowedValues=Array.isArray(row.options)&&row.options.length?modes.filter(m=>m!=='open'):modes;
          report(path+'/mode','明确这是硬性要求、可接受的备选或尚未限定的实现，保留仍有依据的选项。',row.mode,{allowedValues});
        }
        const min=row.mode==='required'?1:row.mode==='any-of'?2:0;
        const options=row.options,optPath=path+'/options';
        const validOptions=Array.isArray(options)&&options.length>=min&&(row.mode!=='open'||options.length===0);
        if(!validOptions)report(optPath,'保持已记录的实现条件。按其 mode 填原话选项，开放实现填空数组。',options);
        if(!req)continue;
        const statements=sources.filter(s=>req.sourceIds?.includes(s.id)&&typeof s.answer==='string'&&s.answer.trim());
        const direct=statements.filter(s=>!s.delegated);
        const available=row.mode==='open'||!validMode?statements:direct;
        const source=available.find(s=>s.id===row.sourceId);
        if(!source)report(path+'/sourceId',available.length?'引用属于这条需求的真实用户答复。':'缺少该需求的实际用户答复，无法核对实现条件。',
          row.sourceId,{allowedValues:available.map(s=>s.id),...(!available.length?{sourceEvidenceUnavailable:true}:{})});
        if(typeof row.quote!=='string'||!row.quote.trim()||row.quote.length>600||source&&!source.answer.includes(row.quote))
          report(path+'/quote','需要指定用户答复中连续的原话；助手问题不能作证。',row.quote);
        if(validOptions){
          const seen=new Set();
          for(const [j,o] of options.entries()){
            const key=typeof o==='string'?o.normalize('NFKC').trim().toLowerCase():'';
            if(!key||o.length>600||seen.has(key)||!direct.some(s=>s.answer.includes(o)))
              report(optPath+'/'+j,'选项须互异，并逐字取自该需求关联的用户答复。',o);
            seen.add(key);
          }
        }
      }
    }
    const strategies=basis.researchStrategies,sp=base+'/researchStrategies';
    if(!Array.isArray(strategies))report(sp,'研究策略需要有序数组，最多三项。',strategies);
    else{
      const ids=new Set(),routes=Array.isArray(opts)?opts.filter(r=>r&&typeof r.id==='string'&&Array.isArray(r.needIds)):[];
      const routeIds=new Set(routes.map(r=>r.id));
      for(const [i,row] of strategies.entries()){
        const path=sp+'/'+i;
        if(i>=3){report(path,'只保留前三项有序研究策略。',row,{removeOnly:true});continue;}
        if(!object(row,path))continue;
        id(row.id,path+'/id',ids);text(row.mechanism,path+'/mechanism');text(row.evidenceTarget,path+'/evidenceTarget');
        const validNeeds=refs(row.needIds,path+'/needIds',knownNeedIds,'本方案 needs[].id',false);
        const compatible=validNeeds?routes.filter(r=>row.needIds.every(n=>r.needIds.includes(n))):routes;
        if(validNeeds&&routes.length&&!compatible.length)
          report(path+'/needIds','没有单一备选同时包含这些接口，请在一个实际路线内确定查证范围。',row.needIds,{allowedValues:[...knownNeedIds]});
        const allowed=compatible.length?new Set(compatible.map(r=>r.id)):routeIds;
        refs(row.routeOptionIds,path+'/routeOptionIds',allowed,'本策略可覆盖的 routeOptions[].id');
      }
    }
  }
  return [...issues,...deviceScopeIssues(plan,requirements,sources)];
}

export function validateIntakePlan(plan,requirements,sources=[]){
  const issues=baselineIssues(plan,requirements,sources);
  if(issues.length){
    const issue=issues[0],allowed=issue.allowedValues?.length?' 可用值 '+issue.allowedValues.join('、')+'。':'';
    throw Object.assign(Error((issue.path||'/')+' '+issue.reason+allowed),{issues});
  }
  return plan;
}
