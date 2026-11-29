import {reviewedFixture,revisionFixture} from './test-fixtures/design-review.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {debugSink} from './debug-log.mjs';
import {routedDiscussion} from './design-provider.mjs';
import {observeRun} from './run-events.mjs';
import {design} from './design.mjs';
import {readDesignRequest} from './design-conversation.mjs';
import {designJobs} from './design-jobs.mjs';
import {intakeGuide} from './modeling-guide.mjs';
const env={OPENAI_MODEL:'test-model',OPENAI_API_KEY:'test'};
const req=body=>new Request('https://unit.test/api/design',{method:'POST',body:JSON.stringify(body)});
const sendResult=(value,check=()=>{})=>async(_url,options)=>{
 const input=JSON.parse(options.body),review=reviewedFixture(input);
 if(review)return review;
 check(input);
 return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(revisionFixture(input,value))}]}]});
};
const goal={topic:'outcome',question:'希望它帮你记住什么事？',options:['按时开始一件事','留意刚发生的事'],impact:'定时提醒和事件提醒需要不同的触发条件。'};
const use={topic:'use',question:'提醒出现时，你一般在哪里？',options:['桌旁','在不同地方走动'],impact:'影响提醒是否需要随人移动。'};
const open={status:'open',description:'',quote:''};
const stated=quote=>({status:'stated',description:quote,quote});
const visible=({topic,question,options})=>({topic,question,options});
const readyReply={decision:'ready',question:'',options:[]};
const part={name:'接触面',qty:1,spec:'圆弧表面',model:'定制件',modelId:'',role:'panel',purpose:'用手轻触',sizeMm:[40,30,20],dimensionSource:'estimated',dimensionQuote:'',placement:'mounted'};
const body={name:'圆弧接触面',partIndex:0,role:'printed',positionMm:[0,0,0],features:[{op:'add',shape:'ellipsoid',sizeMm:[40,30,20],centerMm:[0,0,0],rotationDeg:[0,0,0]}]};
const base={name:'接触按钮',summary:'使用者触碰圆弧形面板。',steps:['检查触面安装位置。'],parts:[part],cadPlan:{version:1,bodies:[body],motions:[]}};
const response=(request,model)=>design(req(request),env,model);

function scriptedInterview(...turns){
 const seen=[];
 const send=async(_url,options)=>{
  const body=JSON.parse(options.body),stage=body.text.format.name;
  const expected=turns[seen.length];seen.push(stage);
  assert.ok(expected,'unexpected interview request: '+stage);
  assert.equal(stage,expected.stage);
  expected.inspect?.(body);
  return Response.json({status:'completed',model:env.OPENAI_MODEL,output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(expected.value)}]}]});
 };
 return {send,seen};
}
const author=value=>({stage:'hardware_clarification',value});
const audit=(verdict,feedback='',inspect)=>({stage:'hardware_clarification_review',value:{verdict,feedback},inspect});

test('a review can reject solution menus and specialist options, exposing only rewritten everyday choices',async()=>{
 const prompt='想让阳台上的花在我出门时有人照看。',outcome=stated('在我出门时有人照看');
 const technical={topic:'use',question:'照看阳台的花，你喜欢哪种方式？',options:['蠕动泵方案','毛细供水方案'],impact:'比较两条供水路线。'};
 const rewritten={topic:'use',question:'你通常会连续几天不在家？',options:['两三天','一个星期左右','经常更久'],impact:'离家时长决定两次补水之间要撑多久。'};
 const model=scriptedInterview(author({outcome,questions:[technical]}),audit('rewrite','选项把供水方案交给用户；改问会改变补水需求的日常情况。',body=>{
  const proposal=JSON.parse(body.input.at(-1).content).proposal;
  assert.deepEqual(proposal.questions[0].options,technical.options);
  assert.equal(proposal.questions[0].impact,technical.impact);
  assert.match(body.input[0].content,/阳台/);
 }),{...author({outcome,questions:[rewritten]}),inspect:body=>{
  assert.match(body.input.at(-1).content,/补水需求/);
 }},audit('pass'));
 const res=await response({action:'discuss',prompt},model.send);
 assert.equal(res.status,200);
 const reply=await res.json();
 assert.deepEqual(reply.questions,[visible(rewritten)]);
 assert.doesNotMatch(JSON.stringify(reply),/蠕动泵|毛细供水|impact|feedback|proposal/);
 assert.equal(model.seen.length,4);
});

test('an early ready decision can be reopened for a material everyday condition; delegation settles it',async()=>{
 const prompt='搬东西的时候，让我的工具跟着我走。',outcome=stated('让我的工具跟着我走');
 const question={topic:'use',question:'你推着工具走的那段路，平时会遇到什么？',options:['一路平地','要过门槛','还要上下楼'],impact:'沿途能否推行决定可用的搬运方式。'};
 const model=scriptedInterview(author({outcome,questions:[]}),audit('rewrite','路线能否推行会改变产品，先问用户沿途通常遇到什么。'),
  author({outcome,questions:[question]}),audit('pass'));
 const reply=await (await response({action:'discuss',prompt},model.send)).json();
 assert.deepEqual(reply.questions,[visible(question)]);
 const conversation=[{role:'assistant',text:question.question,topic:'use'},{role:'user',text:'这个选择由 AI 决定。',delegated:true}];
 const delegated=scriptedInterview(author({outcome,questions:[]}),audit('pass','',body=>{
  assert.match(body.input[0].content,/delegated/);
 }));
 assert.deepEqual(await (await response({action:'discuss',prompt,conversation},delegated.send)).json(),readyReply);
});

test('space in a shared entryway leaves a daily-use preference open until the user answers or delegates it',async()=>{
 const prompt='我去上班时常常忘带门禁卡，希望出门时能提醒我带卡。',outcome=stated('出门时能提醒我带卡');
 const conversation=[
  {role:'assistant',topic:'use',text:'你出门穿鞋的地方平时是什么样的？'},
  {role:'user',text:'我和室友共用玄关，鞋柜上还有一块空位。'}
 ];
 const followup={topic:'use',question:'为了出门能带上卡，你愿意每天多做些什么？',
  options:['照常出门，不加步骤','可以在回家时顺手把卡放回固定位置','可以在出门时停一下检查'],
  impact:'前一种回答要求提醒能配合原有习惯，后两种允许依靠固定的收卡或检查动作。'};
 const {text:guide}=await intakeGuide();
 assert.match(guide,/环境事实/);
 assert.match(guide,/安装偏好/);
 function inspect(body,history){
  assert.ok(body.instructions.includes(guide),'the stage receives the current intake skill');
  const original=typeof body.input==='string'?body.input:body.input[0].content;
  const context=JSON.parse(original);
  assert.equal(context.prompt,prompt);
  assert.deepEqual(context.conversation,history);
 }
 const ready={outcome,questions:[]};
 const feedback='空位只说明玄关现状。尚不知道用户愿不愿意改变收卡或出门的习惯，不能从空位推定用户同意安装、佩戴或每天多做一步。';
 const model=scriptedInterview({...author(ready),inspect:body=>inspect(body,conversation)},
  audit('rewrite',feedback,body=>{
   inspect(body,conversation);
   assert.deepEqual(JSON.parse(body.input.at(-1).content).proposal.questions,[]);
  }),{...author({outcome,questions:[followup]}),inspect:body=>{
   inspect(body,conversation);
   assert.equal(JSON.parse(body.input.at(-1).content).feedback,feedback);
  }},audit('pass','',body=>{
   inspect(body,conversation);
   assert.deepEqual(JSON.parse(body.input.at(-1).content).proposal.questions,[followup]);
  }));
 const reply=await response({action:'discuss',prompt,conversation},model.send);
 assert.equal(reply.status,200);
 assert.deepEqual((await reply.json()).questions,[visible(followup)]);
 assert.equal(model.seen.length,4);
 for(const answer of [
  {role:'user',text:'我想照常出门，也不想身上多带东西。'},
  {role:'user',text:'这个选择由 AI 决定。',delegated:true}
 ]){
  const answered=[...conversation,{role:'assistant',topic:'use',text:followup.question},answer];
  const settled=scriptedInterview({...author(ready),inspect:body=>inspect(body,answered)},
   audit('pass','',body=>inspect(body,answered)));
  const result=await response({action:'discuss',prompt,conversation:answered},settled.send);
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),readyReply);
  assert.deepEqual(settled.seen,['hardware_clarification','hardware_clarification_review']);
 }
});

test('questions that repeatedly fail the ordinary-user review are never displayed or treated as ready',async()=>{
 const prompt='提醒我出门带钥匙。';
 const categoryMenu={topic:'use',question:'你更喜欢哪款提醒器？',options:['贴在门上的款式','挂在包上的款式'],impact:'选择交付的产品形态。'};
 const candidate={outcome:stated('提醒我出门带钥匙'),questions:[categoryMenu]},model=scriptedInterview(author(candidate),audit('rewrite','两个备选只是实现路线的名称。'),
  author(candidate),audit('rewrite','仍让用户替设计方选方案。'));
 const result=await response({action:'discuss',prompt},model.send);
 assert.equal(result.status,502);
 const body=await result.json();assert.equal(body.questions,undefined);assert.equal(body.decision,undefined);
 assert.equal(model.seen.length,4);
});

test('saved interview diagnostics distinguish structural failures and review rewrites without storing interview text',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'formbench-intake-log-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const settings={...env,FORMBENCH_DEBUG:'1',FORMBENCH_DEBUG_DIR:dir},date='2026-11-29';
 const prompt='PrivateUserPrompt',answer='PrivateUserAnswer',question='PrivateModelQuestion',feedback='PrivateReviewerFeedback';
 const options=['PrivateFirstChoice','PrivateSecondChoice'];
 const previous={...use,question,options},newQuestion={...use,question:'NewPrivateQuestion',options};
 const conversation=[{role:'assistant',text:question+'（'+options.join(' / ')+'）',topic:'use'},{role:'user',text:answer}];
 const proposal=(questions,outcome=stated(answer))=>author({outcome,questions});
 const inspectReviewContract=body=>{
  const format=body.text.format,fields=format.schema.properties;
  assert.equal(format.strict,true);
  assert.ok(['reasonCode','questionIndex'].every(key=>format.schema.required.includes(key)));
  for(const code of ['none','technical-choice','already-answered','premature-ready'])assert.ok(fields.reasonCode.enum.includes(code));
  for(const code of fields.reasonCode.enum)assert.ok(body.instructions.includes(code),code);
  assert.equal(fields.questionIndex.type,'integer');assert.deepEqual(fields.questionIndex.enum,[-1,0,1,2,3]);
  for(const term of ['reasonCode','questionIndex','-1'])assert.ok(body.instructions.includes(term));
 };
 const reviewed=(value,inspect)=>({stage:'hardware_clarification_review',value,inspect});
 const rewrite=(reasonCode,questionIndex)=>reviewed({verdict:'rewrite',feedback,reasonCode,questionIndex},inspectReviewContract);
 const confirmed=reviewed({verdict:'pass',feedback:'',reasonCode:'none',questionIndex:-1});
 const invalidLabel='PrivateReviewerReason';
 const cases=[
  {turns:[proposal([],stated('UnfoundedPrivateQuote')),proposal([goal,{...newQuestion,options:[options[0]]}])],
   rechecks:[{attempt:1,reason:'structure',kind:'outcome-quote-unmatched'},
    {attempt:2,reason:'structure',kind:'options-single',questionIndex:1}]},
  {turns:[proposal([previous]),proposal([newQuestion]),audit('rewrite',feedback)],
   rechecks:[{attempt:1,reason:'structure',kind:'questions-all-repeated'},
    {attempt:2,reason:'question-review',kind:'reviewer-rewrite-unspecified'}]},
  {turns:[proposal([goal,newQuestion]),rewrite('technical-choice',1),proposal([newQuestion]),rewrite('already-answered',0)],
   rechecks:[{attempt:1,reason:'question-review',kind:'technical-choice',questionIndex:1},
    {attempt:2,reason:'question-review',kind:'already-answered',questionIndex:0}]},
  {turns:[proposal([]),rewrite('premature-ready',-1),proposal([newQuestion]),confirmed],
   rechecks:[{attempt:1,reason:'question-review',kind:'premature-ready'}],passes:true},
  ...[
   {receipt:{questionIndex:0},diagnostic:'reviewer-reason-invalid',safe:{kind:'reviewer-rewrite-unspecified',questionIndex:0}},
   {receipt:{reasonCode:'technical-choice'},diagnostic:'reviewer-question-index-invalid',safe:{kind:'technical-choice'}},
   {receipt:{reasonCode:invalidLabel,questionIndex:0},diagnostic:'reviewer-reason-invalid',safe:{kind:'reviewer-rewrite-unspecified',questionIndex:0}},
   {receipt:{reasonCode:'technical-choice',questionIndex:1},diagnostic:'reviewer-question-index-invalid',safe:{kind:'technical-choice'}}
  ].map(({receipt,diagnostic,safe})=>({
    turns:[proposal([goal]),reviewed({verdict:'rewrite',feedback,...receipt}),
     {...proposal([newQuestion]),inspect:body=>assert.equal(JSON.parse(body.input.at(-1).content).feedback,feedback)},confirmed],
    rechecks:[{attempt:1,reason:'question-review',...safe}],diagnostics:[diagnostic],passes:true
  })),
  {turns:[proposal([newQuestion]),reviewed({verdict:'pass',feedback:'',reasonCode:invalidLabel,questionIndex:42})],
   rechecks:[],diagnostics:['reviewer-reason-invalid','reviewer-question-index-invalid'],passes:true},
  {turns:[proposal([newQuestion]),reviewed({verdict:invalidLabel,feedback,reasonCode:'technical-choice',questionIndex:0})],
   rechecks:[{attempt:1,reason:'question-review',kind:'reviewer-verdict-invalid'}]},
  {turns:[proposal([newQuestion]),reviewed({verdict:'rewrite',reasonCode:'technical-choice',questionIndex:0})],
   rechecks:[{attempt:1,reason:'question-review',kind:'reviewer-feedback-missing'}]},
  {turns:[proposal([newQuestion]),confirmed],rechecks:[],passes:true},
  {turns:[proposal([{...newQuestion,options:[options[0],options[0]]}]),proposal([newQuestion]),audit('pass')],
   rechecks:[{attempt:1,reason:'structure',kind:'options-duplicate',questionIndex:0}],passes:true}
 ];
 for(const {turns,rechecks,diagnostics=[],passes} of cases){
  const id=randomUUID(),model=scriptedInterview(...turns);
  const sink=debugSink(settings,id,{now:()=>new Date(date+'T10:00:00Z'),output:()=>{}});
  const result=await routedDiscussion(req({action:'discuss',prompt,conversation}),observeRun(settings,sink),
   {sink,run:(request,service)=>design(request,service,model.send)});
  assert.deepEqual(model.seen,turns.map(turn=>turn.stage));
  assert.equal(result.status,passes?200:502);
  const reply=await result.json();
  if(passes)assert.deepEqual(reply.questions,[visible(newQuestion)]);
  else {assert.equal(reply.questions,undefined);assert.equal(reply.decision,undefined);}
  const raw=await readFile(join(dir,date+'.jsonl'),'utf8');
  for(const value of [prompt,answer,question,feedback,invalidLabel,...options,newQuestion.question,'UnfoundedPrivateQuote'])
   assert.equal(raw.includes(value),false,'The diagnostic log must not include interview content');
  const events=raw.trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.id===id);
  const actual=events.filter(row=>row.event==='discussion.recheck').map(({attempt,reason,kind,questionIndex})=>({
    attempt,reason,...(kind!==undefined?{kind}:{}),...(questionIndex!==undefined?{questionIndex}:{})}));
  assert.deepEqual(actual,rechecks);
  const metadataProblems=events.filter(row=>row.event==='discussion.diagnostic-invalid');
  assert.deepEqual(metadataProblems.map(({attempt,reason,kind})=>[attempt,reason,kind]),
   diagnostics.map(kind=>[1,'question-review',kind]));
  assert.equal(events.at(-1).event,passes?'discussion.finish':'discussion.stop');
  assert.equal(events.at(-1).statusCode,result.status);
  assert.deepEqual(events.filter(row=>row.event==='discussion.decision').map(({decision,count})=>[decision,count]),
   passes?[['ask',1]]:[]);
 }
});

test('the interview returns independent model-authored choices together, with the unresolved outcome first',async()=>{
 const result=await response({action:'discuss',prompt:'给我设计一个提醒装置。'},sendResult({outcome:open,questions:[use,goal]},input=>{
  assert.equal(input.model,env.OPENAI_MODEL);assert.equal(input.store,false);
  assert.equal(input.input,'给我设计一个提醒装置。');assert.equal(input.text.format.name,'hardware_clarification');
  assert.equal(input.text.format.schema.properties.cadPlan,undefined);
  assert.match(input.instructions,/name: hardware-intake/);assert.ok(!input.instructions.includes('ForgeCAD'));
 }));
 assert.deepEqual(await result.json(),{decision:'ask',question:goal.question,options:goal.options,questions:[visible(goal),visible(use)]});
 const ready=await response({action:'discuss',prompt:'有人打开信箱时，给我发一条消息。'},sendResult({outcome:stated('有人打开信箱时，给我发一条消息'),questions:[]}));
 assert.deepEqual(await ready.json(),readyReply);
});

test('answered options are not re-asked; a dependent follow-up survives duplicates and revisions retain context',async()=>{
 const conversation=[{role:'assistant',text:goal.question+'（'+goal.options.join(' / ')+'）',topic:'outcome'},
  {role:'user',text:'按时开始一件事'},{role:'assistant',text:use.question,topic:'use'},{role:'user',text:'在不同地方走动'}];
 const request={action:'discuss',prompt:'触觉装置',baseDesign:base,conversation};
 const outcome=stated('按时开始一件事');
 const follow={topic:'use',question:'走开时，提醒要跟着你还是留给桌旁的人？',options:[],impact:'影响提醒接收者。'};
 const third=await response(request,sendResult({outcome,questions:[goal,use,follow,follow]}));
 assert.deepEqual((await third.json()).questions,[visible(follow)]);
 let calls=0;
 const repeated=await response(request,(...args)=>sendResult(++calls===1?{outcome,questions:[use]}:{outcome,questions:[]})(...args));
 assert.deepEqual(await repeated.json(),readyReply);assert.equal(calls,3);
 const next=await response({...request,discussionStart:4},sendResult({outcome:{status:'inherited',description:base.summary,quote:base.summary},questions:[]},input=>{
  const data=JSON.parse(input.input);assert.equal(data.baseDesign.cadPlan,undefined);
  assert.equal(data.baseDesign.name,base.name);assert.deepEqual(data.conversation,conversation);
 }));
 assert.deepEqual(await next.json(),readyReply);
});

test('an unclear outcome or a claim grounded only in the interviewer cannot silently trigger generation',async()=>{
 const request={action:'discuss',prompt:'想要一个植物助手',conversation:[{role:'assistant',text:'要浇水吗？'},{role:'user',text:'放窗边。'}]};
 for(const invalid of [{outcome:open,questions:[use]},{outcome:stated('浇水'),questions:[]},
   {outcome:{status:'inherited',description:'自动浇水',quote:'自动浇水'},questions:[]}]){
  let calls=0;
  const result=await response(request,(...args)=>{calls++;return sendResult(invalid)(...args)});
  assert.equal(calls,2);assert.equal(result.status,502);assert.equal((await result.json()).decision,undefined);
 }
 let calls=0;
 const fixed=await response(request,(...args)=>sendResult(++calls===1?{outcome:open,questions:[]}:{outcome:open,questions:[goal]})(...args));
 assert.equal(calls,3);assert.deepEqual((await fixed.json()).questions,[visible(goal)]);
});

test('delegation applies to the answered choice, and can settle an explicitly delegated outcome',async()=>{
 const text='这个选择由 AI 决定。',outcome={status:'delegated',description:'由设计方选择用途',quote:text};
 for(const [topic,status] of [['use',502],['outcome',200]]){
  const conversation=[{role:'assistant',topic,text:topic==='use'?use.question:goal.question},{role:'user',text,delegated:true}];
  const result=await response({action:'discuss',prompt:'设计一个提醒装置',conversation},sendResult({outcome,questions:[]}));
  assert.equal(result.status,status);
 }
});

test('an unanswered AI question never starts a paid design or a background job',async()=>{
 const input={action:'generate',prompt:'设计一个提醒装置',conversation:[{role:'assistant',text:'你希望在哪里收到提醒？'}]};
 let calls=0;
 const counted=()=>{calls++;throw Error('Generation must wait for the answer');};
 const direct=await response(input,counted);
 const queued=await designJobs(new Request('http://local.test/api/design-jobs',{method:'POST',body:JSON.stringify(input)}),env,{run:counted});
 for(const result of [direct,queued]){assert.equal(result.status,409);assert.match((await result.json()).error,/追问框/);}
 assert.equal(calls,0);
});

test('direct revision includes validated prior CAD and BOM, dimensions from user replies, and the latest motion intent',async()=>{
 const quote='接触面为 40×30×20 mm';
 const history=[{role:'assistant',text:'尺寸？'},{role:'user',text:'改为固定式，只调整接触面。'+quote}];
 const previous={...base,deviceMotion:'stationary',parts:[{...part,unrelatedSecret:'internal metadata'}],rawResponse:'discard'};
 const updated={...base,deviceMotion:'stationary',parts:[{...part,dimensionSource:'specified',dimensionQuote:quote}]};
 const r=await response({prompt:'设备主动伸出',baseDesign:previous,conversation:history},sendResult(updated,input=>{
  const ctx=JSON.parse(input.input[0].content),prior=JSON.parse(input.input.at(-1).content).rejectedDraft;assert.equal(ctx.prompt,'设备主动伸出');
  assert.deepEqual(prior.cadPlan,base.cadPlan);assert.deepEqual(prior.parts,[part]);assert.equal(prior.deviceMotion,'stationary');
  assert.deepEqual(ctx.conversation,history);assert.equal(prior.rawResponse,undefined);assert.equal(ctx.baseDesign,undefined,'the patch base is not repeated in conversation context');
  assert.match(input.instructions,/保留无关零件/);assert.equal(input.text.format.name,'hardware_design_revision');
 }));
 assert.equal(r.status,200);const result=(await r.json()).design;
 assert.equal(result.parts[0].dimensionSource,'specified');assert.equal(result.parts[0].dimensionQuote,quote);assert.equal(result.parts[0].placement,'mounted');
 assert.equal(result.deviceMotion,'stationary');assert.deepEqual(result.cadPlan,base.cadPlan);
 assert.equal(result.generation.assemblyRevision.mode,'incremental');assert.equal(result.generation.assemblyRevision.baseSource,'existing-design');
});

test('a suggested size in an assistant question does not become user-specified dimensional evidence',async()=>{
 const quote='接触面为 40×30×20 mm';
 const result=await response({prompt:'制作桌面按钮',conversation:[{role:'assistant',text:'是否'+quote+'？'},{role:'user',text:'你来决定'}]},
  sendResult({...base,parts:[{...part,dimensionSource:'specified',dimensionQuote:quote}]}));
 assert.equal(result.status,200);assert.equal((await result.json()).design.parts[0].dimensionSource,'estimated');
});

test('invalid history, malformed prior CAD and invalid decisions never publish a design',async()=>{
 const noCall=()=>{throw Error('invalid input reached API')};
 for(const fields of [{action:'guess'},{conversation:[{role:'system',text:'x'}]},{discussionStart:2},{baseDesign:{...base,cadPlan:{version:1,bodies:[{...body,partIndex:1}]}}}]){
  const r=await response({prompt:'修改',...fields},noCall);assert.equal(r.status,400);
 }
 for(const question of [{...goal,question:''},{...goal,options:['a','b','c','d']},{...goal,options:['a','a']}]){
  const value={outcome:open,questions:[question]};
  const r=await response({action:'discuss',prompt:'修改'},sendResult(value));assert.equal(r.status,502);assert.equal((await r.json()).design,undefined);
 }
 const legacy=await readDesignRequest(req({prompt:'让它更小',baseDesign:{...base,cadPlan:null}}));
 assert.equal(legacy.baseDesign.cadPlan,undefined);
});

test('an explicit retry retains system-event evidence in the inert rejected draft',async()=>{
 const systemEvents=[{id:'lost',label:'连接断开',kind:'connection',partIndex:0,sourcePins:['USB_DP','USB_DM'],condition:'USB detached',delayMs:null}];
 const rejected={...base,interaction:{version:1,systemEvents,states:[],transitions:[],unrelatedMetadata:'discard'}};
 const context=await readDesignRequest(req({prompt:'继续修复',repairCandidate:{design:rejected,issues:['补全连接恢复状态。']}}));
 assert.deepEqual(context.repairCandidate.design.interaction.systemEvents,systemEvents);
 assert.equal(context.repairCandidate.design.interaction.unrelatedMetadata,undefined);
 assert.equal(context.baseDesign,null);
});

test('a revised single powered stroke follows the latest unambiguous world direction',async()=>{
 const build=axis=>{
  const assembly=structuredClone(base);
  assembly.deviceMotion='powered-linear';
  assembly.parts.push({...part,name:'导向驱动模组',sizeMm:[90,90,4]});
  const ring=(op,diameter,height)=>({op,shape:'cylinder',sizeMm:[diameter,diameter,height],centerMm:[0,0,0],rotationDeg:[0,0,0]});
  // A through-bore leaves room for the pad throughout the tested 12 mm strokes.
  assembly.cadPlan.bodies.push({...body,partIndex:1,name:'固定导向环',features:[ring('add',90,4),ring('cut',80,6)]});
  assembly.cadPlan.motions=[{type:'prismatic',name:'触面伸缩',axis,travelMm:12,movingBodyIndices:[0],actuatorPartIndex:1,guidePartIndex:1,controllerPartIndex:1}];
  return assembly;
 };
 const old=build([1,0,0]);old.summary='触面水平向前伸出。';
 const edit=text=>({prompt:'设备原来沿桌面水平向前伸出',baseDesign:old,conversation:[{role:'user',text},{role:'assistant',text:'面层保留吗？'},{role:'user',text:'保留 TPU。'}]});
 const request=edit('把水平伸出改为垂直向上（世界坐标 +Z）伸出，再向下收回。');
 const received=await response(request,sendResult(old,input=>assert.match(input.instructions,/本轮用户指定所述部件垂直向上伸出/)));
 assert.equal(received.status,502);assert.match((await received.json()).error,/\+Z.*\[1, 0, 0\]/);
 for(const axis of [[0,0,-1],[.6,0,.8]]){
  assert.equal((await response(request,sendResult(build(axis)))).status,502);
 }
 assert.equal((await response(request,sendResult(build([0,0,1])))).status,200);
 assert.equal((await response({prompt:'改为垂直向上伸出。',baseDesign:old},sendResult(old))).status,502);
 assert.equal((await response({prompt:'手动让装置垂直向上伸出。'},sendResult({...base,deviceMotion:'stationary'}))).status,200);
 const vertical=edit('垂直伸缩，而不是水平平移');
 const actualRevision=edit('请在上一版桌面碰拳装置上修改：把拳头的行程改为竖直方向。桌面和底座保持水平，拳头从底座上方沿竖直方向缓慢向上伸出 16 mm，停在上方等待用户轻碰；用户轻碰后，拳头再缓慢垂直向下收回原位。请让可单独 3D 打印的柔性 TPU 握拳、USB-C 供电、轻触感知和低速等待交互保持可用。请随之重新布置底座内的竖直执行器、导向和限位机构，并调整外壳和顶部通道、让运动件互相对齐，拳头能沿真实安装轴上升，电路板和 USB-C 端口保持固定。不要保留上一版水平推杆、平移滑轨或水平磁拖滑鞋。CAD 和实际交互都应体现竖直行程；高度和底座外形可以为合理安装而调整。');
 for(const [revision,expectedAxis] of [[vertical,/沿竖直轴伸缩/],[actualRevision,/垂直向上伸出/]]){
  const bad=await response(revision,sendResult(old,input=>assert.match(input.instructions,expectedAxis)));
  assert.equal(bad.status,502);assert.match((await bad.json()).error,expectedAxis);
  const stationary=await response(revision,sendResult({...base,deviceMotion:'stationary'}));
  assert.equal(stationary.status,502);assert.match((await stationary.json()).error,/主动伸缩/);
  assert.equal((await response(revision,sendResult(build([0,0,1])))).status,200);
 }
 assert.equal((await response(vertical,sendResult(build([0,0,-1])))).status,200);
 assert.equal((await response(actualRevision,sendResult(build([0,0,-1])))).status,502);
 const horizontal=edit('改为水平向前伸出。');
 assert.equal((await response(horizontal,sendResult(build([0,1,0])))).status,200);
 assert.equal((await response(horizontal,sendResult(build([0,0,1])))).status,502);
 for(const text of ['想和 AI 碰拳。','拳面垂直朝上，按现在的方向伸出。','不要改为垂直向上伸出。','考虑垂直向上伸出或水平伸出。','请做多轴机构，先垂直向上伸出，再侧移。']){
  const r=await response(edit(text),sendResult(old,input=>assert.doesNotMatch(input.instructions,/本轮用户指定/)));
  assert.equal(r.status,200,text);
 }
 const multi=build([1,0,0]);
 multi.cadPlan.bodies.push({...body,partIndex:0,name:'第二滑台',positionMm:[0,100,0]});
 multi.cadPlan.motions.push({...multi.cadPlan.motions[0],name:'升降',axis:[0,0,1],movingBodyIndices:[2]});
 assert.equal((await response(request,sendResult(multi))).status,200);
});
