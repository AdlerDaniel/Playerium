const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const {seedTransfer,newName} = require('../fixtures/playlist-transfer.cjs');

const root = path.resolve(__dirname,'../..');
const work = path.join(root,'dist');
const shots = process.env.PLAYERIUM_TRANSFER_SHOTS;
const installed = process.argv.includes('--installed');
const packaged = process.argv.includes('--packaged');
const binary = installed ? 'C:/Program1/Player/Playerium/Playerium.exe' : packaged ?
  path.join(work,'local-1767/win-unpacked/Playerium.exe') : path.join(root,'node_modules/electron/dist/electron.exe');

async function screenshot(app,page,name,scale) {
  if (!shots) return;
  const png = await app.evaluate(async ({BrowserWindow,desktopCapturer},factor)=>{
    const window=BrowserWindow.getAllWindows()[0];
    const bounds=window.getBounds();
    const sources=await desktopCapturer.getSources({
      types:['window'],thumbnailSize:{width:Math.round(bounds.width*factor),height:Math.round(bounds.height*factor)}
    });
    return sources.find(source=>source.id===window.getMediaSourceId())?.thumbnail.toPNG().toString('base64');
  },scale);
  const file=path.join(shots,name+'.png');
  if(png) await fs.writeFile(file,Buffer.from(png,'base64'));
  else await page.screenshot({path:file,animations:'disabled'});
}

async function verify(scale) {
  const profile=await fs.mkdtemp(path.join(work,'transfer-test-profile-'));
  let app;
  try {
    app=await electron.launch({
      executablePath:binary,
      args:[...(installed||packaged?[]:[root]),'--user-data-dir='+profile,'--force-device-scale-factor='+scale,'--no-sandbox'],
      timeout:45000
    });
    const page=await app.firstWindow();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('https://**',route=>route.abort());
    await seedTransfer(page);
    const row=index=>page.locator(`.track-row[data-track-id="transfer-${index}"]`);
    const toolbar=page.locator('.track-selection-bar');
    const dialog=page.locator('.playlist-transfer-panel');
    const states=()=>page.evaluate(()=>{
      const {library,player}=window.playerApp,{source,target}=window.transferFixture;
      return {source:library.getPlaylistById(source).trackIds,target:library.getPlaylistById(target).trackIds,
        queue:player.queue.map(track=>track.id),playing:player.currentTrack?.id};
    });
    const initial=await states();

    for (const width of [960,1280]) {
      await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setBounds({x:48,y:48,width:w,height:760}),width);
      await page.waitForFunction(w=>Math.abs(innerWidth-w)<=2,width);
      const label='windows-'+width+(scale===1.25?'-125pct':'');
      await row(0).locator('.track-name').click({modifiers:['Control']});
      await row(2).locator('.track-name').click({modifiers:['Control']});
      assert.equal(await toolbar.locator('.selection-count').textContent(),'Выбрано: 2');
      assert.equal(await page.evaluate(()=>devicePixelRatio),scale);
      await screenshot(app,page,label+'-selection',scale);
      await row(2).locator('.track-name').click({button:'right'});
      const menu=page.getByRole('menu',{name:'Выбрано: 2'});
      await menu.getByRole('menuitem',{name:'Перенести в плейлист'}).click();
      await dialog.getByRole('searchbox').waitFor();
      const box=await dialog.boundingBox();
      assert.ok(box.width<=440&&box.x>=0&&box.x+box.width<=width);
      await screenshot(app,page,label+'-destination',scale);
      await dialog.getByRole('button',{name:'Новый плейлист',exact:true}).click();
      await dialog.getByRole('textbox',{name:'Название плейлиста'}).fill(newName);
      await screenshot(app,page,label+'-creation',scale);
      await page.keyboard.press('Escape');
      await dialog.getByRole('searchbox').waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'detached'});
      assert.equal(await toolbar.locator('.selection-count').textContent(),'Выбрано: 2');
      await page.keyboard.press('Escape');
      await toolbar.waitFor({state:'hidden'});
    }

    await page.evaluate(async()=>{const {applyTheme}=await import('./js/themes.js');applyTheme('violet-light',false);});
    await row(0).locator('.track-name').click({modifiers:['Control']});
    await row(2).locator('.track-name').click({modifiers:['Shift']});
    assert.equal(await toolbar.locator('.selection-count').textContent(),'Выбрано: 3');
    await toolbar.getByRole('button',{name:'В плейлист',exact:true}).click();
    await page.getByRole('menuitem',{name:'Копировать в плейлист'}).click();
    await dialog.getByRole('button',{name:/Ночная поездка/}).click();
    await screenshot(app,page,'windows-light'+(scale===1.25?'-125pct':'')+'-destination',scale);
    await dialog.getByRole('button',{name:'Копировать',exact:true}).click();
    await dialog.waitFor({state:'detached'});
    assert.deepEqual((await states()).source,initial.source);
    const copied=await states();
    assert.deepEqual(copied.target,['transfer-2','transfer-0','transfer-1']);
    await row(3).locator('.track-name').click({modifiers:['Control']});
    await toolbar.getByRole('button',{name:'В плейлист',exact:true}).click();
    await page.getByRole('menuitem',{name:'Перенести в плейлист'}).click();
    await dialog.getByRole('button',{name:'Новый плейлист',exact:true}).click();
    await dialog.getByRole('textbox',{name:'Название плейлиста'}).fill(newName);
    await dialog.getByRole('button',{name:'Создать и перенести',exact:true}).click();
    await row(3).waitFor({state:'detached'});
    await page.locator('#toastContainer').getByRole('button',{name:'Отменить'}).click();
    await row(3).waitFor({state:'visible'});
    assert.deepEqual(await states(),copied);
    assert.equal(await page.evaluate(name=>window.playerApp.library.getPlaylists().some(p=>p.name===name),newName),false);
    const id=await page.evaluate(()=>window.transferFixture.target);
    await page.reload();
    await page.waitForFunction(()=>window.playerApp?.albumArt);
    assert.deepEqual(await page.evaluate(id=>window.playerApp.library.getPlaylistById(id).trackIds,id),copied.target);
    assert.deepEqual(errors,[]);
    console.log(`Electron ${scale*100}%: 960/1280, menu, Escape, copy, create, move, undo and restart verified`);
  } finally {
    if(app) await app.close();
    await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

(async()=>{
  if(shots) await fs.mkdir(shots,{recursive:true});
  for(const scale of [1,1.25])await verify(scale);
})().catch(error=>{console.error(error);process.exitCode=1;});
