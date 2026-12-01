// Response boundary for older orchestration fixtures with single-heading mock
// manuals. Dedicated reader tests exercise tables, separate sources and failures.
export function fixtureDocumentAnswer(request){
 const {claim,documents}=JSON.parse(request.input),rows=documents.flatMap(d=>d.passages);
 const id=rows.find(p=>p.text===claim.model),iface=rows.find(p=>p.text.includes(claim.interfaceQuote));
 const value={decision:id&&iface?'supported':'insufficient',manufacturer:'Fixture manufacturer',
  reason:id&&iface?'The fixture manual identifies the article and interface.':'The fixture has no corresponding product statement.',
  identityRefs:id?[id.choice]:[],interfaceRefs:iface?[iface.choice]:[]};
 return Response.json({status:'completed',model:'offline-fixture',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
}
