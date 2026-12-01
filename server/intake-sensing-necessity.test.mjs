import test from 'node:test';
import assert from 'node:assert/strict';
import {checkRouteImplementations} from './intake-research.mjs';
import {routeReview} from './test-fixtures/intake-route-review.mjs';

const contact={component:'Lid switch K',sourceUrl:'https://parts.example/lid',interfaceQuote:'Contacts change state when the lid opens.'};
const humidity={component:'Humidity sensor H',sourceUrl:'https://parts.example/humidity',interfaceQuote:'Outputs relative humidity inside the case.'};
const route={id:'crate',name:'周转箱记录器',implementation:contact,additionalInterfaces:[humidity],
 comparison:{baseline:'箱盖开关、湿度计和数据转发控制板',baselineComponents:[contact,humidity].map(({component})=>({component})),
 supportingItems:[{name:'记录板',role:'generic-transport'}],additions:[]}};
const docs=new Map([contact,humidity].map(item=>[JSON.stringify([item.component,item.sourceUrl,item.interfaceQuote]),
 {status:'verified',sourceTitle:item.component+' manufacturer manual',...item}]));
const count={id:'open-count',text:'逐日记录开箱次数。',acceptance:'每次打开增加一条带时间的记录。'};
const wet={id:'wet-closed',text:'记录箱盖合上期间的湿度超限。',acceptance:'需分辨箱盖合上时的干燥与潮湿，并排除开箱时读数。'};

test('one route-review request contrasts each physical input against the confirmed outcomes, even with no declared additions',async()=>{
 for(const requestedHumidity of [false,true]){
  const requirements=requestedHumidity?[count,wet]:[count];
  const decision=requestedHumidity?{verdict:'project-hardware',reason:'wet-closed：拿走湿度通道，盖合时干湿的开关读数相同；拿走开关，开盖和闭盖的同一湿度无法区分。open-count 还需开盖边沿。'}:
   {verdict:'unsupported',reason:'移除湿度计后，开关信号加记录软件仍能完成 open-count；用户没有要求湿度指标。'};
  let calls=0;
  const result=await checkRouteImplementations([route],[],{requirements},{OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture'},
   async(_url,options)=>{
    calls++;
    const body=JSON.parse(options.body),input=JSON.parse(body.input);
    assert.equal(body.text.format.name,'hardware_intake_route_review');
    assert.deepEqual([...body.text.format.schema.properties.checks.items.required].sort(),
     ['routeId','verdict','reason','sameMechanismAs','userOutcome','platformRoles','question'].sort());
    assert.match(body.instructions,/即使 additions 为空，也逐一假设移除一种观测/);
    assert.match(body.instructions,/需求编号.*相同的剩余信号/);
    assert.match(body.instructions,/控制器和数据传输本身不算新的观测/);
    assert.match(body.instructions,/没有要求的更丰富指标.*unsupported/);
    assert.deepEqual(input.requirements,requirements);
    assert.deepEqual(input.candidates[0].interfaces.map(i=>i.component),[contact.component,humidity.component]);
    assert.deepEqual(input.candidates[0].route.comparison.supportingItems,route.comparison.supportingItems);
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',
     text:JSON.stringify({checks:[routeReview(route.id,decision.reason,{verdict:decision.verdict})]})}]}]});
   },new AbortController().signal,docs);
  assert.equal(calls,1);
  if(requestedHumidity){
   assert.deepEqual(result.rejected,[]);
   assert.equal(result.accepted[0].implementationEvidence.reviewReason,decision.reason);
  }else{
   assert.deepEqual(result.accepted,[]);
   assert.equal(result.rejected[0].stage,'target-fit');
   assert.equal(result.rejected[0].reason,decision.reason);
  }
 }
});
