import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {PDFDocument} from 'pdf-lib';
import {z} from 'zod';
import {callModel} from '../apps/api/src/worker.js';
import {identityPrompt,identitySchema} from '../packages/grading/identity.js';
import {extractionPrompt,extractionSchema,scoreMcq} from '../packages/grading/pipeline.js';
import {rubrics} from '../packages/grading/rubrics.js';
if(!process.argv.includes('--synthetic-only'))throw new Error('Pass --synthetic-only. This check only uses the bundled fictional sample.');
const report:any={synthetic_only:true,model:process.env.ANTHROPIC_MODEL,checks:[],created_at:new Date().toISOString()};
const original=await PDFDocument.load(await readFile('output/pdf/synthetic-class-saving-g1.pdf'));
const block=async(indices:number[])=>{const pdf=await PDFDocument.create();for(const page of await pdf.copyPages(original,indices))pdf.addPage(page);return {type:'document',source:{type:'base64',media_type:'application/pdf',data:Buffer.from(await pdf.save()).toString('base64')}};};
try{
 const identity=identitySchema.parse((await callModel([await block([0]),{type:'text',text:'Read the student name.'}],identityPrompt,700)).data);
 report.checks.push({check:'visible_name',passed:identity.name?.toLowerCase()==='jordan ellis',actual:identity.name,expected:'Jordan Ellis'});
 const extracted=extractionSchema.parse((await callModel([await block([0,2]),{type:'text',text:'Transcribe the complete two-page worksheet.'}],extractionPrompt,2400,raw=>{report.extraction_response=raw;})).data);
 const mcq=scoreMcq(extracted,rubrics.G1),score=mcq.reduce((n,q)=>n+q.earned,0);
 report.checks.push({check:'scanned_mcq',passed:score===3,actual:score,expected:3});
 report.checks.push({check:'continuation_page',passed:/20/.test(extracted.frq)&&/college/i.test(extracted.frq)&&/car/i.test(extracted.frq),actual:extracted.frq});
 const answer='I would save 20% of my earnings so I can pay unexpected costs without borrowing. My goals are college, a used car, and family travel.';
 const grade=z.object({score:z.number().int().min(0).max(3),feedback:z.string()}).parse((await callModel(JSON.stringify({answer}),`Grade this fictional written answer. Criteria: ${rubrics.G1.criteria}. Return only JSON {"score":integer,"feedback":"brief explanation"}. Maximum 3.`,1000)).data);
 report.checks.push({check:'written_response',passed:grade.score===3,actual:grade.score,expected:3,feedback:grade.feedback});
}catch(error:any){report.error=error.code??error.name??'evaluation_failed';process.exitCode=1;}
await mkdir('.data',{recursive:true});await writeFile('.data/live-evaluation.json',JSON.stringify(report,null,2));
for(const check of report.checks)console.log((check.passed?'PASS':'REVIEW')+': '+check.check);
if(report.error)console.log('Live evaluation stopped: '+report.error);
if(report.checks.some((c:any)=>!c.passed))process.exitCode=1;
console.log('Synthetic evaluation evidence saved to .data/live-evaluation.json. This is a small smoke test, not a handwriting accuracy benchmark.');
