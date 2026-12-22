const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { indexedDB, IDBKeyRange } = require('fake-indexeddb');
const { scanDirectory, isInside } = require('../desktop-files');
const storage = new Map();
class FakeAudio {
  constructor() { this.events = {}; this.duration = 100; this.currentTime = 0; this.volume = 1; this.src = ''; }
  addEventListener(name, fn) { this.events[name] = fn; }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
  load() {}
  async play() { this.events.play?.(); }
  pause() { this.events.pause?.(); }
}
async function modules() {
  // CommonJS Electron entry stays intact; browser ES modules are loaded natively.
  return { Library: (await import('../js/library.js')).Library, AudioPlayer: (await import('../js/audio-player.js')).AudioPlayer };
}
beforeEach(() => {
  global.indexedDB = indexedDB; global.IDBKeyRange = IDBKeyRange;
  global.window = {}; global.Audio = FakeAudio;
  global.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value) };
  storage.clear();
});
async function library() {
  const { Library } = await modules();
  const lib = new Library(); await lib.init(); await lib.clearAll(); lib.blockedSources.clear(); return lib;
}
function descriptor(name, filePath, title = name) {
  return { name, fullPath: filePath, size: 100, lastModified: 1, metadata: { title, artist: 'Artist', duration: 42 } };
}

test('transactional normalization files never enter native scans or folder imports',async()=>{
 const lib=await library(),root=await fs.mkdtemp(path.join(os.tmpdir(),'playerium-scan-'));
 try{const stage='.playerium-1592235e-2da7-40a1-b214-5fe3c11a3c73.mp3';await fs.writeFile(path.join(root,stage),'temporary');await fs.writeFile(path.join(root,'real.mp3'),'real');
  assert.deepEqual((await scanDirectory(root)).map(f=>f.name),['real.mp3']);
  await lib.syncFolderToPlaylist('Music',root,[descriptor(stage,path.join(root,stage)),descriptor('real.mp3',path.join(root,'real.mp3'))]);
  assert.equal(lib.getTracks().length,1);assert.equal(lib.getTracks()[0].fileName,'real.mp3');
  await assert.rejects(lib.addDownloaded(descriptor(stage,path.join(root,stage))),/Временный/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('startup repairs a renamed normalization temp row, retaining likes, playlist order and a backup',async()=>{
 const lib=await library(),root='C:/Music/Cloud',base={title:'Дим',artist:'Время и Стекло',fileSize:6461785,lastModified:1792678242388.0957,duration:198.42612244897958};
 const keep={...base,id:'real',fileName:'recording.mp3',filePath:root+'/recording.mp3',sourceKey:root+'/recording.mp3',liked:false,cloudKey:'a'.repeat(64)},drop={...base,id:'temp',fileName:'.playerium-1592235e-2da7-40a1-b214-5fe3c11a3c73.mp3',filePath:root+'/.playerium-1592235e-2da7-40a1-b214-5fe3c11a3c73.mp3',liked:true,unavailable:true};
 await lib.putInStore('tracks',keep);await lib.putInStore('tracks',drop);await lib.putInStore('playlists',{id:'mix',name:'Mix',trackIds:['other','temp','real']});
 await lib.loadAll();assert.equal(lib.tracks.size,1);assert.equal(lib.getTracks()[0].id,'real');assert.equal(lib.getTracks()[0].liked,true);assert.deepEqual(lib.getPlaylistById('mix').trackIds,['other','real']);
 assert.equal((await lib.getFromStore('settings','internal-import-repair:temp')).value.drop.title,'Дим');
 assert.equal((await lib.getAllFromStore('tracks')).length,1);
});
test('file refresh preserves cloud recording identity while invalidating measurements of old bytes',async()=>{
 const lib=await library(),file=descriptor('Song.mp3','C:/Music/Song.mp3');await lib.syncFolderToPlaylist('Music','C:/Music',[file]);const t=lib.getTracks()[0];
 Object.assign(t,{cloudKey:'a'.repeat(64),audioKey:'b'.repeat(64),normalization:{profile:'constant-lufs7-tp1-original-v1'},liked:true});await lib.putInStore('tracks',t);
 await lib.syncFolderToPlaylist('Music','C:/Music',[{...file,size:120,lastModified:2}]);const actual=lib.getTrackById(t.id);assert.equal(actual.cloudKey,t.cloudKey);assert.equal(actual.audioKey,undefined);assert.equal(actual.normalization,undefined);assert.equal(actual.liked,true);
});
test('native restoration retains queue indices and metadata when library records are unavailable', async () => {
  const {AudioPlayer}=await modules(),writes=[];
  window.AndroidBridge={setPlaybackQueue:data=>writes.push(data)};
  const p=new AudioPlayer({getTrackById:()=>null,tracks:new Map()});
  const state={queue:['a','b'],tracks:[{uri:'content://a',title:'First',artist:'Artist'},{uri:'content://b',title:'Current',artist:'Other'}],index:1,id:'b',playing:true,position:83000,duration:210000};
  p.applyNativeState(state);
  assert.equal(p.currentTrack.title,'Current');assert.equal(p.queueIndex,1);assert.equal(p.queue.length,2);
  assert.equal(p.getCurrentTime(),83);assert.equal(p.isPlaying,true);assert.deepEqual(writes,[]);
  const imported={id:'b',nativeUri:'content://b',title:'Current',pictureUrl:'blob:restored-cover'};
  p.library.tracks.set(imported.id,imported);p.library.getTrackById=id=>p.library.tracks.get(id);
  p.applyNativeState(state);assert.equal(p.currentTrack,imported);assert.deepEqual(writes,[]);
});
test('native restoration matches imported recordings by URI without restarting playback',async()=>{
  const {AudioPlayer}=await modules(),track={id:'new-id',nativeUri:'content://a',title:'Song',pictureUrl:'blob:cover'};
  const p=new AudioPlayer({getTrackById:()=>null,tracks:new Map([[track.id,track]])});
  p.applyNativeState({queue:['old-id'],tracks:[{uri:'content://a',title:'Song'}],index:0,id:'old-id',playing:true,position:41000,duration:100000});
  assert.equal(p.currentTrack,track);assert.equal(p.getCurrentTime(),41);
});
test('native queue edits preserve playing or paused state', async () => {
  const { AudioPlayer } = await modules();
  const messages=[];
  window.AndroidBridge={setPlaybackQueue:json=>messages.push(JSON.parse(json))};
  const p=new AudioPlayer({});
  p.nativePlayback=true;p.isPlaying=true;
  p.currentTrack={id:'a',nativeUri:'content://music/a'};
  p.queue=[p.currentTrack];p.originalQueue=[p.currentTrack];p.queueIndex=0;
  p.addToQueue({id:'b',nativeUri:'content://music/b'});
  p.toggleShuffle();p.clearUpcomingQueue();
  assert.ok(messages.every(m=>m.play===true));
  assert.ok(messages.every(m=>m.reset===false));
  p.isPlaying=false;p.addToQueue({id:'c',nativeUri:'content://music/c'});
  assert.equal(messages.at(-1).play,false);
});
test('reordering future duplicate tracks preserves native playback and exact queue positions',async()=>{
  const {AudioPlayer}=await modules();const messages=[];
  window.AndroidBridge={setPlaybackQueue:json=>messages.push(JSON.parse(json))};
  const p=new AudioPlayer({}),a={id:'a',nativeUri:'content://music/a'},b={id:'b',nativeUri:'content://music/b'},c={id:'c',nativeUri:'content://music/c'};
  p.nativePlayback=true;p.isPlaying=false;p.currentTrack=a;p.queue=[a,b,c,b];p.originalQueue=p.queue.slice();p.queueIndex=0;
  p.moveUpcomingTrack(3,1);assert.deepEqual(p.queue,[a,b,b,c]);assert.equal(p.currentTrack,a);assert.equal(p.queueIndex,0);
  assert.equal(messages.at(-1).reset,false);assert.equal(messages.at(-1).play,false);
  p.moveUpcomingTrack(0,2);p.moveUpcomingTrack(1,-1);assert.deepEqual(p.queue,[a,b,b,c]);
  p.toggleShuffle();p.toggleShuffle();assert.deepEqual(p.queue,[a,b,b,c]);
});
test('row activation preserves shuffle and resumes current track without reloading',async()=>{
  const {playRow}=await import('../js/playback-controls.js');
  const a={id:'a'},b={id:'b'},c={id:'c'},context={type:'playlist',id:'pl'};
  const calls=[];
  const player={currentTrack:a,isPlaying:true,playbackContext:context,queue:[a,c,b],
    playTrack:(...args)=>calls.push(args),play:()=>calls.push('resume'),pause:()=>calls.push('pause')};
  const ui={player};
  playRow(ui,a,[a,b,c],context);assert.deepEqual(calls,[]);
  playRow(ui,b,[a,b,c],context);assert.deepEqual(calls.pop(),[b,2]);
  playRow(ui,a,[a,b,c],context,true);assert.equal(calls.pop(),'pause');
  player.isPlaying=false;playRow(ui,a,[a,b,c],context);assert.equal(calls.pop(),'resume');
});
test('starting a new collection clears the previous playback context',async()=>{
  const {AudioPlayer}=await modules();
  const p=new AudioPlayer({getAudioFile:async()=>new Blob(['audio'])});
  p.initWebAudio=()=>{};
  const track={id:'a'};
  await p.playTrack(track,0,[track],{type:'playlist',id:'old'});
  await p.playTrack(track,0,[track]);
  assert.equal(p.playbackContext,null);
});
test('folder import parses metadata, ignores .lrc and preserves likes/IDs', async () => {
  const lib = await library();
  window.electronAPI = { getMetadata: async () => ({title:'Tagged song',artist:'Tagged artist',duration:42}), readLyrics: async () => '[00:01]hello' };
  const files = [descriptor('song.mp3','/music/song.mp3'), {name:'song.lrc',fullPath:'/music/song.lrc',size:10}];
  const first = await lib.syncFolderToPlaylist('Music','/music', files);
  assert.equal(first.addedCount,1); const track = lib.getTracks()[0];
  assert.equal(track.title,'Tagged song'); assert.equal(track.lyrics,undefined);
  await lib.toggleLike(track.id);
  const again = await lib.syncFolderToPlaylist('Music','/music',files);
  assert.equal(again.addedCount,0); assert.equal(lib.getTracks()[0].liked,true);
  assert.equal(lib.getTracks()[0].id,track.id);
  await lib.syncFolderToPlaylist('Music','/music',[]);
  assert.deepEqual(lib.getPlaylistTracks(first.playlist.id),[]); assert.equal(lib.getTrackById(track.id).unavailable,true);
});
test('same file name and size in different folders never merge',async()=>{
  const lib=await library();
  await lib.syncFolderToPlaylist('A','/a',[descriptor('song.mp3','/a/song.mp3')]);
  await lib.syncFolderToPlaylist('B','/b',[descriptor('song.mp3','/b/song.mp3')]);
  assert.equal(lib.getTracks().length,2);
});
test('concurrent folder scans are serialized without duplicate playlists',async()=>{
  const lib=await library(); const files=[descriptor('song.mp3','/a/song.mp3')];
  await Promise.all([lib.syncFolderToPlaylist('A','/a',files),lib.syncFolderToPlaylist('A','/a',files)]);
  assert.equal(lib.getPlaylists().length,1); assert.equal(lib.getTracks().length,1);
});
test('audio and cover blobs remain readable after database reopen',async()=>{
  const lib=await library(); const id='persisted'; const blob=new Blob(['audio']); const pictureBlob=new Blob(['cover'],{type:'image/png'});
  await lib.putInStore('files',{id,blob}); await lib.putInStore('tracks',{id,title:'Track',pictureBlob,pictureUrl:'blob:expired'});
  const {Library}=await modules(); const reopened=new Library(); await reopened.init();
  assert.equal(await (await reopened.getAudioFile({id})).text(),'audio');
  assert.equal(await reopened.getTrackById(id).pictureBlob.text(),'cover');
  assert.notEqual(reopened.getTrackById(id).pictureUrl,'blob:expired');
});
async function player(lib={ getAudioFile:async()=>new Blob(['a']) }) {
  const {AudioPlayer}=await modules(); const p=new AudioPlayer(lib); p.initWebAudio=()=>{}; return p;
}
test('native shuffle and repeat ignore pre-command snapshots until acknowledged, then accept external changes',async()=>{
 const calls=[];window.AndroidBridge={playbackCommand:(...args)=>calls.push(args)};
 const tracks=['a','b','c','d'].map(id=>({id,nativeUri:'content://'+id})),p=await player({getTrackById:id=>tracks.find(t=>t.id===id)});p.queue=tracks;p.originalQueue=tracks.slice();p.currentTrack=tracks[0];p.queueIndex=0;p.nativePlayback=true;
 const old={id:'a',index:0,shuffle:false,repeat:0,playing:false,position:1000,duration:10000,playbackOrder:[0,1,2,3]};
 p.toggleShuffle();p.toggleRepeat();p.applyNativeState(old);assert.equal(p.isShuffle,true);assert.equal(p.repeatMode,'all');assert.deepEqual(p.playbackOrder(),[]);
 p.applyNativeState({...old,shuffle:true,repeat:2,playbackOrder:[0,3,1,2]});assert.equal(p.getNextQueueEntry().track.id,'d');assert.equal(p.pendingNativeShuffle,null);assert.equal(p.pendingNativeRepeat,null);
 p.applyNativeState({...old,position:2000});assert.equal(p.isShuffle,false);assert.equal(p.repeatMode,'off');assert.equal(p.getCurrentTime(),2);assert.deepEqual(calls,[['shuffle',1],['repeat',2]]);
});
test('unavailable track clears old source and reports error instead of playing previous song',async()=>{
  const p=await player({getAudioFile:async()=>null}); p.audio.src='old'; let error;
  p.onError=message=>error=message;
  await p.playTrack({id:'missing',title:'Missing'});
  assert.equal(p.audio.src,''); assert.equal(p.isPlaying,false); assert.match(error,/доступ/i);
});
test('late file load cannot override newer selection',async()=>{
  let resolve; const slow=new Promise(r=>resolve=r);
  const p=await player({getAudioFile:t=>t.id==='slow'?slow:Promise.resolve(new Blob(['fast']))});
  const first=p.playTrack({id:'slow'});
  await p.playTrack({id:'fast'});
  const url=p.audio.src; resolve(new Blob(['slow'])); await first;
  assert.equal(p.currentTrack.id,'fast'); assert.equal(p.audio.src,url);
});
test('manual next ignores repeat-one while track ended repeats current song',async()=>{
  const p=await player(); const a={id:'a'},b={id:'b'};
  p.queue=[a,b];p.originalQueue=[a,b];p.queueIndex=0;p.currentTrack=a;p.repeatMode='one';
  p.next(); await new Promise(r=>setTimeout(r,0)); assert.equal(p.currentTrack.id,'b');
  let repeated=0;p.play=()=>repeated++;p.handleTrackEnded();assert.equal(repeated,1);
});
test('removing upcoming song and toggling shuffle cannot resurrect it',async()=>{
  const p=await player(); const tracks=[{id:'a'},{id:'b'},{id:'c'}];
  p.queue=[...tracks];p.originalQueue=[...tracks];p.currentTrack=tracks[0];p.queueIndex=0;
  p.removeFromQueue(1);p.toggleShuffle();p.toggleShuffle();assert.deepEqual(p.queue.map(t=>t.id),['a','c']);
  p.clearUpcomingQueue();p.toggleShuffle();p.toggleShuffle();assert.deepEqual(p.queue.map(t=>t.id),['a']);
});
test('native playback sends URI queue without reading audio into JavaScript',async()=>{
  let queue; window.AndroidBridge={setPlaybackQueue:s=>queue=JSON.parse(s),playbackCommand:()=>{},setEqualizer:()=>{}};
  const p=await player({getAudioFile:()=>{throw Error('must not read native files');}});
  await p.playTrack({id:'native',nativeUri:'content://music/1',title:'Native'});
  assert.equal(queue.tracks[0].uri,'content://music/1'); assert.equal(p.audio.src,'');
  assert.equal(queue.reset,true);
  p.applyNativeState({id:'native',playing:true,position:2000,duration:42000});assert.equal(p.getDuration(),42);assert.equal(p.isPlaying,true);
});

test('desktop playback never waits for analysis or applies obsolete cached attenuation',async()=>{
 let calls=0;window.electronAPI={getAudioSource:async file=>'music://'+file,getLoudness:()=>{calls++;return new Promise(()=>{});},getCachedLoudness:()=>{calls++;return new Promise(()=>{});}};
 const p=await player(),a={id:'a',filePath:'a.mp3',normalizationGain:.05};a.normalizationKey='legacy-cache-key';
 await Promise.race([p.playTrack(a,0,[a]),new Promise((_,reject)=>setTimeout(()=>reject(Error('Playback waited for analysis')),200))]);
 assert.equal(calls,0);assert.equal(p.isPlaying,true);assert.equal(p.normalizationGain,undefined);
});
test('Android playlist playback bypasses even unresolved analysis and old cached gains',async()=>{
 const messages=[];let calls=0;window.AndroidBridge={setPlaybackQueue:s=>messages.push(JSON.parse(s)),setEqualizer:()=>{},getCachedLoudness:()=>{calls++;return null;}};
 const p=await player({getLoudness:()=>{calls++;return new Promise(()=>{});}}),a={id:'a',nativeUri:'content://music/a',normalizationGain:.02},b={id:'b',nativeUri:'content://music/b'};
 await Promise.race([p.playTrack(a,0,[a,b]),new Promise((_,reject)=>setTimeout(()=>reject(Error('Native start waited')),200))]);await p.playTrack(b,1);
 assert.equal(calls,0);assert.equal(messages.length,2);assert.equal(messages[1].index,1);assert.equal(p.currentTrack,b);assert.equal(messages[0].tracks[0].normalizationGain,undefined);
});
test('pausing during asynchronous source lookup cancels the pending start',async()=>{
 let finish;window.electronAPI={getAudioSource:()=>new Promise(r=>finish=r)};
 const p=await player(),a={id:'a',filePath:'a.mp3'};const task=p.playTrack(a,0,[a]);while(!finish)await new Promise(r=>setTimeout(r,0));p.pause();finish('music://a');await task;assert.equal(p.isPlaying,false);
});

test('playlist row changes select an existing native source without resending the library or equalizer',async()=>{
 const queues=[],selected=[],eq=[];window.AndroidBridge={setPlaybackQueue:s=>queues.push(JSON.parse(s)),selectPlaybackTrack:(...args)=>{selected.push(args);return true;},setEqualizer:s=>eq.push(s)};
 const p=await player(),tracks=Array.from({length:300},(_,i)=>({id:'fast'+i,nativeUri:'content://music/'+i,title:'Song '+i}));
 await p.playTrack(tracks[0],0,tracks);await p.playTrack(tracks[200],200);await p.playTrack(tracks[250],250,tracks);
 assert.equal(queues.length,1);assert.equal(selected.length,2);assert.equal(selected[0][0],'fast200');assert.equal(selected[1][1],250);assert.equal(eq.length,0);
 window.AndroidBridge.selectPlaybackTrack=()=>false;await p.playTrack(tracks[25],25);assert.equal(queues.length,2);assert.equal(queues[1].index,25);
 const reordered=[...tracks].reverse();await p.playTrack(reordered[0],0,reordered);assert.equal(queues.length,3);
});

test('Android notification artwork sends durable image bytes once and follows automatic native transitions',async()=>{
  const pictures=[],commands=[],queues=[];
  window.AndroidBridge={setPlaybackQueue:s=>queues.push(JSON.parse(s)),storePlaybackArtwork:(id,bytes)=>pictures.push({id,bytes}),playbackCommand:(...args)=>commands.push(args),setEqualizer:()=>{}};
  const a={id:'art-a',nativeUri:'content://music/a',pictureBlob:new Blob(['cover-a'],{type:'image/png'})};
  const b={id:'art-b',nativeUri:'content://music/b',pictureBlob:new Blob(['cover-b'],{type:'image/png'})};
  const c={id:'art-c',nativeUri:'content://music/c',pictureBlob:new Blob(['cover-c'],{type:'image/png'})};
  const p=await player();await p.playTrack(a,0,[a,b,c]);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(pictures.map(t=>[t.id,atob(t.bytes)]),[['art-a','cover-a'],['art-b','cover-b']]);
  p.syncNativeQueue();await new Promise(resolve=>setTimeout(resolve,0));assert.equal(pictures.length,2);
  p.applyNativeState({id:'art-b',index:1,playing:true,position:500,duration:42000,shuffle:true,repeat:1,playbackOrder:[0,1,2]});
  await new Promise(resolve=>setTimeout(resolve,0));assert.equal(pictures.at(-1).id,'art-c');
  assert.equal(p.currentTrack,b);assert.equal(p.isShuffle,true);assert.equal(p.repeatMode,'one');
  p.next();p.prev();p.toggleShuffle();
  assert.deepEqual(commands,[['next',0],['previous',0],['shuffle',0]]);
  p.syncNativeQueue();assert.equal(queues.at(-1).shuffle,false);
});
test('async directory scan handles nested audio/LRC and never traverses symlinks',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'playerium-'));
  try { await fs.mkdir(path.join(root,'nested'));await fs.writeFile(path.join(root,'nested/song.mp3'),'a');await fs.writeFile(path.join(root,'nested/song.lrc'),'b');await fs.writeFile(path.join(root,'ignore.txt'),'c');
    await fs.symlink(os.tmpdir(),path.join(root,'link')); const files=await scanDirectory(root);assert.equal(files.length,1);assert.equal(files[0].relativePath.startsWith('nested/'),true);
    assert.equal(isInside(root,`${root}-outside/file`),false);assert.equal(isInside(root,path.join(root,'nested/song.mp3')),true);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});
test('legacy Android library and preferences migrate before switching to secure origin',async()=>{
  const {Library}=await modules(); let completed=false;
  window.AndroidBridge={getLegacyLibrary:()=>JSON.stringify({tracks:[{id:'legacy',nativeUri:'content://music/old',liked:true}],playlists:[{id:'old-playlist',trackIds:['legacy']}],settings:{sp_audio_prefs:'{"volume":0.3}'}}),completeLegacyMigration:()=>completed=true};
  const lib=new Library();await lib.init();assert.equal(lib.getTrackById('legacy').liked,true);
  assert.equal(lib.getPlaylistTracks('old-playlist')[0].id,'legacy');assert.equal(completed,true);assert.equal(JSON.parse(localStorage.getItem('sp_audio_prefs')).volume,0.3);
});
test('changing ignored LRC files does not reparse audio metadata',async()=>{
  const lib=await library();let calls=0;
  window.electronAPI={getMetadata:async()=>{calls++;return {title:'Song',lyrics:'obsolete'};},readLyrics:()=>{throw Error('LRC must not be read');}};
  const files=[descriptor('song.mp3','/music/song.mp3'),{name:'song.lrc',fullPath:'/music/song.lrc',lastModified:1}];
  await lib.syncFolderToPlaylist('Music','/music',files);const id=lib.getTracks()[0].id;
  files[1].lastModified=2;await lib.syncFolderToPlaylist('Music','/music',files);
  assert.equal(lib.getTrackById(id).lyrics,undefined);assert.equal(calls,1);
});
test('version comparison honors prerelease ordering and rejects malformed tags',async()=>{
  const {AutoUpdater}=await import('../js/updater.js');const updater=new AutoUpdater();
  assert.equal(updater.compareVersions('1.1.0','1.1.0-beta.2'),1);
  assert.equal(updater.compareVersions('1.1.0-beta.10','1.1.0-beta.2'),1);
  assert.equal(updater.compareVersions('broken','1.1.0'),0);
});
test('removing one of two equally named folders removes only its tracks and references',async()=>{
  const lib=await library();
  await lib.syncFolderToPlaylist('Music','/a',[descriptor('song.mp3','/a/song.mp3')]);
  await lib.syncFolderToPlaylist('Music','/b',[descriptor('song.mp3','/b/song.mp3')]);
  const manual=await lib.createPlaylist('Manual');const first=lib.getTracks().find(t=>t.folderSource==='/a');
  await lib.addTrackToPlaylist(manual.id,first.id);
  const folder=lib.folders.find(f=>f.source==='/a');await lib.removeFolder(folder.id);
  assert.equal(lib.getTracks().length,1);assert.equal(lib.getTracks()[0].folderSource,'/b');
  assert.deepEqual(lib.getPlaylistTracks(manual.id),[]);
  const event=await lib.syncFolderToPlaylist('Music','/a',[descriptor('song.mp3','/a/song.mp3')]);
  assert.equal(event.ignored,true);assert.equal(lib.getTracks().length,1);
});
test('clearing library stops desktop watchers and ignores their late scan results',async()=>{
  const lib=await library();let unwatched;
  await lib.syncFolderToPlaylist('Music','/music',[descriptor('song.mp3','/music/song.mp3')]);
  window.electronAPI={unwatchFolder:async source=>unwatched=source};
  await lib.clearAll();assert.equal(unwatched,'/music');assert.equal(lib.getTracks().length,0);
  assert.equal((await lib.syncFolderToPlaylist('Music','/music',[descriptor('song.mp3','/music/song.mp3')])).ignored,true);
});
test('reimport of one unambiguous legacy file restores its ID, likes and playlist references',async()=>{
  const lib=await library();
  const old={id:'old-browser-track',title:'Old',fileName:'song.mp3',fileSize:100,folderName:'Music',liked:true};
  lib.tracks.set(old.id,old);await lib.putInStore('tracks',old);
  const playlist=await lib.createPlaylist('Saved');await lib.addTrackToPlaylist(playlist.id,old.id);
  await lib.syncFolderToPlaylist('Music','/music',[descriptor('song.mp3','/music/song.mp3')]);
  assert.equal(lib.getTracks().length,1);assert.equal(lib.getTracks()[0].id,old.id);
  assert.equal(lib.getPlaylistTracks(playlist.id)[0].liked,true);
});

test('moving a downloaded Android song keeps its ID, likes, playlist membership and new playback URI after restart',async()=>{
  const lib=await library();
  const old={name:'Artist - Song [ab12].mp3',uri:'content://music/old.mp3',folderName:'Music',folderSource:'content://music/tree',size:100,lastModified:1,downloadId:'song_ab12',metadata:{title:'Song',artist:'Artist',duration:42}};
  const song=await lib.addDownloaded(old,null);await lib.toggleLike(song.id);
  const playlist=await lib.createPlaylist('Saved');await lib.addTrackToPlaylist(playlist.id,song.id);
  const moved={...old,uri:'content://music/PlayeriumDownloads/song.mp3',previousUri:old.uri};
  await lib.addDownloaded(moved,null);
  assert.equal(lib.getTracks().length,1);assert.equal(lib.getTracks()[0].id,song.id);assert.equal(lib.getTracks()[0].nativeUri,moved.uri);
  assert.equal(lib.getTracks()[0].liked,true);assert.equal(lib.getPlaylistTracks(playlist.id)[0].id,song.id);
  const reopened=new (await modules()).Library();await reopened.init();
  assert.equal(reopened.getTrackById(song.id).nativeUri,moved.uri);assert.equal(reopened.getTrackById(song.id).liked,true);
  await reopened.syncFolderToPlaylist('Music',old.folderSource,[{...moved,downloadId:undefined}],true);
  assert.equal(reopened.getTracks().length,1);assert.equal(reopened.getPlaylistTracks(playlist.id)[0].id,song.id);
});
test('restoring unchanged downloaded files keeps artwork URL and does not flash import skeletons',async()=>{
 const lib=await library(),file={name:'Artist - Song.mp3',uri:'content://music/song.mp3',folderName:'Music',folderSource:'content://music/tree',size:100,lastModified:1,downloadId:'stable',metadata:{title:'Song',artist:'Artist',duration:42}};
 const song=await lib.addDownloaded(file,null);song.pictureUrl='blob:stable';song.normalizationGain=.7;await lib.putInStore('tracks',song);let updates=0;lib.onLibraryChanged=()=>updates++;
 for(let i=0;i<20;i++)assert.equal(await lib.addDownloaded(file,null),song);
 assert.equal(updates,0);assert.equal(song.pictureUrl,'blob:stable');assert.equal(song.normalizationGain,.7);assert.equal(lib.importing,false);
});


test('native manual queue entries retain their identity during repeated background snapshots',async()=>{
 const {AudioPlayer}=await modules(),base={id:'saved',nativeUri:'content://saved',title:'Saved'};
 const p=new AudioPlayer({getTrackById:id=>id===base.id?base:null,tracks:new Map([[base.id,base]])});
 const state={queue:['saved','saved'],tracks:[{uri:base.nativeUri,queueOrigin:'collection',queueEntry:''},{uri:base.nativeUri,queueOrigin:'manual',queueEntry:'unique-manual'}],index:1,id:'saved',playing:true,position:21000,duration:180000};
 p.applyNativeState(state);const active=p.currentTrack;let changes=0;p.onTrackChange=()=>changes++;
 for(let n=0;n<8;n++)p.applyNativeState({...state,position:21000+n*100});
 assert.equal(p.currentTrack,active);assert.equal(changes,0);assert.equal(active.queueEntry,'unique-manual');assert.equal(base.queueOrigin,undefined);
 assert.equal(p.queue[0],base);
});

test('batch queue removal sends one native update and preserves a playing duplicate',async()=>{
 const {AudioPlayer}=await modules(),writes=[];window.AndroidBridge={setPlaybackQueue:value=>writes.push(JSON.parse(value))};
 const p=new AudioPlayer({}),a={id:'a',nativeUri:'content://a'},b={id:'b',nativeUri:'content://b'};p.queue=[a,b,a,b];p.originalQueue=[...p.queue];p.queueIndex=0;p.currentTrack=a;p.nativePlayback=true;p.isPlaying=true;
 p.removeUpcomingTracks([1,2,3]);assert.equal(writes.length,1);assert.deepEqual(p.queue,[a]);assert.deepEqual(p.originalQueue,[a]);assert.equal(p.currentTrack,a);assert.equal(p.isPlaying,true);
});

test('adding a large batch to the native queue publishes once and preserves manual order',async()=>{
 const {AudioPlayer}=await modules(),writes=[];window.AndroidBridge={setPlaybackQueue:value=>writes.push(JSON.parse(value))};
 const p=new AudioPlayer({}),current={id:'current',nativeUri:'content://current'},future={id:'future',nativeUri:'content://future'};p.queue=[current,future];p.originalQueue=[...p.queue];p.currentTrack=current;p.queueIndex=0;p.nativePlayback=true;p.isPlaying=true;
 p.addTracksToQueue(Array.from({length:183},(_,i)=>({id:'batch-'+i,nativeUri:'content://batch/'+i})));
 assert.equal(writes.length,1);assert.equal(p.queue.length,185);assert.equal(p.queue[1].id,'batch-0');assert.equal(p.queue[183].id,'batch-182');assert.equal(p.queue[184],future);assert.equal(p.currentTrack,current);assert.equal(new Set(p.queue.slice(1,184).map(t=>t.queueEntry)).size,183);
});

test('native shuffle previews and artwork use the service permutation even when the current track does not change',async()=>{
 const {AudioPlayer}=await modules(),pictures=[],commands=[];
 window.AndroidBridge={setPlaybackQueue(){},playbackCommand:(...args)=>commands.push(args),storePlaybackArtwork:(id,bytes)=>pictures.push(id)};
 const tracks=['a','b','c','d'].map(id=>({id,nativeUri:'content://'+id,pictureBlob:new Blob(['art-'+id])}));
 const p=new AudioPlayer({getTrackById:id=>tracks.find(t=>t.id===id)});p.nativePlayback=true;p.queue=tracks;p.currentTrack=tracks[0];p.queueIndex=0;
 let updates=0;p.onQueueChange=()=>updates++;
 const snapshot={id:'a',index:0,playing:false,position:0,duration:10000,shuffle:true,repeat:0,playbackOrder:[0,3,1,2]};
 p.applyNativeState(snapshot);
 assert.deepEqual(p.getUpcomingQueue().map(entry=>entry.index),[3,1,2]);assert.equal(p.getNextQueueEntry().track.id,'d');assert.equal(updates,1);
 await new Promise(resolve=>setTimeout(resolve,0));assert.deepEqual(pictures,['a','d']);
 p.applyNativeState({...snapshot,playbackOrder:[0,2,3,1]});assert.equal(p.getNextQueueEntry().index,2);assert.equal(updates,2);
 p.next();assert.deepEqual(commands,[['next',0]]);
 p.applyNativeState({...snapshot,id:'c',index:2,playbackOrder:[0,3,1,2]});assert.equal(p.getNextQueueEntry(),null);
 p.applyNativeState({...snapshot,id:'c',index:2,repeat:2});assert.equal(p.getNextQueueEntry().index,0);
 p.applyNativeState({...snapshot,shuffle:false});assert.equal(p.getNextQueueEntry().index,1);
});

test('native shuffled future entries retain exact indices when reordered or removed before the physical current index',async()=>{
 const {AudioPlayer}=await modules(),sent=[];window.AndroidBridge={setPlaybackQueue:json=>sent.push(JSON.parse(json))};
 const tracks=['a','b','c','d'].map(id=>({id,nativeUri:'content://'+id}));
 const p=new AudioPlayer({getTrackById:id=>tracks.find(t=>t.id===id)});p.nativePlayback=true;p.queue=tracks;p.originalQueue=tracks.slice();
 p.applyNativeState({id:'c',index:2,playing:false,position:0,duration:10000,shuffle:true,repeat:0,playbackOrder:[3,2,1,0]});
 assert.deepEqual(p.getUpcomingQueue().map(e=>e.index),[1,0]);p.moveUpcomingTrack(0,1);
 assert.deepEqual(sent.at(-1).playbackOrder,[3,2,0,1]);assert.equal(sent.at(-1).index,2);assert.equal(sent.at(-1).reset,false);assert.equal(p.currentTrack.id,'c');
 p.removeUpcomingTracks([3,0]);assert.deepEqual(p.queue.map(t=>t.id),['b','c','d']);assert.equal(p.queueIndex,1);assert.equal(p.currentTrack.id,'c');
 assert.equal(sent.at(-1).index,1);assert.deepEqual(p.originalQueue.map(t=>t.id),['b','c','d']);
});

test('a late artwork encoding cannot overwrite a newer cover for the same native recording',async()=>{
 const {AudioPlayer}=await modules(),sent=[];window.AndroidBridge={storePlaybackArtwork:(id,bytes)=>sent.push(atob(bytes))};
 let finishOld;const old={size:3,arrayBuffer:()=>new Promise(resolve=>finishOld=resolve)},current=new Blob(['new']);
 const track={id:'same',nativeUri:'content://same',pictureBlob:old},p=new AudioPlayer({});
 p.nativePlayback=true;p.queue=[track];p.queueIndex=0;p.currentTrack=track;p.publishNativeArtwork();
 track.pictureBlob=current;p.publishNativeArtwork();await new Promise(resolve=>setTimeout(resolve,0));
 finishOld(new TextEncoder().encode('old').buffer);await new Promise(resolve=>setTimeout(resolve,0));
 assert.deepEqual(sent,['new']);
});

test('invalid native shuffle permutations cannot select an unrelated next track',async()=>{
 const {AudioPlayer}=await modules(),tracks=['a','b','c'].map(id=>({id,nativeUri:'content://'+id}));
 const p=new AudioPlayer({getTrackById:id=>tracks.find(t=>t.id===id)});p.nativePlayback=true;p.queue=tracks;p.currentTrack=tracks[0];p.queueIndex=0;
 for(const playbackOrder of [[0,0,1],[0,1,99],[0,1],['0',1,2]]){
  p.applyNativeState({id:'a',index:0,shuffle:true,playing:false,repeat:0,position:0,duration:10000,playbackOrder});
  assert.equal(p.getNextQueueEntry(),null);
 }
});

test('desktop shuffle distributes the remaining entries evenly while preserving the active occurrence',async()=>{
 const {AudioPlayer}=await modules(),p=new AudioPlayer({});
 let seed=70137;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
 const tracks=Array.from({length:5},(_,id)=>({id:String(id)})),positions=Array.from({length:4},()=>[0,0,0,0]),permutations=new Map();
 for(let i=0;i<24000;i++){
  const result=p.createShuffledQueue(tracks,tracks[2],random);assert.equal(result[0],tracks[2]);assert.equal(new Set(result).size,5);
  const key=result.map(t=>t.id).join();permutations.set(key,(permutations.get(key)||0)+1);
  const others=[tracks[0],tracks[1],tracks[3],tracks[4]];for(let at=1;at<5;at++)positions[at-1][others.indexOf(result[at])]++;
 }
 assert.equal(permutations.size,24);for(const count of permutations.values())assert.ok(count>800&&count<1200,'Uneven permutation distribution: '+count);
 for(const row of positions)for(const count of row)assert.ok(count>5600&&count<6400,'Favoured position: '+count);
 const current={id:'duplicate',queueEntry:'second'},other={id:'duplicate',queueEntry:'first'},list=[other,current,{id:'third'}];
 const shuffled=p.createShuffledQueue(list,current,random);assert.equal(shuffled[0],current);assert.equal(shuffled.filter(t=>t===current).length,1);assert.ok(shuffled.includes(other));assert.deepEqual(list,[other,current,list[2]]);
});
test('smart shuffle places unheard recordings ahead of recent ones and delays duplicate occurrences',async()=>{
 const {AudioPlayer}=await modules(),p=new AudioPlayer({});
 const list=['a','b','c','d','b','e'].map((id,i)=>({id,queueEntry:'q'+i}));
 p.rememberPlay('a');p.rememberPlay('d');
 for(let i=0;i<100;i++){
  const shuffled=p.createShuffledQueue(list,list[0]);
  assert.equal(shuffled[0],list[0]);assert.equal(new Set(shuffled).size,6);
  assert.deepEqual(new Set(shuffled.slice(1,4).map(t=>t.id)),new Set(['b','c','e']));
  assert.equal(shuffled[4].id,'d');assert.equal(shuffled[5].id,'b');
 }
});
