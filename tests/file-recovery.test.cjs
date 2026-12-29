const {test,beforeEach}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {indexedDB}=require('fake-indexeddb');const {findRelocatedAudio,scanDirectory}=require('../desktop-files');
beforeEach(()=>{global.window={};global.indexedDB=indexedDB;global.localStorage={getItem:()=>null,setItem(){},removeItem(){}};});
async function library(){const {Library}=await import('../js/library.js'),lib=new Library();await lib.init();await lib.clearAll();lib.blockedSources.clear();return lib;}
test('missing desktop audio relocates uniquely inside approved roots; duplicate or unrelated files are never selected',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'playerium-recovery-'));
 try{
  const a=path.join(root,'a'),b=path.join(root,'b');await fs.mkdir(a);await fs.mkdir(b);const original=path.join(a,'Пісня [abcd1234].mp3'),moved=path.join(b,'Пісня [abcd1234].mp3');await fs.writeFile(moved,'audio');
  const match=await findRelocatedAudio(original,[a,b],{downloadId:'song_abcd1234'});assert.equal(match.fullPath,moved);assert.equal(match.previousPath,original);
  assert.equal(await findRelocatedAudio(original,[a],{downloadId:'song_abcd1234'}),null);
  await fs.writeFile(path.join(b,'Другая [abcd1234].mp3'),'ambiguous');assert.equal(await findRelocatedAudio(original,[a,b],{downloadId:'song_abcd1234'}),null);
  const local=path.join(b,'Local.mp3');await fs.writeFile(local,'local');const stat=await fs.stat(local);
  assert.equal((await findRelocatedAudio(path.join(a,'Local.mp3'),[b],{fileSize:stat.size,lastModified:stat.mtimeMs})).fullPath,local);
  assert.equal(await findRelocatedAudio(path.join(a,'Local.mp3'),[b],{fileSize:99,lastModified:stat.mtimeMs}),null);
 }finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(root,{recursive:true,force:true});}
});
test('folder reselection relinks a known download while retaining edits, cover, playlist membership and recording ID',async()=>{
 const lib=await library(),old='C:/Old',fresh='C:/New',file={name:'Song [abcd1234].mp3',fullPath:old+'/Song [abcd1234].mp3',downloadId:'song_abcd1234',size:100,lastModified:1,metadata:{title:'Song',artist:'Artist'}};
 await lib.syncFolderToPlaylist('Old',old,[file]);const original=lib.getTracks()[0],pl=await lib.createPlaylist('Mix');await lib.addTrackToPlaylist(pl.id,original.id);
 await lib.editTrack(original.id,{title:'My title',volume:130,coverBlob:new Blob(['art'],{type:'image/jpeg'})});await lib.markFolderUnavailable(old);
 await lib.syncFolderToPlaylist('New',fresh,[{...file,downloadId:undefined,fullPath:fresh+'/'+file.name,size:120,lastModified:2}]);
 assert.equal(lib.getTracks().length,1);const t=lib.getTracks()[0];assert.equal(t.id,original.id);assert.equal(t.filePath,fresh+'/'+file.name);assert.equal(t.unavailable,false);assert.equal(t.title,'My title');assert.equal(t.userEdits.volume,130);assert.equal(await t.pictureBlob.text(),'art');assert.deepEqual(lib.getPlaylistById(pl.id).trackIds,[t.id]);
 await lib.syncFolderToPlaylist('Old',old,[]);assert.equal(t.unavailable,false);lib.db.close();
});
test('Android document identity survives a new tree grant with opaque IDs and respects removed recordings',async()=>{
 const lib=await library(),old='content://provider/tree/old',fresh='content://provider/tree/new';
 const file={name:'Song.mp3',uri:old+'/document/opaque-42',size:100,lastModified:1,metadata:{title:'Song',artist:'Artist'}};
 await lib.syncFolderToPlaylist('Old',old,[file],true);const id=lib.getTracks()[0].id;
 await lib.syncFolderToPlaylist('New',fresh,[{...file,uri:fresh+'/document/opaque-42'}],true);
 assert.equal(lib.getTracks().length,1);assert.equal(lib.getTracks()[0].id,id);assert.equal(lib.getTracks()[0].nativeUri,fresh+'/document/opaque-42');
 await lib.removeTrack(id);await lib.syncFolderToPlaylist('Old',old,[file],true);assert.equal(lib.getTracks().length,0);lib.db.close();
});
test('desktop imports every nested level and repeated recursive scans do not duplicate tracks',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'playerium-subfolders-')),lib=await library();
 try{
  await fs.mkdir(path.join(root,'one','two'),{recursive:true});
  for(const name of ['root.mp3','one/middle.mp3','one/two/deep.mp3'])await fs.writeFile(path.join(root,name),'fixture');
  const files=await scanDirectory(root);assert.deepEqual(files.map(f=>f.relativePath).sort(),['one/middle.mp3','one/two/deep.mp3','root.mp3']);
  await lib.syncFolderToPlaylist('Music',root,files);await lib.syncFolderToPlaylist('Music',root,await scanDirectory(root));
  assert.equal(lib.getTracks().length,3);assert.equal(lib.findPlaylistByFolderSource(root).trackIds.length,3);
 }finally{lib.db.close();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(root,{recursive:true,force:true});}
});
test('moved files keep original folder date and merge cleanly regardless of scan order',async()=>{
 const lib=await library();
 const oldDir='C:/Music/songs',newDir='C:/Music/playerium';
 const originalDate=Date.UTC(2023,4,15,12,0,0);
 const newerMtime=Date.UTC(2024,1,10,8,0,0);
 const file={name:'Track.mp3',fullPath:oldDir+'/Track.mp3',size:2048,lastModified:newerMtime,dateCreated:originalDate,metadata:{title:'Track',artist:'Artist'}};
 await lib.syncFolderToPlaylist('songs',oldDir,[file]);
 const first=lib.getTracks()[0];
 assert.equal(first.dateAdded,originalDate);
 const pl=await lib.createPlaylist('Favorites');
 await lib.toggleLike(first.id);
 await lib.addTrackToPlaylist(pl.id,first.id);

 // Scenario 1: destination folder scans FIRST, before source folder marks the file missing.
 await lib.syncFolderToPlaylist('playerium',newDir,[{...file,fullPath:newDir+'/Track.mp3',lastModified:newerMtime+500}]);
 await lib.syncFolderToPlaylist('songs',oldDir,[]);
 assert.equal(lib.getTracks().length,1);
 const merged=lib.getTracks()[0];
 assert.equal(merged.folderSource,newDir);
 assert.equal(merged.unavailable,false);
 assert.equal(merged.liked,true);
 assert.equal(merged.dateAdded,originalDate);
 assert.deepEqual(lib.getPlaylistById(pl.id).trackIds,[merged.id]);
 assert.equal(lib.getUnavailableTracks().length,0);

 // Scenario 2: repair an existing wrong dateAdded (today) back to the file date on rescan.
 merged.dateAdded=Date.now();
 await lib.putInStore('tracks',merged);
 await lib.syncFolderToPlaylist('playerium',newDir,[{...file,fullPath:newDir+'/Track.mp3',lastModified:newerMtime+500}]);
 assert.equal(lib.getTrackById(merged.id).dateAdded,originalDate);

 // Scenario 3: genuinely missing track shows up in getUnavailableTracks().
 await lib.syncFolderToPlaylist('playerium',newDir,[]);
 assert.equal(lib.getUnavailableTracks().length,1);
 lib.db.close();
});
test('scanDirectory includes dateCreated and findRelocatedAudio tolerates 1-second timestamp rounding',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'playerium-date-'));
 try{
  const a=path.join(root,'songs'),b=path.join(root,'playerium');
  await fs.mkdir(a);await fs.mkdir(b);
  const moved=path.join(b,'Song.mp3');
  await fs.writeFile(moved,'audio-data');
  const files=await scanDirectory(b);
  assert.equal(files.length,1);
  assert.ok(files[0].dateCreated>0);
  const match=await findRelocatedAudio(path.join(a,'Song.mp3'),[b],{fileSize:files[0].size,lastModified:files[0].lastModified+850});
  assert.equal(match?.fullPath,moved);
 }finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(root,{recursive:true,force:true});}
});
test('deleted folder auto-playlist stays suppressed until folder is manually added again without duplicating tracks',async()=>{
 const lib=await library();
 let unwatched=null;
 window.electronAPI={unwatchFolder:async source=>{unwatched=source;},getMetadata:async()=>({title:'Track',artist:'Artist'})};
 const folder='C:/!PC/Music',folderDate=Date.UTC(2022,7,20,9,30,0);
 const song={name:'Track.mp3',fullPath:folder+'/Track.mp3',size:1024,lastModified:folderDate,dateCreated:folderDate,metadata:{title:'Track',artist:'Artist'}};
 const initial=await lib.syncFolderToPlaylist('Music',folder,[song]);
 const track=lib.getTracks()[0];
 const userList=await lib.createPlaylist('Мой плейлист');
 await lib.addTrackToPlaylist(userList.id,track.id);

 // Delete the auto-playlist of folder Music.
 await lib.deletePlaylist(initial.playlist.id);
 assert.equal(unwatched,folder);
 assert.equal(lib.findPlaylistByFolderSource(folder),undefined);
 assert.equal(lib.getTracks().length,1);
 assert.deepEqual(lib.getPlaylistById(userList.id).trackIds,[track.id]);

 // Reopen DB and verify suppression persisted across restarts.
 lib.db.close();
 const {Library}=await import('../js/library.js');
 const reopened=new Library();await reopened.init();
 const autoScan=await reopened.syncFolderToPlaylist('Music',folder,[song]);
 assert.equal(autoScan.ignored,true);
 assert.equal(autoScan.suppressed,true);
 assert.equal(reopened.findPlaylistByFolderSource(folder),undefined);

 // Downloading a new song into the folder adds the track without recreating the playlist.
 const downloaded={name:'New.mp3',fullPath:folder+'/New.mp3',folderName:'Music',folderSource:folder,size:2048,lastModified:folderDate+86400000,dateCreated:folderDate+86400000,downloadId:'dl_new',metadata:{title:'New',artist:'Artist'}};
 const dlTrack=await reopened.addDownloaded(downloaded,null);
 assert.equal(reopened.findPlaylistByFolderSource(folder),undefined);
 assert.equal(dlTrack.dateAdded,folderDate+86400000);
 assert.equal(reopened.getTracks().length,2);

 // Manually adding the folder again restores the folder playlist with zero duplicates,
 // keeps tracks in other playlists, and keeps original folder dates.
 const manual=await reopened.syncFolderToPlaylist('Music',folder,[song,{...downloaded,downloadId:undefined}],false,null,true,{allowCreateFolderPlaylist:true});
 assert.equal(manual.isNewPlaylist,true);
 assert.equal(reopened.getTracks().length,2);
 assert.equal(reopened.getTrackById(track.id).dateAdded,folderDate);
 assert.equal(reopened.getTrackById(dlTrack.id).dateAdded,folderDate+86400000);
 assert.deepEqual(reopened.getPlaylistById(userList.id).trackIds,[track.id]);
 assert.deepEqual(manual.playlist.trackIds.sort(),[track.id,dlTrack.id].sort());
 reopened.db.close();
});
