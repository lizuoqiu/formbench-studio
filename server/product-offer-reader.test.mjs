import test from 'node:test';
import assert from 'node:assert/strict';
import {readProductOffer} from './product-offer-reader.mjs';

const model='Harbor Tide Gauge V3.1, SKU H41',url='https://maker.example/shop/gauge';
const identity={manufacturer:'Harbor Instruments Ltd',productName:'Harbor Tide Gauge V3.1',revision:'V3.1',orderCode:'H41'};
const doc={url,bytes:Buffer.from('<main><h1>Harbor Tide Gauge V3.1</h1><p>Order number H41</p><p>Gauge V3.1 — $24.00 each, available to order.</p><p>Accessory available separately</p></main>')};
const env={OPENAI_MODEL:'fixture',OPENAI_API_KEY:'fixture'},signal=new AbortController().signal;
function answer(transform){
 return async(_url,opts)=>{
  const body=JSON.parse(opts.body),input=JSON.parse(body.input);
  assert.equal(body.text.format.name,'part_product_offer_reading');
  const row=s=>input.passages.find(p=>p.text.includes(s)).number;
  const value=transform({decision:'exact-offer',reason:'The listing ties this order number, V3.1 configuration and unit price together.',
    nameRow:row('Harbor Tide Gauge'),codeRow:row('Order number'),offerRow:row('$24.00')});
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 };
}
test('review binds the offered version, printed order number and sale evidence to passages on the current page',async()=>{
 const result=await readProductOffer(doc,model,identity,env,answer(x=>x),signal);
 assert.equal(result.status,'matched');assert.equal(result.url,url);assert.equal(result.reading.code.text,'Order number H41');assert.match(result.reading.offer.text,/\$24/);
 assert.equal(result.sourceSha256.length,64);
});
test('a similar SKU, a guessed code reference, or a page that does not offer the selected variant stays unresolved',async()=>{
 for(const [d,m] of [[{...doc,bytes:Buffer.from(doc.bytes.toString().replace('H41','H41-A'))},model],[doc,model.replace('H41','H410')]]){
  assert.equal(await readProductOffer(d,m,identity,env,()=>assert.fail('a close code must not start a review'),signal),null);
 }
 for(const change of [v=>({...v,codeRow:v.nameRow}),v=>({...v,offerRow:null}),v=>({...v,decision:'insufficient'})]){
  assert.equal(await readProductOffer(doc,model,identity,env,answer(change),signal),null);
 }
});
