import {sameModelSpelling} from './model-spelling.mjs';
// Treat a syntax-highlighted sample as code only when the guide explicitly
// limits the entire document to the chosen product. Different samples and
// alternative-board sections never contribute lines to the same quotation.
const key=s=>s.normalize('NFKC').replace(/\s+/gu,' ').trim().toLowerCase();
function decode(html){
 return html.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(_,entity)=>{
  const n=/^#x/i.test(entity)?parseInt(entity.slice(2),16):entity[0]==='#'?Number(entity.slice(1)):null;
  if(n!==null)return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';
  return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '})[entity.toLowerCase()];
 });
}
const visible=html=>decode(html.replace(/<[^>]+>/g,' ')).replace(/\s+/gu,' ').trim();
const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function onlyModel(line){
 // Require a document-wide statement, not a per-pin or per-example limitation.
 const positive=/\b(?:all (?:the )?(?:content(?:s)?|instructions|examples) (?:of|in) (?:this|the) |this |the )(?:(?:hardware|product|technical) )?(?:tutorial|guide|manual|documentation|document|page) (?:only (?:applies to|covers|supports)|applies (?:only|exclusively) to|is (?:only|exclusively) (?:for|applicable to)|(?:is|are) (?:applicable to|for)|applies to) (.{1,160})$/iu.exec(line);
 if(positive){
  const target=positive[1].replace(/[.!。！]\s*$/u,'').trim();
  if(!/\b(?:only|exclusively)\b/iu.test(positive[0]))return '';
  return target.replace(/^the\s+/iu,'').replace(/\s+(?:only|exclusively)$/iu,'').trim();
 }
 return /(?:本|此)(?:教程|手册|指南|文档|頁面|页面)(?:的全部内容)?(?:仅|只)适用于\s*([^。！？]{1,160})[。！？]?$/u.exec(line)?.[1]?.trim()||'';
}
function productNameMatches(scope,model,manufacturer,html,intro){
 if(sameModelSpelling(scope,model))return true;
 const suffix=' '+key(scope),full=key(model);
 if(!full.endsWith(suffix))return false;
 const prefix=full.slice(0,-suffix.length);
 if(manufacturer&&key(manufacturer)!==prefix)return false;
 const labels=[...intro.matchAll(/<(?:th|td|a|strong|b)\b[^>]*>([^<]{1,200})(?=<)/gi)].map(m=>key(visible(m[1])));
 if(!labels.includes(full))return false;
 const publisher=[...html.matchAll(/<title\b[^>]*>([^<]+)<\/title>|<meta\b[^>]*(?:publisher|site_name)[^>]*>/gi)].map(m=>m[1]?visible(m[1]):m[0]);
 const credited=intro.split(/<\/?(?:p|div|li|td|th|tr|h1|br)\b[^>]*>/giu).map(visible)
  .some(line=>new RegExp('^(?:manufacturer|publisher|品牌|制造商)\\s*[:：]\\s*'+escape(prefix)+'$','iu').test(key(line)));
 return credited||publisher.some(s=>new RegExp('(?:^|[^\\p{L}\\p{N}])'+escape(prefix)+'(?:$|[^\\p{L}\\p{N}])','iu').test(key(s)));
}
const codeLine=s=>s.replace(/[\t ]+/g,' ').trim();
export function findScopedCode(html,{model,manufacturer,interfaceQuote}){
 const clean=html.replace(/<!--[\s\S]*?-->/g,'').replace(/<(script|style|nav|aside|footer|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
 const article=/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i.exec(clean)?.[1]||
  /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(clean)?.[1];
 if(!article)return null;
 const intro=article.split(/<h[2-6]\b/i)[0];
 const scopeStatements=intro.split(/<\/?(?:p|div|li|td|th|tr|h1|section|strong|br)\b[^>]*>/gi)
  .map(visible).map(statement=>({statement,model:onlyModel(statement)})).filter(s=>s.model);
 if(!scopeStatements.length||scopeStatements.some(s=>!productNameMatches(s.model,model,manufacturer,clean,intro)))return null;
 const {model:scope,statement}=scopeStatements[0],wanted=interfaceQuote.split(/\r?\n/).map(codeLine).filter(Boolean);
 if(!wanted.length)return null;
 const sections=[],matches=[];
 let block=0;
 for(const m of article.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>|<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi)){
  if(m[1]){
   const level=Number(m[1]),title=visible(m[2]).replace(/[#¶\u200b]+$/gu,'').trim();
   while(sections.length&&sections.at(-1).level>=level)sections.pop();
   sections.push({level,title});continue;
  }
  block++;
  if(sections.some(({level,title})=>level>1&&(/\b(?:alternate|alternative|other (?:models?|boards?)|related products?)\b/iu.test(title)||
    /\bfor\s+(?=[^()]*[a-z][\w-]*\d)/iu.test(title)&&!key(title).includes(key(scope)))))continue;
  const code=decode(m[3].replace(/<br\b[^>]*>/gi,'\n').replace(/<[^>]+>/g,''));
  const lines=code.split(/\r?\n/).map(codeLine).filter(Boolean);
  for(let i=0;i<lines.length;i++){
   let n=wanted.length;
   if(n===1){
    let rendered=lines[i];
    while(wanted[0].startsWith(rendered+' ')&&i+n<lines.length){rendered+=' '+lines[i+n];n++;}
    if(rendered!==wanted[0])continue;
   }else if(!wanted.every((line,j)=>lines[i+j]===line))continue;
   matches.push({anchor:model,passage:lines.slice(i,i+n).join('\n'),location:'code block '+block,
    section:sections.at(-1)?.title||'',scope,statement});
   break;
  }
 }
 // A tutorial can repeat a setup fragment in several complete examples for
 // the same sole target; each match must independently contain the full quote.
 return matches[0]||null;
}
