import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { api } from './api.js';
import { openStore } from './store.js';
import { message, request, digest } from './common.js';
import { connect } from './client.js';

function cli(cwd,port,arg,input) {
  const child = spawn(process.execPath,[resolve('human.js'),arg],{
    cwd,env:{...process.env,AEGIS_PORT:String(port),AEGIS_DB:'run.sqlite'},windowsHide:true
  });
  let out = '';
  child.stdout.on('data',chunk=>{
    out += chunk;
    if (input && out.includes('anything else cancels')) {
      child.stdin.end(input+'\n');
      input = null;
    }
  });
  child.stderr.on('data',chunk=>out+=chunk);
  return once(child,'close').then(([code])=>{ assert.equal(code,0,out); return out; });
}

async function fixture(t,human=false) {
  mkdirSync('.state',{recursive:true});
  const cwd = mkdtempSync(resolve('.state','test-'));

  const file = join(cwd,'db.sqlite');
  const pair = generateKeyPairSync('ed25519');
  if (human) await cli(cwd,43127,'init');
  let now = Date.now();
  const store = openStore(file,human ? readFileSync(join(cwd,'.state/public.pem')) : pair.publicKey,120000,()=>now);
  const db = new DatabaseSync(file);
  const server = api(store);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port,address} = server.address();
  assert.equal(address,'127.0.0.1');
  t.after(async ()=>{
    if (server.listening) await new Promise(done=>server.close(done));
    db.close();
    store.close();
    rmSync(cwd,{recursive:true,force:true,maxRetries:3});
  });
  const http = (path,method,body)=>request(path,method,body,port);
  const propose = async (body={title:'First'})=>(await http('/tasks','POST',body)).preview;
  function signed(preview,decision='approve') {
    return {decision,signature:sign(null,message(preview,decision),pair.privateKey).toString('hex')};
  }
  const submit = (p,b=signed(p))=>http('/proposals/'+p.approvalId,'POST',b);
  const audit = ()=>db.prepare('SELECT * FROM audit ORDER BY seq').all();
  return {port,server,db,http,propose,signed,submit,audit,advance:ms=>now+=ms,
    review:(p,answer)=>cli(cwd,port,p.approvalId,answer)};
}

test('real SDK stdio + human CLI: read, preview, cancel, approve, update, deny, offline',async t=>{
  const {port,server,review,audit} = await fixture(t,true);
  const client = await connect(port);
  t.after(()=>client.close());
  const call = async (name,args={},error)=>{
    const r = await client.callTool({name,arguments:args});
    const value = JSON.parse(r.content[0].text);
    assert.equal(!!r.isError,!!error);
    assert.equal(value.error,error);
    return value;
  };
  assert.deepEqual((await client.listTools()).tools.map(x=>x.name),['list_tasks','get_task','create_task','update_task']);
  await call('get_task',{id:randomUUID()},'TASK_NOT_FOUND');
  await call('create_task',{title:'bad',approve:true},'INVALID_INPUT');
  await call('update_task',{id:randomUUID()},'INVALID_INPUT');
  await call('get_task',{id:'../proposals'},'INVALID_INPUT');
  const {preview:p,state} = await call('create_task',{title:'Review release'});
  assert.equal(state,'pending');
  assert.equal(p.digest,digest(p.mutation));
  assert.equal(p.mutation.before,null);
  assert.match(await review(p,'yes'),/cancelled/);
  assert.deepEqual(await call('list_tasks'),{tasks:[]});
  const out = await review(p,'approve');
  assert.ok(out.includes(JSON.stringify(p,null,2)));
  assert.match(out,/applied/);
  const id = p.mutation.target;
  const get = ()=>call('get_task',{id});
  assert.deepEqual(await get(),p.mutation.after);
  const {preview:q} = await call('update_task',{id,status:'done',description:'Checked'});
  assert.deepEqual(await get(),q.mutation.before);
  assert.equal(q.mutation.before.status,'todo');
  assert.match(await review(q,'approve'),/applied/);
  assert.deepEqual(await get(),{id,title:'Review release',description:'Checked',status:'done',version:2});
  const {preview:r} = await call('update_task',{id,title:'Discard'});
  assert.match(await review(r,'deny'),/denied/);
  assert.deepEqual(await call('list_tasks'),{tasks:[q.mutation.after]});
  assert.deepEqual(audit().filter(a=>a.actor==='signed-cli').map(a=>a.outcome),['applied','applied','denied']);
  await new Promise(done=>server.close(done));
  await call('list_tasks',{},'API_UNAVAILABLE');
});

test('signed denial is terminal; expiry at exact boundary is terminal',async t=>{
  const {propose,submit,signed,advance,http,audit} = await fixture(t);
  const a = await propose(), b = await propose();
  assert.equal((await submit(a,signed(a,'deny'))).state,'denied');
  assert.equal((await submit(a)).error,'ALREADY_CONSUMED');
  const token = signed(b);
  advance(120000);
  assert.equal((await submit(b,token)).error,'EXPIRED');
  assert.equal((await submit(b,token)).error,'ALREADY_CONSUMED');
  assert.deepEqual(await http('/tasks'),{tasks:[]});
  assert.deepEqual(audit().filter(a=>a.actor==='signed-cli').map(a=>a.error),[null,'ALREADY_CONSUMED','EXPIRED','ALREADY_CONSUMED']);
});

test('reject unsigned, extra fields, changed decision, nonce, operation, target, expiry, payload or result',async t=>{
  const {propose,submit,signed,http,audit} = await fixture(t);
  const p = await propose(), other = await propose();
  const forged = [{decision:'approve'}, {...signed(p),payload:{}}, {...signed(p),decision:'deny'},
    signed(other),signed({...p,expiresAt:p.expiresAt+1})];
  for (const change of [{operation:'update'},{target:randomUUID()},{payload:{title:'x'}},{after:{}}]) {
    const mutation = {...p.mutation,...change};
    forged.push(signed({...p,mutation,digest:digest(mutation)}));
  }
  for (const body of forged) assert.equal((await submit(p,body)).error,'INVALID_DECISION');
  assert.deepEqual(await http('/tasks'),{tasks:[]});
  const failures = audit().filter(a=>a.error==='INVALID_DECISION');
  assert.equal(failures.length,forged.length);
  assert.ok(failures.every(a=>a.outcome==='rejected' && a.digest===p.digest && a.approvalId===p.approvalId));
});

test('parallel HTTP submissions and replay apply just once; stale update cannot overwrite',async t=>{
  const {propose,submit,signed,http,audit} = await fixture(t);
  const p = await propose(), token = signed(p);
  const results = await Promise.all(Array.from({length:8},()=>submit(p,token)));
  assert.equal(results.filter(x=>x.state==='applied').length,1);
  assert.equal(results.filter(x=>x.error==='ALREADY_CONSUMED').length,7);
  assert.equal((await submit(p,token)).error,'ALREADY_CONSUMED');
  assert.deepEqual(await http('/tasks'),{tasks:[p.mutation.after]});
  const path = '/tasks/'+p.mutation.target;
  const a = await http(path,'PATCH',{status:'done'});
  const b = await http(path,'PATCH',{title:'Lost update'});
  assert.equal((await submit(a.preview)).state,'applied');
  assert.equal((await submit(b.preview)).error,'STALE_PREVIEW');
  assert.deepEqual(await http(path),a.preview.mutation.after);
  assert.equal(audit().filter(a=>a.outcome==='applied' && a.approvalId===p.approvalId).length,1);
  assert.equal(audit().filter(a=>a.error==='ALREADY_CONSUMED').length,8);
});

test('validation, malformed JSON, HTTP status and direct API restrictions',async t=>{
  const {http,port} = await fixture(t);
  for (const bad of [{},[],null,{title:'  '},{title:'a'.repeat(121)},{title:'a',description:'b'.repeat(501)},
    {title:'a',status:'DONE'},{title:'a',version:1},{title:'x\u001b'},{title:'a',description:1}])
    assert.equal((await http('/tasks','POST',bad)).error,'INVALID_INPUT');
  assert.equal((await http('/tasks','POST',{title:'a'.repeat(120),description:'b'.repeat(500)})).state,'pending');
  for (const [path,method,body,status,error] of [
    ['/tasks','POST','{',400,'INVALID_JSON'], ['/tasks','POST','a'.repeat(17000),400,'BODY_TOO_LARGE'],
    ['/tasks/no','GET',undefined,400,'INVALID_ID'], ['/tasks/'+randomUUID(),'GET',undefined,404,'TASK_NOT_FOUND'],
    ['/tasks','DELETE','{}',405,'METHOD_NOT_ALLOWED']]) {
    const response = await fetch('http://127.0.0.1:'+port+path,{method,body});
    assert.equal(response.status,status);
    assert.deepEqual(await response.json(),{error});
  }
  assert.deepEqual(await http('/tasks'),{tasks:[]});
});

test('forced audit insert failure rolls back mutation and consumption',async t=>{
  const {db,propose,submit,http,audit} = await fixture(t);
  const p = await propose();
  db.exec("CREATE TRIGGER fault BEFORE INSERT ON audit WHEN NEW.outcome='applied' BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.equal((await submit(p)).error,'STORE_FAILURE');
  assert.equal(audit().at(-1).error,'STORE_FAILURE');
  assert.ok(!audit().some(a=>a.outcome==='applied'));
  assert.deepEqual(await http('/tasks'),{tasks:[]});
  assert.equal((await http('/proposals/'+p.approvalId)).state,'pending');
});

test('standalone API + CLI persist signed consumption across restart', {timeout:30000}, async t=>{
  mkdirSync('.state',{recursive:true});
  const cwd = mkdtempSync(resolve('.state','demo-'));
  const probe = api(null);
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port;
  await new Promise(done=>probe.close(done));
  let child;
  async function stop() {
    if (child && child.exitCode===null && !child.killed) {
      const closed = once(child,'close');
      child.kill();
      await closed;
    }
  }
  t.after(async ()=>{
    await stop();
    rmSync(cwd,{recursive:true,force:true,maxRetries:3});
  });
  async function start() {
    child = spawn(process.execPath,[resolve('api.js')],{cwd,windowsHide:true,
      env:{...process.env,AEGIS_PORT:String(port),AEGIS_DB:'run.sqlite',AEGIS_TTL_MS:'120000'}});
    const [line] = await once(child.stdout,'data',{signal:AbortSignal.timeout(6000)});
    assert.match(line.toString(),/Listening on 127\.0\.0\.1/);
  }
  await cli(cwd,port,'init');
  await start();
  const {preview} = await request('/tasks','POST',{title:'Restart check'},port);
  const body = {decision:'approve',signature:sign(null,message(preview,'approve'),
    readFileSync(join(cwd,'.state/private.pem'))).toString('hex')};
  const commit = ()=>request('/proposals/'+preview.approvalId,'POST',body,port);
  assert.equal((await commit()).state,'applied');
  await stop();
  await start();
  assert.equal((await commit()).error,'ALREADY_CONSUMED');
  assert.deepEqual((await request('/tasks','GET',undefined,port)).tasks,[preview.mutation.after]);
  assert.match(await cli(cwd,port,'audit'),/ALREADY_CONSUMED/);
});
