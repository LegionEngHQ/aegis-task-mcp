import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
import { dirname, join } from 'node:path';
import { port } from './common.js';
import { openStore } from './store.js';

export function api(store) {
  return createServer(async (req,res)=>{
    let body, error;
    const chunks = [];
    let length = 0;
    try {
      for await (const chunk of req) {
        length += chunk.length;
        if (length <= 16384) chunks.push(chunk);
      }
      if (length > 16384) error = 'BODY_TOO_LARGE';
      else if (length || req.method !== 'GET') {
        body = JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
        if (req.method === 'GET') error = 'INVALID_INPUT';
      }
    } catch { error = 'INVALID_JSON'; }
    if (req.headers.origin || req.headers.host !== '127.0.0.1:'+req.socket.localPort) error = 'INVALID_ORIGIN';
    const [status,value] = store.handle(req.method,req.url,body,error);
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify(value));
  });
}
if (import.meta.main) {
  try {
    const file = process.env.AEGIS_DB ?? join('.state','tasks.sqlite');
    const key = createPublicKey(readFileSync('.state/public.pem'));
    mkdirSync(dirname(file),{recursive:true});
    const server = api(openStore(file,key,Number(process.env.AEGIS_TTL_MS ?? 120000)));
    server.on('error',()=>{ console.error('API_BIND_FAILED'); process.exitCode=1; });
    server.listen(port,'127.0.0.1',()=>console.log('Listening on 127.0.0.1:'+port));
  } catch { console.error('API_SETUP_FAILED (check init, database and TTL)'); process.exitCode=1; }
}
