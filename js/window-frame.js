export function initWindowFrame() {
  const api = window.electronAPI;
  if (!api?.usesWindowControlsOverlay && !api?.windowCommand) return;

  const root = document.documentElement;
  const updateColors = () => {
    const palette = root.style;
    const background = palette.getPropertyValue('--sounder-bg') || '#121212';
    const text = palette.getPropertyValue('--sp-text-primary') || '#ffffff';
    api.setWindowColors(background, text).catch(console.warn);
  };
  const history = document.querySelector('.content-history');
  document.querySelector('.topbar-left').prepend(history.firstElementChild);
  history.remove();
  const dragSpace = document.createElement('span');
  dragSpace.className = 'window-drag-space';
  dragSpace.setAttribute('aria-hidden', 'true');
  document.querySelector('.topbar-right').before(dragSpace);
  document.body.classList.add('window-controls-overlay');
  if (api.windowCommand) {
    installWindowButtons(api.windowCommand);
    return;
  }
  new MutationObserver(updateColors).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  updateColors();
}

function installWindowButtons(send) {
  document.body.classList.add('rust-frame');
  const bar = document.getElementById('mainTopbar');
  const controls = document.createElement('div');
  controls.className = 'frame-buttons';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Управление окном');
  const button = (action, label, icon) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.ariaLabel = label;
    el.dataset.action = action;
    el.innerHTML = `<svg aria-hidden="true" viewBox="0 0 16 16">${icon}</svg>`;
    // Native button activation handles mouse, touch and keyboard once, including
    // releases after the WebView lost pointer capture while gaining focus.
    el.addEventListener('click',event=>{
      event.stopPropagation();
      send(action);
    });
    controls.append(el);
    return el;
  };
  button('minimize', 'Свернуть', '<path d="M2 8.5h12"/>');
  const maximize = button('maximize', 'Развернуть',
    '<rect x="2.5" y="2.5" width="11" height="11" rx="1"/><path d="M5.5 5V2.5h8v8H11M2.5 5.5h8v8h-8z"/>');
  button('close', 'Закрыть', '<path d="M3 3l10 10M13 3L3 13"/>');
  document.body.append(controls);
  window.playeriumFrameState = expanded => {
    document.body.classList.toggle('frame-expanded', expanded);
    maximize.ariaLabel = expanded ? 'Восстановить' : 'Развернуть';
  };
  send('state');

  bar.addEventListener('mousedown', event => {
    if (event.button !== 0 || event.target.closest('button, a, input, .search-container, .library-albums')) return;
    event.preventDefault();
    send(event.detail === 2 ? 'maximize' : 'drag');
  });
  for (const edge of ['n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se']) {
    const grip = document.createElement('div');
    grip.className = 'frame-grip';
    grip.dataset.edge = edge;
    grip.style.cursor = edge + '-resize';
    grip.onmousedown = event => {
      if (event.button !== 0) return;
      event.preventDefault();
      send(edge);
    };
    document.body.append(grip);
  }
}
