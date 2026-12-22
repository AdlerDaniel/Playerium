const sourceName = 'Звуки большого города на рассвете';
const targetName = 'Ночная поездка по очень длинному маршруту вдоль берега';
const newName = 'Дальние берега и северный ветер';

async function seedTransfer(page) {
  await page.waitForFunction(()=>window.playerApp?.albumArt);
  await page.evaluate(async ({sourceName,targetName})=>{
    const a=window.playerApp,{library,player,ui}=a;
    a.albumArt.stop();
    localStorage.setItem('playerium_auto_update_check','false');
    const titles=['Город и море','Слишком длинное название первой песни в ночной поездке','Последний поезд','Свет из окна','Вечерние улицы','Северный ветер','Дорога к морю','Высокие облака'];
    const ids=[];
    for (const [i,title] of titles.entries()){
      const id='transfer-'+i;
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=120;
      const ctx=canvas.getContext('2d'),h=24+i*40;
      ctx.fillStyle=`hsl(${h} 45% 28%)`;
      ctx.fillRect(0,0,120,120);
      ctx.fillStyle=`hsl(${h+20} 54% 63%)`;
      ctx.beginPath();ctx.arc(73,44,21,0,2*Math.PI);ctx.fill();
      ctx.fillStyle=`hsl(${h} 35% 13%)`;
      ctx.beginPath();ctx.moveTo(0,108);ctx.lineTo(39,58+i%4*4);ctx.lineTo(113,111);ctx.lineTo(120,98);ctx.lineTo(120,120);ctx.lineTo(0,120);ctx.fill();
      const pictureBlob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp'));
      const track={id,title,artist:i%2?'Оркестр медленных дорог':'Северный берег',duration:234+i*6,dateAdded:Date.UTC(2026,8,i+1),pictureBlob};
      track.pictureUrl=library.coverURL(id,pictureBlob);
      library.tracks.set(id,track);
      await library.putInStore('tracks',track);
      ids.push(id);
    }
    const source=await library.createPlaylist(sourceName),target=await library.createPlaylist(targetName);
    await library.changePlaylist(source.id,p=>({...p,trackIds:ids.slice(0,6),manualOrder:true}));
    await library.changePlaylist(target.id,p=>({...p,trackIds:[ids[2]],manualOrder:true}));
    for (const label of ['Морские карты','Последние письма','Пригородные станции','Тёплый вечер','Медленный понедельник','Маяки']) {
      const p=await library.createPlaylist(label);
      await library.addTrackToPlaylist(p.id,ids[(label.length%6)+1]);
    }
    window.transferFixture={source:source.id,target:target.id};
    player.currentTrack=library.getTrackById(ids[1]);player.queue=library.getTracks().slice(0,3);player.queueIndex=1;
    ui.syncPlayerDisplay();
    ui.navigateTo({type:'playlist',id:source.id,title:source.name});
  },{sourceName,targetName});
  await page.locator('.track-row[data-track-id="transfer-0"]').waitFor({state:'attached'});
}

module.exports = {sourceName,targetName,newName,seedTransfer};
