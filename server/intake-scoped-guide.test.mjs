import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {verifyIntakeInterfaceSource} from './intake-interface-source.mjs';

// The guide titles are generic. Only the introductory statement ties the code
// to a particular model. No fixture uses a network request.
const pressure={
 manufacturer:'Nacre Instruments',name:'PX-38 Mini',url:'https://nacre.example/learn/reading-pressure',
 declaration:'This tutorial only applies to the PX-38 Mini.',
 statements:['// Configure the pressure sampler', '#define CLOCK_PIN 4', '#define DATA_PIN 9', '#define SELECT_PIN 2']
};
const encoder={
 manufacturer:'Vela Motion',name:'AX-72 Duo',url:'https://vela.example/manuals/read-rotation',
 declaration:'This guide is applicable to Vela Motion AX-72 Duo only.',
 statements:['// Read out the encoder pins', 'axis.setClock(10);', 'axis.setData(11);', 'axis.setLatch(12);']
};
function highlighted(lines){
 return '<pre class="language-c"><code>'+lines.map(line=>{
  if(line.startsWith('//'))return '<span class="token comment">'+line+'</span>';
  return line.replace(/(#define|[\w]+|[().;])/g,'<span class="token">$1</span>');
 }).join('\n')+'</code></pre>';
}
function guide(example,{intro=example.declaration,body=highlighted(example.statements)}={}){
 const model=example.manufacturer+' '+example.name;
 const bytes=Buffer.from('<html><body><main><article><h1>Reading the digital output</h1>'+
  '<p>Manufacturer: '+example.manufacturer+'</p><p>'+intro+'</p>'+
  '<p>Product: <a href="/product/current">'+model+'</a></p>'+
  '<h2>Using the example sketch</h2>'+body+'</article></main></body></html>');
 const part={model,manufacturer:example.manufacturer,sourceUrl:example.url,interfaceQuote:example.statements.join(' ')};
 const calls=[];
 return {bytes,part,calls,run:(observed=[example.url])=>
  verifyIntakeInterfaceSource(part,observed,{fetchSource:async url=>{
   calls.push(url);assert.equal(url,example.url);return {url,bytes,type:'text/html'};
  }})};
}

test('an exclusive page scope can identify the model of four contiguous highlighted source lines',async()=>{
 for(const example of [pressure,encoder]){
  const f=guide(example),result=await f.run();
  assert.equal(result.status,'verified',result.reason);
  assert.equal(result.model,f.part.model);assert.equal(result.sourceUrl,example.url);
  assert.equal(result.interfaceQuote,f.part.interfaceQuote);
  assert.equal(result.sourceSha256,createHash('sha256').update(f.bytes).digest('hex'));
  assert.deepEqual(f.calls,[example.url]);
 }
});

test('a related product link cannot bind the example to a neighboring model or replace an exclusive page scope',async()=>{
 for(const intro of [
  'This tutorial only applies to the PX-38 Mini Plus.',
  'This tutorial only applies to the PX-39 Mini.',
  'This tutorial demonstrates the PX-38 Mini.',
  'The example here only applies to the PX-38 Mini or the PX-38 Mini Plus.',
  'This tutorial only applies to the PX-38 Mini.</p><p>This tutorial only applies to the PX-38 Mini Plus.'
 ]){
  const f=guide(pressure,{intro});
  assert.equal((await f.run()).status,'unverified',intro);
 }
});

test('all four highlighted lines must appear together and in order inside a single code block',async()=>{
 const lines=pressure.statements;
 const incomplete=lines.map((_line,index)=>highlighted(lines.filter((_s,i)=>i!==index)));
 const commentsInProse='<p>'+lines[0]+'</p>'+highlighted(lines.slice(1));
 const separateComment=highlighted(lines.slice(0,1))+highlighted(lines.slice(1));
 const blocks=highlighted(lines.slice(0,2))+highlighted(lines.slice(2));
 const reordered=highlighted([lines[0],lines[2],lines[1],lines[3]]);
 for(const body of [...incomplete,commentsInProse,separateComment,blocks,reordered]){
  const f=guide(pressure,{body});
  assert.equal((await f.run()).status,'unverified',body);
 }
});

test('an unobserved tutorial cannot supply page-level evidence',async()=>{
 const f=guide(encoder),result=await f.run([]);
 assert.equal(result.status,'unverified');assert.deepEqual(f.calls,[]);
});
