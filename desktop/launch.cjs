const path=require('node:path');
const version=require('../package.json').version.replaceAll('.','');
const file=path.resolve('dist','local-'+version,'Windows','Playerium.exe');
const result=require('node:child_process').spawnSync(file,[],{stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status??1;
