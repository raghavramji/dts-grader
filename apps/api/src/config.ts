import path from 'node:path';
export function config() {
  const mode = process.env.APP_MODE ?? (process.env.NODE_ENV === 'production' ? 'production' : 'demo');
  if (!['demo','production'].includes(mode)) throw new Error('APP_MODE must be demo or production');
  const demo = mode === 'demo';
  const localAI=process.env.LOCAL_AI_MODE??'simulated';
  if(!['simulated','live'].includes(localAI))throw new Error('LOCAL_AI_MODE must be simulated or live');
  const simulated=demo&&localAI!=='live';
  if(demo&&!simulated&&(!process.env.ANTHROPIC_API_KEY||!process.env.ANTHROPIC_MODEL))throw new Error('Local live AI requires ANTHROPIC_API_KEY and ANTHROPIC_MODEL. Provider calls may incur charges.');
  const host = process.env.HOST ?? (demo ? '127.0.0.1' : '0.0.0.0');
  if (demo && (process.env.NODE_ENV === 'production' || !['127.0.0.1','localhost','::1'].includes(host)))
    throw new Error('Demo mode is restricted to a local development host.');
  if (demo && process.env.DATABASE_URL) throw new Error('Demo mode uses its own local database; unset DATABASE_URL.');
  if (!demo) for (const key of ['DATABASE_URL','SUPABASE_URL','SUPABASE_SECRET_KEY','WORDPRESS_SITE_ID','WORDPRESS_SECRET'])
    if (!process.env[key]) throw new Error(`Production requires ${key}`);
  if (!demo && (process.env.WORDPRESS_SECRET?.length ?? 0) < 32) throw new Error('WORDPRESS_SECRET must be at least 32 characters');
  const previousSecret=process.env.WORDPRESS_PREVIOUS_SECRET,previousSecretExpiresAt=Date.parse(process.env.WORDPRESS_PREVIOUS_SECRET_EXPIRES_AT??'');
  if(previousSecret&&(previousSecret.length<32||!Number.isFinite(previousSecretExpiresAt)))throw new Error('Previous signing secret requires at least 32 characters and an ISO expiry timestamp.');
  return { demo, simulated, host, port: Number(process.env.PORT ?? 3100), dataDir: path.resolve(process.env.DATA_DIR ?? '.data'),
    databaseUrl: process.env.DATABASE_URL, siteId: process.env.WORDPRESS_SITE_ID ?? '', secret: process.env.WORDPRESS_SECRET ?? '',
    previousSecret,previousSecretExpiresAt,runWorker: demo || process.env.RUN_WORKER === 'true' };
}
