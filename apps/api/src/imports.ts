import { z } from 'zod';
import { rubrics } from '../../../packages/grading/rubrics.js';
import { scoreInput, Problem } from './domain.js';
export const importInput = z.discriminatedUnion('format',[
  z.object({format:z.literal('json'),records:z.array(z.record(z.string(),z.unknown())).min(1).max(1000)}),
  z.object({format:z.literal('csv'),text:z.string().min(1).max(2_000_000)})
]);
export type ImportRow = {row:number; original:unknown; name:string; code:string; date:string; scores?:z.infer<typeof scoreInput>; errors:string[]};
export function prepareImport(input:z.infer<typeof importInput>):ImportRow[] {
  let records:Record<string,unknown>[];
  try{records=input.format==='json'?input.records:parseCsv(input.text);}
  catch{throw new Problem(422,'Invalid CSV. Check column counts and quoted fields.');}
  if(!records.length||records.length>1000)throw new Problem(422,'Import between 1 and 1,000 records per batch.');
  return records.map((r,index)=>{
    const errors:string[]=[],name=String(r.studentName??r.Student??'').trim(),code=String(r.rubricKey??r.Module??'').trim(),date=String(r.date??r.Date??'');
    if(!name||name.length>120)errors.push('Student name is missing or too long.');
    if(!rubrics[code])errors.push('Unknown module.');
    if(!/^\d{4}-\d{2}-\d{2}T/.test(date)||!Number.isFinite(Date.parse(date)))errors.push('Date must be an ISO timestamp.');
    const n=(key:string,csv:string)=>{const v=r[key]??r[csv];return v===''||v==null?NaN:Number(v);};
    const parsed=scoreInput.safeParse({mcq_score:n('mcqScore','MCQ Score'),mcq_max:n('mcqMax','MCQ Max'),frq_score:n('frqScore','FRQ Score'),frq_max:n('frqMax','FRQ Max'),feedback:r.feedback??r.Feedback??''});
    if(!parsed.success)errors.push('Invalid scores or maximum points.');
    else for(const [key,csv,expected] of [['totalScore','Total',parsed.data.mcq_score+parsed.data.frq_score],['totalMax','Max',parsed.data.mcq_max+parsed.data.frq_max]] as const)
      if((r[key]??r[csv])!==undefined&&n(key,csv)!==expected)errors.push(`${csv} does not match component scores.`);
    return {row:index+1,original:r,name,code,date,scores:parsed.success?parsed.data:undefined,errors};
  });
}

// Bounded RFC 4180-style CSV parser: quoted commas, escaped quotes, and multiline fields.
export function parseCsv(text:string):Record<string,string>[] {
  text=text.replace(/^\uFEFF/,'');const rows:string[][]=[];let row:string[]=[],field='',quoted=false,closed=false;
  const cell=()=>{row.push(field);field='';closed=false;};
  const line=()=>{cell();if(row.some(v=>v!==''))rows.push(row);row=[];if(rows.length>1001)throw new Error('Too many rows');};
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;}
    else if(c==='"'){if(field||closed)throw new Error('Unexpected quote');quoted=true;}
    else if(c===',')cell();
    else if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;line();}
    else{if(closed)throw new Error('Text after quote');field+=c;}
    if(field.length>20000)throw new Error('Field too long');
  }
  if(quoted)throw new Error('Unclosed quote');if(field||row.length||closed)line();
  const headers=rows.shift()?.map(v=>v.trim());if(!headers?.length||new Set(headers).size!==headers.length||headers.some(v=>!v))throw new Error('Invalid header');
  return rows.map(values=>{if(values.length!==headers.length)throw new Error('Column mismatch');return Object.fromEntries(headers.map((h,i)=>[h,values[i]]));});
}
