import {icons} from './design-icons.js';
import {mountCover} from './artwork.js';
import {mountArtistPortrait} from './visual-art.js';
import {albumCard,collectAlbums} from './music-albums.js';
import {formatTrackCount} from './track-count.js';

export function discover(ui,root,queries,choose){
  const view=document.createElement('div');
  view.className='discover';
  root.append(view);
  const title=document.createElement('h1');title.textContent='Поиск';view.append(title);
  if(queries.length){
    const history=document.createElement('section');
    history.className='find-history';
    history.innerHTML='<header><h2>Недавние запросы</h2><button>Очистить</button></header><div></div>';
    history.querySelector('button').onclick=()=>{
      for(const key of ['playerium_search_history','playerium_search_cards'])localStorage.removeItem(key);
      history.remove();
    };
    for(const text of queries){
      const b=document.createElement('button');b.innerHTML=icons.search+'<span></span>';
      b.lastChild.textContent=text;b.onclick=()=>choose(text,true);history.lastChild.append(b);
    }
    view.append(history);
  }
  const tracks=ui.library.getTracks();
  const genres=new Map();
  for(const t of tracks)if(t.genre&&typeof t.genre==='string')genres.set(t.genre,(genres.get(t.genre)||0)+1);
  const topics=[...genres].sort((a,b)=>b[1]-a[1]).map(([genre])=>genre);
  const tiles=document.createElement('section');tiles.className='find-topics';
  tiles.innerHTML='<h2>По жанрам</h2><div></div>';
  for(const label of [...new Set([...topics,'Поп','Рок','Хип-хоп','Джаз','Инди','Электроника'])].slice(0,6)){
    const tile=document.createElement('button');
    tile.innerHTML='<b></b><i aria-hidden="true"></i>';tile.firstChild.textContent=label;
    tile.onclick=()=>choose(label,true);tiles.lastChild.append(tile);
  }
  view.append(tiles);
  const shelf=label=>{
    const section=document.createElement('section');section.className='search-card-section';
    section.innerHTML='<h2></h2><div class="search-entity-grid"></div>';section.firstChild.textContent=label;
    view.append(section);return section.lastChild;
  };
  if(tracks.length){
    const artists=ui.library.getArtists().sort((a,b)=>b.trackCount-a.trackCount);
    const grid=shelf('Исполнители из медиатеки');
    for(const item of artists.slice(0,8)){
      const card=document.createElement('button');card.className='search-entity-card artists';
      card.innerHTML='<div class="search-entity-cover"></div><strong></strong><span></span>';
      card.children[1].textContent=item.name;card.lastChild.textContent=formatTrackCount(item.trackCount);
      mountArtistPortrait(ui,card.firstChild,item);
      card.onclick=()=>ui.navigateTo({type:'artist',id:item.name,title:item.name});grid.append(card);
    }
    const albums=collectAlbums(tracks);
    if(albums.length){
      const releases=shelf('Альбомы из медиатеки');
      for(const album of albums.slice(0,8))releases.append(albumCard(ui,album));
    }
  }
}

export function previewStrip(ui,wrapper){
  const strip=document.createElement('div');
  strip.className='listen-strip';strip.hidden=true;
  strip.innerHTML='<div class="listen-art"></div><div><small>Прослушивание</small><b></b><span></span></div><button></button><button>'+icons.download+'<span>Скачать</span></button>';
  const [,meta,toggle,save]=strip.children;
  toggle.onclick=()=>ui.player.togglePlay();
  save.setAttribute('aria-label','Скачать трек');
  save.onclick=async()=>{
    save.disabled=true;
    try{await ui.music.ensureTrack(ui.player.currentTrack);ui.showToast('Трек сохранён','success');if(ui.searchSession?.saved)ui.searchSession.saved();else ui.refreshCurrentView();}
    catch(e){ui.showToast(e.message,'error');}
    finally{save.disabled=false;}
  };
  function update(){
    const t=ui.player.currentTrack;
    strip.hidden=!t?.catalog||!!ui.library.getTracks().find(x=>x.downloadId===t.id);
    if(strip.hidden)return;
    const playing=ui.player.isPlaying;
    toggle.innerHTML=playing?icons.pause:icons.play;
    toggle.setAttribute('aria-label',playing?'Пауза':'Продолжить');
    if(strip.dataset.id===t.id)return;
    strip.dataset.id=t.id;
    meta.children[1].textContent=t.title;meta.lastChild.textContent=t.artist;
    mountCover(strip.firstChild,t,true);
  }
  wrapper.append(strip);update();
  return update;
}
