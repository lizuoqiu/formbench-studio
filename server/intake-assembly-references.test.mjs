import test from 'node:test';
import assert from 'node:assert/strict';
import {assemblyReferences} from './intake-receipt-binding.mjs';
import {intakeRouteResponseSchema} from './intake-research.mjs';

test('assembly chooses checked interfaces independently from its supporting pages without retyping a model, URL or quote',()=>{
 const a='https://maker.example/field_module/sensor',b='https://maker.example/field-module/radio';
 const entry=(sourceUrl,interfaceQuote)=>({modelId:'Field Module',component:'Field Module',implementation:{
  component:'Field Module',kind:'module',interfaceKind:'signal',interfaceDescription:'Verified interface.',projectWork:'Old project.',sourceUrl,interfaceQuote
 },verifiedSource:{sourceUrl},sources:[{url:sourceUrl}]});
 const units=[{needId:'position',...entry(a,'Read position samples.')},{needId:'transport',...entry(b,'Wireless radio output.')}];
 const menu=assemblyReferences(units,intakeRouteResponseSchema);
 const [sensor,radio]=menu.units,documents=menu.documents;
 const ref=url=>documents.find(d=>d.url===url).id;
 const schema=menu.schema.properties.routes.items.properties;
 assert.deepEqual(schema.implementation.properties.receiptId.enum,[sensor.receiptId,radio.receiptId]);
 assert.deepEqual(schema.connectionPaths.items.properties.sourceUrls.items.enum,[ref(a),ref(b)]);
 const draft={status:'found',marketReferences:[],routes:[{id:'route',
  implementation:{receiptId:sensor.receiptId,projectWork:'Collect position.'},
  additionalInterfaces:[{receiptId:radio.receiptId,projectWork:'Send samples.'}],
  sources:[{url:ref(a)},{url:ref(b)}],connectionPaths:[{sourceUrls:[ref(a),ref(b)]}],
  capabilityHandoffs:[{sourceUrls:[ref(a)]}],softwareDependencies:[{sourceUrl:''}]
 }]};
 const [r]=menu.resolve(draft).routes;
 assert.deepEqual(r.implementation,{...units[0].implementation,projectWork:'Collect position.'});
 assert.equal(r.additionalInterfaces[0].interfaceQuote,'Wireless radio output.');
 assert.deepEqual(r.sources,[{url:a},{url:b}]);assert.deepEqual(r.connectionPaths[0].sourceUrls,[a,b]);
 assert.deepEqual(r.capabilityHandoffs[0].sourceUrls,[a]);assert.equal(r.softwareDependencies[0].sourceUrl,'');
 assert.equal(draft.routes[0].sources[0].url,ref(a));
 const bad='https://maker.example/field-module/sensor';
 assert.ok(!schema.sources.items.properties.url.enum.includes(bad));
 assert.deepEqual(menu.resolve({routes:[{implementation:{...units[0].implementation,sourceUrl:bad}}]}).routes[0].implementation.sourceUrl,bad);
});
