import {randomUUID} from 'node:crypto';
import type {Express,Request} from 'express';
import {PDFDocument} from 'pdf-lib';
import {z} from 'zod';
import type {DB,SQL} from './db.js';
import type {Store} from './storage.js';
import {audit,can,hash,json,Problem,scoped,uuid,type Actor} from './domain.js';
import {rubrics} from '../../../packages/grading/rubrics.js';
import {identityPrompt,identitySchema,matchIdentity,type RosterStudent} from '../../../packages/grading/identity.js';

import {checkClassStudent} from './classes.js';

export const MAX_SCAN_BYTES=20*1024*1024;
export type RecognitionModel=(content:unknown,system:string,maxTokens:number)=>Promise<{data:any;raw:any;request_id:string|null}>;
const scanInput=z.object({class_id:uuid.nullish(),module_code:z.string().refine(c=>Boolean(rubrics[c])),file:z.object({name:z.string().min(1).max(160),data:z.string().min(1).max(28_000_000)})});
const confirmation=z.object({expected_revision:z.number().int().nonnegative(),pages:z.array(z.object({page_id:uuid,student_id:uuid.nullable(),skip_reason:z.string().trim().max(500).optional()})).min(1).max(100)});
export async function parseScan(bytes:Buffer){
  if(bytes.length>MAX_SCAN_BYTES)throw new Problem(413,'Class scans must be 20 MB or smaller.');
  if(bytes.subarray(0,5).toString()!=='%PDF-')throw new Problem(422,'Upload a PDF with the student name on every page.');
  let document:PDFDocument,pageCount:number;
  try{document=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});pageCount=document.getPageCount();}catch{throw new Problem(422,'The PDF is damaged, password-protected, or unsupported.');}
  if(document.isEncrypted)throw new Problem(422,'Password-protected PDFs are not supported.');
  if(pageCount<1||pageCount>100)throw new Problem(422,'Class scans must contain 1–100 pages.');
  return document;
}
async function batchFor(tx:SQL,actor:Actor,id:string,lock=false){
  uuid.parse(id);const row=(await tx.query('select * from app.scan_batches where id=$1 and organization_id=$2'+(lock?' for update':''),[id,actor.organization_id])).rows[0];
  if(!row)throw new Problem(404,'Class scan not found.');return row;
}
export function scanRoutes(app:Express,db:DB,storage:Store,simulated:boolean){
  const read=(path:string,fn:(tx:SQL,a:Actor,req:Request)=>Promise<unknown>)=>app.get(path,async(req,res,next)=>{try{const actor=res.locals.actor as Actor;can(actor,'read');res.json(await scoped(db,actor,tx=>fn(tx,actor,req)));}catch(error){next(error);}});
  app.post('/v1/scan-batches',async(req,res,next)=>{
    let key:string|undefined;
    try{
      const actor=res.locals.actor as Actor;can(actor,'submit');
      if(!simulated&&(!process.env.ANTHROPIC_API_KEY||!process.env.ANTHROPIC_MODEL))throw new Problem(503,'Configure the server-side model before scanning a class.');
      const input=scanInput.parse(req.body),requestKey=z.string().min(8).max(100).parse(req.header('idempotency-key')),digest=hash(json(input));
      const existing=await scoped(db,actor,async tx=>(await tx.query('select id,request_hash from app.scan_batches where organization_id=$1 and created_by=$2 and request_key=$3',[actor.organization_id,actor.id,requestKey])).rows[0]);
      if(existing){if(existing.request_hash!==digest)throw new Problem(409,'Idempotency key was used with a different scan.');return res.json({id:existing.id});}
      if(!/^[A-Za-z0-9+/]+={0,2}$/.test(input.file.data))throw new Problem(422,'Invalid PDF encoding.');
      const bytes=Buffer.from(input.file.data,'base64'),document=await parseScan(bytes),id=randomUUID();key=actor.organization_id+'/scans/'+id+'/original';
      await storage.put(key,bytes,'application/pdf');
      await scoped(db,actor,async tx=>{
        await tx.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[actor.organization_id]);
        if(input.class_id)await checkClassStudent(tx,actor,input.class_id);
        const quota=(await tx.query("select count(*)::int as n from app.scan_batches where organization_id=$1 and created_at>now()-interval '1 day'",[actor.organization_id])).rows[0];
        if(quota.n>=20)throw new Problem(429,'Daily class scan limit reached.');
        await tx.query(`insert into app.scan_batches(id,organization_id,created_by,module_code,original_name,object_key,sha256,page_count,simulated,request_key,request_hash,class_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[id,actor.organization_id,actor.id,input.module_code,input.file.name,key,hash(bytes),document.getPageCount(),simulated,requestKey,digest,input.class_id??null]);
        await audit(tx,actor,'class_scan.uploaded',id,{pages:document.getPageCount(),simulated});
      });res.status(202).json({id});
    }catch(error:any){if(key)await storage.remove(key).catch(()=>{});if(error.code==='23505')return next(new Problem(409,'This scan is already being processed.'));next(error);}
  });
  read('/v1/scan-batches',async(tx,a)=>({items:(await tx.query(`select b.id,b.module_code,b.original_name,b.page_count,b.status,b.error_code,b.created_at,b.simulated,
    (select count(*)::int from app.scan_pages p where p.batch_id=b.id and p.organization_id=b.organization_id and p.status<>'pending') as analyzed_pages
    from app.scan_batches b where b.organization_id=$1 order by b.created_at desc limit 50`,[a.organization_id])).rows}));
  read('/v1/scan-batches/:id',async(tx,a,req)=>{
    const batch=await batchFor(tx,a,String(req.params.id));const {object_key,request_hash,request_key,lease_token,...publicBatch}=batch;
    const pages=(await tx.query(`select p.id,p.page_number,p.extracted_name,p.extracted_code,p.legibility,p.match_kind,p.suggested_student_id,p.candidates,p.status,p.skip_reason,
      p.submission_id,st.name as confirmed_name from app.scan_pages p left join app.submissions s on s.id=p.submission_id and s.organization_id=p.organization_id
      left join app.students st on st.id=s.student_id and st.organization_id=s.organization_id where p.batch_id=$1 and p.organization_id=$2 order by p.page_number`,[batch.id,a.organization_id])).rows;
    const worksheets=(await tx.query(`select s.id as submission_id,st.name as student_name,st.code as student_code,array_agg(p.page_number order by p.page_number) as page_numbers
      from app.submissions s join app.students st on st.id=s.student_id and st.organization_id=s.organization_id
      join app.scan_pages p on p.submission_id=s.id and p.batch_id=s.scan_batch_id and p.organization_id=s.organization_id
      where s.scan_batch_id=$1 and s.organization_id=$2 group by s.id,st.name,st.code order by min(p.page_number)`,[batch.id,a.organization_id])).rows;
    return {...publicBatch,pages,worksheets};
  });
  read('/v1/scan-batches/:id/pages/:pageId',async(tx,a,req)=>{
    const batch=await batchFor(tx,a,String(req.params.id));uuid.parse(req.params.pageId);
    const page=(await tx.query('select object_key,page_number from app.scan_pages where id=$1 and batch_id=$2 and organization_id=$3',[req.params.pageId,batch.id,a.organization_id])).rows[0];
    if(!page)throw new Problem(404,'Scanned page not found.');await audit(tx,a,'class_scan.page_downloaded',String(req.params.pageId));
    return {content_type:'application/pdf',name:'worksheet-page-'+page.page_number+'.pdf',data:(await storage.get(page.object_key)).toString('base64')};
  });
  app.post('/v1/scan-batches/:id/confirm',async(req,res,next)=>{
    const prepared:{id:string;student_id:string;pages:any[];key:string;sha256:string}[]=[];let saved=false;
    try{
      const actor=res.locals.actor as Actor;can(actor,'submit');const input=confirmation.parse(req.body);
      const plan=await scoped(db,actor,async tx=>{
        const batch=await batchFor(tx,actor,String(req.params.id));
        if(batch.status==='committed')return {batch,pages:[],groups:new Map<string,any[]>()};
        if(batch.status!=='review'||batch.revision!==input.expected_revision)throw new Problem(409,'This scan changed or is still processing. Refresh the review.');
        const pages=(await tx.query('select * from app.scan_pages where batch_id=$1 and organization_id=$2 order by page_number',[batch.id,actor.organization_id])).rows;
        if(input.pages.length!==batch.page_count||pages.length!==batch.page_count||new Set(input.pages.map(p=>p.page_id)).size!==batch.page_count)throw new Problem(422,'Every scanned page needs one student assignment or an explicit skip reason.');
        const ids=new Set(pages.map(p=>p.id)),groups=new Map<string,any[]>();
        for(const selection of input.pages){
          if(!ids.has(selection.page_id))throw new Problem(422,'A page does not belong to this scan.');
          if(!selection.student_id){if(!selection.skip_reason||selection.skip_reason.length<5)throw new Problem(422,'Skipped pages require a reason of at least five characters.');continue;}
          const group=groups.get(selection.student_id)??[];group.push(pages.find(p=>p.id===selection.page_id)!);groups.set(selection.student_id,group);
        }
        if(!groups.size)throw new Problem(422,'Assign at least one page to a student.');
        for(const id of groups.keys())if(!(await tx.query('select id from app.students where id=$1 and organization_id=$2',[id,actor.organization_id])).rows.length)throw new Problem(404,'Assigned student not found.');
        return {batch,pages,groups};
      });
      if(plan.batch.status==='committed')return res.json({id:plan.batch.id,already_committed:true});
      // Merge and upload outside the database lock. The revision is checked again at commit.
      const original=await storage.get(plan.batch.object_key);if(hash(original)!==plan.batch.sha256)throw new Problem(422,'The original scan checksum does not match.');
      const source=await parseScan(original);
      for(const [student_id,pages] of plan.groups){
        pages.sort((a,b)=>a.page_number-b.page_number);
        const pdf=await PDFDocument.create();for(const page of await pdf.copyPages(source,pages.map(p=>p.page_number-1)))pdf.addPage(page);
        const bytes=Buffer.from(await pdf.save());if(bytes.length>MAX_SCAN_BYTES)throw new Problem(413,'A combined student worksheet exceeds 20 MB.');
        const id=randomUUID(),key=actor.organization_id+'/scans/'+plan.batch.id+'/worksheets/'+id;
        prepared.push({id,student_id,pages,key,sha256:hash(bytes)});await storage.put(key,bytes,'application/pdf');
      }
      const result=await scoped(db,actor,async tx=>{
        const batch=await batchFor(tx,actor,plan.batch.id,true);
        if(batch.status==='committed')return {id:batch.id,already_committed:true};
        if(batch.status!=='review'||batch.revision!==input.expected_revision)throw new Problem(409,'This scan changed. Refresh the review.');
        await tx.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[actor.organization_id]);
        const quota=(await tx.query("select count(*)::int as n from app.submissions where organization_id=$1 and created_at>now()-interval '1 day'",[actor.organization_id])).rows[0];
        if(batch.class_id)for(const group of prepared)await checkClassStudent(tx,actor,batch.class_id,group.student_id);
        if(quota.n+prepared.length>1000)throw new Problem(429,'This batch would exceed the daily worksheet limit.');
        for(const group of prepared){
          await tx.query(`insert into app.submissions(id,organization_id,student_id,module_code,source,original_name,object_key,content_type,sha256,created_by,request_key,request_hash,scan_batch_id,scan_page_id,class_id)
            values($1,$2,$3,$4,'upload',$5,$6,'application/pdf',$7,$8,$9,$10,$11,$12,$13)`,[group.id,actor.organization_id,group.student_id,batch.module_code,'worksheet-'+batch.module_code+'-pages-'+group.pages.map(p=>p.page_number).join('-')+'.pdf',group.key,group.sha256,actor.id,'scan:'+batch.id+':'+group.student_id,batch.sha256,batch.id,group.pages[0].id,batch.class_id]);
          await tx.query('insert into app.jobs(id,organization_id,submission_id,rubric_id,simulated) values($1,$2,$3,$4,$5)',[randomUUID(),actor.organization_id,group.id,batch.module_code+'-v1',batch.simulated]);
          for(const page of group.pages)await tx.query("update app.scan_pages set status='submitted',submission_id=$1 where id=$2 and organization_id=$3",[group.id,page.id,actor.organization_id]);
        }
        const skipped=input.pages.filter(p=>!p.student_id);
        for(const page of skipped)await tx.query("update app.scan_pages set status='skipped',skip_reason=$1 where id=$2 and organization_id=$3",[page.skip_reason,page.page_id,actor.organization_id]);
        await tx.query("update app.scan_batches set status='committed',revision=revision+1,committed_at=now() where id=$1 and organization_id=$2",[batch.id,actor.organization_id]);
        const counts={submitted:prepared.length,assigned_pages:plan.pages.length-skipped.length,skipped:skipped.length};
        await audit(tx,actor,'class_scan.confirmed',batch.id,counts);return {id:batch.id,...counts,already_committed:false};
      });
      saved=!result.already_committed;res.json(result);
    }catch(error){next(error);}finally{if(!saved)for(const file of prepared)await storage.remove(file.key).catch(()=>{});}
  });
}

export async function runScanBatch(db:DB,storage:Store,model?:RecognitionModel,simulatedOnly=false){
  const token=randomUUID();
  const batch=await db.transaction(async tx=>{
    await tx.query("update app.scan_batches set status='failed',error_code='recognition_attempts_exhausted' where status='analyzing' and lease_until<now() and attempts>=3");
    return (await tx.query(`with candidate as(select id from app.scan_batches where attempts<3 and ($2::boolean=false or simulated=true) and
      ((status='queued' and next_attempt_at<=now()) or(status='analyzing' and lease_until<now())) order by created_at,id for update skip locked limit 1)
      update app.scan_batches b set status='analyzing',attempts=b.attempts+1,lease_token=$1,lease_until=now()+interval '180 seconds',error_code=null from candidate c where b.id=c.id returning b.*`,[token,simulatedOnly])).rows[0];
  });
  if(!batch)return false;
  const heartbeat=setInterval(()=>{void db.query("update app.scan_batches set lease_until=now()+interval '180 seconds' where id=$1 and lease_token=$2 and status='analyzing' and lease_until>now()",[batch.id,token]).catch(()=>{});},30000);
  const stillOwned=async(tx:SQL)=>(await tx.query("select id from app.scan_batches where id=$1 and lease_token=$2 and status='analyzing' and lease_until>now() for update",[batch.id,token])).rows.length>0;
  try{
    const original=await storage.get(batch.object_key);if(hash(original)!==batch.sha256)throw new Problem(422,'scan_checksum_mismatch');
    const document=await parseScan(original),roster=(await db.query(`select s.id,s.name,s.code from app.students s where organization_id=$1 and ($2::uuid is null or exists(select 1 from app.class_enrollments e where e.organization_id=s.organization_id and e.student_id=s.id and e.class_id=$2 and e.active)) order by code`,[batch.organization_id,batch.class_id])).rows as RosterStudent[];
    for(let index=0;index<document.getPageCount();index++){
      let page=(await db.query('select * from app.scan_pages where batch_id=$1 and page_number=$2 and organization_id=$3',[batch.id,index+1,batch.organization_id])).rows[0];
      if(page?.status==='ready')continue;
      if(!page){
        const pdf=await PDFDocument.create(),[copied]=await pdf.copyPages(document,[index]);pdf.addPage(copied);
        const bytes=Buffer.from(await pdf.save()),id=randomUUID(),key=batch.organization_id+'/scans/'+batch.id+'/'+id;
        await storage.put(key,bytes,'application/pdf');
        let accepted=false;
        try{accepted=await db.transaction(async tx=>{
          if(!await stillOwned(tx))return false;
          await tx.query('insert into app.scan_pages(id,organization_id,batch_id,page_number,object_key,sha256) values($1,$2,$3,$4,$5,$6)',[id,batch.organization_id,batch.id,index+1,key,hash(bytes)]);return true;
        });}finally{if(!accepted)await storage.remove(key).catch(()=>{});}
        if(!accepted)return true;
        page={id,object_key:key,sha256:hash(bytes)};
      }
      const bytes=await storage.get(page.object_key);
      if(hash(bytes)!==page.sha256)throw new Problem(422,'scan_page_checksum_mismatch');
      let recognition:{data:any;raw:any;request_id:string|null};
      if(batch.simulated){const student=roster[index];recognition={data:{name:student?.name??null,student_code:student?.code??null,legibility:student?'clear':'missing',note:'SIMULATED name recognition; this is not a reading of the uploaded PDF.'},raw:{model:'simulated'},request_id:null};}
      else{
        if(!model)throw new Problem(503,'recognition_not_configured');
        recognition=await model([{type:'document',source:{type:'base64',media_type:'application/pdf',data:bytes.toString('base64')}},{type:'text',text:'Read the student name and student code, if present. Do not infer identity from handwriting style.'}],identityPrompt,700);
      }
      const identity=identitySchema.parse(recognition.data),match=matchIdentity(identity,roster);
      const updated=await db.transaction(async tx=>{
        if(!await stillOwned(tx))return false;
        await tx.query(`update app.scan_pages set extracted_name=$1,extracted_code=$2,legibility=$3,match_kind=$4,suggested_student_id=$5,candidates=$6::jsonb,recognition=$7::jsonb,status='ready' where id=$8 and organization_id=$9`,
          [identity.name,identity.student_code,identity.legibility,batch.simulated?'simulated':match.kind,match.suggested,json(match.candidates),json({...recognition,prompt_version:'name-v1'}),page.id,batch.organization_id]);return true;
      });if(!updated)return true;
    }
    await db.transaction(async tx=>{
      if(!await stillOwned(tx))return;
      const count=(await tx.query("select count(*)::int as n from app.scan_pages where batch_id=$1 and organization_id=$2 and status='ready'",[batch.id,batch.organization_id])).rows[0];
      if(count.n!==batch.page_count)throw new Error('Page coverage mismatch');
      await tx.query("update app.scan_batches set status='review',revision=revision+1,lease_until=null where id=$1",[batch.id]);
    });
  }catch(error:any){
    const retry=!(error instanceof Problem)&&error.retryable!==false&&batch.attempts<3;
    const code=error instanceof Problem?error.message:error instanceof z.ZodError?'invalid_name_recognition':error.code??'scan_processing_failed';
    await db.query(`update app.scan_batches set status=$1,error_code=$2,lease_until=null,next_attempt_at=now()+interval '15 seconds'*$3 where id=$4 and lease_token=$5 and status='analyzing' and lease_until>now()`,[retry?'queued':'failed',code,2**batch.attempts,batch.id,token]);
  }finally{clearInterval(heartbeat);}
  return true;
}
