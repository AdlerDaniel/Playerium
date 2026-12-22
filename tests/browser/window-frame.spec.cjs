const {test,expect}=require('@playwright/test');

test('custom frame stays clickable during startup and folder restore renders home once',async({page})=>{
  await page.addInitScript(()=>{
    window.actions=[];
    window.electronAPI={
      windowCommand:action=>actions.push(action),
      watchFolder:async()=>[],
      musicRequest:op=>op==='restore'?new Promise(resolve=>{window.done=()=>resolve([]);}):Promise.resolve([])
    };
    window.homes=0;
    new MutationObserver(list=>{
      for(const row of list)for(const node of row.addedNodes){
        if(node.classList?.contains('home-dashboard'))homes++;
      }
    }).observe(document,{subtree:true,childList:true});
  });
  await page.goto('/');
  await page.waitForFunction(()=>window.done);
  const close=page.locator('.frame-buttons [data-action=close]');
  await close.click({position:{x:44,y:2}});
  expect(await page.evaluate(()=>actions.filter(a=>a==='close'))).toHaveLength(1);
  await page.evaluate(()=>window.done());
  await expect(page.locator('#desktop-intro')).toHaveCount(0);
  await expect(page.locator('#app')).toHaveJSProperty('inert',false);
  for(const name of ['minimize','maximize','close']){
    const button=page.locator('.frame-buttons [data-action='+name+']');
    await button.hover();
    await expect(button).toBeVisible();
    await button.click();
    await button.press('Enter');
  }
  expect(await page.evaluate(()=>actions.filter(a=>!['state','ready'].includes(a)))).toEqual(['close','minimize','minimize','maximize','maximize','close','close']);
  expect(await page.evaluate(()=>homes)).toBe(1);
});
