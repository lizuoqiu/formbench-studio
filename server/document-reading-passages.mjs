import {parse} from 'parse5';
import {createHash} from 'node:crypto';
import {decodeDocumentHtml} from './model-spelling.mjs';
import {readPartPdfText} from './factory-interfaces.mjs';

const tidy=s=>String(s||'').replace(/\s+/gu,' ').trim();
const skip=new Set('script style noscript template nav footer form select svg canvas iframe'.split(' '));
const block=new Set('address article aside blockquote br dd div dl dt figcaption h1 h2 h3 h4 h5 h6 header li main p pre section table ul'.split(' '));
function extract(n){
 if(skip.has(n.tagName))return '';
 if(n.nodeName==='#text')return n.value;
 if(n.tagName==='br')return ' ';
 const body=(n.childNodes||[]).map(extract).join('');
 return block.has(n.tagName)?' '+body+' ':body;
}
function htmlLines(html){
 const lines=[];let pending='';
 const put=s=>{const t=tidy(s);if(t)lines.push(t);};
 function flush(){put(pending);pending='';}
 function visit(n){
  const t=n.tagName;
  if(skip.has(t)||n.nodeName==='#comment')return;
  if(n.nodeName==='#text'){pending+=n.value;return;}
  if(t==='head'){for(const c of n.childNodes||[])if(c.tagName==='title')put(extract(c));return;}
  if(t==='tr'){
   flush();put((n.childNodes||[]).filter(c=>['td','th'].includes(c.tagName)).map(c=>tidy(extract(c))).join(' | '));return;
  }
  if(block.has(t))flush();
  for(const child of n.childNodes||[])visit(child);
  if(block.has(t))flush();
 }
 visit(parse(html));flush();return lines;
}
function splitLine(line){
 const result=[];
 while(line.length>225){const p=line.lastIndexOf(' ',225),at=p>100?p:225;result.push(line.slice(0,at).trim());line=line.slice(at).trim();}
 if(line)result.push(line);return result;
}
// Addresses refer to positions in the retrieved document. Never pick a model
// or decide that its interface is absent by selecting the excerpt window.
export async function documentPassages(resource,prefix,claim,{signal,characterBudget=25000}={}){
 const bytes=resource.bytes,pdf=bytes.subarray(0,5).toString()==='%PDF-';let groups;
 if(pdf)groups=(await readPartPdfText(bytes,signal)).split('\f').map((p,i)=>({page:i+1,lines:p.split(/\r?\n/).map(tidy)}));
 else{
  const html=decodeDocumentHtml(resource);
  if(!/<(?:!doctype\s+html|html|head|body|main|article|div|h1|table|p)\b/i.test(html))return null;
  groups=[{lines:htmlLines(html)}];
 }
 const all=[];for(const g of groups)for(const raw of g.lines)for(const text of splitLine(raw)){
  all.push({id:prefix+':'+(all.length+1),...(g.page?{page:g.page}:{}),text});
 }
 if(!all.length)return null;
 const cost=i=>all[i].text.length+all[i].id.length+9;
 const selected=new Set();let used=0;
 const add=i=>{if(i>=0&&i<all.length&&!selected.has(i)&&used+cost(i)<=characterBudget){selected.add(i);used+=cost(i);}};
 if(all.reduce((n,_,i)=>n+cost(i),0)<=characterBudget)all.forEach((_,i)=>add(i));
 else{
  const words=tidy([claim.model,claim.orderIdentity?.productName,claim.orderIdentity?.manufacturer,claim.projectWork,claim.interfaceDescription,claim.interfaceQuote].join(' ')).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.-]{2,}/gu)||[];
  const terms=[...new Set(words)];const sku=tidy(claim.orderIdentity?.orderCode).toLowerCase();
  const ranked=all.map((row,i)=>{const s=row.text.toLowerCase();return {i,skuHit:!!sku&&s.includes(sku),score:terms.reduce((n,w)=>n+(s.includes(w)?1:0),0)};})
   .filter(h=>h.skuHit||h.score).sort((a,b)=>Number(b.skuHit)-Number(a.skuHit)||b.score-a.score||a.i-b.i);
  for(let i=0;i<12;i++)add(i);
  const contexts=new Set();for(const h of ranked){
   const win=all.slice(Math.max(0,h.i-2),h.i+3).map(r=>r.text).join('\n');if(contexts.has(win))continue;contexts.add(win);
   const radius=h.skuHit?18:4;for(let d=0;d<=radius;d++){add(h.i-d);add(h.i+d);}
   if(used>characterBudget-300)break;
  }
  // Unfamiliar wording still gets distributed context; omission is explicit.
  for(let n=0;n<45;n++){const at=Math.floor((all.length-1)*n/44);for(let d=-2;d<=2;d++)add(at+d);}
 }
 const passages=[...selected].sort((a,b)=>a-b).map(i=>all[i]);
 return {document:prefix,url:resource.url,format:pdf?'pdf':'html',sha256:createHash('sha256').update(bytes).digest('hex'),totalPassages:all.length,partial:passages.length!==all.length,passages};
}
