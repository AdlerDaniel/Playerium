import {LyricsPlayer} from './lyrics-player.js';
import {trackRange} from './track-edits.js';
import {recordListening} from './wifi-sync.js';
import {enabled,VISUAL_FEATURES,readPreference,writePreference} from './visual-features.js';
import {mountCover} from './artwork.js';
import {icons} from './design-icons.js';
import {playRow} from './playback-controls.js';
import {showSurfaceMenu} from './surface-menu.js';
import {Waveform} from './waveform.js';

const sectionNames={continue:'Продолжить слушать',recent:'Недавно добавленные',playlists:'Ваши плейлисты'};
const defaultSections=Object.keys(sectionNames);
function button(label,action,icon=''){const b=document.createElement('button');b.type='button';b.setAttribute('aria-label',label);b.title=label;b.innerHTML=icon; if(!icon)b.textContent=label;b.onclick=action;return b;}
export function highlightText(host,query){if(!host||!query)return;const text=host.textContent,tokens=query.trim().split(/\s+/).filter(Boolean);if(!tokens.length)return;const lower=text.toLocaleLowerCase(),ranges=[];for(const word of tokens){let at=lower.indexOf(word.toLocaleLowerCase());while(at>=0){ranges.push([at,at+word.length]);at=lower.indexOf(word.toLocaleLowerCase(),at+word.length);}}
 ranges.sort((a,b)=>a[0]-b[0]);const merged=[];for(const range of ranges){const last=merged.at(-1);if(last&&range[0]<=last[1])last[1]=Math.max(last[1],range[1]);else merged.push(range);}if(!merged.length)return;host.replaceChildren();let end=0;for(const [a,b] of merged){host.append(document.createTextNode(text.slice(end,a)));const mark=document.createElement('mark');mark.textContent=text.slice(a,b);host.append(mark);end=b;}host.append(document.createTextNode(text.slice(end)));
}
export class VisualExperience {
 constructor(ui){this.ui=ui;this.wave=new Waveform(ui);this.progressStates=new Map();this.lastSave=0;this.lastWaveKey=null;}
 init(){for(const id of Object.keys(VISUAL_FEATURES))document.body.classList.toggle('visual-'+id,enabled(Number(id)));document.body.dataset.trackDensity='comfortable';
  const loadView=this.ui.loadView.bind(this.ui);
  this.ui.loadView=(...args)=>{const value=loadView(...args);this.enhance();return value;};
  const callbacks={onTrackChange:track=>{if(!this.ui.player.remoteOutput&&window.playerApp?.wifi&&track?.id!==this.listeningId){recordListening(track);this.listeningId=track?.id;}this.track(track)},onTimeUpdate:(time,duration)=>this.time(time,duration),onPlayStateChange:()=>this.state(),onQueueChange:()=>this.nextCard(),onVolumeChange:(volume,muted)=>{this.volume(volume,muted);this.lyricsPlayer?.state();},onShuffleChange:()=>this.state(),onRepeatChange:()=>this.state()};
  for(const [name,after] of Object.entries(callbacks)){const original=this.ui.player[name];this.ui.player[name]=(...args)=>{original?.(...args);after(...args);};}
  const footer=document.querySelector('.player-right'),fs=document.querySelector('.mobile-fs-utils');if(enabled(13)){const cinema=button('Текст песни и очередь',()=>this.openCinema(),icons.microphone);cinema.id='btnCinema';footer.querySelector('.volume-bar-container').before(cinema);const lyrics=button('Текст песни и очередь',()=>this.openCinema(),icons.text);lyrics.id='btnMobileCinema';fs.prepend(lyrics);}
  this.wave.mount(document.querySelector('.player-center'));this.wave.mount(document.querySelector('.mobile-fs-scrubber'));
  this.downloadTracks=new Map();const originalEnsure=this.ui.music.ensureTrack.bind(this.ui.music);this.ui.music.ensureTrack=async track=>{this.downloadTracks.set(track.id,track);try{return await originalEnsure(track);}finally{this.downloadTracks.delete(track.id);this.activity();}};const originalProgress=this.ui.music.progress.bind(this.ui.music);this.ui.music.progress=state=>{originalProgress(state);this.progressStates.set(state.id,{done:state.received||state.downloaded||state.done,total:state.total});this.activity();};
  this.activityTimer=setInterval(()=>{if(!document.hidden)this.activity();},1000);this.enhance();this.track(this.ui.player.currentTrack);
 }
 enhance(){const container=document.getElementById('mainViewContent');if(this.ui.currentView.type==='home')this.home();if(this.ui.currentView.type==='settings')this.settings(container);this.nextCard();}
 track(track){const key=track?[track.id,track.fileSize,track.lastModified].join('|'):null;if(key!==this.lastWaveKey){this.lastWaveKey=key;this.wave.update(track);}this.continueCard();this.cinemaTrack(track);this.nextCard();}
 volume(volume,muted){const slider=this.cinema?.querySelector(".cinema-volume input");if(slider&&!slider.dataset.dragging)slider.value=Math.round((muted?0:volume)*100);}
 state(){this.lyricsPlayer?.state();const p=this.ui.player;for(const b of document.querySelectorAll('.cinema-play,.continue-play')){const playing=p.isPlaying&&(!b.dataset.trackId||b.dataset.trackId===p.currentTrack?.id);if(b.dataset.playing!==String(playing)){b.innerHTML=playing?icons.pause:icons.play;b.dataset.playing=String(playing);}b.setAttribute('aria-label',playing?'Пауза':'Продолжить слушать');}this.nextCard();}
 time(time,duration){this.lyricsPlayer?.time(time);duration=duration||this.ui.player.currentTrack?.duration||0;this.wave.progress(time,duration);if(!this.ui.player.remoteOutput&&this.ui.player.currentTrack&&this.ui.player.isPlaying&&Date.now()-this.lastSave>=5000){this.lastSave=Date.now();writePreference('resume',{id:this.ui.player.currentTrack.id,position:time,at:Date.now()});}
  for(const host of document.querySelectorAll('.continue-card,.cinema-player')){const range=host.querySelector('.cinema-seek'),progress=host.querySelector('progress'),label=host.querySelector('.resume-time');if(range&&!range.dataset.dragging)range.value=duration?Math.min(100,time/duration*100):0;if(progress){progress.max=duration||1;progress.value=time;}if(label)label.textContent=this.ui.formatTime(time)+' / '+this.ui.formatTime(duration);}
 }
 home(){const home=document.querySelector('.home-dashboard');if(!home)return;const shelves={recent:'Недавно добавленные',artists:'Ваши исполнители',playlists:'Ваши плейлисты'};for(const shelf of home.querySelectorAll('.home-shelf'))shelf.dataset.homeSection=Object.keys(shelves).find(k=>shelves[k]===shelf.querySelector('h2')?.textContent)||'';
  this.continueCard();if(enabled(6)&&!this.ui.isMobile){const customize=button('Настроить главную',()=>this.configureHome(),icons.edit);customize.className='home-customize';home.append(customize);}this.arrangeHome();
 }
 arrangeHome(){const home=document.querySelector('.home-dashboard');if(!home)return;const preferences=this.ui.isMobile?{order:defaultSections,hidden:[]}:readPreference('home',{order:defaultSections,hidden:[]}),order=[...new Set([...(preferences.order||[]).filter(key=>sectionNames[key]),...defaultSections])];for(const key of order){const section=home.querySelector('[data-home-section="'+key+'"]');if(section){section.hidden=(preferences.hidden||[]).includes(key);home.append(section);}}}
 configureHome(){const prefs=readPreference('home',{order:defaultSections,hidden:[]});const items=[];for(const key of [...new Set([...(prefs.order||[]).filter(key=>sectionNames[key]),...defaultSections])])items.push({label:sectionNames[key],icon:icons.list,selected:!(prefs.hidden||[]).includes(key),action:()=>{const hidden=new Set(prefs.hidden||[]);hidden.has(key)?hidden.delete(key):hidden.add(key);writePreference('home',{...prefs,hidden:[...hidden]});this.arrangeHome();}},{label:'Поднять: '+sectionNames[key],icon:icons.sort,action:()=>{const order=[...new Set([...(prefs.order||[]).filter(key=>sectionNames[key]),...defaultSections])],index=order.indexOf(key);if(index>0)[order[index-1],order[index]]=[order[index],order[index-1]];writePreference('home',{...prefs,order});this.arrangeHome();}});showSurfaceMenu(this.ui,{title:'Разделы главной',items,anchor:document.querySelector('.home-customize')});}
 continueCard(){if(!enabled(5))return;const home=document.querySelector('.home-dashboard');if(!home)return;const p=this.ui.player,saved=readPreference('resume',null),remote=saved?.remote&&!p.isPlaying,track=(remote&&this.ui.library.getTrackById(saved.id))||p.currentTrack||this.ui.library.getTrackById(saved?.id);let card=home.querySelector('.continue-card');if(!track){card?.remove();return;}if(!card){card=document.createElement('section');card.className='continue-card';card.dataset.homeSection='continue';card.innerHTML='<div class="continue-cover"></div><div class="continue-info"><span>Продолжить слушать</span><h2></h2><p></p><progress value="0" max="1"></progress><small class="resume-time"></small></div>';card.append(button('Продолжить слушать',()=>{},icons.play));card.lastElementChild.className='continue-play';home.append(card);}
  if(card.dataset.trackId!==track.id){card.dataset.trackId=track.id;mountCover(card.firstElementChild,track,true);card.querySelector('h2').textContent=track.title;card.querySelector('p').textContent=track.artist;const play=card.querySelector('button');play.dataset.trackId=track.id;play.onclick=async()=>{const position=readPreference('resume',null);if(p.currentTrack?.id===track.id){if(!p.isPlaying&&position?.remote&&position.id===track.id)p.seekToTime(position.position);p.togglePlay();}else {await playRow(this.ui,track,this.ui.library.getTracks(),{type:'allTracks',title:'Добавленные'});if(position?.id===track.id&&position.position>0)p.seekToTime(position.position);}};}
  this.stateContinue(card);const time=!remote&&p.currentTrack?.id===track.id?p.getCurrentTime():saved?.position||0,duration=trackRange(track).duration||p.getDuration();card.querySelector('progress').max=duration||1;card.querySelector('progress').value=time;card.querySelector('.resume-time').textContent=this.ui.formatTime(time)+' / '+this.ui.formatTime(duration);this.arrangeHome();
 }
 stateContinue(card){const b=card.querySelector('button'),playing=this.ui.player.isPlaying&&card.dataset.trackId===this.ui.player.currentTrack?.id;if(b.dataset.playing!==String(playing))b.innerHTML=playing?icons.pause:icons.play;b.dataset.playing=String(playing);b.setAttribute('aria-label',playing?'Пауза':'Продолжить слушать');}
 settings(container){if(enabled(4))for(const choice of container.querySelectorAll('.theme-choice')){const preview=choice.querySelector('.theme-preview'),track=this.ui.player.currentTrack||this.ui.library.getTracks()[0];preview.classList.add('real-theme-preview');preview.replaceChildren();const art=document.createElement('span');art.className='preview-real-cover';mountCover(art,track||{title:'Playerium'},true);const info=document.createElement('span');info.className='preview-real-info';info.innerHTML='<strong></strong><small></small>';info.firstElementChild.textContent=track?.title||'Ваша музыка';info.lastElementChild.textContent=track?.artist||'Playerium';const play=document.createElement('span');play.className='preview-real-play';play.innerHTML=icons.play;preview.append(art,info,play);}
 }
 nextCard(){
  this.lyricsPlayer?.queue();
  if(!enabled(16)||!this.ui.isMobile)return;
  const player=this.ui.player,entry=player.getNextQueueEntry();
  const host=document.querySelector('.mobile-next-slot');
  const existing=host.querySelector('.next-song-card');
  if(!entry){existing?.remove();return;}
  const next=entry.track,artwork=next.pictureBlob||next.pictureUrl;
  if(existing?.dataset.trackId===next.id&&existing.dataset.queueIndex===String(entry.index)&&existing.artwork===artwork)return;
  existing?.remove();
  const card=button('Далее: '+next.title,()=>player.next());
  card.className='next-song-card';
  card.dataset.trackId=next.id;
  card.dataset.queueIndex=entry.index;
  card.artwork=artwork;
  card.innerHTML='<span class="next-song-art"></span><span><small>Далее</small><strong></strong><span></span></span><span class="next-song-backdrop" aria-hidden="true"></span>';
  card.querySelector('strong').textContent=next.title;
  card.querySelector('small + strong + span').textContent=next.artist;
  mountCover(card.firstElementChild,next,true);
  mountCover(card.lastElementChild,next,true);
  card.classList.toggle('has-artwork',!!artwork);
  host.prepend(card);
 }
 openCinema(){if(!enabled(13)||this.cinema)return;this.lyricsPlayer=new LyricsPlayer(this);this.cinema=this.lyricsPlayer.root;this.state();this.time(this.ui.player.getCurrentTime(),this.ui.player.getDuration());}
 cinemaTrack(track){this.lyricsPlayer?.track(track);}
 activity(){if(!enabled(20)||!this.activityButton)return;const busy=this.ui.library.importing||this.ui.music.downloads.size>0;this.activityButton.classList.toggle('busy',!!busy);this.activityButton.setAttribute('aria-label',busy?'Фоновые операции выполняются':'Фоновые операции');if(this.activityPanel?.isConnected)this.renderActivity();}
 openActivity(){showSurfaceMenu(this.ui,{title:'Фоновые операции',anchor:this.activityButton,items:[]});this.activityPanel=document.querySelector('.surface-overlay:not(.closing) .surface-panel,.collection-sheet:not(.closing) .surface-panel');this.renderActivity();}
 renderActivity(){const panel=this.activityPanel;if(!panel)return;panel.querySelector('.activity-items')?.remove();const items=document.createElement('div');items.className='activity-items';const entry=(title,status,done,total)=>{const item=document.createElement('div');item.className='activity-item';const name=document.createElement('strong'),text=document.createElement('span');name.textContent=title;text.textContent=status;item.append(name,text);const progress=document.createElement('progress');if(total>0){progress.max=total;progress.value=done||0;}item.append(progress);items.append(item);};if(this.ui.library.importing)entry('Импорт музыки','Читаем файлы');for(const id of this.ui.music.downloads.keys()){const track=this.ui.library.getTrackById(id)||this.downloadTracks?.get(id),state=this.progressStates.get(id);entry(track?.title||'Скачивание трека',state?.total?`${Math.round((state.done||0)/state.total*100)}%`:'Сохраняем музыку',state?.done,state?.total);}if(!items.children.length){const text=document.createElement('p');text.textContent='Все операции завершены';items.append(text);}panel.append(items);}
}
export function installVisualExperience(ui){ui.experience=new VisualExperience(ui);ui.experience.init();return ui.experience;}
