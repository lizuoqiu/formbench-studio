// Display spelling only. Never use this key to compare an explicitly printed SKU, a measurement, or an interface quote.
const display=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[\u200b\u00ad]/gu,'').replace(/[\p{Pd}\u2212]/gu,'-').replace(/[()]/gu,' ').replace(/\s+/gu,' ').trim();
const spelling=s=>display(s).replace(/(?<=\p{L})[ -]+(?=\d)|(?<=\d)[ -]+(?=\p{L})/gu,'');
export const sameModelSpelling=(a,b)=>!!spelling(a)&&spelling(a)===spelling(b);
const escaped=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function modelMention(text,model){
 const name=spelling(model);if(!name||name.length>240)return false;
 const chunks=name.match(/\p{L}+|\d+|[^\p{L}\d]+/gu),parts=[];
 for(let i=0;i<chunks.length;i++){
  if(i&&(/\p{L}$/u.test(chunks[i-1])&&/^\d/u.test(chunks[i])||/\d$/u.test(chunks[i-1])&&/^\p{L}/u.test(chunks[i])))parts.push('[ -]*');
  parts.push(escaped(chunks[i]));
 }
 return new RegExp('(?<![\\p{L}\\p{N}._+/-])'+parts.join('')+'(?![\\p{L}\\p{N}+/_-]|\\.[\\p{L}\\p{N}])','u').test(display(text));
}
export function decodeDocumentHtml({bytes,type=''}){
 const b=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const bom=b[0]===255&&b[1]===254?'utf-16le':b[0]===254&&b[1]===255?'utf-16be':b[0]===239&&b[1]===187&&b[2]===191?'utf-8':'';
 const charset=s=>/\bcharset\s*=\s*["']?([\w.-]+)/i.exec(s)?.[1];
 const meta=b.subarray(0,4096).toString('latin1').match(/<meta\b[^>]*\bcharset\s*=[^>]*>/i)?.[0]||'';
 for(const name of [bom,charset(type),charset(meta),'utf-8'].filter(Boolean))try{return new TextDecoder(name).decode(b);}catch{/* unsupported declaration */}
 return b.toString('utf8');
}
