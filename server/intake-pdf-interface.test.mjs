import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {verifyIntakeInterfaceSource} from './intake-interface-source.mjs';
import {verifyPartSelectionSource} from './part-selection-source.mjs';

const url='https://acme.example/hardware/datasheet.pdf';
const model='Acme ZX40 Optical Receiver',quote='The receiver returns measured levels on the analog output at 13 mA.';
const cover=[[40,730,'Acme Electronics Ltd.'],[40,680,'ZX40'],[40,662,'Optical Receiver'],[40,625,'Technical Specification']];
const paragraph=[[40,515,'The receiver returns measured levels on the'],[40,499,'analog output at 13 mA.']];
const pdfUnavailable=spawnSync('pdftotext',['-v']).error?.code==='ENOENT';
function pdf(pages){
 const entries=['<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(4+i*2)+' 0 R').join(' ')+'] >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 for(const [i,page] of pages.entries()){
  const commands=page.map(([x,y,line])=>'BT /F1 12 Tf '+x+' '+y+' Td ('+line.replace(/[()\\]/g,'\\$&')+') Tj ET').join('\n');
  entries.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+i*2)+' 0 R >>',
   '<< /Length '+commands.length+' >>\nstream\n'+commands+'\nendstream');
 }
 let data='%PDF-1.4\n';const offsets=[0];
 for(const [n,entry] of entries.entries()){offsets.push(data.length);data+=(n+1)+' 0 obj\n'+entry+'\nendobj\n';}
 const start=data.length;
 data+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('');
 return Buffer.from(data+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF');
}
const check=(pages,opts={})=>{
 const part={model:opts.model??model,sourceUrl:url,interfaceQuote:opts.quote??quote};
 const bytes=pdf(pages);
 return (opts.procurement?verifyPartSelectionSource:verifyIntakeInterfaceSource)(part,[url],{fetchSource:async()=>({bytes,url})});
};

test('early PDF data sheets bind a named cover and verbatim soft-wrapped paragraph, without changing final selection',{skip:pdfUnavailable},async()=>{
 const pages=[cover,paragraph];const evidence=await check(pages);
 assert.equal(evidence.status,'verified');assert.equal(evidence.reason,'component-pdf-layout-matched');
 assert.equal(evidence.sourceTitle,'ZX40 Optical Receiver');assert.ok(evidence.quoteContext.includes(quote));
 assert.equal((await check(pages,{procurement:true})).status,'unverified');
});

test('PDF evidence does not cross columns, detached paragraphs, pages, units, alternative devices or title qualifiers',{skip:pdfUnavailable},async()=>{
 const [one,two]=paragraph;
 const cases=[
  {pages:[cover,[one,[330,515,two[2]]]]},
  {pages:[cover,[one,[40,410,two[2]]]]},
  {pages:[cover,[one],[two]]},
  {pages:[cover,[[40,565,'ZX42 Optical Receiver'],...paragraph]]},
  {pages:[cover,[[40,565,'KQ10 Receiver Module'],...paragraph]]},
  {pages:[[cover[0],cover[1],[350,680,'Optical Receiver'],cover[3]],paragraph]},
  {pages:[cover,paragraph],opts:{quote:quote.replace('13 mA','13 MA')}},
  {pages:[cover,paragraph],opts:{quote:'output at 3 mA.'}},
  {pages:[cover,paragraph],opts:{model:model+' Pro'}},
  {pages:[cover,paragraph],opts:{model:'Other ZX40 Optical Receiver'}}
 ];
 for(const entry of cases)assert.equal((await check(entry.pages,entry.opts)).status,'unverified',JSON.stringify(entry));
});
