import {config} from '../apps/api/src/config.js';
import {database,migrate} from '../apps/api/src/db.js';
import {seedDemo} from './setup.js';
import path from 'node:path';
const settings=config();if(!settings.demo)throw new Error('Demo seeds are only allowed in local demo mode.');
const db=await database(undefined,path.join(settings.dataDir,'postgres'));
try{await migrate(db);await seedDemo(db);console.log('Local demo data is ready. Run npm run dev.');}finally{await db.close();}
