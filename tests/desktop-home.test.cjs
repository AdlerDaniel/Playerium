const test=require('node:test');
const assert=require('node:assert/strict');

test('desktop mix respects recent plays, skips missing files and preserves the active queue',async()=>{
  global.window={};
  const {makeMix}=await import('../js/desktop-home.js');
  const {AudioPlayer}=await import('../js/audio-player.js');
  const tracks=[{id:'recent'},{id:'missing',unavailable:true},{id:'new'},{id:'another'}];
  const player={recentPlays:['recent'],queue:[...tracks],createShuffledQueue:AudioPlayer.prototype.createShuffledQueue};
  const first=makeMix(player,tracks);
  assert.equal(first.at(-1).id,'recent');
  const next=makeMix(player,tracks,first[0].id);
  assert.notEqual(next[0].id,first[0].id);
  assert.deepEqual(next.map(t=>t.id).sort(),['another','new','recent']);
  assert.deepEqual(player.queue,tracks);
  assert.deepEqual(makeMix(player,[tracks[1]]),[]);
  assert.deepEqual(makeMix(player,[tracks[0]],'recent'),[tracks[0]]);
});

test('home scene has a distinct palette for each installed accent and brightness',async()=>{
  const {landscapePalette}=await import('../js/home-landscape.js');
  const {SOUNDER_PALETTES}=await import('../js/sounder-palettes.js');
  const {PLAYERIUM_PALETTES}=await import('../js/playerium-palettes.js');
  const themes=[...SOUNDER_PALETTES,...PLAYERIUM_PALETTES];
  const scenes=themes.map(theme=>landscapePalette(theme.id));
  for(const key of ['sky','mountains','water']){
    assert.equal(new Set(scenes.map(scene=>JSON.stringify(scene[key]))).size,themes.length);
    for(const scene of scenes)for(const color of scene[key])assert.match(color,/^#[0-9a-f]{6}$/i);
  }
  assert.deepEqual(landscapePalette('unknown-dark'),landscapePalette('violet-dark'));
});
