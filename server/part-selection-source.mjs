import {readPartEvidenceDocument} from './factory-interfaces.mjs';
import {documentedPartIdentity,selectedOrderIdentity} from './documented-part-identity.mjs';

const sourceLimit=6*1024*1024;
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
function quotePosition(passage,quote){
  const word=char=>!!char&&/[a-zA-Z0-9_]/.test(char);
  for(let at=passage.indexOf(quote);at!==-1;at=passage.indexOf(quote,at+1)){
    const before=passage[at-1],end=at+quote.length,after=passage[end];
    if(/[.,]/.test(before||'')&&/\d/.test(passage[at-2]||'')&&/\d/.test(quote[0]))continue;
    if(/[.,]/.test(after||'')&&/\d/.test(passage[end+1]||'')&&/\d/.test(quote.at(-1)))continue;
    if(!(word(before)&&word(quote[0]))&&!(word(after)&&word(quote.at(-1))))return at;
  }
  return -1;
}

export async function verifyPartSelectionSource(part,observedUrls,{fetchSource,signal}={}){
  signal?.throwIfAborted();
  const model=text(part?.model),quote=text(part?.interfaceQuote),url=sourceKey(part?.sourceUrl);
  if(!model)return unverified('model-missing');
  if(quote.length<8||quote.length>240)return unverified('quote-missing-or-too-long');
  if(!url||!Array.from(observedUrls||[]).some(value=>sourceKey(value)===url))return unverified('url-not-observed');
  let document,resource;
  try{
    const fetchDocument=fetchSource??(await import('./source-files.mjs')).sourceFetch;
    const timeout=AbortSignal.timeout(15000);
    const bounded=signal?AbortSignal.any([signal,timeout]):timeout;
    resource=await fetchDocument(url,{signal:bounded,limit:sourceLimit});
    if(!resource?.bytes?.length||resource.bytes.length>sourceLimit)return unverified('source-unreadable');
    document=await readPartEvidenceDocument(resource,model,part.orderIdentity,part.orderIdentity,bounded,{selectionEvidence:true});
  }catch{
    signal?.throwIfAborted();
    return unverified('source-unreadable');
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
