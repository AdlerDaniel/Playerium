const {test,expect} = require('@playwright/test');
const path = require('node:path');

const {sourceName,targetName,newName,seedTransfer}=require('../fixtures/playlist-transfer.cjs');
const artifacts = process.env.PLAYERIUM_TRANSFER_SHOTS;
const selected = page => page.locator('.track-selection-bar');
const picker = page => page.locator('.playlist-transfer-panel');
const row = (page,index) => page.locator(`.track-row[data-track-id="transfer-${index}"]`);
const status = page => page.locator('#toastContainer');

async function visit(page, width, height) {
  await page.setViewportSize({width,height});
  await page.route('https://**', route=>route.abort());
  await page.goto('/');
  await seedTransfer(page);
}
async function shot(page, name) {
  if (artifacts) await page.screenshot({path:path.join(artifacts,name+'.png'),animations:'disabled'});
}
async function back(page) {
  expect(await page.evaluate(()=>window.playerApp.ui.handleBack())).toBe(true);
}
async function records(page) {
  return page.evaluate(()=>{
    const {library,player}=window.playerApp,{source,target}=window.transferFixture;
    return {source:library.getPlaylistById(source).trackIds,target:library.getPlaylistById(target).trackIds,
      tracks:library.getTracks().map(t=>t.id),playing:player.currentTrack?.id,queue:player.queue.map(t=>t.id)};
  });
}
async function openDestination(page, label) {
  await selected(page).getByRole('button',{name:'В плейлист',exact:true}).click();
  await page.locator('button:not([inert] *)').getByText(label,{exact:true}).click();
  await expect(picker(page)).toBeVisible();
}

test('Windows group menu, copy, existing move, undo and restart',async({page})=>{
  await visit(page,960,760);
  const original=await records(page);
  const thumbBefore=await row(page,0).locator('.track-mini-thumb').boundingBox();
  await row(page,0).locator('.track-name').click({modifiers:['Control']});
  expect(await row(page,0).locator('.track-mini-thumb').boundingBox()).toEqual(thumbBefore);
  await row(page,2).locator('.track-name').click({modifiers:['Control']});
  await row(page,4).locator('.track-name').click({modifiers:['Shift']});
  await expect(selected(page).getByRole('status')).toHaveText('Выбрано: 4');
  await row(page,2).locator('.track-name').click({button:'right'});
  const group=page.getByRole('menu',{name:'Выбрано: 4'});
  await group.getByRole('menuitem',{name:'Копировать в плейлист'}).click();
  const dialog=picker(page);
  await expect(dialog.getByRole('button',{name:/Звуки большого города/})).toBeDisabled();
  await dialog.getByRole('searchbox').fill('длинному маршруту');
  await expect(dialog.getByText('Уже в плейлисте · 1 из 4')).toBeVisible();
  await dialog.getByRole('button',{name:/Ночная поездка/}).click();
  await dialog.getByRole('button',{name:'Копировать',exact:true}).click();
  await expect(status(page)).toContainText('Добавлено: 3 трека');
  const afterCopy=await records(page);
  expect(afterCopy.source).toEqual(original.source);
  expect(afterCopy.target).toEqual(['transfer-2','transfer-0','transfer-3','transfer-4']);

  await row(page,1).locator('.track-menu-btn').focus();
  await row(page,1).locator('.track-menu-btn').press('Enter');
  await page.getByRole('menuitem',{name:'Выбрать треки'}).click();
  await expect(selected(page).getByRole('status')).toHaveText('Выбрано: 1');
  await openDestination(page,'Перенести в плейлист');
  await dialog.getByRole('button',{name:/Ночная поездка/}).click();
  await dialog.getByRole('button',{name:'Перенести',exact:true}).click();
  await expect(row(page,1)).toHaveCount(0);
  await expect(status(page)).toContainText('Перенесено: 1 трек');
  await page.evaluate(()=>window.playerApp.library.addTrackToPlaylist(window.transferFixture.target,'transfer-7'));
  await status(page).getByRole('button',{name:'Отменить'}).click();
  await expect(row(page,1)).toBeVisible();
  const afterUndo=await records(page);
  expect(afterUndo.source).toEqual(original.source);
  expect(afterUndo.target).toEqual([...afterCopy.target,'transfer-7']);
  expect(afterUndo.tracks).toEqual(original.tracks);
  expect(afterUndo.queue).toEqual(original.queue);
  expect(afterUndo.playing).toEqual(original.playing);
  const fixture=await page.evaluate(()=>window.transferFixture);
  await page.reload();
  await page.waitForFunction(()=>window.playerApp?.albumArt);
  expect(await page.evaluate(id=>window.playerApp.library.getPlaylistById(id).trackIds,fixture.target)).toEqual(afterUndo.target);
});

for (const width of [320,390]) test(`Android layout at ${width}: touch selection, Back and inline creation`,async({browser})=>{
  const context=await browser.newContext({viewport:{width,height:width===320?640:844},isMobile:true,hasTouch:true,locale:'ru-RU',reducedMotion:'reduce'});
  const page=await context.newPage();
  try{
    await page.route('https://**',route=>route.abort());
    await page.goto('http://127.0.0.1:8080');
    await seedTransfer(page);
    const before=await records(page);
    const thumbX=(await row(page,0).locator('.track-mini-thumb').boundingBox()).x;
    await row(page,0).locator('.track-menu-btn').tap();
    await page.getByRole('button',{name:'Выбрать треки',exact:true}).tap();
    await row(page,2).locator('.track-name').tap();
    await expect(selected(page).getByRole('status')).toHaveText('Выбрано: 2');
    expect((await row(page,0).locator('.track-mini-thumb').boundingBox()).x).toBe(thumbX);
    await expect(selected(page)).toBeInViewport();
    await shot(page,`android-${width}-selection`);
    await openDestination(page,'Перенести в плейлист');
    await shot(page,`android-${width}-destination`);
    const dialog=picker(page);
    await dialog.getByRole('button',{name:'Новый плейлист',exact:true}).tap();
    await dialog.getByRole('textbox',{name:'Название плейлиста'}).fill('Пробный пустой плейлист');
    await back(page);
    await expect(dialog.getByRole('searchbox')).toBeVisible();
    await back(page);
    await expect(selected(page).getByRole('status')).toHaveText('Выбрано: 2');
    await expect(selected(page).getByRole('button',{name:'В плейлист',exact:true})).toBeFocused();
    expect(await page.evaluate(()=>window.playerApp.library.getPlaylists().some(p=>p.name==='Пробный пустой плейлист'))).toBe(false);
    await openDestination(page,'Перенести в плейлист');
    await dialog.getByRole('button',{name:'Новый плейлист',exact:true}).tap();
    await dialog.getByRole('textbox',{name:'Название плейлиста'}).fill(newName);
    // The test shortens the viewport to the visible area above an Android IME.
    await page.setViewportSize({width,height:320});
    const confirm=dialog.getByRole('button',{name:'Создать и перенести',exact:true});
    await expect(confirm).toBeInViewport();
    await shot(page,`android-${width}-creation-ime`);
    await confirm.tap();
    await expect(row(page,0)).toHaveCount(0);
    await expect(row(page,2)).toHaveCount(0);
    expect(await page.evaluate(name=>window.playerApp.library.getPlaylists().find(p=>p.name===name).trackIds,newName)).toEqual(['transfer-0','transfer-2']);
    await page.setViewportSize({width,height:width===320?640:844});
    await status(page).getByRole('button',{name:'Отменить'}).tap();
    await expect(row(page,0)).toBeVisible();
    await expect(row(page,2)).toBeVisible();
    expect(await records(page)).toEqual(before);
  }finally{await context.close();}
});

test('Added supports selection without replacing native select-all in search fields',async({page})=>{
  await visit(page,1280,790);
  await page.evaluate(()=>window.playerApp.ui.navigateTo({type:'allTracks',title:'Добавленные'}));
  const search=page.locator('#mainSearchInput');
  await search.focus();
  await search.press('Control+a');
  await expect(selected(page)).toBeHidden();
  // Focusing the global field opens Search. Return to Added before selecting rows.
  await page.evaluate(()=>window.playerApp.ui.navigateTo({type:'allTracks',title:'Добавленные'}));
  await row(page,2).focus();
  await page.keyboard.press('Control+a');
  await expect(selected(page).getByRole('status')).toHaveText('Выбрано: 8');
  await page.keyboard.press('Escape');
  await expect(selected(page)).toBeHidden();
  await page.getByRole('button',{name:'Действия с коллекцией'}).click();
  await page.getByRole('menuitem',{name:'Выбрать треки'}).click();
  await expect(selected(page).getByRole('status')).toHaveText('Выбрано: 0');
  await row(page,2).locator('.track-name').click();
  await selected(page).getByRole('button',{name:'В плейлист',exact:true}).click();
  await expect(picker(page)).toContainText('останется в медиатеке');
  await picker(page).getByRole('button',{name:/Ночная поездка/}).click();
  await picker(page).getByRole('button',{name:'Добавить',exact:true}).click();
  await expect(status(page)).toContainText('Уже в плейлисте');
  await expect(page.locator('.track-row')).toHaveCount(8);
});
