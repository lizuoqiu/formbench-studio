import {decode,meshSolid} from './compiled-solid.mjs';

// Locate candidate overhangs in the same oriented STL sent to the slicer.
// This diagnostic never changes slicing acceptance or claims to identify
// PrusaSlicer's internal support spots.
export function screenPrintStability(lib,bytes,profile,signal){
 const solid=meshSolid(lib,decode(bytes));
 const {layerMm,nozzleMm}=profile;
 const result={frame:'exported-stl',layerMm,previousProfileExpansionMm:nozzleMm/2,checkedLayerPairs:0,regions:[]};
 try{
  const {min,max}=solid.boundingBox();
  const layers=Math.ceil((max[2]-min[2])/layerMm);
  const stride=Math.max(1,Math.ceil((layers-1)/384));
  result.layerStride=stride;
  for(let i=1;i<layers;i+=stride){
   signal?.throwIfAborted();
   const zMm=min[2]+(i+.5)*layerMm;
   const previous=solid.slice(zMm-layerMm),current=solid.slice(zMm);
   try{
    const supported=previous.offset(nozzleMm/2);
    const islands=current.decompose();
    try{
     for(const island of islands){
      const outside=island.subtract(supported);
      try{
       if(outside.area()<nozzleMm*nozzleMm)continue;
       const contact=island.intersect(previous);
       let touchesPrevious;
       try{touchesPrevious=contact.area()>1e-6;}finally{contact.delete();}
       const pieces=outside.decompose();
       try{
        for(const piece of pieces){
         const areaMm2=piece.area();
         if(areaMm2<nozzleMm*nozzleMm)continue;
         result.regions.push({zMm,previousZMm:zMm-layerMm,areaMm2,xyBoundsMm:piece.bounds(),touchesPrevious});
         result.regions.sort((a,b)=>Number(a.touchesPrevious)-Number(b.touchesPrevious)||b.areaMm2-a.areaMm2);
         if(result.regions.length>4)result.regions.pop();
        }
       }finally{for(const piece of pieces)piece.delete();}
      }finally{outside.delete();}
     }
    }finally{for(const island of islands)island.delete();supported.delete();}
   }finally{current.delete();previous.delete();}
   result.checkedLayerPairs++;
  }
 }finally{solid.delete();}
 return result;
}

export function describeStabilityLocations(screen){
 const n=v=>Number(v.toFixed(2));
 const regions=screen.regions.map(({zMm,previousZMm,areaMm2,xyBoundsMm:{min,max},touchesPrevious})=>
  'Z '+n(zMm)+' mm，XY ['+min.map(n).join(', ')+'] 到 ['+max.map(n).join(', ')+'] mm，'+
  n(areaMm2)+' mm² 超出下层支撑范围；该轮廓与 Z '+n(previousZMm)+' mm 层'+(touchesPrevious?'部分相接':'没有重合'));
 const method='导出 STL 的相邻层几何筛查（下层向外扩 '+n(screen.previousProfileExpansionMm)+' mm），检查 '+screen.checkedLayerPairs+' 对。';
 return method+(regions.length?'可能的悬空位置为 '+regions.join('。')+'。':'所查层未定位到明显的悬空区域。');
}
