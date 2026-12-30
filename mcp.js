import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { fields, request, valid, uuid, validPatch } from './common.js';

const id = {type:'string',pattern:uuid.source};
function tool(name,description,properties,required=[],minProperties=0) {
  return {name,description,inputSchema:{type:'object',properties,required,minProperties,additionalProperties:false}};
}
const tools = [
  tool('list_tasks','List committed synthetic tasks.',{}),
  tool('get_task','Retrieve one committed task.',{id},['id']),
  tool('create_task','Propose a task for human review. Does not commit.',fields,['title']),
  tool('update_task','Propose changes for human review. Supply id and at least one change.',{id,...fields},['id'],2)
];
async function call(name,args) {
  const spec = tools.find(t=>t.name===name);
  if (!spec) return {error:'UNKNOWN_TOOL'};
  const schema = spec.inputSchema;
  const invalid = {error:'INVALID_INPUT'};
  if (!valid(args,Object.keys(schema.properties),schema.required)) return invalid;
  const {id,...patch} = args;
  if (schema.properties.id && (typeof id !== 'string' || !uuid.test(id))) return invalid;
  const path = id ? '/tasks/'+id : '/tasks';
  if (name === 'list_tasks' || name === 'get_task') return request(path);
  if (!validPatch(patch,!id)) return invalid;
  return request(path,id?'PATCH':'POST',patch);
}
const server = new Server({name:'aegis-task-mcp',version:'0.1.0-rc.1'},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,()=>({tools}));
server.setRequestHandler(CallToolRequestSchema,async ({params})=>{
  const value = await call(params.name,params.arguments ?? {});
  return {isError:!!value.error,content:[{type:'text',text:JSON.stringify(value)}]};
});
await server.connect(new StdioServerTransport());
