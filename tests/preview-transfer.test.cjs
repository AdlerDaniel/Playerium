const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DesktopMusic}=require('../desktop-music');

test('an interrupted preview never publishes a cache entry or appends a different source',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'playerium-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const meta={artist:'Playerium Test',title:'Sample 1',duration:32};
  const source={...meta,provider:'astra',url:'https://mp3astra.com/mp3/'+'a'.repeat(90)};
  const track={...meta,id:'song_abc1',sources:[source,source]};
  const bytes=Buffer.alloc(65536);
  bytes.write('ID3');
  let requests=0,received=0;
  const engine=new DesktopMusic({
    app:{getPath:()=>dir},
    audioFetcher:async()=>{
      requests++;
      return new Response(bytes,{headers:{'content-type':'audio/mpeg','content-length':'131072'}});
    }
  });
  engine.onChunk=part=>received+=part.length;
  await assert.rejects(engine.request('preview',{track,keep:true},'partial'));
  assert.equal(received,bytes.length);
  assert.equal(requests,1);
  assert.deepEqual(await fs.readdir(dir),[]);
});
