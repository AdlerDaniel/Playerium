const test=require('node:test');
const assert=require('node:assert/strict');

test('phonetic, mixed alphabet and misspelled queries preserve strict audio identity',async()=>{
 const {recordingSources,songLookup}=await import('../js/music-recordings.js');
 const {songQuery,sameRecording}=await import('../js/music-match.js');
 for(const [query,title,artist] of [
  ['мукбёрд','Mockingbird','Eminem'],['Моckingbird','Mockingbird','Eminem'],
  ['Нимесыл','Німесил','Шугар'],['шугар nimesil','Німесил','Шугар'],
  ['Земфира','Искала','Земфира'],['пицца','Оружие','PIZZA'],
  ['муслим магомаев','Синяя вечность','Муслим Магомаев'],['Ислам Утяшев','Лиса','Ислам Итляшев']
 ]){
   const t=recordingSources(songLookup(query))[0];
   assert.equal(t?.title,title,query);assert.equal(t.artist,artist);assert.ok(t.sources.length);
   assert.ok(songQuery(query)(t)>0);
 }
 assert.ok(songQuery('Wonderwal')({title:'Wonderwall',artist:'Oasis'})>0);
 assert.ok(songQuery('doroга')({title:'Дорога'})>0);
 assert.ok(songQuery('krasivaya')({title:'Красивая'})>0);
 assert.ok(songQuery('road')({title:'load'})<0);
 assert.equal(sameRecording({artist:'Eminem',title:'мукбёрд'},{artist:'Eminem',title:'Mockingbird'}),false);
});
test('editing restarts the delay, clear cancels, Enter submits immediately once',async t=>{
 global.window={};
 const {MusicCatalog}=await import('../js/music-catalog.js');
 t.mock.timers.enable({apis:['setTimeout']});
 const calls=[],catalog=new MusicCatalog({search:q=>{calls.push(q);return []}},{});
 catalog.schedule('мук',()=>{});t.mock.timers.tick(1500);
 catalog.schedule('мукбёрд',()=>{});t.mock.timers.tick(1999);assert.deepEqual(calls,[]);
 t.mock.timers.tick(1);assert.deepEqual(calls,['Mockingbird']);
 catalog.schedule('Нимесыл',()=>{});await catalog.submitSearch();catalog.submitSearch();
 catalog.schedule('cancel',()=>{});catalog.cancelSearch();t.mock.timers.tick(5000);
 assert.deepEqual(calls,['Mockingbird','Німесил']);
});
test('archive uses only individual public audio files, never private files, URLs or albums',async()=>{
 const {archiveTracks}=await import('../js/music-archive.js');
 const f={title:'Песня',artist:'Группа',length:'03:04',name:'01 Песня.mp3'};
 const item={metadata:{identifier:'album'},files:[f,{...f,private:true},{...f,name:'../test.mp3'},{...f,name:'http://example.org/song.mp3'},{...f,length:8}]};
 const rows=archiveTracks(item,'album');assert.equal(rows.length,1);assert.equal(rows[0].duration,184);
 assert.match(rows[0].sources[0].url,/^https:\/\/archive\.org\/download\/album\/01%20/);
 assert.equal(archiveTracks(item,'other').length,0);
});
test('remote ignores obsolete queue edits and only matching acknowledgement pauses the source',async()=>{
 const {WifiRemote}=await import('../js/wifi-remote.js');
 const peer='a'.repeat(64),track={id:'a'},other={id:'b'};
 const player={queue:[track,other],currentTrack:track,queueIndex:0,isPlaying:true,playRequest:1,
  pause(){this.isPlaying=false},playbackOrder:()=>[0,1],getUpcomingQueue:()=>[{index:1}],
  getDuration:()=>120,getCurrentTime:()=>20,removeFromQueue(i){this.queue.splice(i,1)}};
 const r=new WifiRemote({app:{player},db:{known:{}},call:async()=>{}});
 r.peers.set(peer,{});r.state();
 await r.execute(peer,{op:'remove',rev:0,index:0,from:1});assert.equal(player.queue.length,2);
 await r.execute(peer,{op:'remove',rev:r.version,index:0,from:1});assert.equal(player.queue.length,1);
 player.playbackOrder=()=>[0];
 r.out={peer,token:'ok',track,request:1,at:performance.now()};
 r.receive(peer,{type:'started',token:'old'});assert.equal(player.isPlaying,true);
 r.receive(peer,{type:'started',token:'ok'});assert.equal(player.isPlaying,false);
});
test('standby follows only a connected device and expires silently',async t=>{
 const {WifiRemote}=await import('../js/wifi-remote.js');
 t.mock.timers.enable({apis:['setTimeout']});
 const peer='b'.repeat(64),hash='c'.repeat(64),track={id:'a',nativeUri:'content://music/1'},calls=[];
 const r=new WifiRemote({phone:true,byHash:new Map([[hash,track]]),app:{player:{isPlaying:false}},call:async(op,args)=>calls.push([op,args])});
 const frame={type:'prepare',h:hash,position:1.75};
 r.receive(peer,frame);assert.equal(calls.length,0);
 r.peers.set(peer,{});r.receive(peer,frame);
 assert.equal(calls[0][0],'standby');assert.equal(calls[0][1].position,1750);
 t.mock.timers.tick(3300);assert.deepEqual(calls.at(-1),['standby',{}]);
});
test('handoff can use a confirmed queue revision without resending the playlist',async t=>{
 const {WifiRemote}=await import('../js/wifi-remote.js');
 t.mock.timers.enable({apis:['setTimeout']});
 const peer='d'.repeat(64),track={id:'a'},frames=[];
 const player={queue:[track],currentTrack:track,queueIndex:0,isPlaying:true,playRequest:1,playbackOrder:()=>[0],getDuration:()=>120,getCurrentTime:()=>20};
 const r=new WifiRemote({app:{player},db:{known:{a:'c'.repeat(64)}},call:async(op,args)=>frames.push(args.data)});
 r.peers.set(peer,{});r.publish(true);assert.equal(frames[0].queue.length,1);
 r.receive(peer,{type:'queueAck',rev:frames[0].rev});await r.handoff(peer);
 assert.equal(frames[1].type,'handoff');assert.equal(frames[1].queue,undefined);
 r.out=null;track.title='changed';await r.handoff(peer);assert.equal(frames[2].queue[0].name,'changed');
});

test('remote output mirrors the track without overwriting local playback or enabling a second stream',async t=>{
 const {PlaybackOutput,remoteTime}=await import('../js/wifi-output.js');
 t.mock.timers.enable({apis:['setInterval','setTimeout']});
 const originalWindow=global.window,originalDocument=global.document;
 global.window={};global.document={getElementById:()=>null,hidden:false};
 t.after(()=>{global.window=originalWindow;global.document=originalDocument});
 const track={id:'local',title:'Paused locally'},calls=[],updates=[];
 const player={currentTrack:track,isPlaying:false,volume:.2,onTrackChange:t=>updates.push(t.title)};
 const state={playing:true,position:12,duration:200,received:1000,volume:.55,index:0,rev:3,h:'h',title:'Remote',artist:'Artist',queue:[{i:0,h:'h',name:'Remote'}]};
 const ui={player,syncPlayerDisplay(){this.player.onTrackChange(this.player.currentTrack)}};
 const remote={player,sync:{app:{ui},phone:true},peers:new Map([['target',{state}]]),selectedPeer:()=>'target',track:()=>null,command:(...args)=>calls.push(args)};
 const out=new PlaybackOutput(remote);out.install();out.update();
 assert.equal(remoteTime(state,2250),13.25);
 assert.equal(ui.player.currentTrack.title,'Remote');assert.equal(player.currentTrack,track);
 assert.equal(ui.player.volume,.55);assert.equal(ui.player.isPlaying,true);
 player.onTrackChange(track);assert.deepEqual(updates,['Remote']);
 ui.player.togglePlay();ui.player.next();ui.player.prev();ui.player.seek(50);ui.player.toggleShuffle();ui.player.toggleRepeat();
 assert.deepEqual(calls.map(c=>c[1]),['pause','next','prev','seek','shuffle','repeat']);
 assert.equal(calls[3][2].value,100);
 remote.peers.get('target').state={...state,playing:false};out.update();
 assert.equal(ui.player.isPlaying,false);assert.equal(ui.player.getCurrentTime(),12);
 ui.player.togglePlay();assert.equal(calls.at(-1)[1],'play');
 ui.player.setVolume(.65);assert.equal(player.volume,.2);
 assert.equal(ui.player.volume,.65);
 remote.peers.clear();out.update();assert.equal(ui.player.currentTrack,track);
 assert.equal(ui.player.remoteOutput,false);assert.equal(ui.player.volume,.2);
 assert.deepEqual(updates,['Remote','Paused locally']);
});
