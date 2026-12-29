import {catalogArtists,artistResults,belongsToArtist,popularityScore} from './music-artists.js';
import {normalizeSearch,audioCandidate,mergeSongs,sameRecording,isVariant} from './music-match.js';
import {youtubeMusicEntries} from './music-youtube.js';
import {searchArchive} from './music-archive.js';
import {recordingSources,songLookup} from './music-recordings.js';
import {installCoverRepair} from './cover-repair.js';
const searchProviders=['youtubeMusic','soundcloud','youtubeAudio'];
const catalogProviders=['itunes','itunesUA','deezer','astra','musicbrainz','archive','audius','bandcamp','muzend','musify','topmusicua','miyzvuk'];
function tuneArtist(value){
  const key=normalizeSearch(value);
  if(/^motorrolla( |$)/.test(key))return '70125-motor-rolla';
  if(/^nochnye snaipery( |$)/.test(key))return '12764-nochnye-snajpery';
  return null;
}

function directTracks(provider,html){
  if(typeof html!=='string')return [];
  // A template keeps images and scripts from the catalog inert.
  const template=document.createElement('template');
  template.innerHTML=html;
  const astra=provider==='astra';
  const rows=template.content.querySelectorAll(astra?'[data-track][data-audio]':'li.track[data-mp3]');
  const tracks=[];
  for(const row of rows){
    const title=(astra?row.dataset.title:row.querySelector('.playlist-name em')?.textContent)?.trim();
    const artist=(astra?row.dataset.artist:row.querySelector('.playlist-name b')?.textContent)?.trim();
    if(!title||!artist)continue;
    let duration,url;
    if(astra){
      if(!/^[\w-]{32,1536}$/.test(row.dataset.audio)||!/^\d{1,3}:[0-5]\d$/.test(row.dataset.duration))continue;
      duration=row.dataset.duration.split(':').reduce((n,v)=>n*60+Number(v),0);
      url='https://mp3astra.com/mp3/'+row.dataset.audio;
    }else{
      duration=Number(row.dataset.duration)/1000;
      url=row.dataset.mp3;
      if(!/^https:\/\/stream\.get-tune\.net\/file\/\d+\/[\w-]+\/[\w().-]+\.mp3$/.test(url))continue;
    }
    if(!(duration>0&&duration<=1800))continue;
    tracks.push({title,artist,duration,catalog:true,official:false,sources:[{provider,url,title,artist,duration,official:false}]});
  }
  return tracks;
}

export function catalogTracks(provider,data) {
  if(provider==='astra'||provider==='gettune')return directTracks(provider,data);
  if(provider==='archive')return data;
  if(provider==='miyzvuk') {
    const dom=new DOMParser().parseFromString(data,'text/html');
    return [...dom.querySelectorAll('[data-src][data-title][data-subtitle][data-duration]')].flatMap(item=>{
      let url;try {
        const player=new URL(item.getAttribute('data-src'),'https://miyzvuk.net');
        if(player.origin!=='https://miyzvuk.net'||player.pathname!=='/engine/go.php')return [];
        url=new URL(atob(player.searchParams.get('url')||''));
      }catch{return [];}
      if(url.origin!=='https://miyzvuk.net'||url.username||url.password||url.search||url.hash||!/^\/uploads\/public_files\/[^?#]+\.mp3$/i.test(url.pathname))return [];
      const title=item.getAttribute('data-title'),artist=item.getAttribute('data-subtitle'),time=item.getAttribute('data-duration');
      if(!title||!artist||!/^\d+:\d{2}$/.test(time))return [];
      const duration=time.split(':').reduce((n,v)=>n*60+Number(v),0);
      return [{title,artist,duration,catalog:true,official:false,sources:[{provider,url:url.href,title,artist,duration,official:false}]}];
    });
  }
  if(provider==='musify'||provider==='topmusicua') {
    const dom=new DOMParser().parseFromString(data,'text/html');
    const items=provider==='musify'?[...dom.querySelectorAll('.tracklist__row[data-artist][data-name]')]:[...dom.querySelectorAll('main .ua-play[data-src][data-title]')].filter(item=>!item.closest('aside'));
    return items.flatMap(item=>{
      let artist,title,rawURL,time;
      if(provider==='musify') {
        artist=item.getAttribute('data-artist');title=item.getAttribute('data-name');rawURL=item.querySelector('[data-url]')?.getAttribute('data-url');time=item.querySelector('[data-duration]')?.getAttribute('data-duration');
      }else {
        const label=item.getAttribute('data-title')||'',split=label.match(/^(.*?)\s[-–—]\s(.+)$/);if(!split)return [];
        artist=split[1];title=split[2];rawURL=item.getAttribute('data-src');
        time=item.closest('.music')?.querySelector('.info')?.textContent?.match(/\b\d+:\d{2}\b/)?.[0];
      }
      let url;try{url=new URL(rawURL,provider==='musify'?'https://musify.club':'https://topmusicua.com');}catch{return [];}
      const valid=provider==='musify'?url.hostname==='musify.club'&&/^\/track\/pl\/\d+\/[^/?#]+\.mp3$/i.test(url.pathname):url.hostname==='topmusicua.com'&&/^\/uploads\/files\/[^?#]+\.mp3$/i.test(url.pathname);
      if(!valid||url.protocol!=='https:'||url.search||url.hash||url.username||url.password||url.port||!artist||!title)return [];
      const duration=time?time.split(':').reduce((n,v)=>n*60+Number(v),0):0;
      return [{title,artist,duration,catalog:true,official:false,sources:[{provider,url:url.href,title,artist,duration,official:false}]}];
    });
  }
  if(provider==='muzend') {
    const dom=new DOMParser().parseFromString(data,'text/html');
    return [...dom.querySelectorAll('[data-track][data-title][data-artist]')].flatMap(item=>{
      const url=item.getAttribute('data-track'),title=item.getAttribute('data-title'),artist=item.getAttribute('data-artist');
      if(!/^https:\/\/muzend\.net\/uploads\/music\/[^?#]+\.mp3$/i.test(url||'')||!title||!artist)return [];
      const time=item.querySelector('.track-time')?.textContent?.trim().split(':').map(Number),duration=time?.length===2?time[0]*60+time[1]:0;
      return [{title,artist,duration,catalog:true,official:false,sources:[{provider,url,title,artist,duration,official:false}]}];
    });
  }
  if(provider.startsWith('itunes'))return (data?.results||[]).filter(t=>t.trackName).map(t=>({title:t.trackName,artist:t.artistName,album:t.collectionName,collectionId:t.collectionId,disc:t.discNumber,itunesArtistId:t.artistId,year:t.releaseDate?.slice(0,4),duration:t.trackTimeMillis/1000,trackNo:t.trackNumber,genre:t.primaryGenreName,pictureUrl:t.artworkUrl100?.replace('100x100bb','1200x1200bb'),pictureUrls:[t.artworkUrl100?.replace('100x100bb','1200x1200bb'),t.artworkUrl100].filter(Boolean),official:true,catalog:true,sources:[]}));
  if(provider==='deezer'||provider==='deezerArtistTop')return (data?.data||[]).map(t=>({title:t.title,artist:t.artist?.name,album:t.album?.title,deezerAlbumId:t.album?.id,trackNo:t.track_position,disc:t.disk_number,artistPortrait:t.artist?.picture_xl||t.artist?.picture_big,deezerArtistId:t.artist?.id,contributors:t.contributors||[],popularity:popularityScore(t),duration:t.duration,pictureUrl:t.album?.cover_xl||t.album?.cover_big,pictureUrls:[t.album?.cover_xl,t.album?.cover_big,t.album?.cover_medium,t.album?.cover].filter(Boolean),isrc:t.isrc,official:true,catalog:true,sources:[]}));
  if(provider==='musicbrainz')return (data.recordings||[]).filter(t=>t['artist-credit']?.length).map(t=>({title:t.title,artist:t['artist-credit'].map(a=>a.name+(a.joinphrase||'')).join(''),year:t['first-release-date']?.slice(0,4)||'',duration:(t.length||0)/1000,isrc:t.isrcs?.[0]||'',official:true,catalog:true,sources:[]}));
  if(provider==='audius')return (data.data||[]).map(t=>({title:t.title,artist:t.user?.name,duration:t.duration,genre:t.genre,pictureUrl:t.artwork?.['480x480'],pictureUrls:Object.values(t.artwork||{}).filter(url=>typeof url==='string'),official:!!t.user?.is_verified,catalog:true,sources:t.permalink?[{provider,url:`https://audius.co${t.permalink.startsWith('/')?'':'/'}${t.permalink}`,official:!!t.user?.is_verified}]:[]}));
  if(provider==='bandcamp') {
    const dom=new DOMParser().parseFromString(data,'text/html');
    return [...dom.querySelectorAll('.searchresult')].map(item=>{
      const a=item.querySelector('.heading a'),artist=item.querySelector('.subhead')?.textContent?.replace(/^\s*by\s+/i,'').trim();
      return {title:a?.textContent?.trim(),artist,pictureUrl:item.querySelector('img')?.src,official:true,catalog:true,sources:a?[{provider,url:a.href.split('?')[0],official:true}]:[]};
    });
  }
  return [];
}
// Hold only the current preview in memory. MediaSource consumes an independent queue.
function progressivePreview(track,start){
  const chunks=[], queue=[];
  let media,buffer,finished=false,failed=false,closed=false;
  function pump(){
    if(closed||media?.readyState!=='open'||buffer?.updating)return;
    try{
      if(failed)media.endOfStream('network');
      else if(queue.length)buffer.appendBuffer(queue.shift());
      else if(finished)media.endOfStream();
    }catch{closed=true;queue.length=0;try{media.endOfStream('decode');}catch{}}
  }
  return {
    chunks,
    push(data){
      const bytes=decodeAudio(data);
      chunks.push(bytes);
      if(!media){
        media=new MediaSource();
        media.addEventListener('sourceclose',()=>{closed=true;queue.length=0;});
        media.addEventListener('sourceopen',()=>{
          buffer=media.addSourceBuffer('audio/mpeg');
          buffer.onupdateend=pump;
          if(track.duration>0)media.duration=Number(track.duration);
          pump();
        },{once:true});
        start({track,blob:media});
      }
      if(!closed){queue.push(bytes);pump();}
    },
    finish(error){finished=true;failed=!!error;pump();}
  };
}

function decodeAudio(value){
  if(Uint8Array.fromBase64)return Uint8Array.fromBase64(value);
  const binary=atob(value),data=new Uint8Array(binary.length);
  for(let i=0;i<data.length;i++)data[i]=binary.charCodeAt(i);
  return data;
}
export class MusicCatalog {
  constructor(library,ui) {
    this.library=library;this.ui=ui;this.pending=new Map();this.downloads=new Map();this.previews=new Map();this.cache=new Map();this.searchRequests=new Set();this.searchVersion=0;this.counter=0;
    this.streams=new Map();
    window.playeriumPreviewChunk=(id,data)=>this.streams.get(id)?.push(data);
    window.onMusicResponse=message=>{
      if(message.chunk)return window.playeriumPreviewChunk(message.id,message.chunk);
      const task=this.pending.get(message.id);if(!task)return;
      clearTimeout(task.timer);this.pending.delete(message.id);
      message.error?task.reject(Error(message.error)):task.resolve(message.data);
    };
    window.electronAPI?.onMusicProgress?.(state=>this.progress(state));
    window.onMusicProgress=state=>this.progress(state);
    library.ensureTrack=track=>this.ensureTrack(track);
    library.previewTrack=track=>this.previewTrack(track);
    installCoverRepair(this,catalogTracks);
  }
  get available(){return !!(window.electronAPI?.musicRequest || window.AndroidBridge?.musicRequest || window.playeriumPreviewMusic?.request);}
  request(operation,payload,search=false,stream) {
    if(!this.available)return Promise.reject(Error('Не удалось получить треки.'));
    const id=`music-${Date.now()}-${++this.counter}`;
    if(stream)this.streams.set(id,stream);
    if(search)this.searchRequests.add(id);
    const task=window.playeriumPreviewMusic?.request?window.playeriumPreviewMusic.request(operation,payload,id):window.electronAPI?.musicRequest?window.electronAPI.musicRequest(operation,payload,id):new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);window.AndroidBridge.cancelMusic?.(id);reject(Error('Не удалось завершить действие. Попробуйте снова.'));},['download','preview','restore'].includes(operation)?660000:90000);
      this.pending.set(id,{resolve,reject,timer});
      try{window.AndroidBridge.musicRequest(id,operation,JSON.stringify(payload));}catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
    });
    return task.finally(()=>{this.searchRequests.delete(id);this.streams?.delete(id);});
  }
  progress(state) {
    for(const row of document.querySelectorAll('[data-track-id]'))if(row.dataset.trackId===state.id){row.dataset.downloading='true';const btn=row.querySelector('.track-download-btn');if(btn){btn.disabled=true;btn.setAttribute('aria-label','Сохранение трека');}}
  }
  archive(query,version){
    return searchArchive(query,(provider,query)=>{
      if(version!=null&&version!==this.searchVersion)throw Error('Поиск изменён');
      return this.request('catalog',{provider,query},version!=null);
    });
  }
  cancelSearch() {
    clearTimeout(this.publishTimer);this.publishTimer=null;
    this.searchVersion++;
    this.pendingSearch=null;
    clearTimeout(this.timer);
    for(const id of this.searchRequests){window.electronAPI?.cancelMusic?.(id);window.AndroidBridge?.cancelMusic?.(id);
      const task=this.pending.get(id);if(task){clearTimeout(task.timer);this.pending.delete(id);task.reject(Error('Поиск изменён'));}
    }
    this.searchRequests.clear();
  }
  submitSearch(){
    clearTimeout(this.timer);
    const run=this.pendingSearch;this.pendingSearch=null;
    return run?.();
  }
  schedule(query,onResults){
    this.cancelSearch();
    query=String(query||'').trim();
    if(!query)return onResults([],false,null);
    const version=this.searchVersion;
    this.pendingSearch=()=>this.searchNow(query,onResults,version);
    this.timer=setTimeout(()=>this.submitSearch(),2000);
  }
  async searchNow(query,onResults,version){
    const original=query;
    const lookup=songLookup(query);
    query=lookup;
    const local=this.library.search(query);
    const genre=normalizeSearch(query);
    const seen=new Set(local.map(t=>t.id));
    if(genre)for(const t of this.library.getTracks?.()||[])if(t.genre&&normalizeSearch(t.genre)===genre&&!seen.has(t.id))local.push(t);
    if(!query || query.length<2 || !this.available){onResults(local,false,null);return;}
    const cached=this.cache.get(original.toLocaleLowerCase());
    if(cached && Date.now()-cached.time<300000){const tracks=mergeSongs(cached.groups,query,local);onResults(tracks,false,null,artistResults(cached.artists||[],tracks,query),cached.albums||[]);return;}
    const known=recordingSources(query);
    onResults(mergeSongs([known],query,local),true,null);
    {
      const groups=[known],artists=[],albums=[];let successes=known.length?1:0;
      const publish=()=>{
        if(version!==this.searchVersion||this.publishTimer)return;
        this.publishTimer=setTimeout(()=>{
          this.publishTimer=null;
          if(version!==this.searchVersion)return;
          const rows=mergeSongs(groups,query,local);
          onResults(rows,true,null,artistResults(artists,rows,query),albums);
        },260);
      };
      const providers=[...catalogProviders.slice(0,3),'itunesAlbums','deezerArtists','itunesArtists',...catalogProviders.slice(3),...searchProviders];
      const searches=providers.map(provider=>[provider,lookup]);
      const tune=tuneArtist(lookup);
      if(tune)searches.splice(5,0,['gettune',tune]);
      // Try a Latin spelling on two fast metadata services, without duplicating downloads.
      const translit=normalizeSearch(lookup);
      if(/[а-яёіїєґ]/iu.test(lookup)&&translit.length>=4&&translit!==lookup){
        searches.push(['itunes',translit],['deezer',translit]);
      }
      // Bound the number of simultaneous native requests, especially helper processes on PC.
      const worker=async()=>{
       while(searches.length&&version===this.searchVersion){
        const [provider,term]=searches.shift();
        try {
          const data=provider==='archive'?await this.archive(lookup,version):await this.request(searchProviders.includes(provider)?'search':'catalog',{provider,query:term},true);
          if(version!==this.searchVersion)return;
          if(provider==='itunesAlbums'){
            for(const a of data.results||[])if(a.collectionId&&a.collectionName&&a.artistName)albums.push({
              name:a.collectionName,artist:a.artistName,collectionId:a.collectionId,count:a.trackCount,
              year:a.releaseDate?.slice(0,4),pictureUrl:a.artworkUrl100?.replace('100x100bb','800x800bb')
            });
            successes++;publish();continue;
          }
          if(provider.endsWith('Artists')){artists.push(catalogArtists(provider,data));successes++;publish();continue;}
          const tracks=searchProviders.includes(provider)?(provider==='youtubeMusic'?youtubeMusicEntries(data):(data.entries||[])).map(e=>audioCandidate(e,provider)).filter(Boolean):catalogTracks(provider,data).map(t=>({...t,metadataScore:['itunes','itunesUA','deezer'].includes(provider)?3:2}));
          groups.push(tracks);successes++;
          if(tracks.length)publish();
        }catch{}
       }
      };
      await Promise.allSettled(Array.from({length:5},worker));
      if(version!==this.searchVersion)return;
      clearTimeout(this.publishTimer);this.publishTimer=null;
      if(this.cache.size>=30)this.cache.delete(this.cache.keys().next().value);
      if(version===this.searchVersion&&successes)this.cache.set(original.toLocaleLowerCase(),{time:Date.now(),groups,artists,albums});
      if(version===this.searchVersion)onResults(mergeSongs(groups,query,local),false,successes?null:'Не удалось получить результаты. Попробуйте снова.',artistResults(artists,groups.flat(),query),albums);
    }
  }
  async artistProfile(artist) {
    const local=this.library.getTracks().filter(t=>belongsToArtist(t,artist));
    if(!this.available)return {artist,tracks:local,offline:true};
    const key='artist:'+String(artist.deezerId||artist.itunesId||artist.name);
    const cached=this.cache.get(key);if(cached&&Date.now()-cached.time<300000)return cached.profile;
    let detail={...artist};
    if(!detail.deezerId||!detail.itunesId){
      const missing=[...(!detail.deezerId?['deezerArtists']:[]),...(!detail.itunesId?['itunesArtists']:[])];
      const found=await Promise.allSettled(missing.map(async provider=>artistResults([catalogArtists(provider,await this.request('catalog',{provider,query:artist.name}))],[],artist.name).find(a=>a.name.toLocaleLowerCase()===artist.name.toLocaleLowerCase())));
      for(const r of found)if(r.status==='fulfilled'&&r.value)detail={...detail,...r.value};
    }
    const requests=[['itunes',detail.name],['itunesUA',detail.name],['deezer',`artist:"${detail.name.replace(/"/g,'')}"`]];
    requests.push(['astra',detail.name]);
    const tune=tuneArtist(detail.name);
    if(tune)requests.push(['gettune',tune]);
    if(detail.deezerId)requests.push(['deezerArtistTop',String(detail.deezerId)]);
    if(detail.itunesId)requests.push(['itunesArtistTracks',String(detail.itunesId)]);
    const responses=await Promise.allSettled(requests.map(async([provider,query])=>catalogTracks(provider,await this.request('catalog',{provider,query})).map(t=>({...t,metadataScore:3}))));
    const groups=responses.filter(r=>r.status==='fulfilled').map(r=>r.value.filter(t=>belongsToArtist(t,detail)));
    const tracks=mergeSongs(groups,detail.name,local,true).sort((a,b)=>(b.popularity||0)-(a.popularity||0)),offline=!responses.some(r=>r.status==='fulfilled');
    const profile={artist:detail,tracks,offline};if(!offline)this.cache.set(key,{time:Date.now(),profile});return profile;
  }
  async previewTrack(track){
    const existing=this.library.getTracks().find(t=>sameRecording(t,track));
    if(existing)return {track:existing};
    if(this.previews.has(track.id))return this.previews.get(track.id);
    if(this.lastPreview?.track.id===track.id)return this.lastPreview;
    let start;
    const early=new Promise(resolve=>{start=resolve;});
    const stream=globalThis.MediaSource?.isTypeSupported('audio/mpeg')?progressivePreview(track,start):null;
    const done=this.resolveRecording(track,true,stream).then(result=>{
      stream?.finish();
      if(result.cacheToken){
        (this.tokens??=new Map()).set(track.id,result.cacheToken);
        this.lastPreview=result;
        const token=result.cacheToken,id=track.id;
        setTimeout(()=>{
          if(this.tokens.get(id)===token)this.tokens.delete(id);
          if(this.lastPreview?.cacheToken===token)this.lastPreview=null;
        },299000);
      }
      return result;
    },error=>{stream?.finish(error);throw error;}).finally(()=>this.previews.delete(track.id));
    this.previews.set(track.id,done);
    return Promise.race([early,done]);
  }
  async ensureTrack(track) {
    if(!track?.catalog)return track;
    const existing=this.library.getTracks().find(t=>sameRecording(t,track));if(existing)return existing;
    if(this.downloads.has(track.id))return this.downloads.get(track.id);
    const task=(async()=>{
      await this.previews?.get(track.id)?.catch(()=>{});
      return this.resolveRecording(track,false);
    })();
    this.downloads.set(track.id,task);this.progress({id:track.id});
    try{return await task;}finally{
      this.downloads.delete(track.id);
      for(const row of document.querySelectorAll('[data-track-id]'))if(row.dataset.trackId===track.id){
        delete row.dataset.downloading;
        const btn=row.querySelector('.track-download-btn');
        if(btn){btn.disabled=false;btn.setAttribute('aria-label','Скачать '+track.title);}
      }
    }
  }
  async resolveRecording(track,preview,stream) {
      const details=!preview&&!track.pictureUrl?Promise.allSettled(['itunes','itunesUA'].map(async provider=>{
        const data=await this.request('catalog',{provider,query:track.artist+' '+track.title});
        return catalogTracks(provider,data).find(t=>sameRecording(track,t));
      })):Promise.resolve([]);
      const lyrics=!preview&&this.lyrics?this.lyrics.lookup(track).catch(()=>null):null;
      const enriched=Promise.all([details,lyrics]).then(([metadata,text])=>{
        const result={...track};
        for(const {value} of metadata)if(value)for(const field of ['album','year','trackNo','genre','isrc','pictureUrl','duration']){
          if(!result[field]&&value[field])result[field]=value[field];
        }
        if(text)result.lyricsData={plain:text.plain,synced:text.synced};
        return result;
      });
      let sources=[...(track.sources||[]),...recordingSources(`${track.artist} ${track.title}`).filter(t=>sameRecording(track,t)).flatMap(t=>t.sources)],saved,lastError,discoveryError;
      const attempted=new Set();
      const priority={astra:0,gettune:0,archive:0,audius:0,bandcamp:1,soundcloud:2,youtubeMusic:3,youtubeAudio:4,muzend:5,musify:6,topmusicua:7,miyzvuk:8};
      const folder=[...this.library.folders].reverse().find(f=>!f.source.startsWith('web:') && f.source!=='android-files');
      const save=async()=>{
        sources=[...new Map(sources.filter(s=>!attempted.has(s.url)).map(s=>[s.url,s])).values()].sort((a,b)=>(priority[a.provider]??9)-(priority[b.provider]??9)||Number(b.official)-Number(a.official));
        if(!sources.length)return;
        if(!preview)track=await enriched;
        for(let offset=0;offset<sources.length&&!saved;offset+=8) {
          const batch=sources.slice(offset,offset+8);
          try{saved=await this.request(preview?'preview':'download',{track:{...track,sources:batch},folderSource:folder?.source||null,stream:!!stream,keep:preview},false,stream);}
          catch(error){if(stream?.chunks.length)throw error;lastError=error;if(/папк|доступ к папке|места|компонент|Android 7/i.test(error.message))throw error;}
          finally{for(const source of batch)attempted.add(source.url);}
        }
      };
      // Consume the first usable response, keeping exactly one writer per track.
      const raceSources=async jobs=>{
        const pending=new Map(jobs.map((job,i)=>[i,job.then(list=>({i,list}),error=>({i,error}))]));
        while(!saved&&pending.size){
          const {i,list,error}=await Promise.race(pending.values());
          pending.delete(i);
          if(error){discoveryError=error;continue;}
          if(!list.length)continue;
          sources.push(...list);
          await save();
        }
      };
      const resolve=(providers,extra=Promise.resolve([]))=>raceSources([extra,...providers.map(async provider=>{
        const catalog=!searchProviders.includes(provider);
        const find=async query=>{
          const data=provider==='archive'?await this.archive(query):await this.request(catalog?'catalog':'search',{provider,query});
          if(saved)return [];
          const candidates=catalog?catalogTracks(provider,data):(provider==='youtubeMusic'?youtubeMusicEntries(data):(data.entries||[])).map(e=>audioCandidate(e,provider)).filter(Boolean);
          return candidates.filter(t=>!isVariant(t.rawTitle||t.title,track.title)&&sameRecording(track,t)).flatMap(t=>t.sources);
        };
        const matches=await find(track.artist+' '+track.title);
        return saved||matches.length?matches:find(track.title);
      })]);
      // Prefer independent artist catalogs before waiting for restricted video services.
      const cacheToken=!preview&&this.tokens?.get(track.id);
      if(cacheToken){
        track=await enriched;
        saved=await this.request('download',{track,cacheToken,folderSource:folder?.source||null});
      }
      if(!saved&&sources.length)await save();
      if(!saved){
        const tune=tuneArtist(track.artist);
        // Some search pages exist only for the artist, not the combined query.
        const pages=[['astra',track.artist]];
        if(tune)pages.push(['gettune',tune]);
        const collect=async ([provider,query])=>{
          const html=await this.request('catalog',{provider,query});
          if(saved)return [];
          return catalogTracks(provider,html).filter(t=>sameRecording(track,t)).flatMap(t=>t.sources);
        };
        let haveTune=false;
        await raceSources(pages.map(async page=>{
          const list=await collect(page);
          if(page[0]==='gettune')haveTune=true;
          return list;
        }));
        if(!saved){
          const more=async()=>{
            if(!haveTune)return [];
            for(let page=2;page<=(tune.startsWith('70125-')?9:8)&&!saved;page++){
              const list=await collect(['gettune',tune+'/page/'+page]);
              if(list.length)return list;
            }
            return [];
          };
          await resolve(['archive','audius','bandcamp','muzend','musify','topmusicua','miyzvuk'],more());
        }
      }
      if(!saved)await resolve(searchProviders);
      if(!saved)throw lastError||discoveryError||Error('Не удалось найти доступную полную запись.');
      if(preview){
        const types={mp3:'audio/mpeg',m4a:'audio/mp4',ogg:'audio/ogg',opus:'audio/ogg',flac:'audio/flac',wav:'audio/wav',aac:'audio/aac'};
        const chunks=[];
        // Android returns bounded chunks to avoid a single large WebView message.
        if(saved.streamed){
          if(!stream||stream.chunks.reduce((n,b)=>n+b.length,0)!==saved.size)throw Error('Неполная запись');
          chunks.push(...stream.chunks);
        }else if(saved.token){
          let offset=0;
          while(offset<saved.size){
            const part=await this.request('previewChunk',{token:saved.token,offset});
            const bytes=decodeAudio(part.audio);
            if(!bytes.length)throw Error('Неполная запись');
            chunks.push(bytes);offset+=bytes.length;
          }
        }else if(saved.audio){
          for(let i=0;i<saved.audio.length;i+=262144){
            chunks.push(decodeAudio(saved.audio.slice(i,i+262144)));
            if(chunks.length%8===0)await new Promise(r=>setTimeout(r,0));
          }
        }else throw Error('Прослушивание недоступно для этой записи');
        return {track,cacheToken:saved.cacheToken,blob:new Blob(chunks,{type:types[saved.ext]||'audio/mpeg'})};
      }
      const added=await this.library.addDownloaded(saved,track);
      await this.repairCover(added).catch(()=>{});
      this.cache.clear();this.ui.renderSidebar();return added;
  }
  async restore(){if(!this.available)return;try{for(let file of await this.request('restore',{})){
    if(window.AndroidBridge && !this.library.getTracks().some(t=>t.sourceKey===file.uri))file=await this.request('describe',{downloadId:file.downloadId});
    await this.library.addDownloaded(file,null);
  }}catch{}}
  async removeTrack(track, { libraryOnly = false, refresh = true } = {}) {
    if(this.downloads.size && this.downloads.has(track.id))return;
    if(this.ui.player.currentTrack?.id===track.id)this.ui.player.stopTrack?.();
    if(track.downloadId && !libraryOnly){
      try{await this.request('delete',{downloadId:track.downloadId});}
      catch(error){if(!track.unavailable)throw error;}
    }
    await this.library.removeTrack(track.id);
    this.ui.player.removeTrack?.(track.id);this.cache.clear();
    if(refresh){this.ui.refreshCurrentView();this.ui.renderSidebar();}
  }
}
