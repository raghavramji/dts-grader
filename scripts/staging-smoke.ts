import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {IncomingMessage,ServerResponse} from 'node:http';
import {Duplex} from 'node:stream';
import {database,type DB} from '../apps/api/src/db.js';
import {store} from '../apps/api/src/storage.js';
import {createApp} from '../apps/api/src/app.js';
import {signature} from '../apps/api/src/auth.js';
import {runScanBatch} from '../apps/api/src/scans.js';
import {runJob} from '../apps/api/src/worker.js';
import {hash} from '../apps/api/src/domain.js';
import {stagingOwnerUrl} from './staging-env.js';

if(process.env.DTS_STAGING_ONLY!=='true')throw new Error('Only run against a dedicated staging project.');
for(const key of ['DATABASE_URL','WORKER_DATABASE_URL','SUPABASE_URL','SUPABASE_SECRET_KEY'])if(!process.env[key])throw new Error('Missing staging setting: '+key);
const statePath='.data/staging-smoke.json',verifyOnly=process.argv.includes('--verify');
const owner=await database(stagingOwnerUrl()),api=await database(process.env.DATABASE_URL),worker=await database(process.env.WORKER_DATABASE_URL),storage=store();
const state:any=verifyOnly?JSON.parse(await readFile(statePath,'utf8')):{organization_id:randomUUID(),user_id:randomUUID(),site:'staging-smoke-'+randomUUID(),subject:'1',secret:randomBytes(32).toString('hex')};
let app=createApp(api,storage,{demo:false,simulated:true,siteId:state.site,secret:state.secret});
async function request(target:string,body?:unknown,org=state.organization_id){
  const raw=body===undefined?'':JSON.stringify(body),method=body===undefined?'GET':'POST',time=String(Math.floor(Date.now()/1000)),nonce=randomUUID();
  const socket=new Duplex({read(){},write(_chunk,_encoding,callback){callback();}}),req=new IncomingMessage(socket as any);req.method=method;req.url=target;
  req.headers={'content-type':'application/json','x-dts-site':state.site,'x-dts-time':time,'x-dts-nonce':nonce,'x-dts-user':state.subject,'x-dts-org':org,'x-dts-signature':signature(state.secret,method,target,time,nonce,state.subject,org,raw),'idempotency-key':randomUUID()};
  if(raw)req.headers['content-length']=String(Buffer.byteLength(raw));
  const res=new ServerResponse(req);res.assignSocket(socket as any);
  return new Promise<any>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Staging request timed out')),120000);
    res.end=((chunk?:any)=>{clearTimeout(timer);const data=JSON.parse(String(chunk??'{}'));socket.destroy();if(res.statusCode>=400)reject(new Error('Staging '+target+' returned '+res.statusCode+': '+(data.error??'error')));else resolve(data);return res;}) as typeof res.end;
    res.on('error',reject);app(req,res);if(raw)req.push(Buffer.from(raw));req.push(null);
  });
}
async function verify(){
  const report=await request('/v1/classes/'+state.class_id+'/report');assert.equal(report.totals.saved_results,4);assert.equal(report.totals.attempts,4);
  const batch=await request('/v1/scan-batches/'+state.batch_id);assert.equal(batch.worksheets.length,4);
  for(const worksheet of batch.worksheets){const result=await request('/v1/submissions/'+worksheet.submission_id);assert.equal(result.results.length,1);assert.equal(result.results[0].source,'demo');const file=await request('/v1/submissions/'+worksheet.submission_id+'/file');assert.equal(hash(Buffer.from(file.data,'base64')),state.hashes[worksheet.submission_id]);}
  await assert.rejects(request('/v1/classes/'+state.class_id+'/report',undefined,randomUUID()),/403/);
  assert.equal((await api.query('select count(*)::int as n from app.results')).rows[0].n,0);
  const source=(await owner.query('select object_key from app.submissions where id=$1',[batch.worksheets[0].submission_id])).rows[0];
  const publicFile=await fetch(process.env.SUPABASE_URL+'/storage/v1/object/public/'+(process.env.SUPABASE_BUCKET??'dts-private')+'/'+source.object_key);
  assert.equal(publicFile.ok,false,'Private worksheet must not be downloadable through a public URL');
  console.log('PASS: four saved class results, private PDF checksums, and organization access checks. '+(verifyOnly?'Retrieved after reopening connections.':'Synthetic grading only; no model calls billed.'));
}
try{
  for(const [db,expected]of [[api,'dts_api'],[worker,'dts_worker']] as [DB,string][]){const role=(await db.query('select current_user as name,rolsuper,rolbypassrls from pg_roles where rolname=current_user')).rows[0];assert.equal(role.name,expected);assert.equal(role.rolsuper,false);assert.equal(role.rolbypassrls,false);}
  if(!verifyOnly){
    const pendingJobs=(await owner.query("select id from app.jobs where status in ('queued','running','retry_wait') limit 1")).rows;
    const pendingScans=(await owner.query("select id from app.scan_batches where status in ('queued','analyzing') limit 1")).rows;
    if(pendingJobs.length||pendingScans.length)throw new Error('Pending work exists. Run this smoke check in an idle staging project.');
    await owner.transaction(async tx=>{await tx.query('insert into app.organizations(id,name) values($1,$2)',[state.organization_id,'SYNTHETIC STAGING CHECK']);await tx.query('insert into app.users(id,name,site_id,subject) values($1,$2,$3,$4)',[state.user_id,'Synthetic staging staff',state.site,state.subject]);await tx.query("insert into app.memberships(organization_id,user_id,role) values($1,$2,'admin')",[state.organization_id,state.user_id]);});
    const cls=await request('/v1/classes',{name:'Synthetic staging class',term:'Test only'});state.class_id=cls.id;
    const students:{id:string}[]=[];for(const name of ['Jordan Ellis','Maya Chen','Alex Morgan','Sam Rivera'])students.push(await request('/v1/students',{name}));
    await request('/v1/classes/'+cls.id+'/enrollments',{expected_revision:0,changes:students.map(s=>({student_id:s.id,active:true}))});
    const pdf=await readFile('output/pdf/synthetic-class-saving-g1.pdf');const batch=await request('/v1/scan-batches',{class_id:cls.id,module_code:'G1',file:{name:'synthetic-class-saving-g1.pdf',data:pdf.toString('base64')}});state.batch_id=batch.id;
    await runScanBatch(worker,storage,undefined,true);const detail=await request('/v1/scan-batches/'+batch.id);assert.equal(detail.status,'review');
    const assignments=[0,1,0,2,3,1,3];await request('/v1/scan-batches/'+batch.id+'/confirm',{expected_revision:detail.revision,pages:detail.pages.map((p:any,i:number)=>({page_id:p.id,student_id:students[assignments[i]].id}))});
    // A dedicated staging project must have no unrelated pending jobs before the smoke run.
    const unrelated=(await owner.query("select j.id from app.jobs j where j.status in ('queued','running','retry_wait') and j.organization_id<>$1",[state.organization_id])).rows;
    if(unrelated.length)throw new Error('Other pending jobs exist. Leave them intact and run this check in an isolated staging project.');
    for(let i=0;i<4;i++)assert.equal(await runJob(worker,storage,true),true);
    state.hashes={};for(const worksheet of (await request('/v1/scan-batches/'+batch.id)).worksheets){const file=await request('/v1/submissions/'+worksheet.submission_id+'/file');state.hashes[worksheet.submission_id]=hash(Buffer.from(file.data,'base64'));}
    await mkdir('.data',{recursive:true});await writeFile(statePath,JSON.stringify(state,null,2));
  }
  app=createApp(api,storage,{demo:false,simulated:true,siteId:state.site,secret:state.secret});await verify();
}finally{await Promise.all([owner.close(),api.close(),worker.close()]);}
