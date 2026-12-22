// Only use public, individually tagged MP3s. Never pass an album page to the downloader.
export function archiveTracks(item,identifier){
  if(!/^[a-zA-Z0-9][\w.-]{0,149}$/.test(identifier)||item?.metadata?.identifier!==identifier||
     item.metadata['access-restricted-item']==='true'||item.is_dark||!Array.isArray(item.files))return [];
  const tracks=[];
  for(const file of item.files){
    if(file.private||!file.name||!/^[^/\\?#]+\.mp3$/i.test(file.name))continue;
    const artist=file.artist||item.metadata.creator,title=typeof file.title==='string'?file.title.replace(/\s*\(sefon\.pro\)$/i,''):null;
    if(typeof artist!=='string'||typeof title!=='string'||!artist.trim()||!title.trim())continue;
    const duration=String(file.length||0).split(':').reduce((n,s)=>n*60+Number(s),0);
    if(!(duration>=30&&duration<=1800))continue;
    const url='https://archive.org/download/'+identifier+'/'+encodeURIComponent(file.name);
    tracks.push({artist,title,duration,catalog:true,official:false,sources:[{provider:'archive',url,artist,title,duration,official:false}]});
  }
  return tracks;
}
export async function searchArchive(query,request){
  const words=query.replace(/[^\p{L}\p{N}]+/gu,' ').trim().slice(0,120);
  if(!words)return [];
  const result=await request('archive',words);
  const items=await Promise.allSettled(result.response.docs.slice(0,4).map(async({identifier})=>{
    if(!/^[a-zA-Z0-9][\w.-]{0,149}$/.test(identifier))return [];
    return archiveTracks(await request('archiveFiles',identifier),identifier);
  }));
  return items.flatMap(r=>r.status==='fulfilled'?r.value:[]);
}
