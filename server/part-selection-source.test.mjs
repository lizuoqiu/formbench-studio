import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {verifyPartSelectionSource} from './part-selection-source.mjs';

const url='https://docs.copperlabs.example/catalog/cr42a';
const quote='SPI input at 3.3 V; six PWM outputs.';
const orderIdentity={manufacturer:'Copper Labs',productName:'Field Controller',orderCode:'CR-42A',revision:'v2.1'};
const part={model:'Copper Labs CR-42A',orderIdentity,sourceUrl:url,interfaceQuote:quote};
const title='Field Controller v2.1';
const overview='A packaged motor controller for driving a single linear stage.';
const html=(...sections)=>Buffer.from('<main><h1>'+title+'</h1><p>SKU: CR-42A</p>'+sections.map(s=>'<p>'+s+'</p>').join('')+'</main>');
const verify=(value,bytes,source=url)=>verifyPartSelectionSource(value,[source],{fetchSource:async()=>({url:source,bytes})});

test('an observed catalog document must bind its printed identity and quote before selection',async()=>{
  const bytes=html(overview,quote),calls=[];
  const found=await verifyPartSelectionSource({...part,sourceUrl:url+'#spec'},new Set([url]),{fetchSource:async(address,options)=>{
    calls.push(address);
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(options.limit>0&&options.limit<=6*1024*1024);
    return {url,bytes};
  }});
  assert.deepEqual(calls,[url]);
  assert.equal(found.status,'verified');
  assert.equal(found.sourceUrl,url);
  assert.equal(found.sourceSha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(found.documentIdentity.orderCode,'CR-42A');
  assert.equal(found.sourceTitle,title);
  assert.ok(found.sourceDescription.includes(overview));
  assert.ok(found.quoteContext.includes(found.interfaceQuote));
});

test('an unobserved or insecure URL is never fetched; a read failure stays unverified',async()=>{
  const fetchSource=()=>assert.fail('unobserved source was fetched');
  for(const [selected,observed] of [[url,[]],[url+'?sku=CR-42B',[url]],['http://fixture.example/',['http://fixture.example/']]]){
    const value=await verifyPartSelectionSource({...part,sourceUrl:selected},observed,{fetchSource});
    assert.deepEqual(value,{status:'unverified',reason:'url-not-observed'});
  }
  const lost=await verifyPartSelectionSource(part,[url],{fetchSource:async()=>{throw Error('fixture source offline');}});
  assert.deepEqual(lost,{status:'unverified',reason:'source-unreadable'});
  const controller=new AbortController();
  await assert.rejects(verifyPartSelectionSource(part,[url],{signal:controller.signal,fetchSource:async()=>{
    controller.abort();throw controller.signal.reason;
  }}),{name:'AbortError'});
});

test('a different variant, revision, product or manufacturer cannot substantiate the claim',async()=>{
  const bytes=html(overview,quote);
  for(const [field,value] of [['orderCode','CR-42'],['revision','v2.10'],['productName','Field Reader'],['manufacturer','Other Lab']]){
    const verdict=await verify({...part,orderIdentity:{...orderIdentity,[field]:value}},bytes);
    assert.deepEqual(verdict,{status:'unverified',reason:'model-unconfirmed'},field);
  }
  const rejected=await verify({...part,model:'Copper Labs CR-42B'},bytes);
  assert.equal(rejected.status,'unverified');
});

test('a feature on a different product in a catalog or a hidden script cannot supply the quote',async()=>{
  const variant={...orderIdentity,orderCode:'CR-42B'};
  const product=(identity,link,description)=>({'@type':'Product',name:title,mpn:identity.orderCode,brand:identity.manufacturer,url:link,description});
  const script=products=>Buffer.from('<script type="application/ld+json">'+JSON.stringify(products)+'</script>');
  const catalog=script([product(orderIdentity,url,overview),product(variant,url+'-b',quote)]);
  const wrong=await verify(part,catalog);
  assert.deepEqual(wrong,{status:'unverified',reason:'quote-unconfirmed'});
  assert.equal((await verify(part,script([product(orderIdentity,url,overview+' '+quote),product(variant,url+'-b',overview)]))).status,'verified');
  for(const missingQuote of ['13 V input', '3 V input','spi input','3 V reference']){
    const doc=html(overview,'SPI input at 113 V input and a 1.3 V reference');
    assert.equal((await verify({...part,interfaceQuote:missingQuote},doc)).reason,'quote-unconfirmed');
  }
  const hidden=Buffer.from(html(overview).toString().replace('</main>','<script>'+quote+'</script></main>'));
  assert.equal((await verify(part,hidden)).reason,'quote-unconfirmed');
});

// A small, valid local datasheet exercises the same pdftotext path as an actual supplier PDF.
function pdfSheet(pages=[[title,'SKU: CR-42A',overview,quote].map((s,i)=>[40,750-20*i,s])]){
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids ['+pages.map((_,i)=>(4+2*i)+' 0 R').join(' ')+'] /Count '+pages.length+' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for(const [i,lines] of pages.entries()){
    const content=lines.map(([x,y,line])=>'BT /F1 11 Tf '+x+' '+y+' Td ('+line.replace(/[()\\]/g,'\\$&')+') Tj ET').join('\n');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+2*i)+' 0 R >>',
      '<< /Length '+Buffer.byteLength(content)+' >>\nstream\n'+content+'\nendstream');
  }
  let pdf='%PDF-1.4\n';const offsets=[0];
  for(const [index,body] of objects.entries()){offsets.push(pdf.length);pdf+=(index+1)+' 0 obj\n'+body+'\nendobj\n';}
  const xref=pdf.length;
  pdf+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
  return Buffer.from(pdf+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF');
}
test('a supplier PDF can verify the exact part and printed passage without a model call',{
  skip:spawnSync('pdftotext',['-v']).error?.code==='ENOENT'?'pdftotext is unavailable':false
},async()=>{
  const source=url+'.pdf',result=await verify({...part,sourceUrl:source},pdfSheet(),source);
  assert.equal(result.status,'verified');
  assert.equal(result.sourceTitle,title);
  assert.equal(result.interfaceQuote,quote);
});

test('a wrapped PDF title and tabular SKU identify one product, not another valid catalog row',{
 skip:spawnSync('pdftotext',['-v']).error?.code==='ENOENT'?'pdftotext is unavailable':false
},async()=>{
 const cover=[[40,755,'Technical Data'],[40,690,'Copper Labs Field'],[40,676,'Controller v2.1'],[40,661,'Overview of the device.'],
  [40,550,'SKU'],[210,550,'Date'],[370,550,'Price'],[40,525,'CR-42A'],[210,525,'2026-01-01'],[370,525,'10']];
 const next=[[40,755,'Copper Labs Field Controller v2.1'],[40,680,quote]],source=url+'.pdf';
 const candidate={...part,model:'Copper Labs Field Controller v2.1, SKU CR-42A',sourceUrl:source};
 assert.equal((await verify(candidate,pdfSheet([cover,next]),source)).status,'verified');
 const second=[[40,510,'CR-42B'],[210,510,'2026-01-02'],[370,510,'20']];
 assert.equal((await verify(candidate,pdfSheet([[...cover,...second],next]),source)).status,'unverified');
 assert.equal((await verify({...candidate,model:candidate.model.replace('42A','42B')},pdfSheet([cover,next]),source)).status,'unverified');
});

test('supplier can separate a numeric SKU, a branded product heading and the full technical description',async()=>{
  const address='https://www.harbor.example/shop/1405';
  const name='I2S Sound Board - AU77',maker='Harbor',heading=maker+' '+name,sku=1405;
  const passage='Clock the data line to read a sample from the transducer.';
  const candidate={model:heading,orderIdentity:{manufacturer:maker,productName:name,orderCode:String(sku),revision:''},sourceUrl:address,interfaceQuote:passage};
  const json={'@type':'Product',name:heading,sku,description:'Digital audio breakout.'};
  function page({product=json,h1=heading,visible=sku,body=passage,other='',after=''}={}){
    const hero='<h1>'+h1+'</h1><div>Product ID: <span>'+visible+'</span></div>';
    return Buffer.from('<title>'+heading+'</title>'+(product?'<script type="application/ld+json">'+JSON.stringify(product)+'</script>':'')+
      '<main>'+hero+'<section id="description"><h2>Description</h2><p>'+body+'</p></section>'+
      '<section id="related-products"><h2>Recommended</h2><p>'+other+'</p></section>'+hero+after+'</main>');
  }
  const receipt=await verify(candidate,page(),address);
  assert.equal(receipt.status,'verified');
  assert.equal(receipt.documentIdentity.orderCode,String(sku));
  assert.equal(receipt.documentIdentity.manufacturer,maker);
  assert.equal(receipt.sourceTitle,heading);
  assert.equal(receipt.interfaceQuote,passage);
  assert.equal((await verify(candidate,page({product:null}),address)).status,'verified','visible labelled Product ID and full name are sufficient on their own');
  const nested=page({body:'Digital audio breakout.',other:'<h3>Description</h3><p>'+passage+'</p>'});
  assert.equal((await verify(candidate,nested,address)).reason,'quote-unconfirmed');
  for(const [why,value,bytes] of [
    ['different data sheet model',{...candidate,model:heading+'B'},page()],
    ['other ordered SKU',{...candidate,orderIdentity:{...candidate.orderIdentity,orderCode:'1406'}},page()],
    ['same-family option',{...candidate,orderIdentity:{...candidate.orderIdentity,productName:name+'B'}},page()],
    ['conflicting declared brand',candidate,page({product:{...json,brand:'OtherCo'}})],
    ['inconsistent heading',candidate,page({h1:'OtherCo '+name})],
    ['contradictory visible and structured IDs',candidate,page({visible:1406})],
    ['additional or ambiguous product heading',candidate,page({after:'<h1>Harbor AU99</h1>Product ID: 1999'})],
    ['title mentions compatibility only',candidate,page({product:{...json,name:'Adapter compatible with '+heading},h1:'Adapter compatible with '+heading})],
    ['no quoted technical evidence in own section',candidate,page({body:'Digital audio breakout.',other:passage})],
    ['no heading evidence for a new revision',{...candidate,orderIdentity:{...candidate.orderIdentity,revision:'v2'}},page()],
    ['quote from page script',candidate,page({body:'<script>'+passage+'</script>Digital audio breakout.'})]
  ])assert.equal((await verify(value,bytes,address)).status,'unverified',why);
});
