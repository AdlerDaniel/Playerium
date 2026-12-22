import './themes.js';

(() => {
  const reveal=()=>document.documentElement.classList.remove('starting');
  const notify=()=>window.electronAPI?.windowCommand?.('ready');
  if (!(window.AndroidBridge || window.playeriumRust || window.electronAPI) ||
      typeof HTMLDialogElement==='undefined'||!HTMLDialogElement.prototype.showModal){
    reveal();notify();return;
  }

  const screen = document.createElement('dialog');
  screen.id = 'desktop-intro';
  screen.setAttribute('aria-labelledby', 'intro-name');
  screen.setAttribute('aria-describedby', 'intro-stage');
  screen.innerHTML = `
    <div class="intro-shell">
      <div class="intro-art" aria-hidden="true">
        <svg class="intro-wave" viewBox="0 0 1440 320" preserveAspectRatio="none">
          <defs>
            <linearGradient id="intro-spectrum">
              <stop stop-color="var(--sp-green)" stop-opacity="0"/>
              <stop offset=".15" stop-color="var(--sp-green)"/>
              <stop offset=".38" stop-color="var(--sp-green-hover)"/>
              <stop offset=".62" stop-color="var(--sp-green-hover)"/>
              <stop offset=".85" stop-color="var(--sp-green)"/>
              <stop offset="1" stop-color="var(--sp-green)" stop-opacity="0"/>
            </linearGradient>
          </defs>
        </svg>
        <div class="intro-disc">
          <div class="intro-vinyl"></div>
          <div class="intro-label"><svg viewBox="0 0 108 108"><path d="M 35.1,23.6 H 72.9 C 78.3,23.6 82.6,27.9 82.6,33.2 V 74.7 C 82.6,80 78.3,84.3 72.9,84.3 H 70.4 C 66,84.3 62.6,80.8 62.6,76.4 V 70.5 C 62.6,66.5 65.1,63.2 68.5,62.4 V 36.1 C 68.5,35.4 68,34.8 67.3,34.8 H 40.7 C 40,34.8 39.5,35.4 39.5,36.1 V 62.4 C 42.9,63.2 45.4,66.5 45.4,70.5 V 76.4 C 45.4,80.8 42,84.3 37.6,84.3 H 35.1 C 29.7,84.3 25.4,80 25.4,74.7 V 33.2 C 25.4,27.9 29.7,23.6 35.1,23.6 Z" /></svg></div>
        </div>
      </div>
      <div id="intro-name" data-app-name>Playerium</div>
      <div id="intro-stage" role="status">Запускаем плеер…</div>
      <button type="button" hidden>Повторить запуск</button>
    </div>`;

  // Each ribbon is a single composited layer. No animation loop on the JS thread.
  const wave = screen.querySelector('.intro-wave');
  for (const direction of [-1, 1]) {
    const group = document.createElementNS(wave.namespaceURI, 'g');
    for (let i = 0; i < 19; i++) {
      const path = document.createElementNS(wave.namespaceURI, 'path');
      const y = (i - 9) * direction;
      path.setAttribute('d', `M0 160 C180 160 213 ${162+3*y} 306 160
        S437 ${54+9*y} 533 ${143+6*y} S657 210 720 160
        S849 ${65-4*y} 918 ${166-4*y} S1031 ${251+9*y} 1125 160
        S1295 161 1440 160`);
      path.setAttribute('opacity', i === 9 ? '.92' : String(.09 + .22 * (1 - Math.abs(y)/9)));
      group.append(path);
    }
    wave.append(group);
  }

  const status = screen.querySelector('#intro-stage');
  const retry = screen.querySelector('button');
  retry.onclick = () => location.reload();
  screen.oncancel = event => event.preventDefault();
  document.getElementById('app').before(screen);
  // The frame must remain clickable even during the last transparent frames.
  const app=document.getElementById('app');
  const customFrame=!!window.electronAPI?.windowCommand;
  if(customFrame){
    app.inert=true;
    screen.classList.add('intro-framed');
    screen.show();
  }else screen.showModal();
  reveal();
  // Hidden WebView2 windows can defer rAF until shown.
  let announced=false;
  const ready=()=>{if(!announced){announced=true;notify();}};
  const firstFrame=setTimeout(ready,120);
  requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(firstFrame);ready();}));
  // Keep the native title bar usable, but don't pass shortcuts to the player.
  screen.addEventListener('keydown', event => event.stopPropagation());
  const slow = setTimeout(() => { retry.hidden = false; }, 45000);
  window.desktopIntro = {
    stage(message) { status.textContent = message; },
    fail() {
      clearTimeout(slow);
      screen.classList.add('intro-failed');
      status.textContent = 'Не удалось открыть медиатеку';
      retry.hidden = false;
    },
    finish() {
      clearTimeout(slow);
      delete window.desktopIntro;
      let fallback;
      const remove = () => {
        clearTimeout(fallback);
        if(customFrame)app.inert=false;
        if(screen.isConnected){screen.close();screen.remove();}
      };
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {ready();return remove();}
      fallback = setTimeout(remove, 1100);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!screen.isConnected) return;
        ready();
        screen.ontransitionend = event => {
          if (event.target === screen && event.propertyName==='opacity') remove();
        };
        screen.classList.add('intro-ready');
      }));
    }
  };
})();
