import {readPreference} from './visual-features.js';

export function renderWifi(parent){
 const sync=window.playerApp?.wifi;if(!sync?.ready)return;
 const section=document.createElement('section');
 section.className='wifi-settings settings-section';
 section.innerHTML='<h2 class="settings-section-title">Синхронизация по Wi-Fi</h2><div class="settings-card"></div>';
 parent.append(section);
 const card=section.lastChild;
 function row(label,control){
  const line=document.createElement('div');line.className='settings-row';
  const span=document.createElement('span');span.className='settings-label';span.textContent=label;
  line.append(span);if(control){control.setAttribute('aria-label',label);line.append(control);}
  card.append(line);return line;
 }
 const status=document.createElement('div');status.setAttribute('role','status');
 function button(label,fn,primary=false){
  const b=document.createElement('button');b.type='button';b.className=primary?'settings-btn-primary':'settings-btn-secondary';b.textContent=label;
  b.onclick=async()=>{try{status.textContent='';await fn();}catch(e){status.textContent=e.message;}};return b;
 }
 const devices=document.createElement('div'),code=document.createElement('div');
 let generation=0,previous='';
 const refresh=async()=>{
  const request=++generation;
  const peers=await sync.call('status');
  if(request!==generation)return;
  const snapshot=JSON.stringify(peers);
  if(snapshot===previous)return;
  previous=snapshot;devices.replaceChildren();
  if(!peers.length)devices.textContent='Нет сопряжённых устройств';
  for(const p of peers){
   const line=row((sync.phone?'Компьютер':'Телефон')+(p.online?' · В сети':' · Не в сети'),button('Забыть',async()=>{
    if(!confirm('Удалить сопряжение? Для повторного подключения понадобится QR-код.'))return;
    await sync.call('forget',{id:p.id});await refresh();
   }));
   devices.append(line);
  }
  if(code.dataset.count&&peers.length>Number(code.dataset.count))code.replaceChildren();
 };
 card.append(devices);
 row(sync.phone?'Подключить компьютер':'Подключить телефон',button(sync.phone?'Сканировать QR-код':'Показать QR-код',async()=>{
  if(sync.phone){await sync.call('scan');await refresh();sync.tick();return;}
  code.dataset.count=(await sync.call('status')).length;
  const qr=await sync.call('qr');const img=new Image();img.src=qr.image;img.alt='QR-код для сопряжения';
  const caption=document.createElement('p');caption.textContent='Откройте настройки Wi-Fi в Playerium на телефоне. Код действует 3 минуты. Адрес ПК — '+qr.ips.join(', ');
  code.replaceChildren(img,caption);
  setTimeout(()=>{if(code.contains(img))code.replaceChildren();},180000);
 },true));
 card.append(code,status);
 if(sync.phone)row('Если адрес ПК изменился',button('Указать IP',async()=>{
  const host=prompt('Локальный IPv4 компьютера');if(host)await sync.call('address',{host,state:await sync.snapshot()});
 }));
 const o=sync.options;
 function toggle(key,label){
  const c=document.createElement('input');c.type='checkbox';c.checked=o[key];c.onchange=()=>sync.set({[key]:c.checked});row(label,c);
 }
 toggle('auto','Автоматически при подключении');
 const select=document.createElement('select');
 for(const [key,label] of [['both','В обе стороны'],['pc','ПК → Android'],['phone','Android → ПК'],['selected','Выбранные плейлисты']])select.add(new Option(label,key));
 select.value=o.mode;row('Режим',select);
 const lists=document.createElement('div');card.append(lists);
 function choices(){
  lists.replaceChildren();if(select.value!=='selected')return;
  for(const p of sync.lib.getPlaylists()){
   const c=document.createElement('input');c.type='checkbox';c.checked=o.selected.includes(p.id);
   c.onchange=()=>sync.set({selected:c.checked?[...o.selected,p.id]:o.selected.filter(id=>id!==p.id)});
   lists.append(row(p.name,c));
  }
 }
 select.onchange=()=>{sync.set({mode:select.value});choices();};choices();
 for(const entry of [['playlists','Плейлисты и порядок треков'],['covers','Обложки'],['history','История прослушивания'],['resume','Позиция воспроизведения'],['appearance','Тема и оформление']])toggle(...entry);
 row('Без уведомлений о передаче',button('Синхронизировать',()=>sync.tick(true)));
 row('Удаления остаются на устройстве',button('Передать удаления',async()=>{
  const hashes=Object.keys(sync.db.hidden);if(!hashes.length){status.textContent='Нет локальных удалений';return;}
  if(confirm('Предложить другим устройствам убрать треков из медиатеки — '+hashes.length+'?')){Object.assign(sync.db.deleted,sync.db.hidden);await sync.save();sync.tick(true);}
 }));
 for(const [hash,id] of Object.entries(sync.db.pending||{})){
  const track=sync.lib.getTrackById(id);if(!track)continue;
  const line=row(track.title,button('Рассмотреть удаление',async()=>{
   if(confirm('Убрать «'+track.title+'» из медиатеки? Аудиофайл останется на диске.'))await sync.lib.removeTrack(id);
   else (sync.db.ignored??={})[hash]=true;
   delete sync.db.pending[hash];await sync.save();line.remove();
  }));
 }
 const history=document.createElement('details');history.innerHTML='<summary>Недавно прослушанные</summary>';
 for(const item of readPreference('listens',[]).slice(0,50)){
  const track=sync.lib.getTrackById(item.id);if(track)history.append(button(track.artist+' — '+track.title,()=>sync.app.player.playTrack(track,0,[track])));
 }
 card.append(history);
 refresh().catch(e=>status.textContent=e.message);
 const timer=setInterval(()=>{if(!section.isConnected)clearInterval(timer);else refresh().catch(()=>{});},2000);
}
