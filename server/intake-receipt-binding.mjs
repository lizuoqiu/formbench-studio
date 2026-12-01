// A missing transcription can be filled from a checked part. An explicit
// conflicting URL, quotation or unknown model is a different claim.
const text=v=>typeof v==='string'?v.trim():'';

// The assembly call may select the same physical module for multiple roles.
// Keep one choice per verified interface and one choice per distinct document.
export function assemblyReferences(inputUnits,baseSchema){
  const interfaces=new Map(),documentIds=new Map();
  function referenced(unit){
    const receiptId='I'+(interfaces.size+1);
    interfaces.set(receiptId,unit.implementation);
    const doc=unit.verifiedSource;
    const urls=[unit.implementation.sourceUrl,...(unit.sources||[]).map(s=>s.url),
      doc?.sourceUrl,doc?.identityEvidence?.sourceUrl,doc?.identityEvidence?.scopeEvidence?.sourceUrl];
    for(const url of urls)if(url&&!documentIds.has(url))documentIds.set(url,'D'+(documentIds.size+1));
    return {...unit,receiptId,...(unit.alternatives?{alternatives:unit.alternatives.map(referenced)}:{})};
  }
  const units=inputUnits.map(referenced);
  const documents=Array.from(documentIds,([url,id])=>({id,url}));
  const urls=new Map(documents.map(d=>[d.id,d.url]));
  const field=values=>({type:'string',enum:[...values]});
  const schema=structuredClone(baseSchema),route=schema.properties.routes.items.properties;
  const choice={type:'object',additionalProperties:false,required:['receiptId','projectWork'],
    properties:{receiptId:field(interfaces.keys()),projectWork:{type:'string'}}};
  route.implementation=choice;route.additionalInterfaces.items=choice;
  const document=field(urls.keys());
  route.sources.items.properties.url=document;
  schema.properties.marketReferences.items.properties.url=document;
  route.connectionPaths.items.properties.sourceUrls.items=document;
  route.capabilityHandoffs.items.properties.sourceUrls.items=document;
  route.softwareDependencies.items.properties.sourceUrl=field(['',...urls.keys()]);
  const url=id=>urls.get(id)??id;
  const interfaceFor=item=>interfaces.has(item?.receiptId)?{...interfaces.get(item.receiptId),projectWork:item.projectWork}:item;
  const withUrls=r=>({...r,...(Array.isArray(r?.sourceUrls)?{sourceUrls:r.sourceUrls.map(url)}:{})});
  const withUrl=r=>({...r,url:url(r?.url)});
  function resolve(value){
    if(!Array.isArray(value?.routes))return value;
    return {...value,...(Array.isArray(value.marketReferences)?{marketReferences:value.marketReferences.map(withUrl)}:{}),
      routes:value.routes.map(r=>!r||typeof r!=='object'?r:{
        ...r,implementation:interfaceFor(r.implementation),
        ...(Array.isArray(r.additionalInterfaces)?{additionalInterfaces:r.additionalInterfaces.map(interfaceFor)}:{}),
        ...(Array.isArray(r.sources)?{sources:r.sources.map(withUrl)}:{}),
        ...(Array.isArray(r.connectionPaths)?{connectionPaths:r.connectionPaths.map(withUrls)}:{}),
        ...(Array.isArray(r.capabilityHandoffs)?{capabilityHandoffs:r.capabilityHandoffs.map(withUrls)}:{}),
        ...(Array.isArray(r.softwareDependencies)?{softwareDependencies:r.softwareDependencies.map(d=>({...d,sourceUrl:url(d?.sourceUrl)}))}:{})
      })};
  }
  return {units,documents,schema,resolve};
}

export function bindRecordedInterfaces(raw,variants){
  if(!raw||typeof raw!=='object')return raw;
  const aliases=new Map();
  const binding=item=>{
    if(!item||!text(item.component)||!['module','custom-fabrication'].includes(item.kind))return item;
    const name=text(item.component),source=text(item.sourceUrl),quote=text(item.interfaceQuote);
    if(!source&&!quote)return item;
    const matches=variants.filter(v=>{
      const i=v.implementation;
      return (name===i.component||name===v.component)&&i.kind===item.kind&&i.interfaceKind===item.interfaceKind&&
        (!source||source===i.sourceUrl)&&(!quote||quote===i.interfaceQuote)&&
        raw.sources?.some(ref=>ref?.url===i.sourceUrl);
    });
    const receipts=new Map(matches.map(v=>[JSON.stringify([v.implementation.component,v.implementation.sourceUrl,v.implementation.interfaceQuote]),v.implementation]));
    if(receipts.size!==1)return item;
    const [i]=receipts.values();
    if(source&&quote&&i.component===name)return item;
    if(i.component!==name){
      const old=aliases.get(name);
      aliases.set(name,old===undefined||old===i.component?i.component:null);
    }
    return {...item,component:i.component,sourceUrl:i.sourceUrl,interfaceQuote:i.interfaceQuote};
  };
  const primary=binding(raw.implementation),additional=Array.isArray(raw.additionalInterfaces)?raw.additionalInterfaces.map(binding):raw.additionalInterfaces;
  if(primary===raw.implementation&&(!Array.isArray(additional)||additional.every((i,index)=>i===raw.additionalInterfaces[index])))return raw;
  const result={...raw,implementation:primary,...(Array.isArray(additional)?{additionalInterfaces:additional}:{})};
  if(aliases.size&&raw.comparison){
    result.comparison={...raw.comparison};
    for(const field of ['baselineComponents','additions']){
      if(Array.isArray(raw.comparison[field]))result.comparison[field]=raw.comparison[field].map(row=>
        aliases.get(row?.component)?{...row,component:aliases.get(row.component)}:row);
    }
  }
  return result;
}
