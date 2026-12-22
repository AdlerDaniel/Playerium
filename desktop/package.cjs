const fs=require('node:fs'),path=require('node:path');
const out=path.resolve('dist/local-'+require('../package.json').version.replaceAll('.','')+'/Windows'),web=path.join(out,'web');
fs.mkdirSync(web,{recursive:true});
for(const f of ['index.html','app-branding.js','js','css','assets','MUSIC-NOTICES.md','build/music-tools'])fs.cpSync(f,path.join(web,f),{recursive:true});
fs.copyFileSync('desktop/target/debug/playerium.exe',out+'/Playerium.exe');
fs.copyFileSync(process.execPath,web+'/node.exe');
require('esbuild').buildSync({entryPoints:['desktop/catalog.cjs'],bundle:true,platform:'node',format:'cjs',outfile:web+'/catalog.cjs'});
