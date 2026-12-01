import {format,structuredCall,ModelStageError} from './design-review.mjs';
import {deviceUses,physicalFunctions,physicalSources} from './intake-device-scope.mjs';
import {baselineIssues} from './intake-baseline-validation.mjs';

const fields={
 needs:{id:'id',role:'text',requiredInterface:'text',requirementIds:'requirements',necessity:'text',simplerAlternative:'text',
  deviceUse:'device-use',physicalFunction:'physical-function',existingModel:'existing-model',existingSourceIds:'sources'},
 assessment:{requirementId:'requirement',baselineContribution:'text',needIds:'needs'},
 routeOptions:{id:'id',mechanism:'text',useImpact:'text',needIds:'needs'},
 withoutNewHardware:{plan:'text',physicalGapIds:'requirements',physicalSource:'physical-source',reason:'text'}
};
const scalar={baseline:'text',status:'status',note:'note'};
const basisFields={
 implementationChoices:{requirementId:'requirement',needIds:'needs',mode:'implementation-mode',options:'option-texts',sourceId:'source',quote:'user-quote'},
 researchStrategies:{id:'id',needIds:'needs',routeOptionIds:'route-ids',mechanism:'text',evidenceTarget:'text'}
};
const pointer=value=>{
 if(typeof value!=='string')return '';
 if(value.startsWith('/'))return value;
 return '/'+value.replace(/\[(\d+|-)\]/g,'.$1').split('.').join('/');
};
const arrayIndex=value=>/^(?:0|[1-9]\d{0,2})$/.test(value);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const exactKeys=(value,names)=>object(value)&&Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));
function basisRule(draft,keys){
 const [section,index,field,item,...extra]=keys;
 if(extra.length)return;
 const basis=draft.implementationBasis;
 if(section===undefined&&!object(basis))return {kind:'new-basis',parent:draft,key:'implementationBasis'};
 if(!object(basis)||!Object.hasOwn(basisFields,section))return;
 const rows=basis[section];
 if(index===undefined){
  if(!Array.isArray(rows))return {kind:'basis-list:'+section,parent:basis,key:section};
  return;
 }
 if(!arrayIndex(index)||!Array.isArray(rows)||Number(index)>=rows.length)return;
 const i=Number(index),row=rows[i];
 if(field===undefined){
  if(section==='researchStrategies'&&i>=3)return {kind:'excess-strategy',parent:rows,key:i};
  if(!object(row))return {kind:'basis-row:'+section,parent:rows,key:i};
  return;
 }
 if(!object(row)||!Object.hasOwn(basisFields[section],field))return;
 return referenceRule(row,field,basisFields[section][field],item);
}
function pathRule(draft,path){
 if(path==='/implementationBasis'||path.startsWith('/implementationBasis/'))return basisRule(draft,path.slice(1).split('/').slice(1));
 const [group,index,field,token,...rest]=path.slice(1).split('/');
 if(rest.length||!Object.hasOwn(fields,group)&&!Object.hasOwn(scalar,group))return;
 if(index===undefined){
  if(Object.hasOwn(scalar,group))return {kind:scalar[group],parent:draft,key:group};
  if(group==='withoutNewHardware'&&!object(draft[group]))return {kind:'new-context',parent:draft,key:group};
  if(group!=='withoutNewHardware'&&(!Array.isArray(draft[group])||group==='needs'&&draft[group].length===0))return {kind:'new-list:'+group,parent:draft,key:group};
  return;
 }
 if(group==='withoutNewHardware'){
  if(!object(draft[group])||!Object.hasOwn(fields[group],index))return;
  return referenceRule(draft[group],index,fields[group][index],field,token);
 }
 if(!Object.hasOwn(fields,group)||!Array.isArray(draft[group]))return;
 if(group==='needs'&&field===undefined&&index==='-')return {kind:'append-need',parent:draft.needs};
 if(group==='assessment'&&field===undefined&&(index==='-'||arrayIndex(index)&&Number(index)===draft[group].length))
  return {kind:'append-assessment',parent:draft[group]};
 if(arrayIndex(index)&&Number(index)<draft[group].length&&field===undefined&&!object(draft[group][Number(index)]))return {kind:'new-row:'+group,parent:draft[group],key:Number(index)};
 if(!arrayIndex(index)||!object(draft[group][Number(index)]))return;
 const map=fields[group];
 if(!Object.hasOwn(map,field))return;
 return referenceRule(draft[group][Number(index)],field,map[field],token);
}
function referenceRule(parent,key,kind,index,extra){
 if(extra!==undefined)return;
 if(index===undefined)return {kind,parent,key};
 const itemKind={requirements:'requirement',needs:'need',sources:'source','route-ids':'route-id','option-texts':'user-quote'}[kind];
 if(!itemKind||!arrayIndex(index)||!Array.isArray(parent[key])||Number(index)>=parent[key].length)return;
 return {kind:itemKind,parent:parent[key],key:Number(index)};
}
function validValue(kind,v,ctx){
 if(kind==='new-basis')return exactKeys(v,Object.keys(basisFields))&&Object.keys(basisFields).every(key=>validValue('basis-list:'+key,v[key],ctx));
 if(kind.startsWith('basis-list:')){
  const section=kind.slice(11);
  return Array.isArray(v)&&v.length<=(section==='researchStrategies'?3:24)&&v.every(row=>validValue('basis-row:'+section,row,ctx));
 }
 if(kind.startsWith('basis-row:')){
  const props=basisFields[kind.slice(10)];
  return exactKeys(v,Object.keys(props))&&Object.entries(props).every(([key,type])=>validValue(type,v[key],ctx));
 }
 if(kind==='implementation-mode')return ['required','any-of','open'].includes(v);
 if(kind==='user-quote')return typeof v==='string'&&v.trim().length>0&&v.length<=600;
 if(kind==='option-texts')return Array.isArray(v)&&v.every(s=>validValue('user-quote',s,ctx));
 if(kind==='route-id')return ctx.route.has(v);
 if(kind==='route-ids')return Array.isArray(v)&&new Set(v).size===v.length&&v.every(id=>ctx.route.has(id));
 if(kind==='physical-source')return physicalSources.includes(v);
 if(kind==='device-use')return deviceUses.includes(v);
 if(kind==='existing-model')return typeof v==='string'&&v.length<=200;
 if(kind==='physical-function')return physicalFunctions.includes(v);
 if(kind==='status')return ['research','no-new-hardware','unresolved'].includes(v);
 if(kind==='text'||kind==='note')return typeof v==='string'&&v.length<=(kind==='note'?2000:1500)&&(kind==='note'||v.trim().length>0);
 if(kind==='id')return typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(v);
 if(kind==='requirement'||kind==='need'||kind==='source')return ctx[kind].has(v);
 const itemKind={requirements:'requirement',needs:'need',sources:'source'}[kind];
 if(itemKind)return Array.isArray(v)&&new Set(v).size===v.length&&v.every(id=>ctx[itemKind].has(id));
 if(kind==='append-need')return validValue('new-row:needs',v,ctx)&&v.requirementIds.length>0&&
  ['dedicated-hardware','existing-dedicated'].includes(v.deviceUse)&&['sensing','actuation','mechanical'].includes(v.physicalFunction)&&
  (v.deviceUse==='existing-dedicated'?Boolean(v.existingModel.trim()&&v.existingSourceIds.length):v.existingModel===''&&!v.existingSourceIds.length);
 if(kind.startsWith('new-list:')){
  const group=kind.slice(9),max={needs:13,assessment:200,routeOptions:12}[group],key=group==='assessment'?'requirementId':'id';
  return Array.isArray(v)&&v.length<=max&&v.every(row=>validValue('new-row:'+group,row,ctx))&&new Set(v.map(row=>row[key])).size===v.length;
 }
 if(kind.startsWith('new-row:')){
  const props=fields[kind.slice(8)];
  return exactKeys(v,Object.keys(props))&&Object.entries(props).every(([key,type])=>validValue(type,v[key],ctx));
 }
 if(kind==='append-assessment'||kind==='new-context'){
  const map=kind==='append-assessment'?fields.assessment:fields.withoutNewHardware;
  return exactKeys(v,Object.keys(map))&&Object.entries(map).every(([key,type])=>validValue(type,v[key],ctx));
 }
 return false;
}
function applyAllowedFields({draft,issues,requirements,sources=[]},patches){
 if(!object(draft)||!Array.isArray(issues)||!Array.isArray(patches)||!patches.length||patches.length>100)
  throw Error('初始方案字段补丁为空或格式无效。');
 const plan=structuredClone(draft),ctx={requirement:new Set(requirements.map(r=>r.id)),source:new Set(requirements.flatMap(r=>Array.isArray(r.sourceIds)?r.sourceIds:[])),need:new Set((Array.isArray(draft.needs)?draft.needs:[]).map(n=>n?.id).filter(Boolean))};
 ctx.route=new Set((Array.isArray(draft.routeOptions)?draft.routeOptions:[]).map(r=>r?.id));
 const basisDiagnostics=patches.some(p=>pointer(p?.path).startsWith('/implementationBasis'))?
  baselineIssues(draft,requirements,sources).filter(i=>i.path.startsWith('/implementationBasis')):[];
 const used=new Set(),removals=[];
 for(const item of patches){
  if(!exactKeys(item,['path','valueJson'])||typeof item.valueJson!=='string'||item.valueJson.length>12000)throw Error('每个补丁只能给出 path 和有界的 valueJson。');
  const path=pointer(item.path),v=JSON.parse(item.valueJson),rule=pathRule(plan,path);
  const eligible=issues.some(issue=>pointer(issue?.path)===path)?
    (path.startsWith('/implementationBasis')?basisDiagnostics:issues).filter(issue=>pointer(issue?.path)===path):[];
  if(!eligible.length||!rule)throw Error('未经校验授权的初始方案字段：'+path);
  const {kind,parent,key}=rule;
  const remove=v===null&&Array.isArray(parent)&&typeof key==='number'&&(
   ['requirement','need','source','route-id'].includes(kind)&&eligible.some(i=>i.allowRemove===true)||
   kind==='excess-strategy'&&eligible.some(i=>i.removeOnly===true));
  if(!remove&&!validValue(kind,v,ctx))throw Error('补丁类型、对象字段或引用值无效：'+path);
  const append=kind==='append-assessment';
  const issue=eligible.find(i=>!append||i.requirementId===v.requirementId);
  if(!issue)throw Error('只能补本次明确缺少的需求行。');
  const operation=append?path+'#'+v.requirementId:path;
  if(used.has(operation)||[...used].some(prev=>path.startsWith(prev+'/')||prev.startsWith(path+'/')))throw Error('补丁字段重复或相互覆盖。');
  const allowed=issue.allowedValues||issue.allowedIds;
  if(!remove&&Array.isArray(allowed)&&!(append?allowed.includes(v.requirementId):Array.isArray(v)?v.every(id=>allowed.includes(id)):allowed.includes(v)))throw Error('补丁取值超出该字段的校验范围。');
  if(remove)removals.push([parent,key]);
  else if(kind==='append-need'){
   if(parent.length>=13||parent.some(row=>row?.id===v.id))throw Error('新增实物查证项需要唯一编号且总数不超过 13。');
   parent.push(v);
  }else if(append){
   if(!ctx.requirement.has(v.requirementId)||parent.some(r=>r?.requirementId===v.requirementId))throw Error('该需求行已存在或未经确认。');
   parent.push(v);
  }else if(kind==='new-row:assessment'&&plan.assessment.some((row,index)=>index!==key&&row?.requirementId===v.requirementId)){
   throw Error('不能在损坏行的位置重复其他需求。');
  }else if(path.startsWith('/assessment/')&&path.endsWith('/requirementId')&&plan.assessment?.some(row=>row!==parent&&row?.requirementId===v)){
   throw Error('修正需求编号不能占用另一条已存在的需求。');
  }else parent[key]=v;
  used.add(operation);
 }
 for(const [array,index] of removals.sort((a,b)=>b[1]-a[1]))array.splice(index,1);
 if([...used].some(p=>p.startsWith('/implementationBasis'))){
  const invalid=baselineIssues(plan,requirements,sources).find(issue=>[...used].some(p=>p.startsWith('/implementationBasis')&&
   (issue.path===p||issue.path.startsWith(p+'/'))));
  if(invalid)throw Error('修订后实现依据仍不成立：'+invalid.path+' '+invalid.reason);
 }
 return {plan,patches};
}

const invalidPatch=error=>Object.assign(error,{baselinePatchInvalid:true});
export function applyBaselineFields(input,patches){
 try{return applyAllowedFields(input,patches);}
 catch(error){throw invalidPatch(error);}
}

export async function repairBaselineFields(input,env,send,signal){
 const {draft,requirements,issues,sources=[]}=input;
 if(issues?.some(i=>i.sourceEvidenceUnavailable))throw new ModelStageError('缺少原始用户答复，无法核对实现选择；此时不能用补丁重写用户的条件。');
 if(issues?.some(i=>i.basisNeedsReplan))throw new ModelStageError('实现条件超过基线可容纳的范围，需要重新划分任务后再调查。');
 if(!Array.isArray(issues)||!issues.length||!issues.some(i=>pathRule(draft,pointer(i?.path))))throw invalidPatch(Error('本次诊断没有可限定的初始方案修订字段。'));
 const paths=[...new Set(issues.map(i=>pointer(i?.path)).filter(p=>p&&pathRule(draft,p)))];
 const schema={type:'object',additionalProperties:false,required:['patches'],properties:{patches:{type:'array',items:{
  type:'object',additionalProperties:false,required:['path','valueJson'],properties:{path:{type:'string',enum:paths},valueJson:{type:'string'}}}}}};
 const stage='修正初始方案指定字段';
 let value;
 try{({value}=await structuredCall(send,env,signal,{
  instructions:'在原初始计划上修正本轮已指出的字段。只返回 patches，path 必须取授权清单，valueJson 是该字段的新 JSON 值（字符串本身也要用 JSON 引号）。保留已有需求与单元编号、其它判断和仍然正确的引用。引用编号严格取给定的 requirements 或本计划的 needs。设备归属/物理功能只修正诊断指明的该查证项。已有设备的具体型号 existingModel 只可根据相应用户原话填入；用户未给型号则为空。existingSourceIds 只能引用真实输入中的既有 sourceIds，不能用需求 ID、型号或网址代替。保留未获准的角色、接口和其他查证项。仅当诊断明确授权 /needs/-，可在原计划追加一个紧贴已知需求的专用感知、执行或机械查证项，给出全部字段。保留既有单元。仅当明确标注某条需求缺失时才可补该一行。单个无效引用的诊断若明确 allowRemove=true，可令该索引 valueJson 为 null，程序仅移除该引用。不替换整份计划或整组需求，不引入新硬件事实，不查网。',
  input:JSON.stringify({draft,requirements,sources,issues}),text:format('hardware_intake_baseline_repair',schema)
 },stage,{retryTruncation:false}));}
 catch(error){
  if(error.message===stage+'返回的数据无法读取，本次设计未完成。')throw invalidPatch(error);
  throw error;
 }
 if(!exactKeys(value,['patches']))throw invalidPatch(Error('初始方案修订必须返回字段补丁。'));
 return applyBaselineFields(input,value.patches);
}
