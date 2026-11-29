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
      if(first){first=false;await gate;return route.fulfill({json:{decision:'ask',question,options:['光提醒','振动提醒']}})}
      return route.fulfill({json:{decision:'ready',options:[],question:''}});
    }
    const answer=req.baseDesign?{...fixture,name:'第二个版本',generation:{provider:'openai-api',modelId:'model-returned',modelSource:'response'}}:{...fixture,generation:{provider:'local-codex',modelId:'model-config',modelSource:'configured'}};
    return route.fulfill({json:{design:answer}});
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
  assert.equal(requests.at(-1).conversation.at(-1).text,'光提醒');
  await p.locator('#revision-prompt').fill('灯光减弱一半');await p.locator('#revise-design').click();
  await p.getByRole('heading',{name:'第二个版本',exact:true}).first().waitFor();
  await p.locator('.project-origin > summary').click();
  assert.match(await p.locator('.model-stamp').innerText(),/响应模型：model-returned/);
  const revision=requests.at(-1);assert.equal(revision.action,'generate');assert.equal(revision.prompt,prompt);
  assert.equal(revision.baseDesign.parts[0].name,'控制板');assert.equal(revision.discussionStart,2);assert.equal(revision.conversation.at(-1).text,'灯光减弱一半');
  await p.waitForFunction(()=>JSON.parse(localStorage.getItem('formbench.consumer.guest.v1')||'[]').length===2);
  await p.locator('#previous-version').click();await p.getByRole('heading',{name:'触摸盒',exact:true}).first().waitFor();
  await p.evaluate(()=>{const a=JSON.parse(localStorage.getItem('formbench.consumer.guest.v1'));delete a[0].design.generation;delete a[0].iteration;a[0].design.parts[0].sizeMm=null;localStorage.setItem('formbench.consumer.guest.v1',JSON.stringify(a))});
  await p.locator('#back').click();await p.getByRole('button',{name:'我的项目'}).click();await p.locator('dialog button').filter({hasText:'第二个版本'}).click();
  await p.locator('.project-origin > summary').click();
  assert.match(await p.locator('.model-stamp').innerText(),/未记录/);await p.locator('[data-cc-status]').getByText(/尺寸|需要/).waitFor();
  failDiscussion=true;await p.locator('#revision-prompt').fill('声音轻一点');await p.locator('#revise-design').click();
  await p.getByRole('alert').filter({hasText:'设计服务暂时不可用。'}).waitFor();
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
 const {url,close}=await serveWorkbench();t.after(close);
 const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome'});t.after(()=>browser.close());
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
  if(u.pathname==='/api/capabilities')return route.fulfill({json:{ai:true,aiProvider:'openai-api',aiModel:sol,designJobs:true,
   designProviders:[{id:'openai-api',model:sol,models:apiModels},{id:'local-codex',model:sol,effort:state.codexEffort,models:state.models}]}});
  if(['/api/design','/api/design-jobs'].includes(u.pathname)){
   const data=request.postDataJSON();
   const selection=Object.fromEntries(['provider','model','effort'].filter(key=>Object.hasOwn(data,key)).map(k=>[k,data[k]]));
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
async function selectionValues(page){
 return Promise.all(['provider','model','effort'].map(k=>page.locator('#run-'+k).inputValue()));
}
function enabledChoices(page,id){
 return page.locator('#run-'+id+' option:not([disabled])').evaluateAll(options=>options.map(o=>o.value));
}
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

test('retry resumes the failed design job once and preserves the interview across reload',async t=>{
 const {context,local,id}=await runSelectionWorkbench(t);
 const page=await context.newPage(),jobs='/api/design-jobs',job=jobs+'/'+id;
 const prompt='在书桌上放一个安静的提醒灯',question='你想用什么方式提醒？',answer='暖色灯光';
 const writes=[],reads=[],key='formbench.design.pending.v1';
 const selection={provider:'auto',model:sol,effort:'max'};
 let status='failed',retryCalls=0,release;
 const gate=new Promise(resolve=>{release=resolve});
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  if(req.method()==='POST'&&[jobs,'/api/design',job+'/retry'].includes(path)){
   const data=req.postDataJSON();writes.push({path,data});
   if(path==='/api/design'){
    if(writes.length===1)return route.fulfill({status:503,json:{error:'需求访谈暂时无法连接。'}});
    return route.fulfill({json:data.conversation.length?{decision:'ready'}:{decision:'ask',question,options:[answer]}});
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
   return route.fulfill({json:{id,status,...(status==='failed'?{error:'所选服务暂时无法生成。',repairCandidate:{design:fixture,issues:['上一次已保存的草稿。']}}:{design:fixture})}});
  }
  return route.fallback();
 });
 await page.goto(local+'/?new=1#provider=auto&model='+sol+'&effort=max');
 await page.locator('#wish').fill(prompt);await page.locator('#generate').click();
 const retry=page.getByRole('button',{name:'重试',exact:true});
 const skip=page.getByRole('button',{name:'按现有需求开始',exact:true});
 await skip.waitFor();await retry.click();
 await page.getByRole('radio',{name:answer,exact:true}).check();await page.getByRole('button',{name:'提交回答'}).click();
 await page.getByText('所选服务暂时无法生成。',{exact:true}).waitFor();
 assert.equal(await skip.count(),0);
 const saved=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
 assert.equal(saved.id,id);assert.equal(saved.input.prompt,prompt);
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
 assert.deepEqual(writes.map(w=>w.path),['/api/design','/api/design','/api/design',jobs,job+'/retry',job+'/retry']);
 assert.deepEqual(writes.slice(-2).map(w=>w.data),[{},{}]);
 await page.waitForFunction(({selection,answer})=>{
  return JSON.parse(localStorage.getItem('formbench.consumer.guest.v1')||'[]').some(({iteration:i})=>
   i?.policy===selection.provider&&i.model===selection.model&&i.effort===selection.effort&&i.conversation.at(-1)?.text===answer);
 },{selection,answer});
});
