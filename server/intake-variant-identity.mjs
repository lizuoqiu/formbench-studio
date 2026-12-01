import {readTechnicalDocument} from './technical-document.mjs';
import {sameModelSpelling} from './model-spelling.mjs';
// A buyable code may name an enclosure or ordering configuration. Its base
// manual applies only when an independently observed technical source says so.
import {readPublisher,isRetailConflict} from './intake-document-publisher.mjs';
import {createHash} from 'node:crypto';

const text={type:'string'};
export const nullableIntakeIdentityEvidence={anyOf:[
 {type:'object',properties:{baseModel:text,sourceUrl:text,quote:text,scopeSourceUrl:text,scopeQuote:text},required:['baseModel','sourceUrl','quote','scopeSourceUrl','scopeQuote'],additionalProperties:false},
 {type:'null'}
]};
const tidy=value=>typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/gu,' '):'';
const failed=reason=>({status:'unverified',reason});
const separators=/(?:(?:\s|%20)*(?:[;,；，|]|%3b)(?:\s|%20)*|(?:\s|%20)+)(?=https:\/\/)/iu;

export function singleIntakeSourceUrl(value){
 if(typeof value!=='string'||/\s/u.test(value.trim())||separators.test(value)||!/^https:\/\//i.test(value.trim()))return '';
 try{
  const url=new URL(value);
  // A pasted second URL in a path is not a document, even after URL encoding.
  if(url.username||url.password||url.port||/https?:\/\//i.test(url.pathname))return '';
  url.hash='';return url.href;
 }catch{return '';}
}
export function observedReferenceUrls(value,observed){
 const single=singleIntakeSourceUrl(value);
 if(single)return observed.has(single)?[single]:[];
 if(typeof value!=='string')return [];
 // Splitting is permitted only at a separator before a second full URL. Every
 // constituent has to be an independent receipt, including the first one.
 const parts=value.trim().split(separators).map(s=>singleIntakeSourceUrl(s.trim()));
 if(parts.length<2||parts.length>3||parts.some(url=>!url||!observed.has(url)))return [];
 return [...new Set(parts)];
}

function sourceHost(url){return new URL(url).hostname.toLowerCase();}
function hostnameRelated(a,b){
 return a===b||a.endsWith('.'+b)||b.endsWith('.'+a);
}
const key=text=>tidy(text).toLowerCase();
const sha=resource=>createHash('sha256').update(resource.bytes).digest('hex');

// A repeated identifier adds no evidence. At proposal intake only, discard that
// field and require the original interface source to qualify on its own. Never
// strip suffixes, infer another ordering code, or change a verified receipt.
export function normalizeProposalIdentity(proposal,rowsKey){
 const rows=proposal?.[rowsKey];if(!Array.isArray(rows))return proposal;
 let changed=false;
 const claims=rows.map(claim=>{
  const exact=key(rowsKey==='interfaces'?proposal.modelId:claim?.modelId);
  if(!sameModelSpelling(exact,claim?.identityEvidence?.baseModel))return claim;
  changed=true;return {...claim,identityEvidence:null};
 });
 return changed?{...proposal,[rowsKey]:claims}:proposal;
}

export async function verifyVariant(part,observedUrls,options,verify){
 const sourceUrl=singleIntakeSourceUrl(part?.sourceUrl),exactModel=tidy(part?.model);
 const mapping=part?.identityEvidence,observed=new Set([...observedUrls||[]].map(singleIntakeSourceUrl).filter(Boolean));
 if(!sourceUrl||!observed.has(sourceUrl))return failed('url-not-observed');
 if(!mapping)return verify({...part,sourceUrl},observed,options);
 const mappingUrl=singleIntakeSourceUrl(mapping.sourceUrl),baseModel=tidy(mapping.baseModel),quote=mapping.quote;
 const scopeQuote=mapping.scopeQuote||quote,scopeUrl=singleIntakeSourceUrl(mapping.scopeSourceUrl||mappingUrl);
 if(!mappingUrl||!observed.has(mappingUrl)||!scopeUrl||!observed.has(scopeUrl))return failed('identity-url-not-observed');
 if(!exactModel||!baseModel||key(exactModel)===key(baseModel)||baseModel.length>200||
   ![quote,scopeQuote,part.interfaceQuote].every(q=>typeof q==='string'&&q.trim().length>=8&&q.length<=240))return failed('variant-identity-unconfirmed');
 const resources=new Map(),fetchSource=options.fetchSource??(await import('./source-files.mjs')).sourceFetch;
 const cached=async(url,settings)=>{
  if(resources.has(url))return resources.get(url);
  const resource=await readTechnicalDocument(url,{fetchSource,signal:settings.signal,timeoutMs:settings.timeoutMs});
  resources.set(url,resource);return resource;
 };
 const {identityAnchor}=await import('./intake-identity-anchors.mjs');
 const declaredMaker=tidy(part.manufacturer);
 async function locate(url,passage,purpose){
  let resource;
  try{resource=await cached(url,{signal:options.signal,timeoutMs:15000});}
  catch{options.signal?.throwIfAborted();return null;}
  const anchor=await identityAnchor(resource,{quote:passage,exactModel,baseModel,purpose},options.signal);
  if(!anchor)return null;
  const anchorModel=purpose==='mapping'?exactModel:baseModel;
  const publisher=readPublisher(resource,{model:anchorModel,sourceDescription:anchor.context},url,declaredMaker);
  return {...anchor,sourceUrl:url,sourceSha256:sha(resource),publisher};
 }
 const binding=await locate(mappingUrl,quote,'mapping');
 if(!binding)return failed('variant-identity-unconfirmed');
 const scope=scopeUrl===mappingUrl&&scopeQuote===quote?binding:await locate(scopeUrl,scopeQuote,'scope');
 if(!scope)return failed('variant-scope-unconfirmed');
 const technical=await locate(sourceUrl,part.interfaceQuote,'technical');
 if(!technical)return failed('variant-interface-unconfirmed');
 const docs=[binding,scope,technical];
 if(declaredMaker&&docs.some(d=>isRetailConflict(d.publisher)))return failed('variant-manufacturer-unconfirmed');
 const manufacturers=docs.map(d=>d.publisher.documentManufacturer?.map(key)||[]).filter(m=>m.length);
 if(manufacturers.length&&!manufacturers[0].some(m=>manufacturers.every(names=>names.includes(m))))return failed('variant-manufacturer-unconfirmed');
 // External mirrors can attribute the original publisher in a cover, byline
 // or structural metadata. A bare unrelated host and a model number do not.
 const issuerVisible=d=>d.publisherClues?.length||['documentManufacturer','authors','publishers'].some(k=>d.publisher[k]?.length);
 if(docs.some(d=>!hostnameRelated(sourceHost(binding.sourceUrl),sourceHost(d.sourceUrl))&&(!issuerVisible(binding)||!issuerVisible(d))))
  return failed('variant-manufacturer-unconfirmed');
 if(!options.assessIdentity)return failed('variant-scope-review-required');
 const judgment=await options.assessIdentity({exactModel,baseModel,declaredMaker,interfaceKind:part.interfaceKind,
  requiredInterface:part.requiredInterface||'',interfaceDescription:part.interfaceDescription||'',mapping:binding,scope,technical});
 if(judgment?.decision!=='applies'||!tidy(judgment.scope)||!tidy(judgment.manufacturer))return failed(
  judgment?.decision==='conflict'?'variant-scope-conflict':'variant-scope-unconfirmed');
 if(docs.some(d=>isRetailConflict({...d.publisher,declaredMaker:judgment.manufacturer})))return failed('variant-manufacturer-unconfirmed');
 const evidence=d=>({sourceUrl:d.sourceUrl,sourceSha256:d.sourceSha256,location:d.location,heading:d.heading,interfaceQuote:d.text,
  quoteContext:d.context,...(d.headers?.length?{headers:d.headers}:{}),...(d.publisherClues?.length?{publisherClues:d.publisherClues}:{})});
 const sourceTitle=technical.heading||baseModel;
 return {status:'verified',reason:'variant-interface-matched',model:exactModel,sourceUrl,sourceTitle,sourceSha256:technical.sourceSha256,
  interfaceQuote:part.interfaceQuote,quoteContext:technical.context,sourceDescription:technical.context,
  identityEvidence:{...evidence(binding),exactModel,baseModel,sourceTitle:binding.heading||exactModel,interfaceQuote:quote,
   scope:tidy(judgment.scope).slice(0,900),manufacturer:tidy(judgment.manufacturer).slice(0,160),
   scopeEvidence:evidence(scope),interfaceLocation:technical.location}};
}
