import {icons} from './design-icons.js';
import {actionToast} from './playlist-actions.js';
import {formatTrackCount} from './track-count.js';
import {mountPlaylistArt} from './visual-art.js';
import {mountCover} from './artwork.js';

export function openPlaylistTransfer(ui, trackIds, {sourceId, move = false, opener, onDone} = {}) {
  const ids = [...new Set(trackIds)];
  if (!ids.length) return;
  ui.dismissTrackMenu?.();
  ui.dismissSurface?.();

  const operation = move ? 'Перенести' : sourceId ? 'Копировать' : 'Добавить';
  const title = operation + ' в плейлист';
  const root = document.createElement('div');
  root.className = 'playlist-transfer-overlay';
  root.innerHTML = `
    <section class="playlist-transfer-panel" role="dialog" aria-modal="true" aria-labelledby="playlistTransferTitle">
      <header class="playlist-transfer-header">
        <div>
          <h2 id="playlistTransferTitle"></h2>
          <p class="playlist-transfer-count"></p>
        </div>
        <button type="button" class="playlist-transfer-close" aria-label="Закрыть">${icons.close}</button>
      </header>
      <div class="playlist-transfer-destinations">
        <label class="playlist-transfer-search">
          ${icons.search}<input type="search" aria-label="Найти плейлист" placeholder="Найти плейлист" autocomplete="off">
        </label>
        <button type="button" class="playlist-transfer-new">${icons.plus}<span>Новый плейлист</span></button>
        <div class="playlist-transfer-list" role="group" aria-label="Плейлисты"></div>
      </div>
      <form class="playlist-transfer-create" id="playlistTransferCreate" hidden>
        <label for="playlistTransferName">Название плейлиста</label>
        <input id="playlistTransferName" type="text" maxlength="150" autocomplete="off" enterkeyhint="done" required>
      </form>
      <footer class="playlist-transfer-footer">
        <p class="playlist-transfer-status" role="status"></p>
        <button type="button" class="playlist-transfer-confirm"></button>
      </footer>
    </section>`;
  const dialog = root.firstElementChild;
  const heading = dialog.querySelector('h2');
  const summary = dialog.querySelector('.playlist-transfer-count');
  const destinations = dialog.querySelector('.playlist-transfer-destinations');
  const create = dialog.querySelector('form');
  const name = create.querySelector('input');
  const search = destinations.querySelector('input');
  const list = destinations.querySelector('.playlist-transfer-list');
  const newButton = destinations.querySelector('.playlist-transfer-new');
  const closeButton = dialog.querySelector('.playlist-transfer-close');
  const confirm = dialog.querySelector('.playlist-transfer-confirm');
  const status = dialog.querySelector('.playlist-transfer-status');
  let destinationId, creating = false, busy = false;
  const background = document.getElementById('app');
  const wasInert = background.inert;
  const viewport = window.visualViewport;
  const updateViewport = () => {
    const height = viewport?.height || innerHeight;
    root.style.setProperty('--transfer-height', height + 'px');
    root.style.setProperty('--transfer-bottom', Math.max(0, innerHeight - height - (viewport?.offsetTop || 0)) + 'px');
  };
  const selectedSummary = formatTrackCount(ids.length);
  const finish = () => {
    viewport?.removeEventListener('resize', updateViewport);
    viewport?.removeEventListener('scroll', updateViewport);
    window.removeEventListener('resize', updateViewport);
    root.remove();
    background.inert = wasInert;
    if (ui.dismissSurface === back) ui.dismissSurface = null;
    const target = opener?.isConnected ? opener : document.querySelector('.track-selection-bar:not([hidden]) .selection-save');
    target?.focus({preventScroll:true});
  };
  const updateButtons = () => {
    heading.textContent = creating ? 'Новый плейлист' : title;
    summary.textContent = selectedSummary + (!sourceId ? (ids.length === 1 ? ' · останется в медиатеке' : ' · останутся в медиатеке') : '');
    closeButton.setAttribute('aria-label', creating ? 'Назад к списку плейлистов' : 'Закрыть');
    confirm.textContent = creating ? 'Создать и ' + operation.toLocaleLowerCase('ru') : operation;
    confirm.disabled = busy || (creating ? !name.value.trim() : !destinationId);
    closeButton.disabled = busy;
    destinations.inert = busy;
    create.inert = busy;
    dialog.setAttribute('aria-busy', String(busy));
  };
  const showCreate = value => {
    creating = value;
    create.hidden = !value;
    destinations.hidden = value;
    status.textContent = '';
    closeButton.innerHTML = value ? icons.arrowRight : icons.close;
    closeButton.classList.toggle('playlist-transfer-back',value);
    updateButtons();
    (value ? name : newButton).focus({preventScroll:true});
  };
  function back() {
    if (busy) return;
    if (creating) showCreate(false);
    else finish();
  }
  const render = () => {
    const query = search.value.trim().toLocaleLowerCase('ru');
    const playlists = ui.library.getPlaylists().filter(playlist =>
      !playlist.isFolderPlaylist && playlist.name.toLocaleLowerCase('ru').includes(query));
    list.replaceChildren();
    for (const playlist of playlists) {
      const source = playlist.id === sourceId;
      const current = new Set(playlist.trackIds);
      const present = ids.filter(id => current.has(id)).length;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'playlist-transfer-row';
      row.disabled = source;
      row.setAttribute('aria-pressed', String(destinationId === playlist.id));
      row.innerHTML = '<span class="playlist-transfer-art" aria-hidden="true"></span><span class="playlist-transfer-meta"><strong></strong><small></small></span><span class="playlist-transfer-choice" aria-hidden="true"></span>';
      row.querySelector('strong').textContent = playlist.name;
      row.querySelector('small').textContent = source ? 'Исходный плейлист' : present ?
        'Уже в плейлисте · ' + present + ' из ' + ids.length : formatTrackCount(current.size);
      if (source) row.title = 'Это исходный плейлист';
      const tracks = ui.library.getPlaylistTracks(playlist.id);
      if (!playlist.coverType && tracks.length === 1 && tracks[0].pictureUrl) mountCover(row.firstElementChild,tracks[0],true);
      else mountPlaylistArt(row.firstElementChild,playlist,tracks);
      row.onclick = () => {
        destinationId = playlist.id;
        list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
        row.setAttribute('aria-pressed', 'true');
        status.textContent = '';
        updateButtons();
      };
      list.append(row);
    }
    if (!playlists.length) {
      const empty = document.createElement('p');
      empty.className = 'playlist-transfer-empty';
      empty.textContent = query ? 'Плейлисты не найдены' : 'Здесь появятся ваши плейлисты';
      list.append(empty);
    }
  };
  const submit = async () => {
    if (confirm.disabled) return;
    busy = true;
    status.textContent = 'Сохранение…';
    updateButtons();
    let result;
    try {
      result = await ui.library.transferPlaylistTracks({
        trackIds: ids, sourceId, move,
        destinationId: creating ? undefined : destinationId,
        name: creating ? name.value : undefined
      });
    } catch (error) {
      status.textContent = error.message || 'Не удалось сохранить плейлист.';
      busy = false;
      updateButtons();
      confirm.focus({preventScroll:true});
      return;
    }
    finish();
    onDone?.();
    ui.renderSidebar();
    ui.refreshCurrentView();
    const count = move ? result.moved : result.added;
    const already = result.already ? ' · уже было: ' + result.already : '';
    const message = count ? `${move ? 'Перенесено' : 'Добавлено'}: ${formatTrackCount(count)} → «${result.name}»${already}` :
      `Уже в плейлисте «${result.name}»: ${formatTrackCount(result.already)}`;
    if (!result.undo) ui.showToast(message, 'success');
    else actionToast(ui, {message, onAction: async () => {
      await ui.library.undoPlaylistTransfer(result.undo);
      ui.renderSidebar();
      ui.refreshCurrentView();
      ui.showToast('Перенос отменён', 'success');
    }});
  };

  search.oninput = () => {
    const selected = ui.library.getPlaylistById(destinationId);
    if (selected && !selected.name.toLocaleLowerCase('ru').includes(search.value.trim().toLocaleLowerCase('ru'))) destinationId = undefined;
    render();
    updateButtons();
  };
  name.oninput = updateButtons;
  newButton.onclick = () => showCreate(true);
  create.onsubmit = event => { event.preventDefault(); submit(); };
  confirm.onclick = submit;
  closeButton.onclick = back;
  root.onclick = event => { if (event.target === root) back(); };
  root.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      back();
    } else if (event.key === 'Tab') {
      const controls = [...dialog.querySelectorAll('button,input')].filter(node => !node.disabled && node.getClientRects().length);
      const index = controls.indexOf(document.activeElement);
      event.preventDefault();
      const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0) : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
      controls[next]?.focus();
    }
  };
  document.body.append(root);
  background.inert = true;
  ui.dismissSurface = back;
  viewport?.addEventListener('resize', updateViewport);
  viewport?.addEventListener('scroll', updateViewport);
  window.addEventListener('resize', updateViewport);
  updateViewport();
  render();
  updateButtons();
  (ui.isMobile ? closeButton : search).focus({preventScroll:true});
}
