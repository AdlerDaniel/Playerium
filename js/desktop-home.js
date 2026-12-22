import {icons} from './design-icons.js';
import {bindCollectionPlay} from './playback-controls.js';
import {formatTrackCount} from './track-count.js';
import {mountPlaylistArt,likedArtwork} from './visual-art.js';
import {dusk} from './home-landscape.js';

export function makeMix(player, tracks, previous) {
  const songs=player.createShuffledQueue(tracks.filter(t=>!t.unavailable));
  if(songs.length>1 && songs[0].id===previous)songs.push(songs.shift());
  return songs;
}

export function desktopHome(ui, home, all) {
  home.classList.add('desktop-home');
  const hero=document.createElement('section');
  hero.className='mix-hero';
  hero.innerHTML=`<canvas aria-hidden="true"></canvas><div class="mix-glints" aria-hidden="true"></div>
    <div class="mix-info"><h1></h1><p aria-live="polite"></p><div class="mix-actions"></div></div>`;
  hero.prepend(home.querySelector('.home-filters'));
  home.append(hero);
  const canvas=hero.querySelector('canvas');
  let timer;
  const observer=new ResizeObserver(()=>{
    clearTimeout(timer);
    if(!canvas.isConnected){observer.disconnect();return;}
    if(!canvas.dataset.ready){
      dusk(canvas);
      canvas.dataset.ready='true';
    }else timer=setTimeout(()=>{if(canvas.isConnected)dusk(canvas);},100);
  });
  observer.observe(hero);
  const actions=hero.querySelector('.mix-actions'),sub=hero.querySelector('p');
  const available=all.tracks.filter(t=>!t.unavailable);
  if(!available.length){
    hero.querySelector('h1').textContent='Ваша музыка';
    sub.className='mix-welcome';
    sub.textContent='Выберите папку с музыкой, чтобы собрать первый микс.';
    actions.innerHTML=`<button class="mix-add">${icons.plus}Добавить музыку</button><button class="mix-create">Создать плейлист</button>`;
    actions.lastChild.onclick=()=>ui.showCreatePlaylistModal();
    actions.firstChild.onclick=()=>ui.triggerFolderPicker();
    return;
  }
  hero.querySelector('h1').textContent='Мой микс';
  actions.innerHTML=`<button></button><button class="mix-refresh" title="Собрать другой микс" aria-label="Собрать другой микс">${icons.shuffle}</button>`;
  const refresh=actions.lastElementChild;
  refresh.hidden=available.length<2;
  const ids=new Map(available.map(t=>[t.id,t]));
  function populate(renew){
    const old=ui.homeMix;
    if(renew||!old||ids.size!==old.ids.length||old.ids.some(id=>!ids.has(id))){
      const next=makeMix(ui.player,available,old?.ids[0]);
      ui.homeMix={ids:next.map(t=>t.id),key:crypto.randomUUID()};
    }
    const songs=ui.homeMix.ids.map(id=>ids.get(id));
    const names=[...new Set(songs.map(t=>t.artist).filter(Boolean))];
    sub.textContent=names.slice(0,3).join(', ')+(names.length>3?' и другие':'')||formatTrackCount(songs.length);
    if(renew)sub.textContent='Сначала — '+[songs[0].artist,songs[0].title].filter(Boolean).join(' · ');
    sub.title=sub.textContent;
    const play=document.createElement('button');
    play.className='mix-play';
    bindCollectionPlay(ui,play,songs,{type:'mix',id:ui.homeMix.key,title:'Мой микс'});
    actions.firstElementChild.replaceWith(play);
    if(renew&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
      sub.animate([{opacity:0,transform:'translateY(5px)'},{opacity:1,transform:'none'}],{duration:280,easing:'ease-out'});
      refresh.firstElementChild.animate([{transform:'rotate(-35deg)'},{transform:'none'}],{duration:280});
    }
  }
  refresh.onclick=()=>populate(true);
  populate(false);

  const links=document.createElement('div');
  links.className='home-links';
  home.append(links);
  function link(label,detail,icon){
    const el=document.createElement('button');
    el.innerHTML=`<span class="home-thumb">${icon}</span><span><b></b><small></small></span>${icons.arrowRight}`;
    el.querySelector('b').textContent=label;
    el.querySelector('small').textContent=detail;
    links.append(el);
    return el;
  }
  const added=link('Добавленные',formatTrackCount(all.tracks.length),'');
  mountPlaylistArt(added.firstChild,all.playlist,all.tracks);
  added.onclick=()=>ui.navigateTo(all.view);
  const liked=available.filter(t=>t.liked);
  if(liked.length){
    const fav=link('Любимые треки',formatTrackCount(liked.length),icons.heart);
    const art=likedArtwork(ui.library);
    if(art.coverUrl)mountPlaylistArt(fav.firstChild,art,liked);
    fav.lastElementChild.remove();
    const indicator=document.createElement('span');
    indicator.dataset.playIcon='';
    fav.append(indicator);
    const context={type:'favorites',title:'Любимые треки'};
    bindCollectionPlay(ui,fav,liked,context);
  }
  const add=link('Добавить музыку','Выбрать папку',icons.plus);
  add.className='home-folder';
  add.onclick=()=>ui.triggerFolderPicker();
}

export function shelfNavigation(heading,cards) {
  const group=document.createElement('span');
  group.className='shelf-navigation';
  const controls=[-1,1].map(direction=>{
    const button=document.createElement('button');
    button.innerHTML=icons.arrowRight;
    button.setAttribute('aria-label',direction<0?'Прокрутить влево':'Прокрутить вправо');
    button.onclick=()=>{
      const step=cards.children[1].offsetLeft-cards.children[0].offsetLeft;
      const count=Math.max(1,Math.floor(cards.clientWidth/step));
      cards.scrollBy({left:step*count*direction,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    };
    group.append(button);
    return button;
  });
  const update=()=>{
    const end=cards.scrollWidth-cards.clientWidth;
    group.hidden=end<=1;
    controls[0].disabled=cards.scrollLeft<=1;
    controls[1].disabled=cards.scrollLeft>=end-1;
  };
  heading.append(group);
  cards.addEventListener('scroll',update,{passive:true});
  const observer=new ResizeObserver(()=>cards.isConnected?update():observer.disconnect());
  observer.observe(cards);
}
