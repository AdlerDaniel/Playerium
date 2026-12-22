const {test,expect}=require('@playwright/test');
async function ready(page,width=1280){
 await page.setViewportSize({width,height:844});await page.route('https://api.github.com/**',r=>r.fulfill({json:{tag_name:'v1.7.51'}}));await page.route('https://aihorde.net/**',r=>r.fulfill({status:503,json:{}}));
 await page.goto('/');await page.waitForFunction(()=>window.playerApp?.albumArt);
 await page.evaluate(async()=>{const a=window.playerApp;a.albumArt.stop();for(let i=0;i<4;i++){const t={id:'sounder-'+i,title:'Song '+i,artist:'Artist',duration:180,dateAdded:i};a.library.tracks.set(t.id,t);await a.library.putInStore('tracks',t);}for(let i=0;i<8;i++){const p=await a.library.createPlaylist('Playlist '+i);p.createdAt=i+1;await a.library.putInStore('playlists',p);}a.ui.renderSidebar();a.ui.refreshCurrentView();});
}
for(const width of [800,1280])test(`album rail and profile fit ${width}, albums grow leftwards and plus stays visible`,async({page},info)=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await ready(page,width);
 await expect(page.locator('.sidebar,#btnAddMusicFolder,.sidebar-filters,.item-title,.item-subtitle')).toHaveCount(0);
 await expect(page.locator('.library-album')).toHaveCount(9);
 const m=await page.evaluate(()=>{const r=s=>document.querySelector(s).getBoundingClientRect().toJSON(),albums=[...document.querySelectorAll('.library-album')].map(n=>({name:n.getAttribute('aria-label'),x:n.getBoundingClientRect().x,text:n.innerText}));return {plus:r('#btnCreatePlaylist'),list:r('.library-albums'),profile:r('#btnOpenSettings'),albums,overflow:document.documentElement.scrollWidth>innerWidth};});
 expect(m.overflow).toBe(false);expect(m.plus.x).toBeGreaterThanOrEqual(0);expect(m.plus.right).toBeLessThanOrEqual(m.list.x);expect(m.list.right).toBeLessThan(m.profile.x);expect(m.profile.right).toBeLessThanOrEqual(width);expect(m.albums[1].x).toBeGreaterThan(m.albums[2].x);expect(m.albums[0].name).toBe('Добавленные');expect(m.albums.slice(1).map(a=>a.name)).toEqual(Array.from({length:8},(_,i)=>'Playlist '+i));
 // Cover placeholders may carry a monogram, but never a full playlist caption.
 expect(await page.locator('.library-album').evaluateAll(nodes=>nodes.every(n=>n.children.length===1&&n.firstElementChild.classList.contains('item-thumb')))).toBe(true);
 await page.locator('#btnCreatePlaylist').click();const dialog=page.getByRole('dialog',{name:'Создать плейлист'});await expect(dialog).toBeVisible();await page.getByLabel('Название',{exact:true}).fill('New album');await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();await expect(page.locator('.library-album')).toHaveCount(10);
 await page.locator('#btnOpenSettings').hover();expect(await page.locator('#btnOpenSettings').evaluate(n=>getComputedStyle(n).backgroundColor)).toBe('rgba(0, 0, 0, 0)');await page.mouse.move(0,0);
 await page.screenshot({path:info.outputPath('header.png')});expect(errors).toEqual([]);
});
for(const width of [320,390,740])test(`Android retains its named library and filters at ${width}`,async({page},info)=>{
 await page.addInitScript(()=>Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Mobile'}));
 await ready(page,width);await expect(page.locator('.top-library')).toBeHidden();await expect(page.locator('.library-album')).toHaveCount(0);await expect(page.locator('.mobile-library-pills')).toHaveCount(0);
 await expect(page.locator('#mainTopbar')).toBeHidden();await expect(page.locator('#btnMobileProfile')).toBeVisible();await expect(page.locator('.mobile-library-title')).toHaveText('Моя медиатека');await expect(page.locator('.mobile-lib-name')).toHaveText(['Добавленные',...Array.from({length:8},(_,i)=>'Playlist '+i)]);
 await page.locator('.library-search-toggle').click();await page.getByRole('searchbox',{name:'Найти в медиатеке'}).fill('Playlist 3');await expect(page.locator('.mobile-lib-name')).toHaveText('Playlist 3');await page.getByRole('button',{name:'Закрыть поиск',exact:true}).click();
 await page.locator('#mobileNavCreate').click();await page.getByRole('button',{name:'Плейлист',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Создать плейлист'});await page.getByLabel('Название',{exact:true}).fill('Android playlist');await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();
 await page.locator('#mobileNavHome').click();await expect(page.locator('.mobile-lib-name')).toContainText(['Android playlist']);await page.screenshot({path:info.outputPath('android-library.png')});
 await page.locator('.mobile-lib-row').filter({hasText:'Добавленные'}).click();await expect(page.locator('.track-row')).toHaveCount(4);
 await page.reload();await page.waitForFunction(()=>window.playerApp?.albumArt);await page.locator('#mobileNavHome').click();await expect(page.locator('.mobile-lib-name')).toContainText(['Android playlist']);
});
test('settings open above full player, blur and block background, close restores the same screen',async({page},info)=>{
 await ready(page,390);await page.evaluate(()=>{const a=window.playerApp;a.player.currentTrack=a.library.getTracks()[0];a.ui.syncPlayerDisplay();document.querySelector('#mobileFullscreenPlayer').classList.add('active');a.ui.openSettings();});
 const dialog=page.getByRole('dialog',{name:'Настройки',exact:true});await expect(dialog).toBeVisible();
 await dialog.evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)));
 const state=await page.evaluate(()=>{const root=document.querySelector('.settings-overlay'),r=root.firstElementChild.getBoundingClientRect();return {view:window.playerApp.ui.currentView.type,inert:document.querySelector('#app').inert,blur:getComputedStyle(root).backdropFilter,top:r.y,bottom:r.bottom,hit:!!document.elementFromPoint(r.x+30,r.y+30).closest('.settings-dialog')};});
 expect(state.view).toBe('home');expect(state.inert).toBe(true);expect(state.blur).toBe('blur(18px)');expect(state.hit).toBe(true);expect(state.top).toBeLessThan(30);expect(state.bottom).toBeLessThanOrEqual(844);
 await page.screenshot({path:info.outputPath('settings.png')});await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);expect(await page.locator('#app').evaluate(n=>n.inert)).toBe(false);await expect(page.locator('#mobileFullscreenPlayer')).toHaveClass(/active/);
});
test('all palettes map to semantic colors and offer ten accent choices in both modes',async({page},info)=>{
 await ready(page);await page.locator('#btnOpenSettings').click();await expect(page.locator('.theme-choice')).toHaveCount(10);
 const results=await page.evaluate(async()=>{const {THEMES,applyTheme}=await import('/js/themes.js');return THEMES.map(theme=>{applyTheme(theme.id);const p=theme.tokens,style=getComputedStyle(document.documentElement),mapping={'--sp-black':'bg','--sp-dark-900':'panel','--sp-dark-800':'surface','--surface-control-hover':'hover','--surface-selected':'selection','--theme-border':'line','--sp-text-primary':'text','--sp-text-secondary':'muted','--sp-green':'accent','--sp-green-hover':'accent_hover','--sp-on-accent':'on_accent'};return {id:theme.id,ok:Object.entries(mapping).every(([css,key])=>style.getPropertyValue(css).trim()===p[key])};});});expect(results).toHaveLength(20);expect(results.every(r=>r.ok)).toBe(true);
 await page.locator('[data-theme-id="neutral-dark"]').click();await page.locator('[data-scheme="light"]').click();await expect(page.locator('html')).toHaveAttribute('data-theme','neutral-light');
 await expect(page.locator('[data-theme-id="sky-light"], [data-theme-id="rose-light"], [data-theme-id="orange-light"]')).toHaveCount(3);
 await page.evaluate(async()=>{(await import('/js/themes.js')).applyTheme('blue-dark');window.playerApp.ui.closeSettings();window.playerApp.ui.openSettings();});await page.locator('[data-scheme="light"]').click();await expect(page.locator('html')).toHaveAttribute('data-theme','blue-light');await page.locator('[data-theme-id="red-light"]').click();await page.locator('[data-scheme="dark"]').click();await expect(page.locator('html')).toHaveAttribute('data-theme','red-dark');await page.screenshot({path:info.outputPath('palettes.png')});
 await page.reload();await page.waitForFunction(()=>window.playerApp?.albumArt);await expect(page.locator('html')).toHaveAttribute('data-theme','red-dark');
});
test('custom avatar persists on restart and resets to the default icon',async({page})=>{
 await ready(page);await page.locator('#btnOpenSettings').click();
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5i8AAAAASUVORK5CYII=','base64');await page.locator('.profile-image-settings input').setInputFiles({name:'profile.png',mimeType:'image/png',buffer:png});await expect(page.locator('#btnOpenSettings .profile-avatar img')).toHaveAttribute('src',/^data:image\/png/);const src=await page.locator('#btnOpenSettings .profile-avatar img').getAttribute('src');
 await page.reload();await page.waitForFunction(()=>window.playerApp?.albumArt);await expect(page.locator('#btnOpenSettings .profile-avatar img')).toHaveAttribute('src',src);await page.locator('#btnOpenSettings').click();await page.locator('[data-avatar-reset]').click();await expect(page.locator('#btnOpenSettings .profile-avatar img')).toHaveCount(0);
});
test('shuffle and repeat use distinct colors in every palette, pointer clicks have no ring, full-volume glyph fits',async({page})=>{
 await ready(page);const styles=await page.evaluate(async()=>{const a=window.playerApp,{THEMES,applyTheme}=await import('/js/themes.js');for(const b of document.querySelectorAll('#btnShuffle,#btnRepeat'))b.style.transition='none';return THEMES.map(t=>{applyTheme(t.id);a.player.isShuffle=false;a.player.onShuffleChange(false);a.player.onRepeatChange('off');const inactive=getComputedStyle(document.querySelector('#btnShuffle')).color;a.player.onShuffleChange(true);a.player.onRepeatChange('all');return {inactive,active:getComputedStyle(document.querySelector('#btnShuffle')).color,repeat:getComputedStyle(document.querySelector('#btnRepeat')).color,dot:getComputedStyle(document.querySelector('#btnShuffle'),'::after').content};});});for(const s of styles){expect(s.active).not.toBe(s.inactive);expect(s.repeat).toBe(s.active);expect(s.dot).toBe('none');}
 await page.locator('#btnShuffle').click();expect(await page.locator('#btnShuffle').evaluate(n=>getComputedStyle(n).outlineStyle)).toBe('none');
 await page.evaluate(()=>window.playerApp.player.setVolume(1));const rects=await page.locator('#btnVolumeIcon').evaluate(n=>{const svg=n.querySelector('svg');return {box:n.getBoundingClientRect().toJSON(),svg:svg.getBoundingClientRect().toJSON(),view:svg.getAttribute('viewBox')};});expect(rects.view).toBe('0 0 24 24');expect(rects.svg.width).toBe(20);expect(rects.svg.right).toBeLessThan(rects.box.right);await page.locator('#volumeSliderContainer').click();expect(await page.locator('#volumeSliderContainer').evaluate(n=>getComputedStyle(n).outlineStyle)).toBe('none');
 await page.keyboard.press('Tab');expect(await page.locator('body').evaluate(n=>n.classList.contains('keyboard-focus'))).toBe(true);
});

test('desktop playlists and profile stay fixed while scrolling through playing tracks',async({page})=>{
 await ready(page,850);
 const file=title=>{
  const audio=Buffer.alloc(44+8000*30*2);
  audio.write('RIFF');audio.writeUInt32LE(audio.length-8,4);audio.write('WAVEfmt ',8);
  audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);
  audio.writeUInt32LE(8000,24);audio.writeUInt32LE(16000,28);audio.writeUInt16LE(2,32);
  audio.writeUInt16LE(16,34);audio.write('data',36);audio.writeUInt32LE(audio.length-44,40);
  return {name:'Fixture - '+title+'.wav',mimeType:'audio/wav',buffer:audio};
 };
 await page.locator('#hiddenAudioFilesPicker').setInputFiles([file('First'),file('Second')]);
 await page.waitForFunction(()=>window.playerApp.library.getTracks().filter(t=>t.artist==='Fixture').length===2);
 await page.locator('#sidebarList .library-album[aria-label="Добавленные"]').click();
 await page.evaluate(async()=>{
  const a=window.playerApp,list=a.library.getTracks().filter(t=>t.artist==='Fixture').sort((x,y)=>x.title.localeCompare(y.title));
  for(let i=0;i<36;i++)a.library.tracks.set('scroll-'+i,{id:'scroll-'+i,title:'Scroll '+i,artist:'Fixture filler',dateAdded:i});
  a.ui.refreshCurrentView();
  await a.player.playTrack(list[0],0,list,{type:'allTracks',title:'Добавленные'});
 });
 await expect(page.locator('#nowPlayingTitle')).toHaveText('First');
 const positions=()=>page.evaluate(()=>['#btnCreatePlaylist','#sidebarList','#btnOpenSettings'].map(s=>{
  const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();return [x,y,width,height];
 }));
 const before=await positions();
 const scroller=page.locator('#mainScrollContainer');
 await scroller.evaluate(el=>el.scrollTop=el.scrollHeight);
 await expect.poll(()=>page.locator('.view-header').evaluate(hero=>hero.getBoundingClientRect().bottom<document.querySelector('#mainScrollContainer').getBoundingClientRect().top)).toBe(true);
 await page.locator('#btnNext').click();
 await expect(page.locator('#nowPlayingTitle')).toHaveText('Second');
 await expect(page.locator('#btnOpenSettings')).toBeVisible();
 expect(await positions()).toEqual(before);
 await page.locator('#btnOpenSettings').click();
 await expect(page.getByRole('dialog',{name:'Настройки',exact:true})).toBeVisible();
});

test('Android shows every navigation button before the library initializes',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 let resume;const blocked=new Promise(resolve=>{resume=resolve;});
 await page.route('**/js/app.js',async route=>{await blocked;await route.continue();});
 await page.goto('/',{waitUntil:'commit'});
 try{
  const buttons=page.locator('#mobileNavBar > button');
  await expect(buttons).toHaveText(['Главная','Поиск','Создать','Профиль']);
  for(const button of await buttons.all())await expect(button).toBeVisible();
  const avatar=page.locator('#btnMobileProfile .profile-avatar');
  await expect(avatar).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await expect(avatar.locator('svg')).toBeVisible();
 }finally{resume();}
 await page.waitForFunction(()=>window.playerApp?.albumArt);
});
