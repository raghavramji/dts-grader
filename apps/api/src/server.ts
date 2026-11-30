import path from 'node:path';
import {config} from './config.js';
import {database,migrate} from './db.js';
import {store} from './storage.js';
import {createApp} from './app.js';
import {startWorker} from './worker.js';
import {seedDemo} from '../../../scripts/setup.js';
const settings=config();
if(!settings.demo&&settings.runWorker)throw new Error('Production uses a separate worker process with WORKER_DATABASE_URL. Set RUN_WORKER=false.');
const db=await database(settings.databaseUrl,settings.demo?path.join(settings.dataDir,'postgres'):undefined);
if(settings.demo){await migrate(db);await seedDemo(db);}
else{
  const role=(await db.query('select current_user as name,rolsuper,rolbypassrls from pg_roles where rolname=current_user')).rows[0];
  if(role.name!=='dts_api'||role.rolsuper||role.rolbypassrls)throw new Error('DATABASE_URL must use the restricted dts_api role.');
}
const storage=store(settings.demo?path.join(settings.dataDir,'files'):undefined);
const app=createApp(db,storage,{...settings,dashboard:settings.demo?'apps/dashboard':undefined});
const server=app.listen(settings.port,settings.host,()=>console.log(`DTS Grader ${settings.demo?(settings.simulated?'LOCAL DEMO (simulated AI)':'LOCAL (live AI)'):'API'}: http://${settings.host}:${settings.port}`));
const stop=settings.runWorker?startWorker(db,storage,settings.simulated):async()=>{};
let closing=false;async function shutdown(){if(closing)return;closing=true;const drained=new Promise<void>(resolve=>server.close(()=>resolve()));await stop();await drained;await db.close();process.exit(0);}
process.on('SIGINT',()=>void shutdown());process.on('SIGTERM',()=>void shutdown());
