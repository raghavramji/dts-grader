import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import type { SQL, DB } from './db.js';
export const uuid = z.uuid();
export const studentInput = z.object({ name: z.string().trim().min(1).max(120) });
export const scoreInput = z.object({
  mcq_score: z.number().int().min(0).max(100), mcq_max: z.number().int().min(0).max(100),
  frq_score: z.number().int().min(0).max(100), frq_max: z.number().int().min(0).max(100),
  feedback: z.string().max(5000).default('')
}).superRefine((s,c) => {
  if (s.mcq_score > s.mcq_max || s.frq_score > s.frq_max || s.mcq_max+s.frq_max === 0)
    c.addIssue({ code: 'custom', message: 'Scores must fit their maxima and total maximum must be positive' });
});
export class Problem extends Error { constructor(public status: number, message: string) { super(message); } }
export const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const json = (value: unknown) => JSON.stringify(value);
export const canonicalJson = (value:any):string => JSON.stringify(value,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
export type Actor = { id: string; name: string; organization_id: string; organization_name: string; role: string };
export function can(actor: Actor, operation: 'read'|'submit'|'review'|'admin') {
  const allowed = { read: ['viewer','staff','reviewer','admin'], submit: ['staff','reviewer','admin'], review: ['reviewer','admin'], admin: ['admin'] };
  if (!allowed[operation].includes(actor.role)) throw new Problem(403, 'Your role cannot perform this action.');
}
export async function scoped<T>(db: DB, actor: Actor, fn: (tx: SQL) => Promise<T>) {
  return db.transaction(async tx => {
    await tx.query("select set_config('app.user_id',$1,true),set_config('app.organization_id',$2,true)", [actor.id,actor.organization_id]);
    return fn(tx);
  });
}
export async function audit(tx: SQL, actor: Actor, action: string, entity: string, metadata = {}) {
  await tx.query('insert into app.audit_events(id,organization_id,actor_id,action,entity_id,metadata) values($1,$2,$3,$4,$5,$6::jsonb)',
    [randomUUID(),actor.organization_id,actor.id,action,entity,json(metadata)]);
}
export function csvCell(value: unknown) {
  let text = String(value ?? '');
  if (/^[\s]*[=+\-@]/.test(text)) text = "'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}
