// Optional isolated helper for the existing catalogue, media tools and lyrics providers.
const fs=require('node:fs'),path=require('node:path');
const {DesktopMusic}=require('../desktop-music');
const {args,roots}=JSON.parse(fs.readFileSync(0,'utf8'));
const app={getPath:key=>({userData:process.argv[2],music:process.argv[3],temp:require('node:os').tmpdir()})[key]};
const authorize=async value=>{
 const p=fs.realpathSync.native(value);
 if(!roots.some(r=>{const relative=path.relative(fs.realpathSync.native(r),p);return !relative.startsWith('..')&&!path.isAbsolute(relative)}))throw Error('Нет доступа к папке');
 return p;
};
const engine=new DesktopMusic({app,authorize});
if(args.operation==='preview'&&args.payload.stream){
  engine.onChunk=bytes=>process.stdout.write(JSON.stringify({chunk:bytes.toString('base64')})+'\n');
}
engine.request(args.operation,args.payload,args.id)
.then(result=>process.stdout.write(JSON.stringify({result})))
.catch(e=>process.stdout.write(JSON.stringify({error:e.message})));
