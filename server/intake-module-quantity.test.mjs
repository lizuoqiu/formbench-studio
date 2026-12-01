import assert from 'node:assert/strict';
import test from 'node:test';
import {requirementPlanIssues,reviewModulePlan} from './part-selection.mjs';

const module='EC-60',item={kind:'module',component:module};
const requirements=[{id:'turn',kind:'goal',text:'Read the control',acceptance:'Turn the encoder',sourceIds:['prompt']}];
const intake={requirements,routes:[{id:'knob',implementation:item,additionalInterfaces:[item]}]};
const ctx={intake,prompt:'make a rotary control',history:[]};
const base={summary:'Knob',parts:[{model:module,kind:'purchase',qty:2}],architecture:[],modulePlan:{coreParts:[{partIndex:0}]},
 requirementPlan:[{requirementId:'turn',disposition:'implements',routeIds:['knob'],partIndices:[0],implementation:'Read the physical encoder'}]};

test('two interfaces on one purchased part share one BOM row and multiple physical installations can share a quantity',async()=>{
 assert.deepEqual(requirementPlanIssues(base,intake),[]);
 assert.match(requirementPlanIssues({...base,parts:[...base.parts,...base.parts]},intake).join(),/合并 BOM/);
 for(const [basis,physicalCount,verdict] of [['distinct-installations',2,'accept'],['not-justified',1,'revise'],['distinct-installations',1,'revise']]){
  const send=async(_u,options)=>{
   const body=JSON.parse(options.body);assert.deepEqual(JSON.parse(body.input).sharedModuleQuantities,[{partIndex:0,model:module,qty:2}]);
   const value={verdict:'accept',reason:'Read encoder hardware',partIndices:[0],requirementChecks:[{requirementId:'turn',verdict:'accept',reason:'Does turn.'}],
    quantityChecks:[{partIndex:0,physicalCount,basis,reason:physicalCount===2?'Input stations at two separate entrances':'Both interfaces on one station'}]};
   return Response.json({status:'completed',model:'offline',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
  };
  const result=await reviewModulePlan(ctx,base,[],{OPENAI_API_KEY:'test'},send,new AbortController().signal);
  assert.equal(result.verdict,verdict);
 }
});
