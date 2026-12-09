import {database} from '../apps/api/src/db.js';
import {stagingOwnerUrl} from './staging-env.js';
const db=await database(stagingOwnerUrl());
try{
 await db.query('select 1');
 const migrations=(await db.query('select name from app.schema_migrations order by name')).rows.map(r=>r.name);
 console.log(JSON.stringify({database_ready:true,migrations}));
}catch(error:any){console.log(JSON.stringify({database_ready:false,code:error.code??'connection_error'}));process.exitCode=2;}
finally{await db.close();}
