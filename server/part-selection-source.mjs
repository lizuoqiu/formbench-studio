import {readPartEvidenceDocument} from './factory-interfaces.mjs';
import {documentedPartIdentity,selectedOrderIdentity} from './documented-part-identity.mjs';
import {readTechnicalDocument} from './technical-document.mjs';

const text=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/g,' ').trim():'';
const unverified=reason=>({status:'unverified',reason});

function sourceKey(value){
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password||url.port)return '';
    url.hash='';return url.href;
  }catch{return '';}
}

function confirmsSelection(identity,selected){
  if(!identity)return false;
  const {productName,manufacturer,revision,orderCode}=selected||{};
  const title=identity.productName;
  const heading=selectedOrderIdentity(title,selected);
  if(orderCode&&text(identity.orderCode).toLowerCase()!==text(orderCode).toLowerCase()&&!heading)return false;
  const makerKey=value=>text(value).toLowerCase().replace(/[\s.-]/g,'');
  if(manufacturer&&makerKey(identity.manufacturer)!==makerKey(manufacturer)&&!heading)return false;
  if(productName&&!documentedPartIdentity(productName,{names:[title,[manufacturer,title].filter(Boolean).join(' ')]}))return false;
  if(revision){
    const version=value=>text(value).toLowerCase().replace(/^(?:rev(?:ision)?|v(?:ersion)?)\.?\s*(?=\d)/,'');
    if(version(revision)!==version(identity.revision)&&!documentedPartIdentity(revision,{names:[title]}))return false;
  }
  return Boolean(identity.orderCode||title);
}

// Match a verbatim technical quote without case folding units (mA and MA differ)
// or accepting a numeric suffix such as "3 V" within "13 V".
export function quotePosition(passage,quote){
  const word=char=>!!char&&/[a-zA-Z0-9_]/.test(char);
  for(let at=passage.indexOf(quote);at!==-1;at=passage.indexOf(quote,at+1)){
    const before=passage[at-1],end=at+quote.length,after=passage[end];
    if(/[.,]/.test(before||'')&&/\d/.test(passage[at-2]||'')&&/\d/.test(quote[0]))continue;
    if(/[.,]/.test(after||'')&&/\d/.test(passage[end+1]||'')&&/\d/.test(quote.at(-1)))continue;
    if(!(word(before)&&word(quote[0]))&&!(word(after)&&word(quote.at(-1))))return at;
  }
  return -1;
}

export async function verifyPartSelectionSource(part,observedUrls,{fetchSource,signal,timeoutMs=15000}={}){
  signal?.throwIfAborted();
  const model=text(part?.model),quote=text(part?.interfaceQuote),url=sourceKey(part?.sourceUrl);
  if(!model)return unverified('model-missing');
  if(quote.length<8||quote.length>240)return unverified('quote-missing-or-too-long');
  if(!url||!Array.from(observedUrls||[]).some(value=>sourceKey(value)===url))return unverified('url-not-observed');
  let document,resource;
  try{
    resource=await readTechnicalDocument(url,{fetchSource,signal,timeoutMs});
    const timeout=AbortSignal.timeout(timeoutMs),bounded=signal?AbortSignal.any([signal,timeout]):timeout;
    document=await readPartEvidenceDocument(resource,model,part.orderIdentity,part.orderIdentity,bounded,{selectionEvidence:true});
  }catch(error){
    signal?.throwIfAborted();
    return unverified(error?.code==='FORMBENCH_SOURCE_SIZE'?'source-too-large':'source-unreadable');
  }
  signal?.throwIfAborted();
  if(!confirmsSelection(document?.documentIdentity,part.orderIdentity))return unverified('model-unconfirmed');
  for(const passage of [...document.passages,...Object.values(document.specifications)]){
    const at=quotePosition(passage,quote);
    if(at<0)continue;
    const description=document.passages.slice(0,8).join(' ').slice(0,800);
    return {status:'verified',reason:'source-matched',model,sourceUrl:url,sourceSha256:document.sha,
      ...(resource.url&&resource.url!==url?{retrievedUrl:resource.url}:{}),
      documentIdentity:document.documentIdentity,sourceTitle:document.documentIdentity.productName,
      sourceDescription:description,interfaceQuote:quote,
      quoteContext:passage.slice(Math.max(0,at-160),at+quote.length+160)};
  }
  return unverified('quote-unconfirmed');
}

// The ordering page must identify the actual BOM line; the base-model manual only establishes its interface.
export async function verifyMappedSelectionSource(part,mapping,observedUrls,options={}){
  const scope=mapping.scopeEvidence||mapping;
  const addresses=new Set([...observedUrls||[],part.sourceUrl,mapping.sourceUrl,scope.sourceUrl]);
  const read=options.fetchSource??(await import('./source-files.mjs')).sourceFetch;
  const cache=new Map();
  const fetchSource=async(url,settings)=>{
    if(!cache.has(url))cache.set(url,await read(url,settings));
    return cache.get(url);
  };
  const settings={...options,fetchSource};
  const order=part.orderIdentity?await verifyPartSelectionSource({...part,sourceUrl:mapping.sourceUrl,interfaceQuote:mapping.interfaceQuote},addresses,settings):null;
  if(order&&order.status!=='verified')return unverified('orderable-variant-unconfirmed');
  const {verifyIntakeVariantInterface}=await import('./intake-interface-source.mjs');
  const proof=await verifyIntakeVariantInterface({model:mapping.exactModel,manufacturer:part.orderIdentity?.manufacturer||mapping.manufacturer,
    sourceUrl:part.sourceUrl,interfaceQuote:part.interfaceQuote,interfaceKind:mapping.interfaceKind,
    identityEvidence:{baseModel:mapping.baseModel,sourceUrl:mapping.sourceUrl,quote:mapping.interfaceQuote,
      scopeSourceUrl:scope.sourceUrl,scopeQuote:scope.interfaceQuote}},addresses,{...settings,assessIdentity:({mapping:binding,scope:applicability,technical})=>{
    // The semantic judgement covered these exact passages in these three retrieved documents.
    if(binding.sourceSha256!==mapping.sourceSha256||applicability.sourceSha256!==scope.sourceSha256||
       technical.sourceSha256!==mapping.technicalSourceSha256)return {decision:'unconfirmed'};
    return {decision:'applies',scope:mapping.scope,manufacturer:mapping.manufacturer};
  }});
  if(proof.status!=='verified'||proof.identityEvidence?.exactModel!==mapping.exactModel)
    return unverified(proof.status==='verified'?'variant-identity-unconfirmed':proof.reason);
  return {...proof,model:part.model,...(order?{documentIdentity:order.documentIdentity}:{})};
}

// Reuse only the scoped *interface* decision from the adopted signed route, and only on the same document bytes.
// If an ordering identity is requested it must still be independently established by the procurement check.
export async function verifyReviewedSelectionSource(part,mapping,observedUrls,options={}){
 const saved=mapping.reviewedScope,addr=sourceKey(part.sourceUrl);
 if(!addr||addr!==saved.sourceUrl||!saved.sourceSha256||saved.sourceSha256!==mapping.technicalSourceSha256)return unverified('reviewed-source-changed');
 const seen=new Set([...observedUrls||[],addr]);let cached;
 const read=options.fetchSource??(await import('./source-files.mjs')).sourceFetch;
 const fetchSource=async(url,settings)=>cached??=await read(url,settings);
 if(part.orderIdentity){const order=await verifyPartSelectionSource(part,seen,{...options,fetchSource});if(order.status!=='verified')return unverified('orderable-variant-unconfirmed');return order;}
 const {verifyIntakeVariantInterface}=await import('./intake-interface-source.mjs');
 const proof=await verifyIntakeVariantInterface({...part,model:mapping.exactModel,manufacturer:saved.manufacturer,interfaceKind:mapping.interfaceKind},seen,{...options,fetchSource,
  assessIdentity:e=>e.sourceSha256===saved.sourceSha256&&e.scope.context===saved.printedScope&&e.technical.location===saved.location?{decision:'applies',scope:saved.scope,manufacturer:saved.manufacturer}:{decision:'uncertain'}});
 return proof.status==='verified'&&proof.sourceSha256===saved.sourceSha256?{...proof,model:part.model}:unverified('reviewed-source-changed');
}
