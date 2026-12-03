import {createHash,randomUUID} from 'node:crypto';
import {readFile,rename,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {sameCadData} from './compiled-solid.mjs';
import {zipSync} from '../assets/fflate/zip-0.8.3.js';

const validVersion=value=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value||'');
const pathFor=(dir,version)=>join(dir,'fabrication-'+version+'.json');

// Only the in-process print check supplies these exact exported bytes.
export async function saveFabricationRelease(dir,{attempt,design,compiled,geometry,pack},signal){
 signal.throwIfAborted();
 const {deliverables,installation,assemblyFit,closedAssembly,printAcceptance}=geometry;
 const clean=report=>Array.isArray(report?.issues)&&!report.issues.length;
 if(!Number.isSafeInteger(attempt)||attempt<1||!deliverables?.checks?.some(c=>c.id.endsWith(':pieces'))||
    deliverables.checks.some(c=>c.status!=='pass')||![deliverables,installation,assemblyFit,closedAssembly,printAcceptance].every(clean)||
    !assemblyFit.rows?.length||assemblyFit.status!=='nominal-pass'||assemblyFit.geometrySource!=='compiled-stl'||
    closedAssembly.status!=='verified'||!closedAssembly.pairs?.length||printAcceptance.status!=='verified'||
    geometry.compilation?.status!=='compiled'||geometry.compilation.engine!==compiled?.engine||
    !Array.isArray(printAcceptance.files)||!design?.cadPlan||!sameCadData(compiled.cadPlan,design.cadPlan)||!pack?.entries)return null;
 const files=printAcceptance.files,members=Object.keys(pack.entries).filter(f=>f!=='manifest.json');
 if(files.length<2||members.length!==files.length||new Set(files.map(f=>f.file)).size!==files.length||
    files.some(f=>f.solid?.status!=='verified'||f.slicing?.status!=='verified'||!members.includes(f.file)||
      createHash('sha256').update(pack.entries[f.file]).digest('hex')!==f.sha256))return null;

 const version=randomUUID(),target=pathFor(dir,version),temp=target+'.tmp';
 const checks={deliverables,installation,assemblyFit,closedAssembly,printAcceptance};
 const snapshot={version,attempt,design,compiled,checks,archive:Buffer.from(zipSync(pack.entries,{level:5})).toString('base64')};
 try{
  await writeFile(temp,JSON.stringify(snapshot),{mode:0o600,signal});
  signal.throwIfAborted();
  await rename(temp,target);
 }finally{await rm(temp,{force:true});}
 return {version,attempt};
}

export async function readFabricationRelease(dir,job,request,action){
 const url=new URL(request.url),versions=job.state.fabricationReleases||[];
 const version=url.searchParams.get('fabrication')??versions.at(-1)?.version;
 if(!validVersion(version)||!versions.some(v=>v.version===version))
  return Response.json({error:'此任务尚无对应版本的外壳通过全部机械检查。'},{status:409,headers:{'Cache-Control':'no-store'}});
 const snapshot=JSON.parse(await readFile(pathFor(dir,version),'utf8'));
 const base='/api/design-jobs/'+job.id+'/',suffix='?fabrication='+version;
 const headers={'Cache-Control':'private, no-store'};
 if(action==='cad.json')return Response.json(snapshot.compiled,{headers});
 if(action==='fabrication.zip')return new Response(Buffer.from(snapshot.archive,'base64'),{headers:{
  ...headers,'Content-Type':'application/zip','Content-Disposition':'attachment; filename="formbench-fabrication.zip"'}});
 return Response.json({id:job.id,status:job.status,fabrication:{version,attempt:snapshot.attempt,design:snapshot.design,
  checks:snapshot.checks,cadUrl:base+'cad.json'+suffix,zipUrl:base+'fabrication.zip'+suffix}},{headers});
}
