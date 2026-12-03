import {decodeSTL} from '../assembly-hardware.js';

export function decode(bytes){return decodeSTL(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));}

// JSON turns -0 into 0 in persisted CAD. Compare the numbers exactly with ===;
// preserve array order, object keys and missing fields without rounding geometry.
export function sameCadData(left,right){
 if(typeof left==='number')return Number.isFinite(left)&&left===right;
 if(left===right)return true;
 if(!left||!right||typeof left!=='object'||typeof right!=='object'||Array.isArray(left)!==Array.isArray(right))return false;
 if(Array.isArray(left)&&left.length!==right.length)return false;
 const keys=Object.keys(left);
 return keys.length===Object.keys(right).length&&keys.every(k=>Object.hasOwn(right,k)&&sameCadData(left[k],right[k]));
}

export function checkCompile(design,compiled){
 const plan=design.cadPlan;
 if(!compiled?.engine||compiled.units!=='mm'||!Array.isArray(plan?.bodies)||!Array.isArray(compiled.bodies)||compiled.bodies.length!==plan.bodies.length)throw Error('缺少该设计的完整毫米实体编译结果。');
 if(Object.hasOwn(compiled,'cadPlan')&&!sameCadData(compiled.cadPlan?.bodies,plan.bodies))throw Error('编译实体来自不同的 CAD 设计。');
 for(const [i,b] of plan.bodies.entries()){
  const c=compiled.bodies[i];
  if(!c||typeof c.stlBase64!=='string'||!c.stlBase64)throw Error('缺少第 '+(i+1)+' 个编译实体的 STL。');
  if(c.name!==b.name||c.role!==b.role||c.partIndex!==b.partIndex||!sameCadData(c.positionMm,b.positionMm))throw Error('编译实体与现有 CAD 装配不对应。');
 }
}

export function meshSolid(lib,triangles){
 const ids=new Map(),xyz=[],indices=[];
 for(const triangle of triangles){
  for(const p of triangle){
   const key=p.join(',');
   if(!ids.has(key)){ids.set(key,ids.size);xyz.push(...p);}
   indices.push(ids.get(key));
  }
 }
 const mesh=new lib.Mesh({numProp:3,vertProperties:new Float32Array(xyz),triVerts:new Uint32Array(indices)});
 const solid=new lib.Manifold(mesh);
 if(solid.status()!=='NoError'||!(solid.volume()>0)){solid.delete();throw Error('STL 未形成闭合且朝向一致的正体积实体。');}
 return solid;
}

// STL vertices are local to the body. The assembly pose is applied exactly once.
export function compiledWorldSolid(lib,body){
 const local=meshSolid(lib,decode(Buffer.from(body.stlBase64,'base64')));
 try{return local.translate(body.positionMm);}finally{local.delete();}
}
