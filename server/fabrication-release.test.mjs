import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {unzipSync} from 'fflate';
import {designJobs} from './design-jobs.mjs';
import {saveFabricationRelease} from './fabrication-release.mjs';

const signal=new AbortController().signal;
function evidence(){
 const entries={'manifest.json':Buffer.from('{}')};
 const files=['base','lid'].map(label=>{
  const file='parts/'+label+'.stl',bytes=entries[file]=Buffer.from(label);
  return {file,sha256:createHash('sha256').update(bytes).digest('hex'),solid:{status:'verified'},slicing:{status:'verified'}};
 });
 const design={name:'Case',cadPlan:{bodies:[{positionMm:[0,-0,0]}]}};
 return {attempt:3,design,compiled:{engine:'fixture',cadPlan:JSON.parse(JSON.stringify(design.cadPlan))},pack:{entries},
  geometry:{compilation:{engine:'fixture',status:'compiled'},deliverables:{checks:[{id:'housing:0:0:pieces',status:'pass'}],issues:[]},
   installation:{issues:[]},assemblyFit:{status:'nominal-pass',geometrySource:'compiled-stl',rows:[{}],issues:[]},
   closedAssembly:{status:'verified',pairs:[{}],issues:[]},printAcceptance:{status:'verified',files,issues:[]}}};
}
test('incomplete, stale, altered or cancelled output creates no printable release',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'formbench-release-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const damage of [
  p=>p.geometry.deliverables.checks.pop(),p=>p.geometry.installation.issues.push('omitted part'),
  p=>p.geometry.assemblyFit.status='repair',p=>p.geometry.assemblyFit.geometrySource='plan-features',
  p=>p.geometry.closedAssembly.issues.push('overlap'),p=>p.geometry.printAcceptance.files[0].slicing.status='repair',
  p=>p.pack.entries['parts/lid.stl']=Buffer.from('later mesh'),p=>p.compiled.cadPlan.bodies[0].positionMm[0]=1
 ]){
  const payload=evidence();damage(payload);
  assert.equal(await saveFabricationRelease(dir,payload,signal),null);
 }
 await assert.rejects(saveFabricationRelease(dir,evidence(),AbortSignal.abort()),{name:'AbortError'});
 assert.deepEqual(await readdir(dir),[]);
});
test('download and preview share the frozen, verified round even when the full job later fails',async t=>{
 const root=await mkdtemp(join(tmpdir(),'formbench-release-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const id=randomUUID(),dir=join(root,id),env={FORMBENCH_JOB_DIR:root};await mkdir(dir);
 const job={id,status:'cancelled',state:{},input:{},progress:{}},jobPath=join(dir,'job.json');
 await writeFile(jobPath,JSON.stringify(job));
 const get=(action,q='')=>designJobs(new Request('http://localhost/api/design-jobs/'+id+'/'+action+q),env);
 assert.equal((await get('fabrication.zip')).status,409);
 const original=evidence(),release=await saveFabricationRelease(dir,original,signal);
 const later=evidence();later.attempt=4;later.design.name='Updated';
 const second=await saveFabricationRelease(dir,later,signal);
 job.status='failed';job.state.fabricationReleases=[release,second];
 await writeFile(jobPath,JSON.stringify(job));
 await writeFile(join(dir,'cad.json'),'{"wrong":"latest unchecked draft"}');
 const q='?fabrication='+release.version;
 const latest=await (await get('fabrication')).json(),pinned=await (await get('fabrication',q)).json();
 assert.equal(latest.fabrication.design.name,'Updated');assert.equal(pinned.fabrication.design.name,'Case');
 assert.equal(pinned.fabrication.attempt,3);assert.equal(pinned.status,'failed');assert.equal(pinned.fabrication.zipUrl.endsWith(q),true);
 assert.deepEqual(await (await get('cad.json',q)).json(),original.compiled);
 const zip=await get('fabrication.zip',q);
 assert.equal(zip.headers.get('Content-Type'),'application/zip');
 const members=unzipSync(new Uint8Array(await zip.arrayBuffer()));
 for(const [name,bytes] of Object.entries(original.pack.entries))assert.deepEqual(Buffer.from(members[name]),bytes);
 assert.equal((await get('cad.json','?fabrication='+randomUUID())).status,409);
 assert.equal((await get('cad.json')).status,409);assert.equal(JSON.parse(await readFile(jobPath)).status,'failed');
});
