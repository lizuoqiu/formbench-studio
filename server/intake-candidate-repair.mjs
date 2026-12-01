import {format,structuredCall} from './design-review.mjs';
import {validateRoutes} from './intake-record.mjs';

const actions={
 'requirement-check':['set-check'],
 'zero-hardware-gap':['amend-no-hardware','needs-evidence'],
 'unallocated-row':['move-to-support','bind-core','needs-evidence'],
 'duplicate-core':['remove-duplicate'],
 'missing-allocation':['allocate-core']
};
const patchSchema={type:'object',additionalProperties:false,required:['patches'],properties:{patches:{type:'array',
 items:{type:'object',additionalProperties:false,required:['path','action','valueJson'],properties:{
  path:{type:'string'},action:{type:'string',enum:Object.values(actions).flat()},valueJson:{type:'string'}}}}}};
const roles=['standard-power','generic-control','generic-transport','existing-companion'];
const coreKey=v=>typeof v==='string'?v.trim().normalize('NFKC').toLowerCase():'';
function sameKeys(value,keys){
 return value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
const rowLocation=path=>/^comparison\.(requirementChecks|baselineComponents|additions)\[(\d+)\]$/.exec(path);
function validate(candidate,requirements,observedUrls){
 return validateRoutes([candidate],observedUrls,{requireImplementation:true,requirements})[0];
}

// Only a local validation failure can grant an edit. Caller-supplied prose,
// earlier attempts and even a model's suggested path cannot widen that scope.
export function candidateRepairScope(candidate,requirements,observedUrls){
 try{return {validated:validate(candidate,requirements,observedUrls),issues:[]};}
 catch(error){return {reason:error.message,issues:error.repairIssues||[]};}
}

function documentGap(candidate,reason){
 for(const [i,item] of [candidate.implementation,...(candidate.additionalInterfaces||[])].entries()){
  if(!item)continue;
  const field=i?'additionalInterfaces['+(i-1)+']':'implementation';
  if(reason.includes(candidate.id+' '+field+'（'))return {path:field,component:item.component,reason};
 }
}

export function applyCandidateRepairPatch({candidate,requirements,observedUrls},patches){
 const scope=candidateRepairScope(candidate,requirements,observedUrls);
 if(!scope.issues.length||!Array.isArray(patches)||!patches.length||patches.length>48)
  throw Error('没有可核对的局部修订。');
 const next=structuredClone(candidate),c=next.comparison;
 const seen=new Set(),removals=[],added=[],evidence=[];
 const missing=new Map(scope.issues.filter(i=>i.code==='missing-allocation').map(i=>[coreKey(i.component),i.component]));
 for(const patch of patches){
  if(!sameKeys(patch,['path','action','valueJson'])||typeof patch.valueJson!=='string'||patch.valueJson.length>8000)
   throw Error('补丁必须只含 path、action 和有界的 valueJson。');
  const {path,action}=patch;
  const issue=scope.issues.find(i=>i.path===path&&actions[i.code]?.includes(action));
  if(!issue)throw Error('补丁包含未经本轮校验授权的字段或操作：'+path);
  const v=JSON.parse(patch.valueJson),loc=rowLocation(path);
  const index=loc?Number(loc[2]):null,rows=loc?c[loc[1]]:null,row=rows?.[index];
  const repeat=action==='allocate-core'?path+':'+coreKey(v?.component):path;
  if(seen.has(repeat))throw Error('一个字段收到重复补丁：'+path);seen.add(repeat);
  if(action==='set-check'){
   if(!sameKeys(v,['status','gapKind','reason'])||row.requirementId!==issue.requirementId)throw Error('只能修改这项原需求的判定和理由。');
   Object.assign(row,v);
  }else if(action==='amend-no-hardware'){
   if(!sameKeys(v,['addGapIds','plan','reason'])||!Array.isArray(v.addGapIds)||!v.addGapIds.length||
    v.addGapIds.some(id=>!issue.requirementIds.includes(id))||!v.plan?.trim?.()||!v.reason?.trim?.())throw Error('只能补充校验指出的既有需求及其零添件情境。');
   const prior=c.withoutNewHardware;prior.physicalGapIds=[...new Set([...prior.physicalGapIds,...v.addGapIds])];
   prior.plan=v.plan;prior.reason=v.reason;
  }else if(action==='move-to-support'){
   if(!sameKeys(v,['role','condition'])||!roles.includes(v.role)||typeof v.condition!=='string'||!row.component||!row.contribution)
    throw Error('移动配套只需给一般角色和使用前提，名称及用途沿用原记录。');
   c.supportingItems??=[];c.supportingItems.push({name:row.component,role:v.role,purpose:row.contribution,condition:v.condition});
   removals.push([rows,index]);
  }else if(action==='remove-duplicate'){
   if(v!==null)throw Error('移除重复项不接受替换内容。');removals.push([rows,index]);
  }else if(action==='bind-core'){
   if(!missing.has(coreKey(v)))throw Error('名称只能绑定当前漏列的已声明器件。');
   row.component=missing.get(coreKey(v));missing.delete(coreKey(v));
  }else if(action==='allocate-core'){
   if(!sameKeys(v,['component','origin','requirementIds','contribution'])||!missing.has(coreKey(v.component)))
    throw Error('只能给本候选漏列的已声明器件补充基线归属。');
   added.push({...v,component:missing.get(coreKey(v.component))});missing.delete(coreKey(v.component));
  }else{
   if(!sameKeys(v,['reason'])||typeof v.reason!=='string'||!v.reason.trim()||v.reason.length>1200)throw Error('需要新资料时请给出具体证据缺口。');
   evidence.push({path,component:row?.component||issue.component,reason:v.reason.trim()});
  }
 }
 if(evidence.length)return {candidate:null,reason:'有器件需要独立查证。',needsEvidence:evidence,issues:scope.issues};
 // All paths address the immutable original indexes, even when multiple rows move.
 for(const [rows,index] of removals.sort((a,b)=>b[1]-a[1]))rows.splice(index,1);
 c.baselineComponents.push(...added);
 const checked=candidateRepairScope(next,requirements,observedUrls);
 return {candidate:checked.validated?next:null,...(checked.validated?{validated:checked.validated}:{reason:checked.reason,issues:checked.issues}),
  ...(checked.validated?{}:{draft:next}),patches};
}

export async function repairIntakeCandidate(input,env,send,signal){
 const {candidate,requirements,observedUrls,issues,units,plan}=input;
 const first=candidateRepairScope(candidate,requirements,observedUrls);
 if(first.validated)return {candidate,validated:first.validated,patches:[]};
 let draft=candidate,scope=first;
 const previous=new Set(),applied=[];
 for(let i=0;i<3&&scope.issues.length&&!scope.issues.some(issue=>issue.code==='uncovered-physical-gap');i++){
  const signature=JSON.stringify(scope.issues);
  if(previous.has(signature))break;previous.add(signature);
  const allowed=scope.issues.map(issue=>({...issue,actions:actions[issue.code]}));
  const {value}=await structuredCall(send,env,signal,{
   instructions:'只修正给出的字段，以同一份完整候选、原需求和已保存的证据为依据。不得上网、增造型号、引文、网址或硬件事实。只返回 patches，每项 path 使用授权列表的原路径。amend-no-hardware 只补零添件基线实际缺失的物理能力：valueJson 仅含 addGapIds、plan、reason，addGapIds 只能取该诊断列出的既有需求；保留原有使用条件和所有先前缺口。set-check 的 valueJson 仅含 status/gapKind/reason（保持原需求编号，按约束说明真实覆盖或缺口）；move-to-support 仅含 role/condition（一般供电、控制、传输或已有用户端才可移入）。bind-core 的值为被漏列的已声明器件的精确名称字符串，只用于同一器件的文字归并；remove-duplicate 的值为 null；allocate-core 仅含 component/origin/requirementIds/contribution，只分配已声明的器件。实际需要新的物理接口证据时，用 needs-evidence 与 {reason}，不得将该件伪装成普通配套。整条路线的科学或使用有效性之后仍需独立评审。',
   input:JSON.stringify({candidate:draft,requirements,priorPlan:plan,existingEvidence:units,...(input.additionalEvidence?.length?{additionalEvidence:input.additionalEvidence}:{}),previousDiagnostics:issues,diagnostic:scope.reason,allowed}),
   text:format('hardware_intake_candidate_repair',patchSchema)
  },'局部修订硬件候选字段',{retryTruncation:false});
  if(!sameKeys(value,['patches']))return {candidate:null,reason:'局部修订返回了补丁以外的内容。',issues:scope.issues};
  let result;
  try{result=applyCandidateRepairPatch({...input,candidate:draft},value.patches);}
  catch(error){return {candidate:null,reason:error.message,issues:scope.issues};}
  if(result.candidate)return {...result,patches:[...applied,...result.patches]};
  if(!result.draft)return {...result,...(applied.length?{retainedCandidate:draft,patches:applied}:{})};
  draft=result.draft;applied.push(...result.patches);scope={reason:result.reason,issues:result.issues};
 }
 const gap=documentGap(draft,scope.reason);
 return {candidate:null,reason:scope.reason,issues:scope.issues,...(gap?{needsEvidence:[gap]}:{}),patches:applied,
  ...(applied.length?{retainedCandidate:draft}:{})};
}
