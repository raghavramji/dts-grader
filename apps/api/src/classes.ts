import {randomUUID} from 'node:crypto';
import type {Express,Request} from 'express';
import {z} from 'zod';
import type {DB,SQL} from './db.js';
import {audit,can,csvCell,Problem,scoped,uuid,type Actor} from './domain.js';

export async function ownClass(tx:SQL,a:Actor,id:string,lock=false){
  uuid.parse(id);const row=(await tx.query('select * from app.classes where id=$1 and organization_id=$2'+(lock?' for update':''),[id,a.organization_id])).rows[0];
  if(!row)throw new Problem(404,'Class not found.');return row;
}
export async function checkClassStudent(tx:SQL,a:Actor,classId:string,studentId?:string){
  const cls=await ownClass(tx,a,classId,true);if(cls.archived)throw new Problem(409,'This class is archived.');
  if(studentId&&!(await tx.query('select student_id from app.class_enrollments where organization_id=$1 and class_id=$2 and student_id=$3 and active',[a.organization_id,classId,studentId])).rows.length)throw new Problem(422,'Assign a student enrolled in this class.');
}
export function classRoutes(app:Express,db:DB){
  const route=(method:'get'|'post',path:string,permission:'read'|'submit',fn:(tx:SQL,a:Actor,req:Request)=>Promise<unknown>)=>app[method](path,async(req,res,next)=>{
    try{const a=res.locals.actor as Actor;can(a,permission);res.json(await scoped(db,a,tx=>fn(tx,a,req)));}catch(e){next(e);}
  });
  route('get','/v1/classes','read',async(tx,a)=>({items:(await tx.query(`select c.*,(select count(*)::int from app.class_enrollments e where e.class_id=c.id and e.organization_id=c.organization_id and e.active) as students from app.classes c where organization_id=$1 order by archived,name,id`,[a.organization_id])).rows}));
  const info=z.object({name:z.string().trim().min(1).max(120),term:z.string().trim().max(120).default('')});
  route('post','/v1/classes','submit',async(tx,a,req)=>{
    const input=info.parse(req.body),id=randomUUID();const row=(await tx.query('insert into app.classes(id,organization_id,name,term,created_by) values($1,$2,$3,$4,$5) returning *',[id,a.organization_id,input.name,input.term,a.id])).rows[0];await audit(tx,a,'class.created',id);return row;
  });
  route('get','/v1/classes/:id','read',async(tx,a,req)=>{
    const cls=await ownClass(tx,a,String(req.params.id));return {...cls,enrollments:(await tx.query('select e.student_id,e.active,s.name,s.code from app.class_enrollments e join app.students s on s.id=e.student_id and s.organization_id=e.organization_id where e.organization_id=$1 and e.class_id=$2 order by s.name,s.id',[a.organization_id,cls.id])).rows};
  });
  route('post','/v1/classes/:id','submit',async(tx,a,req)=>{
    const input=info.extend({archived:z.boolean(),expected_revision:z.number().int().nonnegative()}).parse(req.body),cls=await ownClass(tx,a,String(req.params.id),true);
    if(cls.revision!==input.expected_revision)throw new Problem(409,'Class changed. Reload before saving.');
    await tx.query('update app.classes set name=$1,term=$2,archived=$3,revision=revision+1 where id=$4 and organization_id=$5',[input.name,input.term,input.archived,cls.id,a.organization_id]);await audit(tx,a,'class.updated',cls.id);return {ok:true};
  });
  route('post','/v1/classes/:id/enrollments','submit',async(tx,a,req)=>{
    const input=z.object({expected_revision:z.number().int().nonnegative(),changes:z.array(z.object({student_id:uuid,active:z.boolean()})).min(1).max(500)}).parse(req.body),cls=await ownClass(tx,a,String(req.params.id),true);
    if(cls.archived)throw new Problem(409,'Restore the class before changing enrollment.');
    if(cls.revision!==input.expected_revision)throw new Problem(409,'Enrollment changed. Reload before saving.');
    if(new Set(input.changes.map(c=>c.student_id)).size!==input.changes.length)throw new Problem(422,'Duplicate enrollment change.');
    for(const change of input.changes){
      if(!(await tx.query('select id from app.students where id=$1 and organization_id=$2',[change.student_id,a.organization_id])).rows.length)throw new Problem(404,'Student not found.');
      await tx.query('insert into app.class_enrollments(organization_id,class_id,student_id,active) values($1,$2,$3,$4) on conflict(organization_id,class_id,student_id) do update set active=excluded.active',[a.organization_id,cls.id,change.student_id,change.active]);
    }
    await tx.query('update app.classes set revision=revision+1 where id=$1 and organization_id=$2',[cls.id,a.organization_id]);await audit(tx,a,'class.enrollment_changed',cls.id,{changes:input.changes.length});return {ok:true};
  });
  async function report(tx:SQL,a:Actor,req:Request){
    const cls=await ownClass(tx,a,String(req.params.id)),module=z.string().max(20).parse(req.query.module??'');
    const rows=(await tx.query(`with attempts as (
      select s.student_id,s.id,s.published_result_id,r.id as result_id,
      case when j.status in ('queued','running','retry_wait') then 'processing' when j.status='failed' then 'failed' when r.id is null then 'missing' when r.id=s.published_result_id then 'published' else 'draft' end as status,
      case when p.id is not null then 100.0*(p.mcq_score+p.frq_score)/(p.mcq_max+p.frq_max) end as published_percent
      from app.submissions s
      left join lateral(select id from app.results where organization_id=s.organization_id and submission_id=s.id order by version desc limit 1) r on true
      left join lateral(select status from app.jobs where organization_id=s.organization_id and submission_id=s.id order by created_at desc,id desc limit 1) j on true
      left join app.results p on p.id=s.published_result_id and p.organization_id=s.organization_id
      where s.organization_id=$1 and s.class_id=$2 and ($3='' or s.module_code=$3)
    ) select st.id as student_id,st.name,st.code,e.active,
      count(t.id)::int as attempts,count(t.result_id)::int as saved_results,
      count(t.published_result_id)::int as published,
      count(*) filter(where t.status='draft')::int as drafts,
      count(*) filter(where t.status='processing')::int as processing,
      count(*) filter(where t.status='failed')::int as failed,
      count(*) filter(where t.status='missing')::int as missing,
      round(avg(t.published_percent),1)::float as published_average
      from app.class_enrollments e join app.students st on st.organization_id=e.organization_id and st.id=e.student_id
      left join attempts t on t.student_id=e.student_id
      where e.organization_id=$1 and e.class_id=$2
      group by st.id,st.name,st.code,e.active having e.active or count(t.id)>0 order by st.name,st.id`,[a.organization_id,cls.id,module])).rows;
    return {class:cls,module,items:rows,totals:rows.reduce((sum,r)=>{for(const key of ['attempts','saved_results','published','drafts','processing','failed','missing'])sum[key]+=r[key];return sum;},{attempts:0,saved_results:0,published:0,drafts:0,processing:0,failed:0,missing:0} as Record<string,number>)};
  }
  route('get','/v1/classes/:id/report','read',report);
  route('get','/v1/classes/:id/export','read',async(tx,a,req)=>{
    if(a.role==='viewer')throw new Problem(403,'Export permission is required.');
    const data=await report(tx,a,req),keys=['code','name','active','attempts','saved_results','published','drafts','processing','failed','missing','published_average'];
    await audit(tx,a,'class.report_exported',data.class.id);
    return {csv:[keys.map(csvCell).join(','),...data.items.map(row=>keys.map(k=>csvCell(row[k])).join(','))].join('\r\n'),count:data.items.length};
  });
}
