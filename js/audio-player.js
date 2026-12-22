/**
 * Spotify Local Player - Audio Engine
 * Coordinates HTML5 Audio, Web Audio API, Queuing, Shuffle, and Repeat.
 */


import {trackRange,trackVolume} from './track-edits.js';
import {Crossfade} from './crossfade.js';

export class AudioPlayer {
  constructor(library) {
    this.library = library;
    this.audio = new Audio();
    this.audio.preload = "metadata";
    this.audio.crossOrigin = "anonymous";
    this.playRequest = 0;
    this.sourceUrl = null;
    this.nativePlayback = false;
    this.onError = null;
    this.onLoadingChange = null;
    this.failedTracks = new Set();
    this.recentPlays=[];
    window.onNativePlayerState = state => this.applyNativeState(state);

    // Web Audio API context & nodes
    this.audioCtx = null;
    this.sourceNode = null;
    this.gainNode = null;
    this.nativeArtworkSent=new Map();
    this.isWebAudioInitialized = false;

    // Playback state
    this.currentTrack = null;
    this.isPlaying = false;
    this.isShuffle = false;
    this.repeatMode = "off"; // 'off' | 'all' | 'one'
    this.volume = 0.8;
    this.isMuted = false;
    this.previousVolume = 0.8;
    this.crossfadeSeconds = 0;
    this.crossfade = new Crossfade(this);

    // Queue & Context
    this.queue = [];
    this.originalQueue = [];
    this.queueIndex = -1;
    this.playbackContext = null;

    // Callbacks for UI updates
    this.onPlayStateChange = null;
    this.onTrackChange = null;
    this.onTimeUpdate = null;
    this.onQueueChange = null;
    this.onVolumeChange = null;
    this.onShuffleChange = null;
    this.onRepeatChange = null;

    this.setupAudioEvents();
    this.setupMediaSession();
    this.loadSavedPreferences();
  }

  initWebAudio() {
    if (window.AndroidBridge?.setPlaybackQueue) return;
    if (this.isWebAudioInitialized) return;
    try {
      const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtxClass();
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.gain.value = this.volume*this.currentTrackVolume();

      this.audio.volume = 1;
      this.sourceNode = this.audioCtx.createMediaElementSource(this.audio);
      this.sourceNode.connect(this.gainNode);
      this.gainNode.connect(this.audioCtx.destination);

      this.isWebAudioInitialized = true;
    } catch (e) {
      console.warn("Web Audio API initialization failed, falling back to basic audio:", e);
    }
  }

  setupAudioEvents() {
    const audio=this.audio;
    audio.addEventListener("playing",()=>{
      if(audio===this.audio&&this.currentTrack){
        this.rememberPlay(this.currentTrack.id);
        if(window.playeriumRust)window.dispatchEvent(new Event('playerium-audio-start'));
      }
    });
    audio.addEventListener("play", () => {
      if(audio!==this.audio)return;
      clearTimeout(this.previewTimer);
      this.isPlaying = true;
      this.crossfade.watch();
      if (this.onPlayStateChange) this.onPlayStateChange(true);
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
      this.notifyAndroidPlayback(true);
    });

    audio.addEventListener("pause", () => {
      if(audio!==this.audio||audio.ended&&this.crossfade.finish())return;
      this.isPlaying = false;
      this.expirePreviewLater();
      this.crossfade.watch();
      if (this.onPlayStateChange) this.onPlayStateChange(false);
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
      this.notifyAndroidPlayback(false);
    });

    audio.addEventListener("timeupdate", () => {
      if(audio!==this.audio)return;
      this.publishWebTime();
      this.crossfade.tick();
    });

    audio.addEventListener("ended", () => {
      if(audio!==this.audio||this.crossfade.finish())return;
      this.notifyAndroidPlayback(false);
      this.expirePreviewLater();
      this.handleTrackEnded();
    });

    audio.addEventListener("error", () => {if(audio===this.audio)this.handlePlaybackError("Не удалось воспроизвести файл. Проверьте доступ к папке.");});
  }

  webRange(){return trackRange(this.currentTrack,Number.isFinite(this.audio.duration)?this.audio.duration:this.currentTrack?.duration);}

  publishWebTime(){this.onTimeUpdate?.(this.getCurrentTime(),this.getDuration());}

  async resolveAudioURL(track){
    if(track.unavailable&&!track.filePath)throw Error('Файл недоступен. Восстановите доступ к папке через «Добавить папку».');
    if(track.filePath&&window.electronAPI?.getAudioSource){
      const source=await window.electronAPI.getAudioSource(track.filePath,{fileSize:track.fileSize,lastModified:track.lastModified,downloadId:track.downloadId});
      if(typeof source==='string')return source;
      const saved=await this.library.relocateTrack(track.id,source.file);
      if(saved){Object.assign(track,saved);this.refreshEditedTrack(saved);}
      return source.url;
    }
    const file=await this.library.getAudioFile(track);
    if(!file)throw Error('Нет доступа к файлу. Добавьте папку заново, чтобы восстановить доступ.');
    return URL.createObjectURL(file);
  }

  notifyAndroidPlayback(isPlaying) {
    if (window.AndroidBridge && typeof window.AndroidBridge.updatePlaybackState === "function") {
      try {
        const t = this.currentTrack;
        if (t) {
          window.AndroidBridge.updatePlaybackState(
            t.title || "Неизвестный трек",
            t.artist || "Неизвестный исполнитель",
            "",
            Boolean(isPlaying),
            t.pictureUrl || ""
          );
        }
      } catch (err) {
        console.warn("AndroidBridge updatePlaybackState error:", err);
      }
    }
  }

  setupMediaSession() {
    // Android's service owns the system media session, including notification controls.
    if(window.AndroidBridge?.setPlaybackQueue)return;
    if (!("mediaSession" in navigator)) return;

    navigator.mediaSession.setActionHandler("play", () => this.play());
    navigator.mediaSession.setActionHandler("pause", () => this.pause());
    navigator.mediaSession.setActionHandler("previoustrack", () => this.prev());
    navigator.mediaSession.setActionHandler("nexttrack", () => this.next());
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (Number.isFinite(details.seekTime)) this.seekToTime(details.seekTime);
    });
  }

  updateMediaSessionMetadata(track) {
    if(window.AndroidBridge?.setPlaybackQueue)return;
    if (!("mediaSession" in navigator) || !track) return;
    const artwork = [];
    if (track.pictureUrl) {
      artwork.push({ src: track.pictureUrl, sizes: "512x512", type: "image/jpeg" });
    }

    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || "Неизвестный трек",
      artist: track.artist || "Неизвестный исполнитель",
      artwork
    });
  }

  // --- Playback Control ---

  async playTrack(track, queueIndex = 0, newQueue = null, context = null, transfer = null) {
    if (!track) return;
    this.crossfade.cancel();
    const request = ++this.playRequest;
    this.nativePlayRequestedAt=Date.now();
    this.pendingTrack=track;this.onLoadingChange?.(track);
    try {
    let preview;
    if(track.catalog) {
      try {
        const pendingId=track.id;
        const result=await this.library.previewTrack(track);
        track=result.track;preview=result.blob;
        if(request!==this.playRequest)return;
        if(newQueue){newQueue=newQueue.map(t=>t.id===pendingId?track:t);if(newQueue[queueIndex]!==track)queueIndex=newQueue.findIndex(t=>t.id===track.id);}
        this.queue=this.queue.map(t=>t.id===pendingId?track:t);
        this.originalQueue=this.originalQueue.map(t=>t.id===pendingId?track:t);
      }catch(error){if(request===this.playRequest)this.onError?.(error.message);return;}
    }
    if(track.nativeUri && newQueue && window.AndroidBridge?.setPlaybackQueue){newQueue=newQueue.filter(t=>t.nativeUri);if(newQueue[queueIndex]!==track)queueIndex=newQueue.findIndex(t=>t.id===track.id);}
    clearTimeout(this.previewTimer);this.expiredPreview=null;this.previewURL=null;
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    if (this.sourceUrl?.startsWith("blob:")) URL.revokeObjectURL(this.sourceUrl);
    this.sourceUrl = null;

    // Android hands the queue to ExoPlayer. WebAudio can block on user activation.
    const nativeTarget=track.nativeUri&&window.AndroidBridge?.setPlaybackQueue&&(newQueue||this.queue).every(t=>t.nativeUri);
    if(!nativeTarget)this.initWebAudio();
    if (!nativeTarget && this.audioCtx && this.audioCtx.state === "suspended") {
      await this.audioCtx.resume();
      if (request !== this.playRequest) return;
    }

    if (newQueue) {
      this.originalQueue = [...newQueue];
      if (!transfer && this.isShuffle && !(track.nativeUri && window.AndroidBridge?.setPlaybackQueue)) {
        this.queue = this.createShuffledQueue(newQueue, track);
        this.queueIndex = 0;
      } else {
        this.queue = [...newQueue];
        this.queueIndex = queueIndex;
      }
    } else if (this.queue.length === 0) {
      this.queue = [track];
      this.originalQueue = [track];
      this.queueIndex = 0;
    } else {
      this.queueIndex = queueIndex;
    }

    if (newQueue) this.playbackContext = context ? { ...context } : null;

    this.currentTrack = track;

    this.nativePlayback = !!(track.nativeUri && window.AndroidBridge?.setPlaybackQueue && this.queue.every(t => t.nativeUri));
    if(!this.nativePlayback)this.applyTrackVolume();
    if (this.nativePlayback) {
      this.nativeConfirmedId=null;
      if(transfer&&this.isShuffle){this.nativePlaybackOrder=this.queue.map((_,i)=>i);this.nativeOrderKey=this.queueOrderKey();}
      this.syncNativeQueue(true,true,transfer?.position??null,transfer?.ack);
      this.onTrackChange?.(track);
      this.onQueueChange?.(this.queue, this.queueIndex);
      return;
    }
    window.AndroidBridge?.playbackCommand?.("stop", 0);
    try {
      const warm=transfer?.warm;
      const url=preview?URL.createObjectURL(preview):warm?.src||await this.resolveAudioURL(track);
      if (request !== this.playRequest) { if (url?.startsWith("blob:")) URL.revokeObjectURL(url); return; }
      this.sourceUrl = url;
      this.previewURL=preview?url:null;
      this.expiredPreview=null;
      if(warm?.src){
        this.sourceNode?.disconnect();
        this.audio=warm;this.setupAudioEvents();
        if(this.audioCtx&&this.gainNode){
          this.sourceNode=this.audioCtx.createMediaElementSource(warm);this.sourceNode.connect(this.gainNode);
        }
        this.applyTrackVolume();
      }else this.audio.src = url;
      const {start}=trackRange(track);
      const target=start+(transfer?.position||0);
      const running=warm&&!warm.paused&&!warm.seeking&&warm.readyState>=3&&Math.abs(warm.currentTime-target)<.15;
      if(!running&&(start||transfer))this.audio.currentTime=target;
      if(warm)warm.muted=false;
      await this.audio.play();
      if(transfer&&request===this.playRequest&&!this.audio.paused){
        if(!this.isPlaying){
          this.isPlaying=true;this.crossfade.watch();this.onPlayStateChange?.(true);
          this.rememberPlay(track.id);
          if(window.playeriumRust)window.dispatchEvent(new Event('playerium-audio-start'));
        }
        if(!this.audio.seeking&&this.audio.readyState>=3)transfer.ready?.();
      }
      if (request !== this.playRequest) return;
      this.failedTracks.clear();
      this.updateMediaSessionMetadata(track);
      this.onTrackChange?.(track);
      this.onQueueChange?.(this.queue, this.queueIndex);
    } catch (error) {
      if (request !== this.playRequest) return;
      this.audio.pause();
      this.expirePreviewLater();
      this.isPlaying = false;
      this.onPlayStateChange?.(false);
      this.onError?.(error.message || "Не удалось воспроизвести трек");
    }
    }finally{if(request===this.playRequest){this.pendingTrack=null;this.onLoadingChange?.(null);}}
  }

  syncNativeQueue(play = this.isPlaying, reset = false, position = null, ack = null) {
    if (!this.nativePlayback) return;
    this.nativeMediaIds=this.queue.map(t=>t.id);
    const tracks=this.queue.map(t=>({id:t.id,uri:t.nativeUri,title:t.title,artist:t.artist,album:t.album,trackVolume:trackVolume(t),queueOrigin:t.queueOrigin,queueEntry:t.queueEntry,...(t.userEdits?.trim?{trimStart:Math.round(t.userEdits.trim.start*1000),trimEnd:Math.round(t.userEdits.trim.end*1000)}:{})})),signature=JSON.stringify([tracks,this.crossfadeSeconds]);
    const requestedAt=play&&reset?this.nativePlayRequestedAt||Date.now():0;
    if(!ack&&reset&&play&&signature===this.nativeQueueSignature&&window.AndroidBridge.selectPlaybackTrack?.(tracks[this.queueIndex]?.id,this.queueIndex,true,Number.isFinite(position)?Math.round(position*1000):0,requestedAt)){
      this.publishNativeArtwork();return;
    }
    window.AndroidBridge.setPlaybackQueue(JSON.stringify({ tracks, index: this.queueIndex, play, reset,requestedAt,ack,
      repeat: this.repeatMode, shuffle:this.isShuffle, volume: this.volume, crossfade:this.crossfadeSeconds,
      ...(this.isShuffle&&this.playbackOrder().length===this.queue.length?{playbackOrder:this.playbackOrder()}:{}),
      ...(Number.isFinite(position) ? {position:Math.max(0,Math.round(position * 1000))} : {}) }));
    this.nativeQueueSignature=signature;
    this.publishNativeArtwork();
  }

  queueOrderKey() { return JSON.stringify(this.queue.map(t=>[t.id,t.nativeUri,t.queueEntry])); }

  playbackOrder() {
    if(!this.nativePlayback||!this.isShuffle)return this.queue.map((_,index)=>index);
    return this.nativeOrderKey===this.queueOrderKey()?this.nativePlaybackOrder||[]:[];
  }

  getUpcomingQueue() {
    const order=this.playbackOrder(),position=order.indexOf(this.queueIndex);
    return (position<0&&this.queueIndex>=0?[]:order.slice(position+1)).map(index=>({track:this.queue[index],index}));
  }

  getNextQueueEntry() {
    const upcoming=this.getUpcomingQueue();if(upcoming.length)return upcoming[0];
    const first=this.playbackOrder()[0];
    return this.repeatMode==='all'&&first!==undefined?{track:this.queue[first],index:first}:null;
  }

  publishNativeArtwork() {
    if(!this.nativePlayback||!window.AndroidBridge?.storePlaybackArtwork)return;
    for(const track of [this.currentTrack,this.getNextQueueEntry()?.track]) {
      const blob=track?.pictureBlob;
      const nativeId=this.nativeMediaIds?.[this.queue.indexOf(track)]||track?.id;
      if(!blob||blob.size>4*1024*1024||this.nativeArtworkSent.get(nativeId)===blob)continue;
      this.nativeArtworkSent.set(nativeId,blob);
      if(this.nativeArtworkSent.size>256)this.nativeArtworkSent.delete(this.nativeArtworkSent.keys().next().value);
      blob.arrayBuffer().then(buffer=>{
        if(this.nativeArtworkSent.get(nativeId)!==blob)return;
        const bytes=new Uint8Array(buffer),chunks=[];
        for(let i=0;i<bytes.length;i+=32768)chunks.push(String.fromCharCode(...bytes.subarray(i,i+32768)));
        window.AndroidBridge?.storePlaybackArtwork?.(nativeId,btoa(chunks.join('')));
      }).catch(()=>{if(this.nativeArtworkSent.get(nativeId)===blob)this.nativeArtworkSent.delete(nativeId);});
    }
  }

  stopTrack() {
    ++this.playRequest;this.pause();window.AndroidBridge?.playbackCommand?.('stop',0);
    this.audio.removeAttribute('src');this.audio.load();
    if(this.sourceUrl?.startsWith('blob:'))URL.revokeObjectURL(this.sourceUrl);this.sourceUrl=null;
    this.currentTrack=null;this.nativePlayback=false;this.onTrackChange?.(null);
  }

  removeTrack(id) {
    const currentId=this.currentTrack?.id;
    this.queue=this.queue.filter(t=>t.id!==id);this.originalQueue=this.originalQueue.filter(t=>t.id!==id);
    this.queueIndex=currentId?this.queue.findIndex(t=>t.id===currentId):-1;
    if(this.nativePlayback)this.syncNativeQueue();this.onQueueChange?.(this.queue,this.queueIndex);
  }

  applyNativeState(state) {
    if (!state) return;
    if(Number.isFinite(state.startLatencyMs))this.lastNativeStartMs=state.startLatencyMs;
    if(state.queue)this.nativeMediaIds=state.queue;
    if (state.error) this.onError?.(state.error);
    if (state.queue?.length && ((!this.nativePlayback && !this.currentTrack) || state.queue.length!==this.queue.length || state.tracks?.some((saved,i)=>saved?.uri&&(saved.uri!==this.queue[i]?.nativeUri||(saved.queueOrigin==='manual')!==(this.queue[i]?.queueOrigin==='manual')||(saved.queueEntry||'')!==(this.queue[i]?.queueEntry||''))))) {
      this.queue = state.queue.map((id, index) => {
        const saved = state.tracks?.[index];
        const base=this.library.getTrackById(id)
          || (saved?.uri && [...(this.library.tracks?.values() || [])].find(t => t.nativeUri === saved.uri))
           || (saved?.uri ? {id, nativeUri:saved.uri, title:saved.title, artist:saved.artist,album:saved.album,trackVolume:saved.trackVolume, duration:Math.max(0,state.duration / 1000)} : null);
        return base&&saved?.queueOrigin==='manual'?{...base,queueOrigin:'manual',queueEntry:saved.queueEntry}:base;
      });
      // Preserve native indices; never replace the playing queue with a partial import.
      if (this.queue.some(track => !track)) { this.queue = []; return; }
      if (this.queue.length) { this.originalQueue = [...this.queue]; this.nativePlayback = true; }
    }
    if (!this.nativePlayback) return;
    if(Number.isFinite(state.volume)&&state.volume>=0&&state.volume<=1&&this.volume!==state.volume){this.volume=state.volume;this.isMuted=this.volume===0;this.onVolumeChange?.(this.volume,this.isMuted);if(!window.AndroidBridge?.getMediaVolume)this.savePreferences();}
    // Replace provisional native metadata once the library has finished loading.
    this.queue = this.queue.map(track => {const base=this.library.getTrackById?.(track.id)
       || [...(this.library.tracks?.values() || [])].find(saved => saved.nativeUri === track.nativeUri)
       || track;if(track.queueOrigin==='manual'){const entry=track.queueEntry;Object.assign(track,base,{queueOrigin:'manual',queueEntry:entry});return track;}return base;});
    const previousOrder=JSON.stringify(this.playbackOrder()),previousRepeat=this.repeatMode,previousShuffle=this.isShuffle;
    const waitingShuffle=this.pendingNativeShuffle&&Date.now()<this.pendingNativeShuffle.until&&state.shuffle!==this.pendingNativeShuffle.value;
    if(!waitingShuffle)this.pendingNativeShuffle=null;
    if(!waitingShuffle&&typeof state.shuffle==='boolean'&&this.isShuffle!==state.shuffle){this.isShuffle=state.shuffle;this.onShuffleChange?.(this.isShuffle);this.savePreferences();}
    const repeat=['off','one','all'][state.repeat];
    const waitingRepeat=this.pendingNativeRepeat&&Date.now()<this.pendingNativeRepeat.until&&repeat!==this.pendingNativeRepeat.value;
    if(!waitingRepeat)this.pendingNativeRepeat=null;
    if(!waitingRepeat&&repeat&&repeat!==this.repeatMode){this.repeatMode=repeat;this.onRepeatChange?.(repeat);this.savePreferences();}
    if(!waitingShuffle&&Array.isArray(state.playbackOrder)&&state.playbackOrder.length===this.queue.length&&new Set(state.playbackOrder).size===this.queue.length&&state.playbackOrder.every(index=>Number.isInteger(index)&&index>=0&&index<this.queue.length)){
      this.nativePlaybackOrder=state.playbackOrder.slice();this.nativeOrderKey=this.queueOrderKey();
    }else if(!waitingShuffle&&state.playbackOrder!==undefined){this.nativePlaybackOrder=null;this.nativeOrderKey=null;}
    const orderChanged=previousOrder!==JSON.stringify(this.playbackOrder())||previousRepeat!==this.repeatMode||previousShuffle!==this.isShuffle;
    const nativeUri = state.tracks?.[state.index]?.uri;
    const index = Number.isInteger(state.index) && (this.queue[state.index]?.id === state.id || (nativeUri && this.queue[state.index]?.nativeUri === nativeUri)) ? state.index : this.queue.findIndex(t => t.id === state.id);
    if (index < 0) return;
    if (this.currentTrack !== this.queue[index] || this.queueIndex !== index) {
      this.queueIndex = index;
      this.currentTrack = this.queue[index];
      this.onTrackChange?.(this.currentTrack);
      this.onQueueChange?.(this.queue, index);
      this.publishNativeArtwork();
    }else if(orderChanged){this.onQueueChange?.(this.queue,index);this.publishNativeArtwork();}
    if (this.isPlaying !== state.playing) {
      this.isPlaying = state.playing;
      this.onPlayStateChange?.(state.playing);
    }
    this.nativeConfirmedId=state.playing?this.currentTrack?.id:null;
    this.nativeSampleAt=performance.now()-Math.min(500,Math.max(0,Date.now()-(state.sampleTime||Date.now())));
    this.nativeTime = state.position / 1000;
    this.nativeDuration = state.duration / 1000;
    this.onTimeUpdate?.(this.nativeTime, this.nativeDuration);
  }

  getCurrentTime() {
    if(this.nativePlayback)return this.nativeTime||0;
    const range=this.webRange();
    return Math.max(0,Math.min(range.duration,this.audio.currentTime-range.start));
  }

  getDuration() { return this.nativePlayback ? this.nativeDuration || trackRange(this.currentTrack).duration : this.webRange().duration; }

  handlePlaybackError(message) {
    const id = this.currentTrack?.id;
    if (!id || this.failedTracks.has(id)) { this.pause(); return; }
    this.failedTracks.add(id);
    this.onError?.(message);
    if (this.failedTracks.size >= this.queue.length) { this.pause(); return; }
    // Errors bypass repeat-one; never loop forever on broken tracks.
    const next = this.queue.findIndex((t, i) => i > this.queueIndex && !this.failedTracks.has(t.id));
    if (next >= 0) this.playTrack(this.queue[next], next);
    else this.pause();
  }

  togglePlay() {
    if (!this.currentTrack && this.queue.length > 0) {
      this.playTrack(this.queue[0], 0);
      return;
    }
    if (this.isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  expirePreviewLater(){
    clearTimeout(this.previewTimer);
    const url=this.previewURL;
    if(!url||url!==this.sourceUrl)return;
    this.previewTimer=setTimeout(()=>{
      if(this.sourceUrl!==url||!this.audio.paused)return;
      this.expiredPreview={id:this.currentTrack?.id,position:this.audio.ended?0:this.audio.currentTime};
      this.audio.removeAttribute('src');this.audio.load();
      URL.revokeObjectURL(url);
      this.previewURL=this.sourceUrl=null;
    },5*60*1000);
  }

  play() {
    if(!this.sourceUrl&&this.currentTrack&&this.expiredPreview?.id===this.currentTrack.id){
      return this.playTrack(this.currentTrack,this.queueIndex,null,null,{position:this.expiredPreview.position});
    }
    if (this.nativePlayback) { window.AndroidBridge.playbackCommand("play", 0); return; }
    if (!this.currentTrack || !this.sourceUrl) return;
    if(this.currentTrack.userEdits?.trim&&this.audio.currentTime>=this.webRange().end)this.seekToTime(0);
    this.initWebAudio();
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      this.audioCtx.resume();
    }
    this.audio.play().catch(() => this.onError?.("Не удалось продолжить воспроизведение"));
  }

  pause() {
    ++this.playRequest;
    this.crossfade.cancel();
    this.pendingTrack=null;this.onLoadingChange?.(null);
    if (this.nativePlayback) window.AndroidBridge.playbackCommand("pause", 0);
    this.audio.pause();
  }

  next() {
    if (this.queue.length === 0) return;
    if(this.nativePlayback){window.AndroidBridge?.playbackCommand?.('next',0);return;}

    let nextIndex = this.queueIndex + 1;
    if (nextIndex >= this.queue.length) {
      if (this.repeatMode === "all") {
        nextIndex = 0;
      } else {
        // End of queue reached
        this.pause();
        return;
      }
    }

    this.queueIndex = nextIndex;
    this.playTrack(this.queue[this.queueIndex], this.queueIndex);
  }

  prev() {
    if (this.queue.length === 0) return;
    if(this.nativePlayback){window.AndroidBridge?.playbackCommand?.('previous',0);return;}

    // If more than 3 seconds in, restart current track
    if (this.getCurrentTime() > 3) {
      this.seek(0);
      return;
    }

    let prevIndex = this.queueIndex - 1;
    if (prevIndex < 0) {
      prevIndex = this.repeatMode === "all" ? this.queue.length - 1 : 0;
    }

    this.queueIndex = prevIndex;
    this.playTrack(this.queue[this.queueIndex], this.queueIndex);
  }

  handleTrackEnded() {
    if(this.crossfade.finish())return;
    if (this.repeatMode === "one") {
      this.seek(0);
      this.play();
    } else {
      this.next();
    }
  }

  seek(percent) {
    this.seekToTime(this.getDuration()*percent/100);
  }

  seekToTime(seconds) {
    if (this.nativePlayback) { window.AndroidBridge.playbackCommand("seek", Math.max(0, seconds) * 1000); return; }
    this.crossfade.cancel();
    const range=this.webRange();
    if(range.duration&&Number.isFinite(seconds))this.audio.currentTime=range.start+Math.max(0,Math.min(seconds,range.duration));
  }

  currentTrackVolume() {
    return this.trackVolumePreview && this.trackVolumePreview.id===this.currentTrack?.id?this.trackVolumePreview.volume/100:trackVolume(this.currentTrack);
  }

  applyTrackVolume() {
    const gain=this.currentTrackVolume();
    if(this.nativePlayback){window.AndroidBridge?.playbackCommand?.('trackVolume',gain);return;}
    const level=this.volume*gain*this.crossfade.gains();
    if(this.gainNode)this.gainNode.gain.value=level;
    else this.audio.volume=Math.min(1,level);
  }

  previewTrackVolume(id,volume) {
    this.trackVolumePreview=id?{id,volume:Math.max(0,Math.min(200,Number(volume)||0))}:null;
    this.applyTrackVolume();
  }

  refreshEditedTrack(track) {
    this.crossfade.cancel();
    const update=entry=>{if(entry?.id===track.id){const origin=entry.queueOrigin,occurrence=entry.queueEntry;Object.assign(entry,track);if(origin==='manual'){entry.queueOrigin=origin;entry.queueEntry=occurrence;}}return entry;};
    this.queue=this.queue.map(update);this.originalQueue=this.originalQueue.map(update);
    if(this.currentTrack?.id===track.id){
      update(this.currentTrack);this.applyTrackVolume();this.updateMediaSessionMetadata(this.currentTrack);this.onTrackChange?.(this.currentTrack);
      if(!this.nativePlayback){const range=this.webRange();if(this.audio.currentTime<range.start||this.audio.currentTime>=range.end)this.seekToTime(0);this.publishWebTime();this.crossfade.watch();}
    }
    if(this.nativePlayback){this.syncNativeQueue(this.isPlaying,false);this.publishNativeArtwork();}
    this.onQueueChange?.(this.queue,this.queueIndex);
  }

  setVolume(val) {
    const v = Math.max(0, Math.min(1, parseFloat(val)));
    this.volume = Number.isFinite(v) ? v : 0.8;
    if(window.AndroidBridge?.setMediaVolume)this.volume=window.AndroidBridge.setMediaVolume(this.volume);
    else if(this.nativePlayback)window.AndroidBridge.playbackCommand("volume",this.volume);
    this.isMuted = this.volume === 0;
    if (this.volume > 0) this.previousVolume = this.volume;

    this.applyTrackVolume();

    if (this.onVolumeChange) this.onVolumeChange(this.volume, this.isMuted);
    if(!window.AndroidBridge?.getMediaVolume)this.savePreferences();
  }

  setCrossfade(seconds){
    this.crossfadeSeconds=Math.max(0,Math.min(10,Math.round(Number(seconds)||0)));
    this.crossfade.cancel();this.crossfade.watch();
    if(this.nativePlayback)window.AndroidBridge?.playbackCommand?.('crossfade',this.crossfadeSeconds);
    this.savePreferences();
  }

  toggleMute() {
    if (this.isMuted) {
      this.setVolume(this.previousVolume || 0.8);
      this.isMuted = false;
    } else {
      this.previousVolume = this.volume;
      this.setVolume(0);
      this.isMuted = true;
    }
    if (this.onVolumeChange) this.onVolumeChange(this.volume, this.isMuted);
  }

  toggleShuffle() {
    this.crossfade.cancel();
    this.isShuffle = !this.isShuffle;
    if(this.nativePlayback){
      this.pendingNativeShuffle={value:this.isShuffle,until:Date.now()+2500};
      window.AndroidBridge?.playbackCommand?.('shuffle',this.isShuffle?1:0);
      this.nativePlaybackOrder=null;this.nativeOrderKey=null;
      this.savePreferences();this.onShuffleChange?.(this.isShuffle);this.onQueueChange?.(this.queue,this.queueIndex);return;
    }
    if (this.isShuffle) {
      this.queue = this.createShuffledQueue(this.originalQueue, this.currentTrack);
      this.queueIndex = 0;
    } else {
      this.queue = [...this.originalQueue];
      this.queueIndex = this.currentTrack
        ? this.queue.findIndex((t) => t.id === this.currentTrack.id)
        : 0;
    }

    this.syncNativeQueue();
    this.savePreferences();
    if (this.onShuffleChange) this.onShuffleChange(this.isShuffle);
    if (this.onQueueChange) this.onQueueChange(this.queue, this.queueIndex);
  }

  rememberPlay(id){
    if(!id||this.recentPlays[0]===id)return;
    this.recentPlays=[id,...this.recentPlays.filter(v=>v!==id)].slice(0,500);
  }

  createShuffledQueue(list, current, random = Math.random) {
    const result = [...list];
    // Preserve the exact queue entry when the same recording occurs twice.
    let currentIndex=current?result.indexOf(current):-1;
    if(current&&currentIndex<0)currentIndex=result.findIndex(t=>current.queueEntry?t.queueEntry===current.queueEntry:t.id===current.id);
    const pinned=currentIndex<0?null:result.splice(currentIndex,1)[0];
    // Fisher-Yates gives every permutation of the remaining entries equal odds.
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    // Stable sort preserves random order inside each recency group.
    const recent=new Map(this.recentPlays.map((id,i)=>[id,i]));
    const seen=new Set(pinned?[pinned.id]:[]);
    const ranked=result.map(track=>{
      const duplicate=seen.has(track.id);seen.add(track.id);
      const age=recent.get(track.id);
      return {track,rank:duplicate?1000:age===undefined?0:age<3?recent.size-age:Math.ceil((recent.size-age)/5)};
    });
    ranked.sort((a,b)=>a.rank-b.rank);
    result.splice(0,result.length,...ranked.map(entry=>entry.track));
    if(pinned)result.unshift(pinned);
    return result;
  }

  toggleRepeat() {
    this.crossfade.cancel();
    if (this.repeatMode === "off") {
      this.repeatMode = "all";
    } else if (this.repeatMode === "all") {
      this.repeatMode = "one";
    } else {
      this.repeatMode = "off";
    }
    if (this.nativePlayback) {this.pendingNativeRepeat={value:this.repeatMode,until:Date.now()+2500};window.AndroidBridge.playbackCommand("repeat", ["off", "one", "all"].indexOf(this.repeatMode));}
    if (this.onRepeatChange) this.onRepeatChange(this.repeatMode);
    this.savePreferences();this.onQueueChange?.(this.queue,this.queueIndex);
  }

  // --- Queue Actions ---

  addToQueue(track) {
    this.addTracksToQueue([track]);
  }

  addTracksToQueue(tracks) {
    const entries=tracks.map(track=>({...track,queueOrigin:'manual',queueEntry:globalThis.crypto?.randomUUID?.()||'queue-'+Date.now()+'-'+Math.random()}));
    if(!entries.length)return;
    let index=this.queueIndex+1;while(this.queue[index]?.queueOrigin==='manual')index++;
    this.queue.splice(index,0,...entries);
    const current=this.originalQueue.indexOf(this.currentTrack),next=this.originalQueue.findIndex((t,i)=>i>current&&t.queueOrigin!=='manual');
    this.originalQueue.splice(next<0?this.originalQueue.length:next,0,...entries);
    this.syncNativeQueue();
    if (this.onQueueChange) this.onQueueChange(this.queue, this.queueIndex);
  }

  playNext(track) {
    track={...track,queueOrigin:'manual',queueEntry:globalThis.crypto?.randomUUID?.()||'queue-'+Date.now()+'-'+Math.random()};
    const insertIdx = this.queueIndex + 1;
    this.queue.splice(insertIdx, 0, track);
    this.originalQueue.splice(insertIdx, 0, track);
    this.syncNativeQueue();
    if (this.onQueueChange) this.onQueueChange(this.queue, this.queueIndex);
  }

  removeFromQueue(index) {
    if (index < 0 || index >= this.queue.length) return;
    const [removed] = this.queue.splice(index, 1);
    const exact=this.originalQueue.indexOf(removed);
    const originalIndex = exact>=0?exact:this.originalQueue.findIndex(t => removed.queueEntry?t.queueEntry===removed.queueEntry:t.id===removed.id);
    if (originalIndex >= 0) this.originalQueue.splice(originalIndex, 1);
    if (index < this.queueIndex) this.queueIndex--;
    else if (index === this.queueIndex) {
      if (this.queue.length) { this.queueIndex = Math.min(index, this.queue.length - 1); this.playTrack(this.queue[this.queueIndex], this.queueIndex); }
      else this.stop();
    }
    this.syncNativeQueue();
    this.onQueueChange?.(this.queue, this.queueIndex);
  }

  moveUpcomingTrack(from, to) {
    // Editing the future queue must never reload or seek the playing track.
    if(this.nativePlayback&&this.isShuffle){
      const order=this.playbackOrder().slice(),current=order.indexOf(this.queueIndex),start=order.indexOf(from),end=order.indexOf(to);
      if(current<0||start<=current||end<=current||start===end)return;
      order.splice(end,0,...order.splice(start,1));this.nativePlaybackOrder=order;
      this.syncNativeQueue();this.onQueueChange?.(this.queue,this.queueIndex);return;
    }
    const first=this.queueIndex+1;
    if(!Number.isInteger(from)||!Number.isInteger(to)||from<first||to<first||from>=this.queue.length||to>=this.queue.length||from===to)return;
    const [track]=this.queue.splice(from,1);this.queue.splice(to,0,track);
    if(!this.isShuffle)this.originalQueue=this.queue.slice();
    this.syncNativeQueue();this.onQueueChange?.(this.queue,this.queueIndex);
  }

  clearUpcomingQueue() {
    this.removeUpcomingTracks(this.queue.map((_,index)=>index));
  }

  removeUpcomingTracks(indices) {
    const future=new Set(this.getUpcomingQueue().map(entry=>entry.index)),wanted=new Set(indices.filter(index=>future.has(index))),removed=this.queue.filter((_,index)=>wanted.has(index));
    if(!removed.length)return;
    this.queueIndex-=this.queue.filter((_,index)=>index<this.queueIndex&&wanted.has(index)).length;
    this.queue=this.queue.filter((_,index)=>!wanted.has(index));
    const key=track=>track.queueEntry?'manual:'+track.queueEntry:'track:'+track.id,remaining=new Map();
    for(const track of this.queue)remaining.set(key(track),(remaining.get(key(track))||0)+1);
    this.originalQueue=this.originalQueue.filter(track=>{const count=remaining.get(key(track))||0;remaining.set(key(track),Math.max(0,count-1));return count>0;});
    this.syncNativeQueue();
    this.onQueueChange?.(this.queue, this.queueIndex);
  }

  stop() {
    ++this.playRequest;
    this.pause();
    window.AndroidBridge?.playbackCommand?.("stop", 0);
    this.audio.removeAttribute("src"); this.audio.load();
    if (this.sourceUrl?.startsWith("blob:")) URL.revokeObjectURL(this.sourceUrl);
    this.sourceUrl = null; this.nativePlayback = false; this.currentTrack = null;
    this.queue = []; this.originalQueue = []; this.queueIndex = -1; this.isPlaying = false;
    this.playbackContext = null;
    this.onTrackChange?.(null);
    this.onPlayStateChange?.(false); this.onQueueChange?.([], -1);
  }

  // --- Preferences Persistence ---

  savePreferences() {
    try {
      localStorage.setItem("sp_audio_prefs", JSON.stringify({
        volume: this.volume,
        repeatMode: this.repeatMode,
        isShuffle: this.isShuffle,
        ...(this.crossfadeSeconds?{crossfadeSeconds:this.crossfadeSeconds}:{})
      }));
    } catch {}
  }

  loadSavedPreferences() {
    try {
      const data = localStorage.getItem("sp_audio_prefs");
      if (data) {
        const parsed = JSON.parse(data);
        if (typeof parsed.volume === "number") this.volume = Math.max(0, Math.min(1, parsed.volume));
        if (["off", "all", "one"].includes(parsed.repeatMode)) this.repeatMode = parsed.repeatMode;
        if (typeof parsed.isShuffle === "boolean") this.isShuffle = parsed.isShuffle;
        if(Number.isFinite(parsed.crossfadeSeconds))this.crossfadeSeconds=Math.max(0,Math.min(10,Math.round(parsed.crossfadeSeconds)));
      }
    } catch {}
    this.audio.volume = this.volume;
    this.isMuted = this.volume === 0;
  }
}
