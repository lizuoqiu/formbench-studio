// Runs the normal HTTP endpoint in two successive Node processes. Every upstream
// request is intercepted inside those children; the server has fixture credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

test('same Mac discussion resumes after a hard restart via POST /api/design', {timeout:20000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'formbench-restart-')),log=join(root,'calls'),shim=join(root,'offline.mjs'),dir=join(root,'checkpoints');
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
 const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 const origin='http://127.0.0.1:'+port;
 await writeFile(shim,`
 import {appendFile} from 'node:fs/promises';
 globalThis.fetch=async(url,options)=>{
  if(url!=='https://api.openai.com/v1/responses')throw Error('Unexpected attempted URL: '+url);
  const name=JSON.parse(options.body).text.format.name;
  await appendFile(process.env.TEST_LOG,name+'\\n');
  if(name==='hardware_clarification'){
    const text='按下按钮时提示';
    const value={outcome:{status:'stated',description:text},requirements:[{id:'r1',kind:'goal',sourceIds:['prompt'],text,acceptance:text}],
      supersededRequirements:[],unappliedAnswers:[],routeReview:'research',reuseComparisons:[],questions:[]};
    return Response.json({model:'test',status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
  }
  if(name!=='hardware_intake_baseline_plan')throw Error('Unexpected stage: '+name);
  if(process.env.TEST_WAIT==='1')await new Promise(()=>{});
  return Response.json({error:{code:'rate_limit_exceeded',message:'Rate limit reached for test'}},{status:429});
 };
 `);
 let child,exit;
 const stop=async()=>{if(child?.exitCode===null&&!child.signalCode){child.kill('SIGKILL');await exit;}};
 t.after(async()=>{await stop();await rm(root,{recursive:true,force:true});});
 const server=fileURLToPath(new URL('./local.mjs',import.meta.url));
 async function start(wait){
  child=spawn(process.execPath,['--import',shim,server],{env:{PATH:process.env.PATH,PORT:String(port),TEST_LOG:log,TEST_WAIT:wait?'1':'0',
   FORMBENCH_LOAD_ENV:'0',FORMBENCH_JOB_DIR:join(root,'jobs'),FORMBENCH_INTAKE_DIR:dir,FORMBENCH_INTAKE_SECRET:'isolated-test-signing-secret',
   FORMBENCH_ALLOW_LOCAL_CODEX:'0',FORMBENCH_RUN_MODELS:JSON.stringify({'openai-api':[{id:'test',efforts:['low'],defaultEffort:'low'}],'local-codex':[]}),OPENAI_MODEL:'test',OPENAI_API_KEY:'offline-fixture'
  },stdio:['ignore','pipe','pipe']});
  exit=once(child,'exit');
  await Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error('local test server exited before listening');})]);
 }
 const input={action:'discuss',provider:'openai-api',intakeSessionId:crypto.randomUUID(),prompt:'按下按钮时提示'};
 const post=()=>fetch(origin+'/api/design',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(8000)});
 await start(true);
 const caps=await (await fetch(origin+'/api/capabilities')).json();assert.equal(caps.intakeResume,'durable');assert.equal(caps.intakeResumeOwner.length,64);
 const lost=post().catch(()=>null);
 let calls='';
 for(let i=0;i<300;i++){calls=await readFile(log,'utf8').catch(()=>'');if(calls.includes('hardware_intake_baseline_plan'))break;await delay(20);}
 assert.deepEqual(calls.trim().split('\n'),['hardware_clarification','hardware_intake_baseline_plan']);
 assert.ok((await readdir(dir)).some(name=>name.endsWith('.json')));
 await stop();await lost;await start(false);
 const next=await post();assert.equal(next.status,429);
 assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['hardware_clarification','hardware_intake_baseline_plan','hardware_intake_baseline_plan']);
});
