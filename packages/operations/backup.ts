import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,appendFile,rename,stat,open} from 'node:fs/promises';
import {createGzip,createGunzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {PassThrough} from 'node:stream';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import path from 'node:path';
import {database,migrate,type DB} from '../../apps/api/src/db.js';
import {store,type Store} from '../../apps/api/src/storage.js';
import {hash} from '../../apps/api/src/domain.js';
const header=Buffer.from('DTSBACKUP1');
export const backupTables=['organizations','users','memberships','students','rubrics','classes','class_enrollments','form_versions','scan_batches','scan_pages','submissions','jobs','results','form_recipients','import_batches','audit_events'] as const;
function keyBytes(key:string){if(!/^[a-fA-F0-9]{64}$/.test(key))throw new Error('BACKUP_KEY must contain 64 hex characters. Keep the key separately from backups.');return Buffer.from(key,'hex');}
export async function encryptedBackup(db:DB,files:Store,key:string,directory:string,bucket='dts-private',objectKeys?:string[]){
 const secret=keyBytes(key);await mkdir(directory,{recursive:true});const id=randomUUID(),partial=path.resolve(directory,id+'.partial'),destination=path.resolve(directory,id+'.dtsbackup');
 const iv=randomBytes(12),output=createWriteStream(partial,{flags:'wx'});output.write(Buffer.concat([header,iv]));
 const gzip=createGzip(),cipher=createCipheriv('aes-256-gcm',secret,iv),finished=pipeline(gzip,cipher,output);finished.catch(()=>{});
 const line=async(record:unknown)=>{if(!gzip.write(JSON.stringify(record)+'\n'))await once(gzip,'drain');};
 const counts:Record<string,number>={};let objects=0;
 try{
  await line({kind:'meta',format:1,created_at:new Date().toISOString(),bucket});
  await db.transaction(async tx=>{
   await tx.query('set transaction isolation level repeatable read read only');
   for(const table of backupTables){const rows=(await tx.query(`select * from app.${table} limit 100001`)).rows;if(rows.length>100000)throw new Error('Backup row limit exceeded; use native database exports for this data volume.');counts[table]=rows.length;
    if(table==='results')rows.sort((a,b)=>a.version-b.version);for(const row of rows)await line({kind:'row',table,row});
   }
   const keys=objectKeys??(await tx.query('select name from storage.objects where bucket_id=$1 limit 100001',[bucket])).rows.map(r=>r.name);
   if(keys.length>100000)throw new Error('Backup object limit exceeded.');
   for(const key of keys){const bytes=await files.get(key);if(bytes.length>20*1024*1024)throw new Error('Object exceeds supported 20 MB backup limit.');await line({kind:'object',key,sha256:hash(bytes),data:bytes.toString('base64')});objects++;}
  });
  await line({kind:'complete',counts,objects});gzip.end();await finished;await appendFile(partial,cipher.getAuthTag());await rename(partial,destination);return {file:destination,counts,objects};
 }catch(error){gzip.destroy();await finished.catch(()=>{});throw error;}
}
export async function verifyEncryptedBackup(file:string,key:string,restoreRoot:string){
 const secret=keyBytes(key),size=(await stat(file)).size,h=await open(file,'r');const prefix=Buffer.alloc(header.length+12),tag=Buffer.alloc(16);
 try{await h.read(prefix,0,prefix.length,0);await h.read(tag,0,16,size-16);}finally{await h.close();}
 if(!prefix.subarray(0,header.length).equals(header))throw new Error('Invalid backup format.');
 // Authenticate the complete archive before parsing it or writing restored records.
 const authenticate=createDecipheriv('aes-256-gcm',secret,prefix.subarray(header.length));authenticate.setAuthTag(tag);
 await pipeline(createReadStream(file,{start:prefix.length,end:size-17}),authenticate,new PassThrough().on('data',()=>{}));
 const root=path.resolve(restoreRoot,'restore-'+randomUUID());await mkdir(root,{recursive:true});const db=await database(undefined,path.join(root,'postgres')),files=store(path.join(root,'files'));
 const decipher=createDecipheriv('aes-256-gcm',secret,prefix.subarray(header.length));decipher.setAuthTag(tag);
 const text=new PassThrough(),flow=pipeline(createReadStream(file,{start:prefix.length,end:size-17}),decipher,createGunzip(),text);flow.catch(()=>{});
 const pointers:any[]=[],pages:any[]=[];let complete:any=null,objects=0;
 try{
  await migrate(db);
  for await(const line of createInterface({input:text,crlfDelay:Infinity})){
   const record=JSON.parse(line);
   if(record.kind==='row'){
    if(!backupTables.includes(record.table))throw new Error('Unknown backup table.');const row={...record.row};
    if(record.table==='submissions'&&row.published_result_id){pointers.push({id:row.id,result:row.published_result_id});row.published_result_id=null;}
    if(record.table==='scan_pages'&&row.submission_id){pages.push({id:row.id,status:row.status,submission:row.submission_id});row.status='ready';row.submission_id=null;}
    await db.query(`insert into app.${record.table} select * from json_populate_record(null::app.${record.table},$1::json)`,[JSON.stringify(row)]);
   }else if(record.kind==='object'){
    const bytes=Buffer.from(record.data,'base64');if(hash(bytes)!==record.sha256)throw new Error('Backup object checksum mismatch');await files.put(record.key,bytes,'application/octet-stream');if(hash(await files.get(record.key))!==record.sha256)throw new Error('Restored checksum mismatch');objects++;
   }else if(record.kind==='complete')complete=record;
  }await flow;
  if(!complete||complete.objects!==objects)throw new Error('Incomplete backup.');
  for(const p of pointers)await db.query('update app.submissions set published_result_id=$1 where id=$2',[p.result,p.id]);
  for(const p of pages)await db.query('update app.scan_pages set submission_id=$1,status=$2 where id=$3',[p.submission,p.status,p.id]);
  for(const table of backupTables)if((await db.query(`select count(*)::int as n from app.${table}`)).rows[0].n!==complete.counts[table])throw new Error('Restored row count mismatch: '+table);
  return {directory:root,objects,counts:complete.counts};
 }finally{await db.close();}
}
