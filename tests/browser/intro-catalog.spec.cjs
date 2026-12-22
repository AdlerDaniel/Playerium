const {test,expect}=require('@playwright/test');

for(const [theme,mobile] of [['green-dark',false],['violet-light',true]]){
  test('intro follows '+theme+' and hands focus back to the player',async({page})=>{
    if(mobile)await page.setViewportSize({width:390,height:820});
    await page.addInitScript(({theme,mobile})=>{
      localStorage.setItem('playerium_theme',theme);
      localStorage.setItem('playerium_auto_update_check','false');
      if(mobile)window.AndroidBridge={};else window.electronAPI={};
      window.launch=[];
      document.addEventListener('animationstart',e=>{
        if(e.animationName==='disc-away'){
          const stop=document.querySelector('#intro-spectrum stop');
          window.appTransform=getComputedStyle(document.getElementById('app')).transform;
          window.launch.push([document.documentElement.dataset.theme,getComputedStyle(stop).stopColor,
            getComputedStyle(stop).getPropertyValue('--sp-green').trim()]);
        }
      });
    },{theme,mobile});
    await page.goto('/');
    await expect.poll(()=>page.evaluate(()=>window.launch.length)).toBe(1);
    const [id,color,accent]=await page.evaluate(()=>window.launch[0]);
    expect(id).toBe(theme);
    expect(await page.evaluate(()=>window.appTransform)).toBe('none');
    expect(color).toBe(await page.evaluate(v=>{
      const node=document.createElement('span');node.style.color=v;document.body.append(node);
      const rgb=getComputedStyle(node).color;node.remove();return rgb;
    },accent));
    await expect(page.locator('#desktop-intro')).toHaveCount(0);
    await expect(page.locator('#app')).toBeVisible();
  });
}
test('direct catalog parsers only return bounded mp3 links',async({page})=>{
  await page.goto('/');
  const rows=await page.evaluate(async()=>{
    const {catalogTracks}=await import('/js/music-catalog.js');
    const song=token=>'<li data-track data-audio="'+token+'" data-artist="Billie Eilish" data-title="blue" data-duration="3:05"></li>';
    const row=host=>'<li class="track" data-mp3="https://'+host+'/file/12/token/song.mp3" data-duration="195000"><div class="playlist-name"><b>Мотор&#039;ролла</b><em>Колір</em></div></li>';
    return [...catalogTracks('astra',song('a'.repeat(80))+song('../invalid')),...catalogTracks('gettune',row('stream.get-tune.net')+row('other.example'))];
  });
  expect(rows.map(t=>[t.artist,t.duration,t.sources[0].provider])).toEqual([['Billie Eilish',185,'astra'],["Мотор'ролла",195,'gettune']]);
});

test('a slow startup never exposes the library before the splash',async({page})=>{
  let release;
  const gate=new Promise(resolve=>release=resolve);
  await page.addInitScript(()=>{window.electronAPI={};});
  await page.route('**/js/desktop-intro.js',async route=>{await gate;await route.continue();});
  await page.goto('/',{waitUntil:'commit'});
  try{
    await expect(page.locator('#app')).toHaveCSS('visibility','hidden');
    await expect(page.locator('html')).toHaveCSS('background-color','rgb(25, 22, 32)');
  }finally{release();}
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator('#desktop-intro')).toHaveCount(0);
  await expect(page.locator('#app')).toBeVisible();
});
