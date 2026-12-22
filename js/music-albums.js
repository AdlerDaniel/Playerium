import {normalizeSearch,mergeSongs} from './music-match.js';
import {catalogTracks} from './music-catalog.js';
import {mountCover} from './artwork.js';
import {loadingRows} from './loading.js';
import {formatTrackCount} from './track-count.js';

const key=(artist,title)=>normalizeSearch(artist)+'|'+normalizeSearch(title);
export function collectAlbums(tracks,remote=[],query=''){
  const groups=new Map(),q=normalizeSearch(query);
  for(const a of remote){
    const id=key(a.artist,a.name);
    if(!groups.has(id))groups.set(id,{...a,id,tracks:[]});
  }
  for(const t of tracks){
    if(!t.album?.trim()||!t.artist)continue;
    const id=key(t.artist,t.album);
    if(q&&!id.replace('|',' ').includes(q)&&!groups.has(id))continue;
    if(!groups.has(id))groups.set(id,{id,name:t.album,artist:t.artist,tracks:[]});
    const album=groups.get(id);
    for(const field of ['year','pictureUrl','collectionId','deezerAlbumId'])album[field] ||= t[field];
    if(!album.tracks.some(x=>x.id===t.id))album.tracks.push(t);
  }
  return [...groups.values()].sort((a,b)=>Number(normalizeSearch(b.name)===q)-Number(normalizeSearch(a.name)===q)
    ||(b.count||b.tracks.length)-(a.count||a.tracks.length));
}
export function albumCard(ui,album,onOpen){
  const button=document.createElement('button');
  button.className='search-entity-card albums';
  button.innerHTML='<div class="search-entity-cover"></div><strong></strong><span></span>';
  mountCover(button.firstChild,album);
  button.querySelector('strong').textContent=album.name;
  button.lastChild.textContent=[album.year,album.artist].filter(Boolean).join(' · ');
  button.title=album.artist+' — '+album.name;
  button.onclick=()=>{onOpen?.();ui.navigateTo({type:'album',title:album.name,id:album.id,album});};
  return button;
}
export async function renderAlbum(ui,container,album){
  const root=document.createElement('section');
  root.className='album-profile';
  root.innerHTML='<div class="release-head"><div class="release-art"></div><div><span>Альбом</span><h1></h1><button class="release-artist"></button><p></p></div></div><div class="release-tracks"></div>';
  container.append(root);

  mountCover(root.querySelector('.release-art'),album,true);
  root.querySelector('h1').textContent=album.name;
  const artist=root.querySelector('.release-artist');
  artist.textContent=album.artist;
  artist.onclick=()=>ui.navigateTo({type:'artist',title:album.artist,id:album.artist});
  const body=root.lastChild;
  const local=ui.library.getTracks().filter(t=>t.album&&key(t.artist,t.album)===album.id);
  let rows=album.tracks.slice(),failed=false;
  if((album.collectionId||album.deezerAlbumId)&&ui.music?.available){
    body.append(loadingRows(5));
    const apple=!!album.collectionId;
    try{
      const data=await ui.music.request('catalog',{provider:apple?'itunesAlbumTracks':'deezerAlbumTracks',query:String(album.collectionId||album.deezerAlbumId)});
      if(!root.isConnected)return;
      const songs=catalogTracks(apple?'itunes':'deezer',data).filter(t=>!apple||t.collectionId===album.collectionId);
      if(!songs.length)throw Error('empty');
      rows=mergeSongs([songs.map(t=>({...t,album:album.name,pictureUrl:t.pictureUrl||album.pictureUrl}))],'',local,true);
    }catch{failed=true;}
  }
  if(!root.isConnected)return;
  rows.sort((a,b)=>(a.disc||1)-(b.disc||1)||(a.trackNo||0)-(b.trackNo||0));
  const duration=rows.reduce((n,t)=>n+(Number(t.duration)||0),0);
  root.querySelector('p').textContent=[album.year,formatTrackCount(rows.length),duration?Math.ceil(duration/60)+' мин':null].filter(Boolean).join(' · ');
  body.replaceChildren();
  if(failed){
    const retry=document.createElement('button');retry.className='search-show-all';retry.textContent='Загрузить альбом ещё раз';
    retry.onclick=()=>ui.refreshCurrentView();body.append(retry);
  }
  if(rows.length)body.append(ui.createActionBar(rows),ui.createTrackTable(rows));
}
