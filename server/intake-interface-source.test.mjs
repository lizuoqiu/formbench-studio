import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {verifyIntakeInterfaceSource} from './intake-interface-source.mjs';
import {verifyPartSelectionSource} from './part-selection-source.mjs';

const url='https://vendor.example/kits/modules',component='Delta L4',quote='Pin SIG goes high when the lever is pressed.';
const part={model:component,interfaceQuote:quote,sourceUrl:url};
function page(html){
 const bytes=Buffer.from('<html><main>'+html+'</main></html>'),calls=[];
 return {bytes,calls,options:{fetchSource:async request=>{calls.push(request);return {url:request,bytes};}}};
}

test('early routes can establish an interface in a named section without creating formal procurement evidence',async()=>{
 const doc=page('<h1>Starter kit manual</h1><h3>Delta L4</h3><h4>Wiring</h4><p>'+quote+'</p><h3>Delta L8</h3><p>Other hardware</p>');
 const verified=await verifyIntakeInterfaceSource(part,[url],doc.options);
 assert.equal(verified.status,'verified');assert.equal(verified.reason,'component-section-matched');
 assert.equal(verified.sourceTitle,component);assert.equal(verified.interfaceQuote,quote);
 assert.ok(verified.quoteContext.includes(quote));
 assert.equal(verified.sourceSha256,createHash('sha256').update(doc.bytes).digest('hex'));
 assert.deepEqual(doc.calls,[url]);
 assert.notEqual((await verifyPartSelectionSource(part,[url],doc.options)).status,'verified');
});

test('a clearly model-specific development manual can document I/O in its technical subsection',async()=>{
 for(const heading of ['Getting Started with Delta L4','Delta L4 开发手册']){
  const doc=page('<h1>'+heading+'</h1><h2>Digital inputs</h2><p>'+quote+'</p>');
  assert.equal((await verifyIntakeInterfaceSource(part,[url],doc.options)).status,'verified',heading);
 }
});

test('an existing single-product technical resource retains its verification',async()=>{
 const doc=page('<h1>Delta L4</h1><h2>Downloadable resources</h2><p>'+quote+'</p>');
 assert.equal((await verifyPartSelectionSource(part,[url],doc.options)).status,'verified');
 assert.equal((await verifyIntakeInterfaceSource(part,[url],doc.options)).status,'verified');
});

test('a neighbor, different revision, generic API page, unrelated list, or pasted-together passage cannot certify an interface',async()=>{
 const cases=[
  '<h1>Starter kit</h1><h2>Delta L4</h2><p>Use pins P1 and P2.</p><h2>Delta L8</h2><p>'+quote+'</p>',
  '<h1>Delta L4</h1><h2>Delta L8</h2><p>'+quote+'</p>',
  '<h1>Starter kit</h1><h2>Delta L4 Pro</h2><p>'+quote+'</p>',
  '<h1>Read a digital input</h1><p>See also the Delta L4.</p><p>'+quote+'</p>',
  '<h1>Other equipment</h1><h2>Related products</h2><h3>Delta L4</h3><p>'+quote+'</p>',
  '<h1>Starter kit</h1><h2>Delta L4</h2><p>Pin SIG goes high</p><p>when the lever is pressed.</p>',
  '<h1>Kit manual</h1><h2>Delta range</h2><p>L4</p><p>'+quote+'</p>'
 ];
 for(const html of cases){
  const result=await verifyIntakeInterfaceSource(part,[url],page(html).options);
  assert.equal(result.status,'unverified',html);
 }
 const doc=page('<h1>Delta L4</h1><p>'+quote+'</p>');
 assert.equal((await verifyIntakeInterfaceSource(part,[],doc.options)).reason,'url-not-observed');
 assert.deepEqual(doc.calls,[]);
});

test('only transient download failures retry once, using the same public URL and a longer bounded deadline',async()=>{
 for(const [address,budget] of [[url,45000],[url+'/manual.pdf',360000]]){
  const doc=page('<h1>Delta L4</h1><p>'+quote+'</p>'),calls=[];
  const input={...part,sourceUrl:address};
  const result=await verifyIntakeInterfaceSource(input,[address],{fetchSource:async(current,options)=>{
   calls.push([current,options.timeoutMs]);if(calls.length===1)throw new DOMException('Slow transfer','TimeoutError');
   return {bytes:doc.bytes,url:current};
  }});
  assert.deepEqual(calls,[[address,15000],[address,budget]]);assert.equal(result.status,'verified');
 }
 for(const [error,expected] of [[Object.assign(Error('Document not found'),{status:404}),1],
  [Object.assign(Error('Gateway unavailable'),{status:503}),2],[Object.assign(Error('Connection reset'),{code:'ECONNRESET'}),2],
  [Error('The document exceeds the permitted size.'),1]]){
  let calls=0;
  const result=await verifyIntakeInterfaceSource(part,[url],{fetchSource:async()=>{calls++;throw error;}});
  assert.equal(result.reason,'source-unreadable');assert.equal(calls,expected);
 }
});

test('aborting the caller never starts a longer source retry',async()=>{
 const controller=new AbortController();let calls=0;
 await assert.rejects(verifyIntakeInterfaceSource(part,[url],{signal:controller.signal,fetchSource:async()=>{
  calls++;controller.abort();throw new DOMException('Timeout','TimeoutError');
 }}),{name:'AbortError'});
 assert.equal(calls,1);
});

test('HTML binds a separately printed maker to the exact component heading',async()=>{
 const content=maker=>'<h1>Kit manual</h1><h2>AX-40 Board</h2><p>Manufacturer: '+maker+'.</p><h3>Wiring</h3><p>'+quote+'</p>';
 const check=(model,html)=>verifyIntakeInterfaceSource({...part,model},[url],page(html).options);
 const evidence=await check('Vela Devices AX-40 Board',content('Vela Devices'));
 assert.equal(evidence.status,'verified');assert.equal(evidence.sourceTitle,'AX-40 Board');
 const negatives=[
  ['Nacre AX-40 Board',content('Vela Devices')],
  ['Vela AX-40 Board',content('Vela Devices')],
  ['Vela Devices AX-40 Board Rev. B',content('Vela Devices')],
  ['Vela Devices AX-40 Board','<h1>Manual</h1><h2>AX-41 Board</h2><p>Manufacturer: Vela Devices.</p><h2>AX-40 Board</h2><p>'+quote+'</p>'],
  ['Vela Devices AX-40 Board',content('Vela Devices').replace('<h3>Wiring','<p>Manufacturer: Nacre.</p><h3>Wiring')],
  ['Vela Devices AX-40 Board',content('Vela Devices').replace('Manufacturer:','Works with')]
 ];
 for(const [model,html] of negatives)assert.equal((await check(model,html)).status,'unverified');
});

test('decorative heading links and hidden icons preserve case-specific part identity',async()=>{
 const check=(label,model='AX-40 Board')=>verifyIntakeInterfaceSource({...part,model},[url],page('<h1>Kit manual</h1><h2>'+label+'</h2><p>'+quote+'</p>').options);
 for(const icon of ['<a class="headerlink" href="#board"></a>','<a href="#board">&#xf0c1;</a>',
  '<span aria-hidden="true">🔗</span>','<svg aria-hidden="true"><path d="x"></path></svg>']){
  assert.equal((await check('AX-40 Board'+icon)).status,'verified',icon);
 }
 for(const qualifier of ['<a class="headerlink" href="#rev"> Rev. B</a>','<span aria-hidden="true"> Pro</span>']){
  assert.equal((await check('AX-40 Board'+qualifier)).status,'unverified',qualifier);
 }
 assert.equal((await check('AX-40 Board<a href="#previous"></a>','AX-41 Board')).status,'unverified');
});

test('nested component inventories bind to the documented board but not a sibling or a joined pair of cells',async()=>{
 const contents='<h1>Delta L4</h1><h2>Getting Started</h2><h3>Description of Components</h3><table><tr><th>Part</th><th>Function</th></tr><tr><td>Lever</td><td>'+quote+'</td></tr></table>';
 const check=async html=>verifyIntakeInterfaceSource(part,[url],page(html).options);
 assert.equal((await check(contents)).status,'verified');
 assert.equal((await check(contents.replace('<h3>Description','<h3>Delta L8</h3><h4>Description').replace('Components</h3>','Components</h4>'))).status,'unverified');
 assert.equal((await check(contents.replace('goes high when','goes high</td><td>when'))).status,'unverified');
});
