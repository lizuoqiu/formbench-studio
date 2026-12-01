import test from 'node:test';
import assert from 'node:assert/strict';
import {intakeSources,validateRequirements,validateRoutes,readIntakeRecord,signIntake,readRevisionIntake,signRevisionIntake} from './intake-record.mjs';

const env={FORMBENCH_INTAKE_SECRET:'unit-test-signing-key'};
const ctx={action:'discuss',prompt:'我总忘记带钥匙',discussionStart:0,history:[
 {role:'assistant',text:'能接受出门前多按一次吗？'},{role:'user',text:'不愿意'}
],images:[],baseDesign:null};
const requirements=[{id:'habit',kind:'constraint',text:'照常出门',sourceIds:['turn:1'],acceptance:'无需按键'}];
const routes=[{id:'sensor',name:'门磁',capability:'检测开合',useImpact:'照常开门',sources:[{url:'https://example.com/sensor'}]}];
const intake={version:1,requirements,routes};

test('source records pair a short answer with its question; suggestions alone cannot establish a requirement',()=>{
 assert.deepEqual(intakeSources(ctx)[1],{id:'turn:1',question:'能接受出门前多按一次吗？',answer:'不愿意'});
 assert.deepEqual(validateRequirements(requirements,ctx),requirements);
 assert.throws(()=>validateRequirements([{...requirements[0],sourceIds:['turn:0']}],ctx));
 assert.throws(()=>validateRequirements(requirements,{...ctx,history:[ctx.history[0],{...ctx.history[1],delegated:true}]}));
});

test('a route citation must occur in the actual search results',()=>{
 assert.deepEqual(validateRoutes(routes,['https://example.com/sensor']),routes);
 assert.throws(()=>validateRoutes(routes,['https://example.com/sensor-pro']));
});

test('route validation preserves the original whitespace of checked code excerpts across the assembly handoff',()=>{
 const sourceUrl=routes[0].sources[0].url;
 const interfaceQuote='    int count = read_position();\n    send(count);';
 const implementation={kind:'module',component:'Position module',interfaceKind:'signal',sourceUrl,interfaceQuote,
  interfaceDescription:'Position samples.',projectWork:'Log the readings.'};
 const [route]=validateRoutes([{...routes[0],implementation}],[sourceUrl],{requireImplementation:true});
 assert.equal(route.implementation.interfaceQuote,interfaceQuote);
});

test('fresh route evidence drops an unused supplemental URL but rejects it in every critical evidence field',()=>{
 const sensorUrl=routes[0].sources[0].url,motorUrl='https://example.com/vibrator',appUrl='https://example.com/notify-api';
 const extra='https://example.com/unobserved',observed=[sensorUrl,motorUrl,appUrl],sources=observed.map(url=>({url}));
 const primary={kind:'module',component:'Door contact A',interfaceKind:'signal',sourceUrl:sensorUrl,interfaceDescription:'Read contact output.',
  projectWork:'Detect opening edges.',interfaceQuote:'Contact closes when door opens.'};
 const output={...primary,component:'Haptic motor B',interfaceKind:'command',sourceUrl:motorUrl,interfaceQuote:'A pulse triggers vibration.'};
 const software={name:'Phone notifications',type:'external-service',role:'Deliver events to the phone',sourceUrl:appUrl,acceptance:'Phone displays the open event.'};
 const path={id:'phone',requirementIds:['habit'],from:'Door controller',to:'Phone',medium:'software',transport:'Notification service',targetStatus:'unknown',
  targetModel:'',permissions:['Allow notifications'],sourceUrls:[appUrl],acceptance:software.acceptance};
 const handoff={requirementIds:['habit'],hardwareInput:'Contact edge',expectedOutput:'Phone notification',responsibility:'downstream-software',
  prerequisite:'Implement event delivery',sourceUrls:[appUrl],acceptance:software.acceptance};
 const comparison={mechanism:'Door contact triggers a haptic reminder',withoutNewHardware:{plan:'Use the existing phone.',physicalGapIds:['habit'],reason:'No door signal available.'},
  baseline:'Connect the contact and motor to deliver the reminder.',baselineComponents:[primary,output].map(i=>({component:i.component,origin:'new',requirementIds:['habit'],contribution:i.projectWork})),
  requirementChecks:[{requirementId:'habit',status:'covered',gapKind:'none',reason:'Opening the door triggers the reminder automatically.'}],additions:[]};
 const route={...routes[0],sources:[...sources,{url:extra}],implementation:primary,additionalInterfaces:[output],softwareDependencies:[software],comparison,
  connectionPaths:[path],capabilityHandoffs:[handoff]};
 const fresh={requireImplementation:true,requirements};
 const [retained]=validateRoutes([route],observed,fresh);
 assert.deepEqual(retained.sources,sources);
 assert.deepEqual(retained.implementation,primary);assert.deepEqual(retained.additionalInterfaces,[output]);
 assert.deepEqual(retained.connectionPaths[0].sourceUrls,[appUrl]);assert.deepEqual(retained.capabilityHandoffs[0].sourceUrls,[appUrl]);
 const unresolved=[
  {implementation:{...primary,sourceUrl:extra}},
  {additionalInterfaces:[{...output,sourceUrl:extra}]},
  {softwareDependencies:[{...software,sourceUrl:extra}]},
  {connectionPaths:[{...path,sourceUrls:[appUrl,extra]}]},
  {capabilityHandoffs:[{...handoff,sourceUrls:[appUrl,extra]}]}
 ];
 for(const delta of unresolved)assert.throws(()=>validateRoutes([{...route,...delta}],observed,fresh),Object.keys(delta)[0]);
 assert.throws(()=>validateRoutes([route],[],fresh));
 assert.throws(()=>validateRoutes([{...routes[0],sources:[{url:sensorUrl},{url:extra}]}],observed));
});

test('only the signed ready record for this discussion and version can start design',async()=>{
 const ask=await signIntake(intake,ctx,'ask',env),ready=await signIntake(intake,ctx,'ready',env);
 assert.deepEqual(await readIntakeRecord(ready,{...ctx,action:'generate'},env),ready);
 const extended={...ctx,history:[...ctx.history,{role:'user',text:'改成出门前确认一下'}]};
 assert.deepEqual(await readIntakeRecord(ask,extended,env),ask);
 for(const [record,context] of [[ask,{...ctx,action:'generate'}],[ready,{...extended,action:'generate'}],
  [{...ready,requirements:[]},ctx],[ready,{...ctx,prompt:'给宠物喂食'}],
  [ready,{...ctx,history:[{role:'assistant',text:'能接受摄像吗？'},ctx.history[1]]}],
  [ready,{...ctx,baseDesign:{name:'新设计'}}],[ready,{...ctx,images:[{dataUrl:'other'}]}]])
  await assert.rejects(readIntakeRecord(record,context,env),error=>error.status===409);
 assert.equal(await readIntakeRecord(null,ctx,env),null);
});

test('a completed-version receipt carries canonical requirements across an exact revision boundary only',async()=>{
 const drawing={name:'玄关提醒器',summary:'在离开时提示',steps:['安装挂钩'],parts:[{name:'开关',model:'original'}],cadPlan:{version:1,bodies:[]}};
 const certificate=await signRevisionIntake({...intake,unappliedAnswers:[]},ctx,drawing,env);
 const revised={...ctx,baseDesign:drawing,discussionStart:ctx.history.length,history:[...ctx.history,{role:'user',text:'把提醒声降低'}],images:[{dataUrl:'new-photo'}]};
 const prior=await readRevisionIntake(certificate,revised,env);
 assert.deepEqual(prior.requirements,requirements);assert.deepEqual(prior.routes,[]);assert.deepEqual(prior.pendingQuestions,[]);
 assert.equal(prior.coveredTurns,ctx.history.length);
 assert.equal(certificate.history,undefined);assert.equal(certificate.images,undefined);assert.equal(certificate.routes,undefined);
 assert.ok(await readRevisionIntake(certificate,{...revised,baseDesign:{...drawing,parts:[{name:'开关',model:'user-selected'}]}},env));
 for(const [wire,context] of [
  [certificate,{...revised,action:'generate'}],[certificate,{...revised,discussionStart:0}],
  [certificate,{...revised,history:[{role:'assistant',text:'另一道题'},...revised.history.slice(1)]}],
  [certificate,{...revised,prompt:'另一项任务'}],[certificate,{...revised,baseDesign:{...drawing,cadPlan:{version:1,bodies:[{}]}}}],
  [certificate,{...revised,baseDesign:null}],[{...certificate,requirements:[]},revised],
  [await signIntake(intake,ctx,'ready',env),revised]
 ])await assert.rejects(readRevisionIntake(wire,context,env),e=>e.status===409);
 await assert.rejects(readIntakeRecord(certificate,{...revised,action:'generate'},env),e=>e.status===409);
});
