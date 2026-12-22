import {PlaybackOutput} from './wifi-output.js';
export function installConnect(remote){
 const dialog=document.createElement('dialog');
 dialog.className='connect-dialog';
 dialog.setAttribute('aria-label','Проигрывать через');
 dialog.innerHTML='<header><strong>Проигрывать через</strong><button aria-label="Закрыть">×</button></header>';
 document.body.append(dialog);
 
 const close=()=>dialog.close();
 dialog.querySelector('button').onclick=close;
 dialog.onclick=e=>{if(e.target===dialog){const b=dialog.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)close();}};
 const attach=(anchor,id,cls)=>{
  if(!anchor)return;
  const btn=document.createElement('button');
  btn.className=cls+' connect-trigger';btn.id=id;btn.title='Проигрывать через';
  btn.setAttribute('aria-label',btn.title);btn.setAttribute('aria-haspopup','dialog');
  btn.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1M6 21h5m-2-4v4"/><rect x="14" y="9" width="8" height="13" rx="1.8"/><path d="M17.5 19h1"/></svg>';
  btn.onclick=e=>{e.stopPropagation();dialog.showModal();output.sampleVolume();remote.render();};
  anchor.before(btn);
 };
 attach(document.getElementById('btnCinema')||document.getElementById('btnToggleQueue'),'btnConnect','control-btn');
 attach(document.getElementById('btnMobileFsOptions'),'btnMobileConnect','mobile-fs-btn');
 dialog.onclose=()=>remote.stopPreview();
 const output=remote.output=new PlaybackOutput(remote);
 output.install();
 const phone=remote.sync.phone;
 const device=phone?'Компьютер':'Телефон';
 const local=phone?'Телефон':'Компьютер';
 let pinned=localStorage.getItem('playerium-output-peer');
 remote.selectedPeer=()=>{
  if(!remote.peers.has(pinned)){
   const peer=remote.peers.keys().next().value;
   if(!peer)return null;
   pinned=peer;localStorage.setItem('playerium-output-peer',peer);
  }
  return pinned;
 };
 const body=document.createElement('div');
 body.className='output-controls';
 body.innerHTML='<div class="outputs"><button data-take></button><button data-send></button></div>'+
  '<label><span>Громкость</span><output></output><input type="range" min="0" max="100" step="1" data-volume aria-label="Громкость"></label>';
 dialog.append(body);
 const here=body.querySelector('[data-take]'),there=body.querySelector('[data-send]');
 const slider=body.querySelector('input'),percent=body.querySelector('output');
 here.textContent=local;there.textContent=device;
 here.onclick=()=>{
  if(output.following)remote.command(output.following,'take');
 };
 there.onclick=()=>{
  const peer=remote.selectedPeer();
  if(peer&&!output.following)remote.handoff(peer);
 };
 slider.oninput=()=>{percent.textContent=slider.value+'%';output.setVolume(Number(slider.value)/100);};
 slider.onpointerdown=()=>slider.dataset.drag='1';
 slider.onchange=slider.onblur=slider.onpointercancel=slider.onpointerup=()=>delete slider.dataset.drag;
 remote.render=()=>{
  const following=!!output.following;
  for(const btn of document.querySelectorAll('.connect-trigger'))btn.classList.toggle('active',following);
  if(!dialog.open)return;
  const peer=remote.selectedPeer();
  if(peer&&peer!==remote.previewPeer)remote.preview();
  here.setAttribute('aria-pressed',String(!following));
  there.setAttribute('aria-pressed',String(following));
  there.disabled=!peer||(!following&&(!remote.hash(remote.player.currentTrack)||!!remote.out));
  here.disabled=following&&!remote.peers.get(peer)?.state?.h;
  if(!slider.dataset.drag){
   slider.value=Math.round(100*output.view.volume);
   percent.textContent=slider.value+'%';
  }
 };
 setInterval(()=>{if(dialog.open)remote.render();},400);
}
