// Only the UI follows the active output. WifiRemote always publishes the real
// local engine, so a mirrored track cannot be broadcast back as local playback.
const clamp=v=>Math.min(1,Math.max(0,v));
const events=['onTrackChange','onPlayStateChange','onTimeUpdate','onQueueChange','onVolumeChange','onShuffleChange','onRepeatChange'];
export function remoteTime(state,now=performance.now()){
 const elapsed=state.playing?Math.max(0,now-state.received)/1000:0;
 return Math.min(state.duration||Infinity,Math.max(0,(state.position||0)+elapsed));
}

export class PlaybackOutput {
 constructor(remote){
  this.remote=remote;
  this.local=remote.player;
  this.ui=remote.sync.app.ui;
  this.callbacks={};
  this.queue=[];
  this.lastVolume=.5;
  this.view=new Proxy(this.local,{get:(target,key)=>{
   if(key==='remoteOutput')return !!this.following;
   if(this.following){
    if(Object.prototype.hasOwnProperty.call(this.callbacks,key))return this.callbacks[key];
    if(key in this.controls)return this.controls[key];
    if(key in this.display)return this.display[key];
   }
   const value=target[key];
   return typeof value==='function'?value.bind(target):value;
  }});
  this.display={};
  this.controls={
   getCurrentTime:()=>remoteTime(this.state),getDuration:()=>this.state.duration||0,
   togglePlay:()=>this.send(this.state.playing?'pause':'play'),
   pause:()=>this.send('pause'),play:()=>this.send('play'),
   prev:()=>this.send('prev'),next:()=>this.send('next'),
   toggleShuffle:()=>this.send('shuffle'),toggleRepeat:()=>this.send('repeat'),
   seek:percent=>this.send('seek',{value:percent*this.state.duration/100}),
   seekToTime:value=>this.send('seek',{value}),
   setVolume:value=>this.setVolume(value),
   toggleMute:()=>this.setVolume(this.display.volume?0:this.lastVolume),
   playbackOrder:()=>this.order,
   getUpcomingQueue:()=>this.order.slice(this.order.indexOf(this.state.index)+1).map(index=>({index,track:this.queue[index]})),
   getNextQueueEntry:()=>this.controls.getUpcomingQueue()[0]||null,
   addToQueue:t=>this.send('add',{h:remote.hash(t)}),
   moveUpcomingTrack:(from,to)=>this.send('move',{from,to}),
   removeFromQueue:from=>this.send('remove',{from}),
   clearUpcomingQueue:()=>this.send('clear'),
   removeUpcomingTracks:indices=>this.send('removeMany',{indices}),
   playTrack:(track,index,queue)=>this.choose(track,index,queue)
  };
 }
 install(){
  for(const name of events){
   const fn=this.local[name];
   this.callbacks[name]=(...args)=>fn?.apply(this.local,args);
   this.local[name]=(...args)=>{
    if(this.following&&name==='onPlayStateChange'&&args[0])this.unfollow();
    if(!this.following)this.callbacks[name](...args);
   };
  }
  this.ui.player=this.view;
  window.playeriumComputerVolume=direction=>{
   if(this.following&&this.fullscreen())this.setVolume(this.display.volume+direction*.05);
  };
  const full=document.getElementById('mobileFullscreenPlayer');
  if(full&&window.AndroidBridge?.routeVolumeKeys){
   new MutationObserver(()=>this.routeKeys()).observe(full,{attributes:true,attributeFilter:['class']});
   document.addEventListener('visibilitychange',()=>this.routeKeys());
  }
  this.sampleVolume();
  setInterval(()=>{
   this.sampleVolume();
   if(this.following&&!document.hidden)this.callbacks.onTimeUpdate(remoteTime(this.state),this.state.duration);
  },200);
 }
 sampleVolume(){
  if(!window.AndroidBridge?.getMediaVolume)return;
  if(!this.remote.peers.size&&!document.querySelector('.connect-dialog[open]'))return;
  const value=window.AndroidBridge.getMediaVolume();
  if(!Number.isFinite(value)||this.local.volume===value)return;
  this.local.volume=value;this.local.isMuted=value===0;
  if(value>0)this.local.previousVolume=value;
  this.local.onVolumeChange?.(value,value===0);
  this.remote.publish();this.remote.render?.();
 }
 fullscreen(){return !document.hidden&&document.getElementById('mobileFullscreenPlayer')?.classList.contains('active');}
 routeKeys(){window.AndroidBridge?.routeVolumeKeys?.(!!(this.following&&this.fullscreen()));}
 send(op,args){return this.remote.command(this.following,op,args);}
 choose(track,index,queue){
  if(!queue&&this.queue[index]?.id===track.id)return this.send('select',{from:index});
  const h=this.remote.hash(track);
  if(!h)return this.remote.fail('Для воспроизведения на другом устройстве сначала синхронизируйте трек');
  const hashes=(queue||[track]).map(t=>this.remote.hash(t));
  return this.send('load',{h,hashes,at:queue?index:0});
 }
 setVolume(value){
  if(!Number.isFinite(value))return;
  value=clamp(value);
  if(!this.following){this.local.setVolume(value);this.remote.publish(true);this.remote.render?.();return;}
  if(value)this.lastVolume=value;
  this.volumeUntil=performance.now()+300;
  this.display.volume=value;this.display.isMuted=value===0;
  this.callbacks.onVolumeChange(value,value===0);
  this.remote.render?.();
  clearTimeout(this.volumeTimer);
  const peer=this.following;
  const flush=()=>{if(peer===this.following){this.sentAt=performance.now();this.send('volume',{value});}};
  const delay=45-(performance.now()-(this.sentAt||0));
  if(delay>0)this.volumeTimer=setTimeout(flush,delay);else flush();
 }
 unfollow(){
  if(!this.following)return;
  this.following=null;this.state=null;this.volumeUntil=0;clearTimeout(this.volumeTimer);
  this.routeKeys();
  this.ui.syncPlayerDisplay();
  const p=this.local;
  p.onQueueChange?.(p.queue,p.queueIndex);
  p.onShuffleChange?.(p.isShuffle);p.onRepeatChange?.(p.repeatMode);
  p.onVolumeChange?.(p.volume,p.isMuted);
  this.remote.render?.();
 }
 update(){
  const r=this.remote,peer=r.selectedPeer?.(),state=r.peers.get(peer)?.state;
  if(this.local.isPlaying||!state||!state.title||this.following&&this.following!==peer)this.unfollow();
  if(this.local.isPlaying||!state?.title||(!this.following&&!state.playing))return;
  const prev=this.state,previous=this.display;
  this.following=peer;this.state=state;
  const changed=prev?.rev!==state.rev||prev?.queue!==state.queue;
  if(changed){
   this.queue=[];this.order=[];
   for(const e of state.queue||[]){
    if(!Number.isInteger(e.i)||e.i<0||e.i>=state.queue.length)continue;
    this.queue[e.i]=r.track(e.h)||{id:e.h||'remote-'+e.i,title:e.name,artist:e.artist};
    this.order.push(e.i);
   }
  }
  const track=r.track(state.h)||this.queue[state.index]||{id:state.h||'remote-current'};
  const volume=performance.now()<this.volumeUntil?previous.volume:clamp(state.volume??0);
  if(volume>0)this.lastVolume=volume;
  const currentTrack={...track,title:state.title,artist:state.artist,duration:state.duration};
  this.display={currentTrack,queue:this.queue,originalQueue:this.queue,queueIndex:state.index,
   isPlaying:state.playing,volume,isMuted:!volume,isShuffle:state.shuffle,repeatMode:state.repeat,
   playbackContext:{type:'remote',title:r.sync.phone?'Компьютер':'Телефон'}};
  const cb=this.callbacks;
  if(!prev)this.routeKeys();
  if(!prev||prev.h!==state.h||prev.title!==state.title||prev.artist!==state.artist||
     previous.currentTrack?.id!==currentTrack.id||previous.currentTrack?.pictureUrl!==currentTrack.pictureUrl)
   cb.onTrackChange(currentTrack);
  if(prev?.playing!==state.playing)cb.onPlayStateChange(state.playing);
  if(changed||prev?.index!==state.index)cb.onQueueChange(this.queue,state.index);
  if(!prev||prev.shuffle!==state.shuffle)cb.onShuffleChange(state.shuffle);
  if(!prev||prev.repeat!==state.repeat)cb.onRepeatChange(state.repeat);
  if(!prev||previous.volume!==volume)cb.onVolumeChange(volume,!volume);
  cb.onTimeUpdate(remoteTime(state),state.duration);
 }
}
