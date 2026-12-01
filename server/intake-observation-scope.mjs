// The semantic review decides whether an input respects a user's limits. No
// sensor's wording, language or model ID can establish that relationship.
export function observationIdsForReview(plan,outcome={}){
 if(plan?.status!=='research')return [];
 const sensors=plan.needs.filter(n=>n.physicalFunction==='sensing'&&n.deviceUse!=='companion').map(n=>n.id);
 if(outcome?.observationLimits?.length)return sensors;
 const alternatives=plan.routeOptions?.length?plan.routeOptions.map(o=>o.needIds):[sensors];
 return sensors.filter(id=>alternatives.some(group=>group.includes(id)&&sensors.some(other=>other!==id&&group.includes(other))));
}
