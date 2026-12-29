import {discover,previewStrip} from './search-discovery.js';
import {albumCard,collectAlbums} from './music-albums.js';
import {bindVoiceSearch} from './voice-search.js';
import {artistResults} from './music-artists.js';
import {icons} from './design-icons.js';
import {mountCover,retainArtwork} from './artwork.js';
import {playRow} from './playback-controls.js';
import {normalize,sameRecording} from './music-match.js';
import {loadingRows,loadingIndicator,loadingCards,loadingFeature} from './loading.js';
import {enabled} from './visual-features.js';
import {highlightText} from './visual-experience.js';
import {mountArtistPortrait,mountPlaylistArt,portraitFor} from './visual-art.js';
const historyKey='playerium_search_history';
function history(){try{return JSON.parse(localStorage.getItem(historyKey)||'[]').filter(q=>typeof q==='string').slice(0,8);}catch{return [];}}
function remember(query,track){if(query.trim().length<2)return;try{localStorage.setItem(historyKey,JSON.stringify([query.trim(),...history().filter(q=>q!==query.trim())].slice(0,8)));if(track){const saved=JSON.parse(localStorage.getItem('playerium_search_cards')||'{}');saved[query.trim()]=track.name?{kind:'artist',name:track.name,title:track.name,artist:track.name,pictureUrl:portraitFor(track.name)}:{id:track.id,title:track.title,artist:track.artist,pictureUrl:/^(https:|data:image)/.test(track.pictureUrl||'')?track.pictureUrl:null};localStorage.setItem('playerium_search_cards',JSON.stringify(Object.fromEntries(history().filter(q=>saved[q]).map(q=>[q,saved[q]]))));}}catch{}}
export function renderSearchView(container) {
  const ui=this,raw=ui.searchQuery||'',query=raw.trim();
  const wrapper=document.createElement('section');wrapper.className='mobile-search-view spotify-search'+(query?' search-active':'');
  wrapper.innerHTML=`<div class="search-input-line"><div class="mobile-search-bar-box"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 5 5" stroke="currentColor" stroke-width="2"/></svg><input class="mobile-search-input" type="search" inputmode="search" autocomplete="off" spellcheck="false" aria-label="Поиск песен и исполнителей" placeholder="Что хотите послушать?" value="${ui.escapeHTML(raw)}"><button class="mobile-search-clear" aria-label="Очистить поиск">×</button><button class="search-voice" aria-label="Голосовой поиск">${icons.microphone}</button></div></div>`;
  const input=wrapper.querySelector('input');
  container.append(wrapper);
  const updatePreview=previewStrip(ui,wrapper);
  const content=document.createElement('div');content.className='search-body';wrapper.append(content);
  let generation=0,timer,panel;
  const set=(value,submit=false,composing=false)=>{
    if(ui.voiceSearch?.active)ui.voiceSearch.cancel();
    const next=String(value??'');
    if(ui.currentView.query!==next)delete ui.currentView.sort;
    ui.searchQuery=next;ui.currentView.query=next;
    const main=document.getElementById('mainSearchInput');
    if(main.value!==next)main.value=next;
    if(input.value!==next)input.value=next;
    document.getElementById('searchClearBtn').classList.toggle('visible',!!next);
    wrapper.querySelector('.mobile-search-clear').hidden=!next;
    wrapper.classList.toggle('search-active',!!next.trim());
    if(submit&&panel?.matches(next.trim(),generation)){
      ui.music?.submitSearch?.();
      remember(next);
      return;
    }
    const token=++generation;
    clearTimeout(timer);
    ui.music?.cancelSearch?.();
    if(composing)return;
    const run=()=>{
      if(token!==generation||!wrapper.isConnected)return;
      document.getElementById('mainScrollContainer').scrollTop=0;
      if(!next.trim()){
        panel=null;
        content.replaceChildren();
        discover(ui,content,history(),set);return;
      }
      if(!panel){
        content.replaceChildren();
        panel=drawResults(ui,content,()=>generation);
      }
      panel.search(next.trim(),token);
      if(submit){ui.music?.submitSearch?.();remember(next);}
    };
    if(submit||!next)run();else timer=setTimeout(run,150);
  };
  ui.searchSession={set,updatePreview,saved:()=>panel?panel.saved():updatePreview(),sort:()=>panel?.render(),dispose(){generation++;clearTimeout(timer);ui.music?.cancelSearch?.();}};
  input.addEventListener('input',e=>set(input.value,false,e.isComposing));
  input.addEventListener('compositionend',()=>set(input.value));
  input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){set(input.value,true);input.blur();}});
  wrapper.querySelector('.mobile-search-clear').onclick=()=>{set('');input.focus();};
  bindVoiceSearch(ui,wrapper.querySelector('.search-voice'),input,q=>set(q,true));
  set(raw);
}

function drawResults(ui,wrapper,current){
  let query,activeToken;
  const savedTracks=new Map();
  const tabs=document.createElement('div');tabs.className='search-filter-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Тип результатов');
  const results=document.createElement('div');results.className='song-search-results';results.id='searchResults';results.setAttribute('role','tabpanel');
  wrapper.append(tabs,results);
  const filters=[['all','Все'],['songs','Песни'],['artists','Исполнители'],['albums','Альбомы'],['playlists','Плейлисты']];
  if(!filters.some(([key])=>key===ui.searchFilter))ui.searchFilter='all';
  let tracks=[],artists=[],albums=[],loading=true,error=null;
  let lastSignature,primaryKey,primary=[];
  const render=()=>{
    // Provider URLs can change without changing the visible recording. Keep
    // the row objects alive so their click handlers still use the latest sources.
    const rows=tracks.map(t=>[t.id,t.title,t.artist,t.album,t.duration,t.pictureUrl,t.pictureUrls,t.catalog,t.liked]);
    const bestArtist=artists.find(a=>normalize(a.name)===normalize(query))||(!tracks.length&&artists[0]);
    const visible=ui.searchFilter==='all'?rows.slice(0,4):rows;
    const key=JSON.stringify([ui.searchFilter,ui.currentView.sort,visible,tracks.length>4,tracks.length?null:loading,
      bestArtist&&[bestArtist.name,bestArtist.portraitUrl,bestArtist.pictureUrl,bestArtist.deezerId]]);
    const signature=JSON.stringify([key,rows,loading,error,
      ui.library.getPlaylists().filter(p=>!p.isFolderPlaylist&&normalize(p.name).includes(normalize(query))).map(p=>[p.id,p.name,p.coverUrl]),artists.map(a=>[a.name,a.portraitUrl,a.pictureUrl,a.id,a.deezerId]),
      albums.map(a=>[a.id,a.name,a.year,a.count,a.collectionId,a.deezerAlbumId,a.pictureUrl,a.tracks?.map(t=>t.id)])]);
    if(signature===lastSignature)return;
    lastSignature=signature;
    const focused=document.activeElement,focusedRow=focused?.closest('.track-row'),focusedClass=focused?.className;
    // Artist/album replies should not detach a pressed song or restart its artwork.
    const reuse=primaryKey===key&&primary.length>0;
    for(const child of [...results.children]){
      if(reuse&&primary.includes(child))continue;
      retainArtwork(child);
      child.remove();
    }
    results.setAttribute('aria-busy',String(loading));const status=loading?loadingIndicator('Поиск…'):document.createElement('p');status.classList.add('song-search-status');status.setAttribute('role','status');if(!loading)status.textContent=error||'';results.prepend(status);
    if(loading)status.classList.add('searching');
    if(!reuse){
      const table=(list,compact=false)=>{
        const node=ui.createTrackTable(list,null,!compact);
        if(compact)node.classList.add('search-compact-table');
        return node;
      };
      if(ui.searchFilter==='songs'){
        if(tracks.length){const h=document.createElement('h2');h.textContent='Песни';results.append(h,table(tracks));}
      }else if(ui.searchFilter==='all'&&(tracks.length||artists.length||loading)){
        const columns=document.createElement('div');columns.className='search-main-results';
        const top=document.createElement('section');top.className='search-top-result';top.innerHTML='<h2>Лучший результат</h2>';
        const card=document.createElement('div');card.className='search-top-card';
        if(tracks.length){card.innerHTML=`<div class="search-top-cover"></div><h3>${ui.escapeHTML(tracks[0].title)}</h3><p>Песня <span>•</span> ${ui.escapeHTML(tracks[0].artist)}</p><button class="search-top-play" aria-label="Воспроизвести ${ui.escapeHTML(tracks[0].title)}">${icons.play}</button>`;
          mountCover(card.firstElementChild,tracks[0],true);const best=tracks[0];
          const play=card.querySelector('button');
          play.dataset.trackPlayId=best.id;
          play.onclick=()=>{remember(query,best);playRow(ui,best,tracks,{...ui.currentView},true);};
          if(best.catalog){
            const save=document.createElement('button');save.className='best-save';save.innerHTML=icons.download;
            save.setAttribute('aria-label','Скачать '+best.title);save.title='Скачать';
            save.onclick=async()=>{save.disabled=true;try{await ui.music.ensureTrack(best);ui.showToast('Трек сохранён','success');ui.searchSession?.saved();}catch(e){ui.showToast(e.message,'error');}finally{save.disabled=false;}};
            card.append(save);
          }
        }else if(loading){card.classList.add('search-top-loading');card.setAttribute('aria-label','Поиск лучшего совпадения');card.append(loadingFeature());}top.append(card);
        if(bestArtist){card.classList.add('search-top-artist');card.replaceChildren();const cover=document.createElement('div');cover.className='search-top-cover';mountArtistPortrait(ui,cover,bestArtist);const open=document.createElement('button');open.className='search-artist-open';open.innerHTML=`<h3>${ui.escapeHTML(bestArtist.name)}</h3><p>Исполнитель</p>`;open.onclick=()=>{remember(query,bestArtist);ui.navigateTo({type:'artist',id:bestArtist.name,title:bestArtist.name,artist:bestArtist});};card.classList.remove('search-top-loading');card.append(cover,open);
          const go=document.createElement('button');go.className='artist-go';go.innerHTML=icons.arrowRight;go.setAttribute('aria-label','Открыть исполнителя');go.onclick=open.onclick;card.append(go);}

        const songs=document.createElement('section');songs.className='search-song-section';songs.innerHTML='<h2>Песни</h2>';if(tracks.length)songs.append(table(tracks.slice(0,4),true));else if(loading)songs.append(loadingRows(3));if(tracks.length>4){const all=document.createElement('button');all.className='search-show-all';all.textContent='Все песни';all.onclick=()=>tabs.children[1].click();songs.append(all);}columns.append(top);if(tracks.length||loading)columns.append(songs);results.append(columns);
      }
      primary=[...results.children].slice(1);
      primaryKey=key;
    }
    if(ui.searchFilter!=='songs'){
      const makeCards=(kind,label,items)=>{
        if(ui.searchFilter!==kind&&ui.searchFilter!=='all'||!items.length)return;
        const section=document.createElement('section');section.className='search-card-section';const h=document.createElement('h2');h.textContent=label;section.append(h);
        const grid=document.createElement('div');grid.className='search-entity-grid';
        for(const item of items.slice(0,ui.searchFilter==='all'?6:60)){
          const card=document.createElement('button');card.className='search-entity-card '+kind;card.innerHTML=`<div class="search-entity-cover"></div><strong>${ui.escapeHTML(item.name)}</strong><span>${ui.escapeHTML(item.subtitle)}</span>`;if(kind==='artists')mountArtistPortrait(ui,card.firstElementChild,item);else if(item.playlist)mountPlaylistArt(card.firstElementChild,item.playlist,item.tracks);else mountCover(card.firstElementChild,item);card.onclick=()=>{remember(query,kind==='artists'?item:null);item.action();};grid.append(card);
        }section.append(grid);results.append(section);
      };
      const artistMap=new Map();
      for(const artist of artistResults([artists],tracks,query))artistMap.set(artist.name,{...artist,subtitle:'Исполнитель',action:()=>ui.navigateTo({type:'artist',id:artist.name,title:artist.name,artist})});
      if((ui.searchFilter==='albums'||ui.searchFilter==='all')&&albums.length){
        const section=document.createElement('section');section.className='search-card-section';
        section.innerHTML='<h2>Альбомы</h2><div class="search-entity-grid"></div>';
        for(const album of albums.slice(0,ui.searchFilter==='all'?8:60))section.lastChild.append(albumCard(ui,album,()=>remember(query)));
        results.append(section);
      }
      makeCards('artists','Исполнители',[...artistMap.values()]);
      makeCards('playlists','Плейлисты',ui.library.getPlaylists().filter(p=>!p.isFolderPlaylist&&normalize(p.name).includes(normalize(query))).map(p=>({name:p.name,subtitle:'Плейлист',playlist:p,tracks:ui.library.getPlaylistTracks(p.id),pictureUrl:p.coverUrl,action:()=>ui.navigateTo({type:'playlist',id:p.id,title:p.name})})));
    }
    if(!albums.length&&loading&&['all','albums'].includes(ui.searchFilter))results.append(loadingCards(5));
    if(!tracks.length&&loading&&ui.searchFilter==='songs')results.append(loadingRows());
    if(!artists.length&&loading&&ui.searchFilter==='artists')results.append(loadingCards(4,true));
    if(!loading&&results.children.length===1){const empty=document.createElement('div');empty.className='search-empty';empty.innerHTML=`<h2>${error?'Не удалось выполнить поиск':'Ничего не найдено'}</h2><p>${error?'Проверьте подключение и попробуйте ещё раз.':`Попробуйте другое название песни или исполнителя.`}</p>`;if(error){const retry=document.createElement('button');retry.textContent='Повторить';retry.onclick=()=>{ui.music.cache.delete(query.toLocaleLowerCase());ui.refreshCurrentView();};empty.append(retry);}results.append(empty);}
    if(!loading&&results.children.length>1&&ui.searchFilter==='all'){
      const related=[...new Set([...artists.map(a=>a.name),...tracks.map(t=>t.artist)])].filter(v=>v&&normalize(v)!==normalize(query)).slice(0,6);
      if(related.length){
        const more=document.createElement('section');more.className='find-history';
        more.innerHTML='<h2>Искать по исполнителю</h2><div></div>';
        for(const name of related){
          const b=document.createElement('button');b.innerHTML=icons.search+'<span></span>';b.lastChild.textContent=name;
          b.onclick=()=>ui.searchSession.set(name,true);more.lastChild.append(b);
        }
        results.append(more);
      }
    }
    if(enabled(18))for(const host of results.querySelectorAll('.track-name,.track-artist,.search-entity-card strong,.search-top-card h3'))if(!reuse||!primary.some(node=>node.contains(host)))highlightText(host,query);
    if(focusedRow&&typeof focusedClass==='string'){const row=[...results.querySelectorAll('.track-row')].find(r=>r.dataset.trackId===focusedRow.dataset.trackId);const target=row&&[...row.querySelectorAll('button')].find(b=>b.className===focusedClass);target?.focus({preventScroll:true});}
  };
  filters.forEach(([key,label],index)=>{const button=document.createElement('button');button.className='search-filter'+(ui.searchFilter===key?' active':'');button.textContent=label;button.setAttribute('role','tab');button.setAttribute('aria-controls','searchResults');button.setAttribute('aria-selected',String(ui.searchFilter===key));button.tabIndex=ui.searchFilter===key?0:-1;
    button.onclick=()=>{if(ui.searchFilter===key)return;ui.searchFilter=key;for(const b of tabs.children){const selected=b===button;b.classList.toggle('active',selected);b.setAttribute('aria-selected',String(selected));b.tabIndex=selected?0:-1;}
      render();
      const bounds=tabs.getBoundingClientRect(),chip=button.getBoundingClientRect();
      if(chip.right>bounds.right-10)tabs.scrollLeft+=chip.right-bounds.right+12;
      else if(chip.left<bounds.left+10)tabs.scrollLeft+=chip.left-bounds.left-12;
      results.removeAttribute('data-switch');
      requestAnimationFrame(()=>results.dataset.switch=key);
    };
    button.onkeydown=e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();const next=tabs.children[(index+(e.key==='ArrowRight'?1:filters.length-1))%filters.length];next.click();next.focus();}};tabs.append(button);
  });
  function search(value,token){
    if(query!==value&&(tracks.length||artists.length||albums.length)){
      lastSignature=primaryKey=null;
    }
    activeToken=token;query=value;
    const localAlbums=collectAlbums(ui.library.getTracks(),[],query);
    tracks=[];artists=[];albums=localAlbums;loading=true;error=null;
    render();
    const receive=(list,busy,failure,foundArtists=[],remote=[])=>{
      if(current()!==token||!wrapper.isConnected)return;
      const previous=new Map(tracks.filter(t=>t.catalog).map(t=>[t.id,t]));
      tracks=list.map(t=>{
        if(!t.catalog)return t;
        if(savedTracks.has(t.id))return savedTracks.get(t.id);
        return previous.has(t.id)?Object.assign(previous.get(t.id),t):t;
      });
      artists=foundArtists;loading=busy;error=failure;
      albums=collectAlbums([...tracks,...localAlbums.flatMap(a=>a.tracks)],remote);
      render();
    };
    if(ui.music)ui.music.schedule(query,receive);else receive(ui.library.search(query),false,null);
  }
  // Remember selected recordings, not every partially typed character.
  results.addEventListener('click',e=>{const row=e.target.closest('.track-row');if(row)remember(query,tracks.find(t=>t.id===row.dataset.trackId));});
  function saved(){
    const local=ui.library.getTracks();
    tracks=tracks.map(t=>{
      if(!t.catalog)return t;
      const match=local.find(s=>s.downloadId===t.id||sameRecording(t,s));
      if(match)savedTracks.set(t.id,match);
      return match||t;
    });
    render();
    ui.searchSession?.updatePreview?.();
  }
  return {search,render,saved,matches:(value,token)=>query===value&&activeToken===token};
}
