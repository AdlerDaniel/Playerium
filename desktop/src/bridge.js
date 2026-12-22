(()=>{
 const pending=new Map(),folders=new Map();let id=0,listener;
 const call=(op,a={})=>new Promise((resolve,reject)=>{pending.set(++id,{resolve,reject});window.ipc.postMessage(JSON.stringify({id,op,a}));});
 window.rustDone=(id,value,error)=>{const p=pending.get(id);pending.delete(id);if(p)error?p.reject(Error(error)):p.resolve(value)};
 window.playeriumRust=call;
 // WebView2 creates its audio process lazily. Retry after playback starts and
 // when Windows changes the active endpoint. No session volume is modified.
 let pendingMixer=false;
 const updateMixer=async()=>{
  if(pendingMixer)return;
  pendingMixer=true;
  try{
   for(const delay of [0,150,500,1300]){
    if(delay)await new Promise(r=>setTimeout(r,delay));
    const sessions=await call('mixer');
    if(sessions.length){window.playeriumMixer=sessions;break;}
   }
  }catch(e){console.warn('Windows mixer',e.message)}finally{pendingMixer=false}
 };
 document.addEventListener('DOMContentLoaded',()=>{
  navigator.mediaDevices?.addEventListener('devicechange',updateMixer);
  window.addEventListener('playerium-audio-start',updateMixer);
 },{once:true});
 const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
 window.electronAPI={
 windowCommand:action=>window.ipc.postMessage('frame:'+action),
 selectFolder:async()=>{const d=await call('pick');if(d)folders.set(d.folderPath,JSON.stringify(d.files));return d},
 watchFolder:async path=>{const files=await call('scan',{path});folders.set(path,JSON.stringify(files));return files},
 unwatchFolder:async path=>folders.delete(path),onFolderUpdated:cb=>listener=cb,
 getAudioSource:path=>call('stream',{path}),
 getMetadata:async path=>{const v=await call('metadata',{path});if(v.image){v.picture={data:bytes(v.image),type:'image/jpeg'};delete v.image}return v},
 openExternal:url=>call('open',{url}),musicRequest:(operation,payload,id)=>call('music',{operation,payload,id})
 };
 setInterval(async()=>{for(const [folderPath,prev] of folders)try{const files=await call('scan',{path:folderPath}),next=JSON.stringify(files);if(next!==prev&&folders.has(folderPath)){folders.set(folderPath,next);listener?.({files,folderPath,folderName:folderPath.split(String.fromCharCode(92)).pop()})}}catch{}},15000);
})();
