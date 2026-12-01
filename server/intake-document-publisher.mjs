import {decodeDocumentHtml} from './model-spelling.mjs';
// Keep the document's publisher, product manufacturer and retailer separate. A
// mirror or a subsidiary domain can host the original technical publication.
// The independent route reviewer decides whether the role follows from it.
const identity=s=>typeof s==='string'?s.normalize('NFKC').trim().toLowerCase():'';
const sourceLabel=s=>typeof s==='string'?s.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,240):'';
function named(value){return (Array.isArray(value)?value:[value]).map(v=>sourceLabel(typeof v==='string'?v:v?.name)).filter(Boolean);}
export function readPublisher(resource,doc,sourceUrl,declaredMaker){
 const pdf=resource.bytes.subarray(0,5).toString()==='%PDF-',format=pdf?'pdf':'html';
 const ret={format,sourceUrl,retrievedUrl:resource.url||sourceUrl,declaredMaker,roleFit:'pending-independent-review'};
 const authors=new Set(),publishers=new Set(),sellers=new Set(),makers=new Set(named(doc.documentIdentity?.manufacturer));
 if(pdf){
  // PDF Info is optional, including on compressed and Unicode documents. Pass
  // document content onward even when no plain-text author metadata is exposed.
  const info=resource.bytes.subarray(-65536).toString('latin1');
  const author=/\/Author\s*\(([^()\x00-\x1f]{1,200})\)/.exec(info)?.[1];
  if(author)authors.add(author);
 }else{
  const raw=decodeDocumentHtml(resource),head=raw.slice(0,65536).split(/<\/head\s*>/i)[0];
  for(const tag of head.match(/<meta\b[^>]{1,1500}>/gi)||[]){
   const key=/\b(?:property|name)\s*=\s*['"]([^'"]+)['"]/i.exec(tag)?.[1]?.toLowerCase();
   const value=sourceLabel(/\bcontent\s*=\s*(['"])(.*?)\1/i.exec(tag)?.[2]);
   if(!value)continue;
   if(key==='og:site_name')ret.siteName=value;
   if(['author','dc.creator','dcterms.creator'].includes(key))authors.add(value);
   if(['publisher','dc.publisher','dcterms.publisher'].includes(key))publishers.add(value);
  }
  function visit(row){
   if(!row||typeof row!=='object')return;
   if(Array.isArray(row)){row.forEach(visit);return;}
   if(row['@graph'])visit(row['@graph']);
   named(row.author).forEach(v=>authors.add(v));named(row.publisher).forEach(v=>publishers.add(v));
   if([row.name,row.mpn,row.model,row.sku].some(v=>identity(v)===identity(doc.model))){
    named(row.manufacturer||row.brand).forEach(v=>makers.add(v));
    for(const offer of Array.isArray(row.offers)?row.offers:[row.offers])named(offer?.seller).forEach(v=>sellers.add(v));
   }
  }
  for(const script of raw.matchAll(/<script\b[^>]*type\s*=\s*['"]application\/ld\+json['"][^>]*>([\s\S]*?)<\/script\s*>/gi)){
   if(script[1].length<=200000)try{visit(JSON.parse(script[1]));}catch{/* Optional bibliographic metadata. */}
  }
  // A byline under the documented product's primary heading is meaningful.
  // Do not take the manufacturer of a sibling product in a catalogue.
  const h1=/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(raw);
  if(h1&&identity(sourceLabel(h1[1]))===identity(doc.model)){
   const intro=raw.slice(h1.index+h1[0].length).split(/<h[1-6]\b/i)[0];
   for(const item of intro.matchAll(/<(?:p|li|td)\b[^>]*>([\s\S]*?)<\/(?:p|li|td)\s*>/gi)){
    const maker=/^(?:manufacturer|制造商|製造元)\s*[:：]\s*(.{1,160})$/iu.exec(sourceLabel(item[1]));if(maker)makers.add(maker[1]);
   }
  }
 }
 if(authors.size)ret.authors=[...authors].slice(0,6);
 if(publishers.size)ret.publishers=[...publishers].slice(0,6);
 if(sellers.size)ret.sellers=[...sellers].slice(0,6);
 if(makers.size)ret.documentManufacturer=[...makers].slice(0,6);
 ret.attributionExcerpt=sourceLabel(doc.sourceDescription||doc.quoteContext);
 return ret;
}
export function isRetailConflict(p){
 const matches=values=>(values||[]).some(v=>identity(v)===identity(p.declaredMaker));
 // A named seller with an explicitly different product manufacturer cannot
 // acquire that manufacturer's authority merely by citing its own storefront.
 const sellerIdentity=matches(p.sellers)||identity(p.siteName)===identity(p.declaredMaker);
 const differentMaker=p.documentManufacturer?.length&&!matches(p.documentManufacturer);
 if(differentMaker&&sellerIdentity&&!matches(p.authors)&&!matches(p.publishers))return true;
 const storefrontOwner=p.sellers?.some(s=>identity(s)===identity(p.siteName));
 return storefrontOwner&&!matches(p.sellers)&&!matches(p.authors)&&!matches(p.publishers);
}
