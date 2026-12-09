import express,{type Request,type Response,type NextFunction} from 'express';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import type {DB,SQL} from './db.js';
import type {Store} from './storage.js';
import {detectMime} from './storage.js';
import {authenticate} from './auth.js';
import {audit,can,csvCell,hash,json,Problem,scoreInput,scoped,studentInput,uuid,type Actor} from './domain.js';
import {rubrics} from '../../../packages/grading/rubrics.js';
import {importInput,prepareImport,type ImportRow} from './imports.js';
import {scanRoutes} from './scans.js';
import {formRoutes,studentFormRoutes} from './forms.js';
import {validateUpload} from './upload-validation.js';
import {classRoutes,checkClassStudent,ownClass} from './classes.js';
export type AppOptions={demo:boolean;siteId:string;secret:string;previousSecret?:string;previousSecretExpiresAt?:number;dashboard?:string;simulated?:boolean;rateLimits?:{read:number;write:number}};
const modules=Object.keys(rubrics);
const submissionInput=z.object({student_id:uuid,class_id:uuid.nullish(),module_code:z.string().refine(c=>modules.includes(c)),file:z.object({name:z.string().min(1).max(160),data:z.string().min(1).max(7_000_000)})});
async function ownSubmission(tx:SQL,actor:Actor,id:string,lock=false){
  uuid.parse(id);const row=(await tx.query('select * from app.submissions where id=$1 and organization_id=$2'+(lock?' for update':''),[id,actor.organization_id])).rows[0];
  if(!row)throw new Problem(404,'Submission not found.');return row;
}
export function createApp(db:DB,storage:Store,options:AppOptions){
  const app=express();app.disable('x-powered-by');
  app.use((req,res,next)=>{
    res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    res.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
    if(options.demo&&req.header('sec-fetch-site')==='cross-site')return res.status(403).json({error:'Cross-site demo access denied.'});next();
  });
  const verify=(req:any,_res:any,buf:Buffer)=>{req.rawBody=buf.toString('utf8');};
  const normalJson=express.json({limit:'8mb',verify}),scanJson=express.json({limit:'32mb',verify});
  app.use('/student-api',express.json({limit:'128kb'}));
  studentFormRoutes(app,db,options.simulated??options.demo);
  app.get('/worksheet',(_req,res)=>res.sendFile(path.resolve('apps/student/index.html')));
  app.use('/worksheet-assets',express.static(path.resolve('apps/student')));
  app.use((req,res,next)=>(req.method==='POST'&&req.path==='/v1/scan-batches'?scanJson:normalJson)(req,res,next));
  app.get('/health',(_req,res)=>res.json({status:'ok',mode:options.demo?'demo':'production'}));
  app.use('/v1',async(req,res,next)=>{
    try{
      const actor=await authenticate(db,req,options);res.locals.actor=actor;
      const operation=req.method==='GET'?'read':'write',maximum=options.rateLimits?.[operation]??(operation==='read'?240:30);
      if(!(await db.query('select app.consume_request($1,$2) as allowed',[hash(actor.id+':'+operation),maximum])).rows[0].allowed)throw new Problem(429,'Too many requests. Try again in a minute.');next();
    }catch(e){next(e);}
  });
  const route=(method:'get'|'post',url:string,permission:'read'|'submit'|'review'|'admin',fn:(tx:SQL,actor:Actor,req:Request,res:Response)=>Promise<any>)=>{
    app[method](url,async(req,res,next)=>{try{const actor=res.locals.actor as Actor;can(actor,permission);const data=await scoped(db,actor,tx=>fn(tx,actor,req,res));if(!res.headersSent)res.json(data);}catch(error){next(error);}});
  };
  const simulated=options.simulated??options.demo;
  scanRoutes(app,db,storage,simulated);
  formRoutes(app,db,options.demo);
  classRoutes(app,db);
  route('get','/v1/me','read',async(_tx,actor)=>({...actor,demo:options.demo,simulated,grading_available:simulated||Boolean(process.env.ANTHROPIC_API_KEY&&process.env.ANTHROPIC_MODEL)}));
  route('get','/v1/rubrics','read',async()=>({items:modules.map(code=>({code,name:rubrics[code].name,frq_max:rubrics[code].frqMax,version:1}))}));
  route('get','/v1/students','read',async(tx,actor,req)=>{
    const classId=req.query.class_id?uuid.parse(req.query.class_id):null;if(classId)await ownClass(tx,actor,classId);
    return {items:(await tx.query(`select s.* from app.students s where organization_id=$1 and (name ilike $2 or code ilike $2) and ($3::uuid is null or exists(select 1 from app.class_enrollments e where e.organization_id=s.organization_id and e.student_id=s.id and e.class_id=$3 and e.active)) order by name,id limit 500`,[actor.organization_id,'%'+z.string().max(120).parse(req.query.search??'')+'%',classId])).rows};
  });
  route('post','/v1/students','submit',async(tx,actor,req,res)=>{
    const {name}=studentInput.parse(req.body),id=randomUUID(),code='DTS-'+id.replaceAll('-','').slice(0,12).toUpperCase();
    const student=(await tx.query('insert into app.students(id,organization_id,code,name) values($1,$2,$3,$4) returning *',[id,actor.organization_id,code,name])).rows[0];await audit(tx,actor,'student.created',id);res.status(201);return student;
  });
  route('post','/v1/students/:id','submit',async(tx,actor,req)=>{
    const {name}=studentInput.parse(req.body);uuid.parse(req.params.id);
    const row=(await tx.query('update app.students set name=$1 where id=$2 and organization_id=$3 returning *',[name,req.params.id,actor.organization_id])).rows[0];
    if(!row)throw new Problem(404,'Student not found.');await audit(tx,actor,'student.renamed',row.id);return row;
  });
  route('get','/v1/gradebook','read',async(tx,actor,req)=>{
    const classId=req.query.class_id?uuid.parse(req.query.class_id):null;if(classId)await ownClass(tx,actor,classId);
    const input=z.object({search:z.string().max(120).default(''),module:z.string().default(''),status:z.enum(['all','draft','published','processing','failed','unresolved']).default('all'),page:z.coerce.number().int().min(1).max(10000).default(1)}).parse(req.query);
    const rows=(await tx.query(`select s.id,s.student_id,s.module_code,s.source,s.attempt_at,s.published_result_id,
      coalesce(st.name,r.provenance->>'legacy_name','Unresolved student') as student_name,st.code as student_code,
      r.id as result_id,r.version,r.mcq_score,r.mcq_max,r.frq_score,r.frq_max,r.feedback,r.detail_level,j.status as job_status,j.stage,j.error_code,
      case when j.status in ('queued','running','retry_wait') then 'processing' when j.status='failed' then 'failed'
        when s.published_result_id=r.id then 'published' else 'draft' end as status
      from app.submissions s left join app.students st on st.id=s.student_id and st.organization_id=s.organization_id
      left join lateral(select * from app.results where submission_id=s.id and organization_id=s.organization_id order by version desc limit 1) r on true
      left join lateral(select * from app.jobs where submission_id=s.id and organization_id=s.organization_id order by created_at desc,id desc limit 1) j on true
      where s.organization_id=$1 and ($2::uuid is null or s.class_id=$2) order by s.attempt_at desc,s.id desc limit 10001`,[actor.organization_id,classId])).rows;
    const filtered=rows.filter(r=>(!input.search||(r.student_name+' '+(r.student_code??'')).toLowerCase().includes(input.search.toLowerCase()))&&(!input.module||r.module_code===input.module)&&(input.status==='all'||(input.status==='unresolved'?!r.student_id:r.status===input.status)));
    const official=(await tx.query(`select r.mcq_score,r.frq_score,r.mcq_max,r.frq_max from app.submissions s join app.results r on r.id=s.published_result_id and r.organization_id=s.organization_id where s.organization_id=$1 and ($2::uuid is null or s.class_id=$2)`,[actor.organization_id,classId])).rows;
    const count=(await tx.query('select count(*)::int as count from app.students s where organization_id=$1 and ($2::uuid is null or exists(select 1 from app.class_enrollments e where e.organization_id=s.organization_id and e.student_id=s.id and e.class_id=$2 and e.active))',[actor.organization_id,classId])).rows[0].count;
    return {items:filtered.slice((input.page-1)*50,input.page*50),total:filtered.length,page:input.page,truncated:rows.length>10000,stats:{students:count,submissions:rows.length,published:official.length,drafts:rows.filter(r=>r.result_id&&r.result_id!==r.published_result_id).length,average:official.length?Math.round(official.reduce((a,r)=>a+(r.mcq_score+r.frq_score)/(r.mcq_max+r.frq_max)*100,0)/official.length):null}};
  });
  // v1 uses bounded JSON uploads so the same signed bytes can pass through WordPress.
  app.post('/v1/submissions',async(req,res,next)=>{
    let objectKey:string|undefined;
    try{
      const actor=res.locals.actor as Actor;can(actor,'submit');
      if(!simulated&&(!process.env.ANTHROPIC_API_KEY||!process.env.ANTHROPIC_MODEL))throw new Problem(503,'Live grading is not configured.');
      const input=submissionInput.parse(req.body),requestKey=z.string().min(8).max(100).parse(req.header('idempotency-key')),requestHash=hash(json(input));
      const existing=await scoped(db,actor,async tx=>(await tx.query('select id,request_hash from app.submissions where organization_id=$1 and created_by=$2 and request_key=$3',[actor.organization_id,actor.id,requestKey])).rows[0]);
      if(existing){if(existing.request_hash!==requestHash)throw new Problem(409,'Idempotency key used with another request.');return res.json({id:existing.id});}
      await scoped(db,actor,async tx=>{
        if(!(await tx.query('select id from app.students where id=$1 and organization_id=$2',[input.student_id,actor.organization_id])).rows.length)throw new Problem(404,'Student not found.');
        const quota=(await tx.query("select count(*)::int as count from app.submissions where organization_id=$1 and created_at>now()-interval '1 day'",[actor.organization_id])).rows[0];if(quota.count>=1000)throw new Problem(429,'Daily worksheet limit reached.');
      });
      if(!/^[A-Za-z0-9+/]+={0,2}$/.test(input.file.data))throw new Problem(422,'Invalid file encoding.');
      const bytes=Buffer.from(input.file.data,'base64');if(bytes.length>5*1024*1024)throw new Problem(413,'Worksheets must be 5 MB or smaller.');
      const mime=detectMime(bytes);if(!mime)throw new Problem(422,'Upload a PDF, JPEG, or PNG file.');
      await validateUpload(bytes,mime);
      const id=randomUUID();objectKey=actor.organization_id+'/'+id+'/original';await storage.put(objectKey,bytes,mime);
      await scoped(db,actor,async tx=>{
        await tx.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[actor.organization_id]);
        if(input.class_id)await checkClassStudent(tx,actor,input.class_id,input.student_id);
        const quota=(await tx.query("select count(*)::int as count from app.submissions where organization_id=$1 and created_at>now()-interval '1 day'",[actor.organization_id])).rows[0];
        if(quota.count>=1000)throw new Problem(429,'Daily worksheet limit reached.');
        await tx.query(`insert into app.submissions(id,organization_id,student_id,module_code,source,original_name,object_key,content_type,sha256,created_by,request_key,request_hash,class_id) values($1,$2,$3,$4,'upload',$5,$6,$7,$8,$9,$10,$11,$12)`,[id,actor.organization_id,input.student_id,input.module_code,input.file.name,objectKey,mime,hash(bytes),actor.id,requestKey,requestHash,input.class_id??null]);
        await tx.query('insert into app.jobs(id,organization_id,submission_id,rubric_id,simulated) values($1,$2,$3,$4,$5)',[randomUUID(),actor.organization_id,id,input.module_code+'-v1',simulated]);await audit(tx,actor,'submission.created',id);
      });res.status(202).json({id});
    }catch(error:any){if(objectKey)await storage.remove(objectKey).catch(()=>{});if(error.code==='23505')return next(new Problem(409,'This request is already being processed. Refresh the gradebook.'));next(error);}
  });
  route('get','/v1/submissions/:id','read',async(tx,actor,req)=>{
    const s=await ownSubmission(tx,actor,String(req.params.id)),results=(await tx.query('select * from app.results where submission_id=$1 and organization_id=$2 order by version desc',[s.id,actor.organization_id])).rows;
    const jobs=(await tx.query('select id,status,stage,error_code,attempts,created_at from app.jobs where submission_id=$1 and organization_id=$2 order by created_at desc,id desc',[s.id,actor.organization_id])).rows;
    const student=s.student_id?(await tx.query('select id,code,name from app.students where id=$1 and organization_id=$2',[s.student_id,actor.organization_id])).rows[0]:null;
    const scan_pages=s.scan_batch_id?(await tx.query('select page_number from app.scan_pages where submission_id=$1 and organization_id=$2 order by page_number',[s.id,actor.organization_id])).rows.map(p=>p.page_number):[];
    const {object_key,...publicSubmission}=s;return {...publicSubmission,student,results,jobs,scan_pages,has_file:Boolean(object_key)};
  });
  route('get','/v1/submissions/:id/file','read',async(tx,actor,req)=>{
    const s=await ownSubmission(tx,actor,String(req.params.id));if(!s.object_key)throw new Problem(404,'This historical record has no worksheet.');await audit(tx,actor,'worksheet.downloaded',s.id);
    return {content_type:s.content_type,name:s.original_name,data:(await storage.get(s.object_key)).toString('base64')};
  });
  route('post','/v1/submissions/:id/regrade','review',async(tx,actor,req,res)=>{
    const s=await ownSubmission(tx,actor,String(req.params.id),true);if(!s.object_key&&!s.digital_response)throw new Problem(422,'Regrading requires the original worksheet.');
    if(!simulated&&(!process.env.ANTHROPIC_API_KEY||!process.env.ANTHROPIC_MODEL))throw new Problem(503,'Live grading is not configured.');
    if((await tx.query("select id from app.jobs where submission_id=$1 and organization_id=$2 and status in ('queued','running','retry_wait')",[s.id,actor.organization_id])).rows.length)throw new Problem(409,'A grading job is already active.');
    const rubricId=s.digital_response?(await tx.query('select rubric_id from app.form_versions where id=$1 and organization_id=$2',[s.digital_response.form_id,actor.organization_id])).rows[0].rubric_id:s.module_code+'-v1';
    const id=randomUUID();await tx.query('insert into app.jobs(id,organization_id,submission_id,rubric_id,simulated) values($1,$2,$3,$4,$5)',[id,actor.organization_id,s.id,rubricId,simulated]);await audit(tx,actor,'submission.regrade_requested',s.id);res.status(202);return {id};
  });
  route('post','/v1/submissions/:id/publish','review',async(tx,actor,req)=>{
    const input=z.object({result_id:uuid,expected_published_id:uuid.nullable()}).parse(req.body),s=await ownSubmission(tx,actor,String(req.params.id),true);
    if(s.published_result_id!==input.expected_published_id)throw new Problem(409,'Publication changed. Refresh before publishing.');
    if(!(await tx.query('select id from app.results where id=$1 and submission_id=$2 and organization_id=$3',[input.result_id,s.id,actor.organization_id])).rows.length)throw new Problem(404,'Result not found.');
    if(!s.student_id)throw new Problem(422,'Match this result to a student before publishing.');
    await tx.query('update app.submissions set published_result_id=$1 where id=$2 and organization_id=$3',[input.result_id,s.id,actor.organization_id]);await audit(tx,actor,'result.published',input.result_id);return {ok:true};
  });
  route('post','/v1/submissions/:id/revise','review',async(tx,actor,req,res)=>{
    const input=z.object({expected_result_id:uuid,reason:z.string().trim().min(5).max(1000),scores:scoreInput}).parse(req.body),s=await ownSubmission(tx,actor,String(req.params.id),true);
    const current=(await tx.query('select * from app.results where submission_id=$1 and organization_id=$2 order by version desc limit 1',[s.id,actor.organization_id])).rows[0];
    if(!current||current.id!==input.expected_result_id)throw new Problem(409,'A newer result exists. Refresh before correcting.');
    if(input.scores.mcq_max!==current.mcq_max||input.scores.frq_max!==current.frq_max)throw new Problem(422,'Preserve the original maximum points.');
    const id=randomUUID(),v=input.scores;
    await tx.query(`insert into app.results(id,organization_id,submission_id,version,source,detail_level,rubric_id,previous_result_id,mcq_score,mcq_max,frq_score,frq_max,feedback,created_by,reason,provenance) values($1,$2,$3,$4,'human_revision','summary_only',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)`,[id,actor.organization_id,s.id,current.version+1,current.rubric_id,current.id,v.mcq_score,v.mcq_max,v.frq_score,v.frq_max,v.feedback,actor.id,input.reason,json({evidence_result_id:current.id,legacy_name:current.provenance.legacy_name})]);
    await audit(tx,actor,'result.corrected',id,{previous_result_id:current.id});res.status(201);return {id};
  });
  route('post','/v1/submissions/:id/student','admin',async(tx,actor,req)=>{
    const {student_id}=z.object({student_id:uuid}).parse(req.body),s=await ownSubmission(tx,actor,String(req.params.id),true);if(s.student_id)throw new Problem(409,'This submission already has a student.');
    if(!(await tx.query('select id from app.students where organization_id=$1 and id=$2',[actor.organization_id,student_id])).rows.length)throw new Problem(404,'Student not found.');
    await tx.query('update app.submissions set student_id=$1 where id=$2 and organization_id=$3',[student_id,s.id,actor.organization_id]);await audit(tx,actor,'submission.student_matched',s.id,{student_id});return {ok:true};
  });
  route('post','/v1/imports/preview','admin',async(tx,actor,req)=>{
    const input=importInput.parse(req.body),rows=prepareImport(input),digest=hash(json(input));const existing=(await tx.query('select * from app.import_batches where organization_id=$1 and source_hash=$2',[actor.organization_id,digest])).rows[0];if(existing)return existing;
    const id=randomUUID();await tx.query('insert into app.import_batches(id,organization_id,created_by,source_hash,rows) values($1,$2,$3,$4,$5::jsonb)',[id,actor.organization_id,actor.id,digest,json(rows)]);await audit(tx,actor,'import.previewed',id,{count:rows.length});return {id,rows,status:'preview'};
  });
  route('post','/v1/imports/:id/commit','admin',async(tx,actor,req)=>{
    uuid.parse(req.params.id);const input=z.object({mappings:z.array(z.object({row:z.number().int().min(1),student_id:uuid.nullable()})).min(1).max(1000)}).parse(req.body);
    if(new Set(input.mappings.map(m=>m.row)).size!==input.mappings.length)throw new Problem(422,'Duplicate import row mapping.');
    const batch=(await tx.query('select * from app.import_batches where id=$1 and organization_id=$2 for update',[req.params.id,actor.organization_id])).rows[0];if(!batch)throw new Problem(404,'Import not found.');if(batch.status==='committed')return {count:batch.committed_count,duplicate:true};
    for(const mapping of input.mappings){
      const row=(batch.rows as ImportRow[]).find(r=>r.row===mapping.row);if(!row||row.errors.length||!row.scores)throw new Problem(422,'Only valid preview rows can be committed.');
      if(mapping.student_id&&!(await tx.query('select id from app.students where id=$1 and organization_id=$2',[mapping.student_id,actor.organization_id])).rows.length)throw new Problem(404,'Mapped student not found.');
      const id=randomUUID(),resultId=randomUUID(),v=row.scores;
      await tx.query(`insert into app.submissions(id,organization_id,student_id,module_code,source,created_by,attempt_at,request_key,request_hash) values($1,$2,$3,$4,'import',$5,$6,$7,$8)`,[id,actor.organization_id,mapping.student_id,row.code,actor.id,row.date,'import:'+batch.id+':'+row.row,batch.source_hash]);
      await tx.query(`insert into app.results(id,organization_id,submission_id,version,source,detail_level,mcq_score,mcq_max,frq_score,frq_max,feedback,provenance,created_by) values($1,$2,$3,1,'import','summary_only',$4,$5,$6,$7,$8,$9::jsonb,$10)`,[resultId,actor.organization_id,id,v.mcq_score,v.mcq_max,v.frq_score,v.frq_max,v.feedback,json({legacy_name:row.name,batch_id:batch.id,row:row.row,original:row.original}),actor.id]);
    }
    await tx.query("update app.import_batches set status='committed',committed_count=$1 where id=$2 and organization_id=$3",[input.mappings.length,batch.id,actor.organization_id]);await audit(tx,actor,'import.committed',batch.id,{count:input.mappings.length});return {count:input.mappings.length};
  });
  route('get','/v1/export','read',async(tx,actor)=>{
    if(actor.role==='viewer')throw new Problem(403,'Export permission is required.');
    const rows=(await tx.query(`select st.code,st.name,s.module_code,s.attempt_at,r.* from app.submissions s join app.results r on r.id=s.published_result_id and r.organization_id=s.organization_id join app.students st on st.id=s.student_id and st.organization_id=s.organization_id where s.organization_id=$1 order by st.name,s.attempt_at`,[actor.organization_id])).rows;
    const headers=['Student ID','Student','Module','MCQ Score','MCQ Max','FRQ Score','FRQ Max','Total','Max','Percent','Feedback','Date','Source','Version'];const lines=rows.map(r=>[r.code,r.name,r.module_code,r.mcq_score,r.mcq_max,r.frq_score,r.frq_max,r.mcq_score+r.frq_score,r.mcq_max+r.frq_max,Math.round(100*(r.mcq_score+r.frq_score)/(r.mcq_max+r.frq_max)),r.feedback,new Date(r.attempt_at).toISOString(),r.source,r.version]);
    await audit(tx,actor,'gradebook.exported',actor.organization_id,{count:rows.length});return {csv:[headers,...lines].map(row=>row.map(csvCell).join(',')).join('\r\n'),count:rows.length};
  });
  if(options.dashboard)app.use(express.static(path.resolve(options.dashboard),{index:'index.html',etag:false}));
  app.use((error:any,_req:Request,res:Response,_next:NextFunction)=>{
    const id=randomUUID();if(error instanceof z.ZodError)return res.status(422).json({error:error.issues.map(i=>i.message).join('; '),request_id:id});if(error instanceof Problem)return res.status(error.status).json({error:error.message,request_id:id});
    if(error.type==='entity.too.large')return res.status(413).json({error:'Request exceeds upload size limit.',request_id:id});if(error.type==='entity.parse.failed')return res.status(400).json({error:'Invalid JSON request.',request_id:id});
    console.error(json({request_id:id,code:error.code??'internal_error'}));res.status(500).json({error:'The request could not be completed.',request_id:id});
  });return app;
}
