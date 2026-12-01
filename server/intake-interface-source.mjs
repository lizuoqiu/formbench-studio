import {decodeDocumentHtml,sameModelSpelling} from './model-spelling.mjs';
import {directGuideEvidence} from './intake-identity-anchors.mjs';
import {readPublisher,isRetailConflict} from './intake-document-publisher.mjs';
import {createHash} from 'node:crypto';
import {findIntakePdfInterface} from './intake-pdf-interface.mjs';
import {quotePosition,verifyPartSelectionSource} from './part-selection-source.mjs';
import {verifyVariant} from './intake-variant-identity.mjs';
import {findScopedCode} from './intake-scoped-guide.mjs';
import {findTableInterface} from './intake-html-table-interface.mjs';
export {nullableIntakeIdentityEvidence,observedReferenceUrls,singleIntakeSourceUrl} from './intake-variant-identity.mjs';

export async function verifyIntakeVariantInterface(part,observedUrls,options={}){
 const checked=await verifyVariant(part,observedUrls,options,verifyIntakeInterfaceSource);
 // An explicit variant conflict or an unobserved URL is not a reading failure.
 // A layout miss on an observed document gets independent reading before a
 // candidate is discarded, even when no heading or proposed quote matched.
 if(!part.identityEvidence&&options.readDocument&&['model-unconfirmed','quote-unconfirmed'].includes(checked.reason))
  return options.readDocument(part,observedUrls);
 return checked;
}

const clean=value=>value.normalize('NFKC').replace(/\s+/g,' ').trim();
const visible=html=>clean(html.replace(/<[^>]+>/g,' ').replace(/&(amp|lt|gt|nbsp|quot|apos|#39|#160);/gi,
 (_,key)=>({amp:'&',lt:'<',gt:'>',nbsp:' ',quot:'"',apos:"'",'#39':"'",'#160':' '})[key.toLowerCase()]));
const titleKey=text=>clean(text).toLowerCase().replace(/[\s–—‐-]+/gu,' ').trim();
const manualTitle=title=>title.replace(/^(?:getting started with|user (?:guide|manual) for|reference manual for)\s+/i,'')
 .replace(/\s*[-:|]?\s+(?:(?:user(?:'s)? |hardware |reference |developer |programming )?(?:manual|guide)|documentation)\s*$/i,'')
 .replace(/\s*[-:：|]?\s*(?:用户手册|开发手册|开发指南|编程手册|硬件手册)\s*$/u,'').trim();
const technicalHeading=/^(?:getting started|hardware reference|description of components|key components|元件说明|主要元件|硬件参考|overview|(?:product |technical )?(?:description|details)|features|(?:downloadable |technical |developer )?resources|documentation|tutorials?|specifications?|technical specifications?|hardware|hardware overview|wiring|pinout|pin description|pin configuration|electrical characteristics|operation|usage|connections?|examples?|tips?|digital (?:inputs?|outputs?|pins?|i\/?o)|analog (?:inputs?|outputs?|pins?)|gpio|i2c|spi|uart|概述|引脚说明|电气特性|接线|用法|示例|规格)$/i;
const ignoredHeading=/^(?:related\b|recommended\b|you may also\b|see also\b|相关|推荐)/i;

function headingText(raw){
 const noIcons=raw.replace(/<(a|span|i|svg)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi,(element,tag,attrs,inner)=>{
  const hidden=/\baria-hidden\s*=\s*["']?true\b/i.test(attrs);
  const permalink=tag.toLowerCase()==='a'&&/\bhref\s*=\s*["']#/i.test(attrs);
  const glyphs=visible(inner).replace(/&#(?:x([\da-f]+)|(\d+));/gi,(entity,hex,decimal)=>{
   const cp=hex?parseInt(hex,16):Number(decimal);return cp>=0&&cp<=0x10ffff?String.fromCodePoint(cp):entity;
  });
  return (hidden||permalink)&&/^[#¶§🔗\s\u200b\ufe0f\ue000-\uf8ff]*$/u.test(glyphs)?'':element;
 });
 return visible(noIcons).replace(/[#¶\u200b]+$/u,'').trim();
}
function sectionManufacturer(local){
 // Bind an explicit byline to this very component heading, never a neighboring
 // product card, domain nickname, navigation label or arbitrary brand mention.
 const names=new Set();
 for(const block of local.split(/<\/(?:p|li|div|tr)>|<br\s*\/?>/gi)){
  const label=/^(?:manufacturer|brand|制造商|品牌)\s*[:：]\s*(.{1,90}?)\s*[.。]?$/iu.exec(visible(block));
  if(label)names.add(titleKey(label[1]));
 }
 return names.size===1?[...names][0]:'';
}

// A module may be one section of a manufacturer's kit manual. Only its heading,
// its own prose and designated technical subsections can supply its interface.
function findSection(html,model,quote){
 const cleanHtml=html.replace(/<(script|style|nav|aside|footer|form|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
 const body=/<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(cleanHtml)?.[1]||
  /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleanHtml)?.[1]||cleanHtml.replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi,'');
 const headings=[...body.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)];
 const wanted=titleKey(model),stack=[];
 let matchedHeading=false,quoteOutside=false,joinedCells=false;
 for(const [i,heading] of headings.entries()){
  const level=Number(heading[1]),title=headingText(heading[2]);
  while(stack.length&&stack.at(-1).level>=level)stack.pop();
  const parent=stack.at(-1);
  const ignored=parent?.ignored||ignoredHeading.test(title);
  const local=body.slice(heading.index+heading[0].length,headings[i+1]?.index);
  const names=[title,manualTitle(title)].map(titleKey);
  const maker=sectionManufacturer(local);
  const matches=!ignored&&([title,manualTitle(title)].some(name=>sameModelSpelling(name,model)||maker&&sameModelSpelling(maker+' '+name,model))||names.some(name=>name===wanted||(maker&&maker+' '+name===wanted)));
  const anchor=matches?title:!ignored&&technicalHeading.test(title)?parent?.anchor:null;
  matchedHeading||=matches;stack.push({level,anchor,ignored});
  // Never assemble a quotation across separate paragraphs, list entries or cells.
  for(const table of local.matchAll(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi)){
   const cells=Array.from(table[0].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi),cell=>visible(cell[2]));
   if(cells.length>1&&quotePosition(cells.join(' '),quote)>=0&&!cells.some(c=>quotePosition(c,quote)>=0))joinedCells=true;
  }
  for(const block of local.split(/<\/(?:p|li|td|th|tr|div|section|pre)>|<br\s*\/?>/gi)){
   const passage=visible(block),pos=quotePosition(passage,quote);
   if(pos<0)continue;
   if(anchor)return {anchor,passage:passage.slice(Math.max(0,pos-160),pos+quote.length+160)};
   quoteOutside=true;
  }
 }
 return {inOtherSection:matchedHeading&&quoteOutside,joinedCells};
}

const transientCodes=new Set(['ECONNRESET','ETIMEDOUT','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET']);
function transientDownload(error){
 return error?.name==='TimeoutError'||transientCodes.has(error?.code)||transientCodes.has(error?.cause?.code)||
  [408,502,503,504].includes(error?.status);
}

export async function verifyIntakeInterfaceSource(part,observedUrls,options={}){
 let resource,downloadError;
 // One retry of the document transfer can avoid repeating the entire model/search stage.
 // A semantic mismatch or a parser failure has no transport error to retry.
 const verify=timeoutMs=>verifyPartSelectionSource(part,observedUrls,{signal:options.signal,timeoutMs,fetchSource:async(url,settings)=>{
  const fetchDocument=options.fetchSource??(await import('./source-files.mjs')).sourceFetch;
  try{resource=await fetchDocument(url,settings);return resource;}
  catch(error){downloadError=settings.signal.aborted?settings.signal.reason:error;throw error;}
 }});
 let receipt=await verify(15000);
 if(receipt.reason==='source-unreadable'&&transientDownload(downloadError)){
  options.signal?.throwIfAborted();
  // Larger PDFs can stream for several minutes. The caller's stage deadline still applies.
  const pdf=/\.pdf$/i.test(new URL(part.sourceUrl).pathname);
  receipt=await verify(pdf?360000:45000);
 }
 options.signal?.throwIfAborted();
 if(!resource?.bytes?.length||!['source-matched','model-unconfirmed','quote-unconfirmed'].includes(receipt.reason))return receipt;
 const pdf=resource.bytes.subarray(0,5).toString()==='%PDF-';
 const quote=pdf?part.interfaceQuote.replace(/\s+/gu,' ').trim():clean(part.interfaceQuote);
 let match,matchReason;
 if(pdf){
  if(receipt.status==='verified')return receipt;
  match=await findIntakePdfInterface(resource.bytes,part.model,quote,options.signal);
 }else{
  const html=decodeDocumentHtml(resource);
  if(!/<(?:html|main|article|h[1-6])\b/i.test(html))return receipt;
  match=findSection(html,part.model,quote);
  if(match.joinedCells)return {status:'unverified',reason:'quote-spans-table-cells'};

  if(!match.anchor&&!match.inOtherSection&&receipt.status!=='verified'){
   const scoped=findScopedCode(html,part);
   if(scoped){match=scoped;matchReason='scoped-guide-code-matched';}
   else{
    const table=findTableInterface(html,part.model,quote,{manufacturer:part.manufacturer});
    if(table){match=table;matchReason='product-table-column-matched';}
   }
  }
  if(!match.anchor&&(match.inOtherSection||receipt.status!=='verified')&&options.assessIdentity){
   const anchor=directGuideEvidence(html,part.model,quote);
   if(anchor){
    const publisher=readPublisher(resource,{model:part.model,sourceDescription:anchor.scope.context},part.sourceUrl,part.manufacturer||'');
    const sourceSha256=createHash('sha256').update(resource.bytes).digest('hex');
    if(!isRetailConflict(publisher)){
     const judgment=await options.assessIdentity({mode:'document-scope',exactModel:part.model,declaredMaker:part.manufacturer||'',
      interfaceKind:part.interfaceKind,requiredInterface:part.requiredInterface||'',interfaceDescription:part.interfaceDescription||'',
      sourceUrl:part.sourceUrl,sourceSha256,publisher,...anchor});
     if(judgment?.decision==='applies'&&judgment.scope?.trim()&&judgment.manufacturer?.trim()&&!isRetailConflict({...publisher,declaredMaker:judgment.manufacturer})){
      return {status:'verified',reason:'document-scope-reviewed',model:part.model,sourceUrl:part.sourceUrl,sourceSha256,
       sourceTitle:anchor.technical.heading,interfaceQuote:part.interfaceQuote,quoteContext:anchor.technical.context,
       sourceDescription:anchor.scope.context+' / '+anchor.technical.context,scopeReview:{sourceSha256,sourceUrl:part.sourceUrl,model:part.model,
        location:anchor.technical.location,scopeLocation:anchor.scope.location,printedScope:anchor.scope.context,...(anchor.scope.documentTitle?{documentTitle:anchor.scope.documentTitle}:{}),scope:judgment.scope,manufacturer:judgment.manufacturer}};
     }
     return {status:'unverified',reason:judgment?.decision==='conflict'?'document-scope-conflict':'document-scope-unconfirmed'};
    }
   }
  }
  if(match.inOtherSection)return {status:'unverified',reason:'quote-outside-component-section'};
 }
 if(!match?.anchor||receipt.status==='verified')return receipt;
 const source=new URL(part.sourceUrl);source.hash='';
 return {status:'verified',reason:matchReason||(pdf?'component-pdf-layout-matched':'component-section-matched'),model:part.model,sourceUrl:source.href,
  ...(resource.url&&resource.url!==source.href?{retrievedUrl:resource.url}:{}),
  sourceSha256:createHash('sha256').update(resource.bytes).digest('hex'),sourceTitle:match.anchor,
  sourceDescription:[match.statement,match.columnHeader,match.rowLabel,match.passage].filter(Boolean).join('\n'),
  interfaceQuote:matchReason?part.interfaceQuote:quote,quoteContext:match.passage,
  ...(match.location?{location:match.location,...(match.section?{section:match.section}:{}),...(match.scope?{scope:match.scope}:{}),
   ...(match.columnHeader?{columnHeader:match.columnHeader,rowLabel:match.rowLabel,columnStart:match.columnStart,columnEnd:match.columnEnd}:{})}:{})};
}

// A recovered native search may have URLs but no final answer. Short excerpts
// let the model extract a candidate offline; the exact model and quote are still verified below.
export async function intakeDocumentExcerpt(resource,signal){
 if(!resource?.bytes?.length)return '';
 let text;
 if(resource.bytes.subarray(0,5).toString()==='%PDF-'){
  const {readPartPdfText}=await import('./factory-interfaces.mjs');
  text=await readPartPdfText(resource.bytes,signal);
 }else{
  const raw=decodeDocumentHtml(resource);
  if(raw.slice(0,1024).includes('\0'))return '';
  text=visible(raw.replace(/<(script|style|nav)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' '));
 }
 return clean(text).slice(0,10000);
}
