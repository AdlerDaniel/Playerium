// An authenticated, independent control channel. Never wait for the next library exchange.
const hashOK=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
const limit=(v,min,max)=>Math.max(min,Math.min(max,v));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const id=()=>crypto.randomUUID();
// These are failure deadlines, never delays in the successful path.
const handoffTimeout=12000,receiverTimeout=10000;
export class WifiRemote {
 constructor(sync){
  this.sync=sync;this.player=sync.app.player;this.peers=new Map();
  this.version=0;this.nextHeartbeat=0;this.commandTail=Promise.resolve();
 }
 start(){
  window.playeriumControl=(peer,msg)=>this.receive(peer,msg);
  this.sync.call('controlStart').catch(()=>{});
  this.timer=setInterval(()=>this.publish(),250);
  document.addEventListener('visibilitychange',()=>{
   if(!document.hidden){
    this.publish(true);
    for(const peer of this.peers.keys())this.send(peer,{type:'refresh'}).catch(()=>{});
   }
  });
 }
 send(peer,data){
  return this.sync.call('control',{id:peer,data});
 }
 notify(){this.output?.update();this.render?.();}
 fail(message){this.sync.app.ui.showToast?.(message,'error');}
 track(h){
  if(!hashOK(h))return null;
  const item=this.sync.byHash.get(h);
  if(item&&!item.unavailable)return item;
  const key=Object.keys(this.sync.db.known).find(k=>this.sync.db.known[k]===h);
  const t=this.sync.lib.getTrackById(key);return t&&!t.unavailable?t:null;
 }
 hash(t){return this.sync.db.known[t?.id]||null;}
 state(){
  const p=this.player,track=p.currentTrack;
  const order=p.playbackOrder(),list=order.length===p.queue.length?order:p.queue.map((_,i)=>i);
  const key=JSON.stringify(list.map(i=>[i,p.queue[i]?.id,p.queue[i]?.queueEntry,this.hash(p.queue[i]),p.queue[i]?.title,p.queue[i]?.artist]));
  if(key!==this.queueKey){
   this.queueKey=key;this.version++;
   this.entries=list.map(i=>{
    const t=p.queue[i];return {i,h:this.hash(t),name:String(t?.title||'').slice(0,160),artist:String(t?.artist||'').slice(0,120),manual:t?.queueOrigin==='manual'};
   });
  }
  return {type:'state',rev:this.version,index:p.queueIndex,h:this.hash(track),title:track?.title||'',artist:track?.artist||'',
   position:(p.getCurrentTime()||0)+(p.nativePlayback&&p.isPlaying&&p.nativeSampleAt?limit((performance.now()-p.nativeSampleAt)/1000,0,.5):0),duration:p.getDuration()||0,playing:!!p.isPlaying,volume:p.volume,shuffle:p.isShuffle,repeat:p.repeatMode};
 }
 publish(force=false){
  if(!this.peers.size)return;
  const now=performance.now(),p=this.player;
  if(p.nativePlayback&&document.hidden&&window.AndroidBridge?.getPlaybackState&&now>=(this.nextNative||0)){
   this.nextNative=now+500;
   try{p.applyNativeState(JSON.parse(window.AndroidBridge.getPlaybackState()));}catch{}
  }
  const sig=[p.queueIndex,p.currentTrack?.id,p.isPlaying,p.volume,p.queue.length,p.repeatMode,p.isShuffle].join('/');
  if(!force&&this.last===sig&&now<this.nextHeartbeat)return;
  this.last=sig;this.nextHeartbeat=now+(p.isPlaying?750:3000);
  const state=this.state();
  for(const [key,device] of this.peers){
   const msg={...state};
   if(device.sent!==state.rev){msg.queue=this.entries;device.sent=state.rev;}
   this.send(key,msg).catch(()=>{device.sent=null;});
  }
 }
 receive(peer,msg){
  if(!hashOK(peer)||!msg)return;
  if(msg.type==='disconnected'){
   this.peers.delete(peer);if(this.out?.peer===peer)this.out=null;
   if(this.previewPeer===peer)this.stopPreview();
   this.notify();return;
  }
  if(msg.type==='connected'){
   this.peers.set(peer,{});this.publish(true);this.notify();
   this.send(peer,{type:'clock',at:performance.now()}).catch(()=>{});
   this.sync.scheduleEdit?.(80);return;
  }
  const device=this.peers.get(peer);if(!device)return;
  if(msg.type==='syncNow'){this.sync.scheduleEdit?.(80);return;}
  if(msg.type==='refresh'){this.publish(true);return;}
  if(msg.type==='clock'){
   this.send(peer,{type:'clockReply',at:msg.at}).catch(()=>{});return;
  }
  if(msg.type==='clockReply'){
   if(Number.isFinite(msg.at))device.latency=limit((performance.now()-msg.at)/2,0,150);
   return;
  }
  if(msg.type==='prepare'){
   if(!msg.h)this.clearStandby();
   else this.prepare(msg.h,msg.position);
   return;
  }
  if(msg.type==='queueAck'){device.ackRev=msg.rev;return;}
  if(msg.type==='state'){
   if(msg.queue&&!Array.isArray(msg.queue))return;
   if(!Number.isFinite(msg.position)||!Number.isFinite(msg.duration)||typeof msg.playing!=='boolean')return;
   if(msg.queue)this.send(peer,{type:'queueAck',rev:msg.rev}).catch(()=>{});
   device.state={...msg,queue:msg.queue||device.state?.queue||[],received:performance.now()-(device.latency||0)};
   this.notify();if(msg.playing&&!this.player.isPlaying)this.warm(msg.h);
   return;
  }
  if(msg.type==='error'){if(msg.token&&this.out?.token!==msg.token)return;if(this.out?.peer===peer&&msg.token)this.out=null;this.fail('На другом устройстве трек пока недоступен');return;}
  if(msg.type==='started'){
   const pending=this.out;
   if(pending&&pending.peer===peer&&pending.token===msg.token&&performance.now()-pending.at<handoffTimeout){
    this.out=null;
    if(this.player.currentTrack===pending.track&&this.player.playRequest===pending.request&&this.player.isPlaying)this.player.pause();
    this.publish(true);this.notify();
   }
   return;
  }
  if(msg.type==='command'||msg.type==='handoff'){
   this.commandTail=this.commandTail.then(async()=>{
    if(this.peers.get(peer)!==device)return;
    if(msg.type==='handoff'){
     if(!msg.queue&&msg.rev===device.state?.rev)msg.queue=device.state.queue;
     await this.accept(peer,msg);
    }
    else await this.execute(peer,msg);
    this.publish(true);
   }).catch(()=>this.send(peer,{type:'error',token:msg.token}).catch(()=>{}));
  }
 }
 // Run the target decoder silently only during device selection. A short
 // lease also stops it if the selector disappears without a close message.
 preview(){
  this.stopPreview();
  const peer=this.selectedPeer?.();
  if(!peer)return;
  this.previewPeer=peer;
  const refresh=()=>{
   const state=this.peers.get(peer)?.state;
   if(this.player.isPlaying){
    const s=this.state();
    this.send(peer,{type:'prepare',h:s.h,position:s.position}).catch(()=>{});
   }else if(state?.playing){
    this.prepare(state.h,state.position+Math.max(0,performance.now()-state.received)/1000);
   }
  };
  refresh();this.previewTimer=setInterval(refresh,1000);
 }
 stopPreview(){
  clearInterval(this.previewTimer);
  if(this.previewPeer)this.send(this.previewPeer,{type:'prepare',h:null}).catch(()=>{});
  this.previewPeer=null;this.clearStandby();
 }
 clearStandby(){
  clearTimeout(this.lease);
  this.standby=null;
  this.warmAudio?.pause();
  if(this.sync.phone)this.sync.call('standby',{}).catch(()=>{});
 }
 async prepare(hash,position){
  const t=this.track(hash);
  if(!t||this.player.isPlaying||!Number.isFinite(position)||position<0)return this.clearStandby();
  clearTimeout(this.lease);this.lease=setTimeout(()=>this.clearStandby(),3200);
  this.standby=hash;
  if(this.sync.phone){
   if(t.nativeUri)this.sync.call('standby',{id:t.id,uri:t.nativeUri,position:Math.round(position*1000),
    trimStart:Math.round((t.userEdits?.trim?.start||0)*1000),trimEnd:Math.round((t.userEdits?.trim?.end||0)*1000)}).catch(()=>{});
   return;
  }
  await this.warm(hash);
  const a=this.warmAudio;
  if(!a||this.standby!==hash||this.warmed!==hash)return;
  const at=position+(t.userEdits?.trim?.start||0);
  if(a.paused||Math.abs(a.currentTime-at)>.12)a.currentTime=at;
  if(a.paused)await a.play().catch(()=>{});
 }
 async warm(hash){
  const track=this.track(hash);
  if(!track||this.warmed===hash)return;
  this.warmed=hash;
  try{
   if(this.sync.phone){
    if(track.nativeUri)await this.sync.call('warm',{path:track.nativeUri});
   }else{
    const audio=new Audio();audio.preload='auto';audio.crossOrigin='anonymous';audio.muted=true;
    const url=await this.player.resolveAudioURL(track);
    if(this.warmed!==hash){if(url.startsWith('blob:'))URL.revokeObjectURL(url);return;}
    this.warmAudio?.pause();
    if(this.warmAudio?.src.startsWith('blob:'))URL.revokeObjectURL(this.warmAudio.src);
    audio.src=url;this.warmAudio=audio;
   }
  }catch{this.warmed=null;}
 }
 async handoff(peer){
  const p=this.player,s=this.state();
  if(!s.h||!this.peers.has(peer)||this.out)return this.fail('Дождитесь синхронизации трека');
  const token=id();
  this.out={token,peer,track:p.currentTrack,request:p.playRequest,at:performance.now()};
  setTimeout(()=>{if(this.out?.token===token){this.out=null;this.fail('Устройство не подтвердило запуск');}},handoffTimeout);
  // TCP preserves the order of state and handoff frames. Reuse an acknowledged
  // queue revision to avoid re-sending a whole playlist on the critical path.
  const reuse=this.peers.get(peer).ackRev===s.rev;
  try{await this.send(peer,{...s,type:'handoff',token,queue:reuse?undefined:this.entries});}
  catch{this.out=null;this.fail('Нет связи с устройством');}
 }
 async accept(peer,msg){
  if(!Array.isArray(msg.queue)||!Number.isFinite(msg.position)||!hashOK(msg.h))throw Error('invalid');
  const p=this.player,queue=[];let index=-1;
  for(const entry of msg.queue){
   const t=this.track(entry.h);if(!t||this.sync.phone&&!t.nativeUri)continue;
   if(entry.i===msg.index&&entry.h===msg.h)index=queue.length;
   queue.push(entry.manual?{...t,queueOrigin:'manual',queueEntry:id()}:t);
  }
  if(index<0)throw Error('missing');
  this.output?.unfollow();
  const track=queue[index],started=performance.now(),expectedRequest=p.playRequest+1;
  // Preserve the actual, possibly manually edited, playback order.
  p.isShuffle=!!msg.shuffle;p.repeatMode=['one','all'].includes(msg.repeat)?msg.repeat:'off';
  p.onShuffleChange?.(p.isShuffle);p.onRepeatChange?.(p.repeatMode);
  const warm=msg.h===this.warmed?this.warmAudio:null;
  clearTimeout(this.lease);this.standby=null;
  if(!warm)this.warmAudio?.pause();
  this.warmAudio=null;this.warmed=null;
  let confirmed=false;
  const ready=()=>{
   if(!confirmed&&this.peers.has(peer)&&expectedRequest===p.playRequest){
    confirmed=true;this.send(peer,{type:'started',token:msg.token}).catch(()=>{confirmed=false;});
   }
  };
  await p.playTrack(track,index,queue,null,{position:Math.max(0,msg.position),warm,ready,ack:{peer,token:msg.token}});
  const request=expectedRequest;
  let lastCheck=0;
  while(true){
   if(request!==p.playRequest||!this.peers.has(peer))break;
   if(p.nativePlayback&&p.nativeConfirmedId!==track.id&&window.AndroidBridge?.getPlaybackState&&performance.now()-lastCheck>300){
    lastCheck=performance.now();
    const snapshot=JSON.parse(window.AndroidBridge.getPlaybackState());
    if(snapshot.playing&&snapshot.id===track.id)p.applyNativeState(snapshot);
   }
   if(p.currentTrack?.id===track.id&&p.isPlaying&&(!p.nativePlayback?!p.audio.paused:p.nativeConfirmedId===track.id)){
    const actual=p.getCurrentTime(),expected=msg.position+(msg.playing?(performance.now()-started)/1000:0);
    if(!p.nativePlayback&&!confirmed&&Math.abs(actual-expected)>.16&&expected<p.getDuration())p.seekToTime(expected);
    if(confirmed)return;
    await this.send(peer,{type:'started',token:msg.token});return;
   }
   if(performance.now()-started>=receiverTimeout)break;
   await wait(40);
  }
  if(request===p.playRequest&&p.currentTrack?.id===track.id&&msg.playing)p.pause();
  throw Error('start');
 }
 command(peer,op,extra={}){
  const state=this.peers.get(peer)?.state;
  return this.send(peer,{type:'command',op,rev:state?.rev,index:state?.index,...extra}).catch(()=>this.fail('Нет связи с устройством'));
 }
 async execute(peer,m){
  const p=this.player;
  if(m.op==='take')return this.handoff(peer);
  if(m.op==='volume'&&Number.isFinite(m.value)){p.setVolume(limit(m.value,0,1));return;}
  if(m.op==='load'){
   if(!Array.isArray(m.hashes)||m.hashes[m.at]!==m.h)throw Error('missing');
   const t=this.track(m.h);if(!t)throw Error('missing');
   const queue=[];let index=0;
   for(const [i,h] of m.hashes.entries()){
    const found=this.track(h);
    if(found){if(i===m.at)index=queue.length;queue.push(found);}
   }
   await p.playTrack(t,index,queue);return;
  }
  if(m.op==='add'){
   const t=this.track(m.h);if(!t)throw Error('missing');
   p.addToQueue(t);return;
  }
  this.state();
  if(m.rev!==this.version||m.index!==p.queueIndex)return;
  const future=new Set(p.getUpcomingQueue().map(e=>e.index));
  switch(m.op){
   case 'shuffle':p.toggleShuffle();break;
   case 'repeat':p.toggleRepeat();break;
   case 'removeMany':if(Array.isArray(m.indices))p.removeUpcomingTracks(m.indices.filter(i=>future.has(i)));break;
   case 'pause':p.pause();break;
   case 'play':if(!p.isPlaying)p.play();break;
   case 'next':p.next();break;
   case 'prev':p.prev();break;
   case 'seek':if(Number.isFinite(m.value))p.seekToTime(limit(m.value,0,p.getDuration()));break;
   case 'move':if(future.has(m.from)&&future.has(m.to))p.moveUpcomingTrack(m.from,m.to);break;
   case 'remove':if(future.has(m.from))p.removeFromQueue(m.from);break;
   case 'select':if(Number.isInteger(m.from)&&p.queue[m.from])await p.playTrack(p.queue[m.from],m.from);break;
   case 'clear':p.clearUpcomingQueue();break;
  }
 }
}
