import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import type { DB } from './db.js';
import { hash, Problem, type Actor } from './domain.js';
export const demoUser = '10000000-0000-4000-8000-000000000001';
export const demoOrg = '20000000-0000-4000-8000-000000000001';
export function signature(secret: string, method: string, target: string, timestamp: string, nonce: string, subject: string, org: string, body: string) {
  return createHmac('sha256',secret).update([method,target,timestamp,nonce,subject,org,hash(body)].join('\n')).digest('hex');
}
export async function authenticate(db: DB, req: Request, options: {demo:boolean;siteId:string;secret:string;previousSecret?:string;previousSecretExpiresAt?:number}): Promise<Actor> {
  let id = demoUser;
  let org = demoOrg;
  if (!options.demo) {
    const timestamp = req.header('x-dts-time') ?? ''; const nonce = req.header('x-dts-nonce') ?? '';
    const subject = req.header('x-dts-user') ?? ''; org = req.header('x-dts-org') ?? '';
    const sent = req.header('x-dts-signature') ?? ''; const site = req.header('x-dts-site') ?? '';
    if (site !== options.siteId || !/^\d{1,20}$/.test(subject) || !/^[a-f0-9-]{36}$/i.test(org)
      || !/^[a-f0-9-]{36}$/i.test(nonce) || !/^\d+$/.test(timestamp) || Math.abs(Date.now()/1000-Number(timestamp))>60 || !/^[a-f0-9]{64}$/.test(sent))
      throw new Problem(401,'Invalid staff authentication.');
    const secrets=[options.secret];if(options.previousSecret&&options.previousSecretExpiresAt&&options.previousSecretExpiresAt>Date.now())secrets.push(options.previousSecret);
    if(!secrets.some(secret=>timingSafeEqual(Buffer.from(sent,'hex'),Buffer.from(signature(secret,req.method,req.originalUrl,timestamp,nonce,subject,org,(req as any).rawBody??''),'hex'))))throw new Problem(401,'Invalid staff authentication.');
    try { await db.query("insert into app.request_nonces(site_id,nonce,expires_at) values($1,$2,now()+interval '2 minutes')",[site,nonce]); }
    catch(error:any) { if(error.code==='23505') throw new Problem(401,'Request replay rejected.'); throw error; }
    await db.query('delete from app.request_nonces where expires_at<now()');
    const user = (await db.query('select id from app.users where site_id=$1 and subject=$2',[site,subject])).rows[0];
    if(!user) throw new Problem(403,'This staff account has not been provisioned.'); id=user.id;
  }
  const actor = (await db.query(`select u.id,u.name,m.organization_id,m.role,o.name as organization_name
    from app.users u join app.memberships m on m.user_id=u.id join app.organizations o on o.id=m.organization_id
    where u.id=$1 and m.organization_id=$2 and m.active`,[id,org])).rows[0];
  if(!actor) throw new Problem(403,'No active membership for this organization.');
  return actor;
}
