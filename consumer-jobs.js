const key='formbench.design.pending.v1';
export function pendingDesignJob(){
  try{const saved=JSON.parse(localStorage.getItem(key));return /^[a-f0-9-]{36}$/.test(saved?.id)&&typeof saved?.input?.prompt==='string'?saved:null;}catch{return null;}
}
export function forgetPendingDesignJob(id){if(pendingDesignJob()?.id===id)remember(null);}
function remember(value){try{value?localStorage.setItem(key,JSON.stringify(value)):localStorage.removeItem(key);}catch{}}
const wait=(ms,signal)=>new Promise((resolve,reject)=>{
  const end=()=>{signal?.removeEventListener('abort',abort);resolve();};
  const timer=setTimeout(end,ms),abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
});
// Retrying a read reconnects to the existing durable job. Creation and other
// writes are deliberately kept outside this retry loop.
export async function readDesignJob(id,{call,signal,onReconnect}){
  let failures=0;
  for(;;){
    signal?.throwIfAborted();
    try{return await call('design-jobs/'+id,undefined,signal);}
    catch(error){
      signal?.throwIfAborted();
      if(error.name!=='TypeError'&&![408,429].includes(error.status)&&!(error.status>=500))throw error;
      onReconnect?.({stage:'reconnecting',message:'正在重新连接设计任务…'});
      await wait(Math.min(1500*2**Math.min(failures++,3),8000),signal);
    }
  }
}
export async function runDesignJob(input,{call,signal,onProgress,resumeJobId,retry=false,versionContext}){
  const read=id=>readDesignJob(id,{call,signal,onReconnect:onProgress});
  let job=resumeJobId?await read(resumeJobId):await call('design-jobs',input,signal);
  if(!resumeJobId)remember({id:job.id,input,...(versionContext?{versionContext}:{})});
  // A remount only reads. A deliberate retry first checks whether another tab
  // already resumed or completed the saved job.
  if(retry&&resumeJobId&&['failed','needs-revision','paused','cancelled'].includes(job.status)){
    job=await call('design-jobs/'+resumeJobId+'/retry',{},signal);
  }
  const cancel=()=>{call('design-jobs/'+job.id+'/cancel',{}).catch(()=>{});forgetPendingDesignJob(job.id);};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    while(job.status==='running'){
      const progress=typeof job.progress==='string'?{stage:job.progress}:job.progress;
      onProgress?.({...progress,jobId:job.id,provider:job.provider,policy:job.policy??input.provider,model:job.model??input.model,effort:job.effort??input.effort});
      await wait(1200,signal);
      job=await read(job.id);
    }
    if(job.status==='complete'||job.status==='cancelled')forgetPendingDesignJob(job.id);
    if(job.status!=='complete')throw Object.assign(Error(job.error||'这一版仍有问题需要修订。'),{repairCandidate:job.status==='needs-revision'?job.repairCandidate:null,jobId:job.id,actionRequired:job.actionRequired});
    return job;
  }finally{signal?.removeEventListener('abort',cancel);}
}
