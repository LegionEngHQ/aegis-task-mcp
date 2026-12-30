import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { port } from './common.js';

export async function connect(p=port) {
  const client = new Client({name:'aegis-demo',version:'1'});
  await client.connect(new StdioClientTransport({
    command:process.execPath,args:['mcp.js'],env:{AEGIS_PORT:String(p)}
  }));
  return client;
}
if (import.meta.main) {
  const [name,id,title] = process.argv.slice(2);
  const client = await connect();
  try {
    if (!name) console.log((await client.listTools()).tools.map(t=>t.name));
    else {
      const args = name === 'create_task' ? {title:id} :
        name === 'update_task' ? {id,title} : name === 'get_task' ? {id} : {};
      const response = await client.callTool({name,arguments:args});
      console.log(JSON.stringify(JSON.parse(response.content[0].text),null,2));
      if (response.isError) process.exitCode=1;
    }
  } finally { await client.close(); }
}
