import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeliveryBaseline,inspectDeliveryBaseline,requiresTwoPiecePrint} from './design-deliverables.mjs';

function fixture(){
 const parts=[
  {name:'Plotter board',model:'Board 11',kind:'purchase',placement:'mounted',role:'internal',qty:1,spec:'USB-C power',selectedIdentity:{manufacturer:'Maker',orderCode:'BW11',revision:'A'}},
  {name:'Controller enclosure',model:'Two-piece enclosure',kind:'custom',placement:'mounted',role:'enclosure',qty:1,spec:'USB-C cutout and removable lid'},
  {name:'Power supply',model:'PSU-1',kind:'purchase',placement:'loose',role:'external',qty:1,spec:'USB-C power supply'}];
 const assembly={parts:structuredClone(parts),cadPlan:{bodies:[{partIndex:0},{partIndex:1},{partIndex:1}],fitChecks:[
  {partIndex:0,instanceIndex:0,mountType:'closed-housing',housingBodyIndices:[1],lidBodyIndices:[2],lidOffsetMm:[0,0,3],
   portAccess:[{bodyIndex:0,pins:['USB-C VBUS','USB-C GND'],centerMm:[0,1,1],approachMm:[-1,0,0],plugSizeMm:[3,4,2]}]}]},
  interaction:{connections:[{fromPartIndex:2,toPartIndex:0,fromPin:'5V',toPin:'USB-C VBUS',kind:'power'},
   {fromPartIndex:2,toPartIndex:0,fromPin:'GND',toPin:'USB-C GND',kind:'ground'}]}};
 return {parts,assembly,baseline:createDeliveryBaseline({parts})};
}
const failures=(b,d)=>inspectDeliveryBaseline(b,d).checks.filter(x=>x.status==='repair').map(x=>x.id);

test('preserves accepted quantities, physical connector, split print pieces and removable closure through renames and reordered BOM',()=>{
 const {assembly:a,baseline:b}=fixture();assert.deepEqual(failures(b,a),[]);assert.ok(requiresTwoPiecePrint(b));
 a.parts.reverse();for(const p of a.parts){p.name='Name '+p.kind+' '+p.role;p.model='Changed '+p.name;}
 for(const f of a.cadPlan.fitChecks)f.partIndex=2-f.partIndex;
 for(const x of a.cadPlan.bodies)x.partIndex=2-x.partIndex;
 for(const w of a.interaction.connections){w.fromPartIndex=2-w.fromPartIndex;w.toPartIndex=2-w.toPartIndex;}
 assert.deepEqual(failures(b,a),[]);
 a.parts[2].qty=3;a.cadPlan.bodies[0].instanceIndex=0;
 assert.deepEqual(failures(b,a),['bom:0:quantity']);
});

test('same-shape bracket downgrade and another part’s lid or USB port cannot satisfy the housing commitment',()=>{
 const {assembly:a,baseline:b}=fixture(),fit=a.cadPlan.fitChecks[0];
 Object.assign(a.parts[1],{name:'Board support',model:'Rail V4',role:'internal'});
 fit.mountType='open-mount';fit.lidBodyIndices=[];
 const c=inspectDeliveryBaseline(b,a).checks.filter(x=>x.status==='repair');
 assert.deepEqual(c.map(x=>x.id),['housing:1:0:closure','housing:1:0:pieces','housing:1:0:lid']);assert.deepEqual(c[0].partIndices,[1,0]);
 fit.portAccess[0].approachMm=[0,0,0];
 assert.ok(failures(b,a).includes('housing:1:port:0:0:approach'));
 fit.portAccess[0].approachMm=[0,-9,0];fit.portAccess[0].bodyIndex=1;
 assert.ok(failures(b,a).includes('housing:1:port:0:0:approach'));
});

test('USB connection needs the selected external endpoint, actual related pins and plug envelope; a separate purchased cable is fine',()=>{
 const {assembly:a,baseline:b}=fixture(),fit=a.cadPlan.fitChecks[0],label='housing:1:port:0:0:connection';
 a.parts.push({name:'USB-C cable',model:'Cable 1',qty:1,kind:'purchase',placement:'loose',role:'external'});
 const direct=structuredClone(a.interaction.connections);
 for(const w of a.interaction.connections)w.fromPartIndex=3;
 assert.ok(failures(b,a).includes(label));a.interaction.connections.push(...direct.map(w=>({...w,toPartIndex:3})));
 assert.deepEqual(failures(b,a),[]);
 a.interaction.connections=a.interaction.connections.filter(w=>!(w.toPartIndex===3&&w.kind==='ground'));
 assert.ok(failures(b,a).includes(label));fit.portAccess[0].pins=['USB-A VBUS','USB-A GND'];
 assert.ok(failures(b,a).includes('housing:1:port:0:0:approach'));
});

test('generic enclosures and incidental initial geometry do not acquire a commitment to two pieces or new USB connectors',()=>{
 const {parts,assembly:a}=fixture();
 Object.assign(parts[1],{name:'Mount',model:'Frame',spec:'No removable lid. No USB-C port.'});
 const b=createDeliveryBaseline({parts,draft:a,architecture:[]});
 assert.equal(b.housings[0].closed,false);assert.equal(b.housings[0].removableLid,false);
 assert.deepEqual(b.housings[0].ports,[]);assert.equal(requiresTwoPiecePrint(b),false);
 assert.deepEqual(inspectDeliveryBaseline(createDeliveryBaseline({}),{}),{issues:[],checks:[]});
});

test('every confirmed housing copy must have its own base and separate lid',()=>{
 const {parts,assembly:a}=fixture();parts[1].qty=2;a.parts[1].qty=2;
 a.cadPlan.bodies[1].instanceIndex=0;a.cadPlan.bodies[2].instanceIndex=0;
 const b=createDeliveryBaseline({parts});assert.ok(failures(b,a).includes('housing:1:1:pieces'));
});

test('only an explicitly approved earlier lid can add removability to a confirmed two-piece enclosure',()=>{
 const {parts,assembly:a}=fixture();parts[1].spec='USB-C cutout';
 assert.equal(createDeliveryBaseline({parts,draft:a}).housings[0].removableLid,false);
 const b=createDeliveryBaseline({parts},{confirmedLidDesign:a});assert.equal(b.housings[0].removableLid,true);
 delete a.cadPlan.fitChecks[0].lidOffsetMm;assert.ok(failures(b,a).includes('housing:1:0:lid'));
 a.cadPlan.fitChecks[0].insertionOffsetMm=[0,-7,0];assert.deepEqual(failures(b,a),[]);
 parts[1].model='Generic case';assert.equal(createDeliveryBaseline({parts},{confirmedLidDesign:a}).housings[0].removableLid,false);
});
