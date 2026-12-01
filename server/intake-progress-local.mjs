import {mkdir,open,readFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

// Serialized updates preserve per-component receipts when independent lookups
// finish together. An interrupted write cannot replace the last complete JSON.
export function createLocalIntakeStore(directory){
 const writes=new Map();
 const filename=key=>{
  if(!/^[a-f\d]{64}$/.test(key))throw Error('无效的内部讨论标识。');
  return join(directory,key+'.json');
 };
 async function read(key){
  try{return JSON.parse(await readFile(filename(key),'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
 }
 async function write(key,mutate){
  const next=mutate((await read(key))||{}),path=filename(key);
  await mkdir(directory,{recursive:true,mode:0o700});
  const temp=path+'.'+randomUUID()+'.tmp';
  const file=await open(temp,'wx',0o600);
  try{
   try{await file.writeFile(JSON.stringify(next));await file.sync();}finally{await file.close();}
   await rename(temp,path);
  }finally{await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
 }
 function update(key,mutate){
  const last=writes.get(key)??Promise.resolve();
  const pending=last.catch(()=>{}).then(()=>write(key,mutate)).finally(()=>{
   if(writes.get(key)===pending)writes.delete(key);
  });
  writes.set(key,pending);
  return pending;
 }
 return {read,update};
}
