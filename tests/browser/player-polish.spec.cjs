const {test,expect}=require('@playwright/test');

test('wheel changes volume only over playback controls, by one percentage point',async({page})=>{
  await page.goto('/');
  await page.waitForFunction(()=>window.playerApp?.ui.interfaceRefresh);
  const volume=()=>page.evaluate(()=>playerApp.ui.player.volume);
  const set=value=>page.evaluate(v=>playerApp.ui.player.setVolume(v),value);
  await set(.5);
  await page.keyboard.press('Control+ArrowUp');
  await expect.poll(volume).toBe(.55);
  await page.keyboard.press('Control+ArrowDown');
  await expect.poll(volume).toBe(.5);
  await page.locator('#volumeSliderContainer').hover();
  await page.mouse.wheel(0,-120);
  await expect.poll(volume).toBe(.51);
  await page.mouse.wheel(0,240);
  await expect.poll(volume).toBe(.5);
  const spin=(selector,deltaY,ctrlKey=false)=>page.locator(selector).first().evaluate((el,opts)=>
    el.dispatchEvent(new WheelEvent('wheel',{...opts,bubbles:true,cancelable:true})),{deltaY,ctrlKey});
  expect(await spin('#mainScrollContainer',100)).toBe(true);
  expect(await spin('.bottom-player',100,true)).toBe(true);
  expect(await volume()).toBe(.5);
  for(const [limit,delta] of [[1,-1],[0,1]]){
    await set(limit);
    expect(await spin('.bottom-player',delta)).toBe(false);
    expect(await volume()).toBe(limit);
  }
});

for(const phone of [false,true])test('fixed Wi-Fi sync and compact settings footer on '+(phone?'phone':'PC'),async({page})=>{
  if(phone)await page.setViewportSize({width:390,height:844});
  await page.goto('/');
  await page.waitForFunction(()=>window.playerApp?.ui.interfaceRefresh);
  const options=await page.evaluate(async phone=>{
    localStorage.setItem('playerium_visual_wifi',JSON.stringify({auto:false,mode:'selected',history:false,appearance:false,covers:false}));
    const {WifiSync}=await import('/js/wifi-sync.js');
    const wifi=playerApp.wifi=new WifiSync(playerApp,async()=>[],phone);
    await wifi.init();
    playerApp.ui.openSettings();
    return wifi.options;
  },phone);
  expect(options).toMatchObject({auto:true,mode:'both',history:true,appearance:true,covers:true,playlists:true,resume:true});
  await expect(page.locator('.wifi-settings')).toBeVisible();
  await expect(page.locator('.wifi-settings select,.wifi-settings input[type=checkbox],.shortcuts-grid')).toHaveCount(0);
  await expect(page.locator('.settings-navigation')).not.toContainText(/Обновления|Горячие клавиши/);
  await expect(page.locator('.wifi-settings')).not.toContainText(/Передать удаления|Без уведомлений о передаче/);
  const button=page.locator('.settings-content > .settings-version:last-child #btnCheckUpdatesManual');
  await expect(button).toHaveAccessibleName('Проверить обновления');
  await expect(button).toHaveText('');
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport({ratio:1});
});
