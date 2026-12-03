import {compileCadPlan} from '../cad-plan-compiler.js';
import {validateCadPlan,wholePartBox} from '../cad-plan.js';
import {applyDesignRevision} from './design-revision.mjs';
import {inspectDeliveryBaseline,requiresTwoPiecePrint} from './design-deliverables.mjs';
import {reviewAssemblyFit} from './design-fit.mjs';
import {locateDesignTerminals} from './design-terminals.mjs';
import {designReference} from './design-references.mjs';
import {cadReviewKernel} from './interaction-geometry-review.mjs';
import {attachPartSources} from './part-sourcing.mjs';
import {materializeReconstructedParts,reconstructedGeometry,reconstructionPlacementIssues} from './part-reconstruction.mjs';
import {makePackage,inspectSolid,reviewCompiledAssembly,reviewPrintAcceptance} from './print-acceptance.mjs';

// Only a hypothesis test. Every call starts at the same immutable draft. The
// regular job independently compiles the submitted patch and runs its slicer.
export async function evaluateAssemblyPatch({base,sources={},deliveryBaseline,slicerBinary,fabricationOnly=false},revision,{slice=false,signal}={}){
 const report={status:'repair',scope:'本地标称几何试算，未运行 ForgeCAD 或切片，未保存修改。',issues:[]};
 if(slice)report.slicing={status:'skipped',reason:'需先通过当前草稿的几何检查。'};
 try{
  signal?.throwIfAborted();
  if(!Array.isArray(revision?.operations))throw Error('请传入本轮相对于原草稿的 operations 数组。');
  const draft=revision.operations.length?applyDesignRevision(base,revision,{fabricationOnly}):structuredClone(base);
  validateCadPlan(draft.cadPlan,draft.parts.length);
  const delivery=inspectDeliveryBaseline(deliveryBaseline,draft);
  report.deliveryIssues=delivery.issues;
  report.issues.push(...delivery.issues);
  const sourced=attachPartSources(draft,sources),models=reconstructedGeometry(sourced,sources);
  const placementIssues=reconstructionPlacementIssues(sourced,sources);
  report.issues.push(...placementIssues);
  const design=materializeReconstructedParts(sourced,sources);
  design.interaction=locateDesignTerminals(draft.interaction,design);
  const frame='assembly-world-mm';
  report.datums=models.flatMap(({bodyIndex,datums})=>datums.map(({name,kind,positionWorldMm,axisWorld})=>
   ({bodyIndex,name,kind,positionWorldMm,axisWorld}))).slice(0,64);
  report.ports=(design.cadPlan.fitChecks||[]).flatMap(f=>(f.portAccess||[]).map(p=>{
   const pins=new Set(p.pins.map(pin=>pin.trim().toLowerCase()));
   const terminals=(design.interaction?.terminals||[]).filter(t=>t.partIndex===f.partIndex&&pins.has(t.pin.trim().toLowerCase()))
    .map(t=>({pin:t.pin,basis:t.basis,positionWorldMm:t.positionMm?.map((v,i)=>v+design.cadPlan.bodies[t.bodyIndex].positionMm[i])??null}));
   return {frame,partIndex:f.partIndex,bodyIndex:p.bodyIndex,pins:p.pins,terminals,
    seatedCenterMm:p.centerMm,startCenterMm:p.centerMm.map((v,i)=>v+p.approachMm[i]),plugSizeMm:p.plugSizeMm};
  })).slice(0,32);
  const expanded=new Set(models.map(m=>m.bodyIndex));
  report.referenceEnvelopes=design.cadPlan.bodies.flatMap((body,i)=>{
   const part=design.parts[body.partIndex];
   if(body.role!=='reference'||expanded.has(i))return [];
   const native=part.importedModel||body.sourceMeshes?.meshIndices?.length||designReference(part);
   return native||wholePartBox(body)?[{bodyIndex:i,reason:native?'此试算未导入厂商或目录网格。':'此参考体只有尺寸包络。'}]:[];
  });
  const compiled=await compileCadPlan(design.cadPlan);
  report.fit=await reviewAssemblyFit(design,[],{local:true,compiled,signal});
  const closed=await reviewCompiledAssembly(design,compiled,{signal});
  // Show blocking pairs first on large assemblies; successful comparisons
  // remain countable without sending hundreds of empty intersections.
  const collisions=closed.pairs.filter(pair=>pair.volumeMm3>closed.toleranceMm3);
  report.closed={status:closed.status,frame,toleranceMm3:closed.toleranceMm3,
   testedPairs:closed.pairs.length,collidingPairs:collisions.length,
   pairs:closed.pairs.length<=32?closed.pairs:collisions.slice(0,32)};
  report.issues.push(...report.fit.issues,...closed.issues);
  report.topology=[];
  if(design.parts.some(p=>p.kind==='custom')){
   const pack=makePackage(design,compiled),lib=await cadReviewKernel();
   for(const unit of pack.manifest.parts.flatMap(p=>p.files)){
    try{
     const {status,connectedBodies,boundsMm,components,reason}=inspectSolid(lib,pack.entries[unit.file]);
     report.topology.push({file:unit.file,bodies:unit.bodies,frame:'exported-stl-mm',boundsMm,status,connectedBodies,components});
     if(reason)report.issues.push(unit.file+'：'+reason);
    }catch(error){report.topology.push({file:unit.file,status:'repair'});report.issues.push(unit.file+'：'+error.message);}
   }
   if(slice&&!report.issues.length){
    const result=await reviewPrintAcceptance(design,compiled,{FORMBENCH_PRUSA_SLICER_BIN:slicerBinary},{
     closedAssembly:closed,requireTwoPieceEnclosure:requiresTwoPiecePrint(deliveryBaseline),signal});
    report.scope='本地标称几何试算，切片针对本次 Manifold 预览 STL，最终 ForgeCAD 导出物单独验证。未保存修改。';
    report.slicing={status:result.status,slicer:result.slicer,reason:result.reason,
     files:result.files.map(({file,sha256,slicing})=>({file,sha256,...slicing}))};
    report.issues.push(...result.issues);
   }
  }else if(slice){
   report.slicing={status:'not-applicable',reason:'当前草稿没有需要加工的零件。'};
  }
  if(report.referenceEnvelopes.length||report.slicing?.status==='unavailable')report.status='inconclusive';
  else if(!report.issues.length)report.status='candidate';
 }catch(error){signal?.throwIfAborted();report.issues.push(error.message);}
 return report;
}
