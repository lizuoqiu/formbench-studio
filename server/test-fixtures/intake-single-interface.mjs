// A one-interface plan for the image and provider-handoff integration fixtures.
export function singleInterfacePlan(route,requirements){
 const {comparison,implementation}=route;
 const [core]=comparison.baselineComponents;
 const need={id:'physical-interface',role:implementation.component,requiredInterface:implementation.interfaceDescription,
  deviceUse:'dedicated-hardware',physicalFunction:implementation.interfaceKind==='mechanical'?'mechanical':'sensing',
  existingModel:'',existingSourceIds:[],requirementIds:core.requirementIds,necessity:core.contribution,simplerAlternative:comparison.withoutNewHardware.reason};
 return {status:'research',baseline:comparison.baseline,withoutNewHardware:{...comparison.withoutNewHardware,physicalSource:'missing'},
  assessment:requirements.map(r=>({requirementId:r.id,baselineContribution:r.acceptance,needIds:need.requirementIds.includes(r.id)?[need.id]:[]})),
  needs:[need],routeOptions:[],note:''};
}
export function singleInterfaceResult(route){
 const {sourceUrl,interfaceQuote,...technical}=route.implementation;
 return {candidates:[{...technical,modelId:technical.component,sources:[{url:sourceUrl,quote:interfaceQuote}]}],reason:'The fixture document identifies the model and its interface.'};
}
