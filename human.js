import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { request, message, uuid, digest } from './common.js';

async function run(arg) {
  if (arg === 'init') {
    mkdirSync('.state',{recursive:true,mode:0o700});
    const pair = generateKeyPairSync('ed25519');
    for (const [name,key,type] of [['private',pair.privateKey,'pkcs8'],['public',pair.publicKey,'spki']])
      writeFileSync('.state/'+name+'.pem',key.export({format:'pem',type}),{flag:'wx',mode:0o600});
    return {state:'initialized'};
  }
  if (arg === 'audit') {
    const db = new DatabaseSync(process.env.AEGIS_DB ?? '.state/tasks.sqlite',{readOnly:true});
    try { return db.prepare('SELECT * FROM audit ORDER BY seq DESC LIMIT 20').all(); }
    finally { db.close(); }
  }
  if (!uuid.test(arg)) return {error:'INVALID_ID'};
  const path = '/proposals/'+arg;
  const result = await request(path);
  if (result.error) return result;
  const {preview,state} = result;
  if (state !== 'pending') return {error:'ALREADY_CONSUMED',state};
  if (preview.approvalId !== arg || digest(preview.mutation) !== preview.digest) return {error:'BAD_PREVIEW'};
  // Escape non-ASCII, including terminal direction controls, before presenting signed text.
  console.log(JSON.stringify(preview,null,2).replace(/[^\x20-\x7e\n]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));
  console.log('Expires UTC',new Date(preview.expiresAt).toISOString());
  const rl = createInterface({input:process.stdin,output:process.stdout});
  let decision;
  try { decision = await rl.question('Type approve or deny (anything else cancels): '); }
  finally { rl.close(); }
  if (!['approve','deny'].includes(decision)) return {state:'cancelled'};
  const signature = sign(null,message(preview,decision),readFileSync('.state/private.pem')).toString('hex');
  return request(path,'POST',{decision,signature});
}
try {
  const result = await run(process.argv[2]);
  console.log(JSON.stringify(result,null,2));
  if (result.error) process.exitCode=1;
} catch { console.error('CLI_FAILED (check setup or existing key files)'); process.exitCode=1; }
