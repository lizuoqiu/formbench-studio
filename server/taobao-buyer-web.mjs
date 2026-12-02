import {existsSync} from 'node:fs';
import {catalogMessages,searchUrl,taobaoDetailUrl} from './taobao-catalog.mjs';
import {containsOrderCode} from './documented-part-identity.mjs';
import {openBuyerWindow,readBuyerPage,readBuyerVariants} from './taobao-chrome.mjs';
import {track} from './run-events.mjs';

const manual=new Set(['login-required','verification-required','browser-attention-required']);
const gated=new Set([...manual,'browser-unavailable','browser-permission-required']);
export function createBuyerLookup({open=openBuyerWindow,read=readBuyerPage}={}){
 let queue=Promise.resolve();
 let waitingWindow;
 async function lookup(query,env,signal,{details=true,orderCode='',detailLinks,variantQuery}={}){
  const url=searchUrl(query);
  const result=(status,fields={})=>({channel:'taobao',scope:'buyer-web',status,reason:catalogMessages[status],searchUrl:url,candidates:[],...fields});
  let window;
  try{
   signal?.throwIfAborted();
   if(waitingWindow){
    const current=await waitingWindow.window.sample(waitingWindow.url,signal);
    if(manual.has(current.status))return result(current.status);
    if(current.status!=='browser-unavailable')window=waitingWindow.window;
   }
   waitingWindow=undefined;
   window||=await open(signal);
   const fetchPage=(target,stage)=>read(window,target,signal,{notify:row=>track(env,'taobao.page',{stage,...row})});
   const saved=[...new Set((detailLinks||[]).map(taobaoDetailUrl).filter(Boolean))].slice(0,4);
   const first=saved.length?{status:'candidates',attempts:0,candidates:saved.map(url=>({
    url,title:'',itemId:new URL(url).searchParams.get('id'),variants:[],variantStatus:'unchecked'
   }))}:await fetchPage(url,'search');
   if(first.status!=='candidates'){
    if(manual.has(first.status))waitingWindow={window,url};
    return result(first.status,{attempts:first.attempts});
   }
   const candidates=first.candidates;
   let detailStatus='unchecked',detailReads=0,detailAttempts=0;
   if(details){
    const ranked=[...candidates];
    if(orderCode)ranked.sort((a,b)=>Number(containsOrderCode(b.title,orderCode))-Number(containsOrderCode(a.title,orderCode)));
    const statuses=[];
    for(const item of ranked.slice(0,8)){
     if(detailReads>=4&&(!orderCode||!containsOrderCode(item.title,orderCode)))break;
     const detail=await fetchPage(item.url,'detail');
     detailReads++;detailAttempts+=detail.attempts||1;
     const verifiedUrl=taobaoDetailUrl(detail.url);
     item.variantStatus=detail.status==='listed'?'unconfirmed':detail.status;
     if(detail.status==='listed'&&detail.variant?.skuId&&verifiedUrl&&new URL(verifiedUrl).searchParams.get('id')===item.itemId){
      item.url=detail.url;item.title=detail.title;item.variants=[detail.variant];
      item.variantStatus='listed';
     }
     if(variantQuery&&verifiedUrl&&new URL(verifiedUrl).searchParams.get('id')===item.itemId&&['listed','unconfirmed'].includes(detail.status)){
      const extra=await readBuyerVariants(window,detail,variantQuery,signal);
      if(extra.variants.length){
       item.title=detail.title;item.variants=[...new Map([...item.variants,...extra.variants].map(v=>[v.skuId,v])).values()];
       item.variantStatus='listed';track(env,'taobao.variants',{stage:'detail',count:extra.variants.length});
      }
      if(gated.has(extra.status)){
       if(manual.has(extra.status))waitingWindow={window,url:item.url};
       statuses.push(extra.status);break;
      }
     }
     statuses.push(item.variantStatus);
     if(gated.has(detail.status)){
      if(manual.has(detail.status))waitingWindow={window,url:item.url};
      break;
     }
    }
    detailStatus=statuses.includes('listed')?'ok':statuses.find(s=>gated.has(s)||s==='temporarily-unavailable')||'unconfirmed';
   }
   return result('candidates',{candidates,detailStatus,attempts:first.attempts,detailReads,detailAttempts});
  }catch(error){
   signal?.throwIfAborted();
   return result(/-1743|not authorized|not permitted/i.test(error.stderr||error.message)?'browser-permission-required':'browser-unavailable');
  }finally{if(window&&window!==waitingWindow?.window)await window.close().catch(()=>{});}
 }
 return (...args)=>{
  const run=queue.then(()=>lookup(...args));
  queue=run.catch(()=>{});
  return run;
 };
}
export function localProcurementEnv(env){
 const scoped={...env,FORMBENCH_PROCUREMENT_CHANNEL:'taobao'};
 if(process.platform==='darwin'&&env.FORMBENCH_TAOBAO_BUYER_BROWSER!=='0'&&existsSync('/Applications/Google Chrome.app')&&existsSync('/usr/bin/swiftc')){
  scoped.FORMBENCH_TAOBAO_BUYER_LOOKUP=createBuyerLookup();
 }
 return scoped;
}
