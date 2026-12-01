import {decodeDocumentHtml} from './model-spelling.mjs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sourceFetch} from './source-files.mjs';
import {documentedPartIdentity,documentedSelectionIdentity} from './documented-part-identity.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const compact=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const attr=(tag,key)=>(tag.match(new RegExp('\\b'+key+'=["\\\']([^"\\\']*)["\\\']','i'))||[])[1]||'';
const has=(text,key)=>!!key&&(' '+compact(text)+' ').includes(' '+compact(key)+' ');
function productBlocks(value){if(!value||typeof value!=='object')return [];return [...([value['@type']].flat().some(t=>String(t).toLowerCase()==='product')?[value]:[]),...Object.values(value).filter(x=>x&&typeof x==='object').flatMap(productBlocks)];}
function picture(x){return typeof x==='string'?x:Array.isArray(x)?picture(x[0]):x?.contentUrl||x?.url||'';}
function urlAt(value,base){try{const u=new URL(value,base);return value&&['http:','https:'].includes(u.protocol)?u.href:'';}catch{return '';}}
function visibleOrderCodes(html,productName){
 const text=s=>s.replace(/<[^>]*>/g,' ').replace(/&nbsp;/gi,' ').replace(/\s+/g,' ').trim();
 const clean=html.replace(/<(script|style|aside|nav|header|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
 const main=/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(clean)?.[1]||clean;
 const headings=[...main.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
 if(headings.length!==1||compact(text(headings[0][1]))!==compact(productName))return [];
 const section=main.slice(headings[0].index+headings[0][0].length).split(/<h[2-5]\b[^>]*>\s*(?:related|recommended|you may also|相关|推荐)|<section\b[^>]*(?:related-products|recommendations)/i)[0];
 const fields=new Map();
 function field(k,v){
  const key=compact(text(k)),value=text(v);
  if(!/^(?:sku|mpn|manufacturer s? ?part (?:number|no)|manufacturer part (?:number|no)|订货号|产品型号|型番)$/.test(key)||
     !/^[\p{L}\d][\p{L}\d._/+–-]{0,69}$/u.test(value))return;
  if(!fields.has(key))fields.set(key,new Set());
  fields.get(key).add(value);
 }
 for(const dt of section.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi))field(dt[1],dt[2]);
 for(const row of section.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
  const cells=[...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)];
  if(cells.length===2)field(cells[0][1],cells[1][1]);
 }
 return [...fields.values()].flatMap(values=>values.size===1?[...values]:[]);
}
// Supplement a short product record only with headed technical text on a
// single-product page. Repeated mobile/desktop headings can be identical.
export function selectionPageContent(html){
 const clean=html.replace(/<!--[\s\S]*?-->|<(script|style|nav|aside|header|footer|form|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
 const main=/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(clean)?.[1]||clean;
 const headings=[...main.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)];
 const visible=s=>s.replace(/<[^>]+>/g,' ').replace(/&nbsp;/gi,' ').replace(/\s+/g,' ').trim();
 const h1=headings.filter(h=>h[1]==='1');
 const names=[...new Set(h1.map(h=>visible(h[2])))];
 const codes=new Set();
 for(const heading of h1){
  const tail=main.slice(heading.index+heading[0].length).split(/<h[1-6]\b|<section\b/i,1)[0];
  for(const field of visible(tail).slice(0,480).matchAll(/\b(?:Product ID|SKU|MPN)\s*[:：#]\s*([a-z0-9][a-z0-9._/+–-]*)/gi))codes.add(field[1]);
 }
 const technical=[];
 const related=/<(?:section|div|aside)\b[^>]*(?:related-products|recommended-products|product-recommendations)|<h[1-6]\b[^>]*>\s*(?:related products|recommend(?:ed|ations)|you may also|may we also suggest|类似商品|相关推荐)/i.exec(main);
 const body=main.slice(h1[0]?.index||0,related?.index);
 for(const [i,heading] of headings.entries()){
  if(heading.index<(h1[0]?.index||0)||related&&heading.index>=related.index)continue;
  if(!/^(?:(?:product|technical) )?(?:description|specifications?|details)$|^(?:功能描述|产品描述|技术参数|技术规格)$/i.test(visible(heading[2])))continue;
  const section=main.slice(heading.index+heading[0].length,headings[i+1]?.index).split(/<\/(?:section|article|main)>|<(?:section|div)\b[^>]*(?:related-products|recommendations)/i,1)[0];
  technical.push(section);
 }
 return {names,codes:[...codes],technical,body,ambiguous:new Set(names.map(compact)).size>1};
}
// Match the selected product, not a code found in navigation, a related-product list or a variant table.
export function inspectProductDocument(resource={},model,{withDescription=false,orderIdentity,selection,selectionPage}={}){
 const {bytes,url}=resource;if(!bytes?.length)return {status:'unverified',reason:'empty'};
 const html=decodeDocumentHtml(resource);const sourceSha256=sha(bytes),meta=[...html.matchAll(/<meta\b[^>]*>/gi)].map(m=>m[0]);
 const tag=key=>attr(meta.find(m=>[attr(m,'property'),attr(m,'name')].includes(key))||'','content');
 const headings=[...html.matchAll(/<(title|h1)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(m=>m[2].replace(/<[^>]+>/g,' ')).concat(tag('og:title')).filter(Boolean);
 const products=[];for(const [,data] of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){try{products.push(...productBlocks(JSON.parse(data)));}catch{}}
 const identity=p=>{
  const brand=typeof p.brand==='string'?p.brand:p.brand?.name;
  const sameHeading=!familyPage&&selectionPage&&!selectionPage.ambiguous&&selectionPage.names.length&&selectionPage.names.every(h=>compact(h)===compact(p.name));
  const printed=sameHeading?selectionPage.codes:[];
  if(selectionPage&&(!familyPage&&selectionPage.names.length&&!sameHeading||printed.length>1||
    printed.length&&p.sku!=null&&!printed.some(c=>compact(c)===compact(p.sku)||compact(c)===compact(p.mpn))))return null;
  const codes=[p.mpn,p.sku,...printed,...(!familyPage?visibleOrderCodes(html,p.name):[])].filter(x=>typeof x==='string'||Number.isInteger(x));
  // A distributor SKU can be different from the manufacturer's number. A complete model name
  // in the product's own title is also evidence; a numeric fragment on its own isn't.
  const maker=typeof p.manufacturer==='string'?p.manufacturer:p.manufacturer?.name;
  const fields={codes,names:[p.name],manufacturers:[brand,maker]};
  return selectionPage?documentedSelectionIdentity(model,fields,selection):documentedPartIdentity(model,fields,orderIdentity,selection);
 };
 const family=/\b(?:series|choose (?:a |your )?(?:model|variant)|product family|product group)\b|选择(?:具体)?型号|产品系列/i;
 const familyPage=products.length>1||headings.some(h=>family.test(h))||/"@type"\s*:\s*"ProductGroup"/i.test(html);
 const samePage=v=>{try{return !!v&&new URL(v,url).href===new URL(url).href;}catch{return false;}};
 const ownsPage=p=>[p.url,...[p.offers||[]].flat().map(o=>o?.url)].some(samePage);
 const selected=familyPage?products.filter(ownsPage):products;
 const record=selected.length===1?identity(selected[0]):null;
 const sole=record?selected[0]:null;
 const heading=!products.length&&!familyPage&&headings.find(h=>has(h,model));
 const matched=Boolean(sole||heading);
 return {status:matched?'matched':familyPage?'family':'unverified',reason:matched?sole?'product-identity':'product-heading':'no-single-variant',sourceSha256,url,evidence:matched?String(sole?.name||sole?.mpn||heading).slice(0,200):'',imageUrl:matched?urlAt(picture(sole?.image)||(!familyPage&&tag('og:image')),url):'',
  ...(record?{documentIdentity:record}:{}),
  ...(withDescription?{hasProduct:products.length>0||familyPage,description:matched?[sole?.name||heading,sole?.description,(!familyPage&&tag('og:description')),...(sole&&!familyPage&&selectionPage?.names.length?selectionPage.technical:[])].filter(v=>typeof v==='string').join(' '):''}:{})};
}
function imageType(b){if(b.length>=24&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return'image/png';if(b.length>10&&b[0]===255&&b[1]===216&&b[2]===255)return'image/jpeg';if(b.length>16&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return'image/webp';return '';}
async function pdfCover(bytes,signal){
 const dir=await mkdtemp(join(tmpdir(),'formbench-drawing-'));
 try{await writeFile(join(dir,'drawing.pdf'),bytes);await promisify(execFile)('pdftoppm',['-f','1','-l','1','-singlefile','-scale-to','1200','-png',join(dir,'drawing.pdf'),join(dir,'page')],{timeout:12000,signal,maxBuffer:100000});return await readFile(join(dir,'page.png'));}
 finally{await rm(dir,{recursive:true,force:true});}
}
export async function loadPartVisual(record,signal,fetchSource=sourceFetch){
 const refs=[record.visualUrl,record.productIdentityCheck?.status==='matched'&&record.productIdentityCheck.imageUrl,record.sourceUrl&&/\.pdf(?:$|[?#])/i.test(record.sourceUrl)&&record.sourceUrl].filter(Boolean);
 for(const url of new Set(refs)){try{const r=await fetchSource(url,{signal,limit:5*1024*1024});let b=Buffer.from(r.bytes);let extra={};if(b.subarray(0,5).toString()==='%PDF-'){extra={sourceSha256:sha(b),page:1};b=await pdfCover(b,signal);}const type=imageType(b);if(type)return {meta:{url:r.url||url,mime:type,sha256:sha(b),...extra},content:`data:${type};base64,${b.toString('base64')}`};}catch(e){if(signal?.aborted)throw e;}}
 return null;
}
export function withVisualInput(text,visual){return visual?[{role:'user',content:[{type:'input_text',text},{type:'input_image',image_url:visual.content,detail:'auto'}]}]:text;}
