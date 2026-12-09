import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {database} from '../apps/api/src/db.js';
import {store} from '../apps/api/src/storage.js';
import {encryptedBackup,verifyEncryptedBackup} from '../packages/operations/backup.js';
import {stagingOwnerUrl} from './staging-env.js';
import {hash} from '../apps/api/src/domain.js';
const command=process.argv[2],root=path.resolve(process.env.BACKUP_DIRECTORY??'.data/encrypted-backups');
if(command==='restore-check'){
 const file=process.argv[3];if(!file)throw new Error('Supply the encrypted backup path. Restores only to a new local directory.');
 console.log(JSON.stringify(await verifyEncryptedBackup(file,process.env.BACKUP_KEY??'',path.resolve('.data/recovery-checks'))));
}else{
 const url=process.env.OPERATIONS_DATABASE_URL??(process.env.DTS_STAGING_ONLY==='true'?stagingOwnerUrl():undefined);if(!url)throw new Error('Set a dedicated OPERATIONS_DATABASE_URL; do not use runtime credentials.');
 const db=await database(url);
 try{
  if(command==='backup'){
   const result=await encryptedBackup(db,store(),process.env.BACKUP_KEY??'',root,process.env.SUPABASE_BUCKET??'dts-private');
   await mkdir('.data',{recursive:true});await writeFile('.data/last-backup.json',JSON.stringify({...result,completed_at:new Date().toISOString()},null,2));console.log(JSON.stringify(result));
  }else if(command==='health'){
   const jobs=(await db.query(`select count(*) filter(where status='failed')::int as failed,
    count(*) filter(where status='running' and lease_until<now())::int as expired_leases,
    count(*) filter(where status in ('queued','retry_wait') and created_at<now()-interval '15 minutes')::int as overdue from app.jobs`)).rows[0];
   const scans=(await db.query(`select count(*) filter(where status='failed')::int as failed,count(*) filter(where status='analyzing' and lease_until<now())::int as expired_leases from app.scan_batches`)).rows[0];
   let backup='missing';try{const last=JSON.parse(await readFile('.data/last-backup.json','utf8'));backup=Date.now()-new Date(last.completed_at).getTime()<36*3600000?'recent':'stale';}catch{}
   const ok=Object.values(jobs).every(n=>n===0)&&Object.values(scans).every(n=>n===0)&&backup==='recent';console.log(JSON.stringify({ok,jobs,scans,local_backup:backup}));if(!ok)process.exitCode=1;
  }else if(command==='audit-storage'){
   const refs=(await db.query(`select object_key,sha256 from app.submissions where object_key is not null union select object_key,sha256 from app.scan_batches union select object_key,sha256 from app.scan_pages`)).rows;
   const objects=(await db.query('select name,created_at from storage.objects where bucket_id=$1',[process.env.SUPABASE_BUCKET??'dts-private'])).rows;
   const expected=new Map<string,string>(refs.map(r=>[r.object_key,r.sha256])),present=new Set(objects.map(r=>r.name)),remote=store();
   const missing:string[]=[],bad_hash:string[]=[];
   for(const [key,digest]of expected){if(!present.has(key)){missing.push(key);continue;}if(hash(await remote.get(key))!==digest)bad_hash.push(key);}
   const orphan_candidates=objects.filter(r=>!expected.has(r.name)&&Date.now()-new Date(r.created_at).getTime()>86400000).map(r=>r.name);
   await mkdir('.data',{recursive:true});await writeFile('.data/storage-audit.json',JSON.stringify({checked_at:new Date().toISOString(),missing,bad_hash,orphan_candidates},null,2));
   console.log(JSON.stringify({referenced_files:expected.size,missing:missing.length,bad_hash:bad_hash.length,old_unreferenced_files:orphan_candidates.length,deleted:0}));if(missing.length||bad_hash.length)process.exitCode=1;
  }else if(command==='cleanup-rate-limits'){
   await db.query("delete from app.request_limits where window_start<now()-interval '1 day'");console.log('Expired request counters removed. Student records and files were not deleted.');
  }else throw new Error('Commands: backup, restore-check FILE, health, audit-storage, cleanup-rate-limits');
 }finally{await db.close();}
}
