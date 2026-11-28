import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveRunSelection,selectionChoices} from '../consumer-run-selection.js';

const model=(id,efforts,defaultEffort)=>({id,label:id,efforts,defaultEffort});
test('partial choices become one explicit model/effort pair; unspecified preferences remain unpinned',()=>{
 const sol=model('gpt-6.2-sol',['low','max'],'max');
 const caps={ai:true,designProviders:[{id:'openai-api',model:sol.id,models:[sol]}]};
 const resolve=input=>resolveRunSelection(caps,{provider:'openai-api',...input});
 assert.deepEqual(resolve({}).request,{provider:'openai-api'});
 assert.deepEqual(resolve({effort:'low'}).request,{provider:'openai-api',model:sol.id,effort:'low'});
 assert.deepEqual(resolve({model:sol.id}).request,{provider:'openai-api',model:sol.id,effort:'max'});
 assert.match(resolve({model:sol.id,effort:'ultra'}).error,/ultra/);
});
test('auto filters model defaults and refuses an effort-only pin when the providers disagree on their default model',()=>{
 const a=model('shared',['low','high','max'],'low'),b=model('shared',['high','max','ultra'],'max');
 const caps={ai:true,designProviders:[{id:'openai-api',model:'shared',models:[a]},{id:'local-codex',model:'other',models:[b]}]};
 const choices=selectionChoices(caps,{provider:'auto',model:'shared'});
 assert.deepEqual(choices.chosen.efforts,['high','max']);
 assert.equal(resolveRunSelection(caps,{provider:'auto',model:'shared'}).request.effort,'max');
 assert.match(resolveRunSelection(caps,{provider:'auto',effort:'high'}).error,/选择模型/);
 assert.deepEqual(resolveRunSelection(caps,{provider:'auto'}).request,{provider:'auto'});
});
test('the unpinned service default and an explicit model catalog default have independent evidence',()=>{
 const sol=model('gpt-6.2-sol',['low','max'],'low');
 const local={id:'local-codex',model:sol.id,effort:'max',models:[sol]};
 const api={...local,id:'openai-api',effort:'low'};
 const caps={ai:true,designProviders:[local,api]};
 assert.equal(selectionChoices(caps,{provider:'local-codex'}).effortDefault,'max');
 assert.equal(selectionChoices(caps,{provider:'auto'}).effortDefault,undefined);
 assert.deepEqual(resolveRunSelection(caps,{provider:'local-codex'}).request,{provider:'local-codex'});
 const specific={provider:'local-codex',model:sol.id};
 assert.equal(selectionChoices(caps,specific).effortDefault,'low');
 assert.deepEqual(resolveRunSelection(caps,specific).request,{...specific,effort:'low'});
});
