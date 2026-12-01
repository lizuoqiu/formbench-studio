import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {discussionBudget} from './intake-research.mjs';
import {structuredCall} from './design-review.mjs';
import {withLocalCodex} from './openai-response.mjs';
import {observeRun} from './run-events.mjs';

const minute = 60_000;
const tick = {type: 'turn.started'};
const web = (action, type = 'item.completed', status = 'completed') => ({
  type, item: {type: 'web_search', id: action, status, action: {type: action, url: 'https://example.test/docs'}}
});

// Only replace the two long deadlines. Subprocess scheduling and shutdown use real timers.
function searchClock(t) {
  const deadlines = new Map(), expired = [], refreshed = [];
  let now = 0, cleared = false;
  const realTimeout = globalThis.setTimeout, realClear = globalThis.clearTimeout;
  const realSignalTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms !== 12 * minute) return realTimeout(fn, ms, ...args);
    const timer = {due: now + 12, fire: fn, unref() {return this;}, refresh() {
      refreshed.push(now);
      this.due = now + 12;
      return this;
    }};
    deadlines.set('idle', timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', timer => {
    if (timer && timer === deadlines.get('idle')) {
      cleared = true;
      deadlines.delete('idle');
    } else realClear(timer);
  });
  t.mock.method(AbortSignal, 'timeout', ms => {
    if (ms !== 25 * minute) return realSignalTimeout(ms);
    const controller = new AbortController();
    deadlines.set('hard', {due: now + 25, fire() {
      controller.abort(new DOMException('hard limit', 'TimeoutError'));
    }});
    return controller.signal;
  });
  return {expired, refreshed, get cleared() {return cleared;}, advanceTo(time) {
    now = time;
    for (const [kind, timer] of deadlines) {
      if (timer.due > now) continue;
      timer.due = Infinity;
      expired.push(kind);
      timer.fire();
    }
  }};
}

async function localResearch(t, {events, steps, effort = 'max', controller = new AbortController(), waitForSignal}) {
  const directory = await mkdtemp(join(tmpdir(), 'formbench-intake-clock-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const binary = join(directory, 'mock-codex');
  const marker = join(directory, 'interrupted');
  const result = {status: 'unresolved', note: 'Fixture with no candidate routes.', marketReferences: [], routes: [], questions: []};
  const script = `#!${process.execPath}
const fs = require('node:fs');
const marker = ${JSON.stringify(marker)};
process.on('SIGINT', () => { fs.writeFileSync(marker, 'SIGINT'); process.exit(0); });
fs.readFileSync(0);
fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1], ${JSON.stringify(JSON.stringify(result))});
const emit = event => console.log(JSON.stringify(event));
emit({type: 'thread.started', thread_id: 'fixture'});
for (const event of ${JSON.stringify(events)}) emit(event);
${waitForSignal ? "setTimeout(() => process.exit(2), 4000);" : "emit({type: 'turn.completed'});"}
`;
  await writeFile(binary, script, {mode: 0o700});
  const local = withLocalCodex({OPENAI_MODEL: 'fixture'}, {binary, model: 'fixture', effort});
  let count = 0;
  const env = observeRun(local, (event, detail) => {
    if (event === 'ai.activity' && detail.kind === 'formbench.codex.turn-started') steps[count++]();
  });
  const run = structuredCall(() => assert.fail('unexpected external request'),env,controller.signal,{input:'fixture',
    tools:[{type:'web_search'}],text:{format:{type:'json_schema',name:'hardware_intake_component',strict:true,schema:{type:'object'}}}},'逐件查证',
    {nativeWebEvidence:true,timeoutMs:discussionBudget(env).search});
  return {run, marker};
}

const retryableTimeout = error => error.reason === '请求超时' && error.retryable === true;

test('completed native search, open and find operations extend high-effort idle time', async t => {
  const clock = searchClock(t);
  const {run} = await localResearch(t, {
    events: [tick, web('search'), tick, web('open_page'), tick, web('find_in_page'), tick],
    steps: [10, 15, 20, 24].map(time => () => clock.advanceTo(time))
  });
  assert.equal((await run).webSearchCount, 3);
  assert.deepEqual(clock.refreshed, [10, 15, 20]);
  assert.deepEqual(clock.expired, []);
  assert.equal(clock.cleared, true);
});

test('12 minutes of native search inactivity expires despite unrelated, pending and failed events', async t => {
  const clock = searchClock(t);
  const {run} = await localResearch(t, {
    effort: 'ultra',
    events: [tick, web('search', 'item.started'), web('open_page', 'item.completed', 'failed'),
      {type: 'item.completed', item: {type: 'reasoning', text: 'still working'}},
      {type: 'item.completed', item: {type: 'command_execution'}}, web('other'), tick],
    steps: [11, 12].map(time => () => clock.advanceTo(time))
  });
  await assert.rejects(run, retryableTimeout);
  assert.deepEqual(clock.refreshed, []);
  assert.deepEqual(clock.expired, ['idle']);
  assert.equal(clock.cleared, true);
});

test('the local route research stage stops at 25 minutes even after recent native activity', async t => {
  const clock = searchClock(t);
  const {run} = await localResearch(t, {
    events: [tick, web('search'), tick, web('open_page'), tick, web('find_in_page'), tick],
    steps: [10, 20, 24, 25].map(time => () => clock.advanceTo(time))
  });
  await assert.rejects(run, retryableTimeout);
  assert.deepEqual(clock.refreshed, [10, 20, 24]);
  assert.deepEqual(clock.expired, ['hard']);
  assert.equal(clock.cleared, true);
});

test('external cancellation interrupts an active local search and preserves the caller reason', async t => {
  const clock = searchClock(t), controller = new AbortController();
  const reason = Error('cancelled by the user');
  const {run, marker} = await localResearch(t, {
    controller, waitForSignal: true, events: [web('search'), tick], steps: [() => controller.abort(reason)]
  });
  await assert.rejects(run, error => error === reason);
  assert.equal(await readFile(marker, 'utf8'), 'SIGINT');
  assert.deepEqual(clock.refreshed, [0]);
  assert.deepEqual(clock.expired, []);
  assert.equal(clock.cleared, true);
});

test('native evidence reaches the checkpoint before an incomplete API stream returns', async()=>{
 const page='https://fixture.example/observed', ignored='https://fixture.example/unverified', records=[];
 const search={type:'web_search_call',status:'completed',action:{type:'search',queries:['required input'],sources:[{url:page}]}};
 const events=[
  {type:'response.output_item.done',item:{...search,status:'failed',action:{type:'open_page',url:ignored}}},
  {type:'response.output_item.done',item:{type:'message',content:[{type:'output_text',text:'cited',annotations:[{type:'url_citation',url:ignored}]}]}},
  {type:'response.output_item.done',item:search},
  {type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[search]}}
 ];
 const send=async()=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
 await assert.rejects(structuredCall(send,{OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture'},new AbortController().signal,
  {input:'fixture',text:{format:{name:'hardware_intake_component'}}},'单件查证',{nativeWebEvidence:true,
   onNativeEvidence:async record=>{await new Promise(resolve=>setImmediate(resolve));records.push(record);}}),/长度上限/);
 assert.deepEqual(records,[{urls:[page],queries:['required input']}]);
});
