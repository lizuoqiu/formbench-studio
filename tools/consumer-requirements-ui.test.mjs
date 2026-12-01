// Completed job fixtures exercise the real consumer page; no generation, shopping or external HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {chromium} from 'playwright';

const root=new URL('../',import.meta.url),origin='http://127.0.0.1:4199';
const types={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm'};
const model='Vishay VEML7700',citation='https://www.vishay.com/docs/84286/veml7700.pdf';
const sources=[{url:citation,title:'VEML7700 数据手册'},{url:'javascript:void(0)'},{url:'https://user:password@vendor.example/data'}];
const routes=[{id:'ambient',name:'环境光传感器',capability:'芯片提供环境光读数。',useImpact:'放置时需要让感光窗朝外。',sources},
 {id:'alternative',name:'使用相机测光',capability:'可比较多个区域。',useImpact:'需要镜头。',sources:[{url:'https://example.test/camera'}]}];
const intakeRequirements=[
 {id:'req-read',text:'测量桌面的光照'},
 {id:'req-save',text:'在原有电脑上查看历史记录'},
 {id:'req-stray',text:'测量时屏蔽侧向杂散光'},
 {id:'req-place',text:'在固定书桌使用'}
];
const cameraComparison={
 mechanism:'通过镜头成像比较区域亮度。',baseline:'复用桌面已有的摄像头和图像软件。',
 withoutNewHardware:{plan:'使用桌面的现有摄像头并自动曝光。',physicalGapIds:['req-read','req-stray'],reason:'相机记录的像素值也包含侧面光源的影响。'},
 baselineComponents:[{component:'已有的桌面摄像头',origin:'available',requirementIds:['req-read'],contribution:'采集各区域的像素亮度。'}],
 requirementChecks:[
  {requirementId:'req-read',status:'gap',gapKind:'sensing',reason:'摄像头自动曝光会掩盖照度变化。'},
  {requirementId:'req-stray',status:'gap',gapKind:'sensing',reason:'镜头在侧向光照下出现眩光。'},
  {requirementId:'req-save',status:'covered',gapKind:'none',reason:'图像软件已有逐帧存档。'},
  {requirementId:'req-place',status:'context',gapKind:'none',reason:'镜头摆放在这张书桌上。'}
 ],
 additions:[{component:'带遮光罩的参考灰卡',requirementIds:['req-read','req-stray'],contribution:'提供不受侧向光照的亮度参照面。'}]
};
const sensorComparison={
 mechanism:'以感光芯片输出的数字读数记录变化。',baseline:'把一个照度模块接到已有控制板，由电脑记录。',
 withoutNewHardware:{plan:'沿用已有电脑、控制板和本地表格。',physicalGapIds:['req-read','req-stray'],reason:'设备已有记录能力，却没有放在桌面的感光元件。'},
 supportingItems:[
  {name:'外接 USB 电源',role:'standard-power',purpose:'给控制板供电。',condition:'电源须满足控制板的输入要求。'},
  {name:'已有手机',role:'existing-companion',purpose:'接收照度读数。',condition:'使用者允许接收数据。'}
 ],
 baselineComponents:[{component:'数字照度模块',origin:'new',requirementIds:['req-read'],contribution:'取得本机无法提供的照度读数。'}],
 requirementChecks:[
  {requirementId:'req-save',status:'covered',gapKind:'none',reason:'现有表格能保存并显示历史读数。'},
  {requirementId:'req-read',status:'covered',gapKind:'none',reason:'模块的光照通道能记录读数变化。'},
  {requirementId:'req-stray',status:'gap',gapKind:'structure',reason:'裸露的芯片也会收到侧向光。'},
  {requirementId:'req-place',status:'context',gapKind:'none',reason:'书桌位置决定安装地点。'}
 ],
 additions:[{component:'进光遮筒',requirementIds:['req-stray'],contribution:'挡住台灯的侧向入射光。'}]
};
// The adopted option is second. Only the reviewed requirement links it to this design.
const comparedRoutes=[{...routes[1],comparison:cameraComparison},{...routes[0],comparison:sensorComparison}];
const requirements=[
 {requirementId:'req-read',disposition:'implements',text:'测量桌面的光照',acceptance:'主控能读取光照通道',implementation:'从数字光照传感器读取。',
  routeIds:['ambient'],parts:[{partIndex:1,model:'已淘汰的试选型号'}],designStatus:'supported',note:'资料确认这个型号提供 I²C 接口。',
  evidence:[{id:'interface:1',scope:'documented-interface',detail:{sourceUrl:citation,interfaceQuote:'I²C interface'}},
   {id:'events:1',scope:'simulated-interaction',detail:{events:['读取光照']}}],
  hardwareCheck:{status:'sufficient',reason:'文档给出光照通道和读取接口。',evidence:['interface:1'],deviceVerification:'not-tested'},
  physicalVerification:{status:'pending',check:'样机与照度计对照。'}},
 {text:'在书桌上使用',implementation:'放在桌面。',parts:[],routeIds:[],designStatus:'context-only',note:'使用地点。',
  evidence:[],physicalVerification:{status:'not-tested'}},
 {text:'低光下也能正确判断',implementation:'尚需补充对应传感器。',parts:[{partIndex:null,model:'未装入的候选'}],
  designStatus:'needs-repair',note:'已经确认低光精度。',gaps:['缺少与本版零件对应的证据。'],evidence:[],
  hardwareCheck:{status:'physical-gap',reason:'本版没有独立的低光参照信号。',evidence:[],deviceVerification:'not-tested'}},
 {requirementId:'req-save',disposition:'implements',text:'在原有电脑上查看历史记录',implementation:'控制板通过串口发送原始样本。',
  routeIds:['ambient'],parts:[{partIndex:0}],designStatus:'supported',note:'已说明数据通道。',physicalVerification:{status:'not-tested'},
  hardwareCheck:{status:'conditional-access',reason:'用户电脑仍须授予串口访问权限。',evidence:['events:0'],deviceVerification:'not-tested'},
  evidence:[{id:'events:0',scope:'simulated-interaction',detail:{events:['设备发送样本']}}]}
];
const parts=[{name:'控制板',model:'Seeed Studio XIAO ESP32C3'},{name:'照度芯片',model}].map(p=>({...p,kind:'provided',qty:1}));
const generation={provider:'openai-api',modelId:'fixture',modelSource:'response'};
const base={name:'桌面测光器',summary:'读取桌面照度。',parts,steps:[]};
const intake={version:1,routes:comparedRoutes,requirements:intakeRequirements};
const connectionDelivery={scope:'hardware-design',paths:[
 {routeId:'ambient',id:'optical-read',requirementIds:['req-read'],from:'感光芯片',to:'采样控制板',
  medium:'hardware',transport:'I²C 数据与时钟',targetStatus:'specified',targetModel:parts[0].model,
  permissions:[],sourceUrls:[citation],acceptance:'改变照明后读取两组不同的数值。',execution:'not-tested'},
 {routeId:'ambient',id:'serial-stream',requirementIds:['req-save'],from:'控制板串口',to:'用户的电脑',
  medium:'hybrid',transport:'USB 串口数据',targetStatus:'unknown',targetModel:'',
  permissions:['允许应用访问串口。'],sourceUrls:[],acceptance:'在用户电脑上确认收到带时间戳的样本。',execution:'not-tested'}
],handoffs:[
 {routeId:'ambient',requirementIds:['req-read'],hardwareInput:'模块取得照度原始读数。',expectedOutput:'可供读取的传感器寄存器。',
  responsibility:'physical-required',prerequisite:'安装感光窗并给模块供电。',acceptance:'核对模块实际输出的数值。',sourceUrls:[citation],status:'hardware-design'},
 {routeId:'ambient',requirementIds:['req-save'],hardwareInput:'串口输出带时间戳的照度样本。',expectedOutput:'生成按日期分组的照度记录。',
  responsibility:'downstream-software',prerequisite:'后续编写记录程序。',acceptance:'用一组样本验证日期分组。',sourceUrls:[],status:'deferred-software'},
 {routeId:'ambient',requirementIds:['req-save'],hardwareInput:'用户电脑上的 USB 串口。',expectedOutput:'记录程序可获准读取这个接口。',
  responsibility:'platform-access',prerequisite:'须在所用系统上确认串口授权。',acceptance:'在目标电脑上完成授权并读取一帧。',sourceUrls:[],status:'conditional-platform'}
]};
const displayCheck='锁屏时收到新记录，稍后打开仍能查看。';
const platformCheck='将日常使用的电脑锁屏，记录一次光照变化，再检查通知和历史记录。';
const acceptanceReview={
 userOutcome:{status:'conditional',reason:'传感器可采样，提醒是否按时到达仍要在接收端测试。',requirementIds:['req-save'],pendingChecks:[displayCheck]},
 platformRoles:{status:'conditional',reason:'需要电脑允许在后台接收记录。',transfers:[
  {direction:'to-terminal',board:'采样控制板',terminal:'用户的电脑',payload:'新的照度样本',requiredCapability:'电脑能在后台接收新记录。',confirmation:'conditional',
   evidence:[{component:'光照模块资料',sourceUrl:citation,interfaceQuote:'digital ambient light sensor'},
    {component:'无效链接',sourceUrl:'javascript:void(0)',interfaceQuote:'irrelevant'}]},
  {direction:'from-terminal',board:'采样控制板',terminal:'用户的电脑',payload:'开始采样的命令',requiredCapability:'控制板能接收启动指令。',confirmation:'insufficient',evidence:[]}
 ],pendingChecks:[displayCheck,platformCheck]}
};
connectionDelivery.routeAssessments=[{routeId:'ambient',requirementIds:['req-save'],...acceptanceReview}];
const completed={...base,generation:{...generation,intake,connectionDelivery,designReview:{status:'preview-reviewed',checks:[],requirementAcceptance:requirements}}};
const actualTransferReason='本版控制板的串口文档未确认能在接收端锁屏时送达。';
const currentDoc={model:'Seeed Studio XIAO ESP32C3',sourceUrl:'https://manufacturer.example/manual/esp32c3-serial',interfaceQuote:'The board provides a serial output.'};
const finalReceipt={...completed,name:'含终端复核的测光器',generation:{...completed.generation,designReview:{
 ...completed.generation.designReview,requirementAcceptance:requirements.map(row=>row.requirementId==='req-save'?{...row,acceptance:displayCheck,
  userOutcome:{criterion:displayCheck,routeReviews:[acceptanceReview.userOutcome],pendingChecks:[displayCheck]},
  platformRoles:{routeReviews:[{...acceptanceReview.platformRoles,routeId:'ambient',status:'supported'}],pendingChecks:[platformCheck],transfers:[
   {...acceptanceReview.platformRoles.transfers[0],transferId:'ambient/0',confirmation:'documented',finalDesign:{status:'insufficient',reason:actualTransferReason,pendingCheck:platformCheck,
    evidence:[{id:'interface:0',scope:'documented-interface',detail:currentDoc}]},deviceVerification:'not-tested'},
   {...acceptanceReview.platformRoles.transfers[1],evidence:[{component:'早期接口说明',sourceUrl:citation,interfaceQuote:'early-only'}],transferId:'ambient/1',
    finalDesign:{status:'insufficient',reason:'尚未找到控制命令对应的本版依据。',evidence:[],pendingCheck:''},deviceVerification:'not-tested'}
  ]}}:row)}}};
const candidateOnly={...base,name:'仅有前期资料',generation:{...generation,intake}};
const legacy={...base,name:'早期设计',generation};
const legacyResearch={...base,name:'旧版研究记录',generation:{...generation,intake:{version:1,routes}}};
const ids=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004'];
const finalReceiptId='00000000-0000-4000-8000-000000000005';
const fixtures=new Map([...ids.map((id,i)=>[id,[completed,candidateOnly,legacy,legacyResearch][i]]),[finalReceiptId,finalReceipt]]);

async function workbench(t,onDiscussion){
 const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome'});t.after(()=>browser.close());
 const page=await browser.newPage({reducedMotion:'reduce'});page.setDefaultTimeout(6000);
 const errors=[],submitted=[],downloads=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('download',d=>downloads.push(d.suggestedFilename()));
 t.after(()=>{assert.deepEqual(errors,[]);assert.deepEqual(submitted,[]);assert.deepEqual(downloads,[])});
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin)return route.abort();
  const p=url.pathname;
  if(p.startsWith('/api/')){
   if(onDiscussion&&p==='/api/design'&&req.method()==='POST'){
    const body=req.postDataJSON();assert.equal(body.action,'discuss');return route.fulfill({json:onDiscussion(body)});
   }
   if(req.method()!=='GET')submitted.push(p);
   if(p.startsWith('/api/design-jobs/')){
    const id=p.split('/').at(-1),design=fixtures.get(id);
    if(design)return route.fulfill({json:{id,status:'complete',prompt:'桌面照度',design}});
   }
   const json=p==='/api/capabilities'?{ai:true,aiProvider:'openai-api',aiModel:'fixture',designJobs:true}:
    p==='/api/catalog'?{candidates:[]}:{configured:false,authenticated:false};
   return route.fulfill({json});
  }
  const file=p==='/'?'index.html':p.slice(1);
  try{return await route.fulfill({body:await readFile(new URL(file,root)),contentType:types[extname(file)]||'application/octet-stream'});}
  catch{return route.fulfill({status:404,body:''});}
 });
 const details=page.locator('#functional-details');
 const open=async id=>{
  await page.goto(origin+'/?job='+id);
  await page.getByRole('heading',{name:fixtures.get(id).name,exact:true}).waitFor();
  await page.locator('[data-cc-status]').waitFor({state:'attached'});
 };
 return {page,details,open};
}
const parent=summary=>summary.locator('..');

test('completed project requirements show scoped evidence, actual BOM models, safe research links and distinct physical checks',async t=>{
 const {page,details,open}=await workbench(t);
 const title=details.getByText('我的要求如何落实',{exact:true});
 const research=details.getByText('查过的硬件方案',{exact:true});
 await open(ids[0]);await title.click();const panel=parent(title);
 const byRequirement=text=>panel.locator('li').filter({has:page.getByText(text,{exact:true})}).first();
 const measured=byRequirement('测量桌面的光照');
 assert.match(await measured.innerText(),/已核对数字设计/);
 assert.match(await measured.innerText(),/验收条件 · 主控能读取光照通道/);
 assert.match(await measured.innerText(),/对应方案 · 环境光传感器/);
 assert.match(await measured.innerText(),/相关零件 · Vishay VEML7700/);
 assert.doesNotMatch(await measured.innerText(),/使用相机测光|试选型号|XIAO/);
 assert.match(await measured.innerText(),/实物待测 · 样机与照度计对照/);
 assert.match(await measured.innerText(),/已核对硬件能力 · 文档给出光照通道和读取接口/);
 await measured.getByText('查看依据',{exact:true}).click();
 assert.match(await measured.innerText(),/接口资料 · I²C interface/);assert.match(await measured.innerText(),/交互模拟 · 读取光照/);
 assert.equal(await measured.getByRole('link').getAttribute('href'),citation);
 const context=byRequirement('在书桌上使用');
 assert.match(await context.innerText(),/作为使用条件/);assert.doesNotMatch(await context.innerText(),/已核对|实物待测|相关零件|查看依据/);
 const gap=byRequirement('低光下也能正确判断');
 assert.match(await gap.innerText(),/待解决/);assert.match(await gap.innerText(),/还未匹配到本版零件 · 未装入的候选/);
 assert.match(await gap.innerText(),/缺少与本版零件对应的证据/);assert.doesNotMatch(await gap.innerText(),/已核对|相关零件|已经确认低光精度/);
 assert.match(await gap.innerText(),/硬件能力仍有缺口 · 本版没有独立的低光参照信号/);
 assert.match(await gap.innerText(),/待实机验证/);
 const access=byRequirement('在原有电脑上查看历史记录');
 assert.match(await access.innerText(),/取决于平台权限或兼容性 · 用户电脑仍须授予串口访问权限/);
 assert.match(await access.innerText(),/待实机验证/);
 await research.click();
 const routeRow=parent(research).locator('li').filter({hasText:'环境光传感器'});
 assert.equal(await routeRow.getByRole('link').count(),1);const link=routeRow.getByRole('link',{name:/VEML7700 数据手册/});
 assert.equal(await link.getAttribute('href'),citation);assert.match(await link.getAttribute('rel'),/noopener/);
 assert.doesNotMatch(await parent(research).innerText(),/已核对数字设计|实物已测/);
 await open(ids[1]);assert.equal(await title.count(),0);await research.click();
 assert.match(await parent(research).innerText(),/传感器/);
 await open(ids[2]);assert.equal(await title.count(),0);assert.equal(await research.count(),0);

 // Saved projects open directly from local history and do not go through API normalization.
 await page.evaluate(({design})=>localStorage.setItem('formbench.consumer.guest.v1',JSON.stringify([
  {id:'history-with-sources',design:{...design,name:'过去保存的测光器'},prompt:'测光'}])),{design:completed});
 await page.locator('#back').click();await page.getByRole('button',{name:'我的项目'}).click();
 await page.locator('dialog button').filter({hasText:'过去保存的测光器'}).click();
 await title.click();await research.click();
 assert.deepEqual(await parent(research).getByRole('link').evaluateAll(links=>links.map(a=>a.href).sort()),[citation,'https://example.test/camera'].sort());
});

test('the workbench links baseline gaps and proposed hardware to named requirements and distinguishes the adopted route',async t=>{
 const {page,details,open}=await workbench(t);
 const tradeoffs=details.getByText('方案取舍',{exact:true});
 await open(ids[0]);await tradeoffs.click();
 const choices=parent(tradeoffs).locator(':scope > ul > li');
 assert.equal(await choices.count(),2);
 const label=id=>intakeRequirements.find(r=>r.id===id).text;
 const labels=ids=>ids.map(label).join('、');
 const coverage={covered:'可覆盖',gap:'尚有缺口',context:'使用条件'};
 for(const route of comparedRoutes){
  const card=choices.filter({has:page.getByText(route.name,{exact:true})});
  const text=await card.innerText(),c=route.comparison;
  const adopted=route.id==='ambient';
  assert.equal(await card.getByText(adopted?'本版采用':'备选方案',{exact:true}).isVisible(),true);
  assert.equal(await card.getByText(adopted?'备选方案':'本版采用',{exact:true}).count(),0);
  for(const line of [c.mechanism,'沿用已有设备 · '+c.withoutNewHardware.plan,'仍需硬件解决 · '+labels(c.withoutNewHardware.physicalGapIds),
   c.withoutNewHardware.reason,'最简方案 · '+c.baseline])assert.ok(text.includes(line),line);
  for(const check of c.requirementChecks){
   const row=card.locator('li').filter({hasText:check.reason});
   assert.ok((await row.innerText()).includes(label(check.requirementId)+' · '+coverage[check.status]));
  }
  const supporting=card.getByRole('heading',{name:'配套条件',exact:true});
  if(adopted){
   const list=supporting.locator('+ ul');
   assert.equal(await list.locator('li').count(),2);
   for(const [i,label] of ['标准供电','已有终端'].entries()){
    const item=c.supportingItems[i],row=await list.locator('li').nth(i).innerText();
    for(const value of [item.name,label,item.purpose,'使用前提 · '+item.condition])assert.ok(row.includes(value),value);
    assert.doesNotMatch(row,/原厂核实|已核对/);
   }
  }else assert.equal(await supporting.count(),0);
  for(const [heading,components] of [['最简方案所需的硬件',c.baselineComponents],['需增加的硬件',c.additions]]){
   const list=card.getByRole('heading',{name:heading,exact:true}).locator('+ ul');
   assert.equal(await list.locator('li').count(),components.length);
   for(const component of components){
    const row=await list.locator('li').filter({hasText:component.component}).innerText();
    for(const required of [component.contribution,labels(component.requirementIds)])assert.ok(row.includes(required),required);
    if(component.origin)assert.ok(row.includes(component.origin==='new'?'新增硬件':'已有设备'));
   }
  }
 }
 assert.doesNotMatch(await parent(tradeoffs).innerText(),/req-(?:read|save|place|stray)/);
 await open(ids[1]);await tradeoffs.click();
 assert.equal(await choices.getByText('研究方案',{exact:true}).count(),2);
 assert.doesNotMatch(await parent(tradeoffs).innerText(),/本版采用|备选方案/);
 await open(ids[2]);assert.equal(await tradeoffs.count(),0);
 await open(ids[3]);assert.equal(await tradeoffs.count(),0);
 const research=details.getByText('查过的硬件方案',{exact:true});await research.click();
 assert.match(await parent(research).innerText(),/环境光传感器/);
});

test('the workbench separates physical interfaces, deferred software and conditional platform access from on-device verification',async t=>{
 const {page,details,open}=await workbench(t);
 const heading=details.getByText('连接与后续工作',{exact:true});
 await open(ids[0]);await heading.click();
 const panel=parent(heading),rows=panel.locator(':scope > ul > li');
 for(const path of connectionDelivery.paths){
  const row=rows.filter({has:page.getByText(path.from+' → '+path.to,{exact:true})});
  const text=await row.innerText();
  for(const value of [path.transport,path.targetModel||'型号待定',...path.permissions,path.acceptance,'待实机验证'])
   assert.ok(text.includes(value),value);
  assert.ok(text.includes(intakeRequirements.find(r=>r.id===path.requirementIds[0]).text));
  assert.deepEqual(await row.getByRole('link').evaluateAll(links=>links.map(a=>a.href)),path.sourceUrls);
 }
 const roles={'hardware-design':'硬件设计','deferred-software':'后续软件','conditional-platform':'平台条件'};
 for(const handoff of connectionDelivery.handoffs){
  const row=rows.filter({has:page.getByText(roles[handoff.status],{exact:true})});
  const text=await row.innerText();
  for(const value of [handoff.hardwareInput,handoff.expectedOutput,handoff.prerequisite,handoff.acceptance])
   assert.ok(text.includes(value),value);
  assert.ok(text.includes(intakeRequirements.find(r=>r.id===handoff.requirementIds[0]).text));
  assert.deepEqual(await row.getByRole('link').evaluateAll(links=>links.map(a=>a.href)),handoff.sourceUrls);
 }
 assert.equal(await panel.getByRole('button').count(),0);assert.equal(await panel.locator('a[download]').count(),0);
 for(const id of ids.slice(1)){await open(id);assert.equal(await heading.count(),0)}
});


test('selected-route outcomes distinguish user acceptance, link direction and pending real-device tests',async t=>{
 const {page,details,open}=await workbench(t);
 await open(ids[0]);
 const panel=parent(details.getByText('预期效果与验证',{exact:true}));
 await panel.locator(':scope > summary').click();
 for(const value of ['环境光传感器','在原有电脑上查看历史记录',acceptanceReview.userOutcome.reason,acceptanceReview.platformRoles.reason,
   '采样控制板 → 用户的电脑','用户的电脑 → 采样控制板','新的照度样本','开始采样的命令','资料不足',platformCheck]){
  assert.ok((await panel.innerText()).includes(value),value);
 }
 assert.equal(await panel.getByText(displayCheck,{exact:true}).count(),1);
 assert.equal(await panel.getByText('使用相机测光',{exact:true}).count(),0);
 await panel.getByText('查看接口资料',{exact:true}).click();
 assert.equal(await panel.getByRole('link',{name:'光照模块资料'}).getAttribute('href'),citation);
 assert.equal(await panel.getByRole('link',{name:'无效链接'}).count(),0);
 assert.ok((await panel.innerText()).includes('digital ambient light sensor'));
 await open(ids[2]);assert.equal(await details.getByText('预期效果与验证',{exact:true}).count(),0);
});

test('a user can inspect a route while answering and can inspect why it was rejected before any BOM is generated',async t=>{
 const prompt='记录桌面的光照，在电脑上直接收到变化。',q='电脑平时放在哪儿？',requests=[];
 const requirement={id:'req-save',kind:'goal',text:'直接在电脑上收到光照记录。',acceptance:displayCheck};
 const route={id:'ambient',name:'环境光传感器',routeReview:{...acceptanceReview,userOutcome:{...acceptanceReview.userOutcome,status:'needs-choice'}}};
 const rejected={...acceptanceReview,userOutcome:{...acceptanceReview.userOutcome,status:'misaligned',reason:'只在手动打开网页时刷新，达不到主动送达的预期。'}};
 const {page}=await workbench(t,body=>{
  requests.push(body);
  return requests.length===1?{decision:'ask',question:q,options:['放在书桌上','带出门'],intake:{requirements:[requirement],routes:[route]}}:
   {decision:'unresolved',message:'当前方案还不能确认提醒能主动送达。',intake:{requirements:[requirement],routes:[],rejectedRoutes:[{name:route.name,routeReview:rejected}]}};
 });
 await page.goto(origin);await page.locator('#wish').fill(prompt);await page.locator('#generate').click();
 const summary=page.getByText('预期效果与验证',{exact:true}),panel=parent(summary);
 await summary.click();assert.ok((await panel.innerText()).includes('需要确认使用偏好'));assert.ok((await panel.innerText()).includes(requirement.text));assert.ok((await panel.innerText()).includes(platformCheck));
 await page.getByRole('radio',{name:'放在书桌上'}).check();await page.getByRole('button',{name:'提交回答'}).click();
 await page.getByRole('heading',{name:'暂未找到可行方案'}).waitFor();
 await summary.click();assert.ok((await panel.innerText()).includes(rejected.userOutcome.reason));
 assert.ok(await page.getByRole('button',{name:'重新查找'}).isEnabled());assert.equal(requests.length,2);
});


test('final requirement review takes precedence over an earlier documented transport and keeps its real-device test visible',async t=>{
 const {page,details,open}=await workbench(t);await open(finalReceiptId);
 assert.equal(await details.getByText('预期效果与验证',{exact:true}).count(),0);
 await details.getByText('我的要求如何落实',{exact:true}).click();
 const row=details.locator('li').filter({has:page.getByText('在原有电脑上查看历史记录',{exact:true})}).first();
 const value=await row.innerText();
 for(const text of [displayCheck,actualTransferReason,platformCheck,'采样控制板 → 用户的电脑','资料不足'])assert.ok(value.includes(text),text);
 assert.ok(!value.includes('已有接口资料'));assert.ok(!value.includes('资料支持这种连接'));
 const toComputer=row.locator('li').filter({has:page.getByText('采样控制板 → 用户的电脑',{exact:true})});
 await toComputer.getByText('查看本版核对依据',{exact:true}).click();
 assert.equal(await toComputer.getByRole('link',{name:currentDoc.model}).getAttribute('href'),currentDoc.sourceUrl);
 assert.ok((await toComputer.innerText()).includes(currentDoc.interfaceQuote));
 assert.equal(await row.locator('a').filter({hasText:'光照模块资料'}).count(),0);
 const toBoard=row.locator('li').filter({has:page.getByText('用户的电脑 → 采样控制板',{exact:true})});
 assert.equal(await toBoard.locator('a, details').count(),0);

});

test('an unresolved component search shows the user-sourced acceptance before route assessment exists',async t=>{
 const goal='无需佩戴就能查看每天的活动记录。',acceptance='早上打开记录时可以找到昨晚的各时段。';
 const {page}=await workbench(t,()=>({decision:'unresolved',message:'其中一件的接口资料尚未找到。',intake:{
  routes:[],componentResearch:{units:[]},requirements:[{id:'history',kind:'goal',text:goal,acceptance}]}}));
 await page.goto(origin);await page.locator('#wish').fill(goal);await page.locator('#generate').click();
 const summary=page.getByText('预期效果与验证',{exact:true});await summary.click();
 assert.ok((await parent(summary).innerText()).includes('待验证 · '+acceptance));
 assert.ok(await page.getByRole('button',{name:'重新查找'}).isVisible());
});
