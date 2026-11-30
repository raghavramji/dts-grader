import {mkdir,copyFile,rm} from 'node:fs/promises';
import path from 'node:path';
const destination=path.resolve('dist/dts-grader');
// Only clear this generated folder inside the repository's dist directory.
if(path.dirname(destination)!==path.resolve('dist'))throw new Error('Invalid build destination');
await rm(destination,{recursive:true,force:true});await mkdir(path.join(destination,'assets'),{recursive:true});
await copyFile('integrations/wordpress/dts-grader/dts-grader.php',path.join(destination,'dts-grader.php'));
for(const asset of ['app.js','styles.css'])await copyFile(path.join('apps/dashboard',asset),path.join(destination,'assets',asset));
console.log('WordPress plugin built in dist/dts-grader. Zip this folder to install through WordPress.');
