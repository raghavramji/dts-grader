import path from 'node:path';
export function stagingOwnerUrl(){
  const secure=(url:URL)=>{url.searchParams.set('sslmode','verify-full');url.searchParams.set('sslrootcert',path.resolve(process.env.STAGING_DATABASE_CA_CERT??'supabase/prod-ca-2021.crt'));return url.toString();};
  if(process.env.MIGRATION_DATABASE_URL)return secure(new URL(process.env.MIGRATION_DATABASE_URL));
  if(!process.env.STAGING_DATABASE_PASSWORD)throw new Error('Add STAGING_DATABASE_PASSWORD to .env.staging.');
  const project=new URL(process.env.SUPABASE_URL!).hostname.split('.')[0];
  const host=process.env.STAGING_DATABASE_HOST;
  if(!host||!host.endsWith('.pooler.supabase.com'))throw new Error('Set the session pooler host from the project Connect dialog.');
  const url=new URL('postgresql://'+host+':5432/postgres');url.username='postgres.'+project;url.password=process.env.STAGING_DATABASE_PASSWORD;return secure(url);
}
