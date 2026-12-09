import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {IncomingMessage,ServerResponse} from 'node:http';
import {Duplex} from 'node:stream';
import {database} from '../apps/api/src/db.js';
import {store} from '../apps/api/src/storage.js';
import {createApp} from '../apps/api/src/app.js';
import {signature} from '../apps/api/src/auth.js';
import {runJob} from '../apps/api/src/worker.js';
import {stagingOwnerUrl} from './staging-env.js';
if(process.env.DTS_STAGING_ONLY!=='true')throw new Error('Dedicated staging only.');
const verify=process.argv.includes('--verify'),file='.data/staging-digital.json';
const state:any=verify?JSON.parse(await readFile(file,'utf8')):{org:randomUUID(),user:randomUUID(),site:randomUUID(),secret:randomBytes(32).toString('hex')};
// This origin is only a placeholder in generated test links, not a deployed site.
process.env.PUBLIC_WORKSHEET_ORIGIN='https://staging-check.invalid';
const owner=await database(stagingOwnerUrl()),api=await database(process.env.DATABASE_URL),worker=await database(process.env.WORKER_DATABASE_URL);
const app=createApp(api,store(),{demo:false,simulated:true,siteId:state.site,secret:state.secret});
async function request(target:string,body?:unknown,token?:string){
 const raw=JSON.stringify(body??{}),method=body===undefined?'GET':'POST',time=String(Math.floor(Date.now()/1000)),nonce=randomUUID();
 const socket=new Duplex({read(){},write(_c,_e,cb){cb();}}),req=new IncomingMessage(socket as any);req.method=method;req.url=target;
 req.headers={'content-type':'application/json','x-dts-site':state.site,'x-dts-time':time,'x-dts-nonce':nonce,'x-dts-user':'1','x-dts-org':state.org,'x-dts-signature':signature(state.secret,method,target,time,nonce,'1',state.org,body===undefined?'':raw)};
 if(token)req.headers['x-worksheet-token']=token;if(body!==undefined)req.headers['content-length']=String(Buffer.byteLength(raw));
 const res=new ServerResponse(req);res.assignSocket(socket as any);
 return new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Staging request timeout')),120000);res.end=((chunk:any)=>{clearTimeout(timer);socket.destroy();resolve({status:res.statusCode,data:JSON.parse(String(chunk??'{}'))});return res;}) as typeof res.end;app(req,res);if(body!==undefined)req.push(Buffer.from(raw));req.push(null);});
}
try{
 if(!verify){
  const pending=(await owner.query("select id from app.jobs where status in ('queued','running','retry_wait') limit 1")).rows;if(pending.length)throw new Error('Staging must be idle before this check.');
  await owner.transaction(async tx=>{await tx.query('insert into app.organizations(id,name) values($1,$2)',[state.org,'SYNTHETIC DIGITAL CHECK']);await tx.query('insert into app.users(id,name,site_id,subject) values($1,$2,$3,$4)',[state.user,'Synthetic teacher',state.site,'1']);await tx.query("insert into app.memberships(organization_id,user_id,role) values($1,$2,'admin')",[state.org,state.user]);});
  const cls=await request('/v1/classes',{name:'Digital staging class'});assert.equal(cls.status,200);state.class_id=cls.data.id;
  const student=await request('/v1/students',{name:'Jordan Ellis'});assert.equal(student.status,201);state.student_id=student.data.id;
  assert.equal((await request('/v1/classes/'+state.class_id+'/enrollments',{expected_revision:0,changes:[{student_id:state.student_id,active:true}]})).status,200);
  const form=await request('/v1/forms',{title:'Synthetic digital savings',questions:[{id:'mcq',kind:'choice',prompt:'What is 20% of $50?',options:['$5','$10','$20'],correct:1,points:2},{id:'written',kind:'written',prompt:'Explain a savings goal.',criteria:'A specific plausible goal.',points:3}]});assert.equal(form.status,200);state.form_id=form.data.id;
  const assigned=await request('/v1/forms/'+state.form_id+'/assign',{class_id:state.class_id});assert.equal(assigned.status,200);state.token=assigned.data.links[0].path.split('#')[1];
  const visible=await request('/student-api/worksheet',{},state.token);assert.equal(visible.status,200);assert.ok(!JSON.stringify(visible.data).includes('correct'));assert.ok(!JSON.stringify(visible.data).includes('criteria'));
  assert.equal((await request('/student-api/worksheet',{submit:true,answers:{mcq:9}},state.token)).status,422);
  const answers={mcq:1,written:'I am saving for college.'};assert.equal((await request('/student-api/worksheet',{submit:true,answers},state.token)).status,200);
  assert.equal((await request('/student-api/worksheet',{submit:true,answers:{mcq:0}},state.token)).data.submitted,true);
  const unrelated=(await owner.query("select id from app.jobs where status in ('queued','running','retry_wait') and organization_id<>$1 limit 1",[state.org])).rows;if(unrelated.length)throw new Error('Other pending work appeared; leave it intact.');
  assert.equal(await runJob(worker,store(),true),true);
  const detail=await request('/v1/forms/'+state.form_id);state.submission_id=detail.data.recipients[0].submission_id;
  await mkdir('.data',{recursive:true});await writeFile(file,JSON.stringify(state,null,2));
 }
 const saved=await request('/v1/submissions/'+state.submission_id);assert.equal(saved.status,200);assert.equal(saved.data.results.length,1);assert.equal(saved.data.results[0].mcq_score,2);assert.equal(saved.data.results[0].frq_max,3);assert.equal(saved.data.digital_response.answers.mcq,1);assert.equal(saved.data.student.id,state.student_id);
 assert.equal((await request('/v1/classes/'+state.class_id+'/report')).data.totals.saved_results,1);
 assert.equal((await api.query('select count(*)::int as n from app.form_versions')).rows[0].n,0);
 assert.equal((await request('/student-api/worksheet',{},'0'.repeat(64))).status,404);
 const timings=await Promise.all(Array.from({length:5},async()=>{const start=Date.now();const receipt=await request('/student-api/worksheet',{},state.token);assert.equal(receipt.status,200);assert.equal(receipt.data.submitted,true);return Date.now()-start;}));
 await writeFile('.data/staging-digital-concurrency.json',JSON.stringify({requests:5,all_successful:true,maximum_ms:Math.max(...timings),completed_at:new Date().toISOString()},null,2));
 console.log('Concurrent receipt reads: 5/5 successful; slowest '+Math.max(...timings)+' ms. This is a smoke check, not a production capacity benchmark.');
 console.log('PASS: live Supabase digital form, restricted roles, hidden keys, immutable answers, idempotent submission, grading, and class report'+(verify?' after reopening connections.':'. No paid model calls.'));
}finally{await Promise.all([owner.close(),api.close(),worker.close()]);}
