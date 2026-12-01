import {readableDocumentBytes} from './technical-document.mjs';
import {decodeDocumentHtml,modelMention,sameModelSpelling} from './model-spelling.mjs';
import {quotePosition} from './part-selection-source.mjs';

const clean=s=>String(s??'').normalize('NFKC').replace(/\s+/gu,' ').trim();
const plain=html=>clean(html.replace(/<[^>]*>/g,' ').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(_,entity)=>{
 const n=/^#x/i.test(entity)?parseInt(entity.slice(2),16):entity.startsWith('#')?Number(entity.slice(1)):null;
 if(n!==null)return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';
 return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '})[entity.toLowerCase()];
}));
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

function identityFilter(exact,base){
 // Datasheets often separate two complete model names with a slash. Do not
 // split an order code containing a slash, or expand abbreviated suffixes.
 const familyText=value=>value.replace(/([a-z][\w.+-]*)\/(?=([a-z][\w.+-]*))/gi,(match,left,right)=>
  /\d/u.test(left)&&/\d/u.test(right)&&left.match(/^[a-z]+/i)[0].toLowerCase()===right.match(/^[a-z]+/i)[0].toLowerCase()&&
  ![exact,base].some(model=>model.toLowerCase().includes((left+'/'+right).toLowerCase()))?left+' / ':match);
 const whole=s=>{
  const pattern=new RegExp('(?<![a-z0-9._+/-])'+escape(clean(s))+'(?![a-z0-9]|[._+/-][a-z0-9])','iu');
  return {test:value=>pattern.test(familyText(value))||modelMention(familyText(value),s)};
 };
 const hasExact=whole(exact),hasBase=whole(base);
 const modelCodes=s=>s.toLowerCase().match(/[a-z][a-z0-9]*(?:[-_./+][a-z0-9]+)*/g)?.filter(v=>/\d/.test(v))||[];
 const known=new Set(modelCodes(base+' '+exact));
 const families=new Set([...known].map(v=>v.match(/^[a-z]+/)[0]));
 const sibling=s=>modelCodes(s).some(code=>![...known].some(k=>sameModelSpelling(k,code))&&families.has(code.match(/^[a-z]+/)[0]));
 // Even a differently named device subsection terminates its parent's scope.
 // A board code printed by itself or at the start of a short heading is a
 // stronger boundary than a channel or pin number inside a sentence.
 const otherHeading=s=>{
  const codes=modelCodes(s);
  if(hasExact.test(s)||hasBase.test(s))return false;
  return sibling(s)||codes.some(code=>!known.has(code)&&
   (/[_.-]/u.test(code)||/^[a-z]{2,}\d{2,}/u.test(code))&&!/^rs-?\d{3}$/iu.test(code)&&
   (s.toLowerCase().startsWith(code)||s.trim().split(/\s+/u).length<=5));
 };
 return {hasExact,hasBase,sibling,otherHeading};
}

function select(block,headings,options){
 const {quote,purpose,filter}=options;
 const at=quotePosition(block.value,quote);
 if(at<0)return null;
 const scope=headings.join(' / '),labels=[scope,block.caption,...(block.headers||[])].filter(Boolean).join(' ');
 // A family header cannot make the quote in a neighboring ordering row apply.
 const targetInQuote=filter.hasExact.test(quote)||filter.hasBase.test(quote);
 if(headings.some(filter.otherHeading)||filter.otherHeading(block.caption||''))return null;
 // Multiple models in a prose quote can express a common rule. Its scope is
 // decided during review. An adjacent SKU row or a quote only about the other
 // model cannot borrow a family heading to get into that review.
 if(filter.sibling(block.value)&&(block.row||purpose==='mapping'||!targetInQuote))return null;
 const subject=filter.hasBase.test(block.value)||filter.hasBase.test(labels);
 const ordered=filter.hasExact.test(block.value)||filter.hasExact.test(labels);
 if(purpose==='mapping'){
  if(!subject||!ordered)return null;
  if(block.row?!filter.hasExact.test(quote):!(filter.hasExact.test(quote)||filter.hasExact.test(scope)))return null;
 }else if(!subject&&!ordered)return null;
 const nearby=block.value.slice(Math.max(0,at-240),at+quote.length+240);
 return {location:block.location,heading:scope.slice(-420),text:quote,context:nearby,
  ...(block.headers?.length?{headers:block.headers.map(s=>s.slice(0,120)).slice(0,20)}:{}),
  ...(block.caption?{caption:block.caption.slice(0,240)}:{})};
}

function htmlAnchors(html,options){
 const content=html.replace(/<!--[\s\S]*?-->/g,'').replace(/<(script|style|nav|aside|footer|form|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
 const publisherClues=[...content.matchAll(/<(header|address)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)]
  .slice(0,2).map(m=>plain(m[2]).slice(0,200)).filter(Boolean);
 const body=/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(content)?.[1]||content;
 const anchors=[],levels=[];
 let table=0,paragraph=0,last=0;
 const add=block=>{
  const anchor=select(block,levels.map(l=>l.text),options);
  if(anchor)anchors.push({...anchor,publisherClues});
 };
 function prose(segment){
  for(const part of segment.split(/<\/?(?:p|li|div|td|th|section|article|header|main|br|pre|dt|dd|blockquote|table|tr)\b[^>]*>/gi)){
   const value=plain(part);if(value)add({value,location:'HTML block '+(++paragraph)});
  }
 }
 for(const m of body.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>|<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi)){
  prose(body.slice(last,m.index));last=m.index+m[0].length;
  if(m[1]){
   const level=Number(m[1]);
   while(levels.length&&levels.at(-1).level>=level)levels.pop();
   levels.push({level,text:plain(m[2])});continue;
  }
  table++;
  const caption=plain(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i.exec(m[3])?.[1]||'');
  let headers=[],row=0;
  for(const tr of m[3].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)){
   row++;
   const cells=[...tr[1].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)];
   if(!cells.length)continue;
   const fields=cells.map(c=>plain(c[2]));
   if(cells.every(c=>c[1].toLowerCase()==='th')){headers=fields;continue;}
   add({value:fields.join(' '),headers,caption,row:true,location:'HTML table '+table+' row '+row});
  }
 }
 prose(body.slice(last));
 return anchors;
}

function pdfAnchors(text,options){
 const anchors=[],pages=text.split('\f'),{filter}=options;
 const publisherClues=pages[0].split(/\r?\n/).slice(0,24)
  .filter(s=>/©|copyright|\b(?:corp(?:oration)?|ltd|inc|gmbh|technologies|instruments|electronics|publisher)\b|版权所有|株式会社/i.test(s))
  .slice(0,3).map(s=>clean(s).slice(0,180));
 for(const [pageIndex,page] of pages.entries()){
  const lines=page.split(/\r?\n/),columns=line=>line.trim().split(/\s{2,}/u);
  let heading='';
  for(let i=0;i<lines.length;i++){
   const line=clean(lines[i]);if(!line)continue;
   const cells=columns(lines[i]),row=cells.length>1;
   const citesSubject=filter.hasBase.test(line)||filter.hasExact.test(line);
   const foreign=filter.otherHeading(line);
   if(!row&&line.length<=110&&(citesSubject||foreign)&&!/[.!?;。；：]$/u.test(line)&&
     (i<8||!clean(lines[i-1])||foreign||line===options.base||line===options.exact)&&!/[.!?。]\s+\S/.test(line))heading=line;
   let headers=[];
   if(row){
    // The nearest preceding rows with codes are data, never column headers.
    for(let h=i-1;h>=Math.max(0,i-18);h--){
     const labels=columns(lines[h]);
     if(labels.length!==cells.length)break;
     if(labels.every(s=>s.trim()&&!/\d/.test(s))){headers=labels;break;}
    }
   }
   for(let end=i,value=line;end<Math.min(lines.length,i+4);end++){
    if(end>i){
     const next=lines[end],indent=s=>s.length-s.trimStart().length;
     if(row||!next.trim()||columns(next).length>1||Math.abs(indent(next)-indent(lines[i]))>2||
       /[.;:!?。；：！？]$/u.test(value)||!/^\p{Ll}/u.test(next.trim()))break;
     value+=' '+clean(next);
    }
    const location='PDF page '+(pageIndex+1)+' line '+(i+1)+(end>i?'–'+(end+1):'');
    if(end>i&&quotePosition(value,options.quote)>=line.length)continue;
    const anchor=select({value,location,row,headers},heading?[heading]:[],options);
    if(anchor){anchors.push({...anchor,publisherClues});break;}
   }
  }
 }
 return anchors;
}

// Return a single independently located passage. A semantic reviewer gets its
// scoped surroundings; this function never infers compatibility from a model name.
export async function identityAnchor(resource,{quote,exactModel,baseModel,purpose},signal){
 signal?.throwIfAborted();
 const text=clean(quote);
 if(text.length<8||text.length>240||!clean(exactModel)||!clean(baseModel)||!['mapping','scope','technical'].includes(purpose))return null;
 const bytes=resource?.bytes;
 if(!readableDocumentBytes(bytes))return null;
 const options={quote:text,purpose,base:clean(baseModel),exact:clean(exactModel),filter:identityFilter(exactModel,baseModel)};
 let found;
 if(bytes.subarray(0,5).toString()==='%PDF-'){
  try{
   const {readPartPdfText}=await import('./factory-interfaces.mjs');
   found=pdfAnchors(await readPartPdfText(bytes,signal),options);
  }catch{signal?.throwIfAborted();return null;}
 }else{
  const html=decodeDocumentHtml(resource);
  if(!/<(?:html|main|article|table|h[1-6])\b/i.test(html))return null;
  found=htmlAnchors(html,options);
 }
 return found.length===1?found[0]:null;
}

// A guide can put the product in its title or opening scope sentence and the interface in a named tutorial below it.
// Locate both passages in one article *before* asking a reviewer. Never combine neighboring product rows or code snippets.
export function directGuideEvidence(html,model,quote){
 const scrubbed=html.replace(/<!--[\s\S]*?-->/gu,'').replace(/<(script|style|nav|aside|footer|form|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
 const doc=/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i.exec(scrubbed)?.[1]||/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(scrubbed)?.[1]||scrubbed;
 const heads=[...doc.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)];
 if(heads.filter(h=>h[1]==='1').length!==1)return null;
 const filter=identityFilter(model,model),stack=[],found=[];
 const h1=heads.find(h=>h[1]==='1'),primaryTitle=plain(h1[2]);
 const primaryScope=modelMention(primaryTitle,model)?{context:primaryTitle,location:'HTML article title'}:null;
 let intro=primaryScope;
 const banned=/^(?:related\b|recommended\b|see also\b|you may also\b|相关|推荐)/iu;
 const blocks=s=>s.replace(/<(table|pre)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').split(/<\/?(?:p|li|div|section|header|main|br|blockquote|figure|article)\b[^>]*>/gi).map(fragment=>plain(fragment.replace(/<\/?(?:a|b|i|em|strong|code|span|sup|sub)\b[^>]*>/gi,''))).filter(Boolean);
 for(const [i,h] of heads.entries()){
  const level=Number(h[1]),title=plain(h[2]).replace(/[\u200b#¶]+$/gu,'').trim();
  while(stack.length&&stack.at(-1).level>=level)stack.pop();
  const local=blocks(doc.slice(h.index+h[0].length,heads[i+1]?.index));
  if(level===1){
   if(modelMention(title,model)){
    // Many vendor guides place a model list above the tutorial and describe the common function in ordinary prose.
    // Supply the labels (not adjacent cells' specifications) and introduction to the adjudicator.
    const opening=doc.slice(h.index+h[0].length,heads[i+1]?.index),labels=[...opening.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th\s*>/gi)].map(m=>plain(m[1])).filter(t=>t&&t.length<=150);
    const paragraphs=[...opening.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)].map(m=>plain(m[1])).filter(t=>t.length>=40&&t.length<=1500).slice(0,2);
    intro={context:[title,...(labels.some(t=>modelMention(t,model))?[labels.slice(0,8).join(' | ')]:[]),...paragraphs].join('\n').slice(0,1900),location:'HTML article title and introduction'};
   }
   else{const line=local.find(p=>p.length<=900&&!banned.test(p)&&modelMention(p,model));if(line)intro={context:line,location:'HTML article introduction'};}
  }
  stack.push({level,title,blocked:!!stack.at(-1)?.blocked||banned.test(title)||(level>1&&filter.otherHeading(title))});
  if(!intro||stack.at(-1).blocked)continue;
  // In some single-product layouts, the specification precedes the sole product heading.
  if(h.index<h1.index&&!(primaryScope&&stack.length===1&&/^(?:(?:technical|product) )?(?:features?|specifications?|details)$/iu.test(title)))continue;
  for(const [n,p] of local.entries()){
   const at=quotePosition(p,quote);if(at<0)continue;
   // A mention of a chip family in ordinary prose is not itself an excluded SKU.
   // Keep the whole paragraph for the reviewer; foreign device headings and table rows are still excluded.
   found.push({scope:intro,technical:{text:quote,location:`HTML heading ${i+1}, block ${n+1}`,heading:stack.map(l=>l.title).join(' / ').slice(-500),context:p.slice(Math.max(0,at-200),at+quote.length+200)}});
  }
 }
 if(found.length!==1)return null;
 // Editorial page titles sometimes state the edition coverage omitted in the article heading.
 // They supplement a located model and passage; they cannot create either anchor.
 const head=scrubbed.slice(0,65536).split(/<\/head\s*>|<(?:body|main|article|h1|svg)\b/i,1)[0];
 const documentTitle=plain(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1]||'').slice(0,260);
 return documentTitle?{...found[0],scope:{...found[0].scope,documentTitle}}:found[0];
}
