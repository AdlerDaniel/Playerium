import {installConnect} from './wifi-panel.js';
import {WifiRemote} from './wifi-remote.js';
import {sortKey,restoreSort} from './sort-preferences.js';
import {applyPortrait,addedArtwork,likedArtwork} from './visual-art.js';
import {renderThemePicker} from './theme-picker.js';
import {applyTheme} from './themes.js';
import {lyricsKey} from './lyrics-service.js';
import {applyTrackEdits,validateTrackEdits} from './track-edits.js';
import {readPreference,writePreference} from './visual-features.js';
import {requestResult} from './playlist-membership.js';

const settings=[sortKey,'playerium_theme','playerium_visual_home','playerium_visual_waveform','playerium_sidebar_collapsed','playerium_library_layout','playerium_interface_sidebar','playerium_custom_avatar'];
const valid=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
const text=v=>typeof v==='string'?v.slice(0,200000):'';
const ext=t=>String(t.fileName||'').split('.').pop().toLowerCase();
const supported=e=>/^(mp3|wav|flac|ogg|opus|aac|m4a)$/.test(e);
// Rust and Android can serialize the same object in a different key order.
const stable=value=>JSON.stringify(value,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const encode=blob=>new Promise((resolve,reject)=>{
 const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(blob);
});
const editFields=['title','artist','album','volume','trim'];
const clock=({at,by})=>({at,by});
const decode=(data,mime)=>new Blob([Uint8Array.from(atob(data),v=>v.charCodeAt(0))],{type:['image/png','image/webp'].includes(mime)?mime:'image/jpeg'});
const pending=new Map();let sequence=0;
function native(op,args={}){
 if(window.playeriumRust)return window.playeriumRust(op,args);
 return new Promise((resolve,reject)=>{
  const id=++sequence;pending.set(id,{resolve,reject});
  window.PlayeriumWifi.request(id,op,JSON.stringify(args));
 });
}
export function newer(a,b){
 return !!a&&Number.isSafeInteger(a.at)&&a.at>=0&&a.at<Date.now()+86400000&&(!b||a.at>b.at||(a.at===b.at&&String(a.by)>String(b.by)));
}
export function mergeHistory(...lists){
 const events=new Map();
 for(const event of lists.flat())if(valid(event?.hash)&&Number.isSafeInteger(event.at))events.set(event.hash+':'+event.at,{at:event.at,hash:event.hash});
 return [...events.values()].sort((a,b)=>b.at-a.at).slice(0,500);
}
export function recordListening(track){
 if(!track)return;
 const list=readPreference('listens',[]);
 if(list[0]?.id!==track.id||Date.now()-list[0].at>30000)writePreference('listens',[{id:track.id,at:Date.now()},...list].slice(0,500));
}
export class WifiSync{
 constructor(app,call=native,phone=!!window.PlayeriumWifi){
  this.app=app;this.lib=app.library;this.call=call;this.phone=phone;
  this.cache=new Map();this.byHash=new Map();this.need={};this.sent=new Map();this.hashCache={};this.hashCacheDirty=false;
  this.localSkipped=[];this.lastRemoteTracks=null;this.lastRemoteMode=null;this.receiveErrors=new Map();
  this.options={auto:true,mode:'both',selected:[],history:true,resume:true,appearance:true,playlists:true,covers:true};
 }
 async init(){
  this.db=(await this.lib.getFromStore('settings','lan-v1'))?.value||{id:crypto.randomUUID(),versions:{},known:{},hidden:{},deleted:{},hiddenLists:{}};
  this.db.hiddenLists??={};
  this.hashCache=(await this.lib.getFromStore('settings','lan-hash-cache-v1'))?.value||{};
  this.ready=true;
 }
 async save(){
  await this.lib.putInStore('settings',{key:'lan-v1',value:this.db});
  if(this.hashCacheDirty){
   this.hashCacheDirty=false;
   await this.lib.putInStore('settings',{key:'lan-hash-cache-v1',value:this.hashCache}).catch(()=>{});
  }
 }
 wakePeers(){
  if(!this.remote?.peers?.size)return;
  for(const peer of this.remote.peers.keys())this.remote.send(peer,{type:'syncNow'}).catch(()=>{});
 }
 // Existing metadata is older than explicit edits. Track field clocks are independent.
 version(key,value,initial=0){
  const old=this.db.versions[key];
  const signature=stable(value);
  if(!old||old.signature!==signature)this.db.versions[key]={signature,at:old?Math.max(Date.now(),old.at+1):initial,by:this.db.id};
  const {at,by}=this.db.versions[key];return {at,by,value};
 }
 adopt(key,entry,value=entry.value){this.db.versions[key]={at:entry.at,by:entry.by,signature:stable(value)};}
 async file(t){
  const stamp=JSON.stringify([t.filePath,t.nativeUri,t.fileSize,t.lastModified]);
  let obj=this.cache.get(t.id);
  if(!obj||obj.stamp!==stamp){
   const path=t.filePath||t.nativeUri;
   let f=null;
   const saved=path&&this.hashCache?.[t.id];
   if(saved&&saved.stamp===stamp&&valid(saved.hash)&&Number(saved.size)===Number(t.fileSize)){
    try{
     if(await this.call('register',{hash:saved.hash,path,size:saved.size}))f={hash:saved.hash,size:saved.size};
    }catch{}
   }
   if(!f){
    f=path?await this.call('hash',{path,size:t.fileSize}):await this.call('stage',{data:await encode(await this.lib.getAudioFile(t))});
    if(path&&valid(f?.hash)){this.hashCache[t.id]={stamp,hash:f.hash,size:f.size};this.hashCacheDirty=true;}
   }
   obj={...f,stamp};this.cache.set(t.id,obj);
  }
  return obj;
 }
 async snapshotImages(records,selected){
  const images={};
  if(!this.options.covers)return images;
  this.artCache??=new Map();
  const add=async(key,url,type,at=1)=>{
   const match=typeof url==='string'&&/^data:image\/(png|jpeg|webp);base64,/.exec(url);
   if(!match){
    if(this.db.versions[key])images[key]=this.version(key,{type:'auto'});
    return;
   }
   if(url.length>5600000)return;
   let cached=this.artCache.get(key);
   if(cached?.url!==url){
    const ref=await this.call('stage',{data:url.slice(match[0].length)});
    cached={url,ref};this.artCache.set(key,cached);
   }
   this.sent.set(cached.ref.hash,cached.ref.size);
   images[key]=this.version(key,{...cached.ref,mime:match[1],type},at);
  };
  if(this.options.playlists)for(const p of this.lib.getPlaylists()){
   if(p.isFolderPlaylist)continue;
   if(!selected||this.options.selected.includes(p.id))await add('art:'+p.id,p.coverUrl,p.coverType,p.updatedAt||1);
  }
  for(const entry of records){
   if(!entry||typeof entry.key!=='string')continue;
   try{
    if(entry.key.startsWith('portrait:'))await add(entry.key,entry.value,'portrait',entry.updatedAt||1);
    if(['added-artwork','liked-artwork'].includes(entry.key))await add(entry.key,entry.value?.coverUrl,entry.value?.coverType,entry.value?.updatedAt||1);
   }catch{}
  }
  return images;
 }
 async mergeImages(images){
  if(!this.options.covers||!images)return false;
  let changed=false;
  for(const [key,item] of Object.entries(images)){
   if(!newer(item,this.db.versions[key])||!item.value)continue;
   const portrait=key.startsWith('portrait:')&&key.length<512;
   const special=['added-artwork','liked-artwork'].includes(key);
   const p=key.startsWith('art:')&&this.options.playlists?this.lib.getPlaylistById(key.slice(4)):null;
   if(!portrait&&!special&&!p)continue;
   const v=item.value;
   let url=null;
   if(v.type!=='auto'){
    if(!['png','jpeg','webp'].includes(v.mime)||!valid(v.hash))continue;
    const bytes=await this.receive(v,true).catch(()=>null);if(!bytes)continue;
    url='data:image/'+v.mime+';base64,'+bytes;
   }
   const art={coverUrl:url,coverType:url?(v.type==='generated'?'generated':'custom'):'auto',updatedAt:item.at};
   if(p){
    Object.assign(p,art);await this.lib.putInStore('playlists',p);
   }else{
    await this.lib.putInStore('settings',{key,value:portrait?url:art,updatedAt:item.at});
    if(portrait)applyPortrait(key.slice(9),url);
    else Object.assign(key==='added-artwork'?addedArtwork(this.lib):likedArtwork(this.lib),art);
   }
   this.adopt(key,item);changed=true;
  }
  return changed;
 }

 async snapshot(){
  const o=this.options,lib=this.lib,ids=new Map(),tracks={},lists={},prefs={},db=this.db;
  const selected=o.mode==='selected'?new Set(o.selected.flatMap(id=>lib.getPlaylistById(id)?.trackIds||[])):null;
  this.byHash.clear();this.sent.clear();
  this.localSkipped=[];
  const rows=lib.getTracks();
  const live=new Set(rows.map(t=>t.id));
  for(const [id,h] of Object.entries(db.known))if(!live.has(id)){
   db.hidden[h]=Date.now();delete db.known[id];
  }
  for(const id of Object.keys(this.hashCache||{}))if(!live.has(id)){
   delete this.hashCache[id];this.hashCacheDirty=true;
  }
  const records=(await lib.getAllFromStore('settings')).filter(s=>s&&typeof s.key==='string');
  const lyrics=new Map(records.filter(s=>s.key.startsWith('lyrics:')&&s.value?.data).map(s=>[s.key.slice(7),s.value]));
  this.lyrics=lyrics;
  const skipLocal=(t,reason,kind)=>{
   this.localSkipped.push({hash:null,title:t.title||'',artist:t.artist||'',fileName:t.fileName||'',size:Number(t.fileSize)||0,reason,kind});
  };
  for(const t of rows){
   if(t.unavailable){skipLocal(t,'Файл недоступен на этом устройстве','local-unavailable');continue;}
   const format=ext(t);
   if(!supported(format)){skipLocal(t,`Неподдерживаемый формат (${format||'без расширения'})`,'local-format');continue;}
   let file;try{file=await this.file(t);}catch(err){skipLocal(t,err?.message?`Не удалось прочитать файл (${err.message})`:'Не удалось прочитать файл','local-error');continue;}
   const {hash:h,size}=file;if(!valid(h)||!size){skipLocal(t,'Некорректный или пустой файл','local-error');continue;}
   if(this.byHash.has(h)){
    skipLocal(t,'Дубликат файла другого трека в медиатеке','local-duplicate');
    ids.set(t.id,h);db.known[t.id]=h;continue;
   }
   ids.set(t.id,h);this.byHash.set(h,t);db.known[t.id]=h;delete db.hidden[h];delete db.deleted[h];
   if(selected&&!selected.has(t.id))continue;
   const {coverBlob,...edits}=t.userEdits||{};
   const row={hash:h,size,ext:ext(t),fileName:t.fileName,title:t.title,artist:t.artist,album:t.album,duration:t.duration,year:t.year,genre:t.genre,trackNo:t.trackNo,dateAdded:t.dateAdded,trackVolume:t.trackVolume,embeddedLyrics:t.embeddedLyrics,embeddedSyncedLyrics:t.embeddedSyncedLyrics,
    edits:this.version('edit:'+h,edits,Object.keys(edits).length?1:0),liked:this.version('like:'+h,!!t.liked,t.liked?1:0)};
   // Keep the aggregate for older peers. New peers compare each manual edit independently.
   row.editClocks={};
   for(const field of editFields)if(field in edits){
    row.editClocks[field]=t.editClocks?.[field]||clock(row.edits);
   }
   const lyric=lyrics.get(lyricsKey(t));if(lyric)row.lyrics=lyric;
   this.sent.set(h,size);
   if(o.covers&&t.pictureBlob?.size&&t.pictureBlob.size<=4194304){
    try{
     if(file.blob!==t.pictureBlob){file.cover=await this.call('stage',{data:await encode(t.pictureBlob)});file.blob=t.pictureBlob;}
     row.cover=this.version('cover:'+h,file.cover,coverBlob?2:1);
     row.cover.manual=!!coverBlob;
     row.cover.mime=t.pictureBlob.type;
     if(coverBlob&&t.editClocks?.coverBlob)Object.assign(row.cover,t.editClocks.coverBlob);
     this.sent.set(file.cover.hash,file.cover.size);
    }catch{}
   }
   tracks[h]=row;
  }
  if(o.playlists){
   for(const key of Object.keys(db.versions)){
    if(!key.startsWith('list:'))continue;
    const id=key.slice(5);
    if(!lib.getPlaylistById(id)&&!db.hiddenLists[id]){
     db.hiddenLists[id]={at:Math.max(Date.now(),(db.versions[key]?.at||0)+1),by:db.id};
    }
   }
   for(const p of lib.getPlaylists()){
    if(p.isFolderPlaylist)continue;
    delete db.hiddenLists[p.id];
    if(selected&&!o.selected.includes(p.id))continue;
    // Do not advertise incomplete playlists while storage is temporarily unavailable.
    if(p.trackIds.some(id=>!ids.has(id)))continue;
    const value={name:p.name,description:p.description||'',tracks:[...new Set(p.trackIds.map(id=>ids.get(id)))],createdAt:p.createdAt};

    lists[p.id]=this.version('list:'+p.id,value,p.updatedAt||p.createdAt||0);
   }
  }
  if(o.appearance)for(const k of settings){
   const v=localStorage.getItem(k);if(v!==null||db.versions[k])prefs[k]=this.version(k,v,this.phone?0:1);
  }
  const history=o.history?mergeHistory(readPreference('listens',[]).map(e=>({at:e.at,hash:ids.get(e.id)}))):[];
  const saved=readPreference('resume',null),hash=ids.get(saved?.id);
  const resume=o.resume&&hash?this.version('resume',{hash,position:saved.position},saved.at||1):null;
  await this.save();
  if(o.mode===(this.phone?'pc':'phone')){
   this.sent.clear();
   return {v:1,mode:o.mode,tracks:{}};
  }
  const images=await this.snapshotImages(records,selected);
  if(Object.keys(images).length)await this.save();
  return {v:1,mode:o.mode,tracks,lists,prefs,history,resume,images,deleted:db.deleted};
 }
 async receive(ref,cover=false){
  if(!valid(ref?.hash)||!Number.isSafeInteger(ref.size)||ref.size<=0||(cover?ref.size>4194304:!supported(ref.ext)))return null;
  const result=await this.call('receive',{hash:ref.hash,size:ref.size,ext:ref.ext,cover});
  if(result)delete this.need[ref.hash];
  else this.need[ref.hash]=ref.size;
  return result;
 }
 async merge(remote){
  if(remote?.v!==1||!remote.tracks)return;
  const o=this.options,lib=this.lib,db=this.db;
  const sendOnly=this.phone?'phone':'pc',receiveOnly=this.phone?'pc':'phone';
  this.lastRemoteMode=remote.mode;
  if(this.phone||!this.lastRemoteTracks)this.lastRemoteTracks={...remote.tracks};
  else Object.assign(this.lastRemoteTracks,remote.tracks);
  if(o.mode===sendOnly||remote.mode===receiveOnly)return;
  const chosen=o.mode==='selected'?new Set(o.selected.flatMap(id=>remote.lists?.[id]?.value?.tracks||[])):null;
  let changed=false,metadataChanged=false;
  // Apply appearance before potentially lengthy audio downloads.
  if(o.appearance)for(const k of settings){
   const item=remote.prefs?.[k];if(!newer(item,db.versions[k]))continue;
   if(item.value===null)localStorage.removeItem(k);else if(typeof item.value==='string')localStorage.setItem(k,item.value);else continue;
   if(k===sortKey)restoreSort(this.app.ui);
   if(k==='playerium_theme'){
    applyTheme(item.value,false);
    for(const picker of document.querySelectorAll('.theme-picker'))renderThemePicker(picker.parentElement);
   }
   if(k==='playerium_library_layout')this.app.ui.libraryLayout=item.value;
   if(k==='playerium_sidebar_collapsed'&&!this.phone)document.body.classList.toggle('library-collapsed',item.value==='true');
   this.adopt(k,item);changed=true;
  }
  if(changed)await this.save();
  // Existing library edits should not wait behind new audio files.
  const entries=Object.entries(remote.tracks);
  entries.sort(([a],[b])=>Number(this.byHash.has(b))-Number(this.byHash.has(a)));
  const prefetched=new Map();
  if(this.phone){
   const missing=entries.filter(([h,r])=>valid(h)&&r?.hash===h&&!db.hidden[h]&&!(chosen&&!chosen.has(h))&&!this.byHash.has(h));
   if(missing.length>1){
    let cursor=0;
    const worker=async()=>{
     while(cursor<missing.length){
      const [h,r]=missing[cursor++];
      try{const p=await this.receive(r);prefetched.set(h,p||null);if(p)this.receiveErrors.delete(h);}catch(err){this.receiveErrors.set(h,err?.message||'Ошибка загрузки');prefetched.set(h,null);}
     }
    };
    await Promise.all(Array.from({length:Math.min(3,missing.length)},worker));
   }
  }
  for(const [h,r] of entries){
   if(!valid(h)||r?.hash!==h||db.hidden[h]||chosen&&!chosen.has(h))continue;
   let t=this.byHash.get(h),dirty=false;
   if(!t){
    let path=prefetched.get(h);
    if(path===undefined){try{path=await this.receive(r);if(path)this.receiveErrors.delete(h);}catch(err){this.receiveErrors.set(h,err?.message||'Ошибка загрузки');continue;}}
    if(!path)continue;
    t={id:'trk_'+crypto.randomUUID(),filePath:this.phone?null:path,nativeUri:this.phone?path:null,sourceKey:path,folderName:'Wi-Fi',folderSource:'wifi',fileSize:r.size,fileName:text(r.fileName).split(/[\\/]/).pop(),dateAdded:Number(r.dateAdded)||Date.now(),metadataVersion:3,metadataImported:true,liked:false,
     title:text(r.title),artist:text(r.artist),album:text(r.album),genre:text(r.genre),duration:Number(r.duration)||0,year:r.year,trackNo:r.trackNo,trackVolume:r.trackVolume,embeddedLyrics:text(r.embeddedLyrics),embeddedSyncedLyrics:text(r.embeddedSyncedLyrics)};
    dirty=true;
   }else{delete this.need[h];}
   const like='like:'+h,edit='edit:'+h,cover='cover:'+h;
   if(newer(r.liked,db.versions[like])){t.liked=r.liked.value===true;this.adopt(like,r.liked);dirty=true;}
   const manual=r.cover?.manual===true||(r.cover?.manual===undefined&&r.cover?.at===2);
   const wantsCover=()=>{
    if(!o.covers||!newer(r.cover,null))return false;
    const localManual=!!t.userEdits?.coverBlob;
    if(localManual!==manual)return manual;
    return newer(r.cover,t.editClocks?.coverBlob||db.versions[cover]);
   };
   const data=wantsCover()?await this.receive(r.cover.value,true).catch(()=>null):null;
   const clocks={...t.editClocks},updates={};
   for(const field of editFields)if(!clocks[field]&&field in (t.userEdits||{})&&db.versions[edit]){
    clocks[field]=clock(db.versions[edit]);
   }
   if(newer(r.edits,null)){
    const edits=validateTrackEdits(r.edits.value);
    for(const field of editFields){
     if(!(field in edits))continue;
     const incoming=r.editClocks?.[field]||r.edits;
     const local=clocks[field]||(field in (t.userEdits||{})?db.versions[edit]:null);
     if(!newer(incoming,local))continue;
     updates[field]=edits[field];clocks[field]=clock(incoming);
    }
    if(newer(r.edits,db.versions[edit]))this.adopt(edit,r.edits);
   }
   if(data&&wantsCover()){
    t.pictureBlob=decode(data,r.cover.mime);
    if(manual){updates.coverBlob=t.pictureBlob;clocks.coverBlob=clock(r.cover);}
    t.pictureUrl=lib.coverURL(t.id,t.pictureBlob);
    this.adopt(cover,r.cover);dirty=true;
   }
   if(Object.keys(updates).length){
    t.userEdits={...t.userEdits,...updates};t.editClocks=clocks;
    applyTrackEdits(t);dirty=true;metadataChanged=true;
   }
   if(r.lyrics?.data&&Number.isSafeInteger(r.lyrics.checkedAt)){
    const key='lyrics:'+lyricsKey(t);
    if((this.lyrics?.get(lyricsKey(t))?.checkedAt||0)<r.lyrics.checkedAt){
     await lib.putInStore('settings',{key,value:r.lyrics});
     this.app.lyrics?.cache?.delete(lyricsKey(t));
    }
   }
   if(dirty){
    await lib.putInStore('tracks',{...t,pictureUrl:null});lib.tracks.set(t.id,t);this.byHash.set(h,t);db.known[t.id]=h;changed=true;
    const player=this.app.player;
    if(player.currentTrack?.id===t.id||player.queue?.some(entry=>entry.id===t.id))player.refreshEditedTrack?.(t);
   }
  }
  if(o.playlists)for(const [id,item] of Object.entries(remote.lists||{})){
   if(!/^pl_[\w-]{1,120}$/.test(id)||id.startsWith('pl_fld_')||chosen&&!o.selected.includes(id)||!newer(item,db.versions['list:'+id]))continue;
   const p=item.value,old=lib.getPlaylistById(id);
   if(old?.isFolderPlaylist||p?.isFolderPlaylist||typeof p?.description==='string'&&p.description.startsWith('Авто-плейлист папки:')||db.hiddenLists?.[id]&&!newer(item,db.hiddenLists[id])||!Array.isArray(p?.tracks)||p.tracks.some(h=>!this.byHash.has(h)))continue;
   const record={...old,id,name:text(p.name),description:text(p.description),createdAt:p.createdAt,updatedAt:item.at,trackIds:[...new Set(p.tracks.map(h=>this.byHash.get(h).id))]};
   if(o.covers&&/^data:image\/(jpeg|png|webp);base64,/.test(p.coverUrl)){record.coverUrl=p.coverUrl;record.coverType=p.coverType;}
   await lib.putInStore('playlists',record);lib.playlists.set(id,record);this.adopt('list:'+id,item);changed=true;
  }
  changed=await this.mergeImages(remote.images)||changed;
  if(o.history){
   const events=mergeHistory(readPreference('listens',[]).map(e=>({hash:db.known[e.id],at:e.at})),remote.history||[]);
   const list=events.filter(e=>this.byHash.has(e.hash)).map(e=>({at:e.at,id:this.byHash.get(e.hash).id}));
   if(list.length){
    const offline=readPreference('listens',[]).filter(e=>!db.known[e.id]&&lib.getTrackById?.(e.id));
    writePreference('listens',[...list,...offline].sort((a,b)=>b.at-a.at).slice(0,500));
   }
  }
  const item=remote.resume;
  if(o.resume&&newer(item,db.versions.resume)&&this.byHash.has(item.value?.hash)&&!this.app.player.isPlaying){
   writePreference('resume',{id:this.byHash.get(item.value.hash).id,position:Number(item.value.position)||0,at:item.at,remote:true});this.adopt('resume',item);this.app.ui.experience?.continueCard?.();
  }
  for(const h of Object.keys(remote.deleted||{}))if(valid(h)&&this.byHash.has(h)&&!db.ignored?.[h]){
   (db.pending??={})[h]=this.byHash.get(h).id;
  }
  await this.save();
  if(changed){this.app.ui.renderSidebar();if(!document.querySelector('.wifi-settings.settings-section')&&(metadataChanged||!this.app.player.isPlaying))this.app.ui.refreshCurrentView({background:true});}
 }
 async tick(manual=false){
  if(!this.ready||this.busy||!manual&&!this.options.auto)return;
  if(this.lib.importing){this.scheduleEdit(500);return;}
  this.busy=true;this.transferring=true;
  try{
   if(!(await this.call('status')).length)return;
   const state=this.state=await this.snapshot();
   const stateSig=stable({tracks:state.tracks,lists:state.lists,prefs:state.prefs,images:state.images,resume:state.resume,deleted:state.deleted});
   const prevStateSig=this.lastSentSig;
   this.lastSentSig=stateSig;
   const prevNeedSig=stable(this.need);
   const answer=await this.call('exchange',{state,need:this.need});
   let pushedCount=0,pushError=null;
   if(this.phone){
    await this.merge(answer.state);
    const jobs=Object.entries(answer.need||{}).filter(([hash,size])=>this.sent.get(hash)===size);
    if(jobs.length){
     let cursor=0;
     const worker=async()=>{
      while(cursor<jobs.length&&(manual||this.options.auto)){
       const [hash,size]=jobs[cursor++];
       try{await this.call('push',{hash,size});pushedCount++;}
       catch(err){pushError=err;console.warn('Wi-Fi push',err.message);}
      }
     };
     await Promise.all(Array.from({length:Math.min(3,jobs.length)},worker));
    }
    if(pushedCount>0||stateSig!==prevStateSig)this.wakePeers();
    if(pushedCount>0)this.pendingEdit=true;
   }else{
    if(answer.length)this.lastRemoteTracks={};
    for(const other of answer)await this.merge(other);
    const nextNeedSig=stable(this.need);
    if(nextNeedSig!==prevNeedSig){
     await this.call('setNeed',{need:this.need}).catch(()=>{});
     if(Object.keys(this.need).length)this.wakePeers();
    }else if(stateSig!==prevStateSig){
     this.wakePeers();
    }
   }
   this.lastSyncAt=Date.now();
   this.lastError=pushError;
  }catch(e){this.lastError=e;console.warn('Wi-Fi',e.message);}
  finally{this.busy=false;this.transferring=false;if(this.pendingEdit){this.pendingEdit=false;this.scheduleEdit(150);}}
 }
 getSkipped(){
  const items=[...(this.localSkipped||[])];
  const o=this.options,db=this.db||{};
  const sendOnly=this.phone?'phone':'pc',receiveOnly=this.phone?'pc':'phone';
  if(this.lastRemoteTracks&&o.mode!==sendOnly&&this.lastRemoteMode!==receiveOnly){
   const chosen=o.mode==='selected'?new Set(o.selected.flatMap(id=>this.lib.getPlaylistById?.(id)?.trackIds||[])):null;
   for(const [h,r] of Object.entries(this.lastRemoteTracks)){
    if(!valid(h)||r?.hash!==h||this.byHash.has(h))continue;
    const base={hash:h,title:text(r.title),artist:text(r.artist),fileName:text(r.fileName).split(/[\\/]/).pop(),size:Number(r.size)||0};
    if(db.hidden?.[h])items.push({...base,reason:'Скрыт после удаления на этом устройстве',kind:'hidden'});
    else if(chosen&&!chosen.has(h))items.push({...base,reason:'Не входит в выбранные плейлисты',kind:'filtered'});
    else if(this.receiveErrors?.has(h))items.push({...base,reason:this.receiveErrors.get(h),kind:'error'});
    else if(this.need?.[h])items.push({...base,reason:'Ожидает загрузки с другого устройства',kind:'pending'});
    else items.push({...base,reason:'Ещё не получен',kind:'pending'});
   }
  }
  const order={'hidden':0,'error':1,'local-unavailable':2,'local-format':3,'local-error':4,'local-duplicate':5,'pending':6,'filtered':7};
  return items.sort((a,b)=>(order[a.kind]??9)-(order[b.kind]??9));
 }
 async restoreHidden(hash=null){
  const hidden=this.db?.hidden;
  if(!hidden)return 0;
  const keys=hash?(hidden[hash]?[hash]:[]):Object.keys(hidden);
  for(const k of keys){delete hidden[k];this.receiveErrors?.delete(k);}
  if(keys.length){
   await this.save();
   this.wakePeers();
   await this.tick(true);
  }
  return keys.length;
 }
 async retrySkipped(){
  this.receiveErrors?.clear();
  this.wakePeers();
  await this.tick(true);
 }
 themeSelected(){
  const key='playerium_theme',value=localStorage.getItem(key);
  this.db.versions[key]={signature:stable(value),at:Math.max(Date.now(),(this.db.versions[key]?.at||0)+1),by:this.db.id};
  this.save().catch(console.warn);this.scheduleEdit();
 }
 scheduleEdit(delay=250){
  this.pendingEdit=true;
  clearTimeout(this.editTimer);
  if(this.busy)return;
  this.editTimer=setTimeout(()=>{this.pendingEdit=false;this.tick();},delay);
 }
}
export async function startWifi(app){
 if(!window.playeriumRust&&!window.PlayeriumWifi)return;
 window.wifiDone=(id,data,error)=>{const p=pending.get(id);pending.delete(id);if(p)error?p.reject(Error(error)):p.resolve(JSON.parse(data));};
 const sync=app.wifi=new WifiSync(app);await sync.init();
 app.player.recentPlays=[...new Set(readPreference('listens',[]).map(e=>e.id))];
 sync.lib.onManualTrackEdit=()=>sync.scheduleEdit();
 window.addEventListener('playerium-theme-selected',()=>sync.themeSelected());
 sync.remote=new WifiRemote(sync);sync.remote.start();installConnect(sync.remote);sync.tick();
 setInterval(()=>sync.tick(),sync.phone?5000:3000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync.tick();});
}
export async function migrateRust(lib){
 if(!window.playeriumRust||localStorage.playeriumMigrated)return;
 const data=await window.playeriumRust('migration');if(!data)return;
 const db=await lib.openDatabase();
 if(await requestResult(db.transaction('tracks').objectStore('tracks').count())){db.close();return;}
 const unpack=v=>v?.__blob?new Blob([Uint8Array.from(atob(v.__blob),c=>c.charCodeAt(0))],{type:v.type}):Array.isArray(v)?v.map(unpack):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,unpack(x)])):v;
 const tx=db.transaction(['tracks','playlists','files','settings','folders'],'readwrite');
 const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
 for(const [name,rows] of Object.entries(data.stores))for(const row of rows)tx.objectStore(name).put(unpack(row));
 await done;db.close();
 for(const [k,v] of Object.entries(data.prefs))localStorage.setItem(k,v);
 if(localStorage.playerium_theme)applyTheme(localStorage.playerium_theme,false);
 localStorage.playeriumMigrated='1';
}
