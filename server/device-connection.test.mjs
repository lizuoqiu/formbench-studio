import test from 'node:test';
import assert from 'node:assert/strict';
import {validateConnectionPaths,validateCapabilityHandoffs,selectedConnectionDelivery} from './device-connection.mjs';

const requirements=[
 {id:'R1',kind:'goal',text:'把脚踏动作变成可读事件',sourceIds:['prompt'],acceptance:'踩下和松开应有不同输出'},
 {id:'R2',kind:'goal',text:'以后让终端显示这个事件',sourceIds:['turn:1'],acceptance:'目标终端可显示传来的事件'}
];
const source='https://manufacturer.example/manual/contact-input';
const observedUrls=new Set([source]);
const options={requirements,observedUrls};
const physical={id:'input',requirementIds:['R1'],from:'干接点踏板',to:'控制板输入',medium:'hardware',transport:'干接点开关接 GPIO',
 targetStatus:'specified',targetModel:'Control board B4',permissions:[],sourceUrls:[source],acceptance:'按下或释放踏板时，读取不同的输入电平'};
const futureLink={id:'event',requirementIds:['R2'],from:'硬件的事件输出',to:'用户以后的目标终端',medium:'hybrid',transport:'蓝牙事件与终端接收程序',
 targetStatus:'unknown',targetModel:'',permissions:['蓝牙访问，需要目标用户授权'],sourceUrls:[],acceptance:'获得设备访问后，在目标端确认收到踏板事件'};
const linkToSoftware={...futureLink,id:'display',medium:'software',from:'未来的事件接收程序',to:'终端显示层',transport:'应用内部事件回调'};
const signal={requirementIds:['R1'],hardwareInput:'踏板的开关电平',expectedOutput:'带按下或松开状态的事件',
 responsibility:'physical-required',prerequisite:'连接控制板输入',acceptance:'在实际输出端测得两种事件',sourceUrls:[source]};
const deferred={requirementIds:['R2'],hardwareInput:'硬件输出的踏板事件',expectedOutput:'终端显示接收到的事件',
 responsibility:'downstream-software',prerequisite:'以后提供目标端接收程序',acceptance:'终端应用接收并显示一次事件',sourceUrls:[]};
const permission={...deferred,responsibility:'platform-access',prerequisite:'取得目标终端蓝牙权限',acceptance:'用户授权后从真实终端收到事件'};
const makeRoute=(id='pedal')=>({id,name:'踏板采集',capability:'输出踏板事件',useImpact:'免手操作',sources:[{url:source}],
 connectionPaths:[structuredClone(physical),structuredClone(futureLink),structuredClone(linkToSoftware)],
 capabilityHandoffs:[structuredClone(signal),structuredClone(deferred),structuredClone(permission)]});
const plan=(id,routeIds,disposition='implements')=>({requirementId:id,routeIds,partIndices:disposition==='implements'?[0]:[],
 disposition,implementation:'使用所选路线的已记录接口'});

test('hardware, software and hybrid connections keep their endpoint, transport and acceptance boundaries',()=>{
 const route=makeRoute();
 const paths=validateConnectionPaths(route,options);
 assert.deepEqual(paths.map(p=>[p.id,p.medium,p.targetStatus]),[
  ['input','hardware','specified'],['event','hybrid','unknown'],['display','software','unknown']]);
 assert.deepEqual(paths[0].sourceUrls,[source]);
 assert.deepEqual(paths[1].permissions,futureLink.permissions);
 assert.deepEqual(paths[2].sourceUrls,[]);
 assert.equal(paths[1].targetModel,'');
 assert.equal(paths[0].acceptance,physical.acceptance);
 const roles=validateCapabilityHandoffs(route,options);
 assert.deepEqual(roles.map(r=>r.responsibility),['physical-required','downstream-software','platform-access']);
 assert.deepEqual(roles[1].sourceUrls,[]);assert.equal(roles[2].prerequisite,permission.prerequisite);
});

test('document references and requirement IDs must refer to evidence and requirements which exist',()=>{
 const invented='https://unobserved.example/docs/imaginary';
 for(const [field,check,row] of [
  ['connectionPaths',validateConnectionPaths,physical],['capabilityHandoffs',validateCapabilityHandoffs,signal]
 ]){
  for(const change of [{requirementIds:['unknown']},{sourceUrls:[invented]}]){
   const route=makeRoute();route[field]=[{...structuredClone(row),...change}];
   assert.throws(()=>check(route,options));
  }
  const forged=makeRoute();forged.sources.push({url:invented});forged[field]=[{...structuredClone(row),sourceUrls:[invented]}];
  assert.throws(()=>check(forged,options),'copying an unobserved URL into a proposed source list cannot verify it');
 }
 const duplicate=makeRoute();duplicate.connectionPaths.push(structuredClone(physical));
 assert.throws(()=>validateConnectionPaths(duplicate,options));
});

test('a passive fixture can have no connection or software handoff; a declared application dependency requires an owner',()=>{
 const route={...makeRoute(),connectionPaths:[],capabilityHandoffs:[],softwareDependencies:[]};
 assert.deepEqual(validateConnectionPaths(route,options),[]);
 assert.deepEqual(validateCapabilityHandoffs(route,options),[]);
 const dependency={name:'目标终端接收程序',role:'在终端显示硬件输出',acceptance:'显示收到的踏板事件',sourceUrl:source};
 const missing={...route,softwareDependencies:[dependency],connectionPaths:[futureLink],capabilityHandoffs:[signal]};
 assert.throws(()=>validateCapabilityHandoffs(missing,options));
});

test('delivery includes only the selected route for each implemented requirement and reserves execution for later verification',()=>{
 const selectedRoute=makeRoute(),other=makeRoute('unused');
 other.connectionPaths[0].from='unselected route sensor';
 other.capabilityHandoffs[0].hardwareInput='unselected route source';
 const intake={version:1,requirements,routes:[selectedRoute,other]};
 const actual=selectedConnectionDelivery(intake,[plan('R1',['pedal']),plan('R2',['pedal'])]);
 assert.equal(actual.scope,'hardware-design');
 assert.deepEqual(actual.paths.map(p=>p.medium).sort(),['hardware','hybrid','software']);
 assert.ok(actual.paths.every(p=>p.execution==='not-tested'));
 assert.deepEqual(actual.handoffs.map(h=>h.status).sort(),['conditional-platform','deferred-software','hardware-design']);
 assert.ok(actual.paths.every(p=>!JSON.stringify(p).includes('unselected route')));
 assert.ok(actual.handoffs.every(h=>!JSON.stringify(h).includes('unselected route')));
 assert.deepEqual(actual.paths.find(p=>p.medium==='hybrid').permissions,futureLink.permissions);
 const scoped=selectedConnectionDelivery(intake,[plan('R1',['pedal']),plan('R2',[],'context-only')]);
 assert.equal(scoped.paths.length,1);assert.equal(scoped.handoffs.length,1);
 assert.deepEqual(scoped.handoffs[0].requirementIds,['R1']);
 assert.equal(selectedConnectionDelivery(undefined,[]),undefined);
});

test('routes may reuse a local path ID without merging their different bodies and requirements',()=>{
 const a=makeRoute('alpha'),b=makeRoute('beta');
 a.connectionPaths=[{...physical,requirementIds:['R1','R2']}];a.capabilityHandoffs=[signal];
 b.connectionPaths=[{...physical,from:'另一路踏板',requirementIds:['R2']}];b.capabilityHandoffs=[{...signal,requirementIds:['R2']}];
 const report=selectedConnectionDelivery({version:1,requirements,routes:[a,b]},[plan('R1',['alpha']),plan('R2',['beta'])]);
 assert.equal(report.paths.length,2);
 assert.deepEqual(report.paths.find(p=>p.from===physical.from).requirementIds,['R1']);
 assert.deepEqual(report.paths.find(p=>p.from==='另一路踏板').requirementIds,['R2']);
});

test('a permission note or supplied success flag cannot establish real device authorization or executed software',()=>{
 const route=makeRoute();
 route.connectionPaths[1].execution='passed';
 route.capabilityHandoffs[1].status='deployed';
 route.capabilityHandoffs[2].status='authorized';
 const paths=validateConnectionPaths(route,options),handoffs=validateCapabilityHandoffs(route,options);
 assert.ok(paths.every(item=>!Object.hasOwn(item,'execution')));
 assert.ok(handoffs.every(item=>!Object.hasOwn(item,'status')));
 const delivery=selectedConnectionDelivery({requirements,routes:[route]},[plan('R2',['pedal'])]);
 assert.ok(delivery.paths.every(item=>item.execution==='not-tested'));
 assert.deepEqual(delivery.handoffs.map(item=>item.status).sort(),['conditional-platform','deferred-software']);
 for(const change of [{prerequisite:''},{expectedOutput:''},{hardwareInput:''},{acceptance:''}]){
  const incomplete={...route,capabilityHandoffs:[{...permission,...change}]};
  assert.throws(()=>validateCapabilityHandoffs(incomplete,options));
 }
 assert.throws(()=>validateConnectionPaths({...route,connectionPaths:[{...physical,targetModel:''}]},options));
 assert.throws(()=>validateConnectionPaths({...route,connectionPaths:[{...futureLink,permissions:['']}]},options));
});

test('older routes without connection records can still be read without adding any delivery claims',()=>{
 const legacy={id:'legacy',sources:[{url:source}],softwareDependencies:[{name:'earlier optional service'}]};
 assert.deepEqual(validateConnectionPaths(legacy,{observedUrls}),[]);
 assert.deepEqual(validateCapabilityHandoffs(legacy,{observedUrls}),[]);
 assert.equal(selectedConnectionDelivery({routes:[legacy]},[plan('R1',['legacy'])]),undefined);
});
