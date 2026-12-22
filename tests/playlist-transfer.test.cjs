const {test} = require('node:test');
const assert = require('node:assert/strict');
const {IDBFactory} = require('fake-indexeddb');

async function setup() {
  global.indexedDB = new IDBFactory();
  global.window = {};
  const {Library} = await import('../js/library.js');
  const library = new Library();
  library.db = await library.openDatabase();
  for (const id of ['a','b','c','d','e']) {
    const track = {id,title:id,artist:'Fixture'};
    await library.putInStore('tracks',track);
    library.tracks.set(id,track);
  }
  const source = await library.createPlaylist('Source');
  const target = await library.createPlaylist('Target');
  for (const id of ['a','b','c','d']) await library.addTrackToPlaylist(source.id,id);
  await library.addTrackToPlaylist(target.id,'c');
  return {library,source,target,transfer:(opts)=>library.transferPlaylistTracks({
    sourceId:source.id,destinationId:target.id,...opts
  })};
}

test('ordered copy and move keep unique destinations and leave library records unchanged', async () => {
  const {library,source,target,transfer} = await setup();
  const copy = await transfer({trackIds:['d','b','c','b']});
  assert.deepEqual([copy.added,copy.already], [2,1]);
  assert.deepEqual(source.trackIds, ['a','b','c','d']);
  assert.deepEqual(target.trackIds, ['c','d','b']);
  const move = await transfer({trackIds:['a','c'],move:true});
  assert.deepEqual([move.moved,move.added,move.already], [2,1,1]);
  assert.deepEqual(source.trackIds,['b','d']);
  assert.deepEqual(target.trackIds,['c','d','b','a']);
  assert.equal((await library.getAllFromStore('tracks')).length,5);
  library.db.close();
  const reopened = await library.openDatabase();
  library.db = reopened;
  assert.deepEqual((await library.getFromStore('playlists',source.id)).trackIds,['b','d']);
  assert.deepEqual((await library.getFromStore('playlists',target.id)).trackIds,['c','d','b','a']);
  reopened.close();
});

test('new destination and source commit together and failed writes have no side effects', async () => {
  const {library,source,target,transfer} = await setup();
  await assert.rejects(transfer({destinationId:source.id,trackIds:['a'],move:true}),/другой плейлист/);
  await assert.rejects(transfer({destinationId:undefined,name:'Broken',trackIds:['missing'],move:true}),/удалены/);
  assert.equal(library.getPlaylists().length,2);
  const transaction = library.db.transaction.bind(library.db);
  library.db.transaction = (...args) => {
    const tx = transaction(...args);
    const access = tx.objectStore.bind(tx);
    tx.objectStore = name => {
      const store = access(name);
      if (name === 'playlists') {
        const put = store.put.bind(store);
        store.put = record => {
          if (record.id === source.id) throw Error('fixture: source write failed');
          return put(record);
        };
      }
      return store;
    };
    return tx;
  };
  await assert.rejects(transfer({destinationId:undefined,name:'Broken',trackIds:['a'],move:true}),/fixture/);
  library.db.transaction = transaction;
  assert.deepEqual(source.trackIds,['a','b','c','d']);
  assert.equal((await library.getAllFromStore('playlists')).length,2);
  assert.deepEqual(target.trackIds,['c']);

  const added = await library.transferPlaylistTracks({name:'From all tracks',trackIds:['e','a']});
  assert.deepEqual(library.getPlaylistById(added.destinationId).trackIds,['e','a']);
  await assert.rejects(library.transferPlaylistTracks({name:'Invalid',trackIds:['a'],move:true}),/другой плейлист/);
  const moved = await transfer({destinationId:undefined,name:'Created & filled',trackIds:['d','b'],move:true});
  assert.deepEqual(library.getPlaylistById(moved.destinationId).trackIds,['d','b']);
  await library.undoPlaylistTransfer(moved.undo);
  assert.equal(library.getPlaylistById(moved.destinationId),undefined);
  assert.deepEqual(source.trackIds,['a','b','c','d']);
  library.db.close();
});

test('undo preserves intervening changes and rejects conflicts with the same links', async () => {
  const {library,source,target,transfer} = await setup();
  const [moved] = await Promise.all([
    transfer({trackIds:['c','b'],move:true}),
    library.addTrackToPlaylist(target.id,'e')
  ]);
  await library.renamePlaylist(target.id,'Updated name');
  await library.addTrackToPlaylist(source.id,'e');
  await library.undoPlaylistTransfer(moved.undo);
  assert.equal(target.name,'Updated name');
  assert.deepEqual(source.trackIds,['a','b','c','d','e']);
  assert.deepEqual(target.trackIds,['c','e']);

  const conflicting = await transfer({trackIds:['a'],move:true});
  await library.removeTrackFromPlaylist(target.id,'a');
  await library.addTrackToPlaylist(target.id,'a');
  await assert.rejects(library.undoPlaylistTransfer(conflicting.undo),/более свежие/);
  assert.deepEqual(source.trackIds,['b','c','d','e']);
  assert.deepEqual(target.trackIds,['c','e','a']);
  library.db.close();
});
