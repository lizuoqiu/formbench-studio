import {readFile} from 'node:fs/promises';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {evaluateAssemblyPatch} from './assembly-revision-probe.mjs';

const snapshot=JSON.parse(await readFile(process.argv[2],'utf8'));
const server=new Server({name:'formbench-assembly',version:'1.0.0'},{capabilities:{tools:{}}});
const tool={
 name:'evaluate_patch',
 description:'Measure a proposed incremental revision against the original assembly. Empty operations inspect it unchanged. Once geometry is clear, slice:true runs the local release slicing profile on preview STLs and returns warnings per file. The final ForgeCAD files are checked separately.',
 annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
 inputSchema:{type:'object',additionalProperties:false,required:['operations'],properties:{
  slice:{type:'boolean',description:'Opt into running local PrusaSlicer on this trial revision. Defaults to false.'},
  operations:{type:'array',maxItems:512,items:{type:'object',additionalProperties:false,required:['op','path','valueJson'],
   properties:{op:{type:'string',enum:['add','remove','replace']},path:{type:'string'},valueJson:{type:['string','null']}}}}
 }}
};
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[tool]}));
server.setRequestHandler(CallToolRequestSchema,async({params},{signal})=>{
 try{
  if(params.name!==tool.name||!Array.isArray(params.arguments?.operations))throw Error('Expected evaluate_patch with an operations array.');
  const {operations,slice=false}=params.arguments;
  if(typeof slice!=='boolean')throw Error('slice must be a boolean.');
  const report=await evaluateAssemblyPatch(snapshot,{summary:'Assembly dry run',operations},{slice,signal});
  return {content:[{type:'text',text:JSON.stringify(report)}]};
 }catch(error){
  return {isError:true,content:[{type:'text',text:error.message}]};
 }
});
await server.connect(new StdioServerTransport());
