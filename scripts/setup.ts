import {randomUUID} from 'node:crypto';
import type {DB} from '../apps/api/src/db.js';
import {demoOrg,demoUser} from '../apps/api/src/auth.js';
import {rubrics} from '../packages/grading/rubrics.js';
export async function seedRubrics(db:DB){
  for(const [code,definition]of Object.entries(rubrics))await db.query('insert into app.rubrics(id,code,version,name,definition) values($1,$2,1,$3,$4::jsonb) on conflict(id) do nothing',[code+'-v1',code,definition.name,JSON.stringify(definition)]);
}
export async function seedDemo(db:DB){
  await seedRubrics(db);
  await db.transaction(async tx=>{
    await tx.query('insert into app.organizations(id,name) values($1,$2) on conflict do nothing',[demoOrg,'Dollars to Scholars · Demo']);
    await tx.query('insert into app.users(id,name,site_id,subject) values($1,$2,$3,$4) on conflict do nothing',[demoUser,'Demo administrator','local-demo','1']);
    await tx.query("insert into app.memberships(organization_id,user_id,role) values($1,$2,'admin') on conflict do nothing",[demoOrg,demoUser]);
    if((await tx.query('select id from app.students where organization_id=$1 limit 1',[demoOrg])).rows.length)return;
    const names=['Jordan Ellis','Maya Chen','Alex Morgan','Sam Rivera'];
    for(let i=0;i<names.length;i++){
      const student=randomUUID();await tx.query('insert into app.students(id,organization_id,code,name) values($1,$2,$3,$4)',[student,demoOrg,'DTS-DEMO-'+String(i+1).padStart(3,'0'),names[i]]);
      for(let j=0;j<2;j++){
        const module=j?'G2':'G1',submission=randomUUID(),result=randomUUID(),mcq=(i+j)%2?2:3,max=j?2:3,frq=Math.max(1,max-(i%2));
        await tx.query(`insert into app.submissions(id,organization_id,student_id,module_code,source,created_by,request_key,request_hash,attempt_at) values($1,$2,$3,$4,'demo',$5,$6,'demo',now()-interval '1 day'*$7)`,[submission,demoOrg,student,module,demoUser,'seed:'+i+':'+j,4-i+j]);
        await tx.query(`insert into app.results(id,organization_id,submission_id,version,source,detail_level,mcq_score,mcq_max,frq_score,frq_max,feedback,provenance) values($1,$2,$3,1,'import','summary_only',$4,3,$5,$6,$7,$8::jsonb)`,[result,demoOrg,submission,mcq,frq,max,'Synthetic sample result. Upload a worksheet to explore the review workflow.',JSON.stringify({demo:true,legacy_name:names[i]})]);
        if(i<3)await tx.query('update app.submissions set published_result_id=$1 where id=$2',[result,submission]);
      }
    }
  });
}
