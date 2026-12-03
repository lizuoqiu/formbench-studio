import test from 'node:test';
import assert from 'node:assert/strict';
import {designCoverage} from './design-coverage.mjs';
import * as coverage from './design-coverage.mjs';
import {compileCadPlan} from '../cad-plan-compiler.js';
const box=(sizeMm,centerMm=[0,0,0],op='add')=>({op,shape:'box',sizeMm,centerMm});
const body=(name,partIndex,features,positionMm=[0,0,0],instanceIndex=0)=>({name,partIndex,features,positionMm,instanceIndex,role:partIndex===0?'printed':'reference'});
const part=(name,role,qty=1)=>({name,qty,role,kind:role==='enclosure'?'custom':'purchase',placement:'mounted',sizeMm:[20,12,6]});
const example=(cut=true)=>({parts:[part('case','enclosure'),part('board','internal')],cadPlan:{version:1,bodies:[body('tub',0,[box([60,40,30]),cut?box([54,34,30],[0,0,3],'cut'):box([2,2,1],[0,0,15],'cut')]),body('lid',0,[box([60,40,2])],[0,0,16]),body('board',1,[box([20,12,6])])],fitChecks:[{partIndex:1,instanceIndex:0,housingBodyIndices:[0],lidBodyIndices:[1],insertionOffsetMm:[0,0,45]}]}});
const review=async d=>{assert.equal(typeof coverage.reviewAssemblyFit,'function');return coverage.reviewAssemblyFit(d,['封闭外壳']);};
test('two subsolids from one physical servo never cover two installed servos; distinct explicit occurrences do',()=>{
 const make=i=>[body('case',0,[box([20,12,6])],[i*26,0,0],i),body('horn',0,[box([2,4,1])],[i*26,0,4],i)];
 const d={parts:[part('servo','internal',2)],cadPlan:{bodies:make(0)}};
 assert.ok(designCoverage(d).issues.length);d.cadPlan.bodies.push(...make(1));assert.deepEqual(designCoverage(d).issues,[]);
 d.cadPlan.bodies.splice(2,1);assert.ok(designCoverage(d).issues.length);
 d.cadPlan.bodies=make(0).concat(make(0).map(b=>({...b,instanceIndex:1})));assert.ok(designCoverage(d).issues.length);
});
test('a shallow cut cannot certify a shell, nor can a loose module outside the cavity',async()=>{
 assert.ok((await review(example(false))).issues.length);const d=example();d.cadPlan.bodies[2].positionMm=[80,0,0];assert.ok((await review(d)).issues.length);
});
test('board, removable lid and straight insertion are independently checked, including a thin obstruction midway',async()=>{
 const d=example();assert.deepEqual((await review(d)).issues,[]);
 d.cadPlan.bodies[0].features.push(box([60,1,0.25],[0,0,8]));assert.match((await review(d)).issues.join(' '),/装入/);
 const blocked=example();blocked.cadPlan.bodies[1].positionMm=[0,0,3];assert.ok((await review(blocked)).issues.length);
 const absent=example();absent.cadPlan.fitChecks=[];assert.ok((await review(absent)).issues.length);
});
test('a pre-mounted bracket in the insertion route blocks the board even though final poses are clear',async()=>{
 const d=example();d.parts.push(part('固定支架','structural'));d.cadPlan.bodies.push(body('挡片',2,[box([3,3,0.2])],[0,0,9]));assert.match((await review(d)).issues.join(' '),/装入路径受实体 #3/);
});
test('a moving concave lid can clear a tall installed board throughout the straight closing path',async()=>{
 const d=example();
 const [,lid,board]=d.cadPlan.bodies;
 // The skirt surrounds the board. Its convex hull would fill the entire void.
 lid.features.push(box([35,26,8],[0,0,-4]),box([31,22,10],[0,0,-5],'cut'));
 board.positionMm=[0,0,9];
 assert.deepEqual((await review(d)).issues,[]);
 // A real thin crossbar inside the skirt must still be detected.
 lid.features.push(box([35,2,0.4],[0,0,-7]));
 assert.match((await review(d)).issues.join(),/合盖路径/);
});
test('assembly fit uses compiled local STL in the body pose and rejects stale or misplaced builds',async()=>{
 const d=example();
 for(const b of d.cadPlan.bodies)b.positionMm[0]+=70;
 const board=d.cadPlan.bodies[2];
 d.parts.push(part('peg','structural'));
 d.cadPlan.bodies.push(body('peg',2,[box([3,3,20])],[70,0,0]));
 // The compiled reference has a through hole. The draft's reference box does not.
 const actual=structuredClone(d.cadPlan);
 actual.bodies[2].features.push(box([7,7,10],[0,0,0],'cut'));
 const compiled=await compileCadPlan(actual);
 const fit=()=>coverage.reviewAssemblyFit(d,['封闭外壳'],{compiled});
 assert.match((await review(d)).issues.join(),/最终位置.*相交/);
 const accepted=await fit();
 assert.equal(accepted.geometrySource,'compiled-stl');
 assert.deepEqual(accepted.issues,[]);
 compiled.bodies[2].positionMm=[0,0,0];
 assert.match((await fit()).issues.join(),/装配不对应/);
 compiled.bodies[2].positionMm=board.positionMm;
 compiled.cadPlan=actual;
 assert.match((await fit()).issues.join(),/不同的 CAD/);
});
test('external connector needs an aligned, unobstructed approach with lid closed',async()=>{
 const d=example();d.parts.push({...part('external power','external'),placement:'loose'});d.interaction={connections:[{fromPartIndex:2,fromPin:'OUT',toPartIndex:1,toPin:'VIN'}]};
 assert.match((await review(d)).issues.join(),/外接引脚/);d.cadPlan.fitChecks[0].portAccess=[{pins:['VIN'],bodyIndex:2,centerMm:[12,0,0],plugSizeMm:[4,6,2],approachMm:[45,0,0]}];
 assert.match((await review(d)).issues.join(),/插头路径受/);d.cadPlan.bodies[0].features.push(box([10,8,4],[28,0,0],'cut'));assert.deepEqual((await review(d)).issues,[]);
 // Opening both walls does not allow entry from behind the board.
 d.cadPlan.bodies[0].features.push(box([10,8,4],[-28,0,0],'cut'));
 d.cadPlan.fitChecks[0].portAccess[0].approachMm=[-60,0,0];
 assert.match((await review(d)).issues.join(),/插头路径受实体 #2/);
 d.cadPlan.fitChecks[0].portAccess[0].approachMm=[1,0,0];
 const [{portStartIssues}]=(await review(d)).rows;
 assert.deepEqual(portStartIssues[0].startOffsetMm,[1,0,0]);
 assert.deepEqual(portStartIssues[0].plugAtStartBoundsMm.min,[11,-3,-1]);
});

test('an open-mounted device needs actual support and a clear route; it cannot stand in for explicit closed protection',async()=>{
 const d={parts:[part('rail','panel'),part('screen','internal')],cadPlan:{version:1,bodies:[body('rail',0,[box([55,18,4])]),body('screen',1,[box([20,12,6])],[0,0,5])],fitChecks:[{mountType:'open-mount',partIndex:1,instanceIndex:0,housingBodyIndices:[0],lidBodyIndices:[],insertionOffsetMm:[0,0,25]}]}};
 const inspect=()=>coverage.reviewAssemblyFit(d,[]);
 assert.deepEqual((await inspect()).issues,[]);assert.match((await review(d)).issues.join(),/封闭/);
 d.cadPlan.bodies[1].positionMm[2]=6;assert.match((await inspect()).issues.join(),/支撑面/);
 d.cadPlan.bodies[1].positionMm[2]=4;assert.match((await inspect()).issues.join(),/最终位置.*相交/);
 d.cadPlan.bodies[1].positionMm[2]=5;d.parts.push(part('guard','panel'));d.cadPlan.bodies.push(body('guard',2,[box([6,6,1])],[0,0,18]));assert.match((await inspect()).issues.join(),/路径受实体/);
});
