import assert from 'node:assert/strict';
import test from 'node:test';
import {identityAnchor} from './intake-identity-anchors.mjs';

const base='ESP32-S3-WROOM-1',order=base+'-N16R8',neighbor=base+'U';
const row=order+' 16 MB 8 MB',otherRow=neighbor+'-N16R8 16 MB 8 MB';
const scope='Both '+base+' and '+neighbor+' use the serial configuration interface.';
const technical='Data are available at the external connector.';
const title=(heading,body)=>({bytes:Buffer.from('<main><h1>'+heading+'</h1>'+body+'</main>')});
const anchor=(resource,purpose,quote)=>identityAnchor(resource,{baseModel:base,exactModel:order,purpose,quote});

test('common family headings preserve exact ordering rows and cross-model applicability statements',async()=>{
 for(const name of [base+' &amp; '+neighbor,base+'/'+neighbor,neighbor+' / '+base]){
  const resource=title(name+' Datasheet','<table><tr><th>Ordering code</th><th>Flash</th><th>RAM</th></tr>'+
   '<tr><td>'+order+'</td><td>16 MB</td><td>8 MB</td></tr>'+
   '<tr><td>'+neighbor+'-N16R8</td><td>16 MB</td><td>8 MB</td></tr></table>'+
   '<h2>Common specifications</h2><p>'+scope+'</p><p>'+technical+'</p>');
  const mapped=await anchor(resource,'mapping',row);
  assert.equal(mapped?.text,row,name);assert.deepEqual(mapped.headers,['Ordering code','Flash','RAM']);
  assert.equal((await anchor(resource,'scope',scope))?.text,scope,name);
  assert.equal((await anchor(resource,'technical',technical))?.text,technical,name);
  assert.equal(await anchor(resource,'mapping',otherRow),null,name);
 }
});

test('a foreign model section or row cannot donate an interface quote under a common heading',async()=>{
 for(const body of ['<h2>'+neighbor+'</h2><h3>Pin functions</h3><p>'+technical+'</p>',
  '<table><tr><td>'+neighbor+'</td><td>'+technical+'</td></tr></table>',
  '<p>'+base+' has an internal bus. '+neighbor+': '+technical+'</p>']){
  assert.equal(await anchor(title(base+' / '+neighbor,body),'technical',technical),null);
 }
});
