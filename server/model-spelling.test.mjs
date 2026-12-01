import test from 'node:test';
import assert from 'node:assert/strict';
import {sameModelSpelling,modelMention,decodeDocumentHtml} from './model-spelling.mjs';
import {verifyIntakeVariantInterface} from './intake-interface-source.mjs';
import {directGuideEvidence} from './intake-identity-anchors.mjs';
import {normalizeProposalIdentity} from './intake-variant-identity.mjs';
import {documentedPartIdentity} from './documented-part-identity.mjs';
const selected='Orbit MX32-S3 Sense';
const printed='Ｏｒｂｉｔ　MX32S3（Sense）';
const url='https://orbitsystems.example/guides/radio';
const quote='The device publishes a measurement to the receiver every five seconds.';
const part={model:selected,sourceUrl:url,manufacturer:'Orbit Systems',interfaceKind:'data',interfaceQuote:quote};
const setup=(body,decision,onCall)=>({fetchSource:async()=>({url,bytes:Buffer.from('<html><head><meta name="publisher" content="Orbit Systems"></head><main><article>'+body+'</article></main></html>')}),assessIdentity:async input=>{onCall?.(input);return {decision,manufacturer:'Orbit Systems',scope:'Applies to this printed configuration for packet transmission.'};}});
test('cosmetic spelling changes do not erase optional features, revisions, order codes or meaningful symbols',()=>{
 for(const variant of [printed,'Orbit MX32‑S3 (Sense)','orbit MX32–S3 Sense']){
  assert.ok(sameModelSpelling(selected,variant));assert.ok(modelMention('Radio usage with '+variant+' by maker',selected));
  assert.ok(documentedPartIdentity(selected,{names:[variant]}));
 }
 for(const [a,b] of [[selected,'Orbit MX32-S3'],[selected,'Orbit MX32-S3 Sense Pro'],[selected,'Orbit MX32-S2 Sense'],['C1.20','C1.2'],['C1-2','C12'],['AB+','AB'],['X/Y','XY'],['CP-27','CP-27-L']])assert.equal(sameModelSpelling(a,b),false);
 assert.equal(modelMention('Use CP-27-L','CP-27'),false);
 const row={modelId:selected,identityEvidence:{baseModel:printed}};
 assert.equal(normalizeProposalIdentity({references:[row]},'references').references[0].identityEvidence,null);
 assert.equal(row.identityEvidence.baseModel,printed);
});
test('source bytes in a declared legacy encoding or BOM are decoded before matching',()=>{
 const bytes=Buffer.concat([Buffer.from('<meta charset="windows-1252">Orbit MX32'),Buffer.from([0x96]),Buffer.from('S3 (Sense)')]);
 assert.ok(modelMention(decodeDocumentHtml({bytes}),selected));
 assert.equal(decodeDocumentHtml({bytes:Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(printed,'utf16le')]),type:'text/html;charset=utf-8'}),printed);
});
test('a topical guide uses a bounded independent review for an exact excerpt; it cannot choose another part',async()=>{
 const body='<h1>Radio usage with '+printed+'</h1><h2>Sending to another device</h2><p>'+quote+'</p>';let calls=0;
 const good=await verifyIntakeVariantInterface(part,[url],setup(body,'applies',e=>{calls++;assert.equal(e.mode,'document-scope');assert.equal(e.exactModel,selected);assert.equal(e.technical.text,quote);assert.ok(e.scope.context.includes('Sense'));}));
 assert.equal(calls,1);assert.equal(good.status,'verified');assert.ok(good.scopeReview.sourceSha256);assert.equal(good.scopeReview.location.includes('HTML'),true);
 assert.equal((await verifyIntakeVariantInterface(part,[url],setup(body,'uncertain'))).status,'unverified');
 for(const changed of [body.replace(printed,'Orbit MX32S2 (Sense)'),body.replace(quote,'No technical statement.'),body.replace('<h2>Sending to another device','<h2>Related products'),body.replace('<h2>Sending to another device','<h2>Orbit MX32-S8')]){
  const result=await verifyIntakeVariantInterface(part,[url],setup(changed,'applies',()=>assert.fail('unscoped quote reached review')));assert.equal(result.status,'unverified');
 }
});
test('simple equivalent full headings do not cost an AI call; an intro can scope a guide with a generic title',async()=>{
 const defaultNoCall=()=>assert.fail('simple heading sent to review');
 assert.equal((await verifyIntakeVariantInterface(part,[url],setup('<h1>'+printed+'</h1><h2>Wiring</h2><p>'+quote+'</p>','applies',defaultNoCall))).status,'verified');
 const doc='<h1>Packet tutorial</h1><p>This guide applies only to '+printed+'.</p><h2>First transmission</h2><p>'+quote+'</p>';
 assert.equal((await verifyIntakeVariantInterface(part,[url],setup(doc,'applies'))).status,'verified');
});
test('a signed direct guide can be reused for the part interface only while the underlying document is unchanged',async()=>{
 const {verifyReviewedSelectionSource}=await import('./part-selection-source.mjs');
 const body='<h1>Radio usage with '+printed+'</h1><h2>Sending to another device</h2><p>'+quote+'</p>';
 const fetched=setup(body,'applies');const checked=await verifyIntakeVariantInterface(part,[url],fetched);
 const m={exactModel:part.model,technicalSourceSha256:checked.sourceSha256,reviewedScope:checked.scopeReview};
 assert.equal((await verifyReviewedSelectionSource(part,m,[url],fetched)).status,'verified');
 assert.equal((await verifyReviewedSelectionSource(part,m,[url],setup(body+'<p>edition 2</p>','applies'))).status,'unverified');
 assert.equal((await verifyReviewedSelectionSource({...part,orderIdentity:{manufacturer:'Orbit Systems',productName:part.model,orderCode:'934472'}},m,[url],fetched)).status,'unverified');
});
test('vendor HTML can put the sole product name after specifications or style a code word next to punctuation',async()=>{
 const q='For the MX32 device, publish readings to topic sensor/data, even in standby.';
 const src={...part,interfaceQuote:q};const marked=q.replace('sensor/data','<code>sensor/data</code>');
 for(const body of ['<h2>Features</h2><li>'+marked+'</li><h1>'+printed+'</h1>', '<h1>Radio reference for '+printed+'</h1><h2>Wireless messages</h2><p>'+marked+'</p>']){
  const result=await verifyIntakeVariantInterface(src,[url],setup(body,'applies'));assert.equal(result.status,'verified');assert.equal(result.interfaceQuote,q);
 }
 assert.notEqual((await verifyIntakeVariantInterface(src,[url],setup('<h2>Other equipment</h2><p>'+marked+'</p><h1>'+printed+'</h1>','applies'))).status,'verified');
});

test('send the publisher’s browser title as scope context; metadata alone cannot create a new review anchor',async()=>{
 const header='<head><title>Wireless guide for both editions | Orbit</title></head>';
 const body='<article><h1>Wireless usage with '+printed+'</h1><h2>Send</h2><p>'+quote+'</p></article>';
 const document=(html,review)=>({...setup('','applies',review),fetchSource:async()=>({url,bytes:Buffer.from('<html>'+html+'</html>')})});
 let calls=0;const r=await verifyIntakeVariantInterface(part,[url],document(header+body,e=>{calls++;assert.equal(e.scope.documentTitle,'Wireless guide for both editions | Orbit');}));
 assert.equal(calls,1);assert.equal(r.scopeReview.documentTitle,'Wireless guide for both editions | Orbit');
 const minified='<html><meta charset=utf-8><title>Wireless for both editions</title>'+body+'</html>';
 assert.equal(directGuideEvidence(minified,selected,quote).scope.documentTitle,'Wireless for both editions');
 assert.equal(directGuideEvidence('<html>'+body+'<svg><title>other</title></svg></html>',selected,quote).scope.documentTitle,undefined);
 const other='<head><title>'+printed+'</title></head>'+body.replace(printed,'Other product');
 assert.equal(directGuideEvidence(other,selected,quote),null);
 assert.equal((await verifyIntakeVariantInterface(part,[url],document(header+body.replace(printed,'Orbit MX32-S8'),()=>assert.fail('shared title enabled review for a foreign edition')))).status,'unverified');
});
