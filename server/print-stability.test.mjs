import test from 'node:test';
import assert from 'node:assert/strict';
import {compileCadPlan} from '../cad-plan-compiler.js';
import {cadReviewKernel} from './interaction-geometry-review.mjs';
import {describeStabilityLocations,screenPrintStability} from './print-stability.mjs';

test('layer screening locates a floating leg and a bridge in the exported coordinate frame',async()=>{
 const box=(sizeMm,centerMm)=>({shape:'box',op:'add',sizeMm,centerMm});
 const body={name:'Layer profile fixture',partIndex:0,role:'printed',positionMm:[0,0,0],
  features:[box([3,3,5],[0,0,.5]),box([3,3,3],[10,0,1.5]),box([13,3,1],[5,0,2.5])]};
 const compiled=await compileCadPlan({version:1,bodies:[body]});
 const bytes=Buffer.from(compiled.bodies[0].stlBase64,'base64');
 const report=screenPrintStability(await cadReviewKernel(),bytes,{nozzleMm:.4,layerMm:.2});
 assert.equal(report.frame,'exported-stl');
 assert.equal(report.checkedLayerPairs,24);
 const floating=report.regions.find(r=>!r.touchesPrevious);
 assert.ok(Math.abs(floating.zMm-.1)<1e-6);
 assert.ok(Math.abs(floating.previousZMm+.1)<1e-6);
 assert.deepEqual(floating.xyBoundsMm,{min:[8.5,-1.5],max:[11.5,1.5]});
 const bridge=report.regions.find(r=>r.touchesPrevious);
 assert.ok(Math.abs(bridge.zMm-2.1)<1e-6);
 assert.ok(Math.abs(bridge.areaMm2-19.8)<1e-5);
 assert.match(describeStabilityLocations(report),/可能的悬空位置/);
});
