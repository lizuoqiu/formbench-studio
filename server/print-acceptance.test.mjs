import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,chmod,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {encodeSTL} from '../assembly-hardware.js';
import {fabricationPackage} from '../fabrication-package.js';
import {reviewCompiledAssembly,reviewPrintAcceptance} from './print-acceptance.mjs';

const shape=(dx=0)=>{const v=[[0,0,0],[20,0,0],[20,12,0],[0,12,0],[0,0,2],[20,0,2],[20,12,2],[0,12,2]].map(([x,y,z])=>[x+dx,y,z]);
 return [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[2,3,7],[2,7,6],[1,2,6],[1,6,5],[3,0,4],[3,4,7]].map(f=>f.map(i=>v[i]));};
const source=(faces=shape())=>{
 const parts=[{name:'Housing',model:'Case A',qty:1,kind:'custom',role:'enclosure',spec:'PETG'},
  {name:'Board',qty:1,kind:'purchase',role:'internal',placement:'mounted',dimensionSource:'estimated'}];
 const bodies=['Bottom','Lid'].map((name,i)=>({name,partIndex:0,role:'printed',positionMm:[20,15,i?6:0]}));
 bodies.push({name:'Board envelope',partIndex:1,role:'reference',positionMm:[20,15,2]});
 const design={name:'Fixture',parts,cadPlan:{bodies,fitChecks:[{partIndex:1,instanceIndex:0,housingBodyIndices:[0],lidBodyIndices:[1]}]}};
 const geometry={exact:true,bodies:bodies.map((b,i)=>({...b,exact:true,meshes:[{triangles:i===1?faces:shape()}]}))};
 const compiled={engine:'ForgeCAD CLI (test mesh)',units:'mm',bodies:geometry.bodies.map(({exact,meshes,...b})=>({...b,stlBase64:Buffer.from(encodeSTL(meshes[0].triangles)).toString('base64')}))};
 return {design,geometry,compiled};
};
const required={requireTwoPieceEnclosure:true},missing={FORMBENCH_PRUSA_SLICER_BIN:'/missing/formbench-slicer'};
test('closed assembly checks the exact STL of each occurrence in world coordinates, including lid vs base',async()=>{
 const {design,compiled}=source(),bodies=design.cadPlan.bodies;
 const touching=await reviewCompiledAssembly(design,compiled);
 assert.equal(touching.status,'verified');
 assert.deepEqual(touching.pairs.map(p=>p.volumeMm3),[0,0,0]);
 assert.equal(touching.instances[0].geometrySource,'compiled-reference');
 design.parts[1].qty=2;
 bodies[2].instanceIndex=0;
 // The plan and compiled positions agree; geometry is kept in its original, local STL frame.
 const upper={...bodies[2],instanceIndex:1,name:'Upper board',positionMm:[20,15,5.5]};
 bodies.push(upper);compiled.bodies.push({...compiled.bodies[2],...upper});
 design.cadPlan.fitChecks.push({...design.cadPlan.fitChecks[0],instanceIndex:1});
 const collided=await reviewCompiledAssembly(design,compiled);
 assert.equal(collided.status,'repair');assert.equal(collided.instances.length,2);assert.equal(collided.pairs.length,5);
 const hits=collided.pairs.filter(p=>p.volumeMm3>collided.toleranceMm3);
 assert.deepEqual(hits.map(p=>[p.kind,p.bodyIndices,p.volumeMm3]),[['part-lid',[3,1],360]]);
 // Move the lid into the bottom by half a millimetre.
 bodies[1].positionMm=compiled.bodies[1].positionMm=[20,15,1.5];
 const final=await reviewPrintAcceptance(design,compiled,missing,required);
 assert.equal(final.status,'repair');
 assert.equal(final.closedAssembly.pairs.find(p=>p.kind==='lid-housing').volumeMm3,120);
});
test('a mismatched build or an undefined occurrence cannot pass compiled fit',async()=>{
 const {design,compiled}=source();
 compiled.cadPlan=structuredClone(design.cadPlan);
 design.cadPlan.bodies[0].features=[];
 assert.match((await reviewCompiledAssembly(design,compiled)).issues.join(),/不同的 CAD/);
 delete compiled.cadPlan;
 design.cadPlan.fitChecks[0].instanceIndex=1;
 assert.match((await reviewCompiledAssembly(design,compiled)).issues.join(),/缺少对应/);
});
test('print gate uses the same STL bytes as the download and records absent slicing',async()=>{
 const {design,geometry,compiled}=source();
 const result=await reviewPrintAcceptance(design,compiled,missing,required),pack=fabricationPackage(design,geometry);
 assert.equal(result.status,'unavailable');assert.deepEqual(result.issues,[]);assert.match(result.reason,/PrusaSlicer/);
 assert.equal(result.files.length,2);
 for(const f of result.files){assert.equal(f.sha256,createHash('sha256').update(pack.entries[f.file]).digest('hex'));assert.equal(f.solid.connectedBodies,1);assert.equal(f.solid.volumeMm3,480);assert.equal(f.slicing.status,'unavailable');}
});
test('a fused pair or a leaking shell cannot be reported ready',async()=>{
 const combined=source();combined.design.cadPlan.fitChecks[0].lidBodyIndices=[];
 const one=await reviewPrintAcceptance(combined.design,combined.compiled,missing,required);
 assert.equal(one.status,'repair');assert.match(one.issues.join(),/上下壳/);
 for(const bad of [shape().slice(1),[...shape(),...shape(25)]]){
  const broken=source(bad);
  assert.equal((await reviewPrintAcceptance(broken.design,broken.compiled,missing,required)).status,'repair');
 }
});
test('an installed slicer must produce extrusion on every layer and cover the STL height',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'formbench-qa-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'PrusaSlicer'),{design,compiled}=source(),env={FORMBENCH_PRUSA_SLICER_BIN:file};
 const prefix='#!/usr/bin/env node\nconst fs=require("node:fs"),a=process.argv.slice(2),out=a[a.indexOf("--output")+1];\n';
 const set=async text=>{await writeFile(file,prefix+'fs.writeFileSync(out,'+JSON.stringify(text)+');');await chmod(file,0o700);};
 const sample='; generated by PrusaSlicer test\nM83\n'+Array.from({length:10},(_,i)=>';LAYER_CHANGE\n;Z:'+((i+1)*.2).toFixed(1)+'\n'+(i===9?'':'G1 X0 Y1 E0.02\n')).join('');
 await set(sample);
 const bad=await reviewPrintAcceptance(design,compiled,env,required);
 assert.equal(bad.status,'repair');assert.equal(bad.files[0].slicing.extrudedLayers,9);
 await set(sample+'G1 X1 Y2 E0.03\n');
 const ok=await reviewPrintAcceptance(design,compiled,env,required);
 assert.equal(ok.status,'verified');assert.equal(ok.files[1].slicing.extrudedLayers,10);
});
test('real local PrusaSlicer processes both exported STL members',{skip:!process.env.FORMBENCH_PRUSA_SLICER_BIN},async()=>{
 const {design,compiled}=source();
 const result=await reviewPrintAcceptance(design,compiled,process.env,required);
 assert.equal(result.status,'verified',JSON.stringify(result));
 for(const row of result.files){assert.match(row.slicing.version,/^\d+\.\d+/);assert.equal(row.slicing.extrudedLayers,10);}
});
