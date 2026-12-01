import assert from 'node:assert/strict';
import test from 'node:test';
import {readTechnicalDocument,technicalPageLimit} from './technical-document.mjs';
import {readPdfRanges} from './pdf-transfer.mjs';

test('technical PDFs may exceed the page budget, while HTML and oversized PDFs are rejected',async()=>{
  const bytes=Buffer.alloc(technicalPageLimit+1024);
  bytes.write('%PDF-1.7');
  const resource=await readTechnicalDocument('https://maker.example/handbook.pdf#page=18',{
    fetchSource:async(_url,options)=>{
      assert.ok(options.limit>=bytes.length);
      assert.ok(options.pdfLimit<64*1024*1024);
      return {bytes};
    }
  });
  assert.equal(resource.bytes,bytes);
  bytes.write('<html>  ');
  await assert.rejects(readTechnicalDocument('https://maker.example/handbook.pdf',{fetchSource:async()=>({bytes})}),{code:'FORMBENCH_SOURCE_SIZE'});
  const tooLarge=Buffer.alloc(32*1024*1024+1);tooLarge.write('%PDF-');
  await assert.rejects(readTechnicalDocument('https://maker.example/manual',{fetchSource:async()=>({bytes:tooLarge})}),{code:'FORMBENCH_SOURCE_SIZE'});
});

test('parallel manual download checks every byte range and falls back to the open response on version changes',async()=>{
 const bytes=Buffer.alloc(technicalPageLimit+4097),etag='"guide-v4"';
 for(let i=0;i<bytes.length;i+=128)bytes[i]=i%251;
 const original=()=>new Response('original',{headers:{etag,'Accept-Ranges':'bytes'}});
 for(const changeVersion of [false,true]){
  let reads=0;
  const fetcher=async(_url,{headers})=>{
   assert.equal(headers['If-Match'],etag);
   const [,a,b]=/bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);reads++;
   return new Response(bytes.subarray(a,b+1),{status:206,headers:{
    etag:changeVersion&&a?'"new"':etag,'content-range':'bytes '+a+'-'+b+'/'+bytes.length}});
  };
  const input=original(),data=await readPdfRanges(input,new URL('https://maker.example/manual.pdf'),{fetcher,signal:new AbortController().signal},bytes.length);
  if(changeVersion){assert.equal(data,null);assert.equal(await input.text(),'original');}
  else {assert.ok(data.equals(bytes));assert.ok(reads>1);}
 }
});
