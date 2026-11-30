import {parseArgs} from 'node:util';
import {randomUUID} from 'node:crypto';
import {database} from '../apps/api/src/db.js';
const {values}=parseArgs({options:{site:{type:'string'},subject:{type:'string'},name:{type:'string'},organization:{type:'string'},'organization-id':{type:'string'},role:{type:'string',default:'admin'}}});
if(!values.site||!/^\d+$/.test(values.subject??'')||!values.name||(!values.organization&&!values['organization-id'])||!['admin','reviewer','staff','viewer'].includes(values.role!))
  throw new Error('Usage: npm run bootstrap -- --site SITE_ID --subject WORDPRESS_USER_ID --name "Staff name" --organization "Organization name" [--organization-id EXISTING_UUID] [--role admin|reviewer|staff|viewer]');
const url=process.env.MIGRATION_DATABASE_URL;if(!url)throw new Error('Set MIGRATION_DATABASE_URL to an owner connection for controlled staff provisioning.');
const db=await database(url);
try{await db.transaction(async tx=>{
  let org=values['organization-id'];if(!org){org=randomUUID();await tx.query('insert into app.organizations(id,name) values($1,$2)',[org,values.organization]);}
  const existing=(await tx.query('select id from app.users where site_id=$1 and subject=$2',[values.site,values.subject])).rows[0];const user=existing?.id??randomUUID();
  if(!existing)await tx.query('insert into app.users(id,name,site_id,subject) values($1,$2,$3,$4)',[user,values.name,values.site,values.subject]);
  await tx.query('insert into app.memberships(organization_id,user_id,role) values($1,$2,$3) on conflict(organization_id,user_id) do update set role=excluded.role,active=true',[org,user,values.role]);
  console.log(JSON.stringify({organization_id:org,user_id:user,wordpress_user_id:values.subject,role:values.role},null,2));
});}finally{await db.close();}
