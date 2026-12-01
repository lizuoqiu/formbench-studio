import test from 'node:test';
import assert from 'node:assert/strict';
import {findTableInterface} from './intake-html-table-interface.mjs';

const models=['G20-S3','G20-S3 Sense','G20-S3 Plus'],selected='Acme G20S3 Sense';
const source='<title>Board comparison | Acme Wiki</title><main><table><tr><th>Module<td>Accessory<tr><th>Material<td>Aluminum</table>'+
 '<table><tr><th>Product'+models.map(s=>'<td>'+s).join('')+
 '<tr><th>Size<td>20 mm<td>24 mm<td>28 mm'+
 '<tr><th>Power<td colspan=3>Connector voltage: 5 V<br>Battery voltage: 3.7 V'+
 '<tr><th rowspan=2>Current<td>Running: 20 mA<td>Running: 30 mA<td>Running: 40 mA'+
 '<tr><td>Sleeping: 2 mA<td>Sleeping: 3 mA<td>Sleeping: 4 mA</table></main>';
const lookup=(page,name,quote)=>findTableInterface(page,name,quote,{manufacturer:'Acme'});

test('optional table end tags, mixed product headings, shared cells and row spans retain exact columns',()=>{
 const proof=lookup(source,selected,'Connector voltage: 5 V');
 assert.equal(proof.anchor,models[1]);assert.equal(proof.passage,'Connector voltage: 5 V');
 assert.equal(proof.location,'HTML table 2 row 3 column 3');assert.deepEqual([proof.columnStart,proof.columnEnd],[2,4]);
 for(const m of models)assert.ok(lookup(source,'Acme '+m,'Battery voltage: 3.7 V'));
 for(const [index,m] of models.entries()){
  for(const [other] of models.entries()){
   assert.equal(Boolean(lookup(source,m,'Sleeping: '+(other+2)+' mA')),index===other,m);
  }
 }
 assert.equal(lookup(source,selected,'5 V Battery voltage: 3.7 V'),null);
 assert.equal(lookup(source,selected,'Aluminum'),null);
});

test('require the full code, retained suffix and printed manufacturer for a shortened header',()=>{
 for(const wrong of ['Acme G20S3 Sense Pro','Acme G20S3 S','Other G20S3 Sense','Acme G20S4 Sense']){
  assert.equal(lookup(source,wrong,'Running: 30 mA'),null,wrong);
 }
 const bare=source.replace(/<title>.*?<\/title>/,'');
 assert.equal(lookup(bare,selected,'Running: 30 mA'),null);
 assert.ok(lookup(bare.replace('<tr><th>Size','<tr><th>Manufacturer<td colspan=3>Acme<tr><th>Size'),selected,'Running: 30 mA'));
 assert.equal(lookup(source.replace('<tr><th>Size','<tr><th>Manufacturer<td colspan=3>Other<tr><th>Size'),selected,'Running: 30 mA'),null);
 const slash='<main><table><tr><th>Module<td>AX O/I<td>AX OI<tr><th>Signal<td>Discrete event output<td>Periodic status output</table></main>';
 assert.ok(lookup(slash,'AX O/I','Discrete event output'));
 assert.equal(lookup(slash,'AX OI','Discrete event output'),null);
});

test('fail closed when two header spellings could be the same model or column meanings change mid-table',()=>{
 const duplicate=source.replace('G20-S3 Plus','G20S3 Sense');
 assert.equal(lookup(duplicate,selected,'Connector voltage: 5 V'),null);
 const reordered=source.replace('<tr><th rowspan=2>Current','<tr><th>Product<td>G20-S3 Sense<td>G20-S3 Plus<td>G20-S3<tr><th rowspan=2>Current');
 assert.notEqual(reordered,source);
 assert.equal(lookup(reordered,selected,'Running: 30 mA'),null);
});
