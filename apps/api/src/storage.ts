import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
export interface Store { put(key: string, bytes: Buffer, mime: string): Promise<void>; get(key: string): Promise<Buffer>; remove(key: string): Promise<void> }
export function store(localDirectory?: string): Store {
  if (localDirectory) {
    const target = (key: string) => {
      if (!/^[a-zA-Z0-9/-]+$/.test(key) || key.includes('..')) throw new Error('Invalid object key');
      return path.join(localDirectory,key);
    };
    return { async put(key,bytes) { const file=target(key); await mkdir(path.dirname(file),{recursive:true}); await writeFile(file,bytes,{flag:'wx'}); },
      get: key => readFile(target(key)), async remove(key) { await unlink(target(key)).catch(e => {if(e.code!=='ENOENT') throw e;}); } };
  }
  const client = createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_SECRET_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
  const bucket = client.storage.from(process.env.SUPABASE_BUCKET ?? 'dts-private');
  return { async put(key,bytes,mime) { const {error}=await bucket.upload(key,bytes,{contentType:mime,upsert:false}); if(error) throw error; },
    async get(key) { const {data,error}=await bucket.download(key); if(error) throw error; return Buffer.from(await data.arrayBuffer()); },
    async remove(key) { const {error}=await bucket.remove([key]); if(error) throw error; } };
}
export function detectMime(bytes: Buffer) {
  if (bytes.subarray(0,5).toString() === '%PDF-') return 'application/pdf';
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes.subarray(0,3).equals(Buffer.from([255,216,255]))) return 'image/jpeg';
  return null;
}
