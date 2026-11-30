import {randomBytes} from 'node:crypto';
import {readFile,appendFile} from 'node:fs/promises';
import {database,migrate} from '../apps/api/src/db.js';
import {seedRubrics} from './setup.js';
import {stagingOwnerUrl} from './staging-env.js';
if(process.env.DTS_STAGING_ONLY!=='true')throw new Error('Set DTS_STAGING_ONLY=true in .env.staging. Use a dedicated test project.');
for(const key of ['SUPABASE_URL','SUPABASE_SECRET_KEY'])if(!process.env[key])throw new Error('Missing staging setting: '+key);
const ownerUrl=new URL(stagingOwnerUrl());
if(ownerUrl.searchParams.get('sslmode')!=='verify-full')throw new Error('Use sslmode=verify-full for the staging database connection.');
const db=await database(ownerUrl.toString());
try{
  await migrate(db);await seedRubrics(db);
  const roles=(await db.query("select rolname from pg_roles where rolname in ('dts_api','dts_worker')")).rows;
  if(!roles.length){
    await db.transaction(async tx=>{await tx.query(await readFile('supabase/runtime-roles.sql','utf8'));});
    const settings:string[]=[];
    for(const [role,key]of [['dts_api','DATABASE_URL'],['dts_worker','WORKER_DATABASE_URL']]){
      const password=randomBytes(32).toString('hex');
      // Fixed role names and hex-only generated passwords, never external SQL text.
      await db.query(`alter role ${role} password '${password}'`);
      const url=new URL(ownerUrl);const owner=decodeURIComponent(ownerUrl.username),suffix=owner.includes('.')?owner.slice(owner.indexOf('.')):'';
      url.username=role+suffix;url.password=password;settings.push(key+'='+url.toString());
    }
    await appendFile('.env.staging','\n# Generated restricted runtime connections. Keep this file private.\n'+settings.join('\n')+'\n');
  }else if(roles.length!==2)throw new Error('Only one runtime role exists. Resolve role setup before proceeding.');
  await db.query(await readFile('supabase/storage.sql','utf8'));
  const bucket=(await db.query("select public,file_size_limit from storage.buckets where id='dts-private'")).rows[0];
  if(!bucket||bucket.public)throw new Error('Private storage configuration failed.');
  console.log('Staging migrations, rubrics, restricted roles, and private bucket are ready. No local records were copied. Run npm run staging:smoke next.');
}finally{await db.close();}
