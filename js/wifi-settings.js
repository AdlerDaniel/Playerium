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
 const syncInfo=document.createElement('p');syncInfo.className='settings-hint';syncInfo.setAttribute('aria-live','polite');
 const formatSyncTime=at=>new Date(at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
 const skippedDetails=document.createElement('details');skippedDetails.className='wifi-skipped';skippedDetails.hidden=true;
 const skippedSummary=document.createElement('summary');
 const skippedActions=document.createElement('div');skippedActions.className='wifi-skipped-actions';
 const skippedList=document.createElement('div');skippedList.className='wifi-skipped-list';
 skippedDetails.append(skippedSummary,skippedActions,skippedList);
 let previousSkipped='';
 const formatSize=bytes=>bytes>0?`${(bytes/1048576).toFixed(1).replace('.',',')} МБ`:'';
 const trackLabel=item=>{
  const pair=[item.artist,item.title].filter(Boolean).join(' — ');
  return pair||item.fileName||item.hash?.slice(0,8)||'Трек';
 };
 const updateSyncInfo=()=>{
  if(sync.transferring)syncInfo.textContent='Синхронизация выполняется…';
  else if(sync.lastError)syncInfo.textContent='Ошибка синхронизации: '+(sync.lastError.message||String(sync.lastError));
  else if(sync.lastSyncAt)syncInfo.textContent='Последняя синхронизация: '+formatSyncTime(sync.lastSyncAt);
  else syncInfo.textContent='';
  const items=sync.getSkipped?.()||[];
  const sig=JSON.stringify(items);
  if(sig===previousSkipped)return;
  previousSkipped=sig;
  skippedDetails.hidden=!items.length;
  if(!items.length){skippedList.replaceChildren();skippedActions.replaceChildren();return;}
  skippedSummary.textContent=`Пропущено: ${items.length}`;
  const hiddenCount=items.filter(x=>x.kind==='hidden').length;
  const retryable=items.some(x=>x.kind==='error'||x.kind==='pending');
  skippedActions.replaceChildren();
  if(hiddenCount>1)skippedActions.append(button(`Вернуть все скрытые (${hiddenCount})`,async()=>{
   status.textContent='Возвращаем треки…';
   await sync.restoreHidden();
   previousSkipped='';updateSyncInfo();
   status.textContent='Готово';
  },true));
  if(retryable)skippedActions.append(button('Повторить загрузку',async()=>{
   status.textContent='Повторная попытка…';
   await sync.retrySkipped();
   previousSkipped='';updateSyncInfo();
   status.textContent=sync.lastError?'Ошибка: '+sync.lastError.message:'Готово';
  }));
  skippedList.replaceChildren();
  for(const item of items){
   const rowEl=document.createElement('div');rowEl.className='wifi-skipped-item';
   const copy=document.createElement('div');copy.className='wifi-skipped-copy';
   const title=document.createElement('strong');title.textContent=trackLabel(item);
   const meta=document.createElement('span');
   meta.textContent=[item.reason,formatSize(item.size)].filter(Boolean).join(' · ');
   copy.append(title,meta);
   rowEl.append(copy);
   if(item.kind==='hidden'&&item.hash){
    const btn=button('Вернуть',async()=>{
     btn.disabled=true;
     status.textContent='Возвращаем трек…';
     await sync.restoreHidden(item.hash);
     previousSkipped='';updateSyncInfo();
     status.textContent='Готово';
    });
    btn.setAttribute('aria-label',`Вернуть ${trackLabel(item)}`);
    rowEl.append(btn);
   }
   skippedList.append(rowEl);
  }
 };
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
  updateSyncInfo();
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
  updateSyncInfo();
  if(code.dataset.count&&peers.length>Number(code.dataset.count))code.replaceChildren();
 };
 card.append(devices,syncInfo,skippedDetails);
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
