// Route-review replies for offline tests. Terminal-dependent cases supply their actual transfer.
export function routeReview(routeId,reason,{verdict='project-hardware',sameMechanismAs='',platformRoles,userOutcome,pathMedia=[]}={}){
 return {routeId,verdict,reason,sameMechanismAs,
  userOutcome:userOutcome??{status:verdict==='project-hardware'?'aligned':'misaligned',reason,pendingChecks:[]},
  platformRoles:platformRoles??{mode:'local',status:'not-applicable',reason:'本地装置可独立完成本例要求的交互。',
   transfers:[],pendingChecks:[],pathMedia},question:null};
}

export function terminalReview(transfers,pendingChecks,pathIds=[]){
 const directions=new Set(transfers.map(t=>t.direction));
 const mode=directions.size===2?'bidirectional':directions.has('from-terminal')?'terminal-control':'terminal-analysis';
 return {mode,status:'conditional',reason:'器件文档提供了接口，终端上的使用结果有待验证。',
  pathMedia:pathIds.map(pathId=>({pathId,kind:'device-terminal-wireless'})),
  transfers:transfers.map(t=>({evidenceRefs:[],externalMedium:'wireless',wirelessEvidenceRefs:t.evidenceRefs??['interface-1'],...t})),pendingChecks};
}
