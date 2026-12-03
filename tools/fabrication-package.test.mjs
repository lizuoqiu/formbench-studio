import test from 'node:test';import assert from 'node:assert/strict';
import {fabricationPackage,fabricationZip} from '../fabrication-package.js';import {decodeSTL} from '../assembly-hardware.js';
const design={name:'A',parts:[{name:'Bracket',kind:'custom',qty:2,spec:'PETG machined edge'},{name:'Board',kind:'purchase',qty:1}]};
const body=(id,part,x)=>({name:'body'+x,partIndex:part,instanceIndex:id,positionMm:[x,0,0],exact:true,meshes:[{triangles:[[[0,0,0],[1,0,0],[0,1,0]]]}]});
const geometry={exact:true,bodies:[body(0,0,100),body(0,0,105),body(1,0,150),body(0,1,200)]};
test('a removable lid and housing export as separate files even when ordered as one kit',()=>{
 const kit={parts:[{kind:'custom',qty:1,name:'Case',spec:'PETG'}],cadPlan:{fitChecks:[{housingBodyIndices:[0,1],lidBodyIndices:[2]}]}};
 const {entries,manifest}=fabricationPackage(kit,{exact:true,bodies:[body(0,0,3),body(0,0,8),body(0,0,12)]});
 assert.equal(manifest.parts[0].quantity,1);
 const [base,lid]=manifest.parts[0].files;
 assert.deepEqual([base.file,lid.file],['parts/part-1-1-base.stl','parts/part-1-1-lid.stl']);
 assert.equal(decodeSTL(entries[base.file].buffer)[1][0][0],5);
 assert.equal(decodeSTL(entries[lid.file].buffer).length,1);
});
test('fabrication files group submeshes by unit and never order purchased parts',()=>{const {entries,manifest}=fabricationPackage(design,geometry);assert.equal(manifest.parts.length,1);assert.equal(manifest.parts[0].material,'PETG');assert.deepEqual(manifest.parts[0].files.map(x=>x.quantity),[1,1]);const faces=decodeSTL(entries['parts/part-1-1.stl'].buffer);assert.equal(faces[1][0][0],5);assert.deepEqual([...fabricationZip(design,geometry).slice(0,2)],[80,75]);});
test('preview or missing instances cannot produce a fabrication package',()=>{assert.throws(()=>fabricationPackage(design,{...geometry,exact:false}),/精确/);assert.throws(()=>fabricationPackage(design,{...geometry,bodies:geometry.bodies.slice(0,2)}),/数量/);});

// A watertight, tapered rectangular shell blank with a known broad face.
// The indexing gives outward winding, so a mirror would change the volume sign.
function taperedFaces(){
 const v=[[-5,-4,0],[5,-4,0],[5,4,0],[-5,4,0],[-4,-3,2],[4,-3,2],[4,3,2],[-4,3,2]];
 const quads=[[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]];
 return quads.flatMap(([a,b,c,d])=>[[v[a],v[b],v[c]],[v[a],v[c],v[d]]]);
}
const signedVolume=faces=>faces.reduce((s,[a,b,c])=>s+(a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0]))/6,0);
test('jointly tilted housing and lid export flat on their broad exterior, without mirroring or moving assembly geometry',()=>{
 const cos=Math.cos(0.5),sin=Math.sin(0.5),tilt=([x,y,z])=>[x*cos+z*sin,y,z*cos-x*sin];
 const up=tilt([0,0,1]);
 const kit={parts:[{name:'Housing',kind:'custom',qty:1}],cadPlan:{fitChecks:[{housingBodyIndices:[0],lidBodyIndices:[1],lidOffsetMm:up.map(v=>8*v)}]}};
 const solids=[false,true].map((lid,i)=>({...body(0,0,30+i*5),meshes:[{triangles:taperedFaces().map(t=>t.map(([x,y,z])=>tilt(lid?[x,-y,7-z]:[x,y,z])))}]}));
 const original=structuredClone(solids);
 const {entries,manifest}=fabricationPackage(kit,{exact:true,bodies:solids});
 for(const [i,file] of manifest.parts[0].files.entries()){
  const triangles=decodeSTL(entries[file.file].buffer);
  assert(triangles.flat().every(p=>p[2]>=-1e-6));assert(Math.min(...triangles.flat().map(p=>p[2]))<1e-6);
  assert(Math.abs(signedVolume(triangles)-signedVolume(solids[i].meshes[0].triangles))<1e-4);
  assert(file.printPose.upInAssembly.every((v,k)=>Math.abs(v-(i?-1:1)*up[k])<1e-8));
  assert(Math.abs(file.printPose.bedContactAreaMm2-80)<1e-6);
  const measured=triangles.filter(t=>t.every(p=>p[2]<1e-6)).reduce((s,[a,b,c])=>s+Math.abs((b[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(b[1]-a[1]))/2,0);
  assert(Math.abs(measured-80)<1e-6);
 }
 assert.deepEqual(solids,original);
});
test('unrelated custom parts retain their original export frame',()=>{
 const {manifest}=fabricationPackage(design,geometry);assert(manifest.parts[0].files.every(f=>!('printPose' in f)));
});
