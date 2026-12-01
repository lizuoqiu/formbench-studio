// Keep the private request (including photos) outside URLs and project records.
// The history entry carries only a pointer, so a fresh navigation starts clean.
let opening;
function database(){
  if(!opening)opening=new Promise((resolve,reject)=>{
    const request=indexedDB.open('formbench-private-intake',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('sessions');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  }).catch(error=>{opening=null;throw error});
  return opening;
}
async function session(id,change){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('sessions',change?'readwrite':'readonly'),store=tx.objectStore('sessions');
    const request=store.get(id);let result;
    request.onsuccess=()=>{
      const old=request.result;
      result=change?change(old):old;
      if(change&&result!==undefined){if(result===null)store.delete(id);else store.put(result,id)}
    };
    tx.oncomplete=()=>resolve(result);
    tx.onerror=tx.onabort=()=>reject(tx.error);
  });
}
export function rememberSessionId(id){
  history.replaceState({...history.state,formbenchIntake:id},'');
}
export const currentSessionId=()=>history.state?.formbenchIntake;
export async function savedIntake(){
  const id=currentSessionId();
  return id?session(id):null;
}
export function beginIntakeTurn(record,previousTurn){
  return session(record.body.intakeSessionId,old=>{
    if(old?old.turn!==previousTurn||old.phase==='generating':previousTurn)return undefined;
    return record;
  });
}
// A closed tab or a retry can finish after the next turn. Only its owner may
// move this turn, and exactly one caller may take it from pending to generating.
export function updateIntakeTurn(record,change){
  return session(record.body.intakeSessionId,old=>old?.turn===record.turn?change(old):undefined);
}
export function forgetIntake(record){
  const id=record.body.intakeSessionId;
  if(currentSessionId()===id){
    const state={...history.state};delete state.formbenchIntake;history.replaceState(state,'');
  }
  return updateIntakeTurn(record,()=>null);
}
