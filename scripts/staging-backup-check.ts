import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {database,migrate} from '../apps/api/src/db.js';
import {store} from '../apps/api/src/storage.js';
import {hash} from '../apps/api/src/domain.js';
import {stagingOwnerUrl} from './staging-env.js';
if(process.env.DTS_STAGING_ONLY!=='true')throw new Error('Only run against staging.');
const state=JSON.parse(await readFile('.data/staging-smoke.json','utf8'));
const db=await database(stagingOwnerUrl()),remote=store();
const directory=path.resolve('.data/staging-backups',randomUUID());await mkdir(directory,{recursive:true});
const tables=['organizations','users','memberships','students','rubrics','classes','class_enrollments','scan_batches','scan_pages','submissions','jobs','results','audit_events'] as const;
const records:Record<string,any[]>={},objects:{key:string;file:string;sha256:string}[]=[];
try{
  // Capture rows consistently; this copies only the synthetic smoke-test organization.
  await db.transaction(async tx=>{
    await tx.query('set transaction isolation level repeatable read read only');
    for(const table of tables){
      const condition=table==='organizations'?'id=$1':table==='users'?'id=$1':table==='rubrics'?'true':'organization_id=$1';
      records[table]=(await tx.query(`select * from app.${table} where ${condition}`,table==='rubrics'?[]:[table==='users'?state.user_id:state.organization_id])).rows;
    }
  });
  if(records.jobs.some(j=>['queued','running','retry_wait'].includes(j.status)))throw new Error('Wait for the synthetic grading jobs to finish before backing up.');
  const keys=new Set<string>();for(const table of ['scan_batches','scan_pages','submissions'])for(const row of records[table])if(row.object_key)keys.add(row.object_key);
  for(const key of keys){const bytes=await remote.get(key),file='object-'+objects.length;await writeFile(path.join(directory,file),bytes);objects.push({key,file,sha256:hash(bytes)});}
  await writeFile(path.join(directory,'manifest.json'),JSON.stringify({scope:'synthetic staging organization only',organization_id:state.organization_id,records,objects},null,2));
}finally{await db.close();}
const manifest=JSON.parse(await readFile(path.join(directory,'manifest.json'),'utf8'));
const local=await database(undefined,path.join(directory,'restored-postgres')),localFiles=store(path.join(directory,'restored-files'));
async function insert(table:string,row:any){await local.query(`insert into app.${table} select * from json_populate_record(null::app.${table},$1::json)`,[JSON.stringify(row)]);}
try{
  await migrate(local);
  for(const table of tables){
    const rows=manifest.records[table] as any[];
    if(table==='results')rows.sort((a,b)=>a.version-b.version);
    for(const row of rows){
      const copy={...row};if(table==='submissions')copy.published_result_id=null;
      if(table==='scan_pages'&&copy.status==='submitted'){copy.status='ready';copy.submission_id=null;}
      await insert(table,copy);
    }
  }
  for(const row of manifest.records.submissions)if(row.published_result_id)await local.query('update app.submissions set published_result_id=$1 where id=$2',[row.published_result_id,row.id]);
  for(const row of manifest.records.scan_pages)if(row.submission_id)await local.query('update app.scan_pages set status=$1,submission_id=$2 where id=$3',[row.status,row.submission_id,row.id]);
  for(const object of manifest.objects){
    const bytes=await readFile(path.join(directory,object.file));assert.equal(hash(bytes),object.sha256);
    await localFiles.put(object.key,bytes,'application/pdf');assert.equal(hash(await localFiles.get(object.key)),object.sha256);
  }
  for(const table of tables)assert.equal((await local.query(`select count(*)::int as n from app.${table}`)).rows[0].n,manifest.records[table].length);
  assert.equal(manifest.records.results.length,4);
  console.log('PASS: synthetic database rows and '+manifest.objects.length+' private PDFs backed up and restored to a separate local database with foreign keys enforced.');
  console.log('Backup and restore evidence: '+path.relative(process.cwd(),directory));
}finally{await local.close();}
