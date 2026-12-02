import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createHardwareDocumentReader} from './hardware-document-review.mjs';
import {documentPassages} from './document-reading-passages.mjs';
import {engineeringIntake,selectionUserContext} from './part-selection.mjs';
import {prototypeEnvironment} from './device-connection.mjs';

const order='https://factory.example/variants',manual='https://factory.example/handbook';
const claim={model:'Tide Gauge 20, TG20-R',orderIdentity:{manufacturer:'Tide Instruments',productName:'Tide Gauge 20',orderCode:'TG20-R'},
 sourceUrl:manual,orderSourceUrl:order,interfaceQuote:'paraphrase, not an exact quotation',projectWork:'Read water level over the bus.'};
const html={
 [manual]:'<main><h2>Tide Instruments — Gauge handbook</h2><table><tr><th>Model</th><th>Interface</th></tr><tr><td>Gauge 20</td><td>Read water level via I²C</td></tr><tr><td>Gauge 40</td><td>Analog only</td></tr></table><h1>Technical library</h1></main>',
 [order]:'<h1>{{currentProduct}}</h1><section><p>Tide Instruments</p><table><tr><th>Order</th><th>Configuration</th></tr><tr><td>TG20-R</td><td>Tide Gauge 20</td></tr><tr><td>TG40-A</td><td>Tide Gauge 40</td></tr></table></section>'};
const signal=new AbortController().signal,fetchSource=async url=>({url,bytes:Buffer.from(html[url])});
const find=(docs,s)=>docs.flatMap(d=>d.passages).find(p=>p.text.includes(s)).choice;
const judge=input=>({decision:'supported',manufacturer:'Tide Instruments',reason:'The order row maps this code to Gauge 20 and the applicable row specifies the digital interface.',
 identityRefs:[find(input.documents,'TG20-R | Tide Gauge 20')],interfaceRefs:[find(input.documents,'Gauge 20 | Read water level via I²C')]});
test('an independent reader sees the original multi-variant order table and earlier technical section and supplies actual quotes from two sources',async()=>{
 let calls=0;
 const read=createHardwareDocumentReader({},null,signal,{fetchSource,assess:(input,guide)=>{
  calls++;assert.equal(guide.skill.name,'hardware-document-reader');assert.equal(input.claim.projectWork,claim.projectWork);
  assert.ok(input.documents.every(doc=>doc.passages.some(row=>row.text.includes(' | '))));return judge(input);
 }});
 const checked=await read(claim,[order,manual]);
 assert.equal(checked.status,'verified');assert.equal(checked.interfaceQuote,'Gauge 20 | Read water level via I²C');
 assert.equal(checked.reading.identity[0].sourceUrl,order);
 assert.equal(checked.reading.physicalInterface[0].sourceSha256,createHash('sha256').update(html[manual]).digest('hex'));
 await read(claim,[manual,order]);assert.equal(calls,1);
});
test('absent URLs, invented passage IDs, and citations to the wrong supplied document do not receive verification',async()=>{
 let reads=0;const load=async url=>{reads++;return fetchSource(url);};
 const a=createHardwareDocumentReader({},null,signal,{fetchSource:load,assess:()=>assert.fail()});
 assert.equal((await a(claim,[manual])).reason,'url-not-observed');assert.equal(reads,0);
 for(const manipulate of [v=>({...v,interfaceRefs:['D1:100000']}),v=>({...v,interfaceRefs:['D1:31打']}),v=>({...v,interfaceRefs:[200000]}),v=>({...v,identityRefs:v.interfaceRefs}),v=>({...v,technicalAnchor:v.identityRefs[0]}),v=>({...v,orderingAnchor:null})]){
  const read=createHardwareDocumentReader({},null,signal,{fetchSource:load,assess:input=>manipulate(judge(input))});
  assert.equal((await read(claim,[order,manual])).reason,'document-review-invalid');
 }
});

test('at intake, an independently cited model heading and its physical output can stand on their own before a package is chosen',async()=>{
 const board='Acme Env-21',page='<main><h1>Bus output for Acme Env-21</h1><p>The serial port transmits a sample to a host.</p><p>See other products.</p></main>';
 const part={model:board,sourceUrl:manual,projectWork:'Receive samples from this model.',evidenceScope:'model-interface'};
 let heading=true;
 const read=createHardwareDocumentReader({},null,signal,{fetchSource:async url=>({url,bytes:Buffer.from(page)}),assess:input=>({
  decision:'supported',manufacturer:'Acme',reason:'The guide identifies the board and documents its sample output.',
  orderingAnchor:null,technicalAnchor:find(input.documents,'serial port transmits'),
  identityRefs:[find(input.documents,heading?board:'See other products')],interfaceRefs:[find(input.documents,'serial port transmits')]
 })});
 const result=await read(part,[manual]);assert.equal(result.status,'verified');assert.equal(result.reading.scope,'model-interface');
 assert.match(result.interfaceQuote,/serial port transmits/);
 assert.equal((await read({...part,orderIdentity:{orderCode:'ENV-21-A'}},[manual])).reason,'document-review-invalid');
 heading=false;
 assert.equal((await read({...part,model:'Acme Env-22'},[manual])).reason,'document-review-invalid');
});

test('live review anchors each primary reference in its own document and can use both documents for physical evidence',async()=>{
 const send=async(_url,opts)=>{
  const body=JSON.parse(opts.body),input=JSON.parse(body.input),fields=body.text.format.schema.properties;
  for(const [key,doc] of [['orderingAnchor',input.documents.at(-1)],['technicalAnchor',input.documents[0]]]){
   assert.deepEqual(fields[key].anyOf,[{type:'integer',minimum:doc.passages[0].choice,maximum:doc.passages.at(-1).choice},{type:'null'}]);
  }
  for(const key of ['interfaceRefs','identityRefs'])assert.deepEqual(fields[key].items,{type:'integer',minimum:1,maximum:input.documents.at(-1).passages.at(-1).choice});
  const answer=judge(input);
  const value={...answer,orderingAnchor:answer.identityRefs[0],technicalAnchor:answer.interfaceRefs[0],interfaceRefs:[find(input.documents,'TG20-R includes a 2.4 GHz data radio')]};
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 };
 const read=createHardwareDocumentReader({OPENAI_API_KEY:'fixture'},send,signal,{fetchSource:async url=>({url,bytes:Buffer.from(html[url]+(url===order?'<p>TG20-R includes a 2.4 GHz data radio.</p>':''))})});
 const actual=await read({...claim,projectWork:'Read water level and transmit the samples.'},[manual,order]);
 assert.equal(actual.status,'verified');
 assert.deepEqual(actual.reading.physicalInterface.map(row=>row.sourceUrl),[manual,order]);
});
test('a reviewer may report contrary specs or insufficient material without claiming incompatibility or authorising a purchase',async()=>{
 for(const [decision,expected] of [['conflict','document-review-conflict'],['insufficient','document-review-insufficient']]){
  const read=createHardwareDocumentReader({},null,signal,{fetchSource,assess:input=>{
   const a=judge(input);return {...a,decision,interfaceRefs:[],reason:'This order is Gauge 20; the analog output was specified for Gauge 40.'};
  }});
  const r=await read({...claim,projectWork:'The ordered unit must supply analog output.'},[order,manual]);
  assert.equal(r.status,'unverified');assert.equal(r.reason,expected);assert.ok(r.reading.identity.length);
 }
});
test('a targeted parameter lookup can cite three witnessed documents without moving the order anchor',async()=>{
 const extra='https://factory.example/sample-clock';
 const send=async(_url,opts)=>{
  const body=JSON.parse(opts.body),input=JSON.parse(body.input),answer=judge(input),ref=find(input.documents,'Gauge 20 sample clock supports 40 kHz');
  assert.equal(input.documents.length,3);
  assert.deepEqual(body.text.format.schema.properties.orderingAnchor.anyOf[0],{type:'integer',minimum:input.documents[1].passages[0].choice,maximum:input.documents[1].passages.at(-1).choice});
  const value={...answer,technicalAnchor:ref,orderingAnchor:answer.identityRefs[0],interfaceRefs:answer.interfaceRefs};
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 };
 const read=createHardwareDocumentReader({OPENAI_API_KEY:'fixture'},send,signal,{fetchSource:url=>url===extra?
  {url,bytes:Buffer.from('<p>Gauge 20 sample clock supports 40 kHz</p>')}:fetchSource(url)});
 const part={...claim,sourceUrl:extra,supplementalSourceUrl:manual};
 assert.equal((await read(part,[extra,order])).reason,'url-not-observed');
 const result=await read(part,[extra,order,manual]);
 assert.equal(result.status,'verified');assert.deepEqual(result.reading.physicalInterface.map(x=>x.sourceUrl),[extra,manual]);
 assert.equal(result.reading.identity[0].sourceUrl,order);
});
test('a denied ordering page identifies the failed role without discarding the readable technical page',async()=>{
 const reads=[];
 const read=createHardwareDocumentReader({},null,signal,{fetchSource:async url=>{
  reads.push(url);if(url===order)throw Error('资料下载返回 HTTP 403');return fetchSource(url);
 },assess:()=>assert.fail()});
 const result=await read(claim,[order,manual]);
 assert.equal(result.reason,'source-unreadable');assert.deepEqual(result.failedDocuments,[{role:'ordering',url:order,reason:'source-unreadable',detail:'HTTP 403'}]);
 await read(claim,[order,manual]);assert.equal(reads.filter(u=>u===manual).length,1);
});
test('a component review gets its own duty while the downstream transfer stays visible for system acceptance',async()=>{
 let seen=false;
 const send=async(_url,opts)=>{
  const body=JSON.parse(opts.body),input=JSON.parse(body.input);seen=true;
  assert.equal(input.claim.componentDuty,'Gauge output to the gateway');
  assert.match(input.claim.requiredInterface,/gateway sends the result to the dashboard/);
  assert.match(body.instructions,/本件亲自参与的每一跳/);
  const value={...judge(input),reason:'The gauge exposes I²C to the gateway; gateway-to-dashboard delivery needs separate verification.'};
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 };
 const read=createHardwareDocumentReader({OPENAI_API_KEY:'fixture'},send,signal,{fetchSource});
 const checked=await read({...claim,componentDuty:'Gauge output to the gateway',requiredInterface:'Sensor to gateway; gateway sends the result to the dashboard.'},[order,manual]);
 assert.ok(seen);assert.equal(checked.status,'verified');assert.match(checked.reading.reason,/separate verification/);
});
test('long documents expose omission and include an exact order row late in the page with adjacent headings',async()=>{
 const text='<main>'+Array.from({length:600},(_,i)=>'<p>Catalogue page entry '+i+': generic exchangeable spare parts and various accessories.</p>').join('')+
  '<p>Capacity and order numbers</p><p>TG20-R | Tide Gauge 20</p><p>Gauge 40 is a different variant</p></main>';
 const d=await documentPassages({url:order,bytes:Buffer.from(text)},'D1',claim,{characterBudget:2500});
 assert.equal(d.partial,true);assert.ok(d.passages.some(p=>p.text==='TG20-R | Tide Gauge 20'));
 assert.ok(d.passages.some(p=>p.text==='Capacity and order numbers'));
});
test('signed user experience terms survive repeated engineering handoff without conflating prototype assumptions with requirements',()=>{
 const requirements=[{id:'when',kind:'constraint',text:'收取计数',acceptance:'到约定时间可查看。',sourceIds:['turn:1']}];
 const terms=[{requirementId:'when',sourceId:'turn:1',quote:'不用我过去按按钮就发到手机'}];
 const brief={version:1,routes:[],requirements,outcome:{experienceTerms:terms}};
 const engineering=engineeringIntake(engineeringIntake(brief));assert.deepEqual(engineering.experienceTerms,terms);
 const received=selectionUserContext({intake:engineering,history:[]});
 assert.equal(received.prototypeEnvironment,prototypeEnvironment);assert.deepEqual(received.intake.requirements,requirements);
 assert.equal(received.intake.experienceTerms[0].quote,terms[0].quote);
});
