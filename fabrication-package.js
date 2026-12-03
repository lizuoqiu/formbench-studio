import {encodeSTL} from './assembly-hardware.js';
import {occurrenceGroups} from './installed-parts.js';
import {zipSync} from './assets/fflate/zip-0.8.3.js';

const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit=a=>a?.length===3&&a.every(Number.isFinite)&&Math.hypot(...a)>1e-9?a.map(v=>v/Math.hypot(...a)):null;
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const minus=(a,b)=>a.map((v,k)=>v-b[k]);
const bedToleranceMm=0.0001;
// Use the measured area touching a plane. A bounding box cannot distinguish an
// exterior panel from a narrow lip at the same height on the other side.
function bedContact(faces,up){
 let floor=Infinity,area=0;
 for(const t of faces)for(const p of t)floor=Math.min(floor,dot(p,up));
 for(const t of faces)if(t.every(p=>dot(p,up)-floor<=bedToleranceMm)){
  area+=Math.abs(dot(cross(minus(t[1],t[0]),minus(t[2],t[0])),up))/2;
 }
 return {up,floor,area};
}
function poseForHousing(faces,preferred){
 const axes=[preferred,preferred.map(v=>-v),[0,0,1],[0,0,-1],[0,1,0],[0,-1,0],[1,0,0],[-1,0,0]];
 const seen=[];let best;
 for(const up of axes){
  if(seen.some(a=>dot(a,up)>1-1e-12))continue;
  seen.push(up);const candidate=bedContact(faces,up);
  if(!best||candidate.area>best.area+Math.max(1e-6,best.area*1e-6))best=candidate;
 }
 const {up,floor,area}=best;
 const reference=Math.abs(up[0])<0.95?[1,0,0]:[0,1,0];
 const x=unit(minus(reference,up.map(v=>v*dot(reference,up)))),y=cross(up,x);
 const posed=faces.map(t=>t.map(p=>[dot(p,x),dot(p,y),dot(p,up)-floor]));
 return {faces:posed,printPose:{upInAssembly:up.map(v=>v||0),bedContactAreaMm2:area,bedToleranceMm}};
}

// A single BOM occurrence can be a housing kit. Only split the lid if
// the assembly defines it as removable; keep each piece's own submeshes together.
export function fabricationPackage(design,geometry){
 if(!geometry?.exact)throw Error('请等待精确实体计算完成，再下载加工文件。');
 const entries={},parts=[];
 const fits=design.cadPlan?.fitChecks||[],lids=new Set(fits.flatMap(f=>f.lidBodyIndices||[]));
 design.parts.forEach((part,idx)=>{
  if(part.kind!=='custom')return;
  const {groups,unknown}=occurrenceGroups(geometry,part,idx),files=[];
  if(unknown.length||groups.size!==part.qty)throw Error('「'+part.name+'」的加工件数量或归属尚未核对，暂不能导出。');
  for(const [copy,ids] of [...groups].sort((a,b)=>a[0]-b[0])){
   const cover=ids.filter(i=>lids.has(i));
   const pieces=cover.length&&cover.length<ids.length?
     [['-base',ids.filter(i=>!lids.has(i))],['-lid',cover]]:[['',ids]];
   for(const [suffix,indices] of pieces){
    const bodies=indices.map(i=>geometry.bodies[i]),anchor=bodies[0].positionMm;
    const file=`parts/part-${idx+1}-${copy+1}${suffix}.stl`;
    if(!bodies.every(b=>b.exact&&b.meshes?.length&&b.meshes.every(m=>m.triangles?.length)))throw Error('「'+part.name+'」的实体网格不完整。');
    const faces=bodies.flatMap(b=>b.meshes.flatMap(m=>m.triangles.map(t=>t.map(p=>p.map((v,k)=>v+b.positionMm[k]-anchor[k])))));
    const isLid=indices.every(i=>lids.has(i));
    const fit=fits.find(f=>f.mountType!=='open-mount'&&f.lidBodyIndices?.length&&indices.some(i=>(isLid?f.lidBodyIndices:f.housingBodyIndices)?.includes(i)));
    const opening=fit&&(unit(fit.lidOffsetMm)||unit(fit.insertionOffsetMm)||[0,0,1]);
    const placed=fit?poseForHousing(faces,isLid?opening.map(v=>-v):opening):{faces};
    entries[file]=new Uint8Array(encodeSTL(placed.faces,'FormBench custom component, mm; quotation only'));
    files.push({file,quantity:1,bodies:bodies.map(b=>b.name),...(placed.printPose?{printPose:placed.printPose}:{})});
   }
  }
  const spec=String(part.spec||''),material=part.material||[...new Set((spec+' '+(part.model||'')).match(/\b(?:PETG|PLA\+?|ABS|TPU|ASA|PA12|PMMA|POM)\b|亚克力|聚碳酸酯|铝合金|硅胶/gi)||[])].join(' / ')||'未指定，请确认';
  parts.push({name:part.name,model:part.model||'',material,spec,quantity:part.qty,files});
 });
 if(!parts.length)throw Error('这个设计没有委托加工件。');
 const manifest={design:design.name,units:'mm',purpose:'加工询价；每个文件制作一件，不再乘以清单数量。多实体文件须由厂商核对。未排产，未验证实物。',parts};
 entries['manifest.json']=new TextEncoder().encode(JSON.stringify(manifest,null,2));
 return {entries,manifest};
}
export const fabricationZip=(design,geometry)=>zipSync(fabricationPackage(design,geometry).entries,{level:5});
