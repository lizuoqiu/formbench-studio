import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {searchUrl,taobaoDetailUrl} from './taobao-catalog.mjs';

const execute=promisify(execFile);
const windowScript=fileURLToPath(new URL('taobao-window.jxa',import.meta.url));
const reader=fileURLToPath(new URL('taobao-visible-page.swift',import.meta.url));
let compiled;
function pageReader(){
 if(!compiled){
  const dir=mkdtempSync(join(tmpdir(),'formbench-taobao-reader-')),bin=join(dir,'read-page');
  const clean=()=>rmSync(dir,{recursive:true,force:true});
  compiled=execute('/usr/bin/swiftc',[reader,'-o',bin],{timeout:60000}).then(()=>{
   process.once('exit',clean);return bin;
  },error=>{compiled=undefined;clean();throw error;});
 }
 return compiled;
}
async function windowCommand(action,handle,url='',signal){
 const args=['-l','JavaScript',windowScript,action,handle?.windowId||'',handle?.tabId||'',url];
 const {stdout}=await execute('/usr/bin/osascript',args,{signal,timeout:12000,maxBuffer:65536});
 return stdout.trim()?JSON.parse(stdout):null;
}
function locationStatus(url,expected){
 let actual;try{actual=new URL(url);}catch{return 'loading';}
 if(actual.hostname==='login.taobao.com'||actual.hostname==='login.tmall.com')return 'login-required';
 if(/(?:^|\.)(?:taobao|tmall|alibaba)\.com$/.test(actual.hostname)&&/punish|captcha|verify/i.test(actual.pathname))return 'verification-required';
 if(actual.protocol==='chrome-error:')return 'temporarily-unavailable';
 const target=new URL(expected);
 const key=target.hostname==='s.taobao.com'?'q':'id';
 if(actual.origin!==target.origin||actual.pathname!==target.pathname||actual.searchParams.get(key)!==target.searchParams.get(key))return 'loading';
 return 'page';
}
export function classifyBuyerPage(snapshot,requested){
 if(snapshot.status)return snapshot;
 if(snapshot.pageUrl&&locationStatus(snapshot.pageUrl,requested)!=='page')return {status:'loading'};
 const msg=snapshot.message||'';
 if(/请完成安全验证|请拖动滑块/.test(msg))return {status:'verification-required'};
 if(/扫码登录|请先登录/.test(msg))return {status:'login-required'};
 const networkError=/网络信号走丢|网络异常|网络开小差|加载失败|服务开小差/.test(msg);
 if(/宝贝不存在|商品已下架|宝贝已下架/.test(msg))return {status:'unavailable-item'};
 if(!snapshot.pageUrl)return {status:'loading'};
 if(new URL(requested).hostname==='s.taobao.com'){
  const listings=new Map();
  for(const link of snapshot.links||[]){
   const url=taobaoDetailUrl(link.url);
   if(!url||!link.title?.trim())continue;
   const id=new URL(url).searchParams.get('id');
   if(!listings.has(id))listings.set(id,{title:link.title.trim().slice(0,260),itemId:id,url,variants:[],variantStatus:'unchecked'});
  }
  if(listings.size)return {status:'candidates',candidates:[...listings.values()].slice(0,12)};
  if(/没有找到相关|没有搜到相关/.test(msg))return {status:'buyer-empty'};
  return {status:networkError?'temporarily-unavailable':'loading'};
 }
 if(!snapshot.panel)return {status:networkError?'temporarily-unavailable':'loading'};
 const url=taobaoDetailUrl(snapshot.pageUrl);
 const skuId=url&&new URL(url).searchParams.get('skuId'),wanted=new URL(requested).searchParams.get('skuId');
 const title=snapshot.title.replace(/\s*[-－_]\s*淘宝网?\s*$/,'').trim();
 const groups=snapshot.groups||[];
 if(!skuId||wanted&&skuId!==wanted||!title||!groups.length||groups.some(g=>g.selected?.length!==1||!g.options?.includes(g.selected[0])))return {status:'unconfirmed'};
 const stockText=String(snapshot.stock||'').trim().slice(0,80);
 const amount=stockText.match(/(?:剩余|仅剩|库存)\s*(\d+)\s*(?:件|个|套)?(?:$|\s)/u);
 const quantity=amount?.[1];
 const stock=quantity!==undefined?(Number(quantity)>0?'in-stock':'out-of-stock'):
   /^(?:缺货|无货|暂时无货|已售罄|售罄)$/.test(stockText)?'out-of-stock':/^(?:有货|现货)$/.test(stockText)?'in-stock':'unknown';
 return {status:'listed',title,url,variant:{skuId,options:groups.map(g=>g.selected[0]),stock,stockText,
   ...(quantity===undefined?{}:{quantity}),priceText:String(snapshot.price||'').trim().slice(0,100)}};
}
// A search or product read never clicks a buying control and only reloads its own tab.
export async function openBuyerWindow(signal){
 const bin=await pageReader();
 signal?.throwIfAborted();
 const handle=await windowCommand('open',null,'',signal);
 return {
  async visit(url,reload,signal){
   await windowCommand(reload?'reload':'navigate',handle,url,signal);
  },
  async sample(url,signal){
   const location=await windowCommand('location',handle,'',signal);
   if(location?.closed)return {status:'browser-unavailable'};
   const state=locationStatus(location?.url,url);
   if(state!=='page')return {status:state};
   const {stdout}=await execute(bin,[url,location.title],{signal,timeout:12000,maxBuffer:256000});
   return classifyBuyerPage(JSON.parse(stdout),url);
  },
  close:()=>windowCommand('close',handle)
 };
}
export async function readBuyerPage(window,url,signal,{pause=delay,notify=()=>{},polls=25}={}){
 const parsed=new URL(url);
 if(!(taobaoDetailUrl(url)||parsed.href===searchUrl(parsed.searchParams.get('q')||'')&&parsed.searchParams.get('q')))throw Error('需要淘宝搜索页或单品页。');
 let last={status:'temporarily-unavailable'};
 for(let attempt=1;attempt<=4;attempt++){
  signal?.throwIfAborted();
  try{
   await window.visit(url,attempt>1,signal);
   let rendered,partialSamples=0;
   for(let i=0;i<polls;i++){
    last=await window.sample(url,signal);
    const partialSearch=last.status==='candidates'&&!last.candidates.some(c=>new URL(c.url).searchParams.has('skuId'));
    const partialPrice=last.status==='listed'&&!last.variant.priceText;
    if(partialSearch||partialPrice){
     rendered=last;
     if(i+1<Math.min(9,polls)){await pause(1000,undefined,{signal});continue;}
    }
    if(last.status==='loading'&&rendered&&i+1===polls)last=rendered;
    if(last.status!=='loading'&&last.status!=='unconfirmed')break;
    if(last.status==='unconfirmed'&&++partialSamples>=7)break;
    if(i+1<polls)await pause(Math.min(2400,700+i*190),undefined,{signal});
   }
  }catch(error){
   signal?.throwIfAborted();
   const denied=/-1743|not authorized|not permitted/i.test(error.stderr||error.message);
   last={status:denied?'browser-permission-required':'temporarily-unavailable'};
  }
  if(last.status==='loading')last={status:'temporarily-unavailable'};
  notify({attempt,status:last.status});
  if(attempt===4||(last.status!=='temporarily-unavailable'&&(last.status!=='unconfirmed'||attempt>=2)))return {...last,attempts:attempt};
  await pause(1500*2**(attempt-1),undefined,{signal});
 }
}
