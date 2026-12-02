import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverSelectionDocument} from './selection-document-recovery.mjs';

const manual='https://manufacturer.example/guide',merchant='https://seller.example/unavailable',alternative='https://maker.example/order',invented='https://unknown.example/other';
const claim={model:'Gauge V3.1',orderIdentity:{productName:'Gauge',orderCode:'G41',revision:'V3.1'},sourceUrl:manual,orderSourceUrl:merchant};
const signal=new AbortController().signal;
const env={OPENAI_MODEL:'fixture',OPENAI_API_KEY:'fixture'};
const packet=()=>Response.json({status:'completed',model:'fixture',output:[
 {type:'web_search_call',status:'completed',action:{type:'search',query:'fixture',sources:[{url:alternative}]}},
 {type:'message',content:[{type:'output_text',text:JSON.stringify({urls:[invented,alternative]})}]}]});

test('one linked field is repaired through a witnessed public document and its stored lead can be resumed',async()=>{
 const documentLeads={},seen=[],checked=[];let searches=0,saved=0;
 const read=async (c,urls)=>{
  seen.push(c);assert.deepEqual(c.orderIdentity,claim.orderIdentity);assert.equal(c.sourceUrl,manual);
  if(c.orderSourceUrl===merchant)return {status:'unverified',detail:'ordering page returned HTTP 403',
   failedDocuments:[{role:'ordering',url:merchant,reason:'source-unreadable',detail:'HTTP 403'}]};
  assert.equal(c.orderSourceUrl,alternative);assert.ok(urls.has(alternative));assert.ok(!urls.has(invented));checked.push(c.orderSourceUrl);
  return {status:'verified',sourceUrl:manual};
 };
 const send=async(_url,options)=>{
  const body=JSON.parse(options.body);searches++;assert.equal(body.text.format.name,'part_selection_document_replacement');
  assert.equal(JSON.parse(body.input).failedUrl,merchant);return packet();
 };
 const config={documentLeads,onDocumentProgress:async()=>{saved++;}};
 for(let i=0;i<2;i++){
  const run=recoverSelectionDocument(read,env,send,signal,config);
  const result=await run(claim,new Set([manual,merchant]));
  assert.equal(result.status,'verified');assert.deepEqual(result.replacedDocument,{role:'ordering',from:merchant,to:alternative});
 }
 assert.equal(searches,1);assert.equal(saved,1);assert.equal(checked.length,2);assert.equal(seen.length,4);
});

test('an alternate page with no evidence for the ordered revision cannot clear the failed field',async()=>{
 const missing={status:'unverified',detail:'unreachable',failedDocuments:[{role:'technical',url:manual,reason:'source-unreadable',detail:'HTTP 403'}]};
 const read=async c=>{assert.equal(c.orderSourceUrl,merchant);return c.sourceUrl===manual?missing:{status:'unverified',reason:'document-review-insufficient',detail:'Only V2 is documented.'};};
 const result=await recoverSelectionDocument(read,env,async()=>packet(),signal)(claim,new Set([manual,merchant]));
 assert.equal(result.status,'unverified');assert.match(result.detail,/Only V2/);
});

test('a readable sales page that names the base model but omits the ordered configuration is replaced as an ordering source',async()=>{
 const original={...claim,requiredInterface:'Raw sensor samples'};
 const read=async c=>{
  assert.equal(c.sourceUrl,manual);
  if(c.orderSourceUrl===alternative)return {status:'verified',sourceUrl:manual};
  return {status:'unverified',reason:'document-review-insufficient',reading:{missingEvidence:'ordering',
   identity:[{sourceUrl:merchant}],physicalInterface:[{sourceUrl:manual}],reason:'The catalog names the family without specifying this kit.'}};
 };
 const send=async(_url,opts)=>{
  const input=JSON.parse(JSON.parse(opts.body).input);assert.equal(input.failedUrl,merchant);
  assert.match(input.missing,/订货/);return packet();
 };
 const output=await recoverSelectionDocument(read,env,send,signal)(original,[manual,merchant]);
 assert.equal(output.status,'verified');assert.equal(output.replacedDocument.role,'ordering');
});

test('a confirmed ordering identity with a missing interface parameter gets a new manual and keeps the first guide',async()=>{
 const original={...claim,requiredInterface:'The sample clock supports 40 kHz.'};
 const shortfall={reason:'document-review-insufficient',detail:'The guide omits clock rates.',
  reading:{identity:[{sourceUrl:merchant}],reason:'The guide omits clock rates.'}};
 let searches=0;
 const read=async (c,seen)=>{
  if(c.sourceUrl===manual)return shortfall;
  assert.equal(c.supplementalSourceUrl,manual);assert.equal(c.orderSourceUrl,merchant);assert.equal(c.requiredInterface,original.requiredInterface);
  assert.equal(c.sourceUrl,alternative);assert.equal(c.interfaceQuote,'');assert.ok(seen.has(alternative));
  return {status:'verified',sourceUrl:alternative};
 };
 const send=async(_url,opts)=>{
  const input=JSON.parse(JSON.parse(opts.body).input);searches++;assert.equal(input.failure,shortfall.detail);
  assert.equal(input.interfaceNeeded,original.requiredInterface);return packet();
 };
 const config={documentLeads:{}};
 for(let i=0;i<2;i++)assert.equal((await recoverSelectionDocument(read,env,send,signal,config)(original,[manual,merchant])).status,'verified');
 assert.equal(searches,1);
 for(const result of [{...shortfall,reason:'document-review-conflict'}, {...shortfall,reading:{identity:[]}}]){
  assert.equal(await recoverSelectionDocument(async()=>result,env,()=>assert.fail('no search'),signal)(original,[manual,merchant]),result);
 }
});
