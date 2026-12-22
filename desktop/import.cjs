// Run on a private copy of Electron storage. The original profile is never opened by this process.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path');
const source=path.join(app.getPath('appData'),'playerium');
const dest=path.join(app.getPath('appData'),'PlayeriumRust');
const copy=fs.mkdtempSync(path.join(app.getPath('temp'),'playerium-import-'));
app.setPath('userData',copy);app.setPath('sessionData',copy);
app.on('quit',()=>{try{fs.rmSync(copy,{recursive:true,force:true})}catch{}});
app.whenReady().then(async()=>{
 for(const dir of ['IndexedDB','Local Storage'])fs.cpSync(path.join(source,dir),path.join(copy,dir),{recursive:true,filter:f=>path.basename(f)!=='LOCK'});
 const win=new BrowserWindow({show:false,webPreferences:{sandbox:true}});
 const blank=path.join(copy,'blank.html');fs.writeFileSync(blank,'<!doctype html>');
 await win.loadFile(blank);
 const data=await win.webContents.executeJavaScript('('+read.toString()+')()');
 data.roots=JSON.parse(fs.readFileSync(path.join(source,'music-roots.json'),'utf8'));
 fs.mkdirSync(dest,{recursive:true});
 const target=path.join(dest,'migration.json'); if(fs.existsSync(target)&&!process.argv.includes('--refresh'))throw Error('Snapshot already exists'); fs.writeFileSync(target+'.new',JSON.stringify(data),{flag:'wx'}); fs.renameSync(target+'.new',target);
 console.log('Snapshot',data.stores.tracks.length,data.stores.playlists.length);
 win.destroy();app.quit();
}).catch(e=>{console.error(e.message);app.exit(1)});
async function read(){
 const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
 const db=await req(indexedDB.open('spotify_local_player_db'));
 async function pack(x){
  if(x instanceof Blob)return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve({__blob:reader.result.split(',')[1],type:x.type});reader.onerror=reject;reader.readAsDataURL(x)});
  if(Array.isArray(x))return Promise.all(x.map(pack));
  if(x&&typeof x==='object'){const o={};for(const [k,v] of Object.entries(x))o[k]=await pack(v);return o;}
  return x;
 }
 const stores={};
 for(const name of ['tracks','settings','files','folders','playlists'])stores[name]=await pack(await req(db.transaction(name).objectStore(name).getAll()));
 return {stores,prefs:Object.fromEntries(Object.entries(localStorage).filter(([k])=>/^(sp_audio_prefs|playerium_(theme|visual_|custom_avatar|library_layout|sidebar_collapsed|interface_sidebar|search_cards))/.test(k)))};
}

