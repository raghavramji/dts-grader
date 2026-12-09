import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {database,migrate,splitSql,type DB} from '../apps/api/src/db.js';
import {createApp} from '../apps/api/src/app.js';
import {demoOrg,demoUser,signature} from '../apps/api/src/auth.js';
import {seedDemo} from '../scripts/setup.js';
import {runJob,ModelError} from '../apps/api/src/worker.js';
import {parseCsv} from '../apps/api/src/imports.js';
import {scoreMcq} from '../packages/grading/pipeline.js';
import {rubrics} from '../packages/grading/rubrics.js';
import {csvCell,hash} from '../apps/api/src/domain.js';
import {readFile} from 'node:fs/promises';
import type {Store} from '../apps/api/src/storage.js';
import {IncomingMessage,ServerResponse} from 'node:http';
import {Duplex} from 'node:stream';
import {PDFDocument} from 'pdf-lib';
import {runScanBatch,parseScan} from '../apps/api/src/scans.js';
import {matchIdentity} from '../packages/grading/identity.js';
import {encryptedBackup,verifyEncryptedBackup} from '../packages/operations/backup.js';
import {validateUpload} from '../apps/api/src/upload-validation.js';
let db:DB,base:string,secureBase:string,server:any,secureServer:any,otherOrg:string,otherStudent:string,student:string;
const secret='unit-test-secret-at-least-thirty-two-characters',files=new Map<string,Buffer>();
const storage:Store={async put(k,b){if(files.has(k))throw new Error('duplicate');files.set(k,b);},async get(k){const b=files.get(k);if(!b)throw new Error('missing file');return b;},async remove(k){files.delete(k);}};
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1sAAAAASUVORK5CYII=';
// Exercise the actual Express middleware through Node HTTP request/response streams.
// No listening socket is needed, so this also runs in sandboxed CI environments.
async function fetch(input:string,init:{method?:string;headers?:Record<string,string>;body?:string}={}):Promise<Response>{
  const url=new URL(input),chunks:Buffer[]=[];
  const socket=new Duplex({read(){},write(chunk,_encoding,callback){chunks.push(Buffer.from(chunk));callback();}});
  const req=new IncomingMessage(socket as any);req.method=init.method??'GET';req.url=url.pathname+url.search;
  req.headers=Object.fromEntries(Object.entries(init.headers??{}).map(([key,value])=>[key.toLowerCase(),value]));
  if(init.body!==undefined)req.headers['content-length']=String(Buffer.byteLength(init.body));
  const res=new ServerResponse(req);res.assignSocket(socket as any);
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('HTTP middleware timed out: '+req.method+' '+req.url)),8000);
    res.end=((chunk?:any)=>{clearTimeout(timeout);resolve(new Response(chunk??'',{status:res.statusCode}));socket.destroy();return res;}) as typeof res.end;
    res.on('error',reject);(url.hostname==='secure.test'?secureServer:server)(req,res);
    if(init.body!==undefined)req.push(Buffer.from(init.body));req.push(null);
  });
}
async function request(target:string,body?:unknown,headers:Record<string,string>={}){
  const response=await fetch(base+target,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,data:await response.json() as any};
}
function signed(target:string,body?:unknown,subject='2',organization=demoOrg){const timestamp=String(Math.floor(Date.now()/1000)),nonce=randomUUID(),raw=body===undefined?'':JSON.stringify(body);return {'Content-Type':'application/json','x-dts-site':'unit-site','x-dts-time':timestamp,'x-dts-nonce':nonce,'x-dts-user':subject,'x-dts-org':organization,'x-dts-signature':signature(secret,body===undefined?'GET':'POST',target,timestamp,nonce,subject,organization,raw)};}
async function secure(target:string,body?:unknown,subject='2',organization=demoOrg){return fetch(secureBase+target,{method:body===undefined?'GET':'POST',headers:signed(target,body,subject,organization),body:body===undefined?undefined:JSON.stringify(body)});}
before(async()=>{
  db=await database();await migrate(db);await seedDemo(db);
  student=(await db.query('select id from app.students where organization_id=$1 order by code limit 1',[demoOrg])).rows[0].id;
  otherOrg=randomUUID();otherStudent=randomUUID();await db.query('insert into app.organizations(id,name) values($1,$2)',[otherOrg,'Other organization']);
  await db.query('insert into app.students(id,organization_id,code,name) values($1,$2,$3,$4)',[otherStudent,otherOrg,'OTHER-1','Hidden student']);
  for(const [subject,org,role]of [['2',demoOrg,'admin'],['3',demoOrg,'viewer'],['4',otherOrg,'admin']]){
    const id=randomUUID();await db.query('insert into app.users(id,name,site_id,subject) values($1,$2,$3,$4)',[id,'Staff '+subject,'unit-site',subject]);await db.query('insert into app.memberships(organization_id,user_id,role) values($1,$2,$3)',[org,id,role]);
  }
  server=createApp(db,storage,{demo:true,rateLimits:{read:10000,write:10000},siteId:'',secret:''});base='http://local.test';
  secureServer=createApp(db,storage,{demo:false,rateLimits:{read:10000,write:10000},siteId:'unit-site',secret});secureBase='http://secure.test';
});
after(async()=>{await db.close();});
test('roster generates stable IDs and never merges duplicate names',async()=>{
  const a=await request('/v1/students',{name:'Alex Smith'}),b=await request('/v1/students',{name:'Alex Smith'});assert.equal(a.status,201);assert.notEqual(a.data.id,b.data.id);assert.notEqual(a.data.code,b.data.code);
  const roster=await request('/v1/students');assert.ok(!roster.data.items.some((s:any)=>s.id===otherStudent));
});
test('uploads are idempotent and cannot attach another organization student',async()=>{
  const payload={student_id:student,module_code:'G1',file:{name:'sample.png',data:png}},key=randomUUID();
  const first=await request('/v1/submissions',payload,{'Idempotency-Key':key}),second=await request('/v1/submissions',payload,{'Idempotency-Key':key});assert.equal(first.status,202);assert.equal(second.data.id,first.data.id);
  assert.equal((await request('/v1/submissions',{...payload,module_code:'G2'},{'Idempotency-Key':key})).status,409);
  assert.equal((await request('/v1/submissions',{...payload,student_id:otherStudent},{'Idempotency-Key':randomUUID()})).status,404);
  assert.equal((await db.query('select count(*)::int as n from app.jobs where submission_id=$1',[first.data.id])).rows[0].n,1);
});
test('worker creates full draft, corrections preserve publication and earlier evidence',async()=>{
  const created=await request('/v1/submissions',{student_id:student,module_code:'G1',file:{name:'review.png',data:png}},{'Idempotency-Key':randomUUID()});
  while(await runJob(db,storage,true)){}
  let detail=(await request('/v1/submissions/'+created.data.id)).data;const original=detail.results[0];assert.equal(original.source,'demo');assert.equal(original.questions.length,4);assert.equal(detail.published_result_id,null);
  assert.equal((await request('/v1/submissions/'+detail.id+'/publish',{result_id:original.id,expected_published_id:null})).status,200);
  const scores={mcq_score:3,mcq_max:3,frq_score:3,frq_max:3,feedback:'Reviewer correction'};
  assert.equal((await request('/v1/submissions/'+detail.id+'/revise',{expected_result_id:original.id,reason:'Checked against the worksheet',scores})).status,201);
  detail=(await request('/v1/submissions/'+detail.id)).data;assert.equal(detail.results.length,2);assert.equal(detail.published_result_id,original.id);assert.equal(detail.results[1].questions.length,4);
  assert.equal((await request('/v1/submissions/'+detail.id+'/revise',{expected_result_id:original.id,reason:'Stale correction',scores})).status,409);
  assert.equal(await runJob(db,storage,true),false);
  await assert.rejects(db.query('update app.results set feedback=$1 where id=$2',['changed',original.id]),/immutable/);
});
test('historical import validates totals, keeps unresolved identities, and prevents repeat commit',async()=>{
  const good={studentName:'Unmapped Person',rubricKey:'G1',mcqScore:2,mcqMax:3,frqScore:1,frqMax:3,totalScore:3,totalMax:6,date:'2026-07-01T12:00:00Z',feedback:'Historical feedback'};
  const preview=await request('/v1/imports/preview',{format:'json',records:[good,{...good,totalScore:99}]});assert.equal(preview.data.rows[0].errors.length,0);assert.ok(preview.data.rows[1].errors.length);
  const committed=await request('/v1/imports/'+preview.data.id+'/commit',{mappings:[{row:1,student_id:null}]});assert.equal(committed.data.count,1);
  const again=await request('/v1/imports/'+preview.data.id+'/commit',{mappings:[{row:1,student_id:null}]});assert.equal(again.data.duplicate,true);
  const row=(await request('/v1/gradebook?status=unresolved')).data.items.find((r:any)=>r.student_name==='Unmapped Person');assert.ok(row);
  const detail=(await request('/v1/submissions/'+row.id)).data;assert.equal(detail.results[0].detail_level,'summary_only');assert.equal(detail.results[0].rubric_id,null);assert.equal(detail.has_file,false);
  assert.equal((await request('/v1/submissions/'+row.id+'/publish',{result_id:detail.results[0].id,expected_published_id:null})).status,422);
  await request('/v1/submissions/'+row.id+'/student',{student_id:student});
});
test('retry resumes the extraction checkpoint without paying for extraction twice',async()=>{
  const created=await request('/v1/submissions',{student_id:student,module_code:'G1',file:{name:'retry.png',data:png}},{'Idempotency-Key':randomUUID()});
  await db.query('update app.jobs set simulated=false where submission_id=$1',[created.data.id]);
  const marks={A:false,B:false,C:true,D:false,E:false};let calls=0;
  const model=async()=>{
    calls++;if(calls===2)throw new ModelError('provider_429',true);
    return {data:calls===1?{mcq:{'1':marks,'2':marks,'3':marks},frq:'Example answer'}:{score:2,feedback:'Checked'},raw:{model:'unit-test-model'},request_id:'test-request'};
  };
  await runJob(db,storage,false,model);
  let job=(await db.query('select * from app.jobs where submission_id=$1',[created.data.id])).rows[0];assert.equal(job.status,'retry_wait');assert.ok(job.checkpoint);
  await db.query('update app.jobs set next_attempt_at=now() where id=$1',[job.id]);await runJob(db,storage,false,model);
  job=(await db.query('select * from app.jobs where id=$1',[job.id])).rows[0];assert.equal(job.status,'succeeded');assert.equal(calls,3);
});
test('a stale worker cannot finalize after its lease is replaced',async()=>{
  const created=await request('/v1/submissions',{student_id:student,module_code:'G2',file:{name:'lease.png',data:png}},{'Idempotency-Key':randomUUID()});
  await db.query('update app.jobs set simulated=false where submission_id=$1',[created.data.id]);
  const marks={A:false,B:true,C:false,D:false,E:false};let calls=0;
  const model=async()=>{
    calls++;if(calls===2)await db.query("update app.jobs set lease_token=$1,lease_until=now()+interval '180 seconds' where submission_id=$2",[randomUUID(),created.data.id]);
    return {data:calls===1?{mcq:{'1':marks,'2':marks,'3':marks},frq:'Example answer'}:{score:1,feedback:'Checked'},raw:{model:'unit-test-model'},request_id:'test-request'};
  };
  await runJob(db,storage,false,model);assert.equal((await db.query('select id from app.results where submission_id=$1',[created.data.id])).rows.length,0);
  await db.query("update app.jobs set simulated=true,lease_until=now()-interval '1 second' where submission_id=$1",[created.data.id]);await runJob(db,storage,true);
  assert.equal((await db.query('select id from app.results where submission_id=$1',[created.data.id])).rows.length,1);
});
test('CSV supports escaped quotes, commas, and multiline feedback and neutralizes formulas',()=>{
  const result=parseCsv('Student,Feedback\r\n"Smith, Alex","He said ""good""\nand continued"\r\n');assert.equal(result[0].Student,'Smith, Alex');assert.equal(result[0].Feedback,'He said "good"\nand continued');
  assert.throws(()=>parseCsv('a,b\n"unfinished,b'));assert.throws(()=>parseCsv('a,b\n1,2,3'));assert.equal(csvCell(' =HYPERLINK("x")'),'"\' =HYPERLINK(""x"")"');
});
test('blank and multiple MCQ marks are explicit and not guessed',()=>{
  const none={A:false,B:false,C:false,D:false,E:false};const results=scoreMcq({mcq:{'1':none,'2':{...none,A:true,B:true},'3':{...none,B:true}},frq:''},rubrics.G1);assert.equal(results[0].state,'blank');assert.equal(results[1].state,'multiple');assert.equal(results[0].earned,0);assert.equal(results[1].earned,0);
});
async function classPdf(count=3){
  const document=await PDFDocument.create();
  for(let i=0;i<count;i++){const page=document.addPage([612+i,792]);page.drawText('Synthetic worksheet '+(i+1),{x:40,y:740});page.drawText('Name: Student '+(i+1),{x:40,y:700});}
  return Buffer.from(await document.save());
}
test('class PDF groups interleaved student pages in scan order and confirms once',async()=>{
  const bytes=await classPdf(4),payload={module_code:'G1',file:{name:'class-scan.pdf',data:bytes.toString('base64')}},key=randomUUID();
  const created=await request('/v1/scan-batches',payload,{'Idempotency-Key':key});assert.equal(created.status,202);
  assert.equal((await request('/v1/scan-batches',payload,{'Idempotency-Key':key})).data.id,created.data.id);
  assert.equal((await request('/v1/scan-batches',{...payload,module_code:'G2'},{'Idempotency-Key':key})).status,409);
  await runScanBatch(db,storage);
  let detail=(await request('/v1/scan-batches/'+created.data.id)).data;assert.equal(detail.status,'review');assert.equal(detail.pages.length,4);assert.equal(detail.simulated,true);
  for(const page of detail.pages){const download=await request('/v1/scan-batches/'+detail.id+'/pages/'+page.id),pdf=await PDFDocument.load(Buffer.from(download.data.data,'base64'));assert.equal(pdf.getPageCount(),1);assert.equal(pdf.getPage(0).getWidth(),611+page.page_number);assert.equal(page.match_kind,'simulated');}
  const roster=(await request('/v1/students')).data.items;
  const confirmed={expected_revision:detail.revision,pages:detail.pages.map((p:any,i:number)=>({page_id:p.id,student_id:i===3?null:roster[i===1?1:0].id,skip_reason:i===3?'Blank reverse-side scan':undefined})).reverse()};
  assert.equal((await request('/v1/scan-batches/'+detail.id+'/confirm',{...confirmed,pages:confirmed.pages.slice(0,2)})).status,422);
  assert.equal((await request('/v1/scan-batches/'+detail.id+'/confirm',{...confirmed,expected_revision:detail.revision-1})).status,409);
  assert.equal((await request('/v1/scan-batches/'+detail.id+'/confirm',{...confirmed,pages:confirmed.pages.map((p:any)=>p.student_id?p:{...p,skip_reason:''})})).status,422);
  assert.equal((await request('/v1/scan-batches/'+detail.id+'/confirm',{...confirmed,pages:confirmed.pages.map((p:any,i:number)=>i===0?{...p,student_id:otherStudent}:p)})).status,404);
  const commit=await request('/v1/scan-batches/'+detail.id+'/confirm',confirmed);assert.equal(commit.status,200);assert.equal(commit.data.submitted,2);assert.equal(commit.data.assigned_pages,3);assert.equal(commit.data.skipped,1);
  assert.equal((await request('/v1/scan-batches/'+detail.id+'/confirm',confirmed)).data.already_committed,true);
  detail=(await request('/v1/scan-batches/'+detail.id)).data;assert.equal(detail.status,'committed');assert.equal(detail.pages.filter((p:any)=>p.submission_id).length,3);assert.equal(detail.worksheets.length,2);
  assert.equal(detail.pages[0].submission_id,detail.pages[2].submission_id);assert.notEqual(detail.pages[0].submission_id,detail.pages[1].submission_id);
  const combined=detail.worksheets.find((w:any)=>w.submission_id===detail.pages[0].submission_id);assert.deepEqual(combined.page_numbers,[1,3]);
  const download=(await request('/v1/submissions/'+combined.submission_id+'/file')).data,merged=await PDFDocument.load(Buffer.from(download.data,'base64'));
  assert.equal(merged.getPageCount(),2);assert.deepEqual(merged.getPages().map(p=>p.getWidth()),[612,614]);
  assert.equal((await db.query('select sha256 from app.submissions where id=$1',[combined.submission_id])).rows[0].sha256,hash(Buffer.from(download.data,'base64')));
  assert.equal((await db.query('select count(*)::int as n from app.jobs j join app.submissions s on s.id=j.submission_id where s.scan_batch_id=$1',[detail.id])).rows[0].n,2);
  while(await runJob(db,storage,true)){}
  for(const worksheet of detail.worksheets){const child=(await request('/v1/submissions/'+worksheet.submission_id)).data;assert.equal(child.results.length,1);assert.equal(child.results[0].source,'demo');assert.equal(child.scan_batch_id,detail.id);assert.deepEqual(child.scan_pages,worksheet.page_numbers);}
  assert.equal((await secure('/v1/scan-batches/'+detail.id,undefined,'4',otherOrg)).status,404);
  assert.equal((await secure('/v1/scan-batches/'+detail.id+'/pages/'+detail.pages[0].id,undefined,'4',otherOrg)).status,404);
});
test('failed grouped PDF storage leaves review intact and removes prepared files',async()=>{
  const bytes=await classPdf(2),created=await request('/v1/scan-batches',{module_code:'G1',file:{name:'storage-retry.pdf',data:bytes.toString('base64')}},{'Idempotency-Key':randomUUID()});
  await runScanBatch(db,storage);const detail=(await request('/v1/scan-batches/'+created.data.id)).data,roster=(await request('/v1/students')).data.items;
  const input={expected_revision:detail.revision,pages:detail.pages.map((p:any,i:number)=>({page_id:p.id,student_id:roster[i].id}))};
  const baseline=files.size,put=storage.put;let writes=0;
  storage.put=async(k,b,m)=>{if(++writes===2)throw new Error('Synthetic storage interruption');await put(k,b,m);};
  try{assert.equal((await request('/v1/scan-batches/'+detail.id+'/confirm',input)).status,500);}finally{storage.put=put;}
  assert.equal(files.size,baseline);assert.equal((await request('/v1/scan-batches/'+detail.id)).data.status,'review');
  assert.equal((await db.query('select id from app.submissions where scan_batch_id=$1',[detail.id])).rows.length,0);
  const retry=await request('/v1/scan-batches/'+detail.id+'/confirm',input);assert.equal(retry.status,200);assert.equal(retry.data.submitted,2);
  while(await runJob(db,storage,true)){}
});
test('live recognition checkpoints successful pages and leaves uncertain names unresolved',async()=>{
  const bytes=await classPdf(2),created=await request('/v1/scan-batches',{module_code:'G2',file:{name:'live-adapter-test.pdf',data:bytes.toString('base64')}},{'Idempotency-Key':randomUUID()});
  await db.query('update app.scan_batches set simulated=false where id=$1',[created.data.id]);
  const known=(await db.query('select name from app.students where id=$1',[student])).rows[0].name;let calls=0;
  const model=async()=>{calls++;if(calls===2)throw new ModelError('provider_429',true);return {data:{name:calls===1?known:null,student_code:null,legibility:calls===1?'clear':'missing',note:'Fixture observation'},raw:{model:'unit-test'},request_id:'recognition-test'};};
  await runScanBatch(db,storage,model);let detail=(await request('/v1/scan-batches/'+created.data.id)).data;assert.equal(detail.status,'queued');assert.equal(detail.pages.filter((p:any)=>p.status==='ready').length,1);
  await db.query('update app.scan_batches set next_attempt_at=now() where id=$1',[created.data.id]);await runScanBatch(db,storage,model);
  detail=(await request('/v1/scan-batches/'+created.data.id)).data;assert.equal(detail.status,'review');assert.equal(calls,3);assert.equal(detail.pages[0].suggested_student_id,student);assert.equal(detail.pages[1].suggested_student_id,null);assert.equal(detail.pages[1].match_kind,'unmatched');
});
test('identity matching does not guess duplicate, misspelled, uncertain, or missing names',()=>{
  const roster=[{id:'a',name:'Zoë Martin',code:'DTS-A'},{id:'b',name:'Alex Smith',code:'DTS-B'},{id:'c',name:'Alex Smith',code:'DTS-C'}];
  const identity={name:'Zoe Martin',student_code:null,legibility:'clear' as const,note:''};
  assert.equal(matchIdentity(identity,roster).suggested,'a');
  assert.equal(matchIdentity({...identity,name:'Alex Smith'},roster).kind,'ambiguous');
  assert.equal(matchIdentity({...identity,name:'Zoe Marten'},roster).suggested,null);
  assert.equal(matchIdentity({...identity,legibility:'uncertain'},roster).suggested,null);
  assert.equal(matchIdentity({...identity,name:null,legibility:'missing'},roster).kind,'unmatched');
});
test('class PDF validation rejects non-PDF data, corrupt PDFs, and excessive page counts',async()=>{
  await assert.rejects(parseScan(Buffer.from('not a PDF')),/PDF/);
  await assert.rejects(parseScan(Buffer.from('%PDF-1.7 broken')),/damaged/);
  await assert.rejects(parseScan(await classPdf(101)),/1–100/);
});
test('signed requests reject forgery, replay, revoked memberships and unauthorized roles',async()=>{
  const headers=signed('/v1/me');assert.equal((await fetch(secureBase+'/v1/me',{headers})).status,200);assert.equal((await fetch(secureBase+'/v1/me',{headers})).status,401);
  assert.equal((await fetch(secureBase+'/v1/me',{headers:{...signed('/v1/me'),'x-dts-signature':'0'.repeat(64)}})).status,401);
  assert.equal((await secure('/v1/export',undefined,'3')).status,403);assert.equal((await secure('/v1/students',{name:'Denied'},'3')).status,403);
  assert.equal((await secure('/v1/me',undefined,'4',demoOrg)).status,403);
  const privateId=(await db.query('select id from app.submissions where organization_id=$1 limit 1',[demoOrg])).rows[0].id;
  assert.equal((await secure('/v1/submissions/'+privateId,undefined,'4',otherOrg)).status,404);
  await db.query("update app.memberships set active=false where user_id=(select id from app.users where site_id='unit-site' and subject='3')");assert.equal((await secure('/v1/me',undefined,'3')).status,403);
});
test('runtime RLS blocks missing or mismatched organization context',async()=>{
  for(const statement of splitSql(await readFile('supabase/runtime-roles.sql','utf8')))await db.query(statement);
  const none=await db.transaction(async tx=>{await tx.query('set local role dts_api');return tx.query('select * from app.students');});assert.equal(none.rows.length,0);
  const wrong=await db.transaction(async tx=>{await tx.query('set local role dts_api');await tx.query("select set_config('app.user_id',$1,true),set_config('app.organization_id',$2,true)",[demoUser,otherOrg]);return tx.query('select * from app.students');});assert.equal(wrong.rows.length,0);
  const right=await db.transaction(async tx=>{await tx.query('set local role dts_api');await tx.query("select set_config('app.user_id',$1,true),set_config('app.organization_id',$2,true)",[demoUser,demoOrg]);return tx.query('select * from app.students');});assert.ok(right.rows.length>0);
  const noScanContext=await db.transaction(async tx=>{await tx.query('set local role dts_api');return tx.query('select * from app.scan_batches');});assert.equal(noScanContext.rows.length,0);
  const workerRoster=await db.transaction(async tx=>{await tx.query('set local role dts_worker');return tx.query('select name from app.students where organization_id=$1',[demoOrg]);});assert.ok(workerRoster.rows.length>0);
});
test('restricted API and worker roles save a complete class and retrieve every student result',async()=>{
  const roleDB=(role:string):DB=>({embedded:db.embedded,close:async()=>{},
    query:(q,v)=>db.transaction(async tx=>{await tx.query('set local role '+role);return tx.query(q,v);}),
    transaction:fn=>db.transaction(async tx=>{await tx.query('set local role '+role);return fn(tx);})});
  const apiDB=roleDB('dts_api'),workerDB=roleDB('dts_worker'),originalServer=server;
  server=createApp(apiDB,storage,{demo:true,rateLimits:{read:10000,write:10000},siteId:'',secret:''});
  try{
    const bytes=await classPdf(7),created=await request('/v1/scan-batches',{module_code:'G1',file:{name:'restricted-class.pdf',data:bytes.toString('base64')}},{'Idempotency-Key':randomUUID()});
    assert.equal(created.status,202);await runScanBatch(workerDB,storage,undefined,true);
    let batch=(await request('/v1/scan-batches/'+created.data.id)).data;assert.equal(batch.status,'review');
    const roster=(await request('/v1/students')).data.items,assignments=[0,1,0,2,3,1,3];
    const confirmation=await request('/v1/scan-batches/'+batch.id+'/confirm',{expected_revision:batch.revision,pages:batch.pages.map((p:any,i:number)=>({page_id:p.id,student_id:roster[assignments[i]].id}))});
    assert.equal(confirmation.status,200);assert.equal(confirmation.data.submitted,4);assert.equal(confirmation.data.assigned_pages,7);
    while(await runJob(workerDB,storage,true)){}
    batch=(await request('/v1/scan-batches/'+batch.id)).data;assert.equal(batch.worksheets.length,4);
    for(const worksheet of batch.worksheets){
      const response=await request('/v1/submissions/'+worksheet.submission_id);assert.equal(response.status,200);
      assert.equal(response.data.results.length,1);assert.equal(response.data.published_result_id,null);
      assert.deepEqual(response.data.scan_pages,worksheet.page_numbers);
      const download=await request('/v1/submissions/'+worksheet.submission_id+'/file');assert.equal(download.status,200);
      assert.equal((await PDFDocument.load(Buffer.from(download.data.data,'base64'))).getPageCount(),worksheet.page_numbers.length);
    }
    const saved=(await db.query('select count(*)::int as n from app.results r join app.submissions s on s.id=r.submission_id and s.organization_id=r.organization_id where s.scan_batch_id=$1',[batch.id])).rows[0];
    assert.equal(saved.n,4);
    assert.equal((await secure('/v1/scan-batches/'+batch.id,undefined,'4',otherOrg)).status,404);
  }finally{server=originalServer;}
});
test('class enrollment, scoped grading, reports, publication, and former students work with restricted roles',async()=>{
  const roleDB=(role:string):DB=>({embedded:db.embedded,close:async()=>{},query:(q,v)=>db.transaction(async tx=>{await tx.query('set local role '+role);return tx.query(q,v);}),transaction:fn=>db.transaction(async tx=>{await tx.query('set local role '+role);return fn(tx);})});
  const original=server;server=createApp(roleDB('dts_api'),storage,{demo:true,rateLimits:{read:10000,write:10000},siteId:'',secret:''});
  try{
    const created=await request('/v1/classes',{name:'Class A',term:'Fall 2026'});assert.equal(created.status,200);const id=created.data.id;
    const roster=(await request('/v1/students')).data.items;
    assert.equal((await request('/v1/classes/'+id+'/enrollments',{expected_revision:0,changes:[{student_id:roster[0].id,active:true},{student_id:otherStudent,active:true}]})).status,404);
    assert.equal((await request('/v1/classes/'+id)).data.enrollments.length,0);
    assert.equal((await request('/v1/classes/'+id+'/enrollments',{expected_revision:0,changes:roster.slice(0,3).map((s:any)=>({student_id:s.id,active:true}))})).status,200);
    assert.equal((await request('/v1/classes/'+id+'/enrollments',{expected_revision:0,changes:[{student_id:roster[3].id,active:true}]})).status,409);
    assert.equal((await request('/v1/students?class_id='+id)).data.items.length,3);
    const bytes=await classPdf(3),scan=await request('/v1/scan-batches',{class_id:id,module_code:'G1',file:{name:'class-enrollment.pdf',data:bytes.toString('base64')}},{'Idempotency-Key':randomUUID()});assert.equal(scan.status,202);
    const worker=roleDB('dts_worker');await runScanBatch(worker,storage,undefined,true);
    const batch=(await request('/v1/scan-batches/'+scan.data.id)).data;assert.equal(batch.status,'review');
    const confirmation={expected_revision:batch.revision,pages:batch.pages.map((p:any,i:number)=>({page_id:p.id,student_id:roster[i===1?1:0].id}))};
    assert.equal((await request('/v1/scan-batches/'+batch.id+'/confirm',{...confirmation,pages:confirmation.pages.map((p:any,i:number)=>i===0?{...p,student_id:roster[3].id}:p)})).status,422);
    assert.equal((await request('/v1/scan-batches/'+batch.id+'/confirm',confirmation)).status,200);
    while(await runJob(worker,storage,true)){}
    let report=(await request('/v1/classes/'+id+'/report')).data;assert.equal(report.items.length,3);assert.equal(report.totals.attempts,2);assert.equal(report.totals.saved_results,2);assert.equal(report.totals.drafts,2);assert.equal(report.totals.published,0);
    assert.ok(report.items.some((r:any)=>r.attempts===0&&r.published_average===null));
    const gradebook=(await request('/v1/gradebook?class_id='+id)).data;assert.equal(gradebook.items.length,2);
    const worksheet=(await request('/v1/submissions/'+gradebook.items[0].id)).data;
    assert.equal(worksheet.class_id,id);
    assert.equal((await request('/v1/submissions/'+worksheet.id+'/publish',{result_id:worksheet.results[0].id,expected_published_id:null})).status,200);
    report=(await request('/v1/classes/'+id+'/report')).data;assert.equal(report.totals.published,1);assert.equal(report.totals.drafts,1);
    assert.ok(report.items.some((r:any)=>r.published_average!==null));
    assert.equal((await request('/v1/classes/'+id+'/enrollments',{expected_revision:1,changes:[{student_id:worksheet.student_id,active:false}]})).status,200);
    report=(await request('/v1/classes/'+id+'/report')).data;assert.equal(report.totals.saved_results,2);assert.ok(report.items.some((r:any)=>r.student_id===worksheet.student_id&&!r.active&&r.attempts===1));
    assert.equal((await request('/v1/classes/'+id+'/report?module=G2')).data.totals.attempts,0);
    assert.equal((await request('/v1/classes/'+id+'/export')).data.count,3);
    assert.equal((await secure('/v1/classes/'+id,undefined,'4',otherOrg)).status,404);
    assert.equal((await secure('/v1/classes/'+id+'/report',undefined,'4',otherOrg)).status,404);
    assert.equal((await request('/v1/classes/'+id,{name:'Class A',term:'Fall 2026',archived:true,expected_revision:2})).status,200);
    const blocked=await request('/v1/scan-batches',{class_id:id,module_code:'G1',file:{name:'archived.pdf',data:bytes.toString('base64')}},{'Idempotency-Key':randomUUID()});assert.equal(blocked.status,409);
    assert.equal((await request('/v1/classes/'+id+'/report')).data.totals.saved_results,2);
  }finally{server=original;}
});
test('digital builder saves arbitrary questions, private links, immutable evidence and shared class grades',async()=>{
 const roleDB=(role:string):DB=>({embedded:db.embedded,close:async()=>{},query:(q,v)=>db.transaction(async tx=>{await tx.query('set local role '+role);return tx.query(q,v);}),transaction:fn=>db.transaction(async tx=>{await tx.query('set local role '+role);return fn(tx);})});
 const original=server;server=createApp(roleDB('dts_api'),storage,{demo:true,rateLimits:{read:10000,write:10000},siteId:'',secret:''});
 try{
  const roster=(await request('/v1/students')).data.items,cls=(await request('/v1/classes',{name:'Digital class'})).data;
  await request('/v1/classes/'+cls.id+'/enrollments',{expected_revision:0,changes:roster.slice(0,2).map((s:any)=>({student_id:s.id,active:true}))});
  const definition={title:'Custom worksheet',questions:[{id:'one',kind:'choice',prompt:'Pick first',options:['First','Second'],correct:0,points:2},{id:'two',kind:'choice',prompt:'Pick second',options:['First','Second','Third'],correct:1,points:3},{id:'three',kind:'written',prompt:'Explain saving',criteria:'PRIVATE criteria',points:4},{id:'four',kind:'written',prompt:'Give a goal',criteria:'A specific goal',points:1}]};
  assert.equal((await request('/v1/forms',{...definition,questions:[definition.questions[0],definition.questions[0]]})).status,422);
  const published=await request('/v1/forms',definition);assert.equal(published.status,200);const id=published.data.id;
  const assigned=(await request('/v1/forms/'+id+'/assign',{class_id:cls.id})).data;assert.equal(assigned.links.length,2);
  const token=assigned.links[0].path.split('#')[1],headers={'x-worksheet-token':token};
  const studentForm=await request('/student-api/worksheet',{},headers);assert.equal(studentForm.status,200);assert.equal(studentForm.data.questions.length,4);assert.ok(!JSON.stringify(studentForm.data).includes('correct'));assert.ok(!JSON.stringify(studentForm.data).includes('PRIVATE'));
  assert.equal((await request('/student-api/worksheet',{submit:true,student_id:otherStudent,answers:{}},headers)).status,422);
  assert.equal((await request('/student-api/worksheet',{submit:true,answers:{one:99}},headers)).status,422);
  const answers={one:0,two:1,three:'I save 20%.',four:'College'};
  assert.equal((await request('/student-api/worksheet',{submit:true,answers},headers)).status,200);
  assert.equal((await request('/student-api/worksheet',{submit:true,answers:{one:1}},headers)).data.submitted,true);
  while(await runJob(roleDB('dts_worker'),storage,true)){}
  const f=(await request('/v1/forms/'+id)).data,recipient=f.recipients.find((r:any)=>r.student_id===assigned.links[0].student_id);
  const detail=(await request('/v1/submissions/'+recipient.submission_id)).data;assert.equal(detail.source,'digital');assert.deepEqual(detail.digital_response.answers,answers);assert.equal(detail.results.length,1);assert.equal(detail.results[0].mcq_score,5);assert.equal(detail.results[0].frq_max,5);assert.equal(detail.results[0].questions.length,4);
  assert.equal((await request('/v1/classes/'+cls.id+'/report')).data.totals.saved_results,1);
  assert.equal((await request('/v1/submissions/'+detail.id+'/regrade',{})).status,202);while(await runJob(roleDB('dts_worker'),storage,true)){}assert.equal((await request('/v1/submissions/'+detail.id)).data.results.length,2);
  const second=f.recipients.find((r:any)=>!r.submission_id),secondToken=assigned.links[1].path.split('#')[1];
  assert.equal((await request('/v1/form-recipients/'+second.id+'/access',{revoke:true})).status,200);
  assert.equal((await request('/student-api/worksheet',{}, {'x-worksheet-token':secondToken})).status,404);
  const reissued=(await request('/v1/form-recipients/'+second.id+'/access',{revoke:false})).data.path.split('#')[1];
  await db.query("update app.form_recipients set expires_at=now()-interval '1 second' where id=$1",[second.id]);assert.equal((await request('/student-api/worksheet',{}, {'x-worksheet-token':reissued})).status,404);
  assert.equal((await secure('/v1/forms/'+id,undefined,'4',otherOrg)).status,404);
  await assert.rejects(db.query('update app.form_versions set title=$1 where id=$2',['Changed',id]),/immutable/);
 }finally{server=original;}
});
test('signing-secret rotation accepts a live overlap and rejects an expired previous secret',async()=>{
 const original=secureServer,oldSecret='previous-signing-secret-at-least-thirty-two-characters';
 const headers=()=>{const h=signed('/v1/me');return {...h,'x-dts-signature':signature(oldSecret,'GET','/v1/me',h['x-dts-time'],h['x-dts-nonce'],'2',demoOrg,'')};};
 try{
  secureServer=createApp(db,storage,{demo:false,siteId:'unit-site',secret,previousSecret:oldSecret,previousSecretExpiresAt:Date.now()+60000});assert.equal((await fetch(secureBase+'/v1/me',{headers:headers()})).status,200);
  secureServer=createApp(db,storage,{demo:false,siteId:'unit-site',secret,previousSecret:oldSecret,previousSecretExpiresAt:Date.now()-1});assert.equal((await fetch(secureBase+'/v1/me',{headers:headers()})).status,401);
 }finally{secureServer=original;}
});
test('concurrent digital submits and workers create one attempt and one result',async()=>{
 const cls=(await request('/v1/classes',{name:'Concurrent class'})).data;
 await request('/v1/classes/'+cls.id+'/enrollments',{expected_revision:0,changes:[{student_id:student,active:true}]});
 const form=(await request('/v1/forms',{title:'Concurrent worksheet',questions:[{id:'choice',kind:'choice',prompt:'Pick A',options:['A','B'],correct:0,points:2}]})).data;
 const assignment=(await request('/v1/forms/'+form.id+'/assign',{class_id:cls.id})).data,token=assignment.links[0].path.split('#')[1];
 const results=await Promise.all(Array.from({length:5},()=>request('/student-api/worksheet',{submit:true,answers:{choice:0}},{'x-worksheet-token':token})));assert.ok(results.every(r=>r.status===200));
 const rows=(await db.query('select id from app.submissions where class_id=$1',[cls.id])).rows;assert.equal(rows.length,1);
 await Promise.all(Array.from({length:4},()=>runJob(db,storage,true)));
 const grades=(await db.query('select mcq_score from app.results where submission_id=$1',[rows[0].id])).rows;assert.equal(grades.length,1);assert.equal(grades[0].mcq_score,2);
});
test('shared request counters enforce one quota across connections',async()=>{
 const key=hash(randomUUID());assert.equal((await db.query('select app.consume_request($1,2) as ok',[key])).rows[0].ok,true);assert.equal((await db.query('select app.consume_request($1,2) as ok',[key])).rows[0].ok,true);assert.equal((await db.query('select app.consume_request($1,2) as ok',[key])).rows[0].ok,false);
});
test('remote database connections fail closed without certificate verification',async()=>{
 await assert.rejects(database('postgresql://test:placeholder@database.invalid/test?sslmode=require'),/verify-full/);
});
test('single uploads reject corrupt PDFs and excessive image dimensions',async()=>{
 await assert.rejects(validateUpload(Buffer.from('%PDF-broken'),'application/pdf'),/PDF/);
 const huge=Buffer.from(png,'base64');huge.writeUInt32BE(100000,16);await assert.rejects(validateUpload(huge,'image/png'),/dimensions/);
 await validateUpload(await classPdf(2),'application/pdf');
});
test('encrypted full backup restores digital and scanned evidence and rejects a wrong key',async()=>{
 await mkdir('.data',{recursive:true});
 const root=await mkdtemp(path.resolve('.data/backup-test-'));
 try{
  const key='ab'.repeat(32),backup=await encryptedBackup(db,storage,key,root,'dts-private',[...files.keys()]);
  assert.ok(!(await readFile(backup.file)).includes(Buffer.from('Jordan Ellis')));
  await assert.rejects(verifyEncryptedBackup(backup.file,'cd'.repeat(32),root));
  const restored=await verifyEncryptedBackup(backup.file,key,root);assert.equal(restored.objects,files.size);assert.equal(restored.counts.submissions,backup.counts.submissions);assert.ok(restored.counts.form_versions>0);
 }finally{if(path.dirname(root)!==path.resolve('.data'))throw new Error('Invalid test cleanup');await rm(root,{recursive:true,force:true});}
});
test('local database persists across process connections',async()=>{
  await mkdir('.data',{recursive:true});const parent=path.resolve('.data'),directory=await mkdtemp(path.join(parent,'dts-persistence-'));
  try{let local=await database(undefined,directory);await local.query('create table evidence(value text)');await local.query('insert into evidence values($1)',['persisted']);await local.close();local=await database(undefined,directory);assert.equal((await local.query('select value from evidence')).rows[0].value,'persisted');await local.close();}
  finally{if(path.dirname(directory)!==parent)throw new Error('Invalid test cleanup path');await rm(directory,{recursive:true,force:true});}
});
