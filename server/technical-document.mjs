// Photo-rich engineering manuals can be much larger than their extracted text.
export const technicalPageLimit=6*1024*1024;
const pdfLimit=32*1024*1024;
const pdfSignature=bytes=>bytes?.subarray(0,5).toString()==='%PDF-';
export function readableDocumentBytes(bytes){
  return Boolean(bytes?.length&&bytes.length<=(pdfSignature(bytes)?pdfLimit:technicalPageLimit));
}
export async function readTechnicalDocument(url,{fetchSource,signal,timeoutMs}={}){
  const namedPdf=/\.pdf$/i.test(new URL(url).pathname);
  const budget=timeoutMs??(namedPdf?600000:20000);
  const deadline=AbortSignal.timeout(budget);
  const bounded=signal?AbortSignal.any([signal,deadline]):deadline;
  const get=fetchSource??(await import('./source-files.mjs')).sourceFetch;
  const resource=await get(url,{signal:bounded,timeoutMs:budget,limit:namedPdf?pdfLimit:technicalPageLimit,pdfLimit});
  if(!resource?.bytes?.length)throw Error('资料没有可读内容。');
  if(!readableDocumentBytes(resource.bytes))throw Object.assign(Error('资料超过该文档类型的大小限制。'),{code:'FORMBENCH_SOURCE_SIZE'});
  return resource;
}
