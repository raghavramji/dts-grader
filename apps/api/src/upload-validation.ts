import {PDFDocument} from 'pdf-lib';
import {Problem} from './domain.js';
export async function validateUpload(bytes:Buffer,mime:string){
 if(mime==='application/pdf'){
  try{const pdf=await PDFDocument.load(bytes,{throwOnInvalidObject:true,updateMetadata:false});if(pdf.isEncrypted||pdf.getPageCount()<1||pdf.getPageCount()>100)throw new Error();}
  catch{throw new Problem(422,'PDF must be readable, unencrypted, and contain 1–100 pages.');}return;
 }
 let width=0,height=0;
 if(mime==='image/png'){
  if(bytes.length>=33&&bytes.toString('ascii',12,16)==='IHDR'){width=bytes.readUInt32BE(16);height=bytes.readUInt32BE(20);}
 }else if(mime==='image/jpeg'){
  if(bytes.length<4||bytes.readUInt16BE(bytes.length-2)!==0xffd9)throw new Problem(422,'JPEG is incomplete.');
  let i=2;while(i+4<bytes.length){if(bytes[i++]!==255)break;while(bytes[i]===255)i++;const marker=bytes[i++];if(marker===0xda||marker===0xd9)break;const length=bytes.readUInt16BE(i);if(length<2||i+length>bytes.length)break;
   if([0xc0,0xc1,0xc2].includes(marker)&&length>=8){height=bytes.readUInt16BE(i+3);width=bytes.readUInt16BE(i+5);break;}i+=length;
  }
 }
 if(width<1||height<1||width>12000||height>12000||width*height>25_000_000)throw new Problem(422,'Image dimensions are invalid or exceed 25 megapixels / 12000 pixels per side.');
}
