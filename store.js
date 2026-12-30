import { DatabaseSync } from 'node:sqlite';
import { randomUUID, verify } from 'node:crypto';
import { valid, validPatch, digest, message, uuid } from './common.js';

export function openStore(file, publicKey, ttl=120000, clock=Date.now) {
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 3600000) throw Error('Invalid TTL');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=3000;'+
    'CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY, data TEXT NOT NULL, state TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY, at INTEGER, requestId TEXT, approvalId TEXT, actor TEXT, operation TEXT, digest TEXT, decision TEXT, outcome TEXT, error TEXT)');
  const get = (table,id) => db.prepare('SELECT * FROM '+table+' WHERE id=?').get(id);
  const task = id => JSON.parse(get('tasks',id)?.data ?? 'null');

  function handle(method,path,body,parseError) {
    const [,resource,id,extra] = path.split('/');
    const isDecision = resource === 'proposals' && method === 'POST';
    const meta = {actor:'rest', op:method, id:null, hash:null, decision:null};
    const requestId = randomUUID();
    function finish(status,value,outcome) {
      db.prepare('INSERT INTO audit VALUES(NULL,?,?,?,?,?,?,?,?,?)').run(
        clock(),requestId,meta.id,meta.actor,meta.op,meta.hash,meta.decision,outcome,value.error ?? null);
      return [status,value];
    }
    const fail = (status,error) => finish(status,{error},'rejected');
    function route() {
      if (extra !== undefined || !['tasks','proposals'].includes(resource)) return fail(404,'NO_ROUTE');
      if (id !== undefined && !uuid.test(id)) return fail(400,'INVALID_ID');
      if (resource === 'proposals' && id) meta.id = id;
      if (parseError) return fail(400,parseError);
      if (resource === 'tasks') {
        if (method === 'GET') {
          meta.op = id ? 'retrieve' : 'list';
          if (!id) return finish(200,{tasks:db.prepare('SELECT data FROM tasks ORDER BY rowid').all().map(r=>JSON.parse(r.data))},'read');
          const t = task(id);
          return t ? finish(200,t,'read') : fail(404,'TASK_NOT_FOUND');
        }
        const create = method === 'POST' && !id;
        if (!create && !(method === 'PATCH' && id)) return fail(405,'METHOD_NOT_ALLOWED');
        meta.op = create ? 'create' : 'update';
        if (!validPatch(body,create)) return fail(400,'INVALID_INPUT');
        const target = id ?? randomUUID();
        const before = create ? null : task(target);
        if (!create && !before) return fail(404,'TASK_NOT_FOUND');
        const payload = Object.fromEntries(Object.keys(body).sort().map(k=>[k,body[k]]));
        const after = {id:target, title:'', description:'', status:'todo', ...before,
          ...payload, version:(before?.version ?? 0)+1};
        const mutation = {operation:meta.op,target,payload,before,after};
        meta.hash = digest(mutation);
        meta.id = randomUUID();
        const createdAt = clock();
        const preview = {approvalId:meta.id,createdAt,expiresAt:createdAt+ttl,mutation,digest:meta.hash};
        db.prepare("INSERT INTO proposals VALUES(?,?,'pending')").run(meta.id,JSON.stringify(preview));
        return finish(202,{state:'pending',preview},'pending');
      }
      if (!id || !(isDecision || method === 'GET')) return fail(404,'NO_ROUTE');
      const row = get('proposals',id);
      if (!row) return fail(404,'PROPOSAL_NOT_FOUND');
      const preview = JSON.parse(row.data);
      const {mutation:m} = preview;
      meta.op = m.operation;
      meta.hash = preview.digest;
      if (!isDecision) return finish(200,{state:row.state,preview},'read');
      const keys = ['decision','signature'];
      if (!valid(body,keys,keys) || !['approve','deny'].includes(body.decision)
          || typeof body.signature !== 'string' || !/^[0-9a-f]{128}$/.test(body.signature)
          || preview.approvalId !== id || digest(m) !== preview.digest
          || !verify(null,message(preview,body.decision),publicKey,Buffer.from(body.signature,'hex')))
        return fail(403,'INVALID_DECISION');
      meta.actor = 'signed-cli';
      meta.decision = body.decision;
      if (row.state !== 'pending') return fail(409,'ALREADY_CONSUMED');
      const mark = state => db.prepare('UPDATE proposals SET state=? WHERE id=?').run(state,id);
      if (clock() >= preview.expiresAt) {
        mark('expired');
        return fail(410,'EXPIRED');
      }
      if (body.decision === 'deny') {
        mark('denied');
        return finish(200,{state:'denied'},'denied');
      }
      if (JSON.stringify(task(m.target)) !== JSON.stringify(m.before)) {
        mark('stale');
        return fail(409,'STALE_PREVIEW');
      }
      if (m.operation === 'create') db.prepare('INSERT INTO tasks VALUES(?,?)').run(m.target,JSON.stringify(m.after));
      else db.prepare('UPDATE tasks SET data=? WHERE id=?').run(JSON.stringify(m.after),m.target);
      mark('applied');
      return finish(200,{state:'applied',task:m.after},'applied');
    }
    // Lock before reading state. Even audit failures roll back the task and decision together.
    try {
      db.exec('BEGIN IMMEDIATE');
      const result = route();
      db.exec('COMMIT');
      return result;
    } catch {
      if (db.isTransaction) db.exec('ROLLBACK');
      try { return fail(500,'STORE_FAILURE'); }
      catch { return [500,{error:'STORE_FAILURE'}]; }
    }
  }
  return {handle,close:()=>db.close()};
}
