import {gzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import { mkdir,readdir,cp,rm,writeFile,readFile } from 'node:fs/promises';
await rm('dist',{recursive:true,force:true});await mkdir('dist');
for(const page of ['workbench.html','forge-connect.html','forge-connect.js','forge-connect.css','design-review.html','consumer-review.js','consumer.js','consumer-jobs.js','consumer-run-selection.js','run-model-reference.js','consumer-progress.js','part-records.js','installed-parts.js','fabrication-package.js','assembly-joints.js','consumer.css','consumer-account.css','consumer-gallery.css','consumer-gallery.js','consumer-design-images.css','consumer-design-images.js','consumer-entry.css','consumer-workspace.css','consumer-viewer.css','consumer-interaction.css','consumer-interaction.js','consumer-wiring.js','assembly-wires.js','assembly-pin-anchors.js','panel-hardware-reference.js','purchased-body-details.js','forge-package.js','interaction-model.js','workbench-ui.css','consumer-account.js','consumer-cad.js','consumer-geometry.js','forge-source.js','forge-joints.js','native-features.js','cad-plan.js','cad-limits.js','cad-plan-compiler.js','cad-worker.js','consumer-service.js'])await cp(page,'dist/'+page);
await cp('team-compare.html','dist/compare.html');
await cp('team-origin.json','dist/team-origin.json');
await mkdir('dist/remote');
await cp('remote/index.html','dist/remote/index.html');
await cp('remote/origins.json','dist/remote/origins.json');
await mkdir('dist/remote/ui/assets',{recursive:true});
for(const asset of [
  "chat.7ff5e3f126ac7c110815.html",
  "chat.e5ae169b8e3f6cf33f16.html",
  "lazy-cad.170dcf38474cac251c3c.js",
  "lazy-cad.99f53db50a12cbdbd88d.js",
  "lazy-cad.d9d9c230e64c1310f7eb.js",
  "lazy-debug.8f948da22da567fb0469.js",
  "lazy-debug.e085bd11810ca982483c.js",
  "lazy-hardware.1ec3f55d19ec6a9d6b15.js",
  "lazy-hardware.320e718c71da32569e30.js",
  "lazy-hardware.df04054cd4673333d3c4.js",
  "lazy-wiring.063600ee7aace25d6293.js",
  "lazy-wiring.1d1c99dd2f4eafdda6ae.js",
  "lazy-wiring.d13fa803d2c0f3d9cd46.js",
  "workbench-chat.b5c12c924827c56957b6.css",
  "workbench-chat.b6199510a8ddab11ecaa.css",
  "workbench-chat.entry.00e657243cd4235d4fad.js",
  "workbench-chat.entry.04305ee2a18f7c811da7.js",
  "workbench-chat.entry.aa0f1f0db8dfe39936f1.js",
  "workbench-duplex-contents.7a177d52886ba649adf5.css",
  "workbench-duplex-contents.8f1331af695ba1668be0.css",
  "workbench-duplex-contents.e66bb4b2c9ece57571f3.css",
  "workbench-duplex-debug.1bb41d77e5137f2bea78.css",
  "workbench-duplex-viewer.08cffb43537ce029c54c.css",
  "workbench-duplex-viewer.672df1cb404bd9bfb376.css",
  "workbench-duplex-viewer.8f55e7dd0d81b00835d0.css",
  "workbench-principle.af6e8029e14abb4663e2.css",
  "workbench-wiring.b89a18f070d537374e96.css",
  "workbench-wiring.db8de3c5a66660cac0bb.css",
  "workbench-wiring.fc3388299b6980e66db9.css"
]){
  await cp('workbench-ui-v1/assets/'+asset,'dist/remote/ui/assets/'+asset);
}
await cp('consumer-intake.js','dist/consumer-intake.js');
await cp('consumer-intake-session.js','dist/consumer-intake-session.js');
await cp('kinematic-urdf.js','dist/kinematic-urdf.js');
await cp('urdf-viewer.html','dist/urdf-viewer.html');
await cp('urdf-viewer.css','dist/urdf-viewer.css');
await cp('assets/urdf','dist/assets/urdf',{recursive:true});
await cp('tools/node_modules/three/LICENSE','dist/assets/urdf/Three-LICENSE.txt');
const {build}=await import('esbuild');
await build({entryPoints:['tools/urdf-viewer.js'],outfile:'dist/assets/urdf/viewer.js',bundle:true,format:'esm',minify:true,legalComments:'eof'});
await cp('assets/ui','dist/assets/ui',{recursive:true});
await cp('assets/fflate','dist/assets/fflate',{recursive:true});
await cp('assets/xstate-fsm','dist/assets/xstate-fsm',{recursive:true});
await cp('assets/manifold-3d','dist/assets/manifold-3d',{recursive:true});
for(const skill of ['hardware-intake','hardware-document-reader','interaction-hardware','functional-review','hardware-design-policy','closed-loop-hardware','forgecad-official'])await cp('server/skills/'+skill,'dist/skills/'+skill,{recursive:true});
const helperFiles=(await readdir('extension',{withFileTypes:true})).filter(f=>f.isFile()&&/^[\w-]+\.(?:html|css|js|json|png)$/.test(f.name)).map(f=>f.name).sort();
for(const file of ['manifest.json','bridge.js','background.js','product.js','cart-readback.js','confirm.html','confirm.js'])if(!helperFiles.includes(file))throw Error('Missing browser helper file: '+file);
const helperArchive=resolve('dist/taobao-helper.zip');
if(process.platform==='win32'){
  execFileSync('powershell.exe',['-NoProfile','-Command',`Compress-Archive -LiteralPath ${helperFiles.map(f=>"'"+f+"'").join(',')} -DestinationPath '${helperArchive.replaceAll("'","''")}'`],{cwd:'extension'});
}else{
  execFileSync('zip',['-q','-X',helperArchive,...helperFiles],{cwd:'extension'});
}
for(const name of ['index.html','style.css','app.js','studio.js','mechanical.js','mechanical.css','mesh-renderer.js','assembly-hardware.js','part-geometry.js','model-selection.js','project-layout.js','assembly-handoff.js','hardware-library.js','hardware-library.css','wiring.js','wiring.css','frame.css','studio-entry.css','samples'])await cp(name,'dist/'+name,{recursive:true});
await mkdir('dist/forge');
const assets=(await readdir('forge',{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e})).filter(d=>d.isFile()&&/^pico-[\w-]+\.(forge\.js|stl|step|stp|glb|3mf)$/i.test(d.name)).map(d=>d.name).sort();
for(const name of assets)await cp('forge/'+name,'dist/forge/'+name);
await writeFile('dist/forge/assets.json',JSON.stringify(assets));

// Preserve per-model source links and license notices alongside their public geometry.
await cp('assets/hardware','dist/assets/hardware',{recursive:true});
for(const folder of await readdir('dist/assets/hardware',{withFileTypes:true})){
  if(!folder.isDirectory())continue;
  const dir='dist/assets/hardware/'+folder.name+'/',metadata=JSON.parse(await readFile(dir+'metadata.json','utf8'));
  let changed=false;
  for(const mesh of metadata.meshes){
    const data=await readFile(dir+mesh.file);
    if(data.length<48*1024)continue;
    mesh.previewGzip=mesh.file+'.gz';
    await writeFile(dir+mesh.previewGzip,gzipSync(data,{level:9}));changed=true;
  }
  if(changed)await writeFile(dir+'metadata.json',JSON.stringify(metadata,null,2));
}
await cp('assets/cad-reader','dist/assets/cad-reader',{recursive:true});
const wasm=await readFile('assets/cad-reader/occt-import-js.wasm');
await writeFile('dist/assets/cad-reader/occt-import-js.wasm.gz',gzipSync(wasm,{level:9}));

// The same assets and transforms that power the viewer, for CAD tools consuming the BOM.
const {catalog,picoLayout}=await import('../assembly-hardware.js');
const records=await Promise.all(Object.values(catalog).map(async ({id,dir,label})=>{
  const folder='assets/hardware/'+dir+'/', raw=JSON.parse(await readFile(folder+'metadata.json','utf8'));
  return {id,label,model:raw.label,metadata:folder+'metadata.json',license:raw.license,source:raw.sourceUrl,
    geometry:raw.meshes.map(m=>({file:folder+m.file,role:m.role||m.label,color:m.role==='lens'?(id==='green-led'?[56,194,106]:[225,67,59]):m.color})),...(raw.stepFile?{step:folder+raw.stepFile}:{}),...(raw.sourceFile?{sourceFile:folder+raw.sourceFile}:{})};
}));
await writeFile('dist/hardware-catalog.json',JSON.stringify({units:'mm',models:records},null,2));
await writeFile('dist/pico-layout.json',JSON.stringify({units:'mm',axis:'Z up',hardwareCatalog:'hardware-catalog.json',
  note:'Translations below apply to the catalog preview STL coordinates in mm. Original STEP files use their own axes and origins; see each metadata file before import. Default Pico layout study, not a verified assembly or wiring plan.',
  shell:[{file:'forge/pico-base.stl',translationMm:[0,0,0]},{file:'forge/pico-lid.stl',rotationAboutXDegrees:180,translationMm:[0,32,19]}],
  instances:picoLayout.map(({id,instance,translationMm})=>({model:id,instance,translationMm})),
  unplaced:['usb-cable','wire','screw']},null,2));
