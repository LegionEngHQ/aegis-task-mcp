import { createHash } from 'node:crypto';

export const port = Number(process.env.AEGIS_PORT ?? 43127);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const fields = {
  title: { type:'string', minLength:1, maxLength:120 },
  description: { type:'string', maxLength:500 },
  status: { type:'string', enum:['todo','in_progress','done'] }
};
export function valid(obj, allowed, required = []) {
  return !!obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).every(k => allowed.includes(k))
    && required.every(k => Object.hasOwn(obj,k));
}
export function validPatch(p, create) {
  if (!valid(p,Object.keys(fields),create ? ['title'] : []) || !Object.keys(p).length) return false;
  return Object.entries(p).every(([k,v]) => typeof v === 'string' &&
    (k === 'status' ? fields.status.enum.includes(v) :
      v.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v) &&
      [...v].length <= fields[k].maxLength && (k !== 'title' || v.trim().length > 0)));
}
// Request objects use a fixed field order. Sign all displayed values including the digest.
export const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
export const message = (preview,decision) => Buffer.from(JSON.stringify(['AEGIS/v1',preview,decision]));
import { request as send } from 'node:http';

// Dedicated direct socket, fixed loopback address, no proxy or redirect following.
export async function request(path, method='GET', body, p=port) {
  try {
    return await new Promise((resolve,reject)=>{
      const req = send({hostname:'127.0.0.1', port:p, path, method, agent:false,
        headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(4000)},res=>{
        let data = '';
        res.setEncoding('utf8');
        res.on('data',chunk=>{ data += chunk; });
        res.on('error',reject);
        res.on('end',()=>{
          try { resolve(JSON.parse(data)); }
          catch (e) { reject(e); }
        });
      });
      req.on('error',reject);
      req.end(JSON.stringify(body));
    });
  } catch { return {error:'API_UNAVAILABLE'}; }
}
