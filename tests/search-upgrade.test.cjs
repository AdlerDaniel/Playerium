const test=require('node:test');
const assert=require('node:assert/strict');

test('search ranks comparable recordings by popularity',async()=>{
  const {mergeSongs}=await import('../js/music-match.js');
  const song=(title,popularity)=>({artist:'Север',title,duration:190,popularity});
  const rows=mergeSongs([[song('Маяк',.01),song('Ветер',.95)]],'Север',[]);
  assert.deepEqual(rows.map(t=>t.title),['Ветер','Маяк']);
});

test('same album name by different artists stays separate and catalog id survives',async()=>{
  const {collectAlbums}=await import('../js/music-albums.js');
  const rows=collectAlbums([{id:1,artist:'Ночь',album:'Ветер'},{id:2,artist:'День',album:'Ветер'}],
    [{artist:'День',name:'Ветер',collectionId:42}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].collectionId,42);
  assert.deepEqual(rows[0].tracks.map(t=>t.id),[2]);
});

test('listening reuses pending work and never calls the save path',async()=>{
  const {MusicCatalog}=await import('../js/music-catalog.js');
  let requests=0;
  const catalog=Object.create(MusicCatalog.prototype);
  Object.assign(catalog,{previews:new Map(),library:{getTracks:()=>[],folders:[]},
    request:async(op)=>{assert.equal(op,'preview');requests++;return {audio:'YWJj',ext:'mp3'};}});
  const track={id:'song_ab12',catalog:true,title:'Маяк',artist:'Север',sources:[{url:'https://example.test/1',provider:'audius'}]};
  const [a,b]=await Promise.all([catalog.previewTrack(track),catalog.previewTrack(track)]);
  assert.equal(a.blob,b.blob);
  assert.equal(await a.blob.text(),'abc');
  assert.equal(requests,1);
  assert.equal(catalog.previews.size,0);
});

test('paused previews release their object URL after five minutes and keep seek position',async t=>{
  const {AudioPlayer}=await import('../js/audio-player.js');
  t.mock.timers.enable({apis:['setTimeout']});
  const url=URL.createObjectURL(new Blob(['sound']));
  const state={previewURL:url,sourceUrl:url,currentTrack:{id:'demo'},audio:{paused:true,currentTime:18,removeAttribute(){},load(){}}};
  AudioPlayer.prototype.expirePreviewLater.call(state);
  t.mock.timers.tick(299999);assert.equal(state.sourceUrl,url);
  t.mock.timers.tick(1);assert.equal(state.sourceUrl,null);
  assert.deepEqual(state.expiredPreview,{id:'demo',position:18});
  assert.equal(require('node:buffer').resolveObjectURL(url),undefined);
});
