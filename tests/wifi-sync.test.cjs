const test=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const {createHash}=require('node:crypto');
const source=buildSync({entryPoints:['js/wifi-sync.js'],write:false,bundle:true,platform:'node',format:'cjs'}).outputFiles[0].text;
const mod={exports:{}};
global.window={};global.localStorage={getItem(k){return this[k]??null},setItem(k,v){this[k]=v},removeItem(k){delete this[k]}};
global.document={documentElement:{style:{setProperty(){}},dataset:{}},querySelectorAll:()=>[],querySelector(){return null}};
new Function('module','exports',source)(mod,mod.exports);
const {WifiSync,newer,mergeHistory}=mod.exports;
const hash=s=>createHash('sha256').update(s).digest('hex');
function side(phone,items){
 const tracks=new Map(items.map(id=>[id,{id,title:id,artist:'Artist',fileName:id+'.mp3',filePath:id,fileSize:10,liked:false}]));
 const settings=new Map(),playlists=new Map(),received=[];
 const library={tracks,playlists,getTracks:()=>[...tracks.values()],getPlaylists:()=>[...playlists.values()],getPlaylistById:id=>playlists.get(id),
 getFromStore:async(store,key)=>settings.get(key),getAllFromStore:async()=>[...settings.values()],putInStore:async(store,x)=>{if(store==='settings')settings.set(x.key,structuredClone(x))}};
 const call=async(op,a)=>{
 if(op==='hash')return {hash:a.path.length===64?a.path:hash(a.path),size:a.size};
 if(op==='receive'){received.push(a.hash);return a.hash;}
 throw Error(op);
 };
 const sync=new WifiSync({library,player:{},ui:{renderSidebar(){},refreshCurrentView(){}}},call,phone);
 sync.received=received;
 return sync;
}
test('two-way union, playlist remap, metadata, like, local-only deletion and restart',async()=>{
 const pc=side(false,['A','B']),phone=side(true,['B','C']);await pc.init();await phone.init();
 pc.lib.tracks.get('A').userEdits={volume:76,trim:{start:3,end:8}};
 pc.lib.tracks.get('B').liked=true;
 pc.lib.playlists.set('pl_x',{id:'pl_x',name:'Test',trackIds:['B','A'],createdAt:9});
 const a=await pc.snapshot(),b=await phone.snapshot();await pc.merge(b);await phone.merge(a);
 assert.deepEqual(pc.received,[hash('C')]);assert.deepEqual(phone.received,[hash('A')]);
 const list=phone.lib.playlists.get('pl_x');assert.deepEqual(list.trackIds.map(id=>phone.lib.tracks.get(id).title),['B','A']);
 assert.equal(phone.lib.tracks.get('B').liked,true);assert.equal(phone.lib.tracks.get(list.trackIds[1]).userEdits.volume,76);
 await phone.snapshot();await phone.merge(await pc.snapshot());assert.equal(phone.received.length,1);
 phone.lib.tracks.delete(list.trackIds[1]);await phone.snapshot();await phone.init();await phone.merge(await pc.snapshot());assert.equal(phone.received.length,1);
});
test('one-way and selective transfer',async()=>{
 const a=side(false,['A','B']),b=side(true,['C']);await a.init();await b.init();a.options.mode='pc';
 const state=await a.snapshot();await a.merge(await b.snapshot());assert.equal(a.received.length,0);
 a.options.mode='selected';a.options.selected=['pl_demo'];a.lib.playlists.set('pl_demo',{id:'pl_demo',name:'Mix',trackIds:['A']});
 assert.deepEqual(Object.keys((await a.snapshot()).tracks),[hash('A')]);b.options.mode='phone';await b.merge(state);assert.equal(b.received.length,0);
});
test('history and position use local track id, ties deterministic',async()=>{
 const a=side(false,['A']),b=side(true,[]);await a.init();await b.init();
 localStorage.playerium_visual_listens=JSON.stringify([{id:'A',at:10}]);localStorage.playerium_visual_resume=JSON.stringify({id:'A',position:12,at:15});
 const state=await a.snapshot();delete localStorage.playerium_visual_resume;delete localStorage.playerium_visual_listens;
 await b.snapshot();await b.merge(state);
 const id=b.lib.getTracks()[0].id;
 assert.deepEqual(JSON.parse(localStorage.playerium_visual_resume),{id,position:12,at:15,remote:true});
 assert.deepEqual(JSON.parse(localStorage.playerium_visual_listens),[{id,at:10}]);
 assert.equal(mergeHistory(state.history,state.history).length,1);assert.equal(newer({at:10,by:'a'},{at:10,by:'b'}),false);
});

test('key order does not turn an imported edit into a local change',async()=>{
 const a=side(false,['A']);await a.init();
 const v={at:100,by:'phone',value:{volume:55,trim:{start:1,end:6}}};
 a.adopt('edit',v);
 assert.deepEqual(a.version('edit',{trim:{end:6,start:1},volume:55}),v);
});
test('receive only does not publish files or preferences',async()=>{
 const phone=side(true,['A']);await phone.init();phone.options.mode='pc';
 localStorage.playerium_theme='brown-dark';
 assert.deepEqual(await phone.snapshot(),{v:1,mode:'pc',tracks:{}});
 assert.equal(phone.sent.size,0);delete localStorage.playerium_theme;
});
test('theme and layout propagate without interrupting playback',async()=>{
 const a=side(false,['A']),b=side(true,['A']);await a.init();await b.init();
 localStorage.playerium_theme='brown-dark';localStorage.playerium_library_layout='grid';
 const state=await a.snapshot();delete localStorage.playerium_theme;delete localStorage.playerium_library_layout;
 await b.snapshot();b.app.player.isPlaying=true;await b.merge(state);
 assert.equal(localStorage.playerium_theme,'brown-dark');assert.equal(b.app.ui.libraryLayout,'grid');
 assert.equal(b.app.player.isPlaying,true);
});
test('custom playlist cover, artist portrait and track edits converge without publishing large data URLs',async()=>{
 const a=side(false,['A']),b=side(true,['A']);await a.init();await b.init();
 const data='data:image/jpeg;base64,Y2F0';
 a.lib.playlists.set('pl_x',{id:'pl_x',name:'P',trackIds:['A'],coverUrl:data,coverType:'custom',createdAt:5});
 await a.lib.putInStore('settings',{key:'portrait:band',value:data});
 a.lib.tracks.get('A').userEdits={title:'New name',artist:'Band'};
 for(const client of [a,b]){
  const old=client.call;client.call=async(op,args)=>op==='stage'?{hash:hash(args.data),size:3}:op==='receive'&&args.cover?'Y2F0':old(op,args);
 }
 const state=await a.snapshot();await b.snapshot();
 assert(!JSON.stringify(state).includes(data));
 await b.merge(state);
 assert.equal(b.lib.playlists.get('pl_x').coverUrl,data);
 assert.equal((await b.lib.getFromStore('settings','portrait:band')).value,data);
 assert.equal(b.lib.tracks.get('A').title,'New name');
 assert.deepEqual((await b.snapshot()).images,state.images);
 a.lib.playlists.get('pl_x').coverUrl=null;
 await b.merge(await a.snapshot());assert.equal(b.lib.playlists.get('pl_x').coverUrl,null);
});
test('library and table sort fields restore separately',async()=>{
 const a=side(false,[]),b=side(true,[]);await a.init();await b.init();
 localStorage.playerium_sort_v1=JSON.stringify({librarySort:'recent',librarySortAsc:false,sortBy:'artist',sortAsc:true,tableSortExplicit:true});
 const s=await a.snapshot();delete localStorage.playerium_sort_v1;
 await b.snapshot();await b.merge(s);
 assert.equal(b.app.ui.librarySort,'recent');assert.equal(b.app.ui.librarySortAsc,false);
 assert.equal(b.app.ui.sortBy,'artist');assert.equal(b.app.ui.sortAsc,true);
});

test('manual title, artist and artwork survive two-way edits, stale snapshots and restart',async()=>{
 const {Library}=await import('../js/library.js');
 const pc=side(false,['A']),phone=side(true,['A']),files=new Map();
 const previous=global.FileReader;
 global.FileReader=class{async readAsDataURL(blob){this.result='data:;base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload()}};
 try{
  for(const s of [pc,phone]){
   Object.assign(s.lib,{importChain:Promise.resolve(),editTrack:Library.prototype.editTrack,coverURL:()=> 'blob:test'});
   const call=s.call;
   s.call=async(op,a)=>{
    if(op==='stage'){const h=hash(a.data);files.set(h,a.data);return {hash:h,size:Buffer.from(a.data,'base64').length};}
    if(op==='receive'&&a.cover)return files.get(a.hash);
    return call(op,a);
   };
   await s.init();
  }
  const image=text=>new Blob([text],{type:'image/png'});
  phone.lib.tracks.get('A').pictureBlob=image('embedded');
  const stale=await phone.snapshot();
  await pc.lib.editTrack('A',{title:'Первое',coverBlob:image('PC')});
  const first=await pc.snapshot();
  await phone.lib.editTrack('A',{artist:'Группа'});
  const second=await phone.snapshot();
  await phone.merge(first);await pc.merge(second);
  for(const s of [pc,phone]){
   const t=s.lib.tracks.get('A');
   assert.equal(t.title,'Первое');assert.equal(t.artist,'Группа');
   assert.equal(await t.userEdits.coverBlob.text(),'PC');
   assert.equal(t.pictureBlob.type,'image/png');
  }
  await phone.lib.editTrack('A',{title:'Второе',coverBlob:image('Android')});
  await pc.lib.editTrack('A',{artist:'Исполнитель'});
  const fromPhone=await phone.snapshot(),fromPC=await pc.snapshot();
  await pc.merge(fromPhone);await phone.merge(fromPC);
  for(const s of [pc,phone]){
   await s.init();await s.snapshot();await s.merge(stale);await s.merge(first);
   const t=s.lib.tracks.get('A');
   assert.equal(t.title,'Второе');assert.equal(t.artist,'Исполнитель');
   assert.equal(await t.pictureBlob.text(),'Android');
   assert.equal(s.received.length,0);
  }
 }finally{global.FileReader=previous;}
});
test('theme changes beat stale replies and apply before audio download in both directions',async()=>{
 const pc=side(false,['A']),phone=side(true,[]);
 for(const s of [pc,phone]){await s.init();s.scheduleEdit=()=>{};}
 const key='playerium_theme';
 localStorage[key]='blue-dark';phone.themeSelected();
 const stale=await phone.snapshot();
 await pc.snapshot();await pc.merge(stale);
 localStorage[key]='brown-light';pc.themeSelected();
 await pc.merge(stale);assert.equal(localStorage[key],'brown-light');
 const next=await pc.snapshot();localStorage[key]='blue-dark';
 let during;
 const receive=phone.call;
 phone.call=async(op,a)=>{if(op==='receive')during=document.documentElement.dataset.theme;return receive(op,a)};
 await phone.merge(next);
 assert.equal(during,'brown-light');assert.equal(localStorage[key],'brown-light');
 localStorage[key]='red-dark';phone.themeSelected();
 const back=await phone.snapshot();localStorage[key]='brown-light';
 await pc.merge(back);assert.equal(document.documentElement.dataset.theme,'red-dark');
 assert.equal(localStorage[key],'red-dark');delete localStorage[key];
});
test('folder auto-playlists are not leaked over Wi-Fi and deleted playlists do not resurrect',async()=>{
 const pc=side(false,['A']),phone=side(true,['A']);await pc.init();await phone.init();
 pc.lib.playlists.set('pl_fld_1',{id:'pl_fld_1',name:'Music',description:'Авто-плейлист папки: Music',trackIds:['A'],isFolderPlaylist:true,folderSource:'C:/!PC/Music',createdAt:10});
 pc.lib.playlists.set('pl_user',{id:'pl_user',name:'Favorites',trackIds:['A'],createdAt:20});
 const snap=await pc.snapshot();
 assert.equal(snap.lists.pl_fld_1,undefined);
 assert.ok(snap.lists.pl_user);

 // Simulate an older peer still broadcasting a leaked folder auto-playlist.
 await phone.snapshot();
 const h=hash('A');
 await phone.merge({
  v:1,mode:'both',tracks:{},
  lists:{
   pl_fld_legacy:{at:50,by:'old-pc',value:{name:'Music',description:'Авто-плейлист папки: Music',tracks:[h],createdAt:10}},
   pl_old_desc:{at:50,by:'old-pc',value:{name:'Music',description:'Авто-плейлист папки: Music',tracks:[h],createdAt:10}},
   pl_user:snap.lists.pl_user
  }
 });
 assert.equal(phone.lib.playlists.has('pl_fld_legacy'),false);
 assert.equal(phone.lib.playlists.has('pl_old_desc'),false);
 assert.equal(phone.lib.playlists.has('pl_user'),true);

 // Deleting a regular playlist prevents a stale snapshot from resurrecting it.
 phone.lib.playlists.delete('pl_user');
 await phone.snapshot();
 await phone.merge(snap);
 assert.equal(phone.lib.playlists.has('pl_user'),false);
});
test('hash cache skips re-hashing on restart and PC keeps need map until received',async()=>{
 const pc=side(false,['A']),phone=side(true,['B']);
 const calls=[];
 const attach=(s)=>{
  const base=s.call;
  let needBox={};
  s.call=async(op,a)=>{
   calls.push([s.phone?'phone':'pc',op,a?.hash||a?.path]);
   if(op==='status')return [{id:'peer',online:true}];
   if(op==='register')return a.path==='A';
   if(op==='setNeed'){needBox={...a.need};return true;}
   if(op==='exchange')return s.phone?{state:{v:1,tracks:{}},need:{}}:[(await phone.snapshot())];
   if(op==='receive')return null;
   return base(op,a);
  };
  s.getNeedBox=()=>needBox;
 };
 attach(pc);attach(phone);
 await pc.init();await phone.init();
 await pc.snapshot();
 assert.equal(calls.filter(([w,op])=>w==='pc'&&op==='hash').length,1);
 await pc.init();pc.cache.clear();
 await pc.snapshot();
 assert.equal(calls.filter(([w,op])=>w==='pc'&&op==='register').length,1);
 assert.equal(calls.filter(([w,op])=>w==='pc'&&op==='hash').length,1);

 // PC tick discovers missing phone track B, keeps need across exchange, and calls setNeed.
 const woke=[];
 pc.remote={peers:new Map([['p',{}]]),send:async(_id,msg)=>{woke.push(msg.type);}};
 await pc.tick(true);
 assert.equal(pc.need[hash('B')],10);
 assert.equal(pc.getNeedBox()[hash('B')],10);
 assert.ok(woke.includes('syncNow'));
 assert.ok(pc.lastSyncAt>0);
});
test('snapshot skips null or malformed settings records without aborting sync',async()=>{
 const pc=side(false,['A']);await pc.init();
 const orig=pc.lib.getAllFromStore;
 pc.lib.getAllFromStore=async store=>[null,undefined,{},...(await orig(store))];
 const snap=await pc.snapshot();
 assert.ok(snap.tracks[hash('A')]);
});
test('getSkipped reports hidden, duplicate, unsupported, failed and pending tracks and restoreHidden unblocks sync',async()=>{
 const pc=side(false,['A']),phone=side(true,['B']);
 await pc.init();await phone.init();
 // Add duplicate hash track + unsupported format + unavailable track on PC.
 pc.lib.tracks.set('A_dup',{id:'A_dup',title:'Dup A',artist:'Artist',fileName:'A.mp3',filePath:'A',fileSize:10});
 pc.lib.tracks.set('U',{id:'U',title:'Bad',artist:'Artist',fileName:'clip.wma',filePath:'clip.wma',fileSize:10});
 pc.lib.tracks.set('M',{id:'M',title:'Missing',artist:'Artist',fileName:'m.mp3',filePath:'m.mp3',fileSize:10,unavailable:true});
 const pcSnap=await pc.snapshot();
 const localReasons=pc.getSkipped().map(x=>x.kind);
 assert.ok(localReasons.includes('local-duplicate'));
 assert.ok(localReasons.includes('local-format'));
 assert.ok(localReasons.includes('local-unavailable'));

 // Simulate hidden track A on phone and failed receive on another hash C.
 const hA=hash('A'),hC=hash('C');
 phone.db.hidden[hA]=Date.now();
 phone.call=async(op,a)=>{
  if(op==='status')return [{id:'pc',online:true}];
  if(op==='exchange')return {state:{v:1,mode:'both',tracks:{...pcSnap.tracks,[hC]:{hash:hC,size:100,ext:'mp3',fileName:'C.mp3',title:'Track C',artist:'Band'}}},need:{}};
  if(op==='receive'&&a.hash===hC)throw Error('HTTP 404 (missing)');
  if(op==='receive'&&a.hash===hA)return 'restored-A';
  if(op==='hash')return {hash:hash(a.path),size:a.size};
  throw Error(op);
 };
 await phone.snapshot();
 await phone.tick(true);
 const skipped=phone.getSkipped();
 const hidden=skipped.find(x=>x.hash===hA);
 const failed=skipped.find(x=>x.hash===hC);
 assert.equal(hidden?.kind,'hidden');
 assert.equal(failed?.kind,'error');
 assert.match(failed?.reason,/HTTP 404/);

 // Restoring the hidden track removes it from db.hidden and triggers sync to receive it.
 const count=await phone.restoreHidden(hA);
 assert.equal(count,1);
 assert.equal(phone.db.hidden[hA],undefined);
 assert.ok(phone.byHash.has(hA));
 assert.ok([...phone.lib.tracks.values()].some(t=>t.title==='A'));
});
