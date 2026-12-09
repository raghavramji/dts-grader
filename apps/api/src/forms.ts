import {randomBytes,randomUUID} from 'node:crypto';
import type {Express} from 'express';
import {z} from 'zod';
import type {DB} from './db.js';
import {audit,can,hash,json,canonicalJson,Problem,scoped,uuid,type Actor} from './domain.js';
import {checkClassStudent,ownClass} from './classes.js';
export const formSchema=z.object({title:z.string().trim().min(1).max(160),questions:z.array(z.discriminatedUnion('kind',[
 z.object({id:z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),kind:z.literal('choice'),prompt:z.string().trim().min(1).max(2000),options:z.array(z.string().trim().min(1).max(500)).min(2).max(6),correct:z.number().int().nonnegative(),points:z.number().int().min(1).max(10)}).refine(q=>q.correct<q.options.length,'Choose a valid answer key'),
 z.object({id:z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),kind:z.literal('written'),prompt:z.string().trim().min(1).max(2000),criteria:z.string().trim().min(1).max(4000),points:z.number().int().min(1).max(10)})
])).min(1).max(30)}).refine(f=>new Set(f.questions.map(q=>q.id)).size===f.questions.length,'Question IDs must be unique').refine(f=>f.questions.every(q=>!['__proto__','constructor','prototype'].includes(q.id)),'Reserved question ID').refine(f=>f.questions.reduce((n,q)=>n+q.points,0)<=100,'Maximum total is 100 points');
export function formRoutes(app:Express,db:DB,local=true){
 const link=(token:string)=>{const origin=process.env.PUBLIC_WORKSHEET_ORIGIN;if(!origin&&!local)throw new Problem(503,'Configure PUBLIC_WORKSHEET_ORIGIN to the HTTPS API origin before assigning digital forms.');if(origin&&new URL(origin).protocol!=='https:')throw new Problem(422,'Student worksheet origin must use HTTPS.');return (origin?new URL(origin).origin:'')+'/worksheet#'+token;};
 app.get('/v1/forms',async(_req,res,next)=>{try{const a=res.locals.actor as Actor;can(a,'read');res.json(await scoped(db,a,async tx=>({items:(await tx.query('select id,title,created_at from app.form_versions where organization_id=$1 order by created_at desc',[a.organization_id])).rows})));}catch(e){next(e);}});
 app.post('/v1/forms',async(req,res,next)=>{try{const a=res.locals.actor as Actor;can(a,'submit');const f=formSchema.parse(req.body),id=randomUUID();res.json(await scoped(db,a,async tx=>{
  const rubric='form-'+id;await tx.query('insert into app.rubrics(id,code,version,name,definition) values($1,$2,1,$3,$4::jsonb)',[rubric,'DF-'+id.slice(0,8),f.title,json({name:f.title,digital:true})]);
  await tx.query('insert into app.form_versions(id,organization_id,title,questions,created_by,rubric_id) values($1,$2,$3,$4::jsonb,$5,$6)',[id,a.organization_id,f.title,json(f.questions),a.id,rubric]);await audit(tx,a,'form.published',id);return {id};
 }));}catch(e){next(e);}});
 app.get('/v1/forms/:id',async(req,res,next)=>{try{const a=res.locals.actor as Actor;can(a,'read');res.json(await scoped(db,a,async tx=>{const f=(await tx.query('select * from app.form_versions where id=$1 and organization_id=$2',[uuid.parse(req.params.id),a.organization_id])).rows[0];if(!f)throw new Problem(404,'Form not found.');return {...f,recipients:(await tx.query('select r.id,r.class_id,r.student_id,s.name,s.code,r.expires_at,r.revoked,r.submission_id from app.form_recipients r join app.students s on s.id=r.student_id and s.organization_id=r.organization_id where r.form_id=$1 and r.organization_id=$2 order by s.name',[f.id,a.organization_id])).rows};}));}catch(e){next(e);}});
 app.post('/v1/forms/:id/assign',async(req,res,next)=>{try{const a=res.locals.actor as Actor;can(a,'submit');const input=z.object({class_id:uuid}).parse(req.body);res.json(await scoped(db,a,async tx=>{
  const cls=await ownClass(tx,a,input.class_id,true);if(cls.archived)throw new Problem(409,'Class is archived.');
  const f=(await tx.query('select id from app.form_versions where id=$1 and organization_id=$2',[uuid.parse(req.params.id),a.organization_id])).rows[0];if(!f)throw new Problem(404,'Form not found.');
  const students=(await tx.query('select student_id from app.class_enrollments where organization_id=$1 and class_id=$2 and active',[a.organization_id,cls.id])).rows;
  const links=[];for(const student of students){
   const existing=(await tx.query('select id from app.form_recipients where organization_id=$1 and form_id=$2 and class_id=$3 and student_id=$4',[a.organization_id,f.id,cls.id,student.student_id])).rows[0];if(existing)continue;
   const token=randomBytes(32).toString('hex'),id=randomUUID(),path=link(token);await tx.query("insert into app.form_recipients(id,organization_id,form_id,class_id,student_id,created_by,token_hash,expires_at) values($1,$2,$3,$4,$5,$6,$7,now()+interval '14 days')",[id,a.organization_id,f.id,cls.id,student.student_id,a.id,hash(token)]);links.push({student_id:student.student_id,path});
  }await audit(tx,a,'form.assigned',f.id,{class_id:cls.id,count:links.length});return {links};
 }));}catch(e){next(e);}});
 app.post('/v1/form-recipients/:id/access',async(req,res,next)=>{try{const a=res.locals.actor as Actor;can(a,'submit');const {revoke}=z.object({revoke:z.boolean()}).parse(req.body);res.json(await scoped(db,a,async tx=>{
  const r=(await tx.query('select * from app.form_recipients where id=$1 and organization_id=$2 for update',[uuid.parse(req.params.id),a.organization_id])).rows[0];if(!r)throw new Problem(404,'Assignment not found.');if(r.submission_id)throw new Problem(409,'This assignment is already submitted.');
  const token=randomBytes(32).toString('hex');await tx.query("update app.form_recipients set revoked=$1,token_hash=$2,expires_at=now()+interval '14 days' where id=$3 and organization_id=$4",[revoke,hash(token),r.id,a.organization_id]);await audit(tx,a,revoke?'form.access_revoked':'form.link_reissued',r.id);return revoke?{ok:true}:{path:link(token)};
 }));}catch(e){next(e);}});
}
export function studentFormRoutes(app:Express,db:DB,simulated:boolean){
 const limits=new Map<string,{n:number;t:number}>();
 app.post('/student-api/worksheet',async(req,res,next)=>{try{
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  const token=z.string().regex(/^[a-f0-9]{64}$/).parse(req.header('x-worksheet-token')),key=hash(token),now=Date.now();
  let rate=limits.get(key);if(!rate||now-rate.t>60000){for(const [k,v]of limits)if(now-v.t>60000)limits.delete(k);if(limits.size>=5000&&!limits.has(key))throw new Problem(429,'Try again in a minute.');rate={n:0,t:now};limits.set(key,rate);}if(++rate.n>30)throw new Problem(429,'Try again in a minute.');
  const r=(await db.query('select * from app.form_link($1)',[key])).rows[0];if(!r)throw new Problem(404,'This link has expired or was revoked.');
  const actor={id:r.created_by,organization_id:r.organization_id} as Actor;
  const input=z.object({submit:z.boolean().default(false),answers:z.record(z.string(),z.union([z.string().max(12000),z.number().int().nonnegative(),z.null()])).optional()}).strict().parse(req.body);
  res.json(await scoped(db,actor,async tx=>{
   const current=(await tx.query('select * from app.form_recipients where id=$1 and organization_id=$2 for update',[r.id,r.organization_id])).rows[0];
   if(!current||current.revoked||current.token_hash!==key||new Date(current.expires_at).getTime()<=Date.now())throw new Problem(404,'This link is no longer valid.');
   if(current.submission_id)return {submitted:true};
   const f=(await tx.query('select * from app.form_versions where id=$1 and organization_id=$2',[r.form_id,r.organization_id])).rows[0];
   if(!input.submit)return {title:f.title,questions:f.questions.map(({correct,criteria,...q}:any)=>q),submitted:false};
   if(!simulated&&(!process.env.ANTHROPIC_API_KEY||!process.env.ANTHROPIC_MODEL)&&f.questions.some((q:any)=>q.kind==='written'))throw new Problem(503,'Written-response grading is not configured.');
   await checkClassStudent(tx,actor,r.class_id,r.student_id);
   const answers=input.answers??{},ids=new Set(f.questions.map((q:any)=>q.id));if(Object.keys(answers).some(id=>!ids.has(id)))throw new Problem(422,'Unknown question.');
   for(const q of f.questions){const answer=answers[q.id];if(q.kind==='choice'&&!(answer===null||answer===undefined||typeof answer==='number'&&answer<q.options.length))throw new Problem(422,'Invalid answer choice.');if(q.kind==='written'&&answer!==undefined&&typeof answer!=='string')throw new Problem(422,'Enter a written response.');}
   const id=randomUUID(),snapshot={title:f.title,form_id:f.id,questions:f.questions,answers},digest=hash(canonicalJson(snapshot));
   await tx.query("insert into app.submissions(id,organization_id,student_id,class_id,module_code,source,created_by,request_key,request_hash,digital_response,sha256) values($1,$2,$3,$4,$5,'digital',$6,$7,$8,$9::jsonb,$8)",[id,r.organization_id,r.student_id,r.class_id,'DF-'+f.id.slice(0,8),r.created_by,'digital:'+r.id,digest,json(snapshot)]);
   await tx.query('insert into app.jobs(id,organization_id,submission_id,rubric_id,simulated) values($1,$2,$3,$4,$5)',[randomUUID(),r.organization_id,id,f.rubric_id,simulated]);
   await tx.query('update app.form_recipients set submission_id=$1 where id=$2 and organization_id=$3',[id,r.id,r.organization_id]);await audit(tx,actor,'digital.submitted',id);return {submitted:true};
  }));
 }catch(e){next(e);}});
}
