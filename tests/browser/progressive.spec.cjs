const {test,expect}=require('@playwright/test');

for(const android of [false,true]){
  test('plays before EOF and promotes the completed cache '+(android?'Android':'desktop'),async({page})=>{
    await page.goto('/');
    const result=await page.evaluate(async android=>{
      const {MusicCatalog}=await import('/js/music-catalog.js');
      const track={id:'song_abc',catalog:true,title:'Sample',artist:'Test',duration:8,
        pictureUrl:'https://example.org/a.jpg',sources:[{url:'https://example.org/test.mp3'}]};
      const library={folders:[],getTracks:()=>[],addDownloaded:async file=>file};
      let finish,downloads=0,previews=0;
      // MPEG-1 Layer III, silent frames at 128 kbps / 44.1 kHz.
      const chunk=btoa((String.fromCharCode(255,251,144,0)+'\x00'.repeat(413)).repeat(160));
      const request=async(op,payload,id)=>{
        if(op==='download'){downloads++;return {id:payload.cacheToken};}
        if(op!=='preview'||!payload.stream)throw Error('Unexpected request '+op);
        previews++;
        const push=()=>android?window.onMusicResponse({id,chunk}):window.playeriumPreviewChunk(id,chunk);
        push();
        await new Promise(resolve=>{finish=resolve;});
        push();
        return {size:417*320,ext:'mp3',cacheToken:'verified',streamed:true};
      };
      if(android)window.AndroidBridge={musicRequest(id,op,json){
        request(op,JSON.parse(json),id).then(data=>window.onMusicResponse({id,data}));
      }};
      else window.playeriumPreviewMusic={request};
      const catalog=new MusicCatalog(library,{renderSidebar(){}});
      catalog.repairCover=async()=>{};
      const first=await catalog.previewTrack(track);
      const audio=new Audio(URL.createObjectURL(first.blob));
      audio.muted=true;
      const save=catalog.ensureTrack(track);
      await audio.play();
      await new Promise(resolve=>audio.ontimeupdate=resolve);
      const early=audio.currentTime>0&&!downloads;
      finish();
      const saved=await save;
      const replay=await catalog.previewTrack(track);
      audio.pause();URL.revokeObjectURL(audio.src);
      return {early,previews,downloads,id:saved.id,bytes:replay.blob.size};
    },android);
    expect(result).toEqual({early:true,previews:1,downloads:1,id:'verified',bytes:417*320});
  });
}
