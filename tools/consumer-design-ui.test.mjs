// Browser-level generation/provenance contracts. No model network, accounts or purchase calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {chromium} from 'playwright';

const root=fileURLToPath(new URL('../',import.meta.url));
const types={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json'};
const fixture={name:'触摸盒',summary:'触摸顶面启动提醒。',steps:['接线'],parts:[{name:'控制板',spec:'接口板',model:'B1',qty:1,sizeMm:[30,20,9],role:'internal',dimensionSource:'estimated'}]};
const intake=(decision,coveredTurns,receipt)=>({version:1,decision,coveredTurns,receipt,
  preferences:[{quote:'原话 '+receipt,detail:['由服务保存的记录']}]
});
async function serveWorkbench(){
 const server=createServer(async(req,res)=>{try{const name=new URL(req.url,'http://local.test').pathname.slice(1)||'index.html';const full=path.resolve(root,name);if(!full.startsWith(root))throw Error();const body=await readFile(full);res.writeHead(200,{'Content-Type':types[path.extname(full)]||'application/octet-stream'});res.end(body)}catch{res.writeHead(404);res.end()}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 return {url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(r=>server.close(r))};
}
test('prompt, immutable regeneration, truthful backend model receipts, old projects and CAD state',async()=>{
 const {url,close}=await serveWorkbench();
 let b;
 try{
  b=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});
  const p=await b.newPage({reducedMotion:'reduce'});const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(10000);
  const prompt='能提醒我休息的桌上装置',question='你更希望怎样收到提醒？';
  const asked=intake('ask',0,'direct-ask'),ready=intake('ready',2,'direct-ready'),revised=intake('ready',3,'revision-ready');
  const firstVersion=intake('ready',2,'private-first-version'),secondVersion=intake('ready',3,'private-second-version');
  let first=true,release,failDiscussion=false;
  const gate=new Promise(resolve=>release=resolve),requests=[];
  await p.route('**/api/**',async route=>{
    const key=new URL(route.request().url()).pathname;
    if(key!=='/api/design'){
      const json=key==='/api/capabilities'?{ai:true,aiModel:'model-config',aiProvider:'local-codex'}:key==='/api/catalog'?{candidates:[]}:{configured:false,authenticated:false};
      return route.fulfill({json});
    }
    const req=route.request().postDataJSON();requests.push(req);
    if(req.action==='discuss'){
      if(failDiscussion)return route.fulfill({status:502,json:{error:'设计服务暂时不可用。'}});
      if(first){first=false;await gate;return route.fulfill({json:{decision:'ask',question,options:['光提醒','振动提醒'],intake:asked}})}
      return route.fulfill({json:{decision:'ready',options:[],question:'',intake:req.baseDesign?revised:ready}});
    }
    const answer=req.baseDesign?{...fixture,name:'第二个版本',generation:{provider:'openai-api',modelId:'model-returned',modelSource:'response'}}:{...fixture,generation:{provider:'local-codex',modelId:'model-config',modelSource:'configured'}};
    return route.fulfill({json:{design:answer,revisionIntake:req.baseDesign?secondVersion:firstVersion}});
  });
  await p.goto(url);await p.locator('#selected-model:not([hidden])').waitFor();
  assert.match(await p.locator('#selected-model').innerText(),/请求模型：model-config/);
  await p.locator('#wish').fill(prompt);await p.locator('#generate').click();
  assert(await p.locator('#entry-progress').isVisible());assert.equal(await p.locator('#entry-progress').getAttribute('data-phase'),'discuss');assert(await p.locator('#generate').isDisabled());release();
  await p.getByRole('group',{name:question}).waitFor();
  assert.equal(await p.getByRole('button',{name:'直接生成',exact:true}).count(),0);
  assert.ok(await p.getByRole('radio',{name:'由 AI 决定',exact:true}).isVisible());
  assert.deepEqual(requests.map(r=>r.action),['discuss']);
  await p.getByRole('radio',{name:'光提醒',exact:true}).check();
  assert.deepEqual(requests.map(r=>r.action),['discuss']);
  await p.getByRole('button',{name:'提交回答'}).click();
  await p.locator('#project:not([hidden])').waitFor();
  await p.locator('.project-origin > summary').click();
  assert.match(await p.locator('.model-stamp').innerText(),/本机 Codex.*请求指定模型：model-config.*未披露/);
  assert.deepEqual(requests.map(r=>r.action),['discuss','discuss','generate']);
  assert.deepEqual(requests.map(r=>r.intake),[undefined,asked,ready]);
  assert.ok(requests.every(r=>!Object.hasOwn(r,'revisionIntake')));
  assert.equal(requests.at(-1).conversation.at(-1).text,'光提醒');
  await p.waitForFunction(()=>JSON.parse(localStorage.getItem('formbench.consumer.guest.v1')||'[]').length===1);
  const savedFirst=await p.evaluate(()=>JSON.parse(localStorage.getItem('formbench.consumer.guest.v1'))[0]);
  assert.deepEqual(savedFirst.iteration.revisionIntake,firstVersion);
  assert.ok(!JSON.stringify(savedFirst.design).includes(firstVersion.receipt));
  await p.reload();await p.getByRole('button',{name:'我的项目'}).click();
  await p.locator('dialog button').filter({hasText:fixture.name}).click();
  await p.locator('#revision-prompt').fill('灯光减弱一半');await p.locator('#revise-design').click();
  await p.getByRole('heading',{name:'第二个版本',exact:true}).first().waitFor();
  await p.locator('.project-origin > summary').click();
  assert.match(await p.locator('.model-stamp').innerText(),/响应模型：model-returned/);
  const revision=requests.at(-1);assert.equal(revision.action,'generate');assert.equal(revision.prompt,prompt);
  assert.equal(requests.at(-2).action,'discuss');
  assert.deepEqual(requests.slice(-2).map(r=>r.intake),[undefined,revised]);
  assert.deepEqual(requests.slice(-2).map(r=>r.revisionIntake),[firstVersion,undefined]);
  assert.ok(!JSON.stringify(revision.baseDesign).includes(firstVersion.receipt));
  assert.equal(revision.baseDesign.parts[0].name,'控制板');assert.equal(revision.discussionStart,2);assert.equal(revision.conversation.at(-1).text,'灯光减弱一半');
  await p.waitForFunction(()=>JSON.parse(localStorage.getItem('formbench.consumer.guest.v1')||'[]').length===2);
  const savedVersions=await p.evaluate(()=>JSON.parse(localStorage.getItem('formbench.consumer.guest.v1')));
  assert.deepEqual(savedVersions.find(r=>r.design.name==='第二个版本').iteration.revisionIntake,secondVersion);
  assert.deepEqual(savedVersions.find(r=>r.design.name===fixture.name)?.iteration?.revisionIntake,firstVersion);
  await p.locator('#back').click();failDiscussion=true;
  await p.locator('#wish').fill('给门口做一个新的提示装置');await p.locator('#generate').click();
  await p.getByRole('alert').filter({hasText:'设计服务暂时不可用。'}).waitFor();
  assert.equal(requests.at(-1).prompt,'给门口做一个新的提示装置');
  assert.equal(requests.at(-1).action,'discuss');assert.equal(requests.at(-1).intake,undefined);
  assert.ok(!Object.hasOwn(requests.at(-1),'revisionIntake'));
  await p.locator('#cancel-discussion').click();failDiscussion=false;
  await p.getByRole('button',{name:'我的项目'}).click();await p.locator('dialog button').filter({hasText:'第二个版本'}).click();
  await p.locator('#previous-version').click();await p.getByRole('heading',{name:'触摸盒',exact:true}).first().waitFor();
  await p.evaluate(()=>{const a=JSON.parse(localStorage.getItem('formbench.consumer.guest.v1'));delete a[0].design.generation;delete a[0].iteration;a[0].design.parts[0].sizeMm=null;localStorage.setItem('formbench.consumer.guest.v1',JSON.stringify(a))});
  await p.locator('#back').click();await p.getByRole('button',{name:'我的项目'}).click();await p.locator('dialog button').filter({hasText:'第二个版本'}).click();
  await p.locator('.project-origin > summary').click();
  assert.match(await p.locator('.model-stamp').innerText(),/未记录/);await p.locator('[data-cc-status]').getByText(/尺寸|需要/).waitFor();
  failDiscussion=true;await p.locator('#revision-prompt').fill('声音轻一点');await p.locator('#revise-design').click();
  await p.getByRole('alert').filter({hasText:'设计服务暂时不可用。'}).waitFor();
  assert.equal(requests.at(-1).action,'discuss');assert.ok(!Object.hasOwn(requests.at(-1),'revisionIntake'));
  await p.locator('#cancel-discussion').click();assert(!(await p.locator('#revise-design').isDisabled()));
  assert.equal(await p.locator('#revision-prompt').inputValue(),'声音轻一点');await p.locator('#back').click();
  await p.getByRole('button',{name:'状态灯示例'}).click();await p.locator('#geometry-state[data-phase=ready]').waitFor();
  await p.locator('[data-cc-mode=inside]').click();await p.waitForFunction(()=>document.querySelector('#geometry-state')?.textContent.includes('内部'));assert.equal(await p.locator('[data-cc-mode=inside]').getAttribute('aria-pressed'),'true');
  await p.locator('#view-parts').click();
  assert.equal(await p.locator('#view-parts').getAttribute('aria-pressed'),'true');
  const search=p.locator('#part-search'),listed=p.locator('#items .part:visible');
  const allNames=await listed.locator('.part-name h3').allTextContents();
  assert.ok(allNames.includes('绿色 LED')&&allNames.includes('红色 LED'));
  await search.fill('绿色');
  assert.deepEqual(await listed.locator('.part-name h3').allTextContents(),['绿色 LED']);
  await listed.getByRole('checkbox').uncheck();
  await search.fill('');
  assert.deepEqual(await listed.locator('.part-name h3').allTextContents(),allNames);
  const unchecked=listed.filter({has:p.locator('input.include:not(:checked)')});
  assert.deepEqual(await unchecked.locator('.part-name h3').allTextContents(),['绿色 LED']);
  for(const [viewport,usesDetailsTab] of [[{width:1280,height:800},false],[{width:390,height:844},true]]){
    await p.setViewportSize(viewport);
    const detailsTab=p.locator('#view-details');
    if(usesDetailsTab){
      await detailsTab.click();
      assert.equal(await detailsTab.getAttribute('aria-pressed'),'true');
    }else assert.equal(await detailsTab.isVisible(),false);
    const revisionField=p.locator('#revision-prompt'),note=usesDetailsTab?'把绿色灯调暗':'增加红灯亮度';
    assert(await revisionField.isVisible()&&await revisionField.isEditable());
    await revisionField.fill(note);
    assert.equal(await revisionField.inputValue(),note);
    await p.locator('#view-model').click();
    assert(await p.locator('#cad-panel').isVisible());
    assert.equal(await p.locator('[data-cc-mode=inside]').getAttribute('aria-pressed'),'true');
    if(usesDetailsTab)await detailsTab.click();
    assert.equal(await revisionField.inputValue(),note);
  }
  await p.setViewportSize({width:1280,height:800});
  await p.getByRole('button',{name:'我的项目'}).click();await p.locator('dialog button').filter({hasText:'第二个版本'}).click();await p.locator('#geometry-state[data-phase=error]').waitFor();assert.deepEqual(errors,[]);
  const requestsBeforeRetry=requests.length;
  await p.locator('#revision-prompt').fill('保留这个修改意见');
  const previousCanvas=await p.locator('#cad-panel canvas').elementHandle();
  await p.getByRole('button',{name:'重新加载模型'}).click();
  await p.locator('#geometry-state[data-phase=error]').waitFor();
  assert.equal(await previousCanvas.evaluate(canvas=>canvas.isConnected),false);
  assert.equal(await p.locator('#revision-prompt').inputValue(),'保留这个修改意见');
  assert.equal(requests.length,requestsBeforeRetry);
  const handoff=await b.newContext({reducedMotion:'reduce'}),designRequests=[],meshFiles=[];
  let verifyPrivateBranch=false;
  await handoff.route(/https:\/\/formwork-ui-test\.github\.io\/|http:\/\/127\.0\.0\.1:4173\//,async route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname.startsWith('/api/')){
      if(pathname==='/api/design'){
        const body=route.request().postDataJSON();designRequests.push(body);
        if(!verifyPrivateBranch)return route.fulfill({status:500,json:{error:'Unexpected design request'}});
        return route.fulfill({json:body.action==='discuss'?{decision:'ready',question:'',options:[]}:{design:{...fixture,name:'从水平示例另存'}}});
      }
      return route.fulfill({json:pathname==='/api/capabilities'?{ai:true,aiProvider:'openai-api'}:pathname==='/api/catalog'?{candidates:[]}:{configured:false,authenticated:false}});
    }
    if(pathname.startsWith('/samples/fist-bump')&&pathname.endsWith('-cad.json'))meshFiles.push(pathname);
    const response=await fetch(url+pathname);
    await route.fulfill({status:response.status,contentType:response.headers.get('content-type'),body:Buffer.from(await response.arrayBuffer())});
  });
  const latest=JSON.parse(await readFile(path.join(root,'samples/fist-bump.json'),'utf8'));
  const history=JSON.parse(await readFile(path.join(root,'samples/fist-bump.v1.json'),'utf8'));
  assert.equal(latest.iteration.previousId,'builtin:fist-bump:v1');
  assert.notDeepEqual(latest.design.cadPlan.motions[0].axis,history.design.cadPlan.motions[0].axis);
  const publicPage=await handoff.newPage();await publicPage.goto('https://formwork-ui-test.github.io/?example=fist');
  for(const version of [2,1]){
    if(version===1){
      await publicPage.locator('#previous-version').click();
      await publicPage.waitForURL('**/?example=fist&version=1');
      await publicPage.reload();
    }
    const transfer=publicPage.getByRole('button',{name:'在本机继续修改'});
    await transfer.waitFor();assert.equal(await publicPage.locator('#version-label').innerText(),'第 '+version+' 版');
    await publicPage.locator('#geometry-state[data-phase=ready]').waitFor();
    assert.ok(meshFiles.includes(version===1?'/samples/fist-bump.v1-cad.json':'/samples/fist-bump-cad.json'));
    if(version===2){
      const readDownload=async button=>{
        const [download]=await Promise.all([publicPage.waitForEvent('download'),button.click()]);
        assert.ok(download.suggestedFilename().endsWith('.forge.js'));
        return readFile(await download.path(),'utf8');
      };
      const assembly=await readDownload(publicPage.locator('#download-forge'));
      await publicPage.locator('[data-cc-files] summary').click();
      const [urdf]=await Promise.all([publicPage.waitForEvent('download'),publicPage.getByRole('button',{name:'下载运动学 URDF 工程'}).click()]);
      assert.equal(urdf.suggestedFilename(),'formbench-kinematics.zip');
      const zip=await readFile(await urdf.path());
      assert.equal(zip.readUInt32LE(0),0x04034b50);
      assert.ok(zip.includes(Buffer.from('model.urdf'))&&zip.includes(Buffer.from('meshes/body_')));
      const board=await readDownload(publicPage.getByRole('button',{name:/固定交互控制板.*可编辑模型/}));
      for(const source of [assembly,board]){
        assert.match(source,/xiao-esp32s3/);assert.match(source,/const portSolid=/);assert.match(source,/castellated/);
      }
      const {bodies,motions:[stroke]}=latest.design.cadPlan;
      const prismatic=assembly.split('\n').filter(line=>line.includes('mechanism.addPrismatic('));
      assert.equal(prismatic.length,1);
      assert.ok(prismatic[0].includes(JSON.stringify('1. '+stroke.name)));
      assert.ok(prismatic[0].includes('axis:'+JSON.stringify(stroke.axis)+', min:0, max:'+stroke.travelMm+', default:0'));
      bodies.forEach(({name},i)=>{
        assert.ok(assembly.includes('mechanism.addPart('+JSON.stringify(name)+','));
        const jointAttachment=', "Motion frame 1", '+JSON.stringify(name)+');';
        assert.equal(assembly.includes(jointAttachment),stroke.movingBodyIndices.includes(i),name);
      });
      assert.match(assembly,/mechanism\.toJointsView\(/);
      assert.doesNotMatch(board,/mechanism\.|addPrismatic\(/);
      const latestFeedback=latest.iteration.conversation.filter(t=>t.role==='user').at(-1).text;
      assert.ok(latestFeedback.trim());await publicPage.locator('.iteration-history summary').click();
      assert.ok((await publicPage.locator('.iteration-history ol').innerText()).includes(latestFeedback));
    }else assert.equal(await publicPage.locator('#previous-version').count(),0);
    const feedback='第 '+version+' 版的行程缩短至 12 mm，保留拳面';
    await publicPage.locator('#revision-prompt').fill(feedback);
    const opened=handoff.waitForEvent('page');await transfer.click();const localPage=await opened;
    await localPage.waitForFunction(v=>document.querySelector('#revision-prompt')?.value===v,feedback);
    assert.equal(localPage.url(),'http://127.0.0.1:4173/?example=fist&version='+version);
    assert.equal(await localPage.locator('#version-label').innerText(),'第 '+version+' 版');
    await localPage.close();
  }
  assert.deepEqual(designRequests,[]);
  verifyPrivateBranch=true;
  const branch=await handoff.newPage();await branch.goto('http://127.0.0.1:4173/?example=fist&version=1');
  await branch.locator('#revision-prompt').fill('保留水平方向，缩短行程');
  await branch.locator('#revise-design').click();await branch.getByRole('heading',{name:'从水平示例另存',exact:true}).first().waitFor();
  assert.equal(await branch.locator('#version-label').innerText(),'第 2 版');
  assert.deepEqual(designRequests.map(req=>req.action),['discuss','generate']);
  assert.deepEqual(designRequests.at(-1).baseDesign.cadPlan.motions[0].axis,history.design.cadPlan.motions[0].axis);
  assert.equal(designRequests.at(-1).prompt,history.prompt);
  await branch.locator('#previous-version').click();await branch.getByRole('heading',{name:history.design.name,exact:true}).first().waitFor();
  assert.equal(await branch.locator('#version-label').innerText(),'第 1 版');
  const fromGuest=await branch.evaluate(()=>JSON.parse(localStorage.getItem('formbench.consumer.guest.v1')));
  const savedBranch=fromGuest.find(record=>record.design.name==='从水平示例另存');
  assert.ok(savedBranch,JSON.stringify(fromGuest.map(record=>({id:record.id,name:record.design.name,iteration:record.iteration}))));
  assert.ok(savedBranch.iteration.previousId&&fromGuest.some(record=>record.id===savedBranch.iteration.previousId));
  await handoff.close();
 }finally{await b?.close();await close()}
});

test('grouped interview supports editable choices, typed answers and scoped delegation before design starts',async()=>{
 const {url,close}=await serveWorkbench();
 let browser;
 try{
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const questions=[
   {topic:'outcome',question:'你想让装置提醒你哪件事？',options:['赶上出门时间','把要带的物品拿齐']},
   {topic:'use',question:'你一般在哪里准备出门？',options:['玄关','车库']},
   {topic:'use',question:'提醒时旁边通常有人吗？',options:['通常有','我一个人']}
  ];
  const follow={topic:'use',question:'出发前多久收到提醒比较合适？',options:[]};
  const requests=[];
  await page.route('**/api/**',async route=>{
   const api=new URL(route.request().url()).pathname;
   if(api!=='/api/design')return route.fulfill({json:api==='/api/capabilities'?{ai:true}:{}});
   const req=route.request().postDataJSON();requests.push(req);
   if(req.action==='generate')return route.fulfill({json:{design:fixture}});
   const groups=[questions,[follow],[]],batch=groups[requests.length-1];
   return route.fulfill({json:batch.length?{decision:'ask',questions:batch}:{decision:'ready'}});
  });
  await page.goto(url);await page.locator('#wish').fill('帮我做个出门提醒');await page.locator('#generate').click();
  const groups=questions.map(q=>page.getByRole('group',{name:q.question,exact:true}));
  const submit=page.getByRole('button',{name:'提交回答'});
  await groups[2].waitFor();
  await groups[0].getByRole('radio',{name:questions[0].options[1]}).check();
  await groups[0].getByRole('radio',{name:questions[0].options[0]}).check();
  await groups[1].getByRole('radio',{name:'自己填写'}).check();
  const custom=groups[1].getByRole('textbox');
  assert.ok(await custom.evaluate(el=>el===document.activeElement));
  await custom.fill('自行车棚');await groups[2].getByRole('radio',{name:'由 AI 决定'}).check();
  assert.ok(await submit.isEnabled());await custom.fill('  ');assert.ok(await submit.isDisabled());
  await custom.fill('自行车棚');assert.deepEqual(requests.map(r=>r.action),['discuss']);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await submit.click();await page.getByRole('group',{name:follow.question}).waitFor();
  assert.equal(requests.length,2);assert.equal(requests[1].conversation.length,6);
  assert.deepEqual(requests[1].conversation.filter(t=>t.role==='user'),[
   {role:'user',text:'赶上出门时间'},{role:'user',text:'自行车棚'},{role:'user',text:'这个选择由 AI 决定。',delegated:true}
  ]);
  assert.deepEqual(requests[1].conversation.filter(t=>t.role==='assistant').map(t=>t.topic),['outcome','use','use']);
  await page.getByRole('radio',{name:'自己填写'}).check();await page.getByRole('textbox',{name:follow.question+' 自己填写'}).fill('提前十分钟');await submit.click();
  await page.locator('#project:not([hidden])').waitFor();
  assert.deepEqual(requests.map(r=>r.action),['discuss','discuss','discuss','generate']);
  assert.equal(requests.at(-1).conversation.length,8);assert.deepEqual(requests[2].conversation,requests[3].conversation);
  assert.deepEqual(requests.at(-1).conversation.at(-1),{role:'user',text:'提前十分钟'});
 }finally{await browser?.close();await close()}
});

const sol='gpt-6.2-sol',luna='gpt-6-luna';
const model=(id,label,efforts)=>({id,label,efforts,defaultEffort:'max'});
const apiModels=[model(sol,'Sol',['low','high','max']),model('gpt-6.2-astra','Astra',['max'])];
const codexModels=[model(sol,'Sol',['medium','high','max','ultra']),model(luna,'GPT-6-Luna',['high','max','ultra'])];
async function runSelectionWorkbench(t){
 const {url,close}=await serveWorkbench();
 let browser;
 t.after(async()=>{
  // The final navigation can still be fetching static files from this server.
  try{
   for(const tab of browser?.contexts()||[])await tab.unrouteAll({behavior:'wait'});
  }finally{try{await browser?.close()}finally{await close()}}
 });
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome'});
 const context=await browser.newContext(),pages='https://formwork-settings-test.github.io',local='http://127.0.0.1:4173';
 context.setDefaultTimeout(8000);
 const requests=[],id='01234567-89ab-cdef-0123-456789abcdef';
 const state={complete:false,reads:0,models:codexModels,codexEffort:'max',selected:{}};
 await context.route('**/*',async route=>{
  const u=new URL(route.request().url()),request=route.request();
  if(![local,pages].includes(u.origin))return route.abort();
  if(!u.pathname.startsWith('/api/')){
   const res=await fetch(url+u.pathname);
   return route.fulfill({status:res.status,contentType:res.headers.get('content-type'),body:Buffer.from(await res.arrayBuffer())});
  }
  assert.equal(u.origin,local);
  if(u.pathname==='/api/capabilities')return route.fulfill({json:{ai:true,aiProvider:'openai-api',aiModel:sol,designJobs:true,...state.capabilities,
   designProviders:[{id:'openai-api',model:sol,models:apiModels},{id:'local-codex',model:sol,effort:state.codexEffort,models:state.models}]}});
  if(['/api/design','/api/design-jobs'].includes(u.pathname)){
   const data=request.postDataJSON();
   const selection=Object.fromEntries(['provider','model','effort','procurementMode'].filter(key=>Object.hasOwn(data,key)).map(k=>[k,data[k]]));
   requests.push({path:u.pathname,action:data.action,selection});
   if(u.pathname==='/api/design')return route.fulfill({json:{decision:'ready'}});
   state.selected=selection;
   return route.fulfill({status:202,json:{id,status:'running',provider:selection.provider,policy:selection.provider,
    model:selection.model,effort:selection.effort,progress:{stage:'sourcing'}}});
  }
  if(u.pathname==='/api/design-jobs/'+id){
   state.reads++;
   const selection=state.selected,provider=selection.provider?.startsWith('local-codex')?'local-codex':'openai-api';
   return route.fulfill({json:{id,policy:selection.provider||'auto',provider,model:selection.model,effort:selection.effort,
    ...(state.complete?{status:'complete',prompt:'会发光的钥匙扣',design:fixture}:{status:'running',progress:{stage:'sourcing'}})}});
  }
  return route.fulfill({json:{}});
 });
 return {context,pages,local,requests,state,id};
}
test('deferred procurement survives Pages handoff, model selection and reload without starting product searches',async t=>{
 const {context,pages,local,requests,state}=await runSelectionWorkbench(t);
 const publicPage=await context.newPage();
 await publicPage.goto(pages+'/?new=1');
 await publicPage.getByRole('button',{name:'在本机生成'}).waitFor();
 await publicPage.locator('.run-options summary').click();
 await publicPage.locator('#run-procurement').selectOption('deferred');
 await publicPage.locator('#run-provider').selectOption('local-codex');
 await publicPage.locator('#run-model').selectOption(luna);
 await publicPage.locator('#wish').fill('会发光的钥匙扣');
 const opened=context.waitForEvent('page');await publicPage.locator('#generate').click();
 const page=await opened;await page.waitForURL(local+'/**');
 const products=[];
 page.on('request',r=>{if(/\/api\/(?:catalog|products)|taobao\.com/.test(r.url()))products.push(r.url())});
 await page.locator('#run-model option[value="'+luna+'"]:enabled').waitFor({state:'attached'});
 assert.equal(await page.locator('#run-procurement').inputValue(),'deferred');
 await page.locator('#generate:enabled').click();
 await page.locator('#entry-progress[data-phase=sourcing]').waitFor();
 assert.deepEqual(requests.map(r=>r.selection.procurementMode),['deferred','deferred']);
 await page.reload();await page.locator('#entry-progress[data-phase=sourcing]').waitFor();
 state.complete=true;await page.locator('#view-parts').click();
 await page.getByText(/采购暂缓/).waitFor();
 assert.ok(await page.locator('#shopping-cart').isHidden());
 assert.equal(await page.locator('[data-pick]').count(),0);
 assert.deepEqual(products,[]);
});
async function selectionValues(page){
 return Promise.all(['provider','model','effort'].map(k=>page.locator('#run-'+k).inputValue()));
}
function enabledChoices(page,id){
 return page.locator('#run-'+id+' option:not([disabled])').evaluateAll(options=>options.map(o=>o.value));
}

const durableOwner='a'.repeat(64);
const uuidV4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const postsTo=path=>req=>req.method()==='POST'&&new URL(req.url()).pathname===path;

test('durable intake replays the exact photographed answer after disconnect and refresh, then cancels a fresh draft',async t=>{
 const {context,local,state}=await runSelectionWorkbench(t);
 state.capabilities={intakeResume:'durable',intakeResumeOwner:durableOwner,designImages:true};
 state.complete=true;
 const page=await context.newPage();
 const prompt='按照片做一个桌面提醒灯',nextPrompt='做一个安静的桌面计时器';
 const question='你希望怎样收到提醒？',answer='灯光渐亮';
 const asked=intake('ask',0,'photo-question'),ready=intake('ready',2,'photo-answer');
 const initial=[],answered=[],starts=[],cancels=[],newDrafts=[];
 const release=Promise.withResolvers(),finishCancelled=Promise.withResolvers();
 await page.route('**/api/**',async route=>{
  const req=route.request();
  if(postsTo('/api/intake-cancel')(req)){
   cancels.push(req.postData());return route.fulfill({json:{cancelled:true}});
  }
  if(postsTo('/api/design-jobs')(req))starts.push(req.postDataJSON());
  if(!postsTo('/api/design')(req))return route.fallback();
  const body=req.postDataJSON();
  assert.equal(body.action,'discuss');
  if(body.prompt===nextPrompt){
   newDrafts.push(req.postData());
   await finishCancelled.promise;
   return route.fulfill({json:{decision:'ready',intake:ready}}).catch(()=>{});
  }
  assert.equal(body.prompt,prompt);
  if(!body.conversation.length){
   initial.push(req.postData());
   if(initial.length===1)return route.fulfill({status:504,json:{error:'访谈响应超时'}});
   return route.fulfill({json:{decision:'ask',question,options:[answer],intake:asked}});
  }
  answered.push(req.postData());
  if(answered.length===1)return route.abort('connectionreset');
  if(answered.length===2){
   await release.promise;
   return route.abort().catch(()=>{});
  }
  return route.fulfill({json:{decision:'ready',intake:ready}});
 });
 await page.goto(local+'/?new=1');
 const photoBase64=await page.evaluate(()=>{
  const canvas=document.createElement('canvas');canvas.width=canvas.height=16;
  canvas.getContext('2d').fillRect(0,0,16,16);return canvas.toDataURL().split(',')[1];
 });
 await page.locator('#new-design-images:not([disabled])').setInputFiles({name:'lamp.png',mimeType:'image/png',buffer:Buffer.from(photoBase64,'base64')});
 await page.getByRole('img',{name:'参考照片 1'}).waitFor();
 await page.locator('#wish').fill(prompt);await page.locator('#generate').click();
 const group=page.getByRole('group',{name:question});
 await group.waitFor();
 assert.equal(initial.length,2);assert.equal(initial[1],initial[0]);
 const first=JSON.parse(initial[0]);
 assert.equal(first.intakeOwner,durableOwner);
 assert.match(first.intakeSessionId,uuidV4);assert.match(first.intakeTurnId,uuidV4);
 assert.match(first.images[0].dataUrl,/^data:image\/jpeg;base64,/);
 await page.reload();await group.waitFor();
 assert.equal(await page.locator('#wish').inputValue(),prompt);
 assert.equal(initial.length,2,'the saved question can be answered without repeating its request');
 await group.getByRole('radio',{name:answer}).check();
 let answerRequests=0;
 const retry=page.waitForRequest(req=>postsTo('/api/design')(req)&&req.postDataJSON().conversation.length>0&&++answerRequests===2);
 await page.getByRole('button',{name:'提交回答'}).click();await retry;
 try{await page.reload();}finally{release.resolve();}
 await page.locator('#project:not([hidden])').waitFor();
 assert.equal(answered.length,3);
 assert.ok(answered.every(raw=>raw===answered[0]),'retries preserve the exact serialized question, answer and picture');
 const responseBody=JSON.parse(answered[0]);
 assert.equal(responseBody.intakeOwner,first.intakeOwner);
 assert.equal(responseBody.intakeSessionId,first.intakeSessionId);assert.deepEqual(responseBody.intake,asked);
 assert.match(responseBody.intakeTurnId,uuidV4);assert.notEqual(responseBody.intakeTurnId,first.intakeTurnId);
 assert.deepEqual(responseBody.images,first.images);
 assert.equal(responseBody.conversation.length,2);assert.match(responseBody.conversation[0].text,/你希望怎样收到提醒/);
 assert.deepEqual(responseBody.conversation[1],{role:'user',text:answer});
 assert.equal(starts.length,1);assert.deepEqual(starts[0].intake,ready);
 for(const field of ['intakeOwner','intakeSessionId','intakeTurnId'])assert.ok(!Object.hasOwn(starts[0],field),field);
 assert.deepEqual(starts[0].images,first.images);assert.deepEqual(starts[0].conversation,responseBody.conversation);
 await page.locator('#back').click();await page.locator('#wish').fill(nextPrompt);
 const freshStart=page.waitForRequest(postsTo('/api/design'));
 await page.locator('#generate').click();const next=(await freshStart).postDataJSON();
 assert.match(next.intakeSessionId,uuidV4);assert.notEqual(next.intakeSessionId,first.intakeSessionId);
 assert.deepEqual(next.conversation,[]);assert.equal(next.intake,undefined);
 const stopped=page.waitForResponse(res=>postsTo('/api/intake-cancel')(res.request()));
 try{await page.locator('#cancel-discussion').click();await stopped;}finally{finishCancelled.resolve();}
 assert.deepEqual(cancels,[newDrafts[0]]);
 await page.reload();await page.locator('#generate:not([disabled])').waitFor();
 assert.equal(await group.count(),0);assert.equal(newDrafts.length,1);assert.equal(starts.length,1);
});

test('durable intake does not submit a second job when reloaded before the first job ID arrives',async t=>{
 const {context,local,state}=await runSelectionWorkbench(t);
 state.capabilities={intakeResume:'durable',intakeResumeOwner:durableOwner};
 const page=await context.newPage(),discussions=[],jobs=[],release=Promise.withResolvers();
 const ready=intake('ready',0,'waiting-for-job-id');
 await page.route('**/api/design',route=>{
  discussions.push(route.request().postDataJSON());
  return route.fulfill({json:{decision:'ready',intake:ready}});
 });
 await page.route('**/api/design-jobs',async route=>{
  jobs.push(route.request().postDataJSON());
  await release.promise;return route.abort().catch(()=>{});
 });
 await page.goto(local+'/?new=1');await page.locator('#wish').fill('做一个门口提醒器');
 const started=page.waitForRequest(postsTo('/api/design-jobs'));
 try{
  await page.locator('#generate').click();await started;await page.reload();
  const panel=page.locator('#entry-conversation');
  await panel.getByRole('alert').filter({hasText:'此前已开始生成，暂未收到任务编号'}).waitFor();
  assert.equal(await panel.getByRole('button',{name:'重试',exact:true}).count(),0);
  await assert.rejects(page.waitForRequest(postsTo('/api/design-jobs'),{timeout:1600}),{name:'TimeoutError'});
  assert.deepEqual(discussions.map(req=>req.action),['discuss']);
  assert.deepEqual(jobs.map(req=>[req.action,req.intake]),[['generate',ready]]);
 }finally{release.resolve();}
});

test('durable intake limits automatic retries and keeps terminal or unavailable interviews paused on reload',async t=>{
 const {context,local,state,requests}=await runSelectionWorkbench(t);
 const cases=[
  {label:'durable 504 exhausts two automatic retries',capability:'durable',status:504,count:3},
  {label:'durable 524 proxy timeout triggers a bounded retry',capability:'durable',status:524,count:3},
  {label:'durable 504 marked nonretryable stays paused',capability:'durable',status:504,retryable:false,count:1},
  {label:'durable billing action is terminal',capability:'durable',status:429,actionRequired:'api-billing',count:1},
  {label:'durable 403 is terminal',capability:'durable',status:403,count:1},
  {label:'unavailable runtime leaves a 504 for manual retry',capability:'unavailable',status:504,count:1}
 ];
 for(const {label,capability,status,actionRequired,retryable,count} of cases)await t.test(label,async()=>{
  state.capabilities={intakeResume:capability,...(capability==='durable'?{intakeResumeOwner:durableOwner}:{})};
  const page=await context.newPage(),sent=[],releaseRetry=Promise.withResolvers();
  try{
   await page.route('**/api/design',async route=>{
    sent.push(route.request().postData());
    if(count===3&&sent.length===2){
     await releaseRetry.promise;return route.abort().catch(()=>{});
    }
    return route.fulfill({status,json:{error:label,...(actionRequired?{actionRequired}:{}),...(retryable===undefined?{}:{retryable})}});
   });
   await page.goto(local+'/?new=1');
   let seen=0;
   const inFlight=count===3?page.waitForRequest(req=>postsTo('/api/design')(req)&&++seen===2):null;
   await page.locator('#wish').fill('制作一个收纳提醒装置');await page.locator('#generate').click();
   if(inFlight){await inFlight;await page.reload();releaseRetry.resolve();}
   await page.locator('#entry-conversation [role=alert]').filter({hasText:label}).waitFor();
   assert.equal(sent.length,count);assert.ok(sent.every(raw=>raw===sent[0]));
   if(count===1)await assert.rejects(page.waitForRequest(postsTo('/api/design'),{timeout:1600}),{name:'TimeoutError'});
   await page.reload();await page.waitForLoadState('networkidle');
   if(capability==='durable'&&!actionRequired)await page.getByRole('button',{name:'重试',exact:true}).waitFor();
   await assert.rejects(page.waitForRequest(postsTo('/api/design'),{timeout:1600}),{name:'TimeoutError'});
   assert.equal(sent.length,count,'reloading cannot reset the automatic retry allowance');
   assert.deepEqual(requests,[]);
  }finally{releaseRetry.resolve();await page.close();}
 });
});

test('durable intake can manually resume an interrupted last attempt with the same turn',async t=>{
 const {context,local,state}=await runSelectionWorkbench(t);
 state.capabilities={intakeResume:'durable',intakeResumeOwner:durableOwner};
 const page=await context.newPage(),sent=[],release=Promise.withResolvers();
 const question='提醒音量应该多大？';
 await page.route('**/api/design',async route=>{
  sent.push(route.request().postData());
  if(sent.length<3)return route.fulfill({status:504,json:{error:'超时'}});
  if(sent.length===3){await release.promise;return route.abort().catch(()=>{});}
  return route.fulfill({json:{decision:'ask',question,options:['安静'],intake:intake('ask',0,'manual-retry')}});
 });
 await page.goto(local+'/?new=1');await page.locator('#wish').fill('做一个轻声的桌面提醒器');
 let count=0;
 const lastAttempt=page.waitForRequest(req=>postsTo('/api/design')(req)&&++count===3);
 await page.locator('#generate').click();
 try{await lastAttempt;await page.reload();}finally{release.resolve();}
 const retry=page.getByRole('button',{name:'重试',exact:true});await retry.waitFor();assert.equal(sent.length,3);
 await retry.click();await page.getByRole('group',{name:question}).waitFor();
 assert.equal(sent.length,4);assert.ok(sent.every(raw=>raw===sent[0]));
});

test('durable intake restores a saved question only for the same service owner',async t=>{
 const {context,local,state}=await runSelectionWorkbench(t);
 state.capabilities={intakeResume:'durable',intakeResumeOwner:durableOwner};
 const page=await context.newPage(),writes=[];
 const question='你会在哪个房间使用？';
 await page.route('**/api/design',route=>{
  writes.push(route.request().postDataJSON());
  return route.fulfill({json:{decision:'ask',question,options:['书房'],intake:intake('ask',0,'owner-question')}});
 });
 await page.goto(local+'/?new=1');
 const prior='用灯光提醒我出门前检查窗户';
 await page.locator('#wish').fill(prior);await page.locator('#generate').click();
 const group=page.getByRole('group',{name:question});await group.waitFor();
 const reconnect=Promise.withResolvers();let capabilityReads=0,seen=0;
 await page.route('**/api/capabilities',async route=>{
  if(++capabilityReads===1)return route.abort('connectionreset');
  await reconnect.promise;return route.fallback();
 });
 const recheck=page.waitForRequest(req=>req.method()==='GET'&&new URL(req.url()).pathname==='/api/capabilities'&&++seen===2);
 try{
  await page.reload();await recheck;
  assert.equal(await group.count(),0,'private questions wait for a verified service owner');
 }finally{reconnect.resolve();}
 await group.waitFor();assert.equal(await page.locator('#wish').inputValue(),prior);
 assert.equal(writes.length,1,'recovering the owner restores the saved question without resubmitting it');
 state.capabilities.intakeResumeOwner='b'.repeat(64);
 await page.reload();await page.locator('#generate:not([disabled])').waitFor();
 assert.equal(await group.count(),0);assert.equal(await page.locator('#wish').inputValue(),'');
 const next='设计一个新的落地灯';await page.locator('#wish').fill(next);await page.locator('#generate').click();
 await group.waitFor();assert.deepEqual(writes.map(body=>body.prompt),[prior,next]);
 assert.match(writes[0].intakeSessionId,uuidV4);assert.match(writes[1].intakeSessionId,uuidV4);
 assert.notEqual(writes[0].intakeSessionId,writes[1].intakeSessionId);assert.equal(writes[1].intake,undefined);
});
test('legacy Luna deep link hands off a native run selection and preserves it across reload and revision',async t=>{
 const {context,pages,local,requests,state,id}=await runSelectionWorkbench(t);
 const publicPage=await context.newPage();await publicPage.goto(pages+'/?new=1#provider=local-codex-luna-max');
 await publicPage.getByRole('button',{name:'在本机生成'}).waitFor();
 const opened=context.waitForEvent('page');await publicPage.locator('#generate').click();const page=await opened;
 await page.waitForURL(local+'/**');await page.locator('#generate:enabled').waitFor();
 assert.deepEqual(await selectionValues(page),['local-codex',luna,'max']);
 assert.equal(await page.locator('#wish').inputValue(),'');assert.deepEqual(requests,[]);
 await page.locator('#wish').fill('会发光的钥匙扣');await page.locator('#generate').click();
 await page.locator('#entry-progress[data-phase=sourcing]').waitFor();
 const expected={provider:'local-codex',model:luna,effort:'max'};
 assert.deepEqual(requests.map(r=>[r.path,r.selection]),[['/api/design',expected],['/api/design-jobs',expected]]);
 await page.reload();await page.locator('#entry-progress[data-phase=sourcing]').waitFor();
 assert.ok(state.reads>0);assert.deepEqual(await selectionValues(page),['local-codex',luna,'max']);assert.equal(requests.length,2);
 state.complete=true;await page.locator('#project:not([hidden])').waitFor();
 await page.waitForFunction(({model,effort})=>JSON.parse(localStorage.getItem('formbench.consumer.guest.v1')||'[]').some(
  row=>row.iteration?.policy==='local-codex'&&row.iteration?.model===model&&row.iteration?.effort===effort),expected);
 await page.locator('#back').click();assert.deepEqual(await selectionValues(page),['auto','','']);
 await page.goto(local+'/?job='+id);
 await page.locator('#revision-prompt').fill('加一个挂绳孔');
 await Promise.all([page.waitForResponse(r=>r.url()===local+'/api/design-jobs'),page.locator('#revise-design').click()]);
 assert.deepEqual(requests.at(-1).selection,expected);
});
test('Pages handoff preserves an unavailable selection and the receiving service asks for a supported effort',async t=>{
 const {context,pages,local,requests,state}=await runSelectionWorkbench(t);
 state.models=[codexModels[0],{...codexModels[1],defaultEffort:'high',efforts:['high']}];
 const publicPage=await context.newPage();
 await publicPage.goto(pages+'/?new=1#provider=local-codex&model='+luna+'&effort=max');
 const handoff=publicPage.getByRole('button',{name:'在本机生成'});await handoff.waitFor();
 assert.deepEqual(await selectionValues(publicPage),['local-codex',luna,'max']);
 await publicPage.locator('#wish').fill('会亮的按钮');
 const opened=context.waitForEvent('page');await handoff.click();const page=await opened;
 await page.waitForURL(local+'/**');
 await page.locator('#run-effort option[value="high"]:enabled').waitFor({state:'attached'});
 assert.deepEqual(await selectionValues(page),['local-codex',luna,'max']);
 assert.equal(await page.locator('#wish').inputValue(),'会亮的按钮');
 assert.ok(await page.locator('#generate').isDisabled());assert.ok(await page.locator('#run-effort option[value="max"]').isDisabled());
 assert.deepEqual(requests,[]);
 await page.locator('.run-options summary').click();await page.locator('#run-effort').selectOption('high');
 await page.locator('#generate:enabled').click();await page.locator('#entry-progress[data-phase=sourcing]').waitFor();
 for(const request of requests)assert.deepEqual(request.selection,{provider:'local-codex',model:luna,effort:'high'});
 assert.equal(requests.length,2);
});

test('provider choice restricts model and effort, and auto uses their cross-provider intersection',async t=>{
 const {context,local,requests}=await runSelectionWorkbench(t);
 const page=await context.newPage();await page.goto(local+'/?new=1');
 await page.locator('#generate:enabled').waitFor();await page.locator('.run-options summary').click();
 await page.locator('#run-model option[value="'+sol+'"]:enabled').waitFor({state:'attached'});
 assert.deepEqual(await selectionValues(page),['auto','','']);
 assert.deepEqual(new Set(await enabledChoices(page,'model')),new Set(['',sol]));
 await page.locator('#run-model').selectOption(sol);
 assert.deepEqual(new Set(await enabledChoices(page,'effort')),new Set(['','high','max']));
 await page.locator('#run-provider').selectOption('local-codex');
 assert.ok((await enabledChoices(page,'model')).includes(luna));
 await page.locator('#run-model').selectOption(luna);await page.locator('#run-effort').selectOption('ultra');
 await page.locator('#run-provider').selectOption('openai-api');
 assert.ok((await enabledChoices(page,'model')).includes('gpt-6.2-astra'));
 await page.locator('#run-model').selectOption(sol);
 assert.ok(!(await enabledChoices(page,'model')).includes(luna));
 assert.deepEqual(new Set(await enabledChoices(page,'effort')),new Set(['','low','high','max']));
 await page.locator('#run-effort').selectOption('low');
 await page.locator('#wish').fill('桌面旋钮');await page.locator('#generate').click();await page.locator('#entry-progress[data-phase=sourcing]').waitFor();
 assert.deepEqual(requests.map(r=>r.selection),Array(2).fill({provider:'openai-api',model:sol,effort:'low'}));
});
test('an idle workbench updates in place when a deep link switches from an unavailable to an allowed effort',async t=>{
 const {context,local,requests}=await runSelectionWorkbench(t);
 const page=await context.newPage();
 await page.goto(local+'/?new=1#provider=openai-api&model='+sol+'&effort=ultra');
 await page.locator('#run-effort option[value="high"]:enabled').waitFor({state:'attached'});
 await page.locator('#wish').fill('桌面旋钮');await page.locator('#generate:disabled').waitFor();
 assert.ok(await page.locator('#run-effort option[value="ultra"]').isDisabled());assert.deepEqual(requests,[]);
 const documentBefore=await page.evaluateHandle(()=>document);
 await page.goto(local+'/?new=1#provider=openai-api&model='+sol+'&effort=high');
 assert.ok(await page.evaluate(previous=>previous===document,documentBefore));
 await page.locator('#generate:enabled').waitFor();assert.deepEqual(await selectionValues(page),['openai-api',sol,'high']);
 await page.locator('.run-options summary').click();
 await page.locator('#run-model').selectOption('');await page.locator('#run-effort').selectOption('');
 await page.locator('#wish').fill('单按键灯');await page.locator('#generate').click();await page.locator('#entry-progress[data-phase=sourcing]').waitFor();
 assert.deepEqual(requests.map(r=>r.selection),Array(2).fill({provider:'openai-api'}));
});

test('a completed job link restores the original conversation and private receipt for a durable intake revision after reload',async t=>{
 const {context,local,id,state}=await runSelectionWorkbench(t),page=await context.newPage();
 state.capabilities={intakeResume:'durable',intakeResumeOwner:durableOwner};
 const prompt='我想做一个不打扰室友的提醒灯。',change='把灯放低一点。',question='你平时会坐在哪里看灯？';
 const conversation=[
  {role:'assistant',text:'希望提醒谁？',topic:'outcome'},
  {role:'user',text:'提醒我自己。'}
 ];
 const prior=intake('ready',2,'completed-job-private'),asked=intake('ask',3,'reopened-job-ask');
 const ready=intake('ready',5,'reopened-job-ready'),successor=intake('ready',5,'revised-job-private');
 const reads=[],writes=[],jobs='/api/design-jobs',release=Promise.withResolvers();
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(req.method()==='GET'&&url.pathname===jobs+'/'+id){
   reads.push(url.search);
   const extras=url.searchParams.get('revision')==='1'?{conversation,revisionIntake:prior}:{};
   return route.fulfill({json:{id,status:'complete',provider:'openai-api',prompt,design:fixture,...extras}});
  }
  if(req.method()==='POST'&&['/api/design',jobs].includes(url.pathname)){
   const body=req.postDataJSON();writes.push({path:url.pathname,body});
   if(url.pathname===jobs)return route.fulfill({json:{id:'12345678-89ab-cdef-0123-456789abcdef',
    status:'complete',design:{...fixture,name:'灯位调整版'},revisionIntake:successor}});
   if(writes.length===1){await release.promise;return route.abort().catch(()=>{});}
   if(!body.intake)return route.fulfill({json:{decision:'ask',question,options:['靠窗','靠门'],intake:asked}});
   return route.fulfill({json:{decision:'ready',intake:ready}});
  }
  return route.fallback();
 });
 await page.goto(local+'/?job='+id);
 await page.locator('#project:not([hidden])').waitFor();
 assert.deepEqual(reads,['?revision=1']);assert.deepEqual(writes,[]);
 await page.locator('.iteration-history summary').click();
 assert.ok((await page.locator('.iteration-history ol').innerText()).includes(conversation[1].text));
 const initial=page.waitForRequest(postsTo('/api/design'));
 await page.locator('#revision-prompt').fill(change);await page.locator('#revise-design').click();
 try{await initial;await page.reload();}finally{release.resolve();}
 await page.locator('#revision-conversation').getByRole('group',{name:question}).waitFor();
 assert.equal(await page.locator('#revision-prompt').inputValue(),change);
 assert.deepEqual(writes.map(w=>w.path),['/api/design','/api/design']);
 const first=writes[0].body;
 assert.deepEqual(writes[1].body,first);assert.match(first.intakeSessionId,uuidV4);assert.match(first.intakeTurnId,uuidV4);
 assert.equal(first.action,'discuss');assert.equal(first.prompt,prompt);
 assert.deepEqual(first.revisionIntake,prior);assert.ok(!Object.hasOwn(first,'intake'));
 assert.deepEqual(first.conversation,[...conversation,{role:'user',text:change}]);
 assert.equal(first.discussionStart,conversation.length);
 await page.getByRole('radio',{name:'靠窗',exact:true}).check();
 await page.getByRole('button',{name:'提交回答'}).click();
 await page.getByRole('heading',{name:'灯位调整版',exact:true}).first().waitFor();
 assert.deepEqual(writes.slice(2).map(w=>[w.path,w.body.action]),[['/api/design','discuss'],[jobs,'generate']]);
 assert.deepEqual(writes.slice(2).map(w=>w.body.intake),[asked,ready]);
 assert.ok(writes.slice(2).every(w=>!Object.hasOwn(w.body,'revisionIntake')));
 assert.deepEqual(writes[2].body.conversation,writes[3].body.conversation);
 assert.ok(!JSON.stringify(writes[3].body).includes(prior.receipt));
});

test('resuming a legacy Luna project migrates its next revision without changing the new-project default',async t=>{
 const {context,local,id,state,requests}=await runSelectionWorkbench(t);
 state.complete=true;state.selected={provider:'local-codex-luna-max'};
 const page=await context.newPage();await page.goto(local+'/?job='+id);
 await page.locator('#project:not([hidden])').waitFor();await page.locator('#revision-prompt').fill('增加安装孔');
 await Promise.all([page.waitForResponse(r=>r.url()===local+'/api/design-jobs'),page.locator('#revise-design').click()]);
 assert.ok(requests.length>=2);
 for(const request of requests)assert.deepEqual(request.selection,{provider:'local-codex',model:luna,effort:'max'});
 await page.waitForFunction(()=>document.querySelector('#version-label')?.textContent==='第 2 版');
 await page.locator('#back').click();assert.deepEqual(await selectionValues(page),['auto','','']);
});

test('the service default and a specifically selected model use their respective effort and request fields',async t=>{
 const {context,local,requests,state}=await runSelectionWorkbench(t);
 state.complete=true;
 state.models=[{...codexModels[0],efforts:['low','high','max'],defaultEffort:'low'},codexModels[1]];
 const page=await context.newPage();await page.goto(local+'/?new=1');
 await page.locator('#generate:enabled').waitFor();await page.locator('.run-options summary').click();
 await page.locator('#run-provider').selectOption('local-codex');
 const effortLabel=page.locator('#run-effort option:checked'),badge=page.locator('#selected-model');
 assert.deepEqual(await selectionValues(page),['local-codex','','']);
 assert.equal(await effortLabel.textContent(),'服务默认 · max');assert.match(await badge.innerText(),/gpt-6\.2-sol.*max/);
 await page.locator('#run-model').selectOption(sol);
 assert.deepEqual(await selectionValues(page),['local-codex',sol,'']);
 assert.equal(await effortLabel.textContent(),'模型默认 · low');assert.match(await badge.innerText(),/gpt-6\.2-sol.*low/);
 await page.locator('#wish').fill('生成一个有开关的小灯');await page.locator('#generate').click();
 await page.locator('#project:not([hidden])').waitFor();
 assert.deepEqual(requests.map(r=>r.selection),Array(2).fill({provider:'local-codex',model:sol,effort:'low'}));
 await page.locator('#back').click();assert.deepEqual(await selectionValues(page),['auto','','']);
 await page.locator('#run-provider').selectOption('local-codex');assert.equal(await effortLabel.textContent(),'服务默认 · max');
 await page.locator('#wish').fill('生成第二个独立项目');await page.locator('#generate').click();
 await page.locator('#project:not([hidden])').waitFor();
 assert.deepEqual(requests.slice(2).map(r=>r.selection),Array(2).fill({provider:'local-codex'}));
});

test('an unresolved interview keeps the reason visible and can return to editing or retry research before creating a job',async t=>{
 const {context,local,state}=await runSelectionWorkbench(t);
 state.complete=true;
 const page=await context.newPage(),writes=[];
 const prompt='帮我设计一个放在玄关的提示装置',edited=prompt+'，不要占用鞋柜';
 const message='还没有找到能核对尺寸的资料。',started=Promise.withResolvers(),gate=Promise.withResolvers();
 const unresolved={...intake('unresolved',0,'research-pending'),researchStatus:'unresolved'};
 const ready=intake('ready',0,'research-complete');
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  if(req.method()==='POST'&&['/api/design','/api/design-jobs'].includes(path)){
   const data=req.postDataJSON();writes.push({path,data});
   if(path==='/api/design'&&data.action==='discuss'){
    if(data.intake){started.resolve();await gate.promise;return route.fulfill({json:{decision:'ready',intake:ready}});}
    return route.fulfill({json:{decision:'unresolved',message,intake:unresolved}});
   }
  }
  return route.fallback();
 });
 await page.goto(local+'/?new=1');await page.locator('#wish').fill(prompt);await page.locator('#generate').click();
 const panel=page.locator('#entry-conversation');
 const research=panel.getByRole('button',{name:'重新查找',exact:true});
 const edit=panel.getByRole('button',{name:'返回编辑',exact:true});
 await panel.getByText(message,{exact:true}).waitFor();
 assert.ok(await research.isVisible());assert.ok(await edit.isVisible());
 assert.equal(await panel.getByRole('button',{name:'按现有需求开始',exact:true}).count(),0);
 assert.deepEqual(writes.map(({data})=>data.action),['discuss']);
 await edit.click();assert.equal(await page.locator('#wish').inputValue(),prompt);
 assert.ok(await page.locator('#wish').isEditable());assert.equal(await research.count(),0);
 await page.locator('#wish').fill(edited);await page.locator('#generate').click();
 await panel.getByText(message,{exact:true}).waitFor();
 assert.deepEqual(writes.map(({data})=>[data.prompt,data.intake]),[[prompt,undefined],[edited,undefined]]);
 const retryRequest=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/design');
 await research.click();
 try{
  const retried=(await retryRequest).postDataJSON();
  assert.match(retried.intakeTurnId,uuidV4);assert.notEqual(retried.intakeTurnId,writes[1].data.intakeTurnId);
  assert.deepEqual(retried,{...writes[1].data,intake:unresolved,intakeTurnId:retried.intakeTurnId});
  await started.promise;
  assert.deepEqual(writes.map(({path,data})=>[path,data.action]),Array(3).fill(['/api/design','discuss']));
 }finally{gate.resolve();}
 await page.locator('#project:not([hidden])').waitFor();
 assert.deepEqual(writes.map(({path,data})=>[path,data.action]),[
  ['/api/design','discuss'],['/api/design','discuss'],['/api/design','discuss'],['/api/design-jobs','generate']
 ]);
 assert.equal(writes[3].data.prompt,edited);
 assert.deepEqual(writes[3].data.intake,ready);
});

test('retry resumes the failed design job once and preserves the interview across reload',async t=>{
 const {context,local,id}=await runSelectionWorkbench(t);
 const page=await context.newPage(),jobs='/api/design-jobs',job=jobs+'/'+id;
 const prompt='在书桌上放一个安静的提醒灯',question='你想用什么方式提醒？',answer='暖色灯光';
 const asked=intake('ask',0,'job-ask'),ready=intake('ready',2,'job-ready');
 const nextRevision=intake('ready',2,'private-job-version');
 const writes=[],reads=[],key='formbench.design.pending.v1';
 const selection={provider:'auto',model:sol,effort:'max'};
 let status='failed',retryCalls=0,answerAttempts=0,release;
 const gate=new Promise(resolve=>{release=resolve});
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  if(req.method()==='POST'&&[jobs,'/api/design',job+'/retry'].includes(path)){
   const data=req.postDataJSON();writes.push({path,data});
   if(path==='/api/design'){
    if(writes.length===1)return route.fulfill({status:503,json:{error:'需求访谈暂时无法连接。'}});
    if(!data.conversation.length)return route.fulfill({json:{decision:'ask',question,options:[answer],intake:asked}});
    if(++answerAttempts===1)return route.fulfill({status:503,json:{error:'回答暂时未送达。'}});
    return route.fulfill({json:{decision:'ready',intake:ready}});
   }
   if(path===jobs)return route.fulfill({status:202,json:{id,status:'running',progress:{stage:'sourcing'}}});
   retryCalls++;if(retryCalls===1){
    return route.fulfill({status:429,json:{error:'本机尚未提供所选模型。',actionRequired:'model-unavailable'}});
   }
   await gate;status='complete';
   return route.fulfill({status:202,json:{id,status:'running',provider:'local-codex',progress:{stage:'recovering'}}});
  }
  if(path===job&&req.method()==='GET'){
   reads.push(status);
   return route.fulfill({json:{id,status,...(status==='failed'?{error:'所选服务暂时无法生成。',repairCandidate:{design:fixture,issues:['上一次已保存的草稿。']}}:{design:fixture,revisionIntake:nextRevision})}});
  }
  return route.fallback();
 });
 await page.goto(local+'/?new=1#provider=auto&model='+sol+'&effort=max');
 await page.locator('#wish').fill(prompt);await page.locator('#generate').click();
 const retry=page.getByRole('button',{name:'重试',exact:true});
 const skip=page.getByRole('button',{name:'按现有需求开始',exact:true});
 await page.getByText('需求访谈暂时无法连接。',{exact:true}).waitFor();
 assert.equal(await skip.count(),0);
 assert.deepEqual(writes.map(w=>w.path),['/api/design']);
 await retry.click();
 await page.getByRole('radio',{name:answer,exact:true}).check();await page.getByRole('button',{name:'提交回答'}).click();
 await page.getByText('回答暂时未送达。',{exact:true}).waitFor();
 assert.equal(await skip.count(),0);
 assert.deepEqual(writes.map(w=>w.path),['/api/design','/api/design','/api/design']);
 assert.deepEqual(writes.map(w=>w.data.intake),[undefined,undefined,asked]);
 await retry.click();
 await page.getByText('所选服务暂时无法生成。',{exact:true}).waitFor();
 assert.equal(await skip.count(),0);
 const saved=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
 assert.equal(saved.id,id);assert.equal(saved.input.prompt,prompt);
 assert.deepEqual(writes.filter(w=>w.path==='/api/design').map(w=>w.data.intake),[undefined,undefined,asked,asked]);
 assert.deepEqual(saved.input.intake,ready);
 assert.deepEqual(saved.input.conversation.at(-1),{role:'user',text:answer});
 assert.deepEqual(writes.filter(w=>w.path===jobs).map(w=>w.data),[saved.input]);
 const before=writes.length,readBefore=reads.length;
 await page.reload();await page.getByText('所选服务暂时无法生成。',{exact:true}).waitFor();
 assert.deepEqual(await selectionValues(page),['auto',sol,'max']);
 assert.equal(await page.locator('#wish').inputValue(),prompt);
 assert.equal(writes.length,before);assert.ok(reads.length>readBefore);assert.equal(await skip.count(),0);
 assert.equal(await page.locator('#review-draft').getAttribute('href'),'./design-review.html?job='+id);
 await retry.click();await page.getByText('本机尚未提供所选模型。',{exact:true}).waitFor();
 assert.equal(await skip.count(),0);assert.equal(retryCalls,1);
 assert.deepEqual(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key),saved);
 const requested=page.waitForRequest(req=>new URL(req.url()).pathname===job+'/retry');
 await retry.evaluate(button=>{button.click();button.click()});await requested;
 assert.equal(await retry.count(),0);assert.equal(await page.locator('#generate').isDisabled(),true);
 release();await page.locator('#project:not([hidden])').waitFor();
 assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),null);
 assert.equal(reads.at(-1),'complete');
 assert.deepEqual(writes.map(w=>w.path),['/api/design','/api/design','/api/design','/api/design',jobs,job+'/retry',job+'/retry']);
 assert.deepEqual(writes.slice(-2).map(w=>w.data),[{},{}]);
 await page.waitForFunction(({selection,answer})=>{
  return JSON.parse(localStorage.getItem('formbench.consumer.guest.v1')||'[]').some(({iteration:i})=>
   i?.policy===selection.provider&&i.model===selection.model&&i.effort===selection.effort&&i.conversation.at(-1)?.text===answer);
 },{selection,answer});
 const fromJob=await page.evaluate(()=>JSON.parse(localStorage.getItem('formbench.consumer.guest.v1'))[0]);
 assert.deepEqual(fromJob.iteration.revisionIntake,nextRevision);
 assert.ok(!JSON.stringify(fromJob.design).includes(nextRevision.receipt));
});
