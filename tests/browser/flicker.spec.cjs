const {test,expect}=require('@playwright/test');

for (const width of [390,1280]) {
  test('search remains mounted during typing, partial results and app resume '+width,async({page})=>{
    await page.setViewportSize({width,height:820});
    await page.goto('/');
    await page.waitForFunction(()=>window.playerApp?.ui.interfaceRefresh);
    await page.evaluate(()=>{
      const {music,ui}=window.playerApp;
      music.schedule=(q,receive)=>{window.receive=receive;window.calls=(window.calls||0)+1;};
      ui.navigateTo({type:'search',query:'one'});
    });
    const tabs=page.locator('.search-filter-tabs');
    await expect(tabs).toBeVisible();
    const before=await tabs.elementHandle();
    const input=page.locator(width<768?'.mobile-search-input':'#mainSearchInput');
    await input.fill('two');
    await page.waitForFunction(()=>window.calls===2);
    expect(await before.evaluate(el=>el.isConnected)).toBe(true);
    await input.press('Enter');
    const stable=await page.evaluate(()=>{
      const song={id:'song_abc',catalog:true,title:'two',artist:'Example',duration:120};
      window.receive([song],true,null);
      const row=document.querySelector('#searchResults .track-row');
      const button=row.querySelector('.track-menu-btn');
      button.focus();
      window.receive([{...song,sources:[{url:'example'}]}],true,null,[{name:'Another'}]);
      window.receive([song],false,null,[{name:'Another'}]);
      document.dispatchEvent(new Event('visibilitychange'));
      window.playerApp.ui.refreshCurrentView({background:true});
      const kept=row.isConnected&&button===document.activeElement;
      window.playerApp.library.tracks.set('local',{...song,id:'local',catalog:false,downloadId:song.id});
      window.playerApp.ui.searchSession.saved();
      window.receive([song],false,null);
      return [kept,!!document.querySelector('#searchResults [data-track-id="local"]'),window.calls];
    });
    expect(stable).toEqual([true,true,2]);
  });
}

test('mobile colour layers move independently and honour reduced motion',async({page})=>{
  await page.setViewportSize({width:390,height:812});
  await page.goto('/');
  await page.waitForFunction(()=>window.playerApp?.ui.interfaceRefresh);
  await page.evaluate(()=>{
    const player=window.playerApp.player;
    const t={id:'sample',title:'Song',artist:'Test'};
    const c=document.createElement('canvas');t.pictureUrl=c.toDataURL();
    player.currentTrack=t;player.queue=[t];player.onTrackChange(t);
    document.querySelector('#mobileFullscreenPlayer').classList.add('active');
  });
  const layer=page.locator('.mobile-fs-backdrop .cover-wash');
  await expect(layer).toHaveCSS('animation-name','phone-cover-wave');
  await expect(page.locator('.mobile-fs-backdrop img')).toHaveCSS('animation-name','phone-cover-drift');
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(layer).toBeHidden();
  await expect(page.locator('.mobile-fs-backdrop img')).toHaveCSS('animation-name','none');
});
