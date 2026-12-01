import {execFile} from 'node:child_process';
import {quotePosition} from './part-selection-source.mjs';

const normalizeTitle=value=>value.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const partNumbers=text=>text.match(/\b(?=[a-z0-9.-]*[a-z])(?=[a-z0-9.-]*\d)[a-z0-9][a-z0-9.-]*\b/gi)||[];
const printedCompany=/\b(?:technology|technologies|industries|electronics|inc|corporation|limited|ltd|gmbh|co\.)\b/i;
const technicalCover=/\b(?:datasheet|data sheet|technical specifications?|product specifications?|hardware manual|hardware reference)\b/i;

// These are Poppler's page, block, line and word boxes, not XML or text from a web page.
function readBoxes(bytes,signal){
 return new Promise((resolve,reject)=>{
  const p=execFile('pdftotext',['-tsv','-','-'],{signal,timeout:12000,maxBuffer:12*1024*1024},(error,out)=>error?reject(error):resolve(out));
  p.stdin.on('error',()=>{});p.stdin.end(bytes);
 });
}
function layout(tsv){
 const pages=[];let page,block,line,flowNumber;
 for(const row of tsv.split('\n')){
  const [level,,flow,,,,x,y,w,h,,word]=row.split('\t');
  if(level==='1'){page={lines:[],blocks:[]};pages.push(page);flowNumber=null;}
  if(level==='3'&&page&&flow!==flowNumber){block=[];page.blocks.push(block);flowNumber=flow;}
  if(level==='4'&&block){
   line={x:+x,y:+y,w:+w,h:+h,words:[]};block.push(line);page.lines.push(line);
  }
  if(level==='5'&&line){
   if(line.right!==undefined&&+x-line.right>line.h*1.35)line.words.push('\u0000');
   line.words.push(word||'');line.right=+x+(+w);
  }
 }
 for(const page of pages)for(const line of page.lines)line.text=line.words.join(' ').trim();
 return pages;
}
function sameTitlePosition(a,b){
 const scale=Math.max(a.h,b.h),dy=b.y-a.y-a.h;
 return dy>=-0.25*scale&&dy<=1.75*scale&&
  (Math.abs(a.x-b.x)<=scale||Math.abs(a.x+a.w/2-b.x-b.w/2)<=scale);
}
function documentTitle(page,model){
 // This fallback handles covers naming one specific device. Kit indexes and
 // product family tables need a separately scoped source for each device.
 const lines=page.lines.slice(0,14),tokens=normalizeTitle(model).split(' '),maker=tokens[0];
 if(!lines.some(line=>technicalCover.test(line.text))||!partNumbers(model).length)return;
 const hasMaker=lines.some(line=>normalizeTitle(line.text).split(/[^\p{L}\p{N}]+/u)[0]===maker&&printedCompany.test(line.text));
 const accepted=[normalizeTitle(model)];
 if(hasMaker)accepted.push(tokens.slice(1).join(' '));
 for(const [n,first] of lines.entries()){
  let name=first.text;
  for(let j=n;j<Math.min(n+3,lines.length);j++){
   if(j>n){if(!sameTitlePosition(lines[j-1],lines[j]))break;name+=' '+lines[j].text;}
   if(accepted.includes(normalizeTitle(name)))return {name,lines:lines.slice(n,j+1)};
  }
 }
}
function otherDevice(line,model){
 const ids=partNumbers(model).map(text=>text.toLowerCase());
 const others=partNumbers(line.text).filter(id=>!ids.includes(id.toLowerCase()));
 if(!others.length||line.words.length>9||/[.;:,]$/.test(line.text))return false;
 // A differently named device heading makes the scope ambiguous. Numeric
 // protocol labels in running prose do not define a new product.
 return /^(?:model|module|sensor|board|device)\s+(?=[a-z0-9.-]*\d)[a-z0-9.-]+$/i.test(line.text)||
  /\b(?:module|sensor|board|device|actuator|transducer)$/i.test(line.text)||
  others.some(id=>ids.some(own=>own.match(/^[a-z]+/)?.[0]===id.toLowerCase().match(/^[a-z]+/)?.[0]));
}
function paragraphs(block){
 const result=[];let previous;
 for(const line of block){
  const same=previous&&previous.w>=Math.max(12*line.h,line.w*0.75)&&Math.abs(line.x-previous.x)<=Math.max(3,0.6*line.h)&&
   Math.abs(line.h-previous.h)<=0.22*Math.max(line.h,previous.h)&&
   line.y>=previous.y+previous.h*0.72&&line.y<=previous.y+previous.h*1.8&&
   !/[.!?:;。！？：]$/.test(previous.text)&&/^[a-z\p{Script=Han}]/u.test(line.text);
  if(same)result[result.length-1]+=' '+line.text;else result.push(line.text);
  previous=line;
 }
 return result;
}
export async function findIntakePdfInterface(bytes,model,quote,signal){
 let tsv;
 try{tsv=await readBoxes(bytes,signal);}catch{signal?.throwIfAborted();return;}
 const pages=layout(tsv);if(!pages.length)return;
 const title=documentTitle(pages[0],model);if(!title)return;
 // Conservatively leave multi-device data to a scoped document. Comparing a
 // quote in isolation cannot distinguish neighboring devices in a family manual.
 if(pages.some(page=>page.lines.some(line=>!title.lines.includes(line)&&otherDevice(line,model))))return;
 for(const page of pages)for(const block of page.blocks)for(const passage of paragraphs(block)){
  const at=quotePosition(passage,quote);
  if(at>=0)return {anchor:title.name,passage:passage.slice(Math.max(0,at-160),at+quote.length+160)};
 }
}
