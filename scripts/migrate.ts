import {database,migrate} from '../apps/api/src/db.js';
import {seedRubrics} from './setup.js';
import path from 'node:path';
const db=await database(process.env.MIGRATION_DATABASE_URL??process.env.DATABASE_URL,path.join(process.env.DATA_DIR??'.data','postgres'));
try{await migrate(db);await seedRubrics(db);console.log('Database migrations and immutable rubric seeds applied.');}finally{await db.close();}
