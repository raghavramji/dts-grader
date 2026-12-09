import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { readdir, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

export interface SQL { query(text: string, values?: any[]): Promise<{ rows: any[] }> }
export interface DB extends SQL { transaction<T>(fn: (tx: SQL) => Promise<T>): Promise<T>; close(): Promise<void>; embedded: boolean }

export async function database(url?: string, directory?: string): Promise<DB> {
  if (url) {
    let connection:URL;try{connection=new URL(url);}catch{throw new Error('Invalid database connection URL.');}
    if(!['localhost','127.0.0.1','[::1]'].includes(connection.hostname)&&connection.searchParams.get('sslmode')!=='verify-full')throw new Error('Remote database connections require sslmode=verify-full and a trusted CA certificate.');
    const pool = new pg.Pool({ connectionString: url, max: 8 });
    return { embedded: false, query: (q, v) => pool.query(q, v), close: () => pool.end(),
      async transaction(fn) {
        const client = await pool.connect();
        try { await client.query('begin'); const result = await fn(client); await client.query('commit'); return result; }
        catch (error) { await client.query('rollback'); throw error; }
        finally { client.release(); }
      }
    };
  }
  if (directory) await mkdir(directory, { recursive: true });
  const engine = new PGlite(directory);
  await engine.waitReady;
  return { embedded: true, query: (q, v) => engine.query(q, v), close: () => engine.close(),
    transaction: fn => engine.transaction(tx => fn({ query: (q, v) => tx.query(q, v) })) };
}

export async function migrate(db: DB) {
  await db.query('create schema if not exists app');
  await db.query('create table if not exists app.schema_migrations(name text primary key, applied_at timestamptz not null default now())');
  for (const name of (await readdir('supabase/migrations')).filter(n => n.endsWith('.sql')).sort()) {
    if ((await db.query('select name from app.schema_migrations where name=$1', [name])).rows.length) continue;
    const text = await readFile(path.join('supabase/migrations', name), 'utf8');
    await db.transaction(async tx => {
      // PGlite exec is needed for multi-statement migrations; production pg accepts simple queries.
      if (db.embedded) {
        // Split only at top-level semicolons, retaining dollar-quoted functions and DO blocks.
        for (const statement of splitSql(text)) await tx.query(statement);
      } else await tx.query(text);
      await tx.query('insert into app.schema_migrations(name) values($1)', [name]);
    });
  }
}

export function splitSql(text: string): string[] {
  const statements: string[] = []; let start = 0; let single = false; let dollar = false; let comment = false;
  for (let i = 0; i < text.length; i++) {
    if (comment) { if (text[i] === '\n') comment = false; continue; }
    if (!single && !dollar && text.slice(i, i + 2) === '--') { comment = true; i++; continue; }
    if (!single && text.slice(i, i + 2) === '$$') { dollar = !dollar; i++; continue; }
    if (!dollar && text[i] === "'") { if (single && text[i + 1] === "'") i++; else single = !single; }
    if (!single && !dollar && text[i] === ';') { const q = text.slice(start, i).trim(); if(q) statements.push(q); start = i + 1; }
  }
  const last = text.slice(start).trim(); if(last) statements.push(last); return statements;
}
