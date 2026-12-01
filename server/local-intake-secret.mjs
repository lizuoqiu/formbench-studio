import {randomBytes,randomUUID} from 'node:crypto';
import {linkSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

// Survives a Mac backend restart and a change of model provider. Atomically
// publish the key so two development servers can share the same workspace.
export function localIntakeSecret(dir=join(homedir(),'.formbench')){
 const path=join(dir,'intake-signing-key');
 try{return readFileSync(path,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
 mkdirSync(dir,{recursive:true,mode:0o700});
 const temp=path+'.'+randomUUID();
 writeFileSync(temp,randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'});
 try{linkSync(temp,path);}catch(error){if(error.code!=='EEXIST')throw error;}
 finally{unlinkSync(temp);}
 return readFileSync(path,'utf8');
}
