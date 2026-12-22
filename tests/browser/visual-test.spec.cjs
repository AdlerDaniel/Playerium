const {test,expect}=require('@playwright/test');
function wav(){const rate=8000,n=rate*8,b=Buffer.alloc(44+n*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);for(let i=0;i<n;i++)b.writeInt16LE(i<rate*4?Math.round(Math.sin(i*2*Math.PI*440/rate)*8000):0,44+i*2);return b;}
async function prepare(page,mobile){await page.setViewportSize(mobile?{width:390,height:844}:{width:1280,height:900});await page.addInitScript(()=>localStorage.setItem('playerium_auto_update_check','false'));await page.goto('/');await page.waitForFunction(()=>window.playerApp?.ui.experience);await page.locator('#hiddenAudioFilesPicker').setInputFiles([{name:'Artist - Signal.wav',mimeType:'audio/wav',buffer:wav()},{name:'Artist - Second.wav',mimeType:'audio/wav',buffer:wav()}]);await page.waitForFunction(()=>window.playerApp.library.getTracks().length===2);}
for(const mobile of [false,true])test(`visual experiment resumes, configures home, keeps waveform off and has working cinema controls (${mobile?'phone':'PC'})`,async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await prepare(page,mobile);
 await page.evaluate(async()=>{const a=window.playerApp;await a.player.playTrack(a.library.getTracks()[0],0,a.library.getTracks(),{type:'allTracks',title:'Добавленные'});a.ui.navigateTo({type:'home'});});
  if(mobile){
   await expect(page.locator('.mobile-library-view')).toBeVisible();
   await expect(page.locator('.continue-card,.home-customize')).toHaveCount(0);
   await expect(page.locator('#mobileMiniTitle')).toHaveText('Signal');
   await page.locator('#mobileMiniPlayPause').click();
  }else{
   await expect(page.locator('.continue-card')).toContainText('Signal');
   await expect(page.locator('.continue-play')).toHaveAttribute('aria-label','Пауза');
   await page.locator('.continue-play').click();
   await page.locator('.home-customize').click();await page.getByRole('menuitem',{name:'Недавно добавленные',exact:true}).click();await expect(page.locator('[data-home-section="recent"]')).toBeHidden();
  }
  await page.waitForFunction(()=>!window.playerApp.player.isPlaying);
 await page.evaluate(()=>window.playerApp.ui.experience.openCinema());await expect(page.locator('.cinema-player')).toBeVisible();await expect(page.locator('.cinema-player .audio-waveform')).toBeHidden();await expect(page.locator('.playback-device-button')).toHaveCount(0);
  await expect(page.locator('.cinema-player .audio-waveform')).toHaveCount(0);
 await page.locator('.cinema-seek').fill('65');await page.locator('.cinema-seek').dispatchEvent('change');expect(await page.evaluate(()=>window.playerApp.player.getCurrentTime())).toBeCloseTo(5.2,1);
 await page.locator('.cinema-volume input').fill('25');await page.locator('.cinema-volume input').dispatchEvent('input');expect(await page.evaluate(()=>window.playerApp.player.volume)).toBe(.25);await page.evaluate(()=>window.playerApp.player.setVolume(.6));await expect(page.locator('.cinema-volume input')).toHaveValue('60');
 await page.locator('.cinema-play').click();await page.waitForFunction(()=>window.playerApp.player.isPlaying);await page.locator('.cinema-player').getByRole('button',{name:'Следующий трек',exact:true}).click();await expect(page.locator('.cinema-meta h1')).toHaveText('Second');
 await page.getByRole('button',{name:'Закрыть полноэкранный плеер'}).click();await page.evaluate(()=>window.playerApp.player.pause());expect(errors).toEqual([]);
});
for(const mobile of [false,true])test(`settings preview, density and playlist artwork (${mobile?'phone':'PC'})`,async({page})=>{
 await prepare(page,mobile);await page.evaluate(()=>window.playerApp.ui.navigateTo({type:'settings'}));await expect(page.locator('.theme-choice')).toHaveCount(10);await expect(page.locator('[data-scheme]')).toHaveCount(2);await expect(page.locator('#settingsTrackDensity')).toHaveCount(0);
 await page.evaluate(async()=>{const a=window.playerApp;for(let i=0;i<600;i++)a.library.tracks.set('density'+i,{id:'density'+i,title:'Track '+i,artist:'Artist',duration:180,dateAdded:i});a.ui.navigateTo({type:'allTracks'});});await expect(page.locator('.track-row').first()).toBeVisible();expect(await page.locator('.track-row').first().evaluate(el=>el.getBoundingClientRect().height)).toBeCloseTo(64,2);await page.locator('#mainScrollContainer').evaluate(el=>el.scrollTop=el.scrollHeight);await expect(page.locator('.track-row').last().locator('.track-name')).toHaveText('Track 0');
 await page.evaluate(async()=>{const a=window.playerApp,p=await a.library.createPlaylist('Visual playlist');const {setPlaylistArt}=await import('/js/visual-art.js');await setPlaylistArt(a.ui,p,'text');a.ui.navigateTo({type:'playlist',id:p.id,title:p.name});});await expect(page.locator('.view-header-cover .playlist-letter-art')).toHaveText('Visual playlist');
});
test('search highlights matches and returns to a clean empty field',async({page})=>{await prepare(page,true);await page.evaluate(()=>{const a=window.playerApp;a.ui.searchQuery='Signal';a.ui.navigateTo({type:'search'});});await expect(page.locator('.track-name mark')).toHaveText('Signal');await page.locator('.track-name').click();await page.evaluate(()=>{window.playerApp.ui.searchQuery='';window.playerApp.ui.refreshCurrentView();});await expect(page.locator('.history-art,.search-recent-query')).toHaveCount(0);await expect(page.locator('.search-voice')).toBeVisible();});
test('selecting an artist retains its metadata without showing history on empty search',async({page})=>{await prepare(page,true);await page.evaluate(()=>{const a=window.playerApp;a.ui.searchQuery='Artist';a.ui.navigateTo({type:'search'});});await page.locator('.search-entity-card.artists').click();await expect(page.locator('.artist-profile')).toBeVisible();await page.evaluate(()=>{const a=window.playerApp;a.ui.searchQuery='';a.ui.navigateTo({type:'search'});});await expect(page.locator('.search-recent-query,.history-art')).toHaveCount(0);expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('playerium_search_cards')).Artist.name)).toBe('Artist');});
test('playlist collage and uploaded cover persist; only an exact artist match installs a portrait',async({page})=>{
 await prepare(page,false);
 const result=await page.evaluate(async()=>{const a=window.playerApp,{setPlaylistArt,mountPlaylistArt,mountArtistPortrait}=await import('/js/visual-art.js');const canvas=document.createElement('canvas');canvas.width=canvas.height=64;const ctx=canvas.getContext('2d');ctx.fillStyle='red';ctx.fillRect(0,0,64,64);const first=canvas.toDataURL();ctx.fillStyle='blue';ctx.fillRect(0,0,64,64);const second=canvas.toDataURL();const p=await a.library.createPlaylist('Cover choices');const host=document.createElement('div');document.body.append(host);mountPlaylistArt(host,p,[{pictureUrl:first},{pictureUrl:second}]);const cells=host.querySelectorAll('.playlist-mosaic img').length;const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));await setPlaylistArt(a.ui,p,'custom',blob);const saved=await a.library.getFromStore('playlists',p.id);mountPlaylistArt(host,saved,[]);const coverDeadline=Date.now()+2000;while(Date.now()<coverDeadline&&host.querySelector('img')?.src!==saved.coverUrl)await new Promise(r=>setTimeout(r,10));const custom=host.querySelector('img')?.src===saved.coverUrl;
 Object.defineProperty(a.music,'available',{value:true});a.music.request=async(op,payload)=>op==='catalog'?{data:[{name:payload.query==='Wrong artist'?'Another artist':'Portrait Artist',picture_big:'https://api.deezer.com/portrait.jpg'}]}:{type:'image/png',base64:first.split(',')[1]};const correct=document.createElement('div'),wrong=document.createElement('div');document.body.append(correct,wrong);mountArtistPortrait(a.ui,correct,{name:'Portrait Artist'});mountArtistPortrait(a.ui,wrong,{name:'Wrong artist'});const deadline=Date.now()+2000;while(Date.now()<deadline&&!correct.querySelector('img'))await new Promise(r=>setTimeout(r,10));return {cells,custom,correct:!!correct.querySelector('img'),wrong:!!wrong.querySelector('img'),stored:!!(await a.library.getFromStore('settings','portrait:portrait artist'))};});
 expect(result).toEqual({cells:4,custom:true,correct:true,wrong:false,stored:true});
});

for(const mobile of [false,true])test(`native shuffle updates the queue without changing the playing song (${mobile?'phone':'PC'})`,async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await prepare(page,mobile);
 await page.evaluate((mobile)=>{
  const app=window.playerApp,p=app.player,tracks=app.library.getTracks();
  tracks.push({id:'third',title:'Third',artist:'Artist',duration:8});
  tracks.forEach((t,i)=>{t.nativeUri='content://fixture/'+i;app.library.tracks.set(t.id,t);});
  p.audio.pause();p.nativePlayback=true;p.queue=tracks;p.originalQueue=tracks.slice();p.queueIndex=0;p.currentTrack=tracks[0];
   window.AndroidBridge={playbackCommand:(command)=>{window.lastNativeCommand=command;},setPlaybackQueue:json=>{window.lastNativeCommand='select';window.lastNativeIndex=JSON.parse(json).index;}};
  window.nativeFixtureState={id:tracks[0].id,index:0,playing:false,position:0,duration:8000,shuffle:true,repeat:0,playbackOrder:[0,2,1]};
  p.onTrackChange?.(tracks[0]);p.applyNativeState(window.nativeFixtureState);
  if(mobile)app.ui.experience.openCinema();else app.ui.openRightPanel('queue');
 },mobile);
  const host=mobile?'.lyrics-queue-list':'#rightPanelContent';
  if(mobile)await page.getByRole('tab',{name:'Очередь',exact:true}).click();
  const queue=page.locator(host);
  await expect(queue.getByRole('heading',{name:'Далее',exact:true})).toBeVisible();
  await expect(queue.locator('.next-song-card')).toHaveCount(0);
  await expect(queue.locator('.queue-list .queue-item-title')).toHaveText(['Third','Second']);
 await page.evaluate(()=>window.playerApp.player.applyNativeState({...window.nativeFixtureState,playbackOrder:[0,1,2]}));
  await expect(queue.locator('.queue-list .queue-item-title')).toHaveText(['Second','Third']);
  await queue.locator('.queue-list .queue-item-info').first().click();
  expect(await page.evaluate(()=>window.lastNativeCommand)).toBe('select');
  expect(await page.evaluate(()=>window.lastNativeIndex)).toBe(1);
 expect(errors).toEqual([]);
});
