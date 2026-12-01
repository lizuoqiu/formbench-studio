const blockSize=512*1024;

// Some document CDNs throttle an individual response. All ranges must
// belong to the same published file; the original response stays available
// when the origin does not honour a range or changes the document.
export async function readPdfRanges(response,url,{fetcher,signal},length){
 const etag=response.headers.get('etag'),encoding=response.headers.get('content-encoding');
 if(!Number.isSafeInteger(length)||length<=6*1024*1024||!etag?.startsWith('"')||
    response.headers.get('accept-ranges')?.toLowerCase()!=='bytes'||encoding&&encoding!=='identity')return null;
 const work=new AbortController(),bounded=AbortSignal.any([signal,work.signal]);
 const file=Buffer.allocUnsafe(length);
 async function read(start){
  const end=Math.min(start+blockSize,length)-1;
  const part=await fetcher(url,{signal:bounded,redirect:'manual',headers:{
   'User-Agent':'Formbench/1.0 hardware-reference','Accept-Encoding':'identity','Range':'bytes='+start+'-'+end,'If-Match':etag
  }});
  if(part.status!==206||part.headers.get('etag')!==etag||part.headers.get('content-range')!=='bytes '+start+'-'+end+'/'+length){
   await part.body?.cancel();throw Error('分段响应与原文件不一致。');
  }
  let offset=start;
  for await(const bytes of part.body){
   if(bytes.length>end+1-offset)throw Error('分段响应长度不一致。');
   file.set(bytes,offset);offset+=bytes.length;
  }
  if(offset!==end+1)throw Error('分段响应未完成。');
 }
 try{
  await read(0);
  let next=blockSize;
  async function worker(){
   while(next<length){const start=next;next+=blockSize;await read(start);}
  }
  await Promise.all(Array.from({length:6},worker));
  await response.body?.cancel();return file;
 }catch{
  work.abort();signal.throwIfAborted();return null;
 }
}
