import test from 'node:test';
import assert from 'node:assert/strict';
import {checkModulePlan} from './part-selection.mjs';
import {selectParts} from './part-sourcing.mjs';

const ctx={prompt:'做一个交互装置，按原始位置读数提醒使用者。',history:[]};
const env={OPENAI_MODEL:'fixture',OPENAI_API_KEY:'fixture'},signal=new AbortController().signal;
const docUrl='https://vendor.example/integration',official='Read the position register over I2C.';
const device=(model,kind='purchase')=>({model,name:model,kind,role:'internal',placement:'mounted',qty:1,purpose:'Provide position readings.'});
function plan(main,quote=official,use='documented-module'){
 const psu={...device('External power supply'),role:'external',placement:'loose'};
 const parts=[main,psu];
 return {name:'Position indicator',summary:'Program a position-dependent reminder.',requirements:['Warn at the configured position'],
   architecture:[{subsystem:'Position monitoring',rationale:'Use a ready-made module.',interfaces:'Position to application logic',motion:null,
     members:parts.map((p,i)=>({model:p.model,kind:p.kind,role:p.role,placement:p.placement,deviceUse:i?'support':'product-core'}))}],
   motionRequirements:{minRotaryAxes:0,minLinearAxes:0,minSerialRotaryDepth:0},parts,
   modulePlan:{projectFunction:'Implement the configurable position reminder.',coreParts:[
     {partIndex:0,use,projectWork:'Process the hardware readings to set the alert.',sourceUrl:docUrl,interfaceQuote:quote,userQuote:''}
   ]}};
}
function result(value,urls=[]){
 return Response.json({status:'completed',model:'fixture',output:[{type:'web_search_call',action:{sources:urls.map(url=>({url}))}},
  {type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
}

test('a service restart after design selection reuses the saved proposal and observed URLs, then reviews the module',async()=>{
 const selectionDraft={},calls=[];
 const send=async(_url,opts)=>{
  const stage=JSON.parse(opts.body).text.format.name;calls.push(stage);
  if(stage==='part_selection')return result(plan(device('Position module B2')),[docUrl]);
  assert.equal(stage,'part_selection_review');
  return result({verdict:'accept',reason:'The programmable board exposes the required raw signal.',partIndices:[0]});
 };
 const fetchSource=async url=>({url,bytes:Buffer.from('<main><h1>Position module B2</h1><p>'+official+'</p></main>')});
 await assert.rejects(selectParts(ctx,env,send,signal,{selectionDraft,onDraft:async()=>{throw Error('test restart');}}),/test restart/);
 const selected=await selectParts(ctx,env,send,signal,{selectionDraft:structuredClone(selectionDraft),fetchSource});
 assert.deepEqual(calls,['part_selection','part_selection_review']);
 assert.equal(selected.moduleEvidence.sources[0].sourceUrl,docUrl);
});

test('independent selection review can reject even a documented open product and accept one programmable packaged module',async()=>{
 const readPage=async url=>{
   const product=url.endsWith('/integration')?'Alert appliance A1':'Position module B2';
   const statement=product.startsWith('Alert')?'Export completed reminder reports over the public API.':official;
   return {url,bytes:Buffer.from('<main><h1>'+product+'</h1><p>'+statement+'</p></main>')};
 };
 let stageCalls=[],plans=0;
 const send=async(_url,options)=>{
   const request=JSON.parse(options.body),stage=request.text.format.name;stageCalls.push(stage);
   if(stage==='part_selection'){
     if(plans++===0)return result(plan(device('Alert appliance A1'),'Export completed reminder reports over the public API.'),[docUrl]);
     const correction=JSON.parse(request.input.at(-1).content);
     assert.match(correction.issues[0],/成品/);assert.equal(correction.previousParts[0].model,'Alert appliance A1');
     const changed=plan(device('Position module B2'));changed.modulePlan.coreParts[0].sourceUrl=docUrl+'/board';
     return result(changed,[docUrl+'/board']);
   }
   const review=JSON.parse(request.input);assert.equal(review.parts.length,2);assert.equal(review.sources.length,1);
   assert.equal(review.sources[0].sourceTitle,review.parts[0].model);
   assert.equal(review.sources[0].interfaceQuote,review.modulePlan.coreParts[0].interfaceQuote);
   const closedFunction=review.sources[0].sourceDescription.includes('completed reminder reports');
   return result({verdict:closedFunction?'revise':'accept',partIndices:[0],
     reason:closedFunction?'该成品已独立完成用户要制作的提醒功能。':'单模块通过公开寄存器实现项目自己的提醒逻辑。'});
 };
 const selected=await selectParts(ctx,env,send,signal,{fetchSource:readPage});
 assert.deepEqual(stageCalls,['part_selection','part_selection_review','part_selection','part_selection_review']);
 assert.equal(selected.parts[0].model,'Position module B2');assert.equal(selected.moduleEvidence.sources[0].partIndex,0);
 assert.equal(selected.moduleEvidence.review.verdict,'accept');
 assert.equal(selected.parts[1].model,'External power supply');assert.equal(selected.modulePlan.coreParts.length,1);
});

test('an advertised interface without observed evidence triggers bounded reselection before any independent acceptance',async()=>{
 let calls=0,downloads=0;
 const run=selectParts(ctx,env,async(_url,options)=>{
   calls++;const request=JSON.parse(options.body);assert.equal(request.text.format.name,'part_selection');
   if(calls===2)assert.match(request.input.at(-1).content,/url-not-observed/);
   return result(plan(device('Packaged controller A1')),['https://vendor.example/another']);
 },signal,{fetchSource:()=>{downloads++;throw Error()}});
 await assert.rejects(run,{actionRequired:'independent-hardware',message:/url-not-observed/});
 assert.equal(calls,2);assert.equal(downloads,0);
});

test('core indices, self fabrication and explicit user-supplied integration are checked without requiring a second module',async()=>{
 const main=device('Existing programmable board','provided'),chosen=plan(main,'','user-provided');
 const claim=chosen.modulePlan.coreParts[0];claim.userQuote='我的现有板子';
 assert.match((await checkModulePlan(chosen,ctx,[],{signal})).issues.join(),/原话/);
 assert.deepEqual((await checkModulePlan(chosen,{...ctx,prompt:'请给我的现有板子添加位置提醒。'},[],{signal})).issues,[]);
 claim.use='custom-fabrication';assert.match((await checkModulePlan(chosen,ctx,[docUrl],{signal})).issues.join(),/自制/);
 claim.use='complete-product';assert.match((await checkModulePlan(chosen,ctx,[docUrl],{signal})).issues.join(),/整机/);
 claim.partIndex=1;assert.match((await checkModulePlan(chosen,ctx,[docUrl],{signal})).issues.join(),/缺少核心/);
 const passive=plan(device('Custom lever','custom'),'','custom-fabrication');
 assert.deepEqual((await checkModulePlan(passive,ctx,[docUrl],{signal})).issues,[]);
 assert.match((await checkModulePlan(passive,ctx,[],{signal})).issues.join(),/检索/);
});
