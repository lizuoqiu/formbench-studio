// Public picker candidates. Local capabilities replace these with the account's model list.
const standard=['low','medium','high','xhigh','max'];
const localIds=['gpt-6.2-sol','gpt-6.2-astra','gpt-6.1-terra','gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna'];
// Per-model reasoning levels: https://developers.openai.com/api/docs/guides/deployment-checklist
// Older families have distinct limits on their individual OpenAI API model pages.
const apiEfforts=new Map(localIds.map(id=>[id,standard]));
for(const id of ['gpt-5.5','gpt-5.4','gpt-5.4-mini','gpt-5.4-nano','gpt-5.2'])apiEfforts.set(id,standard.slice(0,4));
apiEfforts.set('gpt-5.5-pro',['medium','high','xhigh']);
for(const id of ['gpt-5.1','gpt-5','gpt-5-mini','gpt-5-nano'])apiEfforts.set(id,standard.slice(0,3));

function modelLabel(id){return id.replace(/^gpt-/,'GPT-').replace(/-(sol|astra|terra|luna)(?=-|$)/,(_,family)=>'-'+family[0].toUpperCase()+family.slice(1))}
export function knownApiModel(id){
  if(typeof id!=='string')return null;
  const base=id.replace(/-\d{4}-\d{2}-\d{2}$/,'');
  const efforts=apiEfforts.get(base);
  return efforts?{id,label:modelLabel(id),efforts:[...efforts],defaultEffort:efforts.at(-1)}:null;
}
export function staticModelOptions(provider){
  if(provider==='openai-api')return [...apiEfforts.keys()].map(knownApiModel);
  if(provider!=='local-codex')return [];
  // Snapshot of the visible Codex catalog, 2026-11-28. Luna does not offer ultra.
  return localIds.map(id=>({id,label:modelLabel(id),efforts:id.endsWith('-luna')?[...standard]:[...standard,'ultra'],defaultEffort:'max'}));
}
