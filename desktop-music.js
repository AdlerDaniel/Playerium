const fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process');
const {constants}=require('node:fs');
const {isInside}=require('./desktop-files');
const {embedMp3Lyrics}=require('./desktop-tags');
const {fetchLyricsPage}=require('./desktop-lyrics');
const PROVIDERS=new Set(['youtubeMusic','youtubeAudio','soundcloud']);
const FULL_AUDIO='bestaudio[format_id!*=preview][ext=m4a]/bestaudio[format_id!*=preview]/best[format_id!*=preview]';
// Electron's request stream also settles errors that can leave net.fetch pending.
function createNativeFetcher(net,page=false) {
  return (url,{signal}={})=>new Promise((resolve,reject)=>{
    const request=net.request({url,redirect:'manual',credentials:'omit'});let response,failed=false,redirects=0;
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
    const fail=error=>{if(failed)return;failed=true;cleanup();reject(error);if(response)response.destroy(error);request.abort();};
    const abort=()=>fail(Error('Не удалось завершить загрузку.'));
    const timer=setTimeout(()=>fail(Error('Не удалось соединиться с аудиосервисом. Время ожидания истекло.')),15000);
    request.on('close',cleanup);request.on('error',fail);request.on('abort',abort);
    request.on('login',(_details,callback)=>callback());
    request.on('redirect',(_status,_method,target)=>{
      let next;try{next=new URL(target);}catch{return fail(Error('Недопустимый адрес записи'));}
      if(++redirects>10||next.protocol!=='https:'||next.username||next.password||next.port)return fail(Error('Недопустимый адрес записи'));
      request.followRedirect();
    });
    request.on('response',incoming=>{
      response=incoming;clearTimeout(timer);incoming.on('error',()=>{});
      if(incoming.statusCode!==200||!(page?/^text\/html\b/i:/^audio\//i).test(incoming.headers['content-type']||''))return fail(Error('Не удалось получить полную запись.'));
      resolve({ok:true,status:incoming.statusCode,headers:{get:name=>incoming.headers[name.toLowerCase()]||null},body:incoming,text:async()=>{const chunks=[];let size=0;for await(const chunk of incoming){size+=chunk.length;if(size>4*1024*1024){fail(Error('Некорректный ответ'));throw Error('Некорректный ответ');}chunks.push(chunk);}return Buffer.concat(chunks).toString('utf8');}});
    });
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();else request.end();
  });
}
function createAudioFetcher(net){return createNativeFetcher(net);}
function createPageFetcher(net){return createNativeFetcher(net,true);}
function sourceURL(value) {
  const u=new URL(value);
  const h=u.hostname.toLowerCase();
  if(/^https:\/\/(?:mp3astra\.com\/mp3\/[\w-]{32,1536}|stream\.get-tune\.net\/file\/\d+\/[\w-]+\/[\w().-]+\.mp3)$/.test(u.href))return u.href;
  if(h==='hit.music2019.su'&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&/^\/track\/\d+$/.test(u.pathname))return u.href;
  if(['muzend.net','musify.club','topmusicua.com','miyzvuk.net'].includes(h)&&(u.search||u.hash))throw Error('Недопустимая запись');
  if(u.protocol!=='https:'||u.username||u.password||u.port || !(h==='www.youtube.com'||h==='music.youtube.com'||h==='youtube.com'||h==='youtu.be'||h==='soundcloud.com'||h.endsWith('.bandcamp.com')||h==='audius.co'||h==='archive.org'||(h==='muzend.net'&&/^\/uploads\/music\/[^?#]+\.mp3$/i.test(u.pathname)&&!u.search)||(h==='musify.club'&&/^\/track\/pl\/\d+\/[^/?#]+\.mp3$/i.test(u.pathname)&&!u.search)||(h==='miyzvuk.net'&&/^\/uploads\/public_files\/[^?#]+\.mp3$/i.test(u.pathname)&&!u.search&&!u.hash)||(h==='topmusicua.com'&&/^\/uploads\/files\/[^?#]+\.mp3$/i.test(u.pathname)&&!u.search)))throw Error('Недопустимая запись');
  return u.href;
}
async function hitMusicInfo(page,fetcher) {
  const response=await fetcher(page,{signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('Не удалось получить запись.');
  const text=await response.text();if(text.length>4*1024*1024)throw Error('Некорректный ответ');
  const raw=text.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i)?.[1];
  const decode=value=>String(value||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#(?:x([\da-f]+)|(\d+));/gi,(_,hex,decimal)=>String.fromCodePoint(parseInt(hex||decimal,hex?16:10)));
  const label=decode(raw).replace(/\s+-\s+Скачать.*$/i,'');const split=label.match(/^(.*?)\s[-–—]\s(.+)$/);
  const value=decode(text.match(/\bmp3source="([^"]+)"/i)?.[1]);let url;try{url=new URL(value);}catch{throw Error('Не удалось получить полную запись.');}
  if(!split||url.origin!=='https://cdn.music2019.su'||!/^\/{1,2}$/.test(url.pathname)||url.hash||[...url.searchParams.keys()].some(key=>key!=='h')||!/^[-\w]{32,1024}(?:\\{2})?$/.test(url.searchParams.get('h')||''))throw Error('Недопустимая запись');
  return {id:new URL(page).pathname.split('/').at(-1),title:split[2],artist:split[1],url:url.href,ext:'mp3',extractor:'generic',webpage_url:page};
}
function catalogURL(provider,query) {
  const q=encodeURIComponent(query);
  switch(provider) {
    case 'astra':return 'https://mp3astra.com/catalog/song/'+q.replace(/%20/g,'+').replace(/'/g,'%27');
    case 'gettune':
      if(!/^\d+-[a-z0-9-]+(?:\/page\/[1-9]\d?)?$/.test(query))throw Error('Недопустимый исполнитель');
      return 'https://get-tune.net/song/'+query+'/';
    case 'archive':return 'https://archive.org/advancedsearch.php?q='+encodeURIComponent('mediatype:audio AND (title:('+query+') OR creator:('+query+'))')+'&fl[]=identifier&rows=4&output=json';
    case 'archiveFiles':
      if(!/^[a-zA-Z0-9][\w.-]{0,149}$/.test(query))throw Error('Недопустимый запрос');
      return 'https://archive.org/metadata/'+query;
    case 'itunesAlbums':return `https://itunes.apple.com/search?term=${q}&entity=album&limit=18&country=US`;
    case 'itunesAlbumTracks':if(!/^\d{1,20}$/.test(query))throw Error('Недопустимый альбом');return `https://itunes.apple.com/lookup?id=${query}&entity=song&limit=200&country=US`;
    case 'deezerAlbumTracks':if(!/^[0-9]{1,20}$/.test(query))throw Error('Недопустимый альбом');return 'https://api.deezer.com/album/'+query+'/tracks?limit=200';
    case 'deezerArtists':return `https://api.deezer.com/search/artist?q=${q}&limit=25`;
    case 'itunesArtists':return `https://itunes.apple.com/search?term=${q}&entity=musicArtist&limit=25&country=US`;
    case 'deezerArtistTop':if(!/^\d{1,20}$/.test(query))throw Error('Недопустимый запрос');return `https://api.deezer.com/artist/${query}/top?limit=100`;
    case 'itunesArtistTracks':if(!/^\d{1,20}$/.test(query))throw Error('Недопустимый запрос');return `https://itunes.apple.com/lookup?id=${query}&entity=song&limit=200&country=US`;
    case 'itunes':return `https://itunes.apple.com/search?term=${q}&entity=song&limit=35&country=US`;
    case 'itunesUA':return `https://itunes.apple.com/search?term=${q}&entity=song&limit=35&country=UA`;
    case 'deezer':return `https://api.deezer.com/search?q=${q}&limit=35`;
    case 'musicbrainz':return `https://musicbrainz.org/ws/2/recording/?query=${q}&fmt=json&limit=20`;
    case 'audius':return `https://discoveryprovider.audius.co/v1/tracks/search?query=${q}&limit=20&app_name=Playerium`;
    case 'bandcamp':return `https://bandcamp.com/search?q=${q}&item_type=t`;
    case 'muzend':return `https://muzend.net/index.php?do=search&subaction=search&story=${q}`;
    case 'musify':return `https://musify.club/en/search?SearchText=${q}`;
    case 'miyzvuk':return `https://miyzvuk.net/index.php?do=search&subaction=search&story=${q}`;
    case 'topmusicua':return `https://topmusicua.com/index.php?do=search&subaction=search&story=${q}`;
    default:throw Error('Недопустимый запрос');
  }
}
function downloadError(error) {
  const message=String(error?.message||'');
  if(/^(Не удалось|Полная версия|Полная запись|Аудиосервис|Недостаточно|Нет доступа|Не найден)/.test(message))return message;
  if(/ENOSPC|no space/i.test(message))return 'Недостаточно места для сохранения трека.';
  if(/EACCES|EPERM|permission denied/i.test(message))return 'Нет доступа к папке музыки. Выберите её ещё раз.';
  if(/DRM|protected|premium|subscription|only.*preview/i.test(message))return 'Полная запись защищена от скачивания. Другую доступную запись найти не удалось.';
  if(/403|429|451|geo.?restrict|not available in your|sign in|captcha|blocked/i.test(message))return 'Аудиосервис ограничил доступ к этой записи. Попробуйте другую сеть или VPN.';
  if(/timeout|timed out|network|connection|resolve|certificate|tunnel|SSL/i.test(message))return 'Не удалось соединиться с аудиосервисом. Проверьте сеть и настройки VPN.';
  if(/ENOENT|ffmpeg.*not found/i.test(message))return 'Не найден компонент загрузки. Обновите Playerium.';
  return 'Полная версия этой записи недоступна для скачивания. Попробуйте позже.';
}
class DesktopMusic {
  constructor({app,fetcher=fetch,audioFetcher=fetcher,pageFetcher=fetcher,authorize,onRoot=async()=>{},onProgress=()=>{},resolveFile=async()=>null}) {
    Object.assign(this,{app,fetcher,audioFetcher,pageFetcher,authorize,onRoot,onProgress,resolveFile});this.active=new Map();this.pending=new Map();this.requests=new Map();
    this.tools=app.isPackaged?path.join(process.resourcesPath,'music-tools'):path.join(__dirname,'build/music-tools');
    this.manifestFile=path.join(app.getPath('userData'),'music-downloads.json');this.manifest=null;this.storeChain=Promise.resolve();
  }
  async records(){
    if(!this.loadingRecords)this.loadingRecords=(async()=>{
      try{this.manifest=JSON.parse(await fs.readFile(this.manifestFile,'utf8'));}catch{this.manifest={};}
      let changed=false;
      for(const record of Object.values(this.manifest)) {

      }
      if(changed)await this.saveRecords();
      return this.manifest;
    })();
    return this.loadingRecords;
  }
  async saveRecords(){this.storeChain=this.storeChain.catch(()=>{}).then(async()=>{const temp=this.manifestFile+'.new';await fs.writeFile(temp,JSON.stringify(this.manifest));await fs.rename(temp,this.manifestFile);});return this.storeChain;}
  async cleanSidecar(record) {
    const sidecar=record.fullPath+'.playerium.json';
    if(path.dirname(record.fullPath)!==record.folderSource || await this.authorize(sidecar).catch(()=>null)!==sidecar)return;
    try {
      if((await fs.stat(sidecar)).size>1024*1024)return;
      const metadata=JSON.parse(await fs.readFile(sidecar,'utf8'));

    }catch{}
  }
  async tagDirectMp3(input,info,id) {
    const folder=path.dirname(input),output=path.join(folder,'audio.mp3');
    // Only local, already validated inputs. Copy MPEG frames without re-encoding.
    const args=['-nostdin','-loglevel','error','-y','-protocol_whitelist','file','-f','mp3','-i',input];
    if(info.thumbnail){
      const cover=await this.request('artwork',{url:info.thumbnail},id);
      const image=path.join(folder,cover.type==='image/png'?'cover.png':cover.type==='image/webp'?'cover.webp':'cover.jpg');
      await fs.writeFile(image,Buffer.from(cover.base64,'base64'));
      args.push('-protocol_whitelist','file','-f','image2','-pattern_type','none','-i',image);
    }
    args.push('-map','0:a:0','-c:a','copy','-id3v2_version','3');
    if(info.thumbnail)args.push('-map','1:v:0','-c:v','mjpeg','-disposition:v','attached_pic');
    else args.push('-map','0:v:0?','-c:v','copy');
    for(const [key,value] of Object.entries({title:info.title,artist:info.artist,album:info.album,genre:info.genre,
        date:info.release_year,track:info.track_number,isrc:info.isrc,lyrics_lrc:info.meta_lyrics_lrc})){
      if(value)args.push('-metadata',key+'='+String(value));
    }
    args.push(output);
    await this.run(args,id,30000,true);
    return output;
  }
  run(args,id,timeout=45000,ffmpeg=false) {
    return new Promise((resolve,reject)=>{
      const child=spawn(path.join(this.tools,ffmpeg?'ffmpeg.exe':'yt-dlp.exe'),ffmpeg?args:['--ignore-config','--no-warnings','--impersonate','chrome','--socket-timeout','15','--retries','1','--js-runtimes',`node:${process.execPath}`,'--ffmpeg-location',this.tools,...args],
        {windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:['ignore','pipe','pipe']});
      this.active.set(id,child);let out='',error='';const timer=setTimeout(()=>{this.cancel(id);reject(Error('Не удалось соединиться с аудиосервисом. Время ожидания истекло.'));},timeout);
      child.stdout.on('data',data=>{out+=data;if(out.length>12*1024*1024){out=out.slice(0,12*1024*1024);this.cancel(id);}});
      child.stderr.on('data',data=>{error=(error+data).slice(-3000);});
      const done=()=>{clearTimeout(timer);if(this.active.get(id)===child)this.active.delete(id);};
      child.on('error',e=>{done();reject(e);});
      child.on('close',code=>{done();if(code===0 || (args.includes('--ignore-errors')&&out.trim()))resolve(out.trim());else reject(Error(error || 'Не удалось получить запись'));});
    });
  }
  cancel(id){this.requests.get(id)?.abort();const child=this.active.get(id);if(!child)return;
    if(process.platform==='win32')spawn(path.join(process.env.SystemRoot||'C:\\Windows','System32/taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
    else child.kill();
  }
  async request(operation,payload,id) {
    if(!/^[\w-]{1,100}$/.test(id))throw Error('Недопустимый запрос');
    if(operation==='trimSilence'){
      const file=await this.authorize(payload.filePath);
      const {analyzeTrim}=require('./desktop-waveform');
      return analyzeTrim(path.join(this.tools,'ffmpeg.exe'),file);
    }
    if(operation==='lyricsPage'){
      const controller=new AbortController();this.requests.set(id,controller);
      try{return await fetchLyricsPage(payload,{fetcher:this.fetcher,signal:controller.signal});}finally{this.requests.delete(id);}
    }
    if(operation==='waveform'){const file=await this.authorize(payload.filePath);if(!this.waveforms){const {WaveformAnalyzer}=require('./desktop-waveform');this.waveforms=new WaveformAnalyzer(path.join(this.tools,'ffmpeg.exe'),path.join(this.app.getPath('userData'),'waveforms'));}return this.waveforms.analyze(file);}
    if(operation==='artwork') {
      const valid=value=>{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&['mzstatic.com','dzcdn.net'].some(host=>u.hostname===host||u.hostname.endsWith('.'+host));};
      let url=String(payload.url||'');if(!valid(url))throw Error('Недопустимая обложка');
      const controller=new AbortController();this.requests.set(id,controller);const timer=setTimeout(()=>controller.abort(),15000);
      try {
        for(let redirects=0;redirects<5;redirects++) {
          const response=await fetch(url,{signal:controller.signal,redirect:'manual'});
          if([301,302,303,307,308].includes(response.status)){url=new URL(response.headers.get('location'),url).href;if(!valid(url))throw Error('Недопустимая обложка');continue;}
          const type=response.headers.get('content-type')?.split(';')[0];
          if(!response.ok||!['image/jpeg','image/png','image/webp'].includes(type))throw Error('Некорректная обложка');
          const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>4*1024*1024){controller.abort();throw Error('Некорректная обложка');}chunks.push(chunk);}
          return {base64:Buffer.concat(chunks).toString('base64'),type};
        }
        throw Error('Недопустимая обложка');
      }finally{clearTimeout(timer);this.requests.delete(id);}
    }
    if(operation==='catalog') {
      const query=String(payload.query||'').trim().slice(0,200);if(!query)return null;
      const controller=new AbortController();this.requests.set(id,controller);const timer=setTimeout(()=>controller.abort(),15000);
      try {
        const response=await this.fetcher(catalogURL(payload.provider,query),{signal:controller.signal,headers:{'User-Agent':'Playerium/1.6.0 (https://github.com/AdlerDaniel/Playerium)'}});
        if(!response.ok)throw Error('Не удалось получить результаты');
        const text=await response.text();if(text.length>4*1024*1024)throw Error('Некорректный ответ');
        return ['astra','gettune','bandcamp','muzend','musify','topmusicua','miyzvuk'].includes(payload.provider)?text:JSON.parse(text);
      }finally{clearTimeout(timer);this.requests.delete(id);}
    }
    if(operation==='search') {
      if(!PROVIDERS.has(payload.provider))throw Error('Недопустимый запрос');
      const query=String(payload.query||'').trim().slice(0,200);if(query.length<2)return {entries:[]};
      if(payload.provider==='youtubeMusic') {
        const controller=new AbortController();this.requests.set(id,controller);const timer=setTimeout(()=>controller.abort(),20000);
        try {
          if(!this.musicClientVersion) {
            const home=await this.fetcher('https://music.youtube.com/',{signal:controller.signal});
            if(!home.ok)throw Error('HTTP '+home.status);
            this.musicClientVersion=(await home.text()).match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/)?.[1];
          }
          if(!this.musicClientVersion)throw Error('Не удалось получить результаты поиска.');
          const response=await this.fetcher('https://music.youtube.com/youtubei/v1/search?prettyPrint=false',{
            method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json','Origin':'https://music.youtube.com'},
            body:JSON.stringify({context:{client:{clientName:'WEB_REMIX',clientVersion:this.musicClientVersion,hl:'en'}},query,params:'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D'})});
          if(!response.ok)throw Error('HTTP '+response.status);
          const text=await response.text();if(text.length>4*1024*1024)throw Error('Некорректный ответ');return JSON.parse(text);
        }catch(error){this.musicClientVersion=null;throw Error(downloadError(error));}
        finally{clearTimeout(timer);this.requests.delete(id);}
      }
      const url=payload.provider==='youtubeMusic'?`https://music.youtube.com/search?q=${encodeURIComponent(query)}#songs`:payload.provider==='soundcloud'?`scsearch12:${query}`:`ytsearch12:${query} official audio`;
      return JSON.parse(await this.run(['--flat-playlist','--dump-single-json','--playlist-end','12','--ignore-errors','--skip-download','--',url],id));
    }
    if(operation==='preview'){
      if(!/^song_[\da-f]+$/.test(payload.track?.id||''))throw Error('Недопустимая запись');
      return this.download(payload,id,true);
    }
    if(operation==='download') {
      if(!/^song_[\da-f]+$/.test(payload.track?.id||''))throw Error('Недопустимая запись');
      if(this.pending.has(payload.track.id))return this.pending.get(payload.track.id);
      const task=this.download(payload,id);this.pending.set(payload.track.id,task);
      try{return await task;}catch(error){throw Error(downloadError(error));}finally{this.pending.delete(payload.track.id);}
    }
    if(operation==='delete') {
      const records=await this.records(),record=records[payload.downloadId];if(!record)return true;
      const root=await this.authorize(record.folderSource).catch(()=>null);
      if(root!==record.folderSource || path.dirname(record.fullPath)!==root)throw Error('Не удалось удалить файл. Выберите папку музыки ещё раз.');
      const real=await this.authorize(record.fullPath).catch(()=>null);
      if(real!==record.fullPath && await fs.lstat(record.fullPath).catch(()=>null))throw Error('Не удалось удалить файл. Выберите папку музыки ещё раз.');
      await fs.rm(record.fullPath,{force:true});
      for(const suffix of ['.playerium.json','.jpg']){
        const sidecar=await this.authorize(record.fullPath+suffix).catch(()=>null);
        if(sidecar===record.fullPath+suffix)await fs.rm(sidecar,{force:true});
      }
      delete records[payload.downloadId];await this.saveRecords();return true;
    }
    if(operation==='restore') {
      const result=[];for(const record of Object.values(await this.records())){const file=await this.descriptor(record).catch(()=>null);if(file){await this.onRoot(file.folderSource);result.push(file);}}
      return result;
    }
    throw Error('Недопустимая операция');
  }
  async descriptor(record) {
    let stat;try{stat=await fs.stat(record.fullPath);}catch(error){
      if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;
      const moved=await this.resolveFile(record.fullPath,{downloadId:record.downloadId});if(!moved)throw error;
      await this.relocateRecord(record.fullPath,moved,record.downloadId);stat=await fs.stat(record.fullPath);
    }
    return {...record,name:path.basename(record.fullPath),size:stat.size,lastModified:stat.mtimeMs};
  }
  async relocateRecord(original,file,downloadId){
    const record=(await this.records())[downloadId];if(!record||record.fullPath!==original)return;
    Object.assign(record,{fullPath:file.fullPath,folderSource:file.folderSource,folderName:file.folderName});await this.saveRecords();
  }
  async download({track,folderSource,cacheToken,keep},id,preview=false) {
    const cacheDir=path.join(this.app.getPath('userData'),'listen-cache');
    const cached=!preview&&cacheToken;
    if(cached&&!/^[a-f0-9-]{36}\.(mp3|m4a|ogg|opus|flac|aac|wav)$/.test(cacheToken))throw Error('Недопустимая запись');
    let streamed=false;
    const records=await this.records();
    if(!preview&&records[track.id]){const saved=await this.descriptor(records[track.id]).catch(()=>null);if(saved){await this.onRoot(saved.folderSource);return saved;}}
    let root;
    if(!preview){
    const selected=folderSource?await this.authorize(folderSource):await fs.realpath(this.app.getPath('music'));
    const target=path.basename(selected).toLowerCase()==='playerium'?selected:path.join(selected,'Playerium');
    await fs.mkdir(target,{recursive:true});root=await fs.realpath(target);
    if(!isInside(selected,root))throw Error('Папка Playerium находится за пределами выбранной папки. Выберите другую папку музыки.');
    await this.onRoot(root);
    }
    const staging=await fs.mkdtemp(path.join(this.app.getPath('temp'),'playerium-song-'));
    let committed,lastError;
    try {
      const {audioCandidate,sameRecording,isVariant}=await import('./js/music-match.js');
      for(const source of cached?[{}]:(track.sources||[]).slice(0,8)) {
        try {
          for(const file of await fs.readdir(staging))await fs.rm(path.join(staging,file),{recursive:true,force:true});
          this.onProgress({id:track.id,state:'downloading'});
          let info,directMp3,directHosts={};
          if(cached){
            const ext=path.extname(cacheToken).slice(1);
            const input=path.join(staging,'source.'+ext);
            await fs.copyFile(path.join(cacheDir,track.id+'-'+cacheToken),input);
            info={id:track.id,title:track.title,artist:track.artist,ext,extractor:'generic',url:require('node:url').pathToFileURL(input).href};
            if(ext==='mp3')directMp3=input;
          }else{
          let url=sourceURL(source.url);
          if(source.provider==='archive'&&!/^https:\/\/archive\.org\/download\/[a-zA-Z0-9][\w.-]{0,149}\/[^/?#]+\.mp3$/i.test(url))throw Error('Недопустимая запись');
          directHosts={astra:'mp3astra.com',gettune:'stream.get-tune.net',archive:'archive.org',muzend:'muzend.net',musify:'musify.club',topmusicua:'topmusicua.com',miyzvuk:'miyzvuk.net',hitmusic:'cdn.music2019.su'};
          info=source.provider==='hitmusic'?await hitMusicInfo(url,this.pageFetcher):directHosts[source.provider]?{id:path.basename(new URL(url).pathname,'.mp3'),title:source.title,artist:source.artist,duration:source.duration,url,ext:'mp3',extractor:'generic',webpage_url:url}:JSON.parse(await this.run(['--dump-single-json','--skip-download','-f',FULL_AUDIO,'--',url],id,60000));
          if(source.provider==='hitmusic')url=info.url;
          if(directHosts[source.provider]&&new URL(url).hostname!==directHosts[source.provider])throw Error('Недопустимая запись');
          const actual=audioCandidate(info,source.provider);
          if(!actual || isVariant(info.title,track.title) || !sameRecording(track,actual))continue;
          if(['astra','gettune','musify','miyzvuk','hitmusic','archive'].includes(source.provider)) {
            // This host serves the full public audio to native requests; its site
            // extractor handles pages rather than the player MP3 endpoint.
            const controller=new AbortController();this.requests.set(id,controller);const timer=setTimeout(()=>controller.abort(),180000);
            try {
              const response=await this.audioFetcher(url,{signal:controller.signal});
              if(!response.ok||!/^audio\//i.test(response.headers.get('content-type')||''))throw Error('Не удалось получить полную запись.');
              const input=path.join(staging,'source.mp3');const handle=await fs.open(input,'wx');let size=0;
              let push=preview&&this.onChunk, pending=[],length=0;
              const flush=()=>{
                const bytes=Buffer.concat(pending,length);
                pending=[];length=0;
                if(!streamed&&bytes.toString('ascii',0,3)!=='ID3'&&!(bytes[0]===255&&(bytes[1]&224)===224)){push=null;return;}
                streamed=true;push(bytes);
              };
              try{
                for await(const chunk of response.body){
                  size+=chunk.length;
                  if(size>(preview?32:256)*1024*1024)throw Error('Некорректный файл');
                  await handle.writeFile(chunk);
                  if(push){
                    pending.push(chunk);length+=chunk.length;
                    if(length>=(streamed?131072:32768))flush();
                  }
                }
                const expected=Number(response.headers.get('content-length'));
                if(expected&&!response.headers.get('content-encoding')&&size!==expected)throw Error('Неполная запись');
                if(length)flush();
              }finally{await handle.close();}
              // Public players can label an MP4/AAC recording as audio/mpeg.
              const header=Buffer.alloc(12),reader=await fs.open(input,'r');try{await reader.read(header,0,12,0);}finally{await reader.close();}
              if(header.toString('ascii',4,8)==='ftyp')info.ext='m4a';
              else if(header.toString('ascii',0,3)==='ID3'||(header[0]===255&&(header[1]&0xe0)===0xe0))directMp3=input;
              info.url=require('node:url').pathToFileURL(input).href;
            }finally{clearTimeout(timer);this.requests.delete(id);}
          }
          }
          if(track.album){info.album=track.album;info.meta_album=track.album;}
          // Metadata chosen from the recording catalog is embedded into the audio.
          for(const key of ['title','artist','genre','isrc'])if(track[key]){info[key]=String(track[key]).slice(0,500);info['meta_'+key]=info[key];}
          if(track.artist)info.artists=[info.artist];
          if(typeof track.lyricsData?.plain==='string')info.meta_lyrics=track.lyricsData.plain.slice(0,100000);
          if(typeof track.lyricsData?.synced==='string'&&track.lyricsData.synced)info.meta_lyrics_lrc=track.lyricsData.synced.slice(0,100000);
          info.track=info.title;if(track.year){info.release_year=track.year;info.meta_date=String(track.year);info.release_date=String(track.year)+'0101';}if(track.trackNo)info.track_number=track.trackNo;
          if(track.pictureUrl && /^https:\/\/(?:[^/]+\.)?(?:mzstatic\.com|dzcdn\.net|ytimg\.com|ggpht\.com|googleusercontent\.com|bcbits\.com|audius\.co|sndcdn\.com)\//i.test(track.pictureUrl)){info.thumbnail=track.pictureUrl;info.thumbnails=[{url:track.pictureUrl,id:'cover'}];}
          let output;
          if(directMp3){
            if(preview){
              output=path.join(staging,'audio.mp3');
              await fs.rename(directMp3,output);
            }else{
              // Unsupported tags, covers or formats fall back to the normal importer.
              try{output=await this.tagDirectMp3(directMp3,info,id);}
              catch{await fs.rm(path.join(staging,'audio.mp3'),{force:true});}
            }
          }
          if(!output){
          const meta=path.join(staging,'recording.json');await fs.writeFile(meta,JSON.stringify(info));
          const audioFormat='mp3';
          const downloadArgs=['--load-info-json',meta,'--no-playlist','--quiet','--no-progress','--max-filesize','256M','-f',FULL_AUDIO,'-x','--audio-format',audioFormat,'--audio-quality','0','--embed-metadata','--embed-thumbnail','--convert-thumbnails','jpg','--write-thumbnail','-o',path.join(staging,'audio.%(ext)s'),'--print','after_move:filepath'];
          if(directHosts[source.provider])downloadArgs.unshift('--force-generic-extractor');
          if(['astra','gettune','musify','miyzvuk','hitmusic','archive'].includes(source.provider)||cached)downloadArgs.unshift('--enable-file-urls');
          try{output=await this.run(downloadArgs,id,600000);}catch(error){
            if(!/thumbnail|image|cover|convert.*jpg/i.test(error.message))throw error;
            output=await this.run(downloadArgs.filter(arg=>!['--embed-thumbnail','--convert-thumbnails','jpg','--write-thumbnail'].includes(arg)),id,600000);
          }
          }
          const audio=output.split(/\r?\n/).at(-1);if(!isInside(staging,audio)||!/^audio\.(m4a|mp3|opus|ogg|flac|aac|wav)$/i.test(path.basename(audio)))throw Error('Некорректный файл');
          if(!preview&&path.extname(audio).toLowerCase()==='.mp3')await embedMp3Lyrics(audio,track.lyricsData?.plain);
          const {parseFile}=await import('music-metadata');const decoded=await parseFile(audio);
          const expected=track.duration||source.duration;
          if(!(decoded.format.duration>0)||(expected&&Math.abs(decoded.format.duration-expected)>Math.max(8,expected*.04)))throw Error('Полная запись не совпадает с выбранной версией.');
          if(preview){
            if((await fs.stat(audio)).size>32*1024*1024)throw Error('Запись слишком большая для прослушивания');
            const ext=path.extname(audio).slice(1),size=(await fs.stat(audio)).size;
            const result={ext,size,streamed};
            if(!streamed)result.audio=(await fs.readFile(audio)).toString('base64');
            if(keep){
              await fs.mkdir(cacheDir,{recursive:true});
              result.cacheToken=require('node:crypto').randomUUID()+'.'+ext;
              await fs.copyFile(audio,path.join(cacheDir,track.id+'-'+result.cacheToken),constants.COPYFILE_EXCL);
            }
            return result;
          }
          const name=`${track.artist} - ${track.title}`.replace(/[<>:"/\\|?*\x00-\x1f]/g,'').slice(0,120).trim();
          const fullPath=path.join(root,`${name} [${track.id.slice(5)}]${path.extname(audio)}`);
          await fs.copyFile(audio,fullPath,constants.COPYFILE_EXCL);committed=fullPath;
          const metadata={title:info.title,artist:info.artist,album:info.album||'',year:info.release_year||'',trackNo:info.track_number||0,genre:info.genre||'',isrc:info.isrc||'',duration:decoded.format.duration};
          records[track.id]={fullPath,folderSource:root,folderName:path.basename(root),downloadId:track.id,metadata};await this.saveRecords();
          return this.descriptor(records[track.id]);
        }catch(error){if(committed||streamed)throw error;lastError=error;}
      }
      throw Error(downloadError(lastError),{cause:lastError});
    }catch(error){if(committed){for(const suffix of ['','.playerium.json','.jpg'])await fs.rm(committed+suffix,{force:true}).catch(()=>{});}throw error;}
    finally{await fs.rm(staging,{recursive:true,force:true});}
  }
}
module.exports={DesktopMusic,sourceURL,catalogURL,downloadError,createAudioFetcher,createPageFetcher,hitMusicInfo};
