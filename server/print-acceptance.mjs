import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createReadStream,constants} from 'node:fs';
import {access,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {homedir,tmpdir} from 'node:os';
import {delimiter,isAbsolute,join} from 'node:path';
import {checkCompile,compiledWorldSolid,decode,meshSolid} from './compiled-solid.mjs';
import {describeStabilityLocations,screenPrintStability} from './print-stability.mjs';
import {fabricationPackage} from '../fabrication-package.js';
import {meshBounds} from '../consumer-geometry.js';
import {occurrenceGroups} from '../installed-parts.js';
import {cadReviewKernel} from './interaction-geometry-review.mjs';

const execute=promisify(execFile);
const profile={nozzleMm:0.4,layerMm:0.2,perimeters:3,infillPercent:15,supports:false};
const scope='按下载的毫米 STL 核对连通实体与贴底面积。切片配置用于检查几何路径。自相交专项检查、材料公差与实际打印质量需另行验证。';

// Reconstruct the compile result, retaining occurrence and lid indices from the design.
// fabricationPackage applies the same grouping, print pose and encoding as the download.
export function makePackage(design,compiled){
 checkCompile(design,compiled);
 const bodies=design.cadPlan.bodies.map((b,i)=>{
  const c=compiled.bodies[i];
  if(design.parts[b.partIndex].kind!=='custom')return b;
  const triangles=decode(Buffer.from(c.stlBase64,'base64'));
  return {...b,exact:true,meshes:[{triangles}]};
 });
 return fabricationPackage(design,{exact:true,bodies});
}

async function findSlicer(env){
 const app='PrusaSlicer.app/Contents/MacOS/PrusaSlicer';
 const options=env.FORMBENCH_PRUSA_SLICER_BIN?[env.FORMBENCH_PRUSA_SLICER_BIN]:
  [join(homedir(),'.formbench','tools',app),join('/Applications',app),...(env.PATH||process.env.PATH||'').split(delimiter).filter(Boolean).map(p=>join(p,'prusa-slicer'))];
 for(const binary of options){
  if(!isAbsolute(binary))continue;
  try{await access(binary,constants.X_OK);return binary;}catch{/* Try the next local installation. */}
 }
 return null;
}

function boundsLabel({min,max}){
 const point=values=>'['+values.map(v=>Number(v.toFixed(3))).join(', ')+']';
 return point(min)+' 至 '+point(max)+' mm';
}

export function inspectSolid(lib,bytes){
 const triangles=decode(bytes),{min,max,sizeMm}=meshBounds([{triangles}]);
 let areaOnBedMm2=0;
 for(const [a,b,c] of triangles){
  const [ux,uy,uz]=b.map((v,k)=>v-a[k]),[vx,vy,vz]=c.map((v,k)=>v-a[k]);
  const cross=[uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx],twiceArea=Math.hypot(...cross);
  if(!twiceArea)throw Error('导出的 STL 含有零面积三角面。');
  if(cross[2]<0&&[a,b,c].every(p=>p[2]-min[2]<=1e-5))areaOnBedMm2-=cross[2]/2;
 }
 const solid=meshSolid(lib,triangles);
 try{
  const bodies=solid.decompose();
  try{
   const measurements={triangles:triangles.length,connectedBodies:bodies.length,volumeMm3:solid.volume(),boundsMm:{min,max},sizeMm,areaOnBedMm2};
   if(bodies.length!==1){
    const components=bodies.map(body=>({volumeMm3:body.volume(),boundsMm:body.boundingBox()}))
     .sort((a,b)=>Math.abs(b.volumeMm3)-Math.abs(a.volumeMm3)).slice(0,4);
    const listed=components.map(c=>Number(c.volumeMm3.toFixed(3))+' mm³，'+boundsLabel(c.boundsMm));
    const reason='打印文件必须对应一件连通的正体积实体。检测到 '+bodies.length+' 个连通分量。按体积列出'+
     (components.length<bodies.length?'最大的 '+components.length+' 个':'各分量')+'，范围使用导出 STL 的 XYZ 坐标。'+listed.join('；')+'。';
    return {status:'repair',...measurements,componentFrame:'exported-stl',components,reason};
   }
   if(!(areaOnBedMm2>0))throw Error('当前打印朝向缺少平坦的贴底面。');
   return {status:'verified',...measurements};
  }finally{for(const body of bodies)body.delete();}
 }finally{solid.delete();}
}

// The threshold suppresses sub-0.01 mm³ numerical slivers in faceted booleans.
// It is a per-pair volume threshold, not a dimensional clearance or production tolerance.
const overlapToleranceMm3=0.01;
export async function reviewCompiledAssembly(design,compiled,{signal}={}){
 const report={status:'not-applicable',scope:'在合盖位检查各安装实例编译后的 STL 与底壳、上盖及两壳之间的实体交集。采购件按编译参考几何核验，原厂曲面、安装路径与实物公差需另行验证。',
  toleranceMm3:overlapToleranceMm3,instances:[],pairs:[],issues:[]};
 const plan=design.cadPlan,checks=(plan?.fitChecks||[]).filter(f=>f.mountType!=='open-mount');
 if(!checks.length)return report;
 const cache=new Map(),seen=new Set();
 try{
  checkCompile(design,compiled);
  const lib=await cadReviewKernel();
  const get=i=>{
   if(!cache.has(i)){
    const b=compiled.bodies[i];if(!b)throw Error('未找到编译实体 #'+i);
    try{
     cache.set(i,compiledWorldSolid(lib,b));
    }catch(e){throw Error('「'+b.name+'」：'+e.message);}
   }
   return cache.get(i);
  };
  const compare=(left,right,kind)=>{
   signal?.throwIfAborted();
   if(left===right)throw Error('同一实体同时充当安装件、壳或盖：#'+left);
   const key=[Math.min(left,right),Math.max(left,right)].join('/');
   if(seen.has(key))return;seen.add(key);
   const a=get(left),b=get(right),boundsA=a.boundingBox(),boundsB=b.boundingBox();
   let volumeMm3=0,overlapBoundsWorldMm;
   if(boundsA.min.every((min,k)=>min<boundsB.max[k]&&boundsA.max[k]>boundsB.min[k])){
    const intersection=a.intersect(b);
    try{
     volumeMm3=intersection.volume();
     if(intersection.status()!=='NoError'||!Number.isFinite(volumeMm3))throw Error('实体交集计算失败。');
     if(volumeMm3>overlapToleranceMm3)overlapBoundsWorldMm=intersection.boundingBox();
    }finally{intersection.delete();}
   }
   const names=[left,right].map(i=>plan.bodies[i].name);
   report.pairs.push({kind,bodyIndices:[left,right],names,volumeMm3,...(overlapBoundsWorldMm?{overlapBoundsWorldMm}:{})});
   if(overlapBoundsWorldMm)report.issues.push('合盖干涉：「'+names.join('」与「')+'」重叠 '+volumeMm3.toFixed(3)+
    ' mm³。交集的装配 XYZ 坐标范围为 '+boundsLabel(overlapBoundsWorldMm)+'。');
  };
  for(const f of checks){
   const part=design.parts[f.partIndex],ids=part&&occurrenceGroups(plan,part,f.partIndex).groups.get(f.instanceIndex);
   const housing=f.housingBodyIndices||[],lids=f.lidBodyIndices||[];
   if(!ids?.length||!housing.length){report.issues.push('缺少对应的安装实例或壳体，无法检查合盖干涉。');continue;}
   report.instances.push({partIndex:f.partIndex,instanceIndex:f.instanceIndex,bodyIndices:ids,
    geometrySource:part.kind==='custom'?'compiled-custom':'compiled-reference',dimensionSource:part.dimensionSource||'unknown',
    hasImportedModel:Boolean(part.importedModel),catalogModelId:part.modelId||null});
   for(const i of ids){
    for(const j of housing)compare(i,j,'part-housing');
    for(const j of lids)compare(i,j,'part-lid');
   }
   for(const i of lids)for(const j of housing)compare(i,j,'lid-housing');
  }
 }catch(e){signal?.throwIfAborted();report.issues.push('合盖实体检查未完成：'+e.message);}
 finally{for(const solid of cache.values())solid.delete();}
 report.status=report.issues.length?'repair':'verified';
 return report;
}

async function readLayers(file,signal){
 const stream=createReadStream(file,{encoding:'utf8',signal});
 const reader=createInterface({input:stream,crlfDelay:Infinity});
 let version,lastZ,layerChanges=0,extrudedLayers=0,measuredLayers=0,continuous=true,layerExtruded=false,positionE=0,relativeE=false;
 const closeLayer=()=>{if(layerChanges&&layerExtruded)extrudedLayers++;layerExtruded=false;};
 try{
  for await(const line of reader){
   if(line.includes('generated by PrusaSlicer'))version=/generated by PrusaSlicer\s+(\S+)/i.exec(line)?.[1];
   if(line===';LAYER_CHANGE'){closeLayer();layerChanges++;continue;}
   if(line.startsWith(';Z:')){
    const z=Number(line.slice(3)),step=z-(lastZ??0);
    if(!Number.isFinite(z)||step<=0||step>profile.layerMm+0.001)continuous=false;
    measuredLayers++;
    lastZ=z;continue;
   }
   if(line.startsWith(';'))continue;
   const command=line.split(';',1)[0].trim();
   if(/^M8[23]\b/.test(command)){relativeE=command.startsWith('M83');continue;}
   const e=/(?:^|\s)E(-?[\d.]+)/.exec(command);
   if(!e)continue;
   const next=Number(e[1]);
   if(/^G92\b/.test(command)){positionE=next;continue;}
   if(!/^G0?1\b/.test(command))continue;
   if((relativeE?next:next-positionE)>0&&/\s[XY]-?[\d.]/.test(command))layerExtruded=true;
   positionE=relativeE?positionE+next:next;
  }
  closeLayer();return {version,layerChanges,extrudedLayers,lastZ,continuous:continuous&&measuredLayers===layerChanges};
 }finally{reader.close();stream.destroy();}
}

function slicerWarnings(output){
 const blocks=[];let block;
 for(const line of output.split(/\r?\n/)){
  const trimmed=line.trim();
  if(!trimmed)continue;
  if(/\b(?:warnings?|errors?|repaired|empty layer)\b/i.test(trimmed)){
   block=[trimmed];blocks.push(block);
  }else if(/^\d+(?:\.\d+)?\s*%?\s*=>/.test(trimmed))block=null;
  else if(block)block.push(trimmed);
 }
 return blocks.map(lines=>lines.join('\n'));
}

async function slice(binary,path,dir,height,signal){
 const output=path+'.gcode';
 const args=['--datadir',join(dir,'prefs'),'--center','100,100','--nozzle-diameter',String(profile.nozzleMm),
  '--layer-height',String(profile.layerMm),'--first-layer-height',String(profile.layerMm),'--perimeters',String(profile.perimeters),
  '--fill-density',profile.infillPercent+'%','--no-support-material','--gcode-comments','--export-gcode','--output',output,path];
 const {stdout,stderr}=await execute(binary,args,{cwd:dir,signal,timeout:120000,maxBuffer:2*1024*1024});
 const layers=await readLayers(output,signal);
 const warnings=[...slicerWarnings(stdout),...slicerWarnings(stderr)];
 const complete=layers.version&&layers.continuous&&layers.layerChanges>0&&layers.layerChanges===layers.extrudedLayers&&
  Math.abs(layers.lastZ-height)<=profile.layerMm+1e-4&&!warnings.length;
 return {status:complete?'verified':'repair',profile,...layers,warnings};
}

export async function reviewPrintAcceptance(design,compiled,env={}, {signal,requireTwoPieceEnclosure=false,closedAssembly,onVerifiedPackage}={}){
 const issues=[],files=[];
 const report={status:'not-applicable',scope,issues,files,slicer:'not-run'};
 if(!design.parts.some(p=>p.kind==='custom')&&!requireTwoPieceEnclosure)return report;
 let pack;
 try{pack=makePackage(design,compiled);}catch(e){return {...report,status:'repair',issues:[e.message]};}
 report.engine=compiled.engine;
 report.closedAssembly=closedAssembly??await reviewCompiledAssembly(design,compiled,{signal});
 issues.push(...report.closedAssembly.issues);
 const units=pack.manifest.parts.flatMap(p=>p.files);
 if(requireTwoPieceEnclosure){
  // Compare each declared housing pair, including designs with a separate BOM row for the lid.
  const filesFor=indices=>units.filter(f=>indices.some(i=>{
   const b=design.cadPlan.bodies[i],part=design.parts[b?.partIndex];if(!part||part.kind!=='custom')return false;
   const copy=b.instanceIndex??b.sourceMeshes?.instanceIndex??(part.qty===1?0:null);
   return copy!==null&&f.file.match(/^parts\/part-(\d+)-(\d+)(?:-|\.)/)?.slice(1).join('/')===[b.partIndex+1,copy+1].join('/')&&f.bodies.includes(b.name);
  }));
  const pairs=(design.cadPlan.fitChecks||[]).filter(f=>f.housingBodyIndices?.length&&f.lidBodyIndices?.length);
  if(!pairs.length||pairs.some(f=>{
   const upper=filesFor(f.lidBodyIndices),lower=filesFor(f.housingBodyIndices);
   return !upper.length||!lower.length||upper.some(file=>lower.includes(file));
  }))issues.push('上下壳需由装配定义分别对应到独立的加工 STL。');
 }
 const binary=await findSlicer(env);
 let dir;
 try{
  const lib=await cadReviewKernel();
  if(binary)dir=await mkdtemp(join(tmpdir(),'formbench-slice-'));
  for(const unit of units){
   signal?.throwIfAborted();
   const bytes=pack.entries[unit.file],row={file:unit.file,bodies:unit.bodies,quantity:unit.quantity,sha256:createHash('sha256').update(bytes).digest('hex')};
   files.push(row);
   try{row.solid=inspectSolid(lib,bytes);}catch(e){issues.push(unit.file+'：'+e.message);row.solid={status:'repair'};continue;}
   if(row.solid.status==='repair'){issues.push(unit.file+'：'+row.solid.reason);continue;}
   if(!binary){row.slicing={status:'unavailable'};continue;}
   const path=join(dir,'piece-'+files.length+'.stl');
   await writeFile(path,bytes);
   try{
    row.slicing=await slice(binary,path,dir,row.solid.sizeMm[2],signal);
    if(row.slicing.status!=='verified'){
     const v=row.slicing;
     issues.push(unit.file+'：无支撑切片未通过。'+(v.warnings.join(' ')||
      '需检查路径连续性与层高。有效挤出 '+v.extrudedLayers+'/'+v.layerChanges+' 层，末层高度 '+v.lastZ+' mm，模型高度 '+row.solid.sizeMm[2]+' mm。'));
     if(v.warnings.some(w=>/print stability/i.test(w))){
      try{
       v.stabilityLocations=screenPrintStability(lib,bytes,profile,signal);
       issues[issues.length-1]+=' '+describeStabilityLocations(v.stabilityLocations);
      }catch(error){signal?.throwIfAborted();v.stabilityLocations={error:error.message};}
     }
    }
   }catch(e){
    signal?.throwIfAborted();
    const reason=String(e.stderr||e.message).slice(-600);
    if(e.killed||typeof e.code!=='number'){row.slicing={status:'unavailable',reason};report.reason='本机切片器未能完成检查。';}
    else{issues.push(unit.file+'：切片失败。'+reason);row.slicing={status:'repair',reason};}
   }
  }
 }finally{if(dir)await rm(dir,{recursive:true,force:true});}
 report.slicer=binary?'PrusaSlicer':'unavailable';
 if(!binary)report.reason='未找到本机 PrusaSlicer，切片尚未执行。可通过 FORMBENCH_PRUSA_SLICER_BIN 指定可执行文件。';
 report.status=issues.length?'repair':report.reason?'unavailable':'verified';
 if(report.status==='verified')onVerifiedPackage?.(pack);
 return report;
}
