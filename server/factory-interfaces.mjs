import {readTechnicalDocument} from './technical-document.mjs';
import {decodeDocumentHtml} from './model-spelling.mjs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {factoryKinds,partIdentity} from '../part-records.js';
import {inspectProductDocument,selectionPageContent} from './part-visual-reference.mjs';
import {documentedPartIdentity,documentedSelectionIdentity} from './documented-part-identity.mjs';

const urlKey=v=>{try{const u=new URL(v);u.hash='';return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}};
const plain=x=>String(x||'').normalize('NFKC').replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|#160);/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;|&#34;/gi,'"').replace(/&apos;|&#39;/gi,"'").replace(/\s+/g,' ').trim();
const cues={touch:/touch|触摸|触控|タッチ/i,button:/button|push.?switch|按键|按钮|ボタン/i,display:/screen|display|lcd|oled|tft|e.ink|屏|显示|ディスプレイ/i,
clock:/real[ -]?time clock|\brtc\b|实时时钟|リアルタイムクロック/i,light:/\bled\b|indicator|指示灯|发光二极管/i,sound:/speaker|buzzer|扬声器|蜂鸣器|喇叭|スピーカー/i,
microphone:/\bmicrophones?\b|麦克风|话筒|マイク/i,
wifi:/\bwi[\s‐‑–-]?fi\b|\bWLAN\b|802\.11[a-z0-9]|无线局域网/i};
const unsupported=/\b(?:not included|not equipped|optional|sold separately|external accessory|without|no (?:built.in |onboard )?(?:touch|button|lcd|display|screen|rtc|speaker|buzzer|light))\b|选配|另购|未配备|不含|不带|无触控|不支持/i;
const listedCode=/(?:\b(?:SKU|MPN|manufacturer(?:['’]s)? part (?:number|no\.?)|order(?:ing)? (?:code|no\.?))\b|订货号|货号|品番|型番)\s*[:：#]?\s*([a-z0-9][a-z0-9._/+–-]*\d[a-z0-9._/+–-]*|\d+)/gi;
const installed=/(?:\bbuilt[- ]in\b|\bon[- ]?board\b|\bintegrated\b|\bequipped with\b|\b(?:device|unit|board|controller|instrument|module)\s+(?:features|includes|is fitted with)\b|内置|板载|搭载|標準搭載)/i;
const peripheral=/\b(?:external|optional|connector|socket|header|accessory|no|not|without|supports?|compatible|can connect)\b|外接|外部|接口|插座|可选|选配|不支持/i;
const specific={...cues,touch:/touch[\s-]*(screen|panel|sensor)|触控屏|触摸屏|タッチパネル/i,display:/display|touch[\s-]*screen|lcd|oled|tft|液晶屏|显示屏|触摸屏|ディスプレイ/i,
 clock:/real[ -]?time clock|\bRTC\s+(?:chip|module|circuit|with)|实时时钟|リアルタイムクロック/i};
function installedQuote(passages,kind){
 for(const passage of passages){
  if(passage.length<8||passage.length>240||peripheral.test(passage)||unsupported.test(passage))continue;
  if(kind==='microphone'&&/\b(?:jack|amplifier|adapter|interface|preamp|port|provision for|no|none)\b|插孔|未装|无麦克风/i.test(passage))continue;
  const marker=passage.search(installed),feature=passage.search(specific[kind]);
  if(marker>=0&&feature>=marker&&feature-marker<75)return passage;
 }
 return '';
}

// A selected kit can have a separate ordering page and a shared technical manual.
// Reuse passages the independent reader actually cited for the current configuration.
export function selectedFactoryInterfaces(part,selection){
 const evidence=selection?.moduleEvidence,key=partIdentity(part);
 if(!key||evidence?.review?.verdict!=='accept'||part.placement!=='mounted'||!['purchase','included'].includes(part.kind))return [];
 const cores=selection.modulePlan?.coreParts?.filter(c=>c.use==='documented-module'&&partIdentity(selection.parts[c.partIndex])===key)||[];
 if(cores.length!==1)return [];
 const core=cores[0],selected=selection.parts[core.partIndex],id=selected.selectedIdentity;
 const matches=other=>other?.orderCode===id.orderCode&&(other.revision||'')===(id.revision||'')&&other.manufacturer===id.manufacturer;
 if(!id?.orderCode||!id.manufacturer||selected.placement!==part.placement||selected.kind!==part.kind||
    (part.selectedIdentity&&!matches(part.selectedIdentity)))return [];
 const found=new Map();
 for(const s of evidence.sources||[]){
  const reading=s.reading;
  if(s.partIndex!==core.partIndex||partIdentity(s)!==key||s.status!=='verified'||!matches(s.documentIdentity)||reading?.decision!=='supported')continue;
  const bound=row=>urlKey(row.sourceUrl)&&/^[a-f0-9]{64}$/.test(row.sourceSha256)&&
    reading.documents?.some(d=>d.url===row.sourceUrl&&d.sha256===row.sourceSha256);
  if(!bound(s)||!reading.identity?.some(row=>bound(row)&&row.sourceUrl===(core.orderSourceUrl||s.sourceUrl)))continue;
  const radio=evidence.review.wirelessChecks?.some(w=>w.medium==='wireless'&&w.boardPartIndex===s.partIndex&&w.sourceUrl===s.sourceUrl);
  for(const row of reading.physicalInterface||[]){
   const quote=row.text;
   if(!bound(row)||!quote||quote.length<8||quote.length>240||peripheral.test(quote)||unsupported.test(quote))continue;
   const mic=cues.microphone.test(core.projectWork)&&installedQuote([quote],'microphone');
   const wifi=radio&&row.sourceUrl===s.sourceUrl&&cues.wifi.test(quote)&&
     (installedQuote([quote],'wifi')||/\bconnects?\b|连接|联网/i.test(quote));
   for(const [kind,matched] of Object.entries({microphone:mic,wifi})){
    if(!matched||found.has(kind))continue;
    found.set(kind,{id:kind,kind,model:part.model,quote,sourceUrl:row.sourceUrl,sourceSha256:row.sourceSha256,
      documentIdentity:s.documentIdentity,origin:'selection-review'});
   }
  }
 }
 return [...found.values()];
}
function containsFeatureQuote(doc,quote){
 const key=plain(quote).toLowerCase();
 return doc.passages.some(s=>s.toLowerCase().includes(key)&&!unsupported.test(s)&&!/\b(?:no|not|without|optional|external accessory|connector for)\b/i.test(s));
}
const specLabel={touch:/^(?:(?:capacitive|resistive|integrated)\s+)*(?:touch[\s-]*screen|touch panel|触摸屏|触控面板)$/i,
 display:/^(?:(?:color|ips|tft|lcd|oled|integrated)\s+)*(?:screen|display|液晶屏|显示屏)$/i,
 clock:/^(?:(?:built[- ]in|onboard)\s+)?(?:rtc|real[ -]?time clock|实时时钟)$/i,
 button:/^(?:onboard |built-in |板载)(?:buttons?|按键)$/i,light:/^(?:onboard |built-in |板载)(?:led|indicator|指示灯)$/i,
 sound:/^(?:onboard |built-in |板载)?(?:speaker|buzzer|扬声器|蜂鸣器)$/i,
 wifi:/^(?:wi[\s‐‑–-]?fi(?:\s+(?:standard|protocol|radio))?|WLAN|无线局域网|wireless protocols?|无线协议)$/i};
const specHeading=/^(?:(?:(?:product|technical)\s+)?specifications?|specs|技术规格|规格参数|产品规格)$/i;
const modelLabel=/^(?:models?|model (?:numbers?|no\.?)|型号|产品型号)$/i;
// Many manufacturer sheets publish a model list and common properties as successive
// headings, then describe variant-specific bundle contents further down the page.
function headingModelSheet(html){
 const headings=[...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)];
 const sheets=[];
 for(let i=0;i<headings.length;i++){
  const header=headings[i],level=Number(header[1]);
  if(!specHeading.test(plain(header[2])))continue;
  const rows=[];
  for(let j=i+1;j<headings.length&&Number(headings[j][1])>level;j++){
   const field=headings[j];
   if(Number(field[1])!==level+1)continue;
   const value=plain(html.slice(field.index+field[0].length,headings[j+1]?.index??html.length));
   rows.push([plain(field[2]),value]);
  }
  if(rows.some(([label])=>modelLabel.test(label)))sheets.push(rows);
 }
 if(!sheets.length)return undefined;
 if(sheets.length!==1)return null;
 const rows=sheets[0],models=rows.filter(([k])=>modelLabel.test(k));
 if(models.length!==1)return null;
 const codes=models[0][1].split(/\s*[/,，、;；]\s*/u);
 if(codes.length>24||!codes.every(c=>c.length<=90&&/^(?=[\w.-]*\d)[\w.-]+$/u.test(c)))return null;
 return {codes,rows};
}
function technicalSpecifications(html,headingRows=[],sharedCodes=[]){
 const specs={};
 const rows=[...headingRows],conflicts=new Set();
 for(const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
  rows.push([...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(m=>plain(m[1])));
 }
 for(const cells of rows){
  if(cells.length!==2||!cells[1]||cells[1].length>130)continue;
  const [label,value]=cells;
  for(const [kind,pattern] of Object.entries(specLabel)){
   if(!pattern.test(label))continue;
   if(sharedCodes.length&&(sharedCodes.some(c=>value.toLowerCase().includes(c.toLowerCase()))||
      /\b(?:only|except|variant|optional|external|without|not|no)\b|仅限|除外|选配|不支持/i.test(value)))conflicts.add(kind);
   if(peripheral.test(value)||unsupported.test(value)||/^(?:0|n\/a|none|否|无|-+)$/i.test(value))continue;
   if(kind==='wifi'&&(!/802\.11|[2456](?:[.,]\d)?\s*GHz|built[- ]in|on[- ]?board|内置|板载/i.test(value)||
     /^(?:wireless|无线协议)/i.test(label)&&!cues.wifi.test(value)))continue;
   const quote=cells.join(' ');
   if(specs[kind]&&specs[kind]!==quote)conflicts.add(kind);
   else specs[kind]=quote;
  }
 }
 for(const kind of conflicts)delete specs[kind];
 return specs;
}
function pdfText(bytes,signal){
 return new Promise((resolve,reject)=>{const p=execFile('pdftotext',['-layout','-','-'],{signal,timeout:12000,maxBuffer:3*1024*1024},(err,out)=>err?reject(err):resolve(out));p.stdin.on('error',()=>{});p.stdin.end(bytes);});
}
// pdftotext -layout preserves the columns and line breaks of a product datasheet cover.
function pdfCoverIdentity(cover){
 const lines=cover.split(/\r?\n/),names=[],codes=[];
 for(const paragraph of cover.trim().split(/\n[ \t]*\n/u).slice(0,5)){
  const rows=paragraph.trim().split(/\r?\n/).map(row=>row.trim());
  if(rows.length>=2&&rows.length<=3&&rows.every(row=>row.length<=90&&!/[.!?;:]$/.test(row)&&!/[ \t]{2,}/u.test(row)))names.push(rows.join(' '));
 }
 for(let i=0;i<lines.length;i++){
  const cols=row=>row.trim().split(/(?: {2,}|\t+)/u);const headers=cols(lines[i]);
  const positions=headers.map((label,n)=>/^(?:SKU|MPN|Order Code|Part Number)$/i.test(label)?n:-1).filter(n=>n>=0);
  if(headers.length<2||positions.length!==1)continue;
  let j=i+1;while(j<lines.length&&!lines[j].trim())j++;
  for(;j<lines.length&&lines[j].trim();j++){
   const row=cols(lines[j]),code=row[positions[0]];
   if(row.length!==headers.length||!code||code.length>90||!/(?=^[\w.+/-]*\d)^[\w.+/-]+$/u.test(code))break;
   codes.push(code);
  }
 }
 return {names,codes};
}
async function documentFor(doc,model,proposal,selection,signal,{selectionEvidence=false}={}){
 const {bytes}=doc;if(!bytes?.length)return null;
 let body='',primary='',documentIdentity=null,specifications={},sheet;
 const makers=[],names=[],coverCodes=[];let productPage;
 try{makers.push(...new URL(doc.url).hostname.split('.').filter(s=>s.length>2&&!['www','docs','shop','com','net','org','cdn'].includes(s)));}catch{}
 if(bytes.subarray(0,5).toString()==='%PDF-'){
  body=await pdfText(bytes,signal);
  const pages=body.split('\f',3);primary=pages[0].slice(0,2400);
  const cover=pdfCoverIdentity(primary);coverCodes.push(...cover.codes);names.push(...cover.names);
  // The repeated page heading can substantiate a wrapped cover title immediately followed by prose.
  for(const page of pages.slice(1)){
   const header=plain(page.trimStart().split(/\r?\n/,1)[0]);
   if(header.length>=8&&header.length<=150&&plain(primary).includes(header))names.push(header);
  }
  names.push(...primary.split(/\r?\n/).map(plain).filter(Boolean).slice(0,6));
 }
 else {
  const html=decodeDocumentHtml(doc);
  productPage=selectionEvidence?selectionPageContent(html):undefined;
  const p=inspectProductDocument(doc,model,{withDescription:true,orderIdentity:proposal,selection,selectionPage:productPage});
  if(p.hasProduct){if(p.status!=='matched')return null;body=p.description;documentIdentity=p.documentIdentity;}
  else{
   if(productPage?.ambiguous||productPage?.codes.length>1)return null;
   const clean=html.replace(/<(script|style|nav|aside|footer|header)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
   body=productPage?.body??(/<(?:main|article)\b[^>]*>([\s\S]*?)<\/(?:main|article)\s*>/i.exec(clean)?.[1]||clean);
   const heading=/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(body);
   const title=/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(clean);
   if(heading)names.push(plain(heading[1]));
   if(title)names.push(plain(title[1]));
   primary=plain(heading?body.slice(heading.index):body).slice(0,1900);
   sheet=headingModelSheet(body);
   if(sheet===null)return null;
   const shared=sheet?.codes.length>1;
   specifications=technicalSpecifications(shared?'':body,sheet?.rows,shared?sheet.codes:[]);
  }
 }
 if(!documentIdentity){
  const codes=[...new Set([...coverCodes,...Array.from(plain(primary).matchAll(listedCode),m=>m[1].replace(/[.,]+$/,''))])];
  if(codes.length>1)return null;
  const byline=/(?:manufacturer|brand|制造商|品牌)\s*[:：]\s*([^<\n.;。]{1,90}?)(?=\s+(?:SKU|MPN|Model|Product|型号|订货号)\b|[<\n.;。]|$)/gi;
  const explicitManufacturers=[...primary.matchAll(byline)].map(m=>plain(m[1]));
  makers.push(...explicitManufacturers);
  if(sheet&&codes.length&&!sheet.codes.includes(codes[0]))return null;
  const pageCodes=productPage?.codes||[];
  if(codes.length&&pageCodes.length&&!pageCodes.includes(codes[0]))return null;
  const printedCodes=codes.length?codes:pageCodes.length?pageCodes:sheet?.codes||[];
  const fields={codes:printedCodes,names,manufacturers:makers,explicitManufacturers,requireCode:printedCodes.length>0};
  documentIdentity=selectionEvidence?documentedSelectionIdentity(model,fields,selection):documentedPartIdentity(model,fields,proposal,selection);
  if(!documentIdentity)return null;
  if(productPage?.technical.length)body=productPage.technical.join('\n');
 }
 const passages=sheet?.codes.length>1?[]:body.replace(/<\/(?:p|li|tr|h[1-6])>|<br\s*\/?>/gi,'\n').split(/\n/).flatMap(p=>plain(p).split(/(?<=[。！？!?])|(?<=\.)\s+(?=[A-Z])/u)).filter(Boolean);
 return {passages,specifications,documentIdentity,sha:createHash('sha256').update(bytes).digest('hex')};
}
// A search hit is a candidate. The exact model and quoted feature must appear
// in a document we can actually read. All endpoints of the installed product
// remain separate from these factory functions.
export async function verifyFactoryInterfaces(claims,record,fetchSource,signal,onCheck=()=>{}){
 if(!Array.isArray(claims)||record.identityStatus==='mismatch')return [];
 const seen=new Set(),pending=[];
 const urls=new Set((record.observedUrls||[]).map(urlKey).filter(Boolean));
 for(const c of claims.slice(0,12)){
  const u=urlKey(c?.sourceUrl),quote=typeof c?.quote==='string'?c.quote.trim():'';
  if(!u||!urls.has(u)||!factoryKinds.includes(c.kind)||typeof c.id!=='string'||!/^[a-z][a-z0-9_-]{0,39}$/.test(c.id)||seen.has(c.id)||quote.length<8||quote.length>240||!cues[c.kind].test(quote)||unsupported.test(quote))continue;
  seen.add(c.id);pending.push({id:c.id,kind:c.kind,quote,url:u,reason:'unreadable'});
 }
 for(const kind of record.requiredFactoryFunctions||[]){
  if(!factoryKinds.includes(kind)||pending.some(p=>p.kind===kind))continue;
  let id=kind,suffix=1;
  while(seen.has(id))id=kind+'_'+(++suffix);
  seen.add(id);pending.push({id,kind,quote:'',url:'',reason:'unreadable'});
 }
 if(!pending.length)return [];
 const tech=[...urls].filter(u=>/\b(?:docs|manual|datasheet|wiki)\b/i.test(new URL(u).hostname+' '+new URL(u).pathname)&&!/\.(?:zip|step|stp|stl)$/i.test(new URL(u).pathname));
 const candidates=[...new Set([...pending.map(p=>p.url),urlKey(record.sourceUrl),...tech,urlKey(record.productUrl)])].filter(u=>urls.has(u));
 for(const u of candidates.slice(0,6)){
  let doc;
  try{doc=await documentFor(await readTechnicalDocument(u,{signal,fetchSource,timeoutMs:35000}),record.model,record.proposedIdentity,record.selectedIdentity,signal);}
  catch{signal?.throwIfAborted();continue;}
  for(const p of pending){
   if(p.result)continue;
   if(!doc){if(p.reason==='unreadable')p.reason='model-unconfirmed';continue;}
   const literal=p.kind!=='microphone'&&p.quote&&containsFeatureQuote(doc,p.quote)&&
     (p.kind!=='wifi'||doc.specifications.wifi?.includes(p.quote)||installedQuote([p.quote],'wifi'));
   const statement=literal?p.quote:installedQuote(doc.passages,p.kind);
   const quote=statement||doc.specifications[p.kind];
   if(!quote){p.reason='quote-unconfirmed';continue;}
   p.result={id:p.id,kind:p.kind,model:record.model,quote,sourceUrl:u,sourceSha256:doc.sha,documentIdentity:doc.documentIdentity};
   p.reason=literal?'literal':statement?'document-statement':'document-specification';
  }
  if(pending.every(p=>p.result))break;
 }
 for(const p of pending)onCheck({id:p.id,kind:p.kind,status:p.result?'verified':'unverified',reason:p.reason,
  ...(!p.result&&p.quote?{unverifiedQuote:p.quote,observedUrl:p.url}:{})});
 return pending.flatMap(p=>p.result?[p.result]:[]);
}

export {documentFor as readPartEvidenceDocument,pdfText as readPartPdfText};
