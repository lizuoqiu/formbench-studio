import {quotePosition} from './part-selection-source.mjs';

const clean=value=>String(value??'').normalize('NFKC').replace(/\s+/gu,' ').trim();
const visible=html=>clean(html.replace(/<[^>]*>/gu,' ').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/giu,(_,entity)=>{
 const n=/^#x/iu.test(entity)?parseInt(entity.slice(2),16):entity.startsWith('#')?Number(entity.slice(1)):null;
 if(n!==null)return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';
 return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '})[entity.toLowerCase()];
}));
// Preserve slash, suffixes and token order. Some titles join or hyphenate
// digit-letter boundaries inside one designation (e.g. G20-S3 / G20S3).
const key=value=>clean(value).toLowerCase().replace(/[‐‑]/gu,'-').replace(/(?<=\d)[ -](?=[a-z]\d)/gu,'');
function attr(tag,name){
 const match=new RegExp('(?:^|\\s)'+name+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))','iu').exec(tag);
 return match?.slice(1).find(v=>v!==undefined)??'';
}

function publishedNames(html){
 const names=new Set();
 const add=value=>{
  const label=key(visible(value)).replace(/\s+(?:wiki|documentation)$/iu,'');
  if(label&&label.length<=120)names.add(label);
 };
 for(const tag of html.match(/<meta\b[^>]*>/giu)||[]){
  if(/^(?:og:site_name|publisher|application-name|dc.publisher)$/iu.test(attr(tag,'property')||attr(tag,'name')))add(attr(tag,'content'));
 }
 const title=/<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1];
 if(title&&title.includes('|'))add(title.split('|').at(-1));
 return names;
}

function readGrid(body){
 // The next opening tr/td/th closes its predecessor in valid HTML. An anchor
 // therefore cannot depend on explicit closing tags in a minified manual.
 const rows=[];
 for(const chunk of body.split(/<tr\b[^>]*>/iu).slice(1)){
  const content=chunk.split(/<\/tr\s*>/iu)[0],tags=[...content.matchAll(/<(th|td)\b([^>]*)>/giu)],row=[];
  for(const [i,tag] of tags.entries()){
   const span=name=>{
    const v=attr(tag[2],name);
    return !v?1:/^\d{1,3}$/u.test(v)?Number(v):0;
   };
   const width=span('colspan'),height=span('rowspan');
   if(width<1||height<1||width>128||height>512)return null;
   const raw=content.slice(tag.index+tag[0].length,tags[i+1]?.index).split(/<\/(?:th|td)\s*>/iu)[0];
   const segments=raw.split(/<br\b[^>]*>|<\/(?:p|li|div)\s*>/iu).map(visible).filter(Boolean);
   row.push({type:tag[1].toLowerCase(),text:clean(segments.join(' ')),segments,width,height});
  }
  if(row.length)rows.push(row);
 }
 if(!rows.length||rows.length>512)return null;
 const grid=rows.map(()=>[]);
 for(const [r,row] of rows.entries()){
  let col=0;
  for(const cell of row){
   while(grid[r][col])col++;
   if(col+cell.width>128||r+cell.height>rows.length)return null;
   cell.row=r;cell.col=col;
   for(let y=r;y<r+cell.height;y++)for(let x=col;x<col+cell.width;x++){
    if(grid[y][x])return null;
    grid[y][x]=cell;
   }
   col+=cell.width;
  }
 }
 return {rows,grid};
}

export function findTableInterface(html,model,quote,{manufacturer}={}){
 const full=key(model),needle=clean(quote);
 if(typeof html!=='string'||!full||needle.length<8||needle.length>240)return null;
 const cleanHtml=html.replace(/<!--[\s\S]*?-->/gu,'').replace(/<(script|style|nav|aside|footer|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu,'');
 const publishers=publishedNames(cleanHtml);
 const primary=/<main\b[^>]*>([\s\S]*?)<\/main>/iu.exec(cleanHtml)?.[1]||cleanHtml;
 const tables=[...primary.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/giu)].map((m,i)=>{
  if(/<table\b/iu.test(m[1]))return null;
  const table=readGrid(m[1]);
  return table?{...table,number:i+1}:null;
 }).filter(Boolean);
 const names=new Set([full]),maker=key(manufacturer);
 for(const publisher of publishers){
  if((!maker||maker===publisher)&&full.startsWith(publisher+' '))names.add(full.slice(publisher.length+1));
 }
 const matches=[];
 for(const {rows,grid,number} of tables){
  const header=rows[0];
  if(header.length<2||!header.some(c=>c.type==='th'))continue;
  const selected=header.filter(c=>{
   const short=key(c.text),prefix=full.endsWith(' '+short)?full.slice(0,-short.length-1):'';
   const makerRows=grid.slice(1).filter(row=>/^(?:manufacturer|brand|制造商|品牌)$/iu.test(row[0]?.text||''));
   const printed=[...new Set(makerRows.map(row=>key(row[c.col]?.text)).filter(Boolean))];
   if(printed.length>1||printed.length&&(maker||prefix)&&printed[0]!== (maker||prefix))return false;
   return names.has(short)||Boolean(prefix&&printed[0]===prefix&&(!maker||maker===prefix));
  });
  if(selected.length!==1)continue;
  const product=selected[0],seen=new Set();
  for(let y=1;y<rows.length;y++){
   const row=rows[y];
   // A repeated product header resets the column meanings.
   if(row.length>1&&(row.every(c=>c.type==='th')||
    (row[0].type==='th'&&header[0].type==='th'&&key(row[0].text)===key(header[0].text))))break;
   const label=grid[y][0]?.type==='th'?grid[y][0].text:'';
   for(let col=product.col;col<product.col+product.width;col++){
    const cell=grid[y][col];
    if(!cell||seen.has(cell)||cell.type!=='td'||cell.row===0)continue;
    seen.add(cell);
    const passage=cell.segments.find(s=>quotePosition(s,needle)>=0);
    if(!passage)continue;
    matches.push({anchor:product.text,passage,location:'HTML table '+number+' row '+(cell.row+1)+' column '+(col+1),
     rowLabel:label,columnHeader:product.text,columnStart:cell.col+1,columnEnd:cell.col+cell.width});
   }
  }
 }
 return matches.length===1?matches[0]:null;
}
